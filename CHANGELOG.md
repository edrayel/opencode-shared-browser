# Changelog

All notable changes to this project are documented here. The format is based
on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-13

OpenCode v2 alignment, crash/resume tab identity, and close-bypass hardening.
Tracked in #1 and #2.

### Added

- Dual v1/v2 guard plugin: `server()` hooks plus default `{id, setup}` on
  `ctx.tool.hook`, sharing one enforcement core; tools matched by bare suffix
  (prefixed, bare, or codemode names).
- `--shared-browser-context` in the MCP wrapper (CDP mode): Playwright itself
  now refuses `browser_close`, even in `--pure` sessions.
- Wayland headful fallback in `chrome-cdp-profile` for service contexts with
  no DISPLAY (`--ozone-platform=wayland`) before the headless fallback.
- Flavour-aware JSONC patcher (`bin/_osb-config.mjs`): AST-span edits,
  creates missing plugin arrays, removes legacy guard entries, validates
  before/after. OpenCode v2 gets a `plugins/browser-guard/` directory plugin
  and native MCP timeout object; Kilo keeps v1 shapes.
- `SECURITY.md` (private vulnerability reporting), `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, GitHub issue/PR templates, CI workflow (shellcheck,
  syntax, bundle checks), `.editorconfig`, `package.json` manifest.

### Changed

- Tab ownership is a per-URL multiset: a close requires a live claim for
  every tab on each URL (same-URL collision fix).
- Claims persist to XDG state and rehydrate across restarts (TTL-pruned,
  intersected with live CDP tabs); `browser_tabs select` claims the current
  tab as the resume path (`list` → `select` → snapshot).
- `browser_navigate` claims before load plus Playwright's resolved `goto`
  URL after; the dead `browser_tabs navigate` action handling was dropped
  (no longer exists upstream).
- Idle watchdog converts TTL/poll milliseconds to seconds once (previously
  compared seconds against ms values — ~10-day stops); XDG log paths
  throughout.
- Wrapper resolves/installs Chromium only in `local` mode.
- AppArmor profile templates `$HOME` at install time instead of hardcoding
  one user's path.
- Test race barrier fixed (waited before creating the GO signal).

### Security

- Deny browser/context/page close spellings in `browser_run_code_unsafe`
  and `browser_evaluate`; deny shell commands that stop/kill the shared
  Chrome (`chrome-cdp-profile --stop`, `pkill`/`kill` on the CDP port or
  Chromium). Benign code/shell work passes (pattern filter, not a sandbox).

### Tests

- Suite grew from 12 to 28 checks: v2 adapter event shapes, duplicate-URL
  multiset, cross-process persistence rehydration, select-claim, code/shell
  bypass denials.

## [0.1.0] - 2026-10-02

Initial shared-browser hygiene release.

### Added

- Shared signed-in Chrome over CDP (`bin/chrome-cdp-profile`): persistent
  profile opened once, N opencode instances attach via the Playwright MCP
  wrapper (`bin/playwright-mcp-chromium-safe`).
- Guard plugin (`plugins/browser-guard.ts`): `browser_close` always denied,
  last-tab close denied, explicit-index requirement, foreign-tab close
  denial (MCP index does not map onto CDP targets), 15-minute claim TTL,
  inert-tab handling, audit logging.
- Installer/uninstaller with strict JSONC patcher, idle watchdog, AppArmor
  sandbox profile, opencode + kilo wiring.
- Test suite on an isolated throwaway browser (port 9333): single-instance,
  3-way race, TTL expiry, edge cases.
- Apache-2.0 licence.

[0.2.0]: https://github.com/edrayel/opencode-shared-browser/releases/tag/v0.2.0
[0.1.0]: https://github.com/edrayel/opencode-shared-browser/releases/tag/v0.1.0
