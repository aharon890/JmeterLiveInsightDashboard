#!/usr/bin/env bash
# =============================================================================
#  RELEASE CHECK: run once per release, by the _perf_release skill after the
#  version bump, or on demand. Never a regression layer: it needs minutes and
#  Docker every time, and merge-pr.sh refuses any run with a SKIP.
#
#  It covers what the tiers can't, because they only ever run one way, on one box:
#
#    Versions   pom has no -SNAPSHOT; every jar name in the docs is this version
#    Jar        build_plugin's jar check, on the jar this script builds
#    Browsers   Playwright @smoke on Firefox and WebKit (the tiers run Chromium)
#    Java 11    the Docker gate, D1-D26, with JMeter on Java 11, the oldest
#               Java the jar is built for (the tiers run Java 17)  [needs Docker]
#    Settings   the LID suite's family L8: each live.dashboard.* setting proven
#               in a real JMeter run of the jar built here, against a control
#               run (scripts/suite/l8-settings.mjs, one run a case, 4 at a time)
#    Lifecycle  the LID suite's family L7: the life of a run in a real JMeter of the
#               jar built here: the start line, a port taken, two JMeter at once,
#               Stop and Shutdown pressed in the real page, a JMeter killed, a second
#               run in one JVM, the idle timeout (scripts/suite/l7-lifecycle.mjs)
#    Charts     the LID suite's family L3, the charts: every line of the six charts, at
#               every metric and granularity, its SLA lines, tooltips and time labels in
#               two time zones, read from the real page while a real JMeter of the jar
#               built here runs and after its end, against JMeter's numbers per clock
#               period (scripts/suite/l3-charts.mjs, its two data sets, ~4-5 min each)
#    Snapshot   the LID suite's family L4: the file Export Snapshot downloads, read whole
#               (cards, table cells, both CSVs, Copy Summary, error rows, every chart line,
#               tooltip and label, through its own controls) and held to the real page it
#               was exported from, paused mid-run and after the end, in two zones and
#               languages, with every page error of the snapshot recorded
#               (scripts/suite/l4-snapshot.mjs, its two data sets, ~3-4 min each)
#    Distributed  the LID suite's families L1, L2, L3 and L7 on runs with two remote
#               engines and a controller (-R), one a sample sender mode (StrippedBatch,
#               Standard, StrippedAsynch, DiskStore, Statistical), held to the samples each
#               engine wrote itself and to the controller's file
#               (scripts/suite/distributed-runs.mjs, ~5 min)
#    Security   the LID suite's family L10: what a stranger's request, page or text can do
#               to a run of the jar built here: the stop calls without the token, the Host
#               check, CORS, the access link, markup in the Errors tab live and in the
#               snapshot, formulas in the four CSV files, the page in another site's frame
#               (scripts/suite/l10-security.mjs, its two data sets, ~2 min each)
#    Hard conditions  the LID suite's family L12: one real JMeter of the jar built here under
#               hard conditions: a run with no sample, 500 sampler names, a run past a 60 s
#               live window, a page paused longer than its buffer, browser clocks 5 min ahead
#               and behind, readers that stop reading, with the suite's own L1 and L2 on each
#               (scripts/suite/l12-hard-conditions.mjs, its two data sets, ~10-12 min each)
#
#  ~65 min. Nothing here is skipped quietly: an unavailable layer is a FAIL,
#  because a release is the one run where a gap ships.
# =============================================================================
set -uo pipefail

. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

print_banner "Release Check — Live Insight Dashboard"

started=$(date +%s)
cd "$PROJECT_DIR"

echo "=== [1/11] Versions ==="
if problems="$(verify_release_versions)"; then
    record VERSIONS "Release version ${PLUGIN_VERSION} (pom and docs)" PASS
else
    echo "$problems"
    record VERSIONS "Release version ${PLUGIN_VERSION} (pom and docs)" FAIL "see above"
fi

echo ""
echo "=== [2/11] Jar ==="
if build_plugin; then
    record JAR "Shaded jar builds and passes the jar check" PASS
else
    record JAR "Shaded jar builds and passes the jar check" FAIL "see above"
fi

echo ""
echo "=== [3/11] Playwright @smoke on Firefox and WebKit ==="
t0=$(date +%s)
if ensure_playwright_deps \
    && (cd tests/playwright && npx playwright install firefox webkit \
        && PW_BROWSERS=firefox,webkit npx playwright test --grep @smoke); then
    record BROWSERS "Playwright @smoke, Firefox + WebKit" PASS "" "$(( $(date +%s) - t0 ))"
else
    record BROWSERS "Playwright @smoke, Firefox + WebKit" FAIL "see above" "$(( $(date +%s) - t0 ))"
fi

echo ""
echo "=== [4/11] Docker gate with JMeter on Java 11 ==="
t0=$(date +%s)
if ! docker info >/dev/null 2>&1; then
    record JAVA11 "Docker E2E (D1-D26) on Java 11" FAIL "docker daemon unavailable"
elif JAVA_IMAGE=eclipse-temurin:11-jre IMAGE_NAME=jmeter-livedashboard-test:5.6.3-java11 \
        bash "$PROJECT_DIR/scripts/run-docker-tests.sh"; then
    record JAVA11 "Docker E2E (D1-D26) on Java 11" PASS "" "$(( $(date +%s) - t0 ))"
else
    record JAVA11 "Docker E2E (D1-D26) on Java 11" FAIL "see test-results/docker/jmeter.log" "$(( $(date +%s) - t0 ))"
fi

echo ""
echo "=== [5/11] Settings in a real JMeter (LID suite L8) ==="
# The jar built above, in a copy of JMeter's bin and lib under test-results/l8-settings/jmeter:
# the JMeter it is copied from is never changed. A case the machine cannot run (no host-only
# interface, no Windows PowerShell, a port of 7566-7575 in use) is skipped and counted in the note.
t0=$(date +%s)
l8_out="$PROJECT_DIR/test-results/l8-settings"
mkdir -p "$l8_out"
if [[ ! -f "$PLUGIN_JAR" ]]; then
    record SETTINGS "Every live.dashboard.* setting in a real JMeter run (L8)" FAIL "no jar at $PLUGIN_JAR" "$(( $(date +%s) - t0 ))"
elif ! l8_home="$(detect_jmeter_home)"; then
    record SETTINGS "Every live.dashboard.* setting in a real JMeter run (L8)" FAIL "no JMeter: set JMETER_HOME" "$(( $(date +%s) - t0 ))"
elif JMETER_HOME="$l8_home" node scripts/suite/l8-settings.mjs --jar "$PLUGIN_JAR" --out "$l8_out" --jobs 4 \
        2>&1 | tee "$l8_out/console.log"; then
    record SETTINGS "Every live.dashboard.* setting in a real JMeter run (L8)" PASS \
        "$(grep '^l8 ' "$l8_out/console.log" | head -1)" "$(( $(date +%s) - t0 ))"
else
    record SETTINGS "Every live.dashboard.* setting in a real JMeter run (L8)" FAIL \
        "see test-results/l8-settings/results.jsonl" "$(( $(date +%s) - t0 ))"
fi

echo ""
echo "=== [6/11] The life of a run in a real JMeter (LID suite L7) ==="
# The jar built above, in a copy of JMeter's bin and lib under test-results/l7-lifecycle/jmeter,
# with the page in headless Chromium (tests/playwright's own). Ports from 48600 (L7_BASE_PORT).
t0=$(date +%s)
l7_out="$PROJECT_DIR/test-results/l7-lifecycle"
mkdir -p "$l7_out"
if [[ ! -f "$PLUGIN_JAR" ]]; then
    record LIFECYCLE "The life of a run in a real JMeter (L7)" FAIL "no jar at $PLUGIN_JAR" "$(( $(date +%s) - t0 ))"
elif ! l7_home="$(detect_jmeter_home)"; then
    record LIFECYCLE "The life of a run in a real JMeter (L7)" FAIL "no JMeter: set JMETER_HOME" "$(( $(date +%s) - t0 ))"
elif JMETER_HOME="$l7_home" node scripts/suite/l7-lifecycle.mjs --jar "$PLUGIN_JAR" --out "$l7_out" --jobs 3 \
        2>&1 | tee "$l7_out/console.log"; then
    record LIFECYCLE "The life of a run in a real JMeter (L7)" PASS \
        "$(grep '^l7 ' "$l7_out/console.log" | head -1)" "$(( $(date +%s) - t0 ))"
else
    record LIFECYCLE "The life of a run in a real JMeter (L7)" FAIL \
        "see test-results/l7-lifecycle/results.jsonl" "$(( $(date +%s) - t0 ))"
fi

echo ""
echo "=== [7/11] What the charts draw, in a real JMeter (LID suite L3, charts) ==="
# The jar built above, in a copy of JMeter's bin and lib under test-results/l3-charts/data-set-<n>/jmeter,
# with the page in headless Chromium (tests/playwright's own). Ports from 45000 (L3C_BASE_PORT). The two
# data sets run one after the other: the checks on when each update arrives need a quiet machine.
t0=$(date +%s)
l3c_out="$PROJECT_DIR/test-results/l3-charts"
mkdir -p "$l3c_out"
if [[ ! -f "$PLUGIN_JAR" ]]; then
    record CHARTS "What the charts draw in a real JMeter run (L3 charts)" FAIL "no jar at $PLUGIN_JAR" "$(( $(date +%s) - t0 ))"
elif ! l3c_home="$(detect_jmeter_home)"; then
    record CHARTS "What the charts draw in a real JMeter run (L3 charts)" FAIL "no JMeter: set JMETER_HOME" "$(( $(date +%s) - t0 ))"
else
    l3c_ok=1; l3c_note=""
    for ds in 1 2; do
        if JMETER_HOME="$l3c_home" node scripts/suite/l3-charts.mjs --jar "$PLUGIN_JAR" --data-set "$ds" \
                --out "$l3c_out/data-set-$ds" --version "$PLUGIN_VERSION" 2>&1 | tee "$l3c_out/console-$ds.log"; then
            l3c_note="$l3c_note$(grep '^l3 charts ' "$l3c_out/console-$ds.log" | head -1); "
        else
            l3c_ok=0; l3c_note="${l3c_note}data set $ds: see test-results/l3-charts/data-set-$ds/results.jsonl; "
        fi
    done
    if [[ $l3c_ok -eq 1 ]]; then
        record CHARTS "What the charts draw in a real JMeter run (L3 charts)" PASS "$l3c_note" "$(( $(date +%s) - t0 ))"
    else
        record CHARTS "What the charts draw in a real JMeter run (L3 charts)" FAIL "$l3c_note" "$(( $(date +%s) - t0 ))"
    fi
fi

echo ""
echo "=== [8/11] The exported snapshot is the page, in a real JMeter (LID suite L4) ==="
# The jar built above, in a copy of JMeter's bin and lib under test-results/l4-snapshot/data-set-<n>/jmeter,
# the page and the exported file in headless Chromium (tests/playwright's own). Ports from 45400
# (L4S_BASE_PORT). Its known differences (each a candidate or a docs/TODO.md entry) do not fail it; one
# that is gone does.
t0=$(date +%s)
l4s_out="$PROJECT_DIR/test-results/l4-snapshot"
mkdir -p "$l4s_out"
if [[ ! -f "$PLUGIN_JAR" ]]; then
    record SNAPSHOT "The exported snapshot against the page (L4)" FAIL "no jar at $PLUGIN_JAR" "$(( $(date +%s) - t0 ))"
elif ! l4s_home="$(detect_jmeter_home)"; then
    record SNAPSHOT "The exported snapshot against the page (L4)" FAIL "no JMeter: set JMETER_HOME" "$(( $(date +%s) - t0 ))"
else
    l4s_ok=1; l4s_note=""
    for ds in 1 2; do
        if JMETER_HOME="$l4s_home" node scripts/suite/l4-snapshot.mjs --jar "$PLUGIN_JAR" --data-set "$ds" \
                --out "$l4s_out/data-set-$ds" --version "$PLUGIN_VERSION" 2>&1 | tee "$l4s_out/console-$ds.log"; then
            l4s_note="$l4s_note$(grep '^l4 snapshot ' "$l4s_out/console-$ds.log" | head -1); "
        else
            l4s_ok=0; l4s_note="${l4s_note}data set $ds: see test-results/l4-snapshot/data-set-$ds/results.jsonl; "
        fi
    done
    if [[ $l4s_ok -eq 1 ]]; then
        record SNAPSHOT "The exported snapshot against the page (L4)" PASS "$l4s_note" "$(( $(date +%s) - t0 ))"
    else
        record SNAPSHOT "The exported snapshot against the page (L4)" FAIL "$l4s_note" "$(( $(date +%s) - t0 ))"
    fi
fi

echo ""
echo "=== [9/11] Distributed runs, five sample senders, in a real JMeter (LID suite L1, L2, L3, L7) ==="
# The jar built above, in a copy of JMeter's bin and lib under test-results/distributed-runs/jmeter: two
# jmeter-server engines and a controller on 127.0.0.1, RMI over TLS with a key pair made for the run. Ports
# 47201-47275 (DR_BASE_PORT) and the dashboard from 46201 (DR_DASH_PORT). Its known differences (each a candidate
# or a docs/TODO.md entry) do not fail it; one that is gone does.
t0=$(date +%s)
dr_out="$PROJECT_DIR/test-results/distributed-runs"
mkdir -p "$dr_out"
if [[ ! -f "$PLUGIN_JAR" ]]; then
    record DISTRIBUTED "Distributed runs under five sample senders (L1, L2, L3, L7)" FAIL "no jar at $PLUGIN_JAR" "$(( $(date +%s) - t0 ))"
elif ! dr_home="$(detect_jmeter_home)"; then
    record DISTRIBUTED "Distributed runs under five sample senders (L1, L2, L3, L7)" FAIL "no JMeter: set JMETER_HOME" "$(( $(date +%s) - t0 ))"
elif JMETER_HOME="$dr_home" node scripts/suite/distributed-runs.mjs --jar "$PLUGIN_JAR" --out "$dr_out" --version "$PLUGIN_VERSION" \
        2>&1 | tee "$dr_out/console.log"; then
    record DISTRIBUTED "Distributed runs under five sample senders (L1, L2, L3, L7)" PASS \
        "$(grep '^distributed runs ' "$dr_out/console.log" | head -1)" "$(( $(date +%s) - t0 ))"
else
    record DISTRIBUTED "Distributed runs under five sample senders (L1, L2, L3, L7)" FAIL \
        "see test-results/distributed-runs/results.jsonl" "$(( $(date +%s) - t0 ))"
fi

echo ""
echo "=== [10/11] What a stranger can do to a run, in a real JMeter (LID suite L10) ==="
# The jar built above, in a copy of JMeter's bin and lib under test-results/l10-security/data-set-<n>/jmeter,
# the page in headless Chromium (tests/playwright's own). Ports from 49100 (L10_BASE_PORT), every bind a loopback
# address. Its known differences (each a candidate) do not fail it; one that is gone does.
t0=$(date +%s)
l10_out="$PROJECT_DIR/test-results/l10-security"
mkdir -p "$l10_out"
if [[ ! -f "$PLUGIN_JAR" ]]; then
    record SECURITY "What a stranger can do to a run (L10)" FAIL "no jar at $PLUGIN_JAR" "$(( $(date +%s) - t0 ))"
elif ! l10_home="$(detect_jmeter_home)"; then
    record SECURITY "What a stranger can do to a run (L10)" FAIL "no JMeter: set JMETER_HOME" "$(( $(date +%s) - t0 ))"
else
    l10_ok=1; l10_note=""
    for ds in 1 2; do
        if JMETER_HOME="$l10_home" node scripts/suite/l10-security.mjs --jar "$PLUGIN_JAR" --data-set "$ds" \
                --out "$l10_out/data-set-$ds" --version "$PLUGIN_VERSION" 2>&1 | tee "$l10_out/console-$ds.log"; then
            l10_note="$l10_note$(grep '^l10 ' "$l10_out/console-$ds.log" | head -1); "
        else
            l10_ok=0; l10_note="${l10_note}data set $ds: see test-results/l10-security/data-set-$ds/results.jsonl; "
        fi
    done
    if [[ $l10_ok -eq 1 ]]; then
        record SECURITY "What a stranger can do to a run (L10)" PASS "$l10_note" "$(( $(date +%s) - t0 ))"
    else
        record SECURITY "What a stranger can do to a run (L10)" FAIL "$l10_note" "$(( $(date +%s) - t0 ))"
    fi
fi

echo ""
echo "=== [11/11] Hard conditions on one JMeter (LID suite L12) ==="
# The jar built above, in a copy of JMeter's bin and lib under test-results/l12-hard-conditions/data-set-<n>/jmeter,
# the pages in headless Chromium (tests/playwright's own), every bind 127.0.0.1. Ports from 48000 (L12_BASE_PORT).
# Its known differences (each a candidate) do not fail it; one that is gone does.
t0=$(date +%s)
l12_out="$PROJECT_DIR/test-results/l12-hard-conditions"
mkdir -p "$l12_out"
if [[ ! -f "$PLUGIN_JAR" ]]; then
    record HARD_CONDITIONS "Hard conditions on one JMeter (L12)" FAIL "no jar at $PLUGIN_JAR" "$(( $(date +%s) - t0 ))"
elif ! l12_home="$(detect_jmeter_home)"; then
    record HARD_CONDITIONS "Hard conditions on one JMeter (L12)" FAIL "no JMeter: set JMETER_HOME" "$(( $(date +%s) - t0 ))"
else
    l12_ok=1; l12_note=""
    for ds in 1 2; do
        if JMETER_HOME="$l12_home" node scripts/suite/l12-hard-conditions.mjs --jar "$PLUGIN_JAR" --data-set "$ds" \
                --out "$l12_out/data-set-$ds" --version "$PLUGIN_VERSION" 2>&1 | tee "$l12_out/console-$ds.log"; then
            l12_note="$l12_note$(grep '^l12 ' "$l12_out/console-$ds.log" | head -1); "
        else
            l12_ok=0; l12_note="${l12_note}data set $ds: see test-results/l12-hard-conditions/data-set-$ds/results.jsonl; "
        fi
    done
    if [[ $l12_ok -eq 1 ]]; then
        record HARD_CONDITIONS "Hard conditions on one JMeter (L12)" PASS "$l12_note" "$(( $(date +%s) - t0 ))"
    else
        record HARD_CONDITIONS "Hard conditions on one JMeter (L12)" FAIL "$l12_note" "$(( $(date +%s) - t0 ))"
    fi
fi

elapsed=$(( $(date +%s) - started ))
print_summary "RELEASE CHECK SUMMARY (${elapsed}s)"
if [[ $FAIL -gt 0 ]]; then
    echo ""
    echo "Release check FAILED — do not publish."
    exit $FAIL
fi
echo ""
echo "Release check passed."
