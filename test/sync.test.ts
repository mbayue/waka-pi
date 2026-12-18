import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  buildBackgroundSpawnOptions,
  extractFilePath,
  getUserAgent,
  isFileEditTool,
  shouldWaitOnShutdown,
  spawnAndWaitWithTimeout,
} from "../src/sync.js";

test("isFileEditTool correctly detects file modifying tools", () => {
  assert.equal(isFileEditTool("write"), true);
  assert.equal(isFileEditTool("edit"), true);
  assert.equal(isFileEditTool("apply_patch"), true);
  assert.equal(isFileEditTool("str_replace"), true);
  assert.equal(isFileEditTool("create"), true);
  assert.equal(isFileEditTool("insert"), true);
  assert.equal(isFileEditTool("read"), false);
  assert.equal(isFileEditTool("bash"), false);
  assert.equal(isFileEditTool("browse"), false);
});

test("extractFilePath handles multiple argument shapes", () => {
  assert.equal(extractFilePath({ path: "/foo/bar.ts" }), "/foo/bar.ts");
  assert.equal(extractFilePath({ filePath: "/bar/baz.js" }), "/bar/baz.js");
  assert.equal(extractFilePath({ file_path: "/test.txt" }), "/test.txt");
  assert.equal(extractFilePath({ target_file: "/sub/file.py" }), "/sub/file.py");
  
  const testCwd = process.cwd();
  assert.equal(
    extractFilePath({ filename: "rel.txt" }, testCwd),
    path.resolve(testCwd, "rel.txt")
  );
  assert.equal(extractFilePath(undefined), undefined);
});

test("getUserAgent formats editor name and plugin version", () => {
  assert.match(getUserAgent("omp"), /^omp\/[^\s]+ waka-pi\/1\.\d+\.\d+/);
  assert.match(getUserAgent("pi"), /^pi\/[^\s]+ waka-pi\/1\.\d+\.\d+/);
});

test("buildBackgroundSpawnOptions disables detached on Windows to avoid console flash", () => {
  const env = { TEST_VAR: "1" };
  const winOpts = buildBackgroundSpawnOptions(env, "win32");
  assert.equal(winOpts.detached, false);
  assert.equal(winOpts.windowsHide, true);
  assert.equal(winOpts.stdio, "ignore");
  assert.deepEqual(winOpts.env, env);

  for (const platform of ["linux", "darwin"] as const) {
    const unixOpts = buildBackgroundSpawnOptions(env, platform);
    assert.equal(unixOpts.detached, true);
    assert.equal(unixOpts.windowsHide, true);
    assert.equal(unixOpts.stdio, "ignore");
    assert.deepEqual(unixOpts.env, env);
  }
});

test("shouldWaitOnShutdown waits only on Windows quit or omitted reason", () => {
  assert.equal(shouldWaitOnShutdown("quit", "win32"), true);
  assert.equal(shouldWaitOnShutdown(undefined, "win32"), true);
  assert.equal(shouldWaitOnShutdown("reload", "win32"), false);
  assert.equal(shouldWaitOnShutdown("new", "win32"), false);
  assert.equal(shouldWaitOnShutdown("resume", "win32"), false);
  assert.equal(shouldWaitOnShutdown("fork", "win32"), false);

  assert.equal(shouldWaitOnShutdown("quit", "linux"), false);
  assert.equal(shouldWaitOnShutdown(undefined, "darwin"), false);
});

test("spawnAndWaitWithTimeout resolves when fast child exits", async () => {
  const start = Date.now();
  const ok = await spawnAndWaitWithTimeout(
    process.execPath,
    ["-e", "process.exit(0)"],
    2_000,
    buildBackgroundSpawnOptions(process.env),
  );
  assert.equal(ok, true);
  assert.ok(Date.now() - start < 1_500);
});

test("spawnAndWaitWithTimeout unrefs and resolves promptly on timeout", async () => {
  const start = Date.now();
  const ok = await spawnAndWaitWithTimeout(
    process.execPath,
    ["-e", "setTimeout(() => {}, 1000)"],
    100,
    buildBackgroundSpawnOptions(process.env),
  );
  const elapsed = Date.now() - start;
  assert.equal(ok, true);
  assert.ok(elapsed < 800, `Expected timeout around 100ms, got ${elapsed}ms`);
});

test("spawnAndWaitWithTimeout handles missing executable without rejecting", async () => {
  const prevHome = process.env.WAKATIME_HOME;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-sync-test-"));
  try {
    process.env.WAKATIME_HOME = tempDir;
    const ok = await spawnAndWaitWithTimeout(
      "waka-pi-nonexistent-binary-12345",
      [],
      500,
      buildBackgroundSpawnOptions(process.env),
    );
    assert.equal(ok, true);
  } finally {
    if (prevHome === undefined) {
      delete process.env.WAKATIME_HOME;
    } else {
      process.env.WAKATIME_HOME = prevHome;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
