# opencode / kilo config

The setup differs by host generation:

- **opencode v2** (current): plugins live under `~/.config/opencode/plugins/`
  as directories; config uses the native `plugins` array and MCP
  `disabled`/`timeout` object shapes.
- **kilo**: a fork that has not adopted the v2 config migration. It keeps the
  v1 `plugin` array with a standalone file, and MCP `enabled` + flat numeric
  `timeout`.

`bin/install.sh` writes the correct shape for each host. The manual snippets
below show both.

## 1. Register the plugin

### opencode v2

The guard installs as a **directory plugin** (configured file paths are
skipped by the v2 loader; auto-discovery also loads standalone
`plugins/*.ts` files, so the installer removes any legacy standalone copy to
avoid loading the guard twice):

```
~/.config/opencode/plugins/browser-guard/index.ts
```

Registering it explicitly is optional (auto-discovery finds it), but the
installer adds the directory entry to the `plugins` array:

```jsonc
"plugins": [
  "/home/edrayel/.config/opencode/plugins/browser-guard"
]
```

### kilo (v1)

Add the standalone file to the `plugin` array in
`~/.config/kilo/kilo.jsonc`:

```jsonc
"plugin": [
  "/home/edrayel/.config/kilo/plugins/browser-guard.ts"
]
```

## 2. Point the Playwright MCP at the shared browser

### opencode v2

Replace the `playwright` entry's command with the wrapper. V2 uses a native
timeout object and `disabled` (not `enabled`); omit `disabled` to enable.
Pin the CDP port/profile via `environment` so every instance agrees:

```jsonc
"playwright": {
  "type": "local",
  "timeout": { "startup": 30000, "catalog": 30000, "execution": 30000 },
  "command": ["/home/edrayel/bin/playwright-mcp-chromium-safe"],
  "environment": {
    "PLAYWRIGHT_MCP_CDP_PORT": "9222",
    "PLAYWRIGHT_MCP_PROFILE": "/home/edrayel/.config/google-chrome-for-testing"
  }
}
```

### kilo (v1)

```jsonc
"playwright": {
  "type": "local",
  "timeout": 30000,
  "command": ["/home/edrayel/bin/playwright-mcp-chromium-safe"],
  "enabled": true
}
```

In both cases the wrapper passes `--cdp-endpoint` and deliberately does
**not** pass `--executable-path`, `--isolated`, `--user-data-dir` or
`--no-sandbox` — those apply to the launching process, and in CDP mode the
MCP never launches one. `--isolated` is in any case mutually exclusive with
`--user-data-dir`.

The wrapper also passes `--shared-browser-context`. In stdio CDP mode that
flag's context-reuse cache is a no-op; its real effect is that Playwright
itself refuses `browser_close` ("The browser context is shared between
clients and cannot be closed") — a backstop that holds even in `--pure`
sessions where the guard plugin never loaded. Tab closes are unaffected by
the flag and remain governed solely by the guard plugin.

## 3. Paste the tab-discipline rules

Copy [AGENTS.fragment.md](AGENTS.fragment.md) into your global `AGENTS.md`.
The guard denies the calls either way, but the rules explain *why*, so a
denial reads as "here is the legitimate workaround" instead of an unexplained
failure.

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
On opencode v2, also check the entry does not carry a legacy `"enabled"` key
in isolation (the v2 normaliser omits enabled-only entries) and that
`"disabled"` is not `true`.

**Guard denies every close**
Expected while another instance is active — check `browser_tabs list`. See
"Known limitations" in the README for the cases where this is unavoidable.

**Guard plugin not in the active plugin list (v2)**
Configured **file** paths are skipped by the v2 loader ("configured plugin
path must be a directory"). Use the directory form
(`plugins/browser-guard/` with `index.ts`), or rely on auto-discovery of a
standalone `plugins/browser-guard.ts` — but not both, or the guard loads
twice. `bin/install.sh` handles this migration for you.

**Old tabs reappear after a restart**
`pkill` sends SIGTERM, which leaves `exit_type` unset in the profile; Chrome reads
that as a crash and restores the previous session regardless of flags. Use
`~/bin/chrome-cdp-profile --stop`, which sends CDP `Browser.close`.

**Chromium fails with "No usable sandbox"**
Ubuntu 23.10+ restricts unprivileged user namespaces via AppArmor. Install the
shipped AppArmor profile (`/etc/apparmor.d/playwright-chromium`) and reload it:
`sudo apparmor_parser -r /etc/apparmor.d/playwright-chromium`. The installer
substitutes your `$HOME` into the profile automatically. If sandbox is
still unavailable, add `--no-sandbox` back to `bin/chrome-cdp-profile`.

**Second `chrome-cdp-profile` says "already listening"**
Correct — it is idempotent. It will not disturb a running browser.

**Chrome stopped on its own**
The idle watchdog (`bin/chrome-cdp-idle-watchdog`) stops Chrome after
`PLAYWRIGHT_IDLE_TTL_MS` (default 15 min) of inactivity. The next tool call
restarts it automatically via the wrapper. Set `PLAYWRIGHT_IDLE_TTL_MS` higher
(or `0` to disable) if you want it to stay warm longer.
