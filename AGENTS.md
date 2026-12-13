# opencode-shared-browser — Agent Guide

Let several opencode instances drive **one** signed-in Playwright browser over CDP — without them trampling each other.

## Search Cheaply (read this first — token efficiency)

- Code is NOT in the semantic index (retired 2026-10-18). Use `Grep`/`Glob` for code, `graphify` for structure.
- `README.md` documents the design rationale (why CDP rather than a shared profile, why the MCP tab index cannot be trusted, known limitations). Read it before changing the guard.
- The guard's behaviour is a **pure function of `(tool, args, sessionID, live tabs)`**, so the hook can be invoked directly in tests — no LLM agent needed.

## Quick Start

```bash
# One-step install (opencode + kilo)
bin/install.sh

# Or manual:
cp bin/chrome-cdp-profile bin/playwright-mcp-chromium-safe bin/chrome-cdp-idle-watchdog bin/_osb-config.mjs ~/bin/
mkdir -p ~/.config/opencode/plugins/browser-guard
cp plugins/browser-guard.ts ~/.config/opencode/plugins/browser-guard/index.ts
cp plugins/browser-guard.ts ~/.config/kilo/plugins/
chmod +x ~/bin/chrome-cdp-profile ~/bin/playwright-mcp-chromium-safe ~/bin/chrome-cdp-idle-watchdog

~/bin/chrome-cdp-profile          # start the shared Chrome (idempotent)
~/bin/chrome-cdp-profile --stop   # graceful stop
```

Wire-up snippet for `~/.config/opencode/opencode.jsonc`: `docs/opencode-config.md`.

## Tests

```bash
./test/run.sh
```

The suite drives the real plugin from separate long-lived processes and asserts both the decision **and** the resulting browser state, so a run only passes if no tab was destroyed. It uses its **own** throwaway browser on port 9333 — deliberately, because restarting the shared browser severs the CDP connection of every attached instance, and the shared profile may hold live credentials.

## Layout

```
bin/chrome-cdp-profile            launcher: persistent Chrome + CDP port 9222
bin/playwright-mcp-chromium-safe  MCP wrapper: attaches over CDP (default mode)
plugins/browser-guard.ts          enforcement plugin (allow/deny + logging)
test/race-harness.ts              one simulated instance holding ownership
test/ttl-harness.ts               TTL expiry behaviour
test/run.sh                       suite
docs/opencode-config.md           config snippet
docs/AGENTS.fragment.md           tab-discipline rules to paste into the global AGENTS.md
```

## Critical Rules

- **The browser is shared and may hold real credentials.** Every attached instance sees every tab and the same cookies / localStorage / IndexedDB bucket. Never treat a tab you did not open as yours.
- **`browser_close` is always denied**, and closing the last tab is denied for the same reason: either kills the browser for every instance, including ones mid-task.
- **`browser_tabs close` requires an explicit `index`.** A bare close cannot prove intent.
- **The MCP tab index does not map onto a CDP target** — measured: CDP returned `[0] about, [1] pricing` while the MCP reported `[0] pricing, [1] about`. Since `browser_tabs close` accepts no target ID, one specific tab cannot be addressed, so the guard permits a close only when every live tab is claimed by this session or inert.
- **The guard fails closed.** If it cannot reach CDP to enumerate tabs, all closes are denied — restart with `~/bin/chrome-cdp-profile` rather than working around it.
- Every allow/deny decision is appended to `~/.local/share/opencode/mcp-logs/browser-guard.log`.
- Sandbox is enabled via an AppArmor profile (`/etc/apparmor.d/playwright-chromium`). Add `--no-sandbox` back if your system lacks it.
- **Tab discipline (the rules above) is meant to be pasted into the global `~/.config/opencode/AGENTS.md`**, so the model knows why a call was denied. Full rationale text: `docs/AGENTS.fragment.md`.
