#!/usr/bin/env node
import { findInstalledCli, getCliLocation, getCurrentCliVersion, getTodaySummary, getTodayTime } from "../dist/cli.js";
import { formatApiKeyStatus, getHomeDirectory, getLogFile } from "../dist/config.js";
import { formatLogTail, logException } from "../dist/logger.js";
import { triggerShutdownSync } from "../dist/sync.js";
import { checkForPluginUpdate, getUpgradeHint, performUpdate } from "../dist/update.js";
import { VERSION } from "../dist/version.js";

const args = process.argv.slice(2);
const flag = args[0]?.toLowerCase();

async function main() {
  try {
    if (!flag || flag === "--help" || flag === "-h") {
      console.log(`waka-pi v${VERSION} — WakaTime CLI integration for Pi & Oh-My-Pi`);
      console.log(`
Usage:
  waka-pi --status              Check installation and API key status
  waka-pi --today               Show today's tracked coding time
  waka-pi --sync [dir]          Trigger AI activity sync for project directory
  waka-pi --install, --update   Update wakatime-cli binary and check for waka-pi updates
  waka-pi --log                 Show last 20 lines of waka-pi.log
  waka-pi --version             Show waka-pi plugin version
`);
      return;
    }

    if (flag === "--version" || flag === "-v") {
      console.log(VERSION);
      return;
    }

    if (flag === "--install" || flag === "--update") {
      console.log("Checking wakatime-cli and waka-pi updates…");
      console.log(await performUpdate("cli"));
      return;
    }

    if (flag === "--log") {
      console.log(formatLogTail());
      return;
    }

    if (flag === "--sync") {
      const targetDir = args[1] || process.cwd();
      console.log(`Syncing AI activity for: ${targetDir}…`);
      // Give a Windows non-detached child a bounded chance to start before
      // the short-lived terminal wrapper exits; long parses can continue.
      const started = await triggerShutdownSync(targetDir, "cli", "quit");
      console.log(started ? "Sync requested in background." : "Could not trigger sync.");
      return;
    }

    if (flag === "--today") {
      const installed = findInstalledCli();
      if (!installed) {
        console.error("wakatime-cli is not installed. Run waka-pi --install first.");
        process.exitCode = 1;
        return;
      }
      const summary = await getTodaySummary(installed);
      console.log(summary);
      return;
    }

    if (flag === "--status") {
      const installed = findInstalledCli();
      const cliPath = installed ?? getCliLocation();
      let cliVer = "not installed";
      let todayTime = "unavailable";
      const updatePromise = checkForPluginUpdate().catch(() => undefined);
      if (installed) {
        cliVer = (await getCurrentCliVersion(cliPath).catch(() => "")) || "unknown";
        todayTime = await getTodayTime(cliPath);
      }
      const updateInfo = await updatePromise;

      console.log(`waka-pi:       v${VERSION}`);
      if (updateInfo?.updateAvailable) {
        console.log(`update:        v${updateInfo.latestVersion} available (run ${getUpgradeHint("cli")})`);
      }
      console.log(`today:         ${todayTime}`);
      console.log(`wakatime-cli:  ${cliVer} (${cliPath})`);
      console.log(`api_key:       ${formatApiKeyStatus()}`);
      console.log(`wakatime home: ${getHomeDirectory()}`);
      console.log(`log file:      ${getLogFile()}`);
      return;
    }

    console.error(`Unknown argument: ${flag}. Use --help for usage.`);
    process.exitCode = 1;
  } catch (err) {
    logException("ERROR", err);
    console.error(`waka-pi error: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}

void main();
