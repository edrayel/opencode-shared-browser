#!/usr/bin/env node
// Strict JSONC config patcher for opencode-shared-browser install/uninstall.
//
// Usage:
//   node _osb-config.mjs install  <config-path> <plugin-path> <mcp-cmd>
//   node _osb-config.mjs purge    <config-path> <plugin-path>
//
// Both modes require the config to parse as JSONC (jsonc-parser tolerates
// comments and trailing commas); the edited result must parse as well.
// Edits are anchored on the well-known "plugin" array and "playwright"
// object blocks; a missing anchor is a hard error.
import fs from "fs"
import path from "path"
import { createRequire } from "module"

const require = createRequire(import.meta.url)

function die(msg) {
  console.error(`_osb-config: ${msg}`)
  process.exit(1)
}

function loadJsoncParser() {
  try {
    return require("jsonc-parser")
  } catch {
    /* try env-provided locations */
  }
  const candidates = []
  const envDir = process.env.JSONC_PARSER_DIR
  if (envDir) candidates.push(path.join(envDir, "jsonc-parser"))
  if (process.env.NODE_PATH) {
    for (const dir of process.env.NODE_PATH.split(path.delimiter)) {
      candidates.push(path.join(dir, "jsonc-parser"))
    }
  }
  for (const p of candidates) {
    try {
      return require(p)
    } catch {
      /* try next */
    }
  }
  die("jsonc-parser is not installed; run: npm install --prefix <dir> jsonc-parser")
}

const jsonc = loadJsoncParser()

function validateJsonc(text, file) {
  try {
    jsonc.parse(text)
  } catch (e) {
    die(`${file}: not valid JSONC: ${e && e.message ? e.message : e}`)
  }
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/** Index of the "[" of the "plugin" array, or -1. */
function findPluginArray(text) {
  const m = /"plugin"\s*:\s*\[/.exec(text)
  if (!m) return -1
  return m.index + m[0].length - 1
}

/** Inclusive end of the "plugin" array (first "]" after its "["). */
function findPluginArrayEnd(text) {
  const open = findPluginArray(text)
  if (open < 0) return -1
  return text.indexOf("]", open)
}

function buildPlaywrightBlock(indent, cmd, enabled) {
  return [
    indent + '"playwright": {',
    indent + '  "type": "local",',
    indent + '  "timeout": 30000,',
    indent + '  "command": [',
    ...cmd.map((c) => indent + `    ${JSON.stringify(c)}`),
    indent + '  ],',
    indent + `  "enabled": ${enabled}`,
    indent + '},',
  ].join("\n")
}

/** Replace the whole "playwright": { ... } block (including its trailing comma). */
function replacePlaywrightBlock(text, buildFn) {
  const m = /^([ \t]*)"playwright"[ \t]*:[ \t]*\{/m.exec(text)
  if (!m) die("config: playwright MCP block not found")
  const indent = m[1]
  // Find the matching close brace of the object literal.
  let depth = 0
  let i = text.indexOf("{", m.index)
  let inStr = false
  let esc = false
  for (; i < text.length; i++) {
    const c = text[i]
    if (esc) { esc = false; continue }
    if (c === "\\") { esc = true; continue }
    if (c === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (c === "{") depth++
    else if (c === "}") {
      depth--
      if (depth === 0) break
    }
  }
  if (depth !== 0) die("config: playwright MCP block is not terminated")
  let end = i + 1
  let j = end
  while (j < text.length && /\s/.test(text[j])) j++
  if (text[j] === ",") end = j + 1
  return text.slice(0, m.index) + buildFn(indent) + text.slice(end)
}

function installMode(configPath, pluginPath, mcpCmd) {
  let text = fs.readFileSync(configPath, "utf8")
  validateJsonc(text, configPath)

  // plugin array: insert the guard plugin path if missing.
  const open = findPluginArray(text)
  if (open < 0) die(`${configPath}: "plugin" array not found`)
  const close = findPluginArrayEnd(text)
  if (close < 0) die(`${configPath}: "plugin" array is not terminated`)
  if (!text.slice(open + 1, close).includes(pluginPath)) {
    const inner = text.slice(open + 1, close).trim()
    if (inner === "") {
      // Empty array: replace [ ] with [ "path" ].
      text = text.slice(0, open) + `[ "${pluginPath}"]` + text.slice(close + 1)
    } else {
      // Non-empty: insert right after "[" with a trailing comma.
      text = text.slice(0, open + 1) + ` "${pluginPath}",` + text.slice(open + 1)
    }
  }

  // playwright block: point at the wrapper.
  text = replacePlaywrightBlock(text, (indent) => buildPlaywrightBlock(indent, [mcpCmd], "true"))

  validateJsonc(text, configPath)
  fs.writeFileSync(configPath, text)
  console.log(`${configPath}: installed guard plugin and playwright wrapper`)
}

function purgeMode(configPath, pluginPath) {
  let text = fs.readFileSync(configPath, "utf8")
  validateJsonc(text, configPath)

  // Remove the pluginPath entry (and its comma/newline).
  const open = findPluginArray(text)
  if (open < 0) die(`${configPath}: "plugin" array not found`)
  const close = findPluginArrayEnd(text)
  if (close < 0) die(`${configPath}: "plugin" array is not terminated`)
  const inner = text.slice(open + 1, close)
  const kept = inner.split(",").map((s) => s.trim()).filter((s) => {
    if (s === "") return false
    const unq = s.replace(/^"|"$/g, "")
    return unq !== pluginPath
  })
  const newArr = kept.length === 0 ? "[]" : `[ ${kept.join(", ")} ]`
  text = text.slice(0, open) + newArr + text.slice(close + 1)

  // Restore the playwright block to the npm default.
  text = replacePlaywrightBlock(text, (indent) => buildPlaywrightBlock(indent, ["playwright-mcp"], "false"))

  validateJsonc(text, configPath)
  fs.writeFileSync(configPath, text)
  console.log(`${configPath}: purged guard plugin and playwright entry`)
}

const mode = process.argv[2]
if (mode === "install") {
  if (process.argv.length < 6) die("usage: _osb-config.mjs install <config-path> <plugin-path> <mcp-cmd>")
  installMode(process.argv[3], process.argv[4], process.argv[5])
} else if (mode === "purge") {
  if (process.argv.length < 5) die("usage: _osb-config.mjs purge <config-path> <plugin-path>")
  purgeMode(process.argv[3], process.argv[4])
} else {
  die("usage: _osb-config.mjs install <config-path> <plugin-path> <mcp-cmd> | purge <config-path> <plugin-path>")
}
