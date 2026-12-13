// Copyright 2026 Edward Rajah
// SPDX-License-Identifier: Apache-2.0
//
// Licensed under the Apache License, Version 2.0. See ./LICENSE at the repo root.
import type { Plugin } from "@opencode-ai/plugin"
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { homedir } from "os"
import { dirname, join } from "path"

/**
 * Hard guarantees for the shared Playwright browser.
 *
 * The MCP attaches over CDP to one long-lived Chrome holding live Google
 * sign-ins (see ~/bin/chrome-cdp-profile). Every opencode instance connected to
 * it shares the same tabs, the same cookies, and the same browser process, so a
 * careless tool call from one instance can break every other instance.
 *
 * AGENTS.md asks the model to be careful. This plugin makes it unnecessary.
 * Enforcement is fail-closed: if ownership cannot be proven, the call is denied.
 *
 * Supports both OpenCode plugin APIs from one file (auto-discovered from
 * ~/.config/opencode/plugins/):
 *   - v1 (and Kilo): named `server()` returning "tool.execute.before/after" hooks.
 *   - v2: default export {id, setup} registering ctx.tool.hook("execute.*").
 * Both adapters funnel into the same beforeToolCall/afterToolCall functions,
 * so v1 and v2 decisions cannot drift.
 */

const CDP_PORT = process.env.PLAYWRIGHT_MCP_CDP_PORT ?? "9222"
const CDP = `http://127.0.0.1:${CDP_PORT}`

/**
 * How long a tab claim stays valid. Ownership lives only in this process, so a
 * tab opened by an instance that has since exited would otherwise look foreign
 * forever and block every close. After this long we stop trusting our own claim
 * and the tab counts as unowned again — which is the safe direction, since a
 * stale claim must never be used to justify closing someone else's tab.
 */
const OWNERSHIP_TTL_MS = Number(process.env.BROWSER_GUARD_TTL_MS ?? 15 * 60_000)

/**
 * Pages that hold no work: no navigation, no site storage, nothing another
 * instance could lose. The browser keeps one seed tab open at all times, so
 * these are ignored when deciding whether a foreign tab blocks a close.
 */
const INERT_URLS = new Set(["about:blank", "chrome://newtab/", "chrome://new-tab-page/"])

/** Bare Playwright MCP tool names (no server prefix). */
const BROWSER_CLOSE = "browser_close"
const BROWSER_TABS = "browser_tabs"
const BROWSER_NAVIGATE = "browser_navigate"
const BROWSER_RUN_CODE = "browser_run_code_unsafe"
const BROWSER_EVALUATE = "browser_evaluate"

/** Shell tool names across hosts (v1 `bash`, v2 `shell_command` naming varies). */
const SHELL_TOOLS = new Set(["bash", "shell_command", "shell"])

/**
 * sessionID -> Map<url, count of live claims, each with its claim epoch>.
 *
 * Ownership is a multiset (url -> timestamps), not a set: two sessions can each
 * hold a tab on the same URL, and a single session can hold several. A set
 * keyed by URL would let one session's claim "cover" another session's tab on
 * the same URL — exactly the same-URL collision documented in the README.
 * Counting claims lets a close be allowed only when this session's live claim
 * count covers every non-inert tab on each URL.
 */
const OWNED = new Map<string, Map<string, number[]>>()

/**
 * Tool names arrive as `playwright_browser_close` in v1 (server-prefixed by
 * OpenCode) and as an effective name in v2 (`{server}_{tool}` via
 * `effectiveName`, namespace dots become underscores). Match on the bare tool
 * suffix so neither prefix convention can silently disable the guard. The
 * leading underscore requirement avoids matching unrelated tools that merely
 * end with the same characters.
 */
function bareTool(tool: string): string {
  const t = String(tool ?? "")
  for (const name of [BROWSER_CLOSE, BROWSER_TABS, BROWSER_NAVIGATE, BROWSER_RUN_CODE, BROWSER_EVALUATE]) {
    if (t === name || t.endsWith(`_${name}`)) return name
  }
  return t
}

/**
 * Durable claim store. Ownership used to live only in process memory, so an
 * opencode restart (crash/resume) forgot every claim: resumed sessions then
 * silently adopted the first tab as current and could work the wrong tab,
 * and closes failed closed until tabs were re-navigated. Claims now persist
 * to disk keyed by sessionID and are rehydrated on load — but ONLY as a
 * resume hint: before any close decision they are TTL-pruned and intersected
 * with the tabs CDP says are actually live, so a stale or forged entry can
 * never justify closing a tab that is not there. `select` (below) is the
 * explicit resume action a model takes after `list`.
 */
function statePath(): string {
  const base = process.env.XDG_STATE_HOME ?? join(homedir(), ".local", "state")
  return join(base, "opencode", "browser-guard-tabs.json")
}

let persistedLoaded = false

function loadPersisted() {
  if (persistedLoaded) return
  persistedLoaded = true
  try {
    const file = statePath()
    if (!existsSync(file)) return
    const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, number[]>>
    for (const [sessionID, urls] of Object.entries(data)) {
      if (!urls || typeof urls !== "object") continue
      const m = new Map<string, number[]>()
      for (const [url, stamps] of Object.entries(urls)) {
        if (Array.isArray(stamps)) m.set(url, stamps.filter((n) => Number.isFinite(n)))
      }
      if (m.size) OWNED.set(sessionID, m)
    }
  } catch {
    /* unreadable state must not break enforcement; start empty (fail closed) */
  }
}

function savePersisted() {
  try {
    const file = statePath()
    mkdirSync(dirname(file), { recursive: true })
    const out: Record<string, Record<string, number[]>> = {}
    for (const [sessionID, m] of OWNED) {
      out[sessionID] = {}
      for (const [url, stamps] of m) out[sessionID][url] = stamps
    }
    writeFileSync(file, JSON.stringify(out))
  } catch {
    /* persistence is best-effort; in-memory enforcement is authoritative */
  }
}

/**
 * True only for calls that navigate the current tab (browser_navigate). Only
 * those may re-parent a URL to this session. Other tools/actions (list,
 * close, select, …) echo unrelated URLs in their output and must not claim
 * them. `browser_tabs` has no navigate action in current Playwright MCP
 * (list/new/close/select only); `new` claims via its args instead.
 */
function isNavigationCall(call: { tool: string }): boolean {
  return call.tool === BROWSER_NAVIGATE
}

function logPath(): string {
  const base =
    process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share")
  // Kilo keeps its logs under ~/.local/share/kilo; honour that when the
  // guard was installed there (detected via the config dir in the path is
  // unreliable, so fall back to opencode's mcp-logs which both tools read).
  return join(base, "opencode", "mcp-logs", "browser-guard.log")
}

function log(msg: string) {
  const line = `${new Date().toISOString()} ${msg}`
  console.error(`[browser-guard] ${line}`)
  // Append to the MCP log directory so denials are auditable after the fact.
  try {
    const file = logPath()
    mkdirSync(join(file, ".."), { recursive: true })
    appendFileSync(file, `${line}\n`)
  } catch {
    /* auditing must never break enforcement */
  }
}

function owned(sessionID: string): Map<string, number[]> {
  let m = OWNED.get(sessionID)
  if (!m) {
    m = new Map<string, number[]>()
    OWNED.set(sessionID, m)
  }
  return m
}

/** Claim a tab for this session, refreshing the TTL. */
function claim(sessionID: string, url: string) {
  if (!url) return
  loadPersisted()
  const m = owned(sessionID)
  const stamps = m.get(url) ?? []
  stamps.push(Date.now())
  m.set(url, stamps)
  savePersisted()
}

/** Drop claims older than the TTL so finished instances stop blocking closes. */
function pruneExpired(sessionID: string) {
  loadPersisted()
  const m = OWNED.get(sessionID)
  if (!m) return
  const cutoff = Date.now() - OWNERSHIP_TTL_MS
  let changed = false
  for (const [url, stamps] of m) {
    const live = stamps.filter((ts) => ts >= cutoff)
    if (live.length === 0) {
      m.delete(url)
      changed = true
    } else if (live.length !== stamps.length) {
      m.set(url, live)
      changed = true
    }
  }
  if (changed) savePersisted()
}

/**
 * Live owned-URL counts for this session after TTL pruning:
 * url -> number of tabs on that URL this session still legitimately claims.
 */
function liveOwnedCounts(sessionID: string): Map<string, number> {
  pruneExpired(sessionID)
  const counts = new Map<string, number>()
  for (const [url, stamps] of owned(sessionID)) counts.set(url, stamps.length)
  return counts
}

/**
 * Live page targets from CDP.
 *
 * The order of this list is NOT the order the MCP enumerates tabs (verified:
 * with tabs [pricing, about] the MCP reported index 0 = pricing while CDP
 * listed about first). Callers must therefore compare by membership only.
 */
async function liveTabs(): Promise<string[] | null> {
  try {
    const res = await fetch(`${CDP}/json/list`, { signal: AbortSignal.timeout(2000) })
    if (!res.ok) return null
    const targets = (await res.json()) as Array<{ type: string; url: string }>
    return targets.filter((t) => t.type === "page").map((t) => t.url)
  } catch {
    return null
  }
}

/**
 * Normalise a user-supplied navigation URL the way Playwright does
 * (checkUrlAndNavigate: bare hosts get http:// for localhost/127.0.0.1,
 * https:// otherwise), so a before-hook claim matches the URL CDP later
 * reports for the tab. Returns "" for inert/empty input.
 */
function normalizeNavUrl(raw: string): string {
  const url = String(raw ?? "").trim()
  if (!url || INERT_URLS.has(url)) return ""
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url)) return url
  if (/^(about|data|blob|javascript):/i.test(url)) return url
  if (
    url.startsWith("localhost") ||
    url.startsWith("127.0.0.1") ||
    url.startsWith("0.0.0.0") ||
    url.startsWith("[::1]")
  ) {
    return `http://${url}`
  }
  return `https://${url}`
}

/**
 * Arbitrary-code tools must not become a browser_close bypass. Deny code that
 * closes the browser/context, closes arbitrary targets over CDP, or closes
 * pages through Playwright handles. This is pattern-based defence-in-depth,
 * not a sandbox: determined code can always find another spelling. The point
 * is that the obvious `browser.close()` / `page.close()` one-liners a model
 * reaches for are refused with the same explanation as browser_close.
 */
const CLOSE_CODE_PATTERNS: Array<{ re: RegExp; why: string }> = [
  { re: /\bbrowser\s*\.\s*close\s*\(/, why: "browser.close() terminates the shared browser" },
  { re: /\bbrowserContext\s*\.\s*close\s*\(/, why: "browserContext.close() tears down the shared context" },
  { re: /\bcontext\s*\.\s*close\s*\(/, why: "context.close() tears down the shared context" },
  { re: /\bpage\s*\.\s*close\s*\(/, why: "page.close() can close any tab, not just yours" },
  { re: /closeTarget/, why: "Target.closeTarget closes arbitrary tabs over CDP" },
  { re: /Browser\s*\.\s*close/, why: "Browser.close terminates the shared Chrome" },
  { re: /Target\s*\.\s*closeTarget/, why: "Target.closeTarget closes arbitrary tabs over CDP" },
]

function codeClosesSharedBrowser(code: string): string | null {
  for (const { re, why } of CLOSE_CODE_PATTERNS) if (re.test(code)) return why
  return null
}

/**
 * Shell commands that stop the shared Chrome out from under every instance.
 * Matched narrowly: the launcher's own stop verb, or kill signals aimed at
 * the CDP port / Chromium processes. Ordinary process management (killing
 * your own dev server, `pkill node`, …) is untouched.
 */
const SHELL_KILL_PATTERNS: Array<{ re: RegExp; why: string }> = [
  { re: /chrome-cdp-profile\b[^|;&]*--stop/, why: "stops the shared Chrome for every instance" },
  { re: /\bpkill\b[^|;&]*(remote-debugging-port|chrome-cdp|9222)/, why: "kills the shared Chrome by CDP port" },
  { re: /\bkill(all)?\b[^|;&]*(remote-debugging-port|chrome-cdp)/, why: "kills the shared Chrome by CDP port" },
  { re: /\bpkill\b[^|;&]*\bchrom(e|ium)\b/, why: "kills Chromium processes, including the shared browser" },
]

function shellKillsSharedBrowser(cmd: string): string | null {
  for (const { re, why } of SHELL_KILL_PATTERNS) if (re.test(cmd)) return why
  return null
}

async function beforeToolCall(rawTool: string, sessionID: string, args: Record<string, any>) {
  const tool = bareTool(rawTool)

  // ── Rule 1: never tear down the shared browser ──────────────────────────
  if (tool === BROWSER_CLOSE) {
    log(`DENY ${rawTool} session=${sessionID}`)
    throw new Error(
      "BLOCKED by browser-guard: browser_close would terminate the shared Chrome " +
        "that every other opencode instance is using, killing their in-flight work. " +
        "Release your tab instead with browser_tabs action=close.",
    )
  }

  // ── Rule 1b: arbitrary code must not smuggle a browser close ────────────
  if (tool === BROWSER_RUN_CODE || tool === BROWSER_EVALUATE) {
    const code = String(args.code ?? args.function ?? args.script ?? args.expression ?? "")
    const why = code ? codeClosesSharedBrowser(code) : null
    if (why) {
      log(`DENY ${rawTool} (${why}) session=${sessionID}`)
      throw new Error(
        `BLOCKED by browser-guard: ${why}. The shared Chrome serves every opencode ` +
          "instance; closing it or its context kills their in-flight work. " +
          "Release your tab instead with browser_tabs action=close.",
      )
    }
    return
  }

  // ── Rule 1c: shell must not stop the shared browser ──────────────────────
  if (SHELL_TOOLS.has(tool)) {
    const cmd = String(args.command ?? args.cmd ?? "")
    const why = cmd ? shellKillsSharedBrowser(cmd) : null
    if (why) {
      log(`DENY shell (${why}) session=${sessionID}`)
      throw new Error(
        `BLOCKED by browser-guard: this command ${why}. Stop the shared browser ` +
          "only outside an instance (`~/bin/chrome-cdp-profile --stop` from your " +
          "own terminal) when no instance is using it.",
      )
    }
    return
  }

  if (tool !== BROWSER_TABS && tool !== BROWSER_NAVIGATE) return

  // ── Rule 2: record tabs we open or re-parent, so we can prove ownership later ──
  // Claiming in the before-hook (not only after) means a redirect, a failed
  // load, or a tool-output shape change cannot leave our own tab looking
  // foreign. The after-hook additionally claims Playwright's resolved URL.
  if (tool === BROWSER_TABS) {
    const action = String(args.action ?? "list")
    if (action === "new") {
      const url = normalizeNavUrl(String(args.url ?? ""))
      if (url) {
        claim(sessionID, url)
        log(`OWN ${url} session=${sessionID}`)
      }
      return
    }
    if (action !== "close") return
  } else {
    // browser_navigate: claim the destination before it loads.
    const url = normalizeNavUrl(String(args.url ?? ""))
    if (url) {
      claim(sessionID, url)
      log(`OWN ${url} session=${sessionID}`)
    }
    return
  }

  // Validate the index before spending time on the CDP round-trip: an
  // explicit non-negative integer is required for any close attempt.
  const index = args.index
  if (!Number.isInteger(index) || index < 0) {
    log(`DENY close with invalid index session=${sessionID}`)
    throw new Error(
      "BLOCKED by browser-guard: browser_tabs close requires an explicit, " +
        "non-negative integer index. Run browser_tabs list first and close " +
        "only a tab you opened.",
    )
  }

  const tabs = await liveTabs()
  if (!tabs) {
    log(`DENY close (cannot reach CDP on ${CDP}) session=${sessionID}`)
    throw new Error(
      `BLOCKED by browser-guard: cannot read live tabs from ${CDP}, so tab ownership ` +
        "cannot be verified. Start Chrome with ~/bin/chrome-cdp-profile, or verify manually " +
        "with browser_tabs list.",
    )
  }

  // ── Rule 3: refuse to close while another instance's tabs are present ────
  //
  // The MCP's tab index and CDP's /json/list order are NOT the same: with
  // tabs [pricing, about] the MCP reports index 0 = pricing while CDP lists
  // about first. Looking up an MCP index in the CDP array therefore validates
  // the wrong tab — observed letting an unowned about:blank tab close while the
  // guard believed it was closing an owned one.
  //
  // browser_tabs close accepts no target ID, so there is no way to address one
  // specific tab and prove it is ours. We therefore deny closes whenever a
  // foreign tab exists at all: without trustworthy ordering we cannot rule out
  // hitting it. Closing is permitted only when every live tab is either ours or
  // inert, in which case any tab closed is safe by definition.
  //
  // Ownership is counted per URL (multiset): if two tabs share a URL, this
  // session must hold a live claim for *each* of them. A single claim must
  // never "cover" another instance's tab on the same URL.
  //
  // Inert pages (about:blank, the new-tab page) are excluded because they hold
  // no navigation and no site state. The browser always keeps one seed tab, and
  // it is never claimed by any session, so treating it as foreign would deny
  // every close forever and make the guard unusable.
  const ours = liveOwnedCounts(sessionID)
  const foreign: string[] = []
  const remaining = new Map(ours)
  for (const u of tabs) {
    if (INERT_URLS.has(u)) continue
    const left = remaining.get(u) ?? 0
    if (left > 0) remaining.set(u, left - 1)
    else foreign.push(u)
  }

  if (foreign.length > 0) {
    log(`DENY close: ${foreign.length} foreign tab(s) present session=${sessionID}`)
    throw new Error(
      `BLOCKED by browser-guard: ${foreign.length} tab(s) here are not owned by this ` +
        `session (${foreign.join(", ")}), so they belong to another opencode instance. ` +
        "The MCP's tab index does not map reliably onto a CDP target, so a close could " +
        "destroy another instance's work. Close tabs only when you are the sole instance " +
        "using this browser; otherwise leave your tabs open for the user to tidy.",
    )
  }

  if (index >= tabs.length) {
    log(`DENY close with out-of-range index (index=${index} of ${tabs.length}) session=${sessionID}`)
    throw new Error(
      `BLOCKED by browser-guard: index ${index} is out of range (${tabs.length} open tab(s)). ` +
        "Run browser_tabs list first and close only a tab you opened.",
    )
  }

  // Guard against closing the final tab, which kills the shared browser.
  if (index >= tabs.length - 1) {
    log(`DENY close of last tab (index=${index} of ${tabs.length}) session=${sessionID}`)
    throw new Error(
      `BLOCKED by browser-guard: index ${index} is the last open tab (${tabs.length} total). ` +
        "Closing it terminates the shared browser for all opencode instances. " +
        "Leave one tab open.",
    )
  }

  // Every live tab is ours, so whichever one the index resolves to is ours.
  log(`ALLOW close index=${index} of ${tabs.length} session=${sessionID}`)
}

async function afterToolCall(
  rawTool: string,
  sessionID: string,
  args: Record<string, any>,
  text: string,
) {
  const tool = bareTool(rawTool)

  // Resume path: an explicit `browser_tabs select` makes that tab current in
  // THIS client. Claim the (current) URL from Playwright's own tab list —
  // this is how a crashed/resumed instance rebinds to its tab after `list`.
  // `list` alone never claims (it echoes foreign tabs); only the selected,
  // current line counts.
  if (tool === BROWSER_TABS && String(args.action ?? "") === "select") {
    const current = /^- \d+:\s*\(current\)\s*\[[^\]]*\]\(([^)]+)\)/m.exec(text)?.[1]
    if (current && !INERT_URLS.has(current)) {
      claim(sessionID, current)
      log(`OWN (select) ${current} session=${sessionID}`)
    }
    return
  }

  // Only a navigation may re-parent its URL to this session. Other
  // browser_tabs actions (list, close, …) echo unrelated URLs
  // in their output; claiming those would mark foreign tabs as owned.
  if (!isNavigationCall({ tool })) return
  const url =
    /await page\.goto\(['"]([^'"]+)['"]\)/.exec(text)?.[1] ??
    /https?:\/\/[^\s"'<>)\]]+/.exec(text)?.[0] ??
    ""
  if (url) claim(sessionID, url)
}

/** v1 entrypoint (OpenCode 1.x and Kilo): named hooks via `server()`. */
export const BrowserGuard: Plugin = async () => {
  return {
    "tool.execute.before": async (input, output) => {
      await beforeToolCall(
        input.tool,
        input.sessionID,
        (output.args ?? {}) as Record<string, any>,
      )
    },
    "tool.execute.after": async (input, output) => {
      await afterToolCall(
        input.tool,
        input.sessionID,
        (((input as any).args ?? (output as any).args ?? {}) as Record<string, any>),
        String(output?.output ?? ""),
      )
    },
  }
}

// OpenCode 2: the loader requires a default export of {id, setup}; v1 named
// hooks do not run there. Port of the adapters above onto ctx.tool.hook —
// same enforcement functions, so v1 and v2 decisions cannot drift.
// Event shapes per @opencode/plugin promise ToolHooks:
//   execute.before: {tool, sessionID, input, ...}
//   execute.after:  {..., status: "completed"|"error", result|error}
// Tool.Result content is string | Array<{type:"text", text}>; MCP results
// also arrive via result.output. Normalise all three to plain text.
function resultText(event: any): string {
  if (event?.status !== "completed") return ""
  const result = event.result ?? {}
  if (typeof result.content === "string") return result.content
  const parts = Array.isArray(result.content) ? result.content : []
  const text = parts
    .filter((part: any) => part?.type === "text")
    .map((part: any) => String(part.text ?? ""))
    .join("\n")
  return text || String(result.output ?? "")
}

export default {
  id: "browser-guard",
  async setup(ctx: any) {
    await ctx.tool.hook("execute.before", async (event: any) => {
      await beforeToolCall(
        String(event.tool ?? ""),
        String(event.sessionID ?? ""),
        (event.input ?? {}) as Record<string, any>,
      )
    })
    await ctx.tool.hook("execute.after", async (event: any) => {
      await afterToolCall(
        String(event.tool ?? ""),
        String(event.sessionID ?? ""),
        (event.input ?? {}) as Record<string, any>,
        resultText(event),
      )
    })
  },
  async server() {
    return BrowserGuard({} as any)
  },
}
