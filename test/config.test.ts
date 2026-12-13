import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import {
  detectApiKeySource,
  formatApiKeyStatus,
  getApiKeySource,
  isApiKeyConfigured,
  parseSetting,
} from "../src/config.js";

test("parseSetting reads standard ini keys", () => {
  const content = `
[settings]
api_key = waka_12345678-abcd
debug = true
proxy = https://proxy.local:8080

[other]
api_key = wrong_key
`;

  assert.equal(parseSetting(content, "settings", "api_key"), "waka_12345678-abcd");
  assert.equal(parseSetting(content, "settings", "debug"), "true");
  assert.equal(parseSetting(content, "settings", "proxy"), "https://proxy.local:8080");
  assert.equal(parseSetting(content, "other", "api_key"), "wrong_key");
  assert.equal(parseSetting(content, "settings", "non_existent"), undefined);
});

test("parseSetting handles comments and case-insensitive sections", () => {
  const content = `
# Comment at top
; Semicolon comment
[SETTINGS]
api_key = waka_key_value
# api_key = commented_out
`;

  assert.equal(parseSetting(content, "settings", "api_key"), "waka_key_value");
});

test("detectApiKeySource recognizes api_key, apikey, api_key_vault_cmd, and WAKATIME_API_KEY", () => {
  assert.equal(detectApiKeySource("[settings]\napi_key = waka_123", {}), "api_key");
  assert.equal(detectApiKeySource("[settings]\napikey = waka_123", {}), "api_key");
  assert.equal(
    detectApiKeySource(
      "[settings]\napi_url = https://wakapi.itsdrike.xyz/api\napi_key_vault_cmd = pass show homelab/wakatime/api-key",
      {},
    ),
    "api_key_vault_cmd",
  );
  assert.equal(
    detectApiKeySource('[settings]\napi_key_vault_cmd = op item get "WakaTime" --fields label=password', {}),
    "api_key_vault_cmd",
  );
  assert.equal(
    detectApiKeySource("[settings]\napi_key =\napi_key_vault_cmd = pass show wakatime/api-key", {}),
    "api_key_vault_cmd",
  );
  assert.equal(
    detectApiKeySource("[settings]\napi_url = https://wakapi.example.com/api", { WAKATIME_API_KEY: "waka_env" }),
    "WAKATIME_API_KEY",
  );
  assert.equal(detectApiKeySource(undefined, { WAKATIME_API_KEY: "waka_env" }), "WAKATIME_API_KEY");
});

test("detectApiKeySource enforces precedence and rejects commented, empty, or wrong-section entries", () => {
  assert.equal(
    detectApiKeySource(
      "[settings]\napi_key = waka_direct\napi_key_vault_cmd = pass show wakatime/api-key",
      { WAKATIME_API_KEY: "waka_env" },
    ),
    "api_key",
  );
  assert.equal(
    detectApiKeySource(
      "[settings]\napi_key_vault_cmd = pass show wakatime/api-key",
      { WAKATIME_API_KEY: "waka_env" },
    ),
    "api_key_vault_cmd",
  );
  assert.equal(
    detectApiKeySource("[settings]\n# api_key_vault_cmd = pass show wakatime/api-key\napi_key_vault_cmd =   ", {}),
    undefined,
  );
  assert.equal(
    detectApiKeySource("[other]\napi_key_vault_cmd = pass show wakatime/api-key", {}),
    undefined,
  );
  assert.equal(detectApiKeySource("", { WAKATIME_API_KEY: "   " }), undefined);
});

test("formatApiKeyStatus formats all API key source states", () => {
  assert.equal(formatApiKeyStatus("api_key", "/tmp/.wakatime.cfg"), "configured");
  assert.equal(
    formatApiKeyStatus("api_key_vault_cmd", "/tmp/.wakatime.cfg"),
    "configured (via api_key_vault_cmd)",
  );
  assert.equal(
    formatApiKeyStatus("WAKATIME_API_KEY", "/tmp/.wakatime.cfg"),
    "configured (via WAKATIME_API_KEY)",
  );
  assert.equal(
    formatApiKeyStatus(undefined, "/tmp/.wakatime.cfg"),
    "missing — add api_key or api_key_vault_cmd to /tmp/.wakatime.cfg",
  );
});

test("getApiKeySource and isApiKeyConfigured read from WAKATIME_HOME/.wakatime.cfg", () => {
  const prevHome = process.env.WAKATIME_HOME;
  const prevEnvKey = process.env.WAKATIME_API_KEY;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "waka-pi-test-"));

  try {
    delete process.env.WAKATIME_API_KEY;
    process.env.WAKATIME_HOME = tempDir;

    assert.equal(getApiKeySource(), undefined);
    assert.equal(isApiKeyConfigured(), false);

    fs.writeFileSync(
      path.join(tempDir, ".wakatime.cfg"),
      "[settings]\napi_url = https://wakapi.itsdrike.xyz/api\napi_key_vault_cmd = pass show homelab/wakatime/api-key\n",
      "utf-8",
    );

    assert.equal(getApiKeySource(), "api_key_vault_cmd");
    assert.equal(isApiKeyConfigured(), true);
  } finally {
    if (prevHome === undefined) {
      delete process.env.WAKATIME_HOME;
    } else {
      process.env.WAKATIME_HOME = prevHome;
    }

    if (prevEnvKey === undefined) {
      delete process.env.WAKATIME_API_KEY;
    } else {
      process.env.WAKATIME_API_KEY = prevEnvKey;
    }

    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
