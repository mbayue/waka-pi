import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  buildBackgroundSpawnOptions,
  buildSyncArgs,
  CHILD_TIMEOUT_MS,
  CHILD_KILL_GRACE_MS,
  SYNC_INTERVAL_MS,
  createSyncScheduler,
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
  assert.equal(isFileEditTool("update_plan"), false);
  assert.equal(isFileEditTool("create_task"), false);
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

test("shouldWaitOnShutdown waits on actual quit or omitted reason, on all platforms", () => {
  assert.equal(shouldWaitOnShutdown("quit", "win32"), true);
  assert.equal(shouldWaitOnShutdown(undefined, "win32"), true);
  assert.equal(shouldWaitOnShutdown("reload", "win32"), false);
  assert.equal(shouldWaitOnShutdown("new", "win32"), false);
  assert.equal(shouldWaitOnShutdown("resume", "win32"), false);
  assert.equal(shouldWaitOnShutdown("fork", "win32"), false);

  assert.equal(shouldWaitOnShutdown("quit", "linux"), true);
  assert.equal(shouldWaitOnShutdown(undefined, "darwin"), true);
  assert.equal(shouldWaitOnShutdown("reload", "linux"), false);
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

test("buildSyncArgs keeps transcript parsing enabled and omits --write", () => {
  const args = buildSyncArgs("/repo", "omp");
  assert.deepEqual(args.slice(0, 2), ["--sync-ai-activity", "--plugin"]);
  assert.ok(!args.includes("--write"));
  assert.ok(!args.includes("--sync-ai-disabled"), "the sync itself is what parses transcripts");
  assert.equal(args[args.indexOf("--project-folder") + 1], "/repo");
});

test("buildSyncArgs omits --project-folder without a cwd", () => {
  assert.ok(!buildSyncArgs(undefined, "pi").includes("--project-folder"));
});

test("CHILD_TIMEOUT_MS begins termination at the configured deadline", () => {
  assert.equal(CHILD_TIMEOUT_MS, 120_000);
});

class FakeChild extends EventEmitter {
  signals: NodeJS.Signals[] = [];
  unrefs = 0;
  killResult = true;
  kill(signal: NodeJS.Signals) { this.signals.push(signal); return this.killResult; }
  unref() { this.unrefs++; }
  close(code = 0) { this.emit("close", code, null); }
}

function fakeScheduler() {
  let now = 10_000;
  type Task = { at: number; callback: () => void; unref: () => void };
  const timers = new Set<Task>();
  const children: FakeChild[] = [];
  const commands: string[][] = [];
  const warnings: string[] = [];
  const clock = {
    advance(ms: number) {
      const until = now + ms;
      while (true) {
        const next = [...timers].sort((a,b) => a.at-b.at)[0];
        if (!next || next.at > until) break;
        now = next.at;
        timers.delete(next);
        next.callback();
      }
      now = until;
    },
  };
  const scheduler = createSyncScheduler({
    now: () => now,
    environment: () => ({}),
    spawnChild: (_binary, args) => {
      const child = new FakeChild();
      children.push(child);
      commands.push(args);
      return child as unknown as ChildProcess;
    },
    logger: (level, message) => { if (level === "WARN") warnings.push(message); },
    setTimer: ((callback: () => void, delay = 0) => {
      const task: Task = { at: now + delay, callback, unref() {} };
      timers.add(task);
      return task;
    }) as unknown as typeof setTimeout,
    clearTimer: ((task: Task) => timers.delete(task)) as unknown as typeof clearTimeout,
  });
  const request = (key = "A", force = false, detached = false) => {
    scheduler.request({ key, cliPath: "fake-cli", args: [key], force, detached });
  };
  return { ...scheduler, request, clock, children, commands, warnings };
}

test("single worker preserves a trailing automatic request and collapses repeated edits", () => {
  const f = fakeScheduler();
  f.request();
  f.clock.advance(SYNC_INTERVAL_MS + 1);
  for (let i = 0; i < 5; i++) f.request();
  assert.equal(f.children.length, 1);
  f.children[0].close();
  assert.equal(f.children.length, 2);
  f.children[1].close();
  f.clock.advance(SYNC_INTERVAL_MS + 1);
  assert.equal(f.children.length, 2);
});

test("automatic requests arriving before the interval wait and still run later", () => {
  const f = fakeScheduler();
  f.request();
  f.request();
  f.children[0].close();
  f.clock.advance(SYNC_INTERVAL_MS - 1);
  assert.equal(f.children.length, 1);
  f.clock.advance(1);
  assert.equal(f.children.length, 2);
});

test("forced operations bypass the throttle, not active ownership; projects stay distinct", () => {
  const f = fakeScheduler();
  f.request("A");
  f.request("A", true);
  f.request("A");
  f.request("B", true);
  assert.equal(f.children.length, 1);
  f.children[0].close();
  assert.deepEqual(f.commands, [["A"], ["A"]]);
  f.children[1].close();
  assert.deepEqual(f.commands, [["A"], ["A"], ["B"]]);
});

test("termination failure never permits a replacement child until close", () => {
  const f = fakeScheduler();
  f.request();
  const hung = f.children[0];
  hung.killResult = false;
  f.request("B", true);
  f.clock.advance(CHILD_TIMEOUT_MS);
  assert.deepEqual(hung.signals, ["SIGTERM"]);
  assert.equal(f.children.length, 1);
  hung.emit("error", new Error("failed kill"));
  f.clock.advance(CHILD_KILL_GRACE_MS);
  assert.deepEqual(hung.signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(hung.unrefs, 1);
  assert.equal(f.children.length, 1);
  assert.ok(f.warnings.some((line) => line.includes("waiting for close")));
  hung.close(1);
  assert.equal(f.children.length, 2);
});

test("shutdown flush shares the worker and has a bounded wait", async () => {
  const f = fakeScheduler();
  f.request();
  f.request("A", true, true);
  const waiting = f.waitForIdle(2_000);
  f.clock.advance(2_000);
  assert.equal(await waiting, false);
  f.release();
  assert.equal(f.children[0].unrefs, 1);
  assert.equal(f.children.length, 1);
  f.children[0].close();
  assert.equal(f.children.length, 2);
  assert.equal(f.children[1].unrefs, 1);
  const done = f.waitForIdle(2_000);
  f.children[1].close();
  assert.equal(await done, true);
});
