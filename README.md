# opencode-shared-browser

[![CI](https://github.com/edrayel/opencode-shared-browser/actions/workflows/ci.yml/badge.svg)](https://github.com/edrayel/opencode-shared-browser/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/edrayel/opencode-shared-browser)](https://github.com/edrayel/opencode-shared-browser/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

Let several opencode instances drive **one** Playwright browser that is already
signed in — without them trampling each other.

The problem: Playwright's MCP launches its own browser per session. Point it at a
profile holding real Google accounts and two Chromium processes immediately fight
over the profile lock — the second one aborts rather than sharing. So you have to
choose: isolated (no sign-in) or shared (sign-in, but one instance at a time).

The fix: launch Chrome **once** with a persistent profile and a CDP debugging
port, then have every opencode instance attach over CDP. Attach works from
separate processes, so N instances share N tabs on one browser with one sign-in.

The catch is that "share" means *really* share — every instance sees every tab,
and cookies / `localStorage` / IndexedDB are one bucket. [`plugins/browser-guard.ts`](plugins/browser-guard.ts)
turns the fragile parts of that into hard denials.

## What it does

| Guard | Why |
|---|---|
| `browser_close` always denied | Terminates the shared browser, killing every other instance mid-task |
| Never close the last tab | Same failure by a different route |
| `browser_tabs close` needs an explicit `index` | A bare close cannot prove intent |
| Close denied while a foreign tab exists | The MCP's tab index does **not** map onto a CDP target, so ownership of a specific tab is unverifiable |
| Tab claims expire (default 15 min) | Tabs from a finished instance must not block later ones forever |
| Blank/inert tabs ignored | The browser always keeps a seed `about:blank`; treating it as foreign would deny every close permanently |
| `browser_close` refused by Playwright itself | The wrapper passes `--shared-browser-context`, so the MCP refuses closes even in `--pure` sessions where this plugin never loaded |
| `browser_run_code_unsafe` / `browser_evaluate` close code denied | `browser.close()` / `page.close()` in arbitrary code must not become a `browser_close` bypass |
| Shell kills of the shared Chrome denied | `chrome-cdp-profile --stop`, `pkill` on the CDP port/Chromium from inside an instance kills every other instance's browser |
| Claims persist across restarts; `select` rebinds | A crashed/resumed instance rehydrates its claims from disk and reclaims its tab via `browser_tabs list` + `select`, instead of silently working the adopted first tab |

Every decision is appended to `~/.local/share/opencode/mcp-logs/browser-guard.log`.

## Compatibility

Tested configurations. Other versions generally work, but the guard's tool-name
matching and plugin entry shapes track upstream APIs — pin a release if you
need reproducibility.

| Component | Versions | Notes |
|---|---|---|
| opencode v2 | 2.5.1 (`@opencode/plugin` 2.5.1) | `plugins/browser-guard/` directory plugin; native MCP timeout/`disabled` shapes |
| opencode v1 | 1.19.x (`@opencode-ai/plugin` 1.19.3) | `server()` adapter; v1 `plugin` file entry + `enabled` MCP shape |
| kilo | 7.8.40 | v1-style loader (fork has not adopted v2 config migration) |
| Playwright MCP | 0.0.86 / 0.0.87 (default tools) | `browser_close` / `browser_tabs` / `browser_navigate` present; `browser_tabs` actions are list/new/close/select |
| Node / Bun | Node ≥ 20, Bun ≥ 1.1 | Installer patcher (Node), test suite (Bun) |

## Install

### One-step installer (recommended)

```bash
git clone https://github.com/edrayel/opencode-shared-browser ~/dev/opencode-shared-browser
~/dev/opencode-shared-browser/bin/install.sh
```

The installer copies the launcher, MCP wrapper, idle watchdog and guard plugin into
place, wires both `~/.config/opencode/opencode.jsonc` and `~/.config/kilo/kilo.jsonc`,
and enables the Playwright MCP in each. Optional flags:

- `--start` — start the shared browser immediately after installing.
- `--bin-dir DIR` — override the destination bin directory (default `~/bin`).
- `--dry-run` — print what would change without writing anything.

### Manual install

```bash
git clone <this-repo> ~/dev/opencode-shared-browser
cp bin/chrome-cdp-profile bin/playwright-mcp-chromium-safe bin/chrome-cdp-idle-watchdog bin/_osb-config.mjs ~/bin/
# opencode v2: directory plugin (configured file paths are skipped by the loader)
mkdir -p ~/.config/opencode/plugins/browser-guard
cp plugins/browser-guard.ts ~/.config/opencode/plugins/browser-guard/index.ts
# kilo (v1 fork): standalone file
cp plugins/browser-guard.ts ~/.config/kilo/plugins/
chmod +x ~/bin/chrome-cdp-profile ~/bin/playwright-mcp-chromium-safe ~/bin/chrome-cdp-idle-watchdog
```

Then wire it up in `~/.config/opencode/opencode.jsonc` and `~/.config/kilo/kilo.jsonc` — see
[docs/opencode-config.md](docs/opencode-config.md). Copy the tab-discipline
section of [docs/AGENTS.fragment.md](docs/AGENTS.fragment.md) into your global
`AGENTS.md` so the model knows *why* a call was denied.

Finally, start the browser. opencode starts it for you if it is not already up,
so this is optional — do it anyway so the first tool call is not waiting on a
Chrome launch:

```bash
~/bin/chrome-cdp-profile        # start  (idempotent)
~/bin/chrome-cdp-profile --stop # graceful stop
```

The MCP server is spawned once when opencode starts. The wrapper therefore
starts the browser itself when the port is dead, rather than exiting — a browser
started *after* opencode would otherwise leave the MCP missing for the rest of
the session.

## Uninstall

```bash
~/dev/opencode-shared-browser/bin/uninstall.sh
```

Stops the browser cleanly, removes the installed binaries and guard plugins, and
leaves your opencode/kilo config entries intact (so you can re-install without
losing other settings). Pass `PLAYWRIGHT_UNINSTALL_PURGE_CONFIG=1` to also reset
the Playwright MCP entries and plugin arrays in both configs.

## Why CDP rather than a shared `--user-data-dir`

Chromium takes an exclusive lock on a user-data directory. A second process does
not degrade gracefully, it aborts:

```
ERROR:process_singleton_posix.cc:347] Failed to create .../SingletonLock: File exists (17)
ERROR:chrome_main_delegate.cc:520] Failed to create a ProcessSingleton ...
```

A profile per instance would dodge that lock, but each profile is a separate
sign-in — which defeats the purpose. CDP is the only arrangement that gives N
processes one browser with one session.

## Why the tab index cannot be trusted

This was measured, not assumed. With two tabs the MCP reported
`[0] pricing, [1] about` while CDP's `/json/list` returned
`[0] about, [1] pricing` — reversed. An earlier version of the guard looked an
MCP index up in the CDP array to check ownership, and therefore validated the
**wrong tab**: an unowned `about:blank` was closed while the log claimed an owned
one had been.

`browser_tabs close` accepts no target ID, so there is no way to address one
specific tab and prove it is yours. The guard's answer is to allow a close only
when every live tab is either already claimed by this session or inert — then any
tab that closes is ours by definition.

## Tests

```bash
./test/run.sh
```

The suite drives the real plugin from separate long-lived processes rather than
spawning LLM agents — the guard's behaviour is a pure function of
`(tool, args, sessionID, live tabs)`, so the hook can be invoked directly. It
asserts both the decision *and* the resulting browser state, so a run only passes
if no tab was destroyed.

It also uses **its own browser**: a throwaway profile on port 9333, started and
stopped as the rounds require. That is deliberate — restarting the shared browser
severs the CDP connection of every attached opencode instance, which surfaces
elsewhere as a connection-closed error, and the shared profile may hold live
credentials these tests have no business touching.

Last run: 28 passed, 0 failed — single-instance close allowed, 3-way race denied
in every instance across repeated rounds with zero tab loss, TTL expiry denying
after the window closes, negative/non-integer index denied, browser_tabs list
not claiming foreign tabs, the v2 adapter (`setup()` hooks): browser_close
denied under both prefixed and bare tool names, duplicate-URL close denied with
a single claim, browser_navigate after-hook claims recorded, claims persisting
across processes (restart/resume), `select` rebinding, and run_code/shell bypass
attempts denied while benign code/shell work passes.

## Known limitations

- **A blank tab mid-navigation is closable.** `about:blank` is treated as inert,
  so if another instance is navigating, its tab can briefly look closable. The
  window is narrow but real.
- **Two tabs on the same URL are counted, not distinguished.** Ownership is a
  per-URL multiset: a close is allowed only when this session holds a live
  claim for *every* tab on each URL, so one session's claim can no longer
  cover another instance's tab on the same URL. The residual risk is only
  that *claims* are indistinguishable — if two sessions each open the same
  URL, either session's close is still denied while the other's tab lives,
  which is the safe direction.
- **Resume rebinds by `select`, not automatically.** After a crash/restart the
  new MCP client adopts the first tab as current. Run `browser_tabs list`,
  `browser_tabs select` your tab (the guard then claims it and your persisted
  claims rehydrate), and snapshot to confirm — before doing any work. If
  Chrome itself died, its tabs are gone (session restore is deliberately
  cleared); only the seed blank tab returns.
- **The guard is a tool-call filter, not a sandbox.** It denies the obvious
  close spellings in `browser_run_code_unsafe`/`browser_evaluate` and shell
  kills of Chrome, but determined in-page JS or an indirect shell command can
  still find another route. `--pure` sessions skip this plugin entirely
  (Playwright's own `--shared-browser-context` refusal still covers
  `browser_close` there). The user closing the window always works, by design.
- **The shared profile has real credentials.** Every attached instance can act as
  you. Use a dedicated profile rather than your daily one.
- **Sandbox support.** On Ubuntu 23.10+ AppArmor restricts unprivileged user
  namespaces. This repo ships an AppArmor profile (`/etc/apparmor.d/playwright-chromium`)
  that grants `userns` to the Playwright Chromium binary, so `--no-sandbox` is no
  longer needed. If you are on a system without that profile, add `--no-sandbox` back
  to `bin/chrome-cdp-profile` and `bin/playwright-mcp-chromium-safe` (local mode).

## License

Apache-2.0. See [LICENSE](LICENSE).

The code is deliberately permissive so it can sit in other people's opencode
config without a legal review slowing them down. If you need something the
plugin actually protects you from — the paid tiers are maintenance and support,
not the license — get in touch.

## Layout

```
bin/chrome-cdp-profile              launcher: persistent Chrome + CDP port
bin/chrome-cdp-idle-watchdog        stops Chrome after idle (started by wrapper)
bin/playwright-mcp-chromium-safe    MCP wrapper: attaches over CDP (default)
bin/_osb-config.mjs                 strict JSONC config patcher (install/uninstall)
bin/install.sh / bin/uninstall.sh   installer / uninstaller
plugins/browser-guard.ts            the enforcement plugin (v1 server() + v2 setup())
test/race-harness.ts                one simulated instance, holds ownership
test/ttl-harness.ts                 TTL expiry behaviour
test/edge-harness.ts                index validation + list-claim behaviour
test/v2-harness.ts                  v2 setup() adapter event shapes
test/run.sh                         suite
docs/opencode-config.md             config snippets (v2 opencode + v1 kilo)
docs/AGENTS.fragment.md             tab-discipline rules to paste into AGENTS.md
```