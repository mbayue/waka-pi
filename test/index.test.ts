import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { getCliLocation } from "../src/cli.js";
import wakaExtension from "../src/index.js";
import type { ExtensionAPI, ToolResultEvent } from "../src/types.js";

test("a file-edit tool_result syncs activity without sending a per-file heartbeat", async () => {
  const prevHome = process.env.WAKATIME_HOME;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-index-"));

  try {
    process.env.WAKATIME_HOME = tempDir;
    fs.writeFileSync(path.join(tempDir, ".wakatime.cfg"), "[settings]\ndebug = true\n");

    // Placeholder binary so findInstalledCli() resolves. Spawning it fails, which
    // is fine: the invocation is logged before the child starts.
    const cliPath = getCliLocation();
    fs.mkdirSync(path.dirname(cliPath), { recursive: true });
    fs.writeFileSync(cliPath, "");

    const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
    const fakeApi: ExtensionAPI = {
      on(event: string, handler: (event: any, ctx: any) => void) {
        handlers[event] = handler;
      },
      registerCommand() {},
    };

    wakaExtension(fakeApi);
    assert.ok(handlers.tool_result, "tool_result handler must be registered");
    assert.ok(handlers.agent_end, "agent_end handler must be registered");
    const logFile = path.join(tempDir, ".wakatime", "waka-pi.log");
    for (const event of [
      { toolName: "write", isError: true },
      { toolName: "update_plan" },
      { toolName: "read" },
    ]) handlers.tool_result(event, { cwd: "/repo" });
    assert.doesNotMatch(fs.readFileSync(logFile, "utf8"), /Requested AI activity sync/);

    handlers.tool_result(
      { toolName: "write", input: { path: "/repo/a.ts" } } satisfies ToolResultEvent,
      { cwd: "/repo" },
    );

    await new Promise((resolve) => setTimeout(resolve, 250));

    const log = fs.readFileSync(logFile, "utf-8");

    assert.match(log, /--sync-ai-activity/, "a file edit should trigger a transcript sync");
    assert.ok(!log.includes("--entity"), "no per-file heartbeat should be spawned");
    assert.ok(!log.includes("Sent file write heartbeat"));
    assert.equal((log.match(/Requested AI activity sync/g) ?? []).length, 1);
    handlers.agent_end({ willContinue: true }, { cwd: "/repo" });
    handlers.agent_end({ awaitingAsyncWork: true }, { cwd: "/repo" });
    assert.equal((fs.readFileSync(logFile, "utf8").match(/Requested AI activity sync/g) ?? []).length, 1);
    handlers.agent_end({}, { cwd: "/repo" });
    assert.equal((fs.readFileSync(logFile, "utf8").match(/Requested AI activity sync/g) ?? []).length, 2);
  } finally {
    if (prevHome === undefined) {
      delete process.env.WAKATIME_HOME;
    } else {
      process.env.WAKATIME_HOME = prevHome;
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
