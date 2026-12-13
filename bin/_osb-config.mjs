#!/usr/bin/env node
// Strict JSONC config patcher for opencode-shared-browser install/uninstall.
//
// Usage:
//   node _osb-config.mjs install <flavor> <config-path> <plugin-entry> <mcp-cmd>
//   node _osb-config.mjs purge   <flavor> <config-path> <plugin-entry>
//
// <flavor> is "opencode" (v2 config shapes) or "kilo" (v1 shapes — Kilo is a
// separate fork that has not adopted the v2 config migration).
// <plugin-entry> is what the guard installs as: a directory path for opencode
// v2 (configured file paths are skipped by the v2 loader), a file path for
// kilo v1. Legacy standalone guard file entries are removed on both flavours.
//
// Both modes require the config to parse as JSONC (jsonc-parser tolerates
// comments and trailing commas); the edited result must parse as well.
// Edits are anchored on the well-known "plugin"/"plugins" array and
// "playwright" object blocks. Structure is located with the jsonc-parser AST
// (no regex block matching); only the text splicing is manual.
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

const ARRAY_KEY = { opencode: "plugins", kilo: "plugin" }
const LEGACY_GUARD = "browser-guard.ts"

function isGuardEntry(value) {
  return typeof value === "string" && value.endsWith(LEGACY_GUARD)
}

/** Parse with error reporting; returns {root, text}. Dies on invalid JSONC. */
function parseConfig(text, file) {
  const errors = []
  const root = jsonc.parseTree(text, errors)
  if (errors.length) {
    const e = errors[0]
    die(`${file}: not valid JSONC at offset ${e.offset}: ${e.error}`)
  }
  if (!root || root.type !== "object") die(`${file}: top level is not a JSON object`)
  return { root, text }
}

/** Validate that a spliced result still parses as JSONC object. Dies otherwise. */
function validateJsonc(text, file) {
  const errors = []
  const root = jsonc.parseTree(text, errors)
  if (errors.length) {
    const e = errors[0]
    die(`${file}: edited result is not valid JSONC at offset ${e.offset}: ${e.error}`)
  }
  if (!root || root.type !== "object") die(`${file}: edited result top level is not an object`)
}

/** Find a top-level property node by key, or undefined. */
function findProp(root, key) {
  return (root.children ?? []).find((c) => c.type === "property" && c.children?.[0]?.value === key)
}

/** The value node of a property node. */
function propValue(prop) {
  return prop?.children?.[1]
}

/**
 * Splice-out span [start, end) removing one array element plus one adjacent
 * comma. Prefer the trailing comma; else the leading comma; else the element
 * alone. Keeps surrounding whitespace/newlines intact.
 */
function elementSpan(text, arrNode, index) {
  const child = arrNode.children[index]
  let start = child.offset
  let end = child.offset + child.length
  // Trailing comma?
  let j = end
  while (j < text.length && /[ \t]/.test(text[j])) j++
  if (text[j] === ",") {
    end = j + 1
    // Swallow following spaces/tabs but not the newline (keeps line layout).
    while (end < text.length && /[ \t]/.test(text[end])) end++
    return [start, end]
  }
  // Leading comma?
  let k = start - 1
  while (k >= 0 && /[ \t]/.test(text[k])) k--
  if (text[k] === ",") {
    start = k
    return [start, end]
  }
  return [start, end]
}

/**
 * Remove all matching string entries from the plugins/plugin array property.
 * NOTE: jsonc-parser 3.x getNodeValue takes the node itself (single arg);
 * the two-arg (parent, node) form silently returns unrelated values.
 */
function removeGuardEntries(text, root, flavor) {
  const key = ARRAY_KEY[flavor]
  const prop = findProp(root, key)
  if (!prop) return { text, removed: 0 }
  const arr = propValue(prop)
  if (!arr || arr.type !== "array") return { text, removed: 0 }
  const children = arr.children ?? []
  let result = text
  let removed = 0
  // Remove from the last match backwards so earlier spans stay valid.
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i]
    if (child.type !== "string") continue
    const value = jsonc.getNodeValue(child)
    if (!isGuardEntry(value)) continue
    const [s, e] = elementSpan(result, arr, i)
    result = result.slice(0, s) + result.slice(e)
    removed++
  }
  return { text: result, removed }
}

/** Ensure the plugins/plugin array contains entry; create the array if absent. */
function ensureArrayContains(text, root, flavor, entry, file) {
  const key = ARRAY_KEY[flavor]
  const prop = findProp(root, key)
  const entryJson = JSON.stringify(entry)
  if (!prop) {
    // Insert `"key": ["entry"],` as the first property after the root "{".
    // Use the AST root offset — a naive indexOf("{") would hit braces inside
    // leading comments (live configs carry a long header comment).
    const brace = root.offset
    const insertion = `\n  ${JSON.stringify(key)}: [${entryJson}],`
    return text.slice(0, brace + 1) + insertion + text.slice(brace + 1)
  }
  const arr = propValue(prop)
  if (!arr || arr.type !== "array") die(`${file}: "${key}" is not an array`)
  const values = (arr.children ?? [])
    .filter((c) => c.type === "string")
    .map((c) => jsonc.getNodeValue(c))
  if (values.includes(entry)) return text
  const open = arr.offset
  if ((arr.children ?? []).length === 0) {
    // Empty array: replace [] with [ "entry" ].
    return text.slice(0, open) + `[${entryJson}]` + text.slice(open + arr.length)
  }
  // Non-empty: insert as the first element with a trailing comma.
  return text.slice(0, open + 1) + `${entryJson}, ` + text.slice(open + 1)
}

/** Inclusive span of a JSON value node including one trailing comma if present. */
function valueSpanWithComma(text, node) {
  let end = node.offset + node.length
  let j = end
  while (j < text.length && /\s/.test(text[j])) j++
  if (text[j] === ",") end = j + 1
  return [node.offset, end]
}

function indentOf(text, node) {
  const lineStart = text.lastIndexOf("\n", node.offset - 1) + 1
  const slice = text.slice(lineStart, node.offset)
  // Property nodes start at the key; anything before it on the line is indent.
  return /^[ \t]*/.exec(slice)?.[0] ?? slice
}

/**
 * Playwright MCP block for the given flavour.
 *  - opencode (v2): native timeout object {startup, catalog, execution} and
 *    NO "enabled" key (v2 uses "disabled"; writing "enabled" triggers the
 *    normaliser's enabled-only diagnostic / omit path).
 *  - kilo (v1): flat numeric timeout + "enabled": true.
 */
function buildPlaywrightBlock(flavor, indent, cmd, enabled) {
  const pad = indent + "  "
  const cmdLines = cmd.map((c) => pad + "  " + JSON.stringify(c)).join(",\n")
  if (flavor === "opencode") {
    // v2: native timeout object; enable/disable via "disabled" (omitted = on).
    return [
      indent + '"playwright": {',
      pad + '"type": "local",',
      pad + '"timeout": { "startup": 30000, "catalog": 30000, "execution": 30000 },',
      pad + '"command": [',
      cmdLines,
      pad + "]" + (enabled === "true" ? "" : ","),
      ...(enabled === "true" ? [] : [pad + '"disabled": true']),
      indent + "},",
    ].join("\n")
  }
  return [
    indent + '"playwright": {',
    pad + '"type": "local",',
    pad + '"timeout": 30000,',
    pad + '"command": [',
    cmdLines,
    pad + "],",
    pad + `"enabled": ${enabled}`,
    indent + "},",
  ].join("\n")
}

/**
 * Replace (or insert) the whole "playwright" MCP block.
 * The replacement span starts at the property key, so the original leading
 * whitespace stays in place: buildPlaywrightBlock must therefore be given an
 * empty indent for its first line and the real indent only for inner lines.
 * We achieve that by building with the real indent then stripping the first
 * line's indent.
 */
function setPlaywrightBlock(text, root, flavor, cmd, enabled) {
  const mcpProp = findProp(root, "mcp")
  if (!mcpProp) {
    const brace = root.offset
    const insertion = `\n  "mcp": {\n${buildPlaywrightBlock(flavor, "    ", cmd, enabled)}\n  },`
    return text.slice(0, brace + 1) + insertion + text.slice(brace + 1)
  }
  const mcpVal = propValue(mcpProp)
  if (!mcpVal || mcpVal.type !== "object") die("config: \"mcp\" is not an object")
  const pw = findProp(mcpVal, "playwright")
  if (!pw) die("config: playwright MCP block not found under \"mcp\"")
  const [, e] = valueSpanWithComma(text, propValue(pw) ?? pw)
  const start = pw.offset
  const indent = indentOf(text, pw)
  let replacement = buildPlaywrightBlock(flavor, indent, cmd, enabled)
  // The span starts at the key; the line's existing indent remains in the
  // untouched prefix, so drop the duplicate indent from the first line.
  if (indent && replacement.startsWith(indent)) replacement = replacement.slice(indent.length)
  return text.slice(0, start) + replacement + text.slice(e)
}

function installMode(flavor, configPath, pluginEntry, mcpCmd) {
  let text = fs.readFileSync(configPath, "utf8")
  let { root } = parseConfig(text, configPath)

  // Drop legacy standalone-file guard entries (v2 loader skips configured
  // file paths, and auto-discovery would otherwise load a stale copy).
  const cleaned = removeGuardEntries(text, root, flavor)
  text = cleaned.text
  if (cleaned.removed > 0) {
    ;({ root } = parseConfig(text, configPath))
  }

  text = ensureArrayContains(text, root, flavor, pluginEntry, configPath)
  ;({ root } = parseConfig(text, configPath))

  text = setPlaywrightBlock(text, root, flavor, [mcpCmd], "true")
  validateJsonc(text, configPath)
  fs.writeFileSync(configPath, text)
  console.log(`${configPath}: installed guard plugin and playwright wrapper (${flavor})`)
}

function purgeMode(flavor, configPath, pluginEntry) {
  let text = fs.readFileSync(configPath, "utf8")
  let { root } = parseConfig(text, configPath)

  // Remove our entry (exact) plus any legacy/alternate guard entries.
  const key = ARRAY_KEY[flavor]
  const prop = findProp(root, key)
  if (prop) {
    const arr = propValue(prop)
    if (arr && arr.type === "array") {
      const children = arr.children ?? []
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i]
        if (child.type !== "string") continue
        const value = jsonc.getNodeValue(child)
        if (value !== pluginEntry && !isGuardEntry(value)) continue
        const [s, e] = elementSpan(text, arr, i)
        text = text.slice(0, s) + text.slice(e)
      }
      ;({ root } = parseConfig(text, configPath))
    }
  }

  // Restore the playwright block to the disabled npm default.
  text = setPlaywrightBlock(text, root, flavor, ["playwright-mcp"], "false")
  validateJsonc(text, configPath)
  fs.writeFileSync(configPath, text)
  console.log(`${configPath}: purged guard plugin and playwright entry (${flavor})`)
}

const mode = process.argv[2]
const flavor = process.argv[3]
if (flavor !== "opencode" && flavor !== "kilo") {
  die("usage: _osb-config.mjs install|purge <opencode|kilo> <config-path> <plugin-entry> [mcp-cmd]")
}
if (mode === "install") {
  if (process.argv.length < 7) die("usage: _osb-config.mjs install <flavor> <config-path> <plugin-entry> <mcp-cmd>")
  installMode(flavor, process.argv[4], process.argv[5], process.argv[6])
} else if (mode === "purge") {
  if (process.argv.length < 6) die("usage: _osb-config.mjs purge <flavor> <config-path> <plugin-entry>")
  purgeMode(flavor, process.argv[4], process.argv[5])
} else {
  die("usage: _osb-config.mjs install|purge <flavor> <config-path> <plugin-entry> [mcp-cmd]")
}
