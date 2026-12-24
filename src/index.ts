/**
 * waka-pi — WakaTime extension for Pi and Oh-My-Pi (omp) coding agents.
 */

import { ensureWakatimeCli, findInstalledCli, getCliLocation, getCurrentCliVersion, getTodaySummary, getTodayTime } from "./cli.js";
import { formatApiKeyStatus, getConfigFile, getHomeDirectory, getLogFile, isApiKeyConfigured } from "./config.js";
import { formatLogTail, log, logException } from "./logger.js";
import { isFileEditTool, triggerShutdownSync, triggerSync } from "./sync.js";
import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from "./types.js";
import { checkForPluginUpdate, formatUpdateNotice, getUpgradeHint, performUpdate } from "./update.js";
import { VERSION } from "./version.js";

const WAKATIME_HELP = [
  "Usage: /wakatime [subcommand]",
  "  status            Show plugin version, CLI status, API key, and today's total",
  "  today             Show today's WakaTime breakdown by project, language, and category",
  "  sync              Request a background AI activity sync",
  "  update | install  Update wakatime-cli and check for waka-pi updates",
  "  log               Show the last 20 lines of waka-pi.log",
  "  help              Show this help message",
].join("\n");

let apiKeyWarned = false;

function detectAgentName(): string {
  const execPath = (process.argv[1] || "").toLowerCase();
  if (execPath.includes("omp") || execPath.includes("oh-my-pi")) {
    return "omp";
  }
  return "pi";
}

function notify(ctx: ExtensionContext, message: string): void {
  if (ctx.hasUI && ctx.ui) {
    ctx.ui.notify(message, "info");
  } else {
    log("INFO", message.replace(/\n/g, " | "));
  }
}

async function handleStatusCommand(ctx: ExtensionContext, agentName: string): Promise<void> {
  const installed = findInstalledCli();
  const cliPath = installed ?? getCliLocation();
  let cliVersion = "not installed";
  let todayTime = "unavailable";

  const updatePromise = checkForPluginUpdate().catch(() => undefined);

  if (installed) {
    try {
      cliVersion = (await getCurrentCliVersion(cliPath)) || "unknown";
      todayTime = await getTodayTime(cliPath);
    } catch {
      cliVersion = "unknown";
    }
  }

  const updateInfo = await updatePromise;

  log("INFO", `Status checked via /wakatime status`);
  notify(
    ctx,
    [
      `waka-pi/${VERSION} · running on ${agentName}`,
      ...(updateInfo?.updateAvailable
        ? [`update: v${updateInfo.latestVersion} available — run ${getUpgradeHint(agentName)}`]
        : []),
      `today's coding: ${todayTime}`,
      `wakatime-cli: ${cliVersion} (${cliPath})`,
      `api_key: ${formatApiKeyStatus()}`,
      `wakatime home: ${getHomeDirectory()}`,
      `log: ${getLogFile()}`,
    ].join("\n"),
  );
}

export default function wakaExtension(pi: ExtensionAPI): void {
  const agentName = detectAgentName();
  let updateNotified = false;
  let sessionGeneration = 0;
  log("INFO", `Initializing waka-pi v${VERSION} for ${agentName}`);

  // 1. Session start: ensure CLI is installed, check for updates in background
  pi.on("session_start", (_event, ctx) => {
    void ensureWakatimeCli({ checkLatest: true }).catch((error) => {
      logException("WARN", error);
    });

    const currentGeneration = sessionGeneration;
    void checkForPluginUpdate()
      .then((info) => {
        if (currentGeneration === sessionGeneration && info?.updateAvailable && !updateNotified) {
          updateNotified = true;
          notify(ctx, formatUpdateNotice(info, agentName));
        }
      })
      .catch((error) => {
        logException("DEBUG", error);
      });

    if (!apiKeyWarned && !isApiKeyConfigured()) {
      apiKeyWarned = true;
      log("WARN", `No api_key or api_key_vault_cmd configured in ${getConfigFile()} (or WAKATIME_API_KEY env var). Get one at https://wakatime.com/settings/api-key`);
    }
  });

  // 2. User prompt submitted
  pi.on("before_agent_start", (event, ctx) => {
    if (event.messageType === "user" || !event.messageType) {
      triggerSync(ctx.cwd, false, agentName);
    }
  });

  // 3. Tool executed: file edits refresh AI activity via the transcript sync
  pi.on("tool_result", (event: ToolResultEvent, ctx) => {
    if (!event.isError && isFileEditTool(event.toolName)) {
      triggerSync(ctx.cwd, false, agentName);
    }
  });

  // A settled turn may contain final token/response data after the last edit.
  pi.on("agent_end", (event, ctx) => {
    if (!event?.willContinue && !event?.awaitingAsyncWork) {
      triggerSync(ctx.cwd, false, agentName);
    }
  });

  // 4. Session shutdown: final flush sync
  pi.on("session_shutdown", (event, ctx) => {
    sessionGeneration += 1;
    updateNotified = false;
    return triggerShutdownSync(ctx.cwd, agentName, event?.reason);
  });

  // 5. Slash command /wakatime
  pi.registerCommand("wakatime", {
    description: "WakaTime: status, today, sync, update, log, help",
    handler: async (args: string, ctx) => {
      const subcommand = args.trim().split(/\s+/)[0]?.toLowerCase() || "status";
      try {
        switch (subcommand) {
          case "sync": {
            const started = triggerSync(ctx.cwd, true, agentName);
            notify(
              ctx,
              started
                ? "WakaTime sync requested"
                : "wakatime-cli is not installed yet; run /wakatime install",
            );
            return;
          }

          case "install":
          case "update": {
            notify(ctx, "Checking wakatime-cli and waka-pi updates…");
            notify(ctx, await performUpdate(agentName));
            return;
          }

          case "today": {
            const installed = findInstalledCli();
            if (!installed) {
              notify(ctx, "wakatime-cli is not installed yet; run /wakatime install");
              return;
            }
            const summary = await getTodaySummary(installed);
            notify(ctx, summary);
            return;
          }

          case "log": {
            notify(ctx, formatLogTail());
            return;
          }

          case "status": {
            await handleStatusCommand(ctx, agentName);
            return;
          }

          case "help":
          case "-h":
          case "--help": {
            notify(ctx, WAKATIME_HELP);
            return;
          }

          default: {
            notify(ctx, `Unknown subcommand: "${subcommand}".\n\n${WAKATIME_HELP}`);
            return;
          }
        }
      } catch (error) {
        logException("ERROR", error);
        notify(
          ctx,
          `WakaTime command failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  });
}
