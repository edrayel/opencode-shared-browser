// Copyright 2026 Edward Rajah
// SPDX-License-Identifier: Apache-2.0
//
// Edge-case tests for plugins/browser-guard.ts:
//   - close with index < 0 or a non-integer index is denied
//   - browser_tabs list output must NOT claim the listed tabs as owned
//
//   bun test/edge-harness.ts <sessionID> <url1> <url2>

import { dirname, resolve } from "path"
import { fileURLToPath } from "url"

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = resolve(HERE, "../plugins/browser-guard.ts")

const [sessionID, url1, url2] = process.argv.slice(2)
if (!sessionID || !url1 || !url2) {
  console.error("usage: bun test/edge-harness.ts <sessionID> <url1> <url2>")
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

const { BrowserGuard } = await import(PLUGIN)
const hooks: any = await (BrowserGuard as any)({} as any)
const call = (tool: string, args: any) =>
  hooks["tool.execute.before"]({ tool, sessionID, callID: "c" }, { args })
const after = (input: any, output: any) =>
  hooks["tool.execute.after"](input, output)

const results: string[] = []
const check = (name: string, ok: boolean) => {
  results.push(`${ok ? "PASS" : "FAIL"} ${name}`)
  if (!ok) process.exitCode = 1
}

// Two real tabs; only the first is claimed by this session.
await createTab(url1)
await createTab(url2)
try {
  await call("playwright_browser_tabs", { action: "new", url: url1 })
  check("claim via action=new recorded", true)
} catch (e: any) {
  check("claim via action=new recorded", false)
  console.error(String(e?.message ?? e))
}

// Negative index must be denied.
try {
  await call("playwright_browser_tabs", { action: "close", index: -1 })
  check("negative index denied", false)
} catch {
  check("negative index denied", true)
}

// Non-integer index must be denied.
try {
  await call("playwright_browser_tabs", { action: "close", index: 1.5 })
  check("non-integer index denied", false)
} catch {
  check("non-integer index denied", true)
}

// browser_tabs list output must not claim url2 (a foreign tab).
await after(
  { tool: "playwright_browser_tabs", sessionID, args: { action: "list" } },
  { output: `Tabs:\n- ${url1}\n- ${url2}` },
)

// A close attempt must still see url2 as foreign and be denied.
try {
  await call("playwright_browser_tabs", { action: "close", index: 0 })
  check("list does not claim foreign tab (close still denied)", false)
} catch {
  check("list does not claim foreign tab (close still denied)", true)
}

console.log(results.join("\n"))
