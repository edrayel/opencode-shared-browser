#!/usr/bin/env bash
set -euo pipefail

command -v node >/dev/null 2>&1 || {
  echo "uninstall.sh: missing required command: node" >&2
  exit 1
}

BIN_DIR="${PLAYWRIGHT_UNINSTALL_BIN_DIR:-${PLAYWRIGHT_INSTALL_BIN_DIR:-$HOME/bin}}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-${HOME}/.config}"
OPENCODE_CONFIG="${CONFIG_ROOT}/opencode/opencode.jsonc"
KILO_CONFIG="${CONFIG_ROOT}/kilo/kilo.jsonc"
OPENCODE_GUARD_DIR="${CONFIG_ROOT}/opencode/plugins/browser-guard"
OPENCODE_GUARD_LEGACY="${CONFIG_ROOT}/opencode/plugins/browser-guard.ts"
KILO_GUARD="${CONFIG_ROOT}/kilo/plugins/browser-guard.ts"
PURGE="${PLAYWRIGHT_UNINSTALL_PURGE_CONFIG:-0}"

stop_browser() {
  if [[ -x "$BIN_DIR/chrome-cdp-profile" ]]; then
    "$BIN_DIR/chrome-cdp-profile" --stop >/dev/null 2>&1 || true
  fi
}

purge_config() {
  local helper
  helper="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_osb-config.mjs"
  node "$helper" purge opencode "$OPENCODE_CONFIG" "$OPENCODE_GUARD_DIR"
  node "$helper" purge kilo "$KILO_CONFIG" "$KILO_GUARD"
}
ensureJsoncParser() {
  if node -e "require('jsonc-parser')" >/dev/null 2>&1; then
    return 0
  fi
  local dir="${XDG_CACHE_HOME:-${HOME}/.cache}/opencode-shared-browser"
  mkdir -p "$dir"
  npm install --prefix "$dir" jsonc-parser >/dev/null 2>&1 || {
    echo "uninstall.sh: cannot install jsonc-parser" >&2
    exit 1
  }
  export NODE_PATH="$dir/node_modules"
}


stop_browser
if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
  sudo rm -f /etc/apparmor.d/playwright-chromium 2>/dev/null || true
fi
rm -f \
  "$BIN_DIR/chrome-cdp-profile" \
  "$BIN_DIR/playwright-mcp-chromium-safe" \
  "$BIN_DIR/chrome-cdp-idle-watchdog" \
  "$BIN_DIR/_osb-config.mjs" \
  "$OPENCODE_GUARD_LEGACY" \
  "$KILO_GUARD"
rm -rf "$OPENCODE_GUARD_DIR"

if [[ "$PURGE" == "1" ]]; then
  ensureJsoncParser
  purge_config
fi

echo "opencode-shared-browser: uninstalled"
