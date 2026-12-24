import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  compareVersions,
  downloadToFile,
  DOWNLOAD_TIMEOUT_MS,
  extractZip,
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

/** Minimal stored-entry ZIP writer, enough to exercise extractZip. */
function buildZip(entries: { name: string; data: string }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf-8");
    const data = Buffer.from(entry.data, "utf-8");

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const record = Buffer.concat([local, nameBuf, data]);
    locals.push(record);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10); // stored
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuf]));

    offset += record.length;
  }

  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralDir, eocd]);
}

test("extractZip writes stored entries to the output directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-zip-"));
  try {
    const zip = path.join(dir, "release.zip");
    fs.writeFileSync(zip, buildZip([{ name: "wakatime-cli-windows-amd64.exe", data: "binary" }]));

    const out = path.join(dir, "out");
    extractZip(zip, out);

    assert.equal(
      fs.readFileSync(path.join(out, "wakatime-cli-windows-amd64.exe"), "utf-8"),
      "binary",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("extractZip refuses entries that escape the output directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-zip-evil-"));
  try {
    const zip = path.join(dir, "evil.zip");
    fs.writeFileSync(zip, buildZip([{ name: "../escaped.txt", data: "pwned" }]));

    assert.throws(() => extractZip(zip, path.join(dir, "out")), /Refusing to extract outside/);
    assert.equal(fs.existsSync(path.join(dir, "escaped.txt")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("extractZip rejects a truncated archive", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-zip-bad-"));
  try {
    const zip = path.join(dir, "bad.zip");
    fs.writeFileSync(zip, Buffer.from("not a zip file at all"));

    assert.throws(() => extractZip(zip, path.join(dir, "out")), /missing central directory/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadToFile times out against a server that never responds", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-dl-"));
  const server = http.createServer(() => {
    // Never respond
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const target = path.join(dir, "partial.zip");
    const started = Date.now();
    await assert.rejects(() => downloadToFile(`http://127.0.0.1:${port}/`, target, 100), /timed out/i);
    assert.ok(Date.now() - started < 2_000);
    assert.equal(fs.existsSync(target), false, "partial download must be cleaned up");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadToFile writes the response body", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-dl-ok-"));
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/zip" });
    res.end("contents");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const target = path.join(dir, "file.zip");
    await downloadToFile(`http://127.0.0.1:${port}/`, target, 5_000);
    assert.equal(fs.readFileSync(target, "utf-8"), "contents");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DOWNLOAD_TIMEOUT_MS bounds the entire binary download", () => {
  assert.equal(DOWNLOAD_TIMEOUT_MS, 30_000);
});

test("downloadToFile removes a started partial file after the body stalls", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-dl-partial-"));
  const target = path.join(dir, "partial.zip");
  let observedPartial = false;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/zip" });
    res.write("partial-bytes");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const poll = setInterval(() => {
    try { if (fs.statSync(target).size > 0) observedPartial = true; } catch { /* not yet */ }
  }, 10);
  try {
    await assert.rejects(() => downloadToFile(`http://127.0.0.1:${port}/`, target, 500), /timed out/i);
    assert.equal(observedPartial, true, "the test must actually open and write the partial file");
    assert.equal(fs.existsSync(target), false);
    fs.writeFileSync(target, "new contents");
    assert.equal(fs.readFileSync(target, "utf8"), "new contents");
  } finally {
    clearInterval(poll);
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadToFile does not remove an existing output file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-dl-existing-"));
  const target = path.join(dir, "existing.zip");
  fs.writeFileSync(target, "existing");
  const server = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end("replacement");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await assert.rejects(() => downloadToFile(`http://127.0.0.1:${port}/`, target, 2_000));
    assert.equal(fs.readFileSync(target, "utf8"), "existing");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadToFile removes partial output when its connection breaks", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-dl-broken-"));
  const target = path.join(dir, "partial.zip");
  let breakConnection: (() => void) | undefined;
  let observedPartial = false;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Length": 1000 });
    res.write("partial");
    breakConnection = () => res.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const poll = setInterval(() => {
    try {
      if (!observedPartial && fs.statSync(target).size > 0) {
        observedPartial = true;
        breakConnection?.();
      }
    } catch { /* wait for partial body */ }
  }, 10);
  try {
    await assert.rejects(() => downloadToFile(`http://127.0.0.1:${port}/`, target, 2_000), /aborted|premature|reset/i);
    assert.equal(observedPartial, true);
    assert.equal(fs.existsSync(target), false);
  } finally {
    clearInterval(poll);
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
