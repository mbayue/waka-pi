/**
 * Notify-only plugin update checker for waka-pi.
 *
 * Checks https://registry.npmjs.org/waka-pi/latest once every 24h in the background
 * and caches the result under ~/.wakatime/waka-pi-state/plugin-update-check.json.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { compareVersions, ensureWakatimeCli, getCurrentCliVersion, getJson } from "./cli.js";
import { getSetting, getStateDir } from "./config.js";
import { logException } from "./logger.js";
import { VERSION } from "./version.js";

export const NPM_LATEST_URL = "https://registry.npmjs.org/waka-pi/latest";
export const PLUGIN_UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const PLUGIN_UPDATE_TIMEOUT_MS = 3_000;

export interface PluginUpdateCache {
  latest?: string;
  checkedAt: number;
}

export interface PluginUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
}

export interface CheckUpdateOptions {
  force?: boolean;
  currentVersion?: string;
  now?: number;
  fetchLatest?: () => Promise<string | undefined>;
  cacheFile?: string;
  disabled?: boolean;
}

export function isUpdateCheckDisabled(
  env: NodeJS.ProcessEnv = process.env,
  configValue?: string,
): boolean {
  const envVal = env.WAKA_PI_NO_UPDATE_CHECK?.trim().toLowerCase();
  if (envVal === "1" || envVal === "true") {
    return true;
  }
  const resolvedConfig = arguments.length < 2 ? getSetting("waka-pi", "check_updates") : configValue;
  return resolvedConfig?.trim().toLowerCase() === "false";
}

export function getUpgradeHint(agentName = "pi"): string {
  const name = agentName.toLowerCase();
  if (name === "omp" || name === "oh-my-pi") {
    return "omp plugin upgrade waka-pi";
  }
  if (name === "cli") {
    return "pi update / omp plugin upgrade waka-pi";
  }
  return "pi update";
}

export function formatUpdateNotice(info: PluginUpdateInfo, agentName = "pi"): string {
  return `Update available: waka-pi v${info.currentVersion} → v${info.latestVersion} (run ${getUpgradeHint(agentName)})`;
}

export function getPluginUpdateCacheFile(): string {
  return path.join(getStateDir(), "plugin-update-check.json");
}

export function readPluginUpdateCache(filePath = getPluginUpdateCacheFile()): PluginUpdateCache | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined;
    const raw = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<PluginUpdateCache>;
    if (typeof parsed.checkedAt === "number" && Number.isFinite(parsed.checkedAt)) {
      const latest =
        typeof parsed.latest === "string" && parsed.latest.trim().length > 0
          ? parsed.latest.trim()
          : undefined;
      return latest ? { latest, checkedAt: parsed.checkedAt } : { checkedAt: parsed.checkedAt };
    }
  } catch {
    // Ignore malformed or unreadable cache
  }
  return undefined;
}

export function writePluginUpdateCache(
  cache: PluginUpdateCache,
  filePath = getPluginUpdateCacheFile(),
): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(cache), "utf-8");
  } catch (error) {
    logException("DEBUG", error);
  }
}

export function isCacheFresh(
  cache: PluginUpdateCache | undefined,
  now = Date.now(),
  intervalMs = PLUGIN_UPDATE_CHECK_INTERVAL_MS,
): boolean {
  if (!cache) return false;
  return now >= cache.checkedAt && now - cache.checkedAt < intervalMs;
}

export async function fetchLatestPluginVersion(
  timeoutMs = PLUGIN_UPDATE_TIMEOUT_MS,
): Promise<string | undefined> {
  try {
    const response = await getJson(NPM_LATEST_URL, timeoutMs);
    if (response.statusCode !== 200) return undefined;
    const version = response.body?.version;
    if (typeof version === "string" && version.trim().length > 0) {
      return version.trim();
    }
    return undefined;
  } catch (error) {
    logException("DEBUG", error);
    return undefined;
  }
}

export async function checkForPluginUpdate(
  options: CheckUpdateOptions = {},
): Promise<PluginUpdateInfo | undefined> {
  if (options.disabled ?? isUpdateCheckDisabled()) {
    return undefined;
  }

  const currentVersion = options.currentVersion ?? VERSION;
  const now = options.now ?? Date.now();
  const cacheFile = options.cacheFile ?? getPluginUpdateCacheFile();
  const cached = readPluginUpdateCache(cacheFile);

  let latestVersion: string | undefined;
  if (!options.force && isCacheFresh(cached, now)) {
    latestVersion = cached?.latest;
  } else {
    const fetcher = options.fetchLatest ?? (() => fetchLatestPluginVersion());
    latestVersion = await fetcher().catch(() => undefined);
    if (latestVersion) {
      writePluginUpdateCache({ latest: latestVersion, checkedAt: now }, cacheFile);
    } else {
      // Back off on offline/network errors so subsequent calls do not repeatedly stall
      const backoffCache: PluginUpdateCache = cached?.latest
        ? { latest: cached.latest, checkedAt: now }
        : { checkedAt: now };
      writePluginUpdateCache(backoffCache, cacheFile);
      if (!options.force) {
        latestVersion = cached?.latest;
      }
    }
  }

  if (!latestVersion) {
    return undefined;
  }

  return {
    currentVersion,
    latestVersion,
    updateAvailable: compareVersions(latestVersion, currentVersion) > 0,
  };
}

export async function performUpdate(agentName = "pi"): Promise<string> {
  const disabled = isUpdateCheckDisabled();
  const [cliPath, updateInfo] = await Promise.all([
    ensureWakatimeCli({ checkLatest: true, forceCheck: true }),
    disabled
      ? Promise.resolve(undefined)
      : checkForPluginUpdate({ force: true, disabled: false }).catch(() => undefined),
  ]);
  const cliVersion = (await getCurrentCliVersion(cliPath).catch(() => "")) || "installed";
  const lines = [`wakatime-cli ${cliVersion} at ${cliPath}`];

  if (disabled) {
    lines.push("waka-pi update check skipped (disabled via config/env)");
  } else if (updateInfo?.updateAvailable) {
    lines.push(formatUpdateNotice(updateInfo, agentName));
  } else if (updateInfo) {
    lines.push(`waka-pi v${VERSION} is up to date`);
  } else {
    lines.push(`waka-pi v${VERSION} (could not reach npm to check for updates)`);
  }

  return lines.join("\n");
}
