# opencode / kilo config

The same setup works for both opencode and kilo (kilo is a fork of opencode).
Apply the two edits below to both `~/.config/opencode/opencode.jsonc` and
`~/.config/kilo/kilo.jsonc`, or run `bin/install.sh` which does it for you.

## 1. Register the plugin

Add the guard to the `plugin` array so it loads on startup:

```jsonc
"plugin": [
  "opencode-supermemory@2.0.15",
  "/home/edrayel/.config/opencode/plugins/browser-guard.ts"
]
```

## 2. Point the Playwright MCP at the shared browser

Replace the `playwright` entry's command with the wrapper and enable it:

```jsonc
"playwright": {
  "type": "local",
  "timeout": 30000,
  "command": ["/home/edrayel/bin/playwright-mcp-chromium-safe"],
  "enabled": true,
  "_comment": "Attaches over CDP to the Chrome started by ~/bin/chrome-cdp-profile, so instances share one signed-in profile. Set PLAYWRIGHT_MCP_MODE=local to launch a browser directly instead."
}
```

The wrapper passes `--cdp-endpoint` and deliberately does **not** pass
`--executable-path`, `--isolated`, `--user-data-dir` or `--no-sandbox` — those
apply to the launching process, and in CDP mode the MCP never launches one.
`--isolated` is in any case mutually exclusive with `--user-data-dir`.

## 3. Paste the tab-discipline rules

Copy [AGENTS.fragment.md](AGENTS.fragment.md) into your global `AGENTS.md`. The
guard denies the calls either way, but the rules explain *why*, so a denial reads
as "here is the legitimate workaround" instead of an unexplained failure.

## Environment variables

| Variable | Default | Used by |
|---|---|---|
| `PLAYWRIGHT_MCP_CDP_PORT` | `9222` | all three |
| `PLAYWRIGHT_MCP_PROFILE` | `~/.config/google-chrome-for-testing` | launcher, wrapper |
| `PLAYWRIGHT_MCP_MODE` | `cdp` | wrapper (`cdp` or `local`) |
| `PLAYWRIGHT_MCP_LAUNCHER` | `~/bin/chrome-cdp-profile` | wrapper, when Chrome is down |
| `PLAYWRIGHT_MCP_WATCHER` | `~/bin/chrome-cdp-idle-watchdog` | wrapper (where it starts the idle watcher) |
| `PLAYWRIGHT_MCP_BIN` | `~/.local/share/pnpm/playwright-mcp` | wrapper (the MCP server binary) |
| `BROWSER_GUARD_TTL_MS` | `900000` (15 min) | guard |
| `PLAYWRIGHT_BROWSERS_PATH` | `~/.cache/ms-playwright` | launcher |
| `PLAYWRIGHT_IDLE_TTL_MS` | `900000` | idle watchdog (ms before Chrome stops; `0` disables the stop) |
| `PLAYWRIGHT_IDLE_POLL_MS` | `30000` | idle watchdog poll interval |

Installer / uninstaller variables (see `bin/install.sh`, `bin/uninstall.sh`):

| Variable | Default | Used by |
|---|---|---|
| `PLAYWRIGHT_INSTALL_BIN_DIR` | `~/bin` | install.sh |
| `PLAYWRIGHT_INSTALL_START` | `0` | install.sh (`1` starts the browser) |
| `PLAYWRIGHT_INSTALL_DRY_RUN` | `0` | install.sh (`1` prints actions only) |
| `PLAYWRIGHT_UNINSTALL_BIN_DIR` | `~/bin` | uninstall.sh |
| `PLAYWRIGHT_UNINSTALL_PURGE_CONFIG` | `0` | uninstall.sh (`1` also resets the config entries) |

Tests use their own browser so they never disturb a running session:

| Variable | Default | Used by |
|---|---|---|
| `GUARD_TEST_PORT` | `9333` | `test/run.sh` and harnesses |
| `GUARD_TEST_PROFILE` | `~/tmp/guard-test-profile` | `test/run.sh` |
| `GUARD_TEST_TARGET` | `http://127.0.0.1:8000` | URLs the test tabs load |
| `GUARD_TEST_SYNC` | `~/tmp/race` | barrier directory between harnesses |

## Troubleshooting

**MCP exits with "no browser on http://127.0.0.1:9222, and … could not start one"**
The wrapper tried to start Chrome itself and failed. Usually a stale profile lock
or a missing Chromium build. Run `~/bin/chrome-cdp-profile` by hand to see the
real error, or set `PLAYWRIGHT_MCP_LAUNCHER` if it lives somewhere other than
`~/bin`.

**No browser tools in the session at all**
opencode drops an MCP that failed during startup, so the tools stay missing until
opencode restarts. The error is in
`~/.local/share/opencode/mcp-logs/playwright.log` — search for `FATAL`.

**Guard denies every close**
Expected while another instance is active — check `browser_tabs list`. See
"Known limitations" in the README for the cases where this is unavoidable.

**Old tabs reappear after a restart**
`pkill` sends SIGTERM, which leaves `exit_type` unset in the profile; Chrome reads
that as a crash and restores the previous session regardless of flags. Use
`~/bin/chrome-cdp-profile --stop`, which sends CDP `Browser.close`.

**Chromium fails with "No usable sandbox"**
Ubuntu 23.10+ restricts unprivileged user namespaces via AppArmor. Install the
shipped AppArmor profile (`/etc/apparmor.d/playwright-chromium`) and reload it:
`sudo apparmor_parser -r /etc/apparmor.d/playwright-chromium`. If sandbox is
still unavailable, add `--no-sandbox` back to `bin/chrome-cdp-profile`.

**Second `chrome-cdp-profile` says "already listening"**
Correct — it is idempotent. It will not disturb a running browser.

**Chrome stopped on its own**
The idle watchdog (`bin/chrome-cdp-idle-watchdog`) stops Chrome after
`PLAYWRIGHT_IDLE_TTL_MS` (default 15 min) of inactivity. The next tool call
restarts it automatically via the wrapper. Set `PLAYWRIGHT_IDLE_TTL_MS` higher
(or `0` to disable) if you want it to stay warm longer.