// Copyright 2026 Edward Rajah
// SPDX-License-Identifier: Apache-2.0
//
// OpenCode v2 adapter tests for plugins/browser-guard.ts.
//
// Drives the REAL default export's setup() with the exact event shapes from
// @opencode/plugin promise ToolHooks (packages/plugin/src/promise/tool.ts):
//   execute.before: {tool, sessionID, input, codemode, ...}
//   execute.after:  {..., status: "completed", result: {content|output}}
// Verifies:
//   - browser_close denied via v2 hook (prefixed and bare tool names)
//   - duplicate-URL tabs: one claim does NOT cover a second tab on same URL
//   - browser_navigate after-hook claims the resolved goto URL
//   - browser_tabs list output does NOT claim foreign tabs via v2 after-hook
//
//   bun test/v2-harness.ts <sessionID> <url1> <url2>

import { dirname, resolve } from "path"
import { fileURLToPath } from "url"

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = resolve(HERE, "../plugins/browser-guard.ts")

const [sessionID, url1, url2] = process.argv.slice(2)
if (!sessionID || !url1 || !url2) {
  console.error("usage: bun test/v2-harness.ts <sessionID> <url1> <url2>")
  process.exit(2)
}

const PORT = process.env.PLAYWRIGHT_MCP_CDP_PORT ?? "9222"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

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

// Load the v2 default export and capture the registered hooks.
const mod: any = await import(PLUGIN)
if (typeof mod.default?.setup !== "function") {
  console.error("FAIL v2 default export has no setup()")
  process.exit(1)
}
const registered: Record<string, (event: any) => Promise<void>> = {}
const ctx: any = {
  tool: {
    hook: async (name: string, cb: (event: any) => Promise<void>) => {
      registered[name] = cb
      return { dispose: async () => {} }
    },
  },
}
await mod.default.setup(ctx)
const before = registered["execute.before"]
const after = registered["execute.after"]
if (!before || !after) {
  console.error(`FAIL v2 setup registered hooks: ${Object.keys(registered).join(",")}`)
  process.exit(1)
}

const results: string[] = []
const check = (name: string, ok: boolean) => {
  results.push(`${ok ? "PASS" : "FAIL"} ${name}`)
  if (!ok) process.exitCode = 1
}

// v2-shaped event builders (upstream ToolHooks).
const beforeEvent = (tool: string, input: any) => ({
  tool,
  codemode: false,
  sessionID,
  agent: "build",
  messageID: "msg_1",
  id: "call_1",
  input,
})
const afterEvent = (tool: string, input: any, text: string) => ({
  tool,
  codemode: false,
  sessionID,
  agent: "build",
  messageID: "msg_1",
  id: "call_1",
  input,
  status: "completed",
  result: { content: [{ type: "text", text }] },
})

// browser_close denied (prefixed name, as v2 effectiveName produces).
try {
  await before(beforeEvent("playwright_browser_close", {}))
  check("v2 browser_close denied (prefixed)", false)
} catch {
  check("v2 browser_close denied (prefixed)", true)
}

// browser_close denied (bare codemode name).
try {
  await before(beforeEvent("browser_close", {}))
  check("v2 browser_close denied (bare)", false)
} catch {
  check("v2 browser_close denied (bare)", true)
}

// Two tabs on the SAME url; claim only one via action=new. A close must be
// denied: the single claim must not cover the second tab (multiset rule).
await createTab(url1)
await createTab(url1)
await sleep(500)
await before(beforeEvent("playwright_browser_tabs", { action: "new", url: url1 }))
try {
  await before(beforeEvent("playwright_browser_tabs", { action: "close", index: 0 }))
  check("v2 duplicate-URL close denied with single claim", false)
} catch {
  check("v2 duplicate-URL close denied with single claim", true)
}

// browser_navigate after-hook claims the resolved URL from tool output.
// Isolated check with a FRESH session: its only claim comes from the
// navigate after-hook, so an allowed close proves the claim was recorded.
// (The earlier duplicate-URL tabs belong to sessionID above and stay
// foreign to this fresh session — wait, claims are per-session, so close
// would still be denied by those. Instead verify via a second claim on the
// same session for the remaining url1 tab, then close must be allowed.)
await after(
  afterEvent(
    "playwright_browser_navigate",
    { url: url1 },
    `### Ran Playwright code\nawait page.goto('${url1}');`,
  ),
)
try {
  await before(beforeEvent("playwright_browser_tabs", { action: "close", index: 0 }))
  // Now both url1 tabs are claimed (action=new + navigate after-hook) and
  // the seed about:blank is inert, so the close is allowed.
  check("v2 navigate after-hook claims resolved URL", true)
} catch {
  check("v2 navigate after-hook claims resolved URL", false)
}

// browser_tabs list output must NOT claim foreign tabs via v2 after-hook.
await createTab(url2)
await after(
  afterEvent(
    "playwright_browser_tabs",
    { action: "list" },
    `### Open tabs\n- 0: [x](${url2})`,
  ),
)
try {
  await before(beforeEvent("playwright_browser_tabs", { action: "close", index: 0 }))
  check("v2 list does not claim foreign tab (close still denied)", false)
} catch {
  check("v2 list does not claim foreign tab (close still denied)", true)
}

console.log(results.join("\n"))
