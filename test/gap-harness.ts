// Copyright 2026 Edward Rajah
// SPDX-License-Identifier: Apache-2.0
//
// Gap-fix tests for plugins/browser-guard.ts:
//   - claims persist to disk and rehydrate in a FRESH process (restart/resume)
//   - browser_tabs select claims the (current) tab (resume path)
//   - browser_run_code_unsafe / browser_evaluate closing code is denied
//   - shell commands that kill/stop the shared Chrome are denied
//   - benign code/shell commands are allowed
//
// Modes:
//   bun test/gap-harness.ts claim  <sessionID> <url>   (process 1: claim + exit)
//   bun test/gap-harness.ts verify <sessionID> <url>   (process 2: fresh import, close must be allowed)
//   bun test/gap-harness.ts unit  <sessionID> <url1> <url2>  (select/code/shell checks)
//
// Persistence uses XDG_STATE_HOME; run.sh points it at a throwaway dir.

import { dirname, resolve } from "path"
import { fileURLToPath } from "url"

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = resolve(HERE, "../plugins/browser-guard.ts")
const PORT = process.env.PLAYWRIGHT_MCP_CDP_PORT ?? "9222"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const [mode, sessionID, url1, url2] = process.argv.slice(2)
if (!mode || !sessionID || !url1) {
  console.error("usage: bun test/gap-harness.ts <claim|verify|unit> <sessionID> <url> [url2]")
  process.exit(2)
}

async function createTab(target: string) {
  const { webSocketDebuggerUrl } = await (
    await fetch(`http://127.0.0.1:${PORT}/json/version`)
  ).json()
  const s = new WebSocket(webSocketDebuggerUrl)
  await new Promise((r) => s.addEventListener("open", r))
  s.send(JSON.stringify({ id: 1, method: "Target.createTarget", params: { url: target } }))
  await sleep(500)
  s.close()
}

async function loadHooks() {
  const { BrowserGuard } = await import(PLUGIN)
  return await (BrowserGuard as any)({} as any)
}

const results: string[] = []
const check = (name: string, ok: boolean) => {
  results.push(`${ok ? "PASS" : "FAIL"} ${name}`)
  if (!ok) process.exitCode = 1
}

if (mode === "claim") {
  // Process 1: open a real tab and claim it, then exit. The claim must be
  // on disk for process 2.
  await createTab(url1)
  const hooks = await loadHooks()
  await hooks["tool.execute.before"](
    { tool: "playwright_browser_tabs", sessionID, callID: "c" },
    { args: { action: "new", url: url1 } },
  )
  console.log(results.join("\n") || "CLAIMED")
  process.exit(0)
}

if (mode === "verify") {
  // Process 2 (fresh import, empty memory): the persisted claim must let a
  // close through — proving rehydration. The tab from process 1 still lives
  // in Chrome (CDP intersection), plus the inert seed.
  const hooks = await loadHooks()
  try {
    await hooks["tool.execute.before"](
      { tool: "playwright_browser_tabs", sessionID, callID: "c" },
      { args: { action: "close", index: 0 } },
    )
    check("persisted claim rehydrates in fresh process (close allowed)", true)
  } catch (e: any) {
    check("persisted claim rehydrates in fresh process (close allowed)", false)
    console.error(String(e?.message ?? e))
  }
  console.log(results.join("\n"))
  process.exit(0)
}

if (mode === "unit") {
  if (!url2) {
    console.error("unit mode needs url2")
    process.exit(2)
  }
  const hooks = await loadHooks()
  const before = (tool: string, args: any) =>
    hooks["tool.execute.before"]({ tool, sessionID, callID: "c" }, { args })
  const after = (input: any, output: any) => hooks["tool.execute.after"](input, output)

  // ── select claims the current tab (resume path) ──
  await createTab(url1)
  await createTab(url2)
  await after(
    { tool: "playwright_browser_tabs", sessionID, args: { action: "select", index: 1 } },
    { output: `### Open tabs\n- 0: [a](${url1})\n- 1: (current) [b](${url2})` },
  )
  try {
    await before("playwright_browser_tabs", { action: "close", index: 0 })
    check("select-claim alone does not allow close (other tab foreign)", false)
  } catch {
    check("select-claim alone does not allow close (other tab foreign)", true)
  }
  // Claim the remaining tab too; now every live tab is ours → allowed.
  await before("playwright_browser_tabs", { action: "new", url: url1 })
  try {
    await before("playwright_browser_tabs", { action: "close", index: 0 })
    check("select + new claims allow close", true)
  } catch {
    check("select + new claims allow close", false)
  }

  // ── arbitrary-code close attempts denied ──
  const deniedCode = async (name: string, tool: string, args: any) => {
    try {
      await before(tool, args)
      check(name, false)
    } catch {
      check(name, true)
    }
  }
  await deniedCode("run_code browser.close() denied", "playwright_browser_run_code_unsafe", {
    code: "async (page) => { await browser.close(); }",
  })
  await deniedCode("run_code page.close() denied", "playwright_browser_run_code_unsafe", {
    code: "async (page) => { await page.close(); }",
  })
  await deniedCode("evaluate Browser.close denied", "playwright_browser_evaluate", {
    function: "async () => { await fetch('ws'); }",
    code: "await cdp.send('Browser.close')",
  })

  // Benign code allowed.
  try {
    await before("playwright_browser_run_code_unsafe", {
      code: "async (page) => { await page.click('#ok'); return page.title(); }",
    })
    check("benign run_code allowed", true)
  } catch {
    check("benign run_code allowed", false)
  }

  // ── shell kills denied, benign shell allowed ──
  const deniedShell = async (name: string, cmd: string) => {
    try {
      await before("bash", { command: cmd })
      check(name, false)
    } catch {
      check(name, true)
    }
  }
  await deniedShell("shell chrome-cdp-profile --stop denied", "~/bin/chrome-cdp-profile --stop")
  await deniedShell("shell pkill remote-debugging-port denied", "pkill -f '[r]emote-debugging-port=9222'")
  await deniedShell("shell pkill chromium denied", "pkill -f chromium")
  try {
    await before("bash", { command: "ls -la ~/dev/opencode-shared-browser && curl -s http://127.0.0.1:8000/pricing.html | head -c 100" })
    check("benign shell allowed", true)
  } catch {
    check("benign shell allowed", false)
  }

  console.log(results.join("\n"))
  process.exit(0)
}

console.error(`unknown mode: ${mode}`)
process.exit(2)
