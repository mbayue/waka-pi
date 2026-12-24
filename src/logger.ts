/**
 * Logger for waka-pi plugin.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { getLogFile, isDebugEnabled } from "./config.js";

export type LogLevel = "DEBUG" | "INFO" | "WARN" | "ERROR";

/** Rotate the log once it reaches this size, keeping one previous file. */
export const MAX_LOG_BYTES = 1_000_000;

function rotateIfNeeded(file: string, incoming: number): void {
  try {
    // Other Pi/OMP processes can write or rotate the same file. Never
    // rely on a process-local size cache for a shared log.
    const bytes = fs.statSync(file).size;
    if (bytes + incoming <= MAX_LOG_BYTES) return;
    fs.renameSync(file, `${file}.1`);
  } catch {
    // Best effort: another writer may rotate first, or a file may be open.
    // Do not remove the previous log before a successful rename.
  }
}

export function log(level: LogLevel, message: string): void {
  if (level === "DEBUG" && !isDebugEnabled()) return;
  try {
    const file = getLogFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = `[${new Date().toISOString()}][${level}] ${message}\n`;
    const bytes = Buffer.byteLength(line);
    rotateIfNeeded(file, bytes);
    fs.appendFileSync(file, line);
  } catch {
    // Non-blocking fallback; never crash the agent runtime
  }
}

export function logException(level: LogLevel, error: unknown): void {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  log(level, message);
}

export function formatLogTail(lines = 20, logPath = getLogFile()): string {
  if (!fs.existsSync(logPath)) {
    return `No log found yet: ${logPath}`;
  }
  const tail = fs
    .readFileSync(logPath, "utf-8")
    .trimEnd()
    .split(/\r?\n/)
    .slice(-lines)
    .join("\n");
  return `${logPath} (last ${lines} lines):\n${tail}`;
}
