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
need install
need node

# The strict JSONC patcher (bin/_osb-config.mjs) needs jsonc-parser.
ensureJsoncParser() {
  if node -e "require('jsonc-parser')" >/dev/null 2>&1; then
    return 0
  fi
  local dir="${XDG_CACHE_HOME:-${HOME}/.cache}/opencode-shared-browser"
  mkdir -p "$dir"
  npm install --prefix "$dir" jsonc-parser >/dev/null 2>&1 || {
    echo "install.sh: cannot install jsonc-parser" >&2
    exit 1
  }
  export NODE_PATH="$dir/node_modules"
}

for file in \
  "$SOURCE_DIR/bin/chrome-cdp-profile" \
  "$SOURCE_DIR/bin/playwright-mcp-chromium-safe" \
  "$SOURCE_DIR/bin/chrome-cdp-idle-watchdog" \
  "$SOURCE_DIR/bin/_osb-config.mjs" \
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
install_file "$SOURCE_DIR/bin/_osb-config.mjs" "$BIN_DIR/_osb-config.mjs" 0755
install_file "$GUARD_SRC" "$OPENCODE_GUARD" 0644
install_file "$GUARD_SRC" "$KILO_GUARD" 0644

# Patch one config with the strict JSONC patcher (bin/_osb-config.mjs).
patch_config() { # patch_config <mode> <config-path> <plugin-path> <mcp-cmd>
  local mode="$1" config="$2" plugin_path="$3" mcp_cmd="$4"
  node "$SOURCE_DIR/bin/_osb-config.mjs" "$mode" "$config" "$plugin_path" "$mcp_cmd"
}

if [[ "$DRY_RUN" != "1" ]]; then
  ensureJsoncParser
  patch_config install "$OPENCODE_CONFIG" "$GUARD_SRC" "$BIN_DIR/playwright-mcp-chromium-safe"
  patch_config install "$KILO_CONFIG" "$GUARD_SRC" "$BIN_DIR/playwright-mcp-chromium-safe"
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
