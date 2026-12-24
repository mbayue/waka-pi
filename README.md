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

**Verified with waka-pi v1.0.8:** Oh-My-Pi on Windows and Pi on Linux. See [AI line-count limitations](#ai-line-count-limitations) for test results and known differences.

---

## Quick start

### 1. Install for your coding agent

Choose one command:

| Oh-My-Pi (`omp`) | Pi (`pi`) |
| --- | --- |
| `omp install waka-pi` | `pi install npm:waka-pi` |

Available on [npm](https://www.npmjs.com/package/waka-pi), the [Pi package catalog](https://pi.dev/packages/waka-pi), and [OMP Packages](https://omppackages.com/packages/waka-pi).

### 2. Configure WakaTime

If you already use WakaTime, the plugin can reuse your existing configuration. Otherwise, get your [WakaTime API key](https://wakatime.com/api-key) and add it to `~/.wakatime.cfg` (or `$WAKATIME_HOME/.wakatime.cfg`):

```ini
[settings]
api_key = your-api-key
```

Keep your real key out of project files and version control. You can also use `api_key_vault_cmd` (for example, `api_key_vault_cmd = pass show wakatime/api-key`) or set the `WAKATIME_API_KEY` environment variable, matching `wakatime-cli`.

The plugin automatically downloads and manages `wakatime-cli` in `~/.wakatime/`. No separate CLI installation is required.

### 3. Verify your first activity

1. Start a fresh Pi or Oh-My-Pi session in a small test project.
2. Run `/wakatime status`. Check that waka-pi is loaded, the CLI has a version, and the API key is configured. If the CLI is still missing, run `/wakatime install` and check again.
3. Ask your agent to make a small edit to an existing test file. Wait for the turn to finish, then run `/wakatime sync`.
4. Check your [WakaTime dashboard](https://wakatime.com/dashboard) for the test project and AI coding activity. Sync runs in the background, so allow time for delivery.

If activity does not appear, run `/wakatime log` and check `/wakatime status` again. For zero AI lines despite activity, see [AI line-count limitations](#ai-line-count-limitations).

---

## Alternative installation methods

### Oh-My-Pi

```bash
# Marketplace
omp plugin marketplace add mbayue/waka-pi
omp plugin install waka-pi

# GitHub repository
omp plugin install github:mbayue/waka-pi

# Link a local working directory for development
omp plugin link /path/to/waka-pi
```

For a single project:

```bash
omp plugin marketplace add mbayue/waka-pi
omp plugin install waka-pi@waka-pi --scope project
```

Or run a single test session with `omp -e /path/to/waka-pi`.

### Pi

```bash
# GitHub repository
pi install git:github.com/mbayue/waka-pi
```

For manual configuration, add the npm source to the `packages` array in `~/.pi/agent/settings.json` or project-local `.pi/settings.json`, preserving existing settings:

```json
{
  "packages": [
    "npm:waka-pi"
  ]
}
```

See [Pi package documentation](https://docs.earendil.com/pi/latest/packages).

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
- **Verified on Linux with Pi 1.11.0, waka-pi 1.0.8, and wakatime-cli 2.28.5:** an isolated [GitHub Actions integration test](https://github.com/mbayue/waka-pi/actions/runs/51624879961) used the published npm package, a synthetic model endpoint, and a local WakaTime-compatible receiver. Automatic sync delivered three accepted heartbeats. An existing-file `edit` adding 10 lines recorded 10 AI line changes; a new-file `write` with 11 physical lines and a trailing newline recorded 12 AI line changes. The full 360 input and 36 output synthetic tokens were delivered. No real WakaTime account was used in this test.
- **Pi new-file count discrepancy:** the [upstream Pi parser](https://github.com/wakatime/wakatime-cli/blob/v2.28.5/pkg/ai/pi.go) derives new-file line changes from tool input content, using a newline-count-plus-one helper. This can count a trailing newline as an additional line; it is distinct from Oh-My-Pi's missing new-file line counts.
- Line-count behavior depends on the host and installed wakatime-cli version. Human line attribution, macOS end-to-end delivery, and other host/version combinations have not been independently verified.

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
