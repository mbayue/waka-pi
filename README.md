<p align="center">
  <a href="https://wakatime.com">
    <img src="https://raw.githubusercontent.com/mbayue/waka-pi/main/assets/wakatime-logo.svg" alt="WakaTime Logo" width="120" />
  </a>
</p>

# WakaTime for Pi & Oh-My-Pi

[![npm version](https://img.shields.io/npm/v/waka-pi.svg)](https://www.npmjs.com/package/waka-pi)
[![CI](https://github.com/mbayue/waka-pi/actions/workflows/ci.yml/badge.svg)](https://github.com/mbayue/waka-pi/actions/workflows/ci.yml)
[![License: MIT and BSD-3-Clause](https://img.shields.io/badge/License-MIT%20%26%20BSD--3--Clause-blue.svg)](NOTICE)

Track AI-assisted coding activity, file modifications, sessions, and token metrics from [Pi](https://pi.dev) and [Oh-My-Pi](https://omp.sh) with [WakaTime](https://wakatime.com/).

---

## Installation

### In Oh-My-Pi (`omp`)

Install via the Oh-My-Pi Marketplace or directly from npm:

```bash
# Option A: Via Oh-My-Pi Marketplace
omp plugin marketplace add mbayue/waka-pi
omp plugin install waka-pi

# Option B: Directly from npm
omp install waka-pi

# Option C: Directly from GitHub repository
omp plugin install github:mbayue/waka-pi

# Or link a local working directory for development
omp plugin link /path/to/waka-pi
```

Alternatively, install it for a single project instead of your whole user scope:

```bash
omp plugin marketplace add mbayue/waka-pi
omp plugin install waka-pi@waka-pi --scope project
```

Or run a single test session using the `-e` flag:

```bash
omp -e /path/to/waka-pi
```

---

### In Pi (`pi`)

Install directly via the `pi` CLI:

```bash
# From npm
pi install npm:waka-pi

# Directly from GitHub repository
pi install git:github.com/mbayue/waka-pi
```

Alternatively, add `waka-pi` to your `~/.pi/agent/settings.json` or project `.pi/settings.json`:

```json
{
  "extensions": [
    "waka-pi"
  ]
}
```

---

### API Key Configuration

Add your [WakaTime API key](https://wakatime.com/api-key) to `~/.wakatime.cfg` (or `$WAKATIME_HOME/.wakatime.cfg`):

```ini
[settings]
api_key = your-api-key
```

You can also use `api_key_vault_cmd` (for example, `api_key_vault_cmd = pass show wakatime/api-key`) or set the `WAKATIME_API_KEY` environment variable, matching `wakatime-cli`.

The plugin automatically manages and downloads `wakatime-cli` into `~/.wakatime/`. No global npm install or manual binary setup is required.

---

## What is tracked

Like the official [Claude Code](https://github.com/wakatime/claude-code-wakatime), [OpenCode](https://github.com/wakatime/opencode-wakatime), and [Codex CLI](https://github.com/wakatime/codex-cli-wakatime) plugins, this extension delegates session parsing, metrics computation, and delivery to the official [wakatime-cli](https://github.com/wakatime/wakatime-cli).

- **File modifications**: Successful file-edit tools (such as `write`, `edit`, `apply_patch`, `str_replace`, `multi_edit`, `insert`) request a transcript activity sync. There is no direct per-file heartbeat; file attribution and timing depend on the installed CLI's transcript parser.
- **Transcript activity sync**: Uses `wakatime-cli --sync-ai-activity` to parse session transcripts for duration, turns, and token changes. Transcript parsing is delegated to `wakatime-cli`; the plugin does not directly upload prompts or assistant messages. CLI-generated heartbeats may include file paths, project names, durations, and other coding metadata. `wakatime-cli` offers `--hide-file-names`, `--hide-project-names`, and `--hide-project-folder` for redaction, which this plugin does not currently pass.
- **Sequential command queue**: Automatic requests from prompts, successful edits, and completed agent turns are coalesced per project and normally start at most once per minute in each extension process. Manual and shutdown requests bypass the throttle but share the same worker. After 120 seconds, termination is requested; no following child starts until the previous child closes. Shutdown waits up to two seconds on quit; an unfinished trailing sync is best effort if the host exits. Separate host processes are not globally serialized.
- **Offline resilience**: Network drops are handled gracefully by `wakatime-cli`, which manages its own local offline queue and retries delivery.

---

### AI line-count limitations

WakaTime calculates AI and human line-change attribution from the session transcript; it is separate from the total line count of a file.

- **Verified on Oh-My-Pi 19.8.11 with wakatime-cli 2.28.5:** a successful `edit` that adds 10 lines to an existing file produces an AI line-change count of 10. The CLI includes this count in the activity sent to WakaTime.
- **Known upstream limitation:** creating a new file with Oh-My-Pi's `write` tool can record AI coding activity, token usage, file attribution, and total file lines without recording AI line changes. This also occurs with waka-pi 1.0.7; upgrading waka-pi alone does not fix it. A dashboard may therefore show zero AI lines even though AI activity was tracked. Follow [wakatime-cli #1699](https://github.com/wakatime/wakatime-cli/issues/1699) for the upstream report.
- Line-count behavior depends on the host and the installed wakatime-cli version. The equivalent Pi host behavior and human line attribution have not been verified for this release.

---

## Slash Commands & Diagnostic CLI

### Inside an Active Session

Use the `/wakatime` slash command in your agent TUI:

- `/wakatime status` — Displays runtime engine (Pi vs OMP), CLI version, configured paths, API key status, and today's tracked coding time.
- `/wakatime today` — Displays today's breakdown by project, language, and category, with totals and progress bars, directly in the chat.
- `/wakatime sync` — Requests a background activity sync, bypassing the automatic throttle.
- `/wakatime update` (or `/wakatime install`) — Updates `wakatime-cli` and checks for `waka-pi` updates.
- `/wakatime log` — Views the last 20 lines of `~/.wakatime/waka-pi.log`.
- `/wakatime help` — Shows available `/wakatime` subcommands.

### From Terminal (CLI)

Run diagnostic or maintenance tasks directly from your terminal using `npx`:

```bash
# Check status, configuration, and today's tracked coding time
npx waka-pi --status

# View today's tracked coding time directly
npx waka-pi --today

# Request a sync for a specific workspace
npx waka-pi --sync /path/to/project

# Update wakatime-cli binary and check for waka-pi updates (--install or --update)
npx waka-pi --update

# View the last 20 lines of waka-pi.log
npx waka-pi --log
```

*(During local development, you can also run `node ./bin/waka-pi.js --status`)*

---

## Configuration and Troubleshooting

Standard `~/.wakatime.cfg` settings are respected:

- **Debug logging**: Add `debug = true` under `[settings]` in `~/.wakatime.cfg`.
- **Proxy**: Set `proxy = https://user:pass@proxy.corp:8080`.
- **Self-signed certificates**: Set `no_ssl_verify = true` under `[settings]`.
- **Alternate home directory**: Set the `WAKATIME_HOME` environment variable to use an alternate root containing `.wakatime.cfg` and `.wakatime/`.
- **Disable plugin update checks**: Set `WAKA_PI_NO_UPDATE_CHECK=1` (or `true`) in your environment or add `check_updates = false` under `[waka-pi]` in `~/.wakatime.cfg`.

### Log Locations:
- **Plugin logs**: `~/.wakatime/waka-pi.log` (best-effort rotation near 1 MB to `waka-pi.log.1`; simultaneous writers may temporarily exceed the cap).
- **CLI logs**: `~/.wakatime/wakatime.log`

---

## Development

```bash
# Install development dependencies
bun install
# or: npm install

# Build TypeScript to ./dist
bun run build
# or: npm run build

# Run unit tests
bun test
# or: npm test
```

---

## License

MIT for original project code; BSD-3-Clause for adapted WakaTime code. See [LICENSE](LICENSE) and [NOTICE](NOTICE).

---

> [!NOTE]
> `waka-pi` is an independent community open-source project and is not affiliated with, endorsed by, or sponsored by WakaTime LLC. WakaTime is a registered trademark of WakaTime LLC.
