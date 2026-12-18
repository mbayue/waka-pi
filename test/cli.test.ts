import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  compareVersions,
  formatProgressBar,
  formatTodaySummary,
  getJson,
  mapArchitecture,
  mapOsName,
  safeJoin,
} from "../src/cli.js";

test("mapOsName normalizes OS names", () => {
  assert.equal(mapOsName("win32"), "windows");
  assert.equal(mapOsName("darwin"), "darwin");
  assert.equal(mapOsName("linux"), "linux");
});

test("mapArchitecture maps Node architectures to Go arch tags", () => {
  assert.equal(mapArchitecture("x64"), "amd64");
  assert.equal(mapArchitecture("ia32"), "386");
  assert.equal(mapArchitecture("arm64"), "arm64");
});

test("compareVersions compares semver-like strings", () => {
  assert.equal(compareVersions("1.2.0", "1.2.0"), 0);
  assert.equal(compareVersions("1.3.0", "1.2.0"), 1);
  assert.equal(compareVersions("1.2.0", "1.3.0"), -1);
  assert.equal(compareVersions("v2.28.4", "v2.28.3"), 1);
  assert.equal(compareVersions("v2.0.0", "1.9.9"), 1);
  assert.equal(compareVersions("v1.0.6", "1.0.5"), 1);
});

test("safeJoin prevents zip directory traversal", () => {
  const root = process.cwd();
  assert.throws(() => {
    safeJoin(root, "../../etc/passwd");
  }, /Refusing to extract outside target directory/);
});

test("formatProgressBar creates filled and empty boxes properly", () => {
  assert.equal(formatProgressBar(0), "□□□□□□□□□□");
  assert.equal(formatProgressBar(50), "■■■■■□□□□□");
  assert.equal(formatProgressBar(100), "■■■■■■■■■■");
  assert.equal(formatProgressBar(-10), "□□□□□□□□□□");
  assert.equal(formatProgressBar(120), "■■■■■■■■■■");
});

test("formatTodaySummary formats full stats summary", () => {
  const summary = formatTodaySummary({
    range: { text: "Wed Nov 11th 2026" },
    grand_total: { text: "1 hr 38 mins", total_seconds: 5932 },
    projects: [
      { name: "wakaPi", percent: 60, text: "1 hr" },
      { name: "really-long-project-name-exceeding-limit", percent: 40, text: "38 mins" },
    ],
    languages: [{ name: "TypeScript", percent: 100, text: "1 hr 38 mins" }],
    categories: [{ name: "AI Coding", percent: 99.8, text: "1 hr 38 mins" }],
  });

  assert.match(summary, /Today's WakaTime: 1 hr 38 mins \(Wed Nov 11th 2026\)/);
  assert.match(summary, /Projects/);
  assert.match(summary, /wakaPi/);
  assert.match(summary, /really-long-p…/);
  assert.match(summary, /Languages/);
  assert.match(summary, /TypeScript/);
  assert.match(summary, /Categories/);
  assert.match(summary, /AI Coding/);
});

test("formatTodaySummary handles zero activity gracefully", () => {
  const summary = formatTodaySummary({
    range: { text: "Wed Nov 11th 2026" },
    grand_total: { text: "0 secs", total_seconds: 0 },
  });

  assert.match(summary, /Today's WakaTime: 0 secs \(Wed Nov 11th 2026\)/);
  assert.match(summary, /No activity recorded yet today\./);
});

test("formatTodaySummary aligns progress bars for long durations", () => {
  const summary = formatTodaySummary({
    range: { text: "Fri Dec 18th 2026" },
    grand_total: { text: "10 hrs 45 mins", total_seconds: 38700 },
    projects: [
      { name: "svc-bsn", percent: 89, text: "10 hrs 5 mins" },
      { name: "wakaPi", percent: 9, text: "24 mins" },
    ],
    languages: [
      { name: "Java", percent: 72, text: "4 hrs 12 mins" },
      { name: "XML", percent: 2, text: "3 mins" },
    ],
    categories: [{ name: "AI Coding", percent: 97, text: "10 hrs 20 mins" }],
  });

  const barColumns = summary
    .split("\n")
    .filter((line) => line.trimStart().startsWith("•"))
    .map((line) => line.search(/[■□]/));

  assert.equal(barColumns.length, 5);
  assert.ok(barColumns[0] > 0);
  for (const col of barColumns) {
    assert.equal(col, barColumns[0]);
  }
});

test("getJson enforces overall timeout on stalled HTTP server", async () => {
  const server = http.createServer((_req, _res) => {
    // Intentionally hang without sending headers
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const start = Date.now();
    await assert.rejects(() => getJson(`http://127.0.0.1:${port}/`, 100), /timed out/i);
    assert.ok(Date.now() - start < 1_000);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("getJson enforces wall-clock deadline on trickling response body", async () => {
  const intervals = new Set<ReturnType<typeof setInterval>>();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write("{");
    const iv = setInterval(() => {
      if (!res.destroyed) res.write(" ");
    }, 30);
    intervals.add(iv);
    res.on("close", () => {
      clearInterval(iv);
      intervals.delete(iv);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const start = Date.now();
    await assert.rejects(() => getJson(`http://127.0.0.1:${port}/`, 120), /timed out/i);
    assert.ok(Date.now() - start < 1_000);
  } finally {
    for (const iv of intervals) clearInterval(iv);
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
