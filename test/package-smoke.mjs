import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const parent = fs.realpathSync(os.tmpdir());
const temp = fs.mkdtempSync(path.join(parent, "waka-pi-pack-"));
const fixture = path.join(temp, "install");
const windows = process.platform === "win32";
const env = { ...process.env, WAKATIME_HOME: temp, WAKA_PI_NO_UPDATE_CHECK: "1" };
for (const key of Object.keys(env)) {
  if (key.toUpperCase() === "WAKATIME_API_KEY") delete env[key];
}
const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
env[pathKey] = path.dirname(process.execPath) + path.delimiter + (env[pathKey] ?? "");

function run(file, args, cwd) {
  return execFileSync(file, args, { cwd, env, encoding: "utf8", timeout: 60_000 });
}

function npm(args, cwd) {
  const options = [
    "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
    "--cache", path.join(temp, "npm-cache"),
    "--userconfig", path.join(temp, "user.npmrc"),
    "--globalconfig", path.join(temp, "global.npmrc"),
  ];
  if (windows) {
    // Execute npm's JS entry point rather than spawning a .cmd through a shell.
    const cli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
    assert.ok(fs.existsSync(cli), "Run this smoke test with a Node.js installation that includes npm");
    return run(process.execPath, [cli, ...options, ...args], cwd);
  }
  return run("npm", [...options, ...args], cwd);
}

function installedCli(flag) {
  // npm creates a .cmd launcher on Windows and an executable link elsewhere.
  // The Windows command is fixed (no paths or inputs interpolated from outside).
  return windows
    ? run("cmd.exe", ["/d", "/s", "/c", ".\\node_modules\\.bin\\waka-pi.cmd " + flag], fixture)
    : run(path.join(fixture, "node_modules", ".bin", "waka-pi"), [flag], fixture);
}

try {
  fs.mkdirSync(fixture);
  fs.writeFileSync(path.join(fixture, "package.json"), '{"private":true}');
  fs.writeFileSync(path.join(temp, "user.npmrc"), "");
  fs.writeFileSync(path.join(temp, "global.npmrc"), "");

  // CI builds dist first; disable pack/install lifecycle hooks and all npm fetches.
  const [pack] = JSON.parse(npm(["pack", "--json", "--pack-destination", temp], root));
  assert.ok(pack.filename && path.basename(pack.filename) === pack.filename);
  npm(["install", "--no-save", "--no-package-lock", path.join(temp, pack.filename)], fixture);
  const installed = path.join(fixture, "node_modules", "waka-pi");
  const source = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const manifest = JSON.parse(fs.readFileSync(path.join(installed, "package.json"), "utf8"));
  assert.equal(manifest.name, source.name);
  assert.equal(manifest.version, source.version);
  assert.equal(manifest.license, source.license);

  for (const file of ["README.md", "CHANGELOG.md", "LICENSE", "NOTICE", manifest.main, manifest.types, manifest.bin["waka-pi"]]) {
    assert.ok(fs.statSync(path.join(installed, file)).size > 0, `Missing or empty ${file}`);
  }
  assert.deepEqual(manifest.pi.extensions, [manifest.main]);
  assert.deepEqual(manifest.omp.extensions, [manifest.main]);
  assert.equal(installedCli("--version").trim(), source.version);
  const help = installedCli("--help");
  assert.match(help, /waka-pi v/);
  assert.match(help, /--status/);
  assert.match(help, /--version/);

  // Import the installed ESM entrypoint, not local dist. Register callbacks but
  // don't start a session, request a model, download CLI, or send WakaTime data.
  process.env.WAKATIME_HOME = temp;
  process.env.WAKA_PI_NO_UPDATE_CHECK = "1";
  delete process.env.WAKATIME_API_KEY;
  const { default: extension } = await import(pathToFileURL(path.join(installed, manifest.main)).href);
  const events = new Set();
  const commands = new Map();
  assert.equal(typeof extension, "function");
  extension({
    on: (event) => events.add(event),
    registerCommand: (name, command) => commands.set(name, command),
  });
  for (const event of ["session_start", "before_agent_start", "tool_result", "agent_end", "session_shutdown"]) {
    assert.ok(events.has(event), `Missing ${event} registration`);
  }
  assert.equal(typeof commands.get("wakatime")?.handler, "function");
  const messages = [];
  await commands.get("wakatime").handler("help", {
    hasUI: true,
    ui: { notify: (message) => messages.push(message) },
  });
  assert.match(messages.join("\n"), /Usage: \/wakatime/);
  console.log(`Packed and installed waka-pi v${source.version}; launcher, extension, and package contents verified.`);
} finally {
  // Only remove the unique directory created by this invocation.
  assert.equal(path.dirname(path.resolve(temp)), parent);
  assert.ok(path.basename(temp).startsWith("waka-pi-pack-"));
  fs.rmSync(temp, { recursive: true, force: true });
}