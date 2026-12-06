# Plan: fix the 13 identified improvements in opencode-shared-browser

Task: "Explore the codebase and identify areas for improvement" — findings 1–13
were enumerated in the previous turn; this plan fixes them all.

## Decisions (from interview)

1. **Watchdog idle semantics (#4)** — adopt "guard log is the sole activity
   signal" design: remove the `tab_busy` check (any tab containing "http"
   currently keeps Chrome alive forever, which defeats `PLAYWRIGHT_IDLE_TTL_MS`).
   Missing guard log ⇒ not idle (browser is kept). `PLAYWRIGHT_IDLE_TTL_MS=0`
   now explicitly disables the stop (docs already claim this; the loop must
   honor it). `client_busy` matching is fixed separately (#3).
2. **Installer config patching (#9)** — strict JSONC parse via a small Node
   helper `bin/_osb-config.mjs` built on `@playwright/jsonc-parser`
   (pinned version installed into a cache dir with npm). `install.sh` /
   `uninstall.sh` become thin wrappers calling that helper for the plugin-array
   edit and the playwright-block edit; purge mode removes the guard plugin
   entry and restores the playwright block to the npm default. Add
   `--no-config` escape hatch to `install.sh` for offline machines.

## Task list

T1. `bin/playwright-mcp-chromium-safe:99` — hardcode path: use
   `${PLAYWRIGHT_MCP_WATCHER:-${HOME}/bin/chrome-cdp-idle-watchdog}`.
T2. `plugins/browser-guard.ts:44-47,198-205` — stop the `after` hook from
   claiming the first URL of any output. Only navigation-shaped calls may
   claim: `tool === "playwright_browser_navigate"` (no action check needed)
   or `tool === "playwright_browser_tabs"` with
   `args.action === "navigate"`. In the `before` hook, also claim on
   `action === "navigate"` when a URL is present in args. Read args from
   `input.args ?? output.args` in the after hook.
T3. `bin/chrome-cdp-idle-watchdog:66-71` — `client_busy` must not substring
   match; use anchored patterns: `pgrep -x opencode || pgrep -x kilo ||
   pgrep -f '(^|/)opencode([[:space:]]|$)'` style (or a single regex
   `(^|/)opencode([[:space:]]|$)` / `(^|/)kilo([[:space:]]|$)`).
T4. `bin/chrome-cdp-idle-watchdog:54-63` — delete `tab_busy`; loop condition
   becomes: browser up && client busy || guard-log mtime within TTL.
   Honor `TTL=0` as "never stop". Missing guard log ⇒ not idle.
T5. `bin/chrome-cdp-profile:133` — add `mkdir -p "$HOME/tmp"` before the
   redirect to `$HOME/tmp/chrome-cdp.log`.
T6. `plugins/browser-guard.ts:175` — index must be an integer ≥ 0 and
   `index < tabs.length - 1`; reject non-integer / negative with the
   "explicit index" denial. Reorder: validate index before the CDP fetch.
T7. `test/run.sh:140` — end with `--stop` of the throwaway test browser and
   verify the port is closed; add `need bun` guard.
T8. `plugins/browser-guard.ts:89` — rewrite `liveTabs` doc comment:
   order is not the MCP tab index; Rule 3 uses membership only.
T9. New `bin/_osb-config.mjs` (Node, @playwright/jsonc-parser); rewrite
   `bin/install.sh` and `bin/uninstall.sh` patch logic to call it:
   install mode: ensure guard plugin path in `plugin` array, set the
   playwright block (command → wrapper, enabled true, timeout 30000).
   purge mode: remove guard plugin entry, restore playwright block to npm
   default (enabled false, command ["playwright-mcp"]). install.sh gains
   `--no-config`. Keep `--src/--bin-dir/--start/--dry-run`; dry-run must
   print the same checks without requiring npm.
T10. `bin/chrome-cdp-idle-watchdog:17` — replace
   `~/.cache/tunnelcode/...` with a repo-owned cache path
   (`${XDG_CACHE_HOME:-$HOME/.cache}/opencode-shared-browser/`).
T11. `README.md:62-65` — remove the duplicated "Then wire it up in …"
   paragraph (lines 59–60 already cover it); keep the AGENTS.md step.
T12. `docs/opencode-config.md` env var table — add missing vars:
   `PLAYWRIGHT_MCP_WATCHER`, `PLAYWRIGHT_MCP_MODE`, installer/uninstaller
   vars (`PLAYWRIGHT_INSTALL_BIN_DIR`, `PLAYWRIGHT_INSTALL_START`,
   `PLAYWRIGHT_INSTALL_DRY_RUN`, `PLAYWRIGHT_UNINSTALL_BIN_DIR`,
   `PLAYWRIGHT_UNINSTALL_PURGE_CONFIG`, `PLAYWRIGHT_MCP_LAUNCHER`),
   and note the new `bin/_osb-config.mjs` / `@playwright/jsonc-parser`
   requirement for install/uninstall.

## Test / validation plan

- `bash -n` on all shell scripts; `node --check` (or run) on the new helper.
- `./test/run.sh` must still pass (8/8); add:
  - guard edge harness: close with `index: -1` ⇒ DENIED (T6);
  - list does not claim: after a `browser_tabs` `list` call, a foreign tab
    still blocks close (T2);
  - after `--stop` on the test browser, `curl http://127.0.0.1:$PORT/json/version`
    fails (T7).
- Installer dry-run + a sandboxed temp `HOME`/`XDG_CONFIG_HOME` run of
  install.sh (fixture config) and uninstall.sh purge; verify plugin array
  and playwright block.
- Update README "Last run" line only if suite output changes.

## Quality notes

- Keep changes surgical; no architecture rewrite. Shell scripts get the
  smallest possible duplication (watchdog helpers already factored via
  functions).
- All error paths must fail loudly (exit non-zero with file+reason) rather
  than silently skipping a pattern mismatch.

## Implementation status

All 13 findings implemented:

- T1: wrapper watcher default now `${HOME}/bin/...`
- T2: `isNavigationCall` restricts URL claiming to navigation calls; `before` also claims on `action=navigate`
- T3: `client_busy` uses anchored pgrep patterns
- T4: `tab_busy` removed; idle = guard-log mtime; missing log ⇒ never idle; TTL=0 disables stop
- T5: `mkdir -p "$HOME/tmp"` in chrome-cdp-profile
- T6: index validated as non-negative integer before the CDP fetch; out-of-range index denied
- T7: run.sh stops the test browser and verifies the port is free; `bun` presence check added
- T8: `liveTabs` doc comment corrected
- T9: new `bin/_osb-config.mjs` (strict JSONC validation via jsonc-parser, anchored edits) used by install.sh/uninstall.sh (purge mode removes the guard plugin entry and restores the playwright block)
- T10: lock path moved under `${XDG_CACHE_HOME:-$HOME/.cache}/opencode-shared-browser/`
- T11: README duplicate paragraph removed
- T12: docs env var table extended
- T13: bun check in run.sh

Tests: `./test/run.sh` → 12 passed, 0 failed (added 4 edge-case checks via test/edge-harness.ts).
