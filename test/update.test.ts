import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { formatLogTail } from "../src/logger.js";
import {
  checkForPluginUpdate,
  formatUpdateNotice,
  getUpgradeHint,
  isCacheFresh,
  isUpdateCheckDisabled,
  PLUGIN_UPDATE_CHECK_INTERVAL_MS,
  readPluginUpdateCache,
} from "../src/update.js";

test("isUpdateCheckDisabled respects env var and config value without leaking host config", () => {
  const prevHome = process.env.WAKATIME_HOME;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-disable-test-"));

  try {
    process.env.WAKATIME_HOME = tempDir;
    fs.writeFileSync(path.join(tempDir, ".wakatime.cfg"), "[waka-pi]\ncheck_updates = false\n", "utf-8");

    // Explicit 2nd arg (even undefined) must not fall back to ~/.wakatime.cfg
    assert.equal(isUpdateCheckDisabled({}, undefined), false);
    assert.equal(isUpdateCheckDisabled({ WAKA_PI_NO_UPDATE_CHECK: "1" }, undefined), true);
    assert.equal(isUpdateCheckDisabled({ WAKA_PI_NO_UPDATE_CHECK: "true" }, undefined), true);
    assert.equal(isUpdateCheckDisabled({ WAKA_PI_NO_UPDATE_CHECK: "0" }, undefined), false);
    assert.equal(isUpdateCheckDisabled({}, "false"), true);
    assert.equal(isUpdateCheckDisabled({}, "FALSE"), true);
    assert.equal(isUpdateCheckDisabled({}, "true"), false);

    // 1-arg call falls back to WAKATIME_HOME/.wakatime.cfg
    assert.equal(isUpdateCheckDisabled({}), true);
  } finally {
    if (prevHome === undefined) {
      delete process.env.WAKATIME_HOME;
    } else {
      process.env.WAKATIME_HOME = prevHome;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("getUpgradeHint and formatUpdateNotice select host-specific commands", () => {
  assert.equal(getUpgradeHint("omp"), "omp plugin upgrade waka-pi");
  assert.equal(getUpgradeHint("oh-my-pi"), "omp plugin upgrade waka-pi");
  assert.equal(getUpgradeHint("pi"), "pi update");
  assert.equal(getUpgradeHint("cli"), "pi update / omp plugin upgrade waka-pi");

  assert.equal(
    formatUpdateNotice({ currentVersion: "1.0.5", latestVersion: "1.0.6", updateAvailable: true }, "omp"),
    "Update available: waka-pi v1.0.5 → v1.0.6 (run omp plugin upgrade waka-pi)",
  );
});

test("isCacheFresh checks 24h TTL boundaries", () => {
  const now = 1_700_000_000_000;
  assert.equal(isCacheFresh(undefined, now), false);
  assert.equal(isCacheFresh({ latest: "1.0.6", checkedAt: now - 1_000 }, now), true);
  assert.equal(
    isCacheFresh({ latest: "1.0.6", checkedAt: now - PLUGIN_UPDATE_CHECK_INTERVAL_MS }, now),
    false,
  );
  assert.equal(isCacheFresh({ latest: "1.0.6", checkedAt: now + 10_000 }, now), false);
});

test("checkForPluginUpdate uses cache, respects force/disabled, and handles offline fallback", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-update-test-"));
  const cacheFile = path.join(tempDir, "plugin-update-check.json");
  const now = 1_700_000_000_000;

  try {
    // 1. Disabled skips fetch completely
    let fetchCalls = 0;
    const disabledRes = await checkForPluginUpdate({
      disabled: true,
      currentVersion: "1.0.5",
      cacheFile,
      fetchLatest: async () => {
        fetchCalls++;
        return "1.0.6";
      },
    });
    assert.equal(disabledRes, undefined);
    assert.equal(fetchCalls, 0);

    // 2. Missing cache fetches and writes cache
    const first = await checkForPluginUpdate({
      disabled: false,
      currentVersion: "1.0.5",
      now,
      cacheFile,
      fetchLatest: async () => {
        fetchCalls++;
        return "1.0.6";
      },
    });
    assert.deepEqual(first, {
      currentVersion: "1.0.5",
      latestVersion: "1.0.6",
      updateAvailable: true,
    });
    assert.equal(fetchCalls, 1);
    assert.deepEqual(readPluginUpdateCache(cacheFile), { latest: "1.0.6", checkedAt: now });

    // 3. Fresh cache skips fetch
    const cachedRes = await checkForPluginUpdate({
      disabled: false,
      currentVersion: "1.0.6",
      now: now + 60_000,
      cacheFile,
      fetchLatest: async () => {
        fetchCalls++;
        return "1.0.7";
      },
    });
    assert.deepEqual(cachedRes, {
      currentVersion: "1.0.6",
      latestVersion: "1.0.6",
      updateAvailable: false,
    });
    assert.equal(fetchCalls, 1);

    // 4. force: true bypasses fresh cache
    const forcedRes = await checkForPluginUpdate({
      disabled: false,
      force: true,
      currentVersion: "1.0.5",
      now: now + 60_000,
      cacheFile,
      fetchLatest: async () => {
        fetchCalls++;
        return "1.0.7";
      },
    });
    assert.deepEqual(forcedRes, {
      currentVersion: "1.0.5",
      latestVersion: "1.0.7",
      updateAvailable: true,
    });
    assert.equal(fetchCalls, 2);

    // 5. Stale cache + offline fetch backs off checkedAt and falls back to cached latest
    const staleFallback = await checkForPluginUpdate({
      disabled: false,
      currentVersion: "1.0.5",
      now: now + PLUGIN_UPDATE_CHECK_INTERVAL_MS + 100_000,
      cacheFile,
      fetchLatest: async () => {
        fetchCalls++;
        return undefined;
      },
    });
    assert.deepEqual(staleFallback, {
      currentVersion: "1.0.5",
      latestVersion: "1.0.7",
      updateAvailable: true,
    });
    assert.equal(fetchCalls, 3);

    // Subsequent call within backoff window must not re-fetch
    const backedOffWithStale = await checkForPluginUpdate({
      disabled: false,
      currentVersion: "1.0.5",
      now: now + PLUGIN_UPDATE_CHECK_INTERVAL_MS + 160_000,
      cacheFile,
      fetchLatest: async () => {
        fetchCalls++;
        return "1.0.8";
      },
    });
    assert.deepEqual(backedOffWithStale, {
      currentVersion: "1.0.5",
      latestVersion: "1.0.7",
      updateAvailable: true,
    });
    assert.equal(fetchCalls, 3);

    // 6. Offline failure with no prior cache writes checkedAt backoff and returns undefined
    const emptyCacheFile = path.join(tempDir, "empty-offline-cache.json");
    const offlineFirst = await checkForPluginUpdate({
      disabled: false,
      currentVersion: "1.0.5",
      now,
      cacheFile: emptyCacheFile,
      fetchLatest: async () => {
        fetchCalls++;
        return undefined;
      },
    });
    assert.equal(offlineFirst, undefined);
    assert.equal(fetchCalls, 4);
    assert.deepEqual(readPluginUpdateCache(emptyCacheFile), { checkedAt: now });

    const offlineSecond = await checkForPluginUpdate({
      disabled: false,
      currentVersion: "1.0.5",
      now: now + 60_000,
      cacheFile: emptyCacheFile,
      fetchLatest: async () => {
        fetchCalls++;
        return "1.0.8";
      },
    });
    assert.equal(offlineSecond, undefined);
    assert.equal(fetchCalls, 4);

    // 7. Forced check offline returns undefined instead of falsely falling back to stale cache
    const forcedOffline = await checkForPluginUpdate({
      disabled: false,
      force: true,
      currentVersion: "1.0.7",
      now: now + 120_000,
      cacheFile,
      fetchLatest: async () => {
        fetchCalls++;
        return undefined;
      },
    });
    assert.equal(forcedOffline, undefined);
    assert.equal(fetchCalls, 5);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("formatLogTail handles missing files and slices last N lines across CRLF/LF", () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-log-test-"));
  const logFile = path.join(tempDir, "waka-pi.log");

  try {
    assert.equal(formatLogTail(20, logFile), `No log found yet: ${logFile}`);

    fs.writeFileSync(logFile, "line1\r\nline2\r\nline3\nline4\n", "utf-8");
    assert.equal(formatLogTail(2, logFile), `${logFile} (last 2 lines):\nline3\nline4`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
