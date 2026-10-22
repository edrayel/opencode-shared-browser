#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(dirname "$SCRIPT_DIR")"
BIN_DIR="${PLAYWRIGHT_INSTALL_BIN_DIR:-$HOME/bin}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-${HOME}/.config}"
OPENCODE_CONFIG="${CONFIG_ROOT}/opencode/opencode.jsonc"
KILO_CONFIG="${CONFIG_ROOT}/kilo/kilo.jsonc"
OPENCODE_GUARD="${CONFIG_ROOT}/opencode/plugins/browser-guard.ts"
KILO_GUARD="${CONFIG_ROOT}/kilo/plugins/browser-guard.ts"
GUARD_SRC="$SOURCE_DIR/plugins/browser-guard.ts"
START="${PLAYWRIGHT_INSTALL_START:-0}"
DRY_RUN="${PLAYWRIGHT_INSTALL_DRY_RUN:-0}"

usage() {
  cat <<'EOF'
Usage: install.sh [--src DIR] [--bin-dir DIR] [--start] [--dry-run]

Options:
  --src DIR       Source checkout to install from (default: parent of this script)
  --bin-dir DIR   Installation bin directory (default: ~/bin)
  --start         Start the shared browser after installing
  --dry-run       Print actions without writing files
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --src) SOURCE_DIR="$2"; shift 2 ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --start) START=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "install.sh: missing required command: $1" >&2
    exit 1
  }
}

need bash
need curl
need python3
need install

for file in \
  "$SOURCE_DIR/bin/chrome-cdp-profile" \
  "$SOURCE_DIR/bin/playwright-mcp-chromium-safe" \
  "$SOURCE_DIR/bin/chrome-cdp-idle-watchdog" \
  "$GUARD_SRC"; do
  if [[ ! -f "$file" ]]; then
    echo "install.sh: missing source file: $file" >&2
    exit 1
  fi
done

if [[ "$DRY_RUN" != "1" ]]; then
  mkdir -p "$BIN_DIR" \
    "$(dirname "$OPENCODE_GUARD")" \
    "$(dirname "$KILO_GUARD")"
fi

install_file() {
  local src="$1" dst="$2" mode="$3"
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "dry-run: install $src -> $dst ($mode)"
    return 0
  fi
  install -m "$mode" "$src" "$dst"
}

install_file "$SOURCE_DIR/bin/chrome-cdp-profile" "$BIN_DIR/chrome-cdp-profile" 0755
install_file "$SOURCE_DIR/bin/playwright-mcp-chromium-safe" "$BIN_DIR/playwright-mcp-chromium-safe" 0755
install_file "$SOURCE_DIR/bin/chrome-cdp-idle-watchdog" "$BIN_DIR/chrome-cdp-idle-watchdog" 0755
install_file "$GUARD_SRC" "$OPENCODE_GUARD" 0644
install_file "$GUARD_SRC" "$KILO_GUARD" 0644

patch_opencode() {
  python3 - "$OPENCODE_CONFIG" "$OPENCODE_GUARD" "$BIN_DIR/playwright-mcp-chromium-safe" <<'PY'
import json, re, sys

path, plugin_path, mcp_cmd = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, encoding="utf-8") as f:
    text = f.read()

if plugin_path not in text and re.search(r'"plugin"\s*:\s*\[\s*\],', text):
    text = re.sub(
        r'("plugin"\s*:\s*)\[\s*\],',
        lambda m: m.group(1) + "[\n    " + json.dumps(plugin_path) + "\n  ],",
        text,
        count=1,
    )

block_re = re.compile(r'(?ms)^([ \t]*)"playwright"[ \t]*:[ \t]*\{.*?\n[ \t]*\},')
match = block_re.search(text)
if not match:
    raise SystemExit("opencode config: playwright MCP block not found")
new_block = (
    '    "playwright": {\n'
    '      "type": "local",\n'
    '      "timeout": 30000,\n'
    '      "command": [\n'
    f'        {json.dumps(mcp_cmd)}\n'
    '      ],\n'
    '      "enabled": true\n'
    '    },'
)
text = text[:match.start()] + new_block + text[match.end():]
with open(path, "w", encoding="utf-8") as f:
    f.write(text)
PY
}

patch_kilo() {
  python3 - "$KILO_CONFIG" "$KILO_GUARD" "$BIN_DIR/playwright-mcp-chromium-safe" <<'PY'
import json, re, sys

path, plugin_path, mcp_cmd = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, encoding="utf-8") as f:
    text = f.read()

if plugin_path not in text and re.search(r'"plugin"\s*:\s*\[\s*\],', text):
    text = re.sub(
        r'("plugin"\s*:\s*)\[\s*\],',
        lambda m: m.group(1) + "[\n    " + json.dumps(plugin_path) + "\n  ],",
        text,
        count=1,
    )

block_re = re.compile(r'(?ms)^([ \t]*)"playwright"[ \t]*:[ \t]*\{.*?\n[ \t]*\},')
match = block_re.search(text)
if not match:
    raise SystemExit("kilo config: playwright MCP block not found")
new_block = (
    '    "playwright": {\n'
    '      "type": "local",\n'
    '      "timeout": 30000,\n'
    '      "command": [\n'
    f'        {json.dumps(mcp_cmd)}\n'
    '      ],\n'
    '      "enabled": true\n'
    '    },'
)
text = text[:match.start()] + new_block + text[match.end():]
with open(path, "w", encoding="utf-8") as f:
    f.write(text)
PY
}

if [[ "$DRY_RUN" != "1" ]]; then
  patch_opencode
  patch_kilo
fi

APPARMOR_SRC="$SOURCE_DIR/etc/apparmor.d/playwright-chromium"
APPARMOR_DST="/etc/apparmor.d/playwright-chromium"
if [[ -f "$APPARMOR_SRC" ]] && command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
  if [[ "$DRY_RUN" == "1" ]]; then
    echo "dry-run: install $APPARMOR_SRC -> $APPARMOR_DST (apparmor)"
  else
    sudo install -m 0644 "$APPARMOR_SRC" "$APPARMOR_DST"
    sudo apparmor_parser -r "$APPARMOR_DST" 2>/dev/null || true
    echo "apparmor: profile installed and loaded"
  fi
fi

if [[ "$DRY_RUN" == "1" ]]; then
  echo "dry-run: install complete (no files written)"
else
  if [[ "$START" == "1" ]]; then
    "$BIN_DIR/chrome-cdp-profile"
  fi
  echo "opencode-shared-browser: installed"
fi
