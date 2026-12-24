import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { log, MAX_LOG_BYTES } from "../src/logger.js";

function withTempHome(run: (logFile: string) => void): void {
  const prevHome = process.env.WAKATIME_HOME;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-logger-"));
  try {
    process.env.WAKATIME_HOME = tempDir;
    fs.mkdirSync(path.join(tempDir, ".wakatime"), { recursive: true });
    run(path.join(tempDir, ".wakatime", "waka-pi.log"));
  } finally {
    if (prevHome === undefined) {
      delete process.env.WAKATIME_HOME;
    } else {
      process.env.WAKATIME_HOME = prevHome;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

test("log rotates to waka-pi.log.1 once the size cap is reached", () => {
  withTempHome((logFile) => {
    const chunk = "x".repeat(100_000);
    for (let i = 0; i < 12; i += 1) {
      log("INFO", chunk);
    }

    assert.ok(fs.existsSync(`${logFile}.1`), "expected a rotated log file");
    assert.ok(fs.statSync(logFile).size <= MAX_LOG_BYTES, "active log must stay under the cap");
  });
});

test("log keeps the newest line after rotation", () => {
  withTempHome((logFile) => {
    const chunk = "x".repeat(100_000);
    for (let i = 0; i < 12; i += 1) {
      log("INFO", chunk);
    }
    log("INFO", "newest-line-marker");

    assert.match(fs.readFileSync(logFile, "utf-8"), /newest-line-marker/);
  });
});

test("DEBUG lines are skipped entirely unless debug is enabled", () => {
  withTempHome((logFile) => {
    log("DEBUG", "hidden");
    assert.equal(fs.existsSync(logFile), false);

    fs.writeFileSync(path.join(path.dirname(path.dirname(logFile)), ".wakatime.cfg"), "[settings]\ndebug = true\n", "utf-8");
    log("DEBUG", "visible");
    assert.match(fs.readFileSync(logFile, "utf-8"), /visible/);
  });
});

test("rotation sees bytes appended by a different writer after the first log call", () => {
  withTempHome((logFile) => {
    log("INFO", "first");
    fs.appendFileSync(logFile, "x".repeat(MAX_LOG_BYTES));
    log("INFO", "after-external-append");
    assert.ok(fs.existsSync(`${logFile}.1`));
    assert.match(fs.readFileSync(logFile, "utf8"), /after-external-append/);
    assert.ok(fs.statSync(logFile).size < MAX_LOG_BYTES);
  });
});
