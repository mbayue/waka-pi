import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { VERSION } from "../src/version.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readJson(relativePath: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(repoRoot, relativePath), "utf-8"));
}

test("VERSION stays in sync with package.json", () => {
  assert.equal(VERSION, readJson("package.json").version);
});

test("VERSION stays in sync with the omp marketplace manifest", () => {
  const manifest = readJson(".omp-plugin/marketplace.json");
  assert.equal(manifest.plugins[0].version, VERSION);
});
