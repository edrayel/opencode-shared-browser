# Contributing

Thanks for helping keep shared browsing safe. This repo is small and
deliberately boring: bash launchers, one TypeScript guard plugin, one Node
JSONC patcher, and a bun-driven test suite.

## Development setup

Prerequisites:

- `bash`, `node` ≥ 20, `bun` ≥ 1.1, `curl`
- A Playwright Chromium in `~/.cache/ms-playwright`
  (`npx playwright install chromium` if you don't have one)

```bash
git clone https://github.com/edrayel/opencode-shared-browser
cd opencode-shared-browser
npm install            # jsonc-parser for bin/_osb-config.mjs
./bin/install.sh --dry-run   # preview; drop --dry-run to install
```

`bin/install.sh` deploys the launcher/wrapper/watchdog to `~/bin`, the guard
to both host plugin dirs, patches both configs (v2 shapes for opencode, v1
for kilo), and installs the AppArmor profile when passwordless sudo works.

## Running the tests

```bash
python3 -m http.server 8000 --directory /path/to/empty/dir   # dummy pages
./test/run.sh
```

The suite starts its **own** throwaway Chrome on port 9333 — never point it
at the shared browser (port 9222): restarting that browser severs every
attached instance, and its profile may hold live credentials. `run.sh`
asserts both the guard decision *and* the resulting browser state.

CI (`.github/workflows/ci.yml`) runs only the light checks — `bash -n`,
shellcheck, `node --check`, guard bundle. The browser suite is manual by
design; if you touch guard behaviour, run it locally and paste the count in
your PR.

## Test harnesses

Each `test/*-harness.ts` is a simulated instance (separate process, own
claims) driving the real plugin hooks directly — no LLM needed, because the
guard is a pure function of `(tool, args, sessionID, live tabs)`:

- `race-harness.ts` — concurrent instances holding tabs
- `ttl-harness.ts` — claim expiry
- `edge-harness.ts` — index validation, list-claim behaviour
- `v2-harness.ts` — default `setup()` event shapes (OpenCode v2)
- `gap-harness.ts` — persistence across processes, select-rebind,
  code/shell bypass denials

## Commit style

Conventional subjects (`feat:`, `fix:`, `docs:`, `test:`), body explaining
*why* (the failure mode, the upstream change that forced it), and a
`Co-authored-by: CommandCodeBot <noreply@commandcode.ai>` trailer when an
agent co-authored the change.

## Ground rules

- **Fail closed.** If ownership cannot be proven, deny. A stale claim must
  never justify closing a tab.
- **Never weaken the shared-browser invariants** to make a test pass —
  fix the harness or the claim logic instead.
- **No secrets in commits.** No cookies, tokens, profile files, or signed-in
  URLs. The `.gitignore` guards the obvious cases; check your diff anyway.
- Keep the two hosts in sync: guard behaviour must be identical via the v1
  `server()` adapter and the v2 `setup()` adapter. Shared enforcement
  functions, thin adapters.
