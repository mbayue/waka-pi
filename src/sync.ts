/**
 * Synchronization and heartbeat handling for WakaTime.
 *
 * Inspired by official WakaTime agent plugins (claude-code-wakatime, opencode-wakatime).
 */

import { execFileSync, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { findInstalledCli } from "./cli.js";
import { getChildEnv, getSetting } from "./config.js";
import { log, logException } from "./logger.js";
import { VERSION } from "./version.js";

export const SYNC_INTERVAL_MS = 60_000;
export const SHUTDOWN_SYNC_WAIT_MS = 2_000;
/** Begin termination after two minutes, as the Codex and OpenCode plugins do. */
export const CHILD_TIMEOUT_MS = 120_000;
export const CHILD_KILL_GRACE_MS = 2_000;

const FILE_EDIT_TOOLS = new Set([
  "apply_patch",
  "create",
  "edit",
  "insert",
  "multi_edit",
  "notebookedit",
  "patch",
  "replace",
  "str_replace",
  "update",
  "write",
]);

export function isFileEditTool(toolName: string): boolean {
  const name = String(toolName ?? "").toLowerCase();
  if (!name) return false;
  return FILE_EDIT_TOOLS.has(name);
}

const cachedHostVersion: Record<string, string> = {};

export function getHostVersion(editorName: string): string {
  if (cachedHostVersion[editorName]) return cachedHostVersion[editorName];

  try {
    const bin = editorName === "oh-my-pi" || editorName === "omp" ? "omp" : "pi";
    const output = execFileSync(bin, ["--version"], {
      timeout: 2000,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const match = output.match(/\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?/);
    if (match) {
      cachedHostVersion[editorName] = match[0];
      return match[0];
    }
  } catch {
    // Best-effort: host binary may not be in PATH
  }

  cachedHostVersion[editorName] = "unknown";
  return "unknown";
}

export function getUserAgent(agentName = "pi"): string {
  // 1. Explicit environment variable override
  if (process.env.WAKA_PI_USER_AGENT?.trim()) {
    return process.env.WAKA_PI_USER_AGENT.trim();
  }

  // 2. Setting from ~/.wakatime.cfg ([waka-pi] user_agent = ... or editor = ...)
  const configuredAgent = getSetting("waka-pi", "user_agent");
  if (configuredAgent?.trim()) {
    return configuredAgent.trim();
  }

  // 3. Resolve canonical editor name ("omp" or "pi")
  // Using "omp" unifies telemetry with wakatime-cli's native OMP parser
  const customEditor = getSetting("waka-pi", "editor");
  const isOmp =
    agentName.toLowerCase().includes("omp") ||
    agentName.toLowerCase().includes("oh-my-pi");

  const editor = customEditor?.trim() || (isOmp ? "omp" : "pi");
  const version = getHostVersion(editor);

  return `${editor}/${version} waka-pi/${VERSION}`;
}

function formatCommand(binary: string, args: string[]): string {
  return [binary, ...args]
    .map((arg) => (arg.includes(" ") ? `"${arg.replace(/"/g, '\\"')}"` : arg))
    .join(" ");
}

export function buildBackgroundSpawnOptions(
  env: NodeJS.ProcessEnv = getChildEnv(),
  platform: NodeJS.Platform = process.platform,
): SpawnOptions {
  return {
    // On Windows, DETACHED_PROCESS conflicts with CREATE_NO_WINDOW:
    // windowsHide is ignored and console children of wakatime-cli
    // (cmd.exe/wsl.exe) allocate a visible Windows Terminal window.
    detached: platform !== "win32",
    stdio: "ignore",
    windowsHide: true,
    env,
  };
}

export function shouldWaitOnShutdown(
  reason?: string,
  _platform: NodeJS.Platform = process.platform,
): boolean {
  return !reason || reason === "quit";
}

export function spawnAndWaitWithTimeout(
  binary: string,
  args: string[],
  waitMs: number,
  options: SpawnOptions = buildBackgroundSpawnOptions(),
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let child: ReturnType<typeof spawn>;

    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      child?.unref();
      finish(true);
    }, waitMs);
    timer.unref?.();

    try {
      child = spawn(binary, args, options);
      child.once("close", () => finish(true));
      child.once("error", (error) => {
        logException("WARN", error);
        finish(true);
      });
    } catch (error) {
      logException("WARN", error);
      finish(false);
    }
  });
}

interface SyncRequest {
  key: string;
  cliPath: string;
  args: string[];
  force: boolean;
  detached: boolean;
}

interface ActiveSync {
  child?: ChildProcess;
  timeout?: ReturnType<typeof setTimeout>;
  grace?: ReturnType<typeof setTimeout>;
}

interface SchedulerOptions {
  now?: () => number;
  spawnChild?: (binary: string, args: string[], options: SpawnOptions) => ChildProcess;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  logger?: typeof log;
  environment?: () => NodeJS.ProcessEnv;
}

/**
 * One worker per extension process. Keep one dirty request per project/editor
 * rather than enqueueing each tool event, and only release ownership on close.
 */
export function createSyncScheduler({
  now = Date.now,
  spawnChild = spawn,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  logger = log,
  environment = getChildEnv,
}: SchedulerOptions = {}) {
  const pending = new Map<string, SyncRequest>();
  const idleWaiters = new Set<() => void>();
  let active: ActiveSync | undefined;
  let wake: ReturnType<typeof setTimeout> | undefined;
  let lastStartedAt = -Infinity;

  function notifyIdle() {
    if (!active && pending.size === 0) {
      for (const finish of idleWaiters) finish();
    }
  }

  function pump(): void {
    if (wake) {
      clearTimer(wake);
      wake = undefined;
    }
    if (active) return;
    const request = [...pending.values()].find((item) => item.force) ?? pending.values().next().value;
    if (!request) {
      notifyIdle();
      return;
    }
    const delay = request.force ? 0 : Math.max(0, lastStartedAt + SYNC_INTERVAL_MS - now());
    if (delay > 0) {
      wake = setTimer(pump, delay);
      wake.unref?.();
      return;
    }
    pending.delete(request.key);
    lastStartedAt = now();
    const job: ActiveSync = {};
    active = job;
    function finish() {
      if (active !== job) return;
      if (job.timeout) clearTimer(job.timeout);
      if (job.grace) clearTimer(job.grace);
      active = undefined;
      pump();
    }
    try {
      logger("INFO", "Starting AI activity sync");
      logger("DEBUG", `Running wakatime-cli: ${formatCommand(request.cliPath, request.args)}`);
      const options = request.detached
        ? buildBackgroundSpawnOptions(environment())
        : { windowsHide: true, stdio: "ignore" as const, env: environment() };
      const child = job.child = spawnChild(request.cliPath, request.args, options);
      child.once("error", (error) => {
        // A kill can emit an error after a successful spawn. The close event
        // still owns completion, including when spawning itself fails.
        logger("WARN", `wakatime-cli error: ${error.message}`);
      });
      child.once("close", (code, signal) => {
        if (code !== 0) logger("WARN", `wakatime-cli closed (code=${code}, signal=${signal ?? "none"})`);
        finish();
      });
      function requestKill(signal: NodeJS.Signals) {
        try {
          if (!child.kill(signal)) logger("WARN", `wakatime-cli did not accept ${signal}; waiting for close`);
        } catch (error) {
          logger("WARN", `Could not send ${signal} to wakatime-cli: ${String(error)}`);
        }
      }
      job.timeout = setTimer(() => {
        if (active !== job) return;
        logger("WARN", `wakatime-cli exceeded ${CHILD_TIMEOUT_MS}ms; requesting termination`);
        requestKill("SIGTERM");
        if (active !== job) return;
        job.grace = setTimer(() => {
          if (active !== job) return;
          requestKill("SIGKILL");
          if (active === job) {
            logger("WARN", "Waiting for timed-out wakatime-cli to close before starting another sync");
            child.unref();
          }
        }, CHILD_KILL_GRACE_MS);
        job.grace.unref?.();
      }, CHILD_TIMEOUT_MS);
      job.timeout.unref?.();
      if (request.detached) child.unref();
    } catch (error) {
      logger("WARN", `Could not start wakatime-cli: ${String(error)}`);
      finish();
    }
  }

  function request(item: SyncRequest): void {
    const previous = pending.get(item.key);
    pending.set(item.key, {
      ...item,
      force: item.force || previous?.force === true,
      detached: item.detached || previous?.detached === true,
    });
    pump();
  }

  async function waitForIdle(waitMs: number): Promise<boolean> {
    if (!active && pending.size === 0) return true;
    if (waitMs <= 0) return false;
    return new Promise((resolve) => {
      const finish = () => {
        clearTimer(timer);
        idleWaiters.delete(finish);
        resolve(true);
      };
      const timer = setTimer(() => {
        idleWaiters.delete(finish);
        resolve(false);
      }, waitMs);
      idleWaiters.add(finish);
    });
  }

  function release() {
    active?.child?.unref();
    wake?.unref?.();
  }

  return { request, waitForIdle, release };
}

const scheduler = createSyncScheduler();

export function buildSyncArgs(cwd: string | undefined, agentName = "pi"): string[] {
  const args = ["--sync-ai-activity", "--plugin", getUserAgent(agentName)];
  if (cwd) {
    args.push("--project-folder", cwd);
  }
  return args;
}

/** Queue a prompt, edit, or explicit sync without overlapping another child. */
export function triggerSync(cwd?: string, force = false, agentName = "pi", detached = false): boolean {
  const cliPath = findInstalledCli();
  if (!cliPath) {
    log("WARN", "wakatime-cli not found; skipped sync.");
    return false;
  }
  const args = buildSyncArgs(cwd, agentName);
  log("DEBUG", `Requested AI activity sync for ${cwd || "workspace"}${force ? " (forced)" : ""}`);
  scheduler.request({ key: JSON.stringify([cwd ?? "", agentName]), cliPath, args, force, detached });
  return true;
}

/**
 * A final flush uses the same worker. On an actual quit, wait only briefly;
 * a running child may finish in the background, but a pending trailing sync
 * is best effort if the host exits before that child closes.
 */
export async function triggerShutdownSync(
  cwd?: string,
  agentName = "pi",
  reason?: string,
  waitMs = SHUTDOWN_SYNC_WAIT_MS,
): Promise<boolean> {
  const quitting = shouldWaitOnShutdown(reason);
  if (!triggerSync(cwd, true, agentName, quitting)) return false;
  if (quitting) {
    if (!(await scheduler.waitForIdle(waitMs))) {
      log("DEBUG", "Shutdown sync still pending; releasing host after the wait budget");
      scheduler.release();
    }
  }
  return true;
}
