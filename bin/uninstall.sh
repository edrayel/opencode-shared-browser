#!/usr/bin/env bash
set -euo pipefail

BIN_DIR="${PLAYWRIGHT_UNINSTALL_BIN_DIR:-${PLAYWRIGHT_INSTALL_BIN_DIR:-$HOME/bin}}"
CONFIG_ROOT="${XDG_CONFIG_HOME:-${HOME}/.config}"
OPENCODE_CONFIG="${CONFIG_ROOT}/opencode/opencode.jsonc"
KILO_CONFIG="${CONFIG_ROOT}/kilo/kilo.jsonc"
OPENCODE_GUARD="${CONFIG_ROOT}/opencode/plugins/browser-guard.ts"
KILO_GUARD="${CONFIG_ROOT}/kilo/plugins/browser-guard.ts"
PURGE="${PLAYWRIGHT_UNINSTALL_PURGE_CONFIG:-0}"

stop_browser() {
  if [[ -x "$BIN_DIR/chrome-cdp-profile" ]]; then
    "$BIN_DIR/chrome-cdp-profile" --stop >/dev/null 2>&1 || true
  fi
}

purge_config() {
  python3 - "$OPENCODE_CONFIG" "$KILO_CONFIG" "$BIN_DIR/playwright-mcp-chromium-safe" <<'PY'
import re, sys

mcp_cmd = sys.argv[3]
for path in sys.argv[1:3]:
    with open(path, encoding="utf-8") as f:
        text = f.read()
    text = re.sub(r'("plugin"\s*:\s*)\[[^\]]*\]', r'\1[],', text, count=1)
    block_re = re.compile(r'(?ms)^([ \t]*)"playwright"[ \t]*:[ \t]*\{.*?\n[ \t]*\},')
    match = block_re.search(text)
    if match:
        replacement = (
            '    "playwright": {\n'
            '      "type": "local",\n'
            '      "timeout": 30000,\n'
            '      "command": [\n'
            '        "' + mcp_cmd + '"\n'
            '      ],\n'
            '      "enabled": false\n'
            '    },'
        )
        text = text[:match.start()] + replacement + text[match.end():]
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
PY
}

stop_browser
if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
  sudo rm -f /etc/apparmor.d/playwright-chromium 2>/dev/null || true
fi
rm -f \
  "$BIN_DIR/chrome-cdp-profile" \
  "$BIN_DIR/playwright-mcp-chromium-safe" \
  "$BIN_DIR/chrome-cdp-idle-watchdog" \
  "$OPENCODE_GUARD" \
  "$KILO_GUARD"

if [[ "$PURGE" == "1" ]]; then
  purge_config
fi

echo "opencode-shared-browser: uninstalled"
