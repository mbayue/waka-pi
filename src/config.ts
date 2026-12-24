/**
 * Portions of the home/config/environment helpers are adapted from
 * wakatime/codex-cli-wakatime (BSD-3-Clause). See NOTICE.
 * WakaTime configuration and environment path helpers.
 *
 * Reads ~/.wakatime.cfg and handles proxy, api key, debug settings, and WAKATIME_HOME.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function isWindows(): boolean {
  return os.platform() === "win32";
}

export function getHomeDirectory(): string {
  const customHome = process.env.WAKATIME_HOME?.trim();
  if (customHome && fs.existsSync(customHome)) {
    return customHome;
  }
  return process.env[isWindows() ? "USERPROFILE" : "HOME"] || os.homedir() || process.cwd();
}

export function getConfigFile(): string {
  return path.join(getHomeDirectory(), ".wakatime.cfg");
}

export function getWakatimeDir(): string {
  return path.join(getHomeDirectory(), ".wakatime");
}

export function getStateDir(): string {
  return path.join(getWakatimeDir(), "waka-pi-state");
}

export function getLogFile(): string {
  return path.join(getWakatimeDir(), "waka-pi.log");
}

/**
 * Parse an INI-style setting from WakaTime configuration text.
 */
export function parseSetting(content: string, section: string, key: string): string | undefined {
  const targetSection = section.toLowerCase();
  let activeSection = "";

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;

    if (line.startsWith("[") && line.endsWith("]")) {
      activeSection = line.slice(1, -1).trim().toLowerCase();
      continue;
    }

    if (activeSection !== targetSection) continue;

    const eqIndex = line.indexOf("=");
    if (eqIndex === -1) continue;

    const currentKey = line.slice(0, eqIndex).trim();
    if (currentKey === key) {
      return line.slice(eqIndex + 1).trim().replace(/\0/g, "");
    }
  }

  return undefined;
}

/**
 * Read setting directly from ~/.wakatime.cfg.
 */
export function getSetting(section: string, key: string): string | undefined {
  try {
    const configPath = getConfigFile();
    if (!fs.existsSync(configPath)) return undefined;
    const content = fs.readFileSync(configPath, "utf-8");
    return parseSetting(content, section, key);
  } catch {
    return undefined;
  }
}

export function isDebugEnabled(): boolean {
  return getSetting("settings", "debug")?.toLowerCase() === "true";
}

export type ApiKeySource = "api_key" | "api_key_vault_cmd" | "WAKATIME_API_KEY";

/**
 * Determine which API key source is configured using wakatime-cli precedence:
 * 1. settings.api_key / settings.apikey
 * 2. settings.api_key_vault_cmd
 * 3. WAKATIME_API_KEY environment variable
 */
export function detectApiKeySource(
  content?: string,
  env: NodeJS.ProcessEnv = process.env,
): ApiKeySource | undefined {
  if (content !== undefined) {
    const directKey =
      parseSetting(content, "settings", "api_key")?.trim() ||
      parseSetting(content, "settings", "apikey")?.trim();
    if (directKey) return "api_key";

    const vaultCmd = parseSetting(content, "settings", "api_key_vault_cmd")?.trim();
    if (vaultCmd) return "api_key_vault_cmd";
  }

  if (env.WAKATIME_API_KEY?.trim()) {
    return "WAKATIME_API_KEY";
  }

  return undefined;
}

export function getApiKeySource(): ApiKeySource | undefined {
  let content: string | undefined;
  try {
    const configPath = getConfigFile();
    if (fs.existsSync(configPath)) {
      content = fs.readFileSync(configPath, "utf-8");
    }
  } catch {
    // Ignore config read errors and fall back to env var check
  }
  return detectApiKeySource(content, process.env);
}

export function isApiKeyConfigured(): boolean {
  return Boolean(getApiKeySource());
}

export function formatApiKeyStatus(
  source?: ApiKeySource,
  configPath: string = getConfigFile(),
): string {
  const resolvedSource = arguments.length === 0 ? getApiKeySource() : source;
  switch (resolvedSource) {
    case "api_key":
      return "configured";
    case "api_key_vault_cmd":
      return "configured (via api_key_vault_cmd)";
    case "WAKATIME_API_KEY":
      return "configured (via WAKATIME_API_KEY)";
    default:
      return `missing — add api_key or api_key_vault_cmd to ${configPath}`;
  }
}

/**
 * Ensures child processes have proper environment variables set.
 */
export function getChildEnv(): NodeJS.ProcessEnv {
  if (isWindows() || process.env.HOME || process.env.WAKATIME_HOME) {
    return process.env;
  }
  return { ...process.env, WAKATIME_HOME: getHomeDirectory() };
}
