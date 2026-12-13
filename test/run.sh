#!/usr/bin/env bash
# Copyright 2026 Edward Rajah
# SPDX-License-Identifier: Apache-2.0
#
# Runs the browser-guard test suite against a live Chrome on the CDP port.
#
# Requires: bun, and Chrome already running via bin/chrome-cdp-profile.
# Optional: a local site on $TARGET so the tabs carry real URLs rather than
# about:blank, which the guard treats as inert.
#
#   ./test/run.sh
#
# Every round restarts the browser for a known-clean slate, then asserts both the
# guard's decision AND the resulting browser state — a run only passes if the
# right call was made *and* no tab was destroyed.
set -uo pipefail

command -v bun >/dev/null 2>&1 || {
  echo "test/run.sh: bun is required" >&2
  exit 1
}

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
LAUNCHER="$ROOT/bin/chrome-cdp-profile"
SYNC="${GUARD_TEST_SYNC:-$HOME/tmp/race}"

# Tests run against a DEDICATED profile and port, never the shared one.
#
# This suite restarts the browser repeatedly. Pointed at the shared profile that
# would sever the CDP connection of every attached opencode instance, which
# shows up as "MCP error -32000: Connection closed" in unrelated sessions. A
# throwaway profile also means these tests never touch your signed-in accounts.
TEST_PROFILE="${GUARD_TEST_PROFILE:-$HOME/tmp/guard-test-profile}"
PORT="${GUARD_TEST_PORT:-9333}"
mkdir -p "$TEST_PROFILE"

TARGET="${GUARD_TEST_TARGET:-http://127.0.0.1:8000}"

pass=0
fail=0
LOGDIR="$(mktemp -d)"

check() { # check <description> <0|1>
  if [ "$2" = "1" ]; then
    printf '  PASS  %s\n' "$1"
    pass=$((pass + 1))
  else
    printf '  FAIL  %s\n' "$1"
    fail=$((fail + 1))
  fi
}

reset_browser() {
  PLAYWRIGHT_MCP_CDP_PORT="$PORT" PLAYWRIGHT_MCP_PROFILE="$TEST_PROFILE" \
    "$LAUNCHER" --stop >/dev/null 2>&1
  sleep 1
  PLAYWRIGHT_MCP_CDP_PORT="$PORT" PLAYWRIGHT_MCP_PROFILE="$TEST_PROFILE" \
    "$LAUNCHER" >/dev/null 2>&1
}

tab_count() {
  curl -sf -m 3 "http://127.0.0.1:$PORT/json/list" | grep -c '"type": *"page"'
}

# Runs one harness in the background and releases it once it has claimed its tab.
# Echoes the harness output.
run_harness() { # run_harness <logname> <sessionID> <url>
  local log="$LOGDIR/$1.log" sid="$2" url="$3"
  rm -rf "$SYNC"; mkdir -p "$SYNC"
  PLAYWRIGHT_MCP_CDP_PORT="$PORT" bun "$HERE/race-harness.ts" "$sid" "$url" >"$log" 2>&1 &
  local pid=$!
  for _ in $(seq 1 60); do
    [ -f "$SYNC/$sid.opened" ] && break
    sleep 0.25
  done
  touch "$SYNC/GO"
  wait "$pid"
  cat "$log"
}

# The test browser is disposable: start it if absent. Never touches $SHARED_PORT.
if ! curl -sf -m 3 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
  echo "starting test browser on $PORT (profile $TEST_PROFILE)"
  PLAYWRIGHT_MCP_CDP_PORT="$PORT" PLAYWRIGHT_MCP_PROFILE="$TEST_PROFILE" \
    "$LAUNCHER" >/dev/null 2>&1
  if ! curl -sf -m 3 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
    echo "could not start a test browser on $PORT" >&2
    exit 1
  fi
fi
if ! curl -sf -m 3 -o /dev/null "$TARGET" 2>/dev/null; then
  echo "note: $TARGET is not serving; tabs will fall back to about:blank (inert)" >&2
fi

echo "== single instance: closes its own tab =="
reset_browser
solo=$(run_harness solo ses_SOLO "$TARGET/pricing.html")
echo "$solo" | grep "RESULT=" | sed 's/^/  /'
baseline=$(tab_count)
check "close of own tab is allowed when alone" \
  "$(echo "$solo" | grep -q 'RESULT=ALLOWED' && echo 1 || echo 0)"
check "browser still has a tab afterwards" \
  "$([ "$(tab_count)" -ge 1 ] && echo 1 || echo 0)"
echo "  (tabs $baseline -> $(tab_count))"

echo
echo "== concurrent instances: 3-way race =="
for round in 1 2; do
  reset_browser
  rm -rf "$SYNC"; mkdir -p "$SYNC"
  baseline=$(tab_count)

  PLAYWRIGHT_MCP_CDP_PORT="$PORT" bun "$HERE/race-harness.ts" ses_A "$TARGET/pricing.html" >"$LOGDIR/A.log" 2>&1 &
  pid_a=$!
  PLAYWRIGHT_MCP_CDP_PORT="$PORT" bun "$HERE/race-harness.ts" ses_B "$TARGET/contact.html" >"$LOGDIR/B.log" 2>&1 &
  pid_b=$!
  PLAYWRIGHT_MCP_CDP_PORT="$PORT" bun "$HERE/race-harness.ts" ses_C "$TARGET/about.html"   >"$LOGDIR/C.log" 2>&1 &
  pid_c=$!

  # Barrier: release only once every instance has opened+claimed its tab.
  # (Simply `wait`-ing here first would deadlock: harnesses block on GO.)
  for _ in $(seq 1 80); do
    [ -f "$SYNC/ses_A.opened" ] && [ -f "$SYNC/ses_B.opened" ] && [ -f "$SYNC/ses_C.opened" ] && break
    sleep 0.25
  done
  touch "$SYNC/GO"
  wait "$pid_a" "$pid_b" "$pid_c"
  sleep 1

  denied=$(grep -l "RESULT=DENIED" "$LOGDIR"/A.log "$LOGDIR"/B.log "$LOGDIR"/C.log 2>/dev/null | wc -l | tr -d ' ')
  survived=$(tab_count)
  echo "  round $round: denied=$denied/3   tabs $baseline -> $survived"

  check "round $round: every instance denied" "$([ "$denied" = "3" ] && echo 1 || echo 0)"
  check "round $round: no tab destroyed"      "$([ "$survived" -ge "$baseline" ] && echo 1 || echo 0)"
done

echo
echo "== TTL expiry =="
reset_browser
ttl_out=$(PLAYWRIGHT_MCP_CDP_PORT="$PORT" BROWSER_GUARD_TTL_MS=2000 \
  bun "$HERE/ttl-harness.ts" ses_TTL "$TARGET/pricing.html" 2>/dev/null)
echo "$ttl_out" | sed 's/^/  /'
check "fresh claim allowed"  "$(echo "$ttl_out" | grep -q 'ALLOWED' && echo 1 || echo 0)"
check "expired claim denied" "$([ "$(echo "$ttl_out" | grep -c 'DENIED')" = "1" ] && echo 1 || echo 0)"

echo
echo "== guard edge cases =="
reset_browser
edge_out=$(PLAYWRIGHT_MCP_CDP_PORT="$PORT" bun "$HERE/edge-harness.ts" ses_EDGE "$TARGET/edge1.html" "$TARGET/edge2.html" 2>/dev/null)
echo "$edge_out" | sed 's/^/  /'
check "edge: claim via action=new recorded"  "$(echo "$edge_out" | grep -q '^PASS claim via action=new recorded$' && echo 1 || echo 0)"
check "edge: negative index denied"         "$(echo "$edge_out" | grep -q '^PASS negative index denied$' && echo 1 || echo 0)"
check "edge: non-integer index denied"     "$(echo "$edge_out" | grep -q '^PASS non-integer index denied$' && echo 1 || echo 0)"
check "edge: list does not claim foreign" "$(echo "$edge_out" | grep -q '^PASS list does not claim foreign tab (close still denied)$' && echo 1 || echo 0)"

echo
echo "== v2 adapter (default setup hooks) =="
reset_browser
v2_out=$(PLAYWRIGHT_MCP_CDP_PORT="$PORT" bun "$HERE/v2-harness.ts" ses_V2 "$TARGET/v2a.html" "$TARGET/v2b.html" 2>/dev/null)
echo "$v2_out" | sed 's/^/  /'
check "v2: browser_close denied (prefixed)"  "$(echo "$v2_out" | grep -q '^PASS v2 browser_close denied (prefixed)$' && echo 1 || echo 0)"
check "v2: browser_close denied (bare)"      "$(echo "$v2_out" | grep -q '^PASS v2 browser_close denied (bare)$' && echo 1 || echo 0)"
check "v2: duplicate-URL close denied"      "$(echo "$v2_out" | grep -q '^PASS v2 duplicate-URL close denied with single claim$' && echo 1 || echo 0)"
check "v2: navigate after-claims URL"       "$(echo "$v2_out" | grep -q '^PASS v2 navigate after-hook claims resolved URL$' && echo 1 || echo 0)"
check "v2: list does not claim foreign"     "$(echo "$v2_out" | grep -q '^PASS v2 list does not claim foreign tab (close still denied)$' && echo 1 || echo 0)"

echo
echo "== persistence, select-claim, code/shell bypass denials =="
reset_browser
# Isolated XDG_STATE_HOME so persisted claims never leak into the real state dir.
GAP_STATE="$(mktemp -d)"
gap_claim=$(XDG_STATE_HOME="$GAP_STATE" PLAYWRIGHT_MCP_CDP_PORT="$PORT" \
  bun "$HERE/gap-harness.ts" claim ses_GAP "$TARGET/gap1.html" 2>/dev/null)
echo "  claim: $gap_claim"
gap_verify=$(XDG_STATE_HOME="$GAP_STATE" PLAYWRIGHT_MCP_CDP_PORT="$PORT" \
  bun "$HERE/gap-harness.ts" verify ses_GAP "$TARGET/gap1.html" 2>/dev/null)
echo "$gap_verify" | sed 's/^/  /'
check "gap: persisted claim rehydrates (close allowed)" \
  "$(echo "$gap_verify" | grep -q '^PASS persisted claim rehydrates in fresh process (close allowed)$' && echo 1 || echo 0)"

reset_browser
gap_unit=$(XDG_STATE_HOME="$GAP_STATE" PLAYWRIGHT_MCP_CDP_PORT="$PORT" \
  bun "$HERE/gap-harness.ts" unit ses_GAP2 "$TARGET/gap1.html" "$TARGET/gap2.html" 2>/dev/null)
echo "$gap_unit" | sed 's/^/  /'
check "gap: select alone insufficient (still foreign)" "$(echo "$gap_unit" | grep -q '^PASS select-claim alone does not allow close (other tab foreign)$' && echo 1 || echo 0)"
check "gap: select + new claims allow close"          "$(echo "$gap_unit" | grep -q '^PASS select + new claims allow close$' && echo 1 || echo 0)"
check "gap: run_code browser.close denied"            "$(echo "$gap_unit" | grep -q '^PASS run_code browser.close() denied$' && echo 1 || echo 0)"
check "gap: run_code page.close denied"               "$(echo "$gap_unit" | grep -q '^PASS run_code page.close() denied$' && echo 1 || echo 0)"
check "gap: evaluate Browser.close denied"            "$(echo "$gap_unit" | grep -q '^PASS evaluate Browser.close denied$' && echo 1 || echo 0)"
check "gap: benign run_code allowed"                  "$(echo "$gap_unit" | grep -q '^PASS benign run_code allowed$' && echo 1 || echo 0)"
check "gap: shell --stop denied"                      "$(echo "$gap_unit" | grep -q '^PASS shell chrome-cdp-profile --stop denied$' && echo 1 || echo 0)"
check "gap: shell pkill port denied"                  "$(echo "$gap_unit" | grep -q '^PASS shell pkill remote-debugging-port denied$' && echo 1 || echo 0)"
check "gap: shell pkill chromium denied"              "$(echo "$gap_unit" | grep -q '^PASS shell pkill chromium denied$' && echo 1 || echo 0)"
check "gap: benign shell allowed"                     "$(echo "$gap_unit" | grep -q '^PASS benign shell allowed$' && echo 1 || echo 0)"
rm -rf "$GAP_STATE"

rm -rf "$SYNC" "$LOGDIR"
reset_browser

echo
echo "stopping the test browser"
PLAYWRIGHT_MCP_CDP_PORT="$PORT" PLAYWRIGHT_MCP_PROFILE="$TEST_PROFILE" \
  "$LAUNCHER" --stop >/dev/null 2>&1
sleep 1
if curl -sf -m 1 "http://127.0.0.1:$PORT/json/version" >/dev/null 2>&1; then
  echo "FAIL: test browser still listening on $PORT" >&2
  fail=$((fail + 1))
else
  echo "test browser stopped (port $PORT free)"
fi

echo
echo "passed: $pass   failed: $fail"
[ "$fail" -eq 0 ]
