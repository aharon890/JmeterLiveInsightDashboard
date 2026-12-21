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
#    Java 11    the Docker gate, D1-D24, with JMeter on Java 11, the oldest
#               Java the jar is built for (the tiers run Java 17)  [needs Docker]
#    Settings   the LID suite's family L8: each live.dashboard.* setting proven
#               in a real JMeter run of the jar built here, against a control
#               run (scripts/suite/l8-settings.mjs, one run a case, 4 at a time)
#    Lifecycle  the LID suite's family L7: the life of a run in a real JMeter of the
#               jar built here: the start line, a port taken, two JMeter at once,
#               Stop and Shutdown pressed in the real page, a JMeter killed, a second
#               run in one JVM, the idle timeout (scripts/suite/l7-lifecycle.mjs)
#
#  ~17 min. Nothing here is skipped quietly: an unavailable layer is a FAIL,
#  because a release is the one run where a gap ships.
# =============================================================================
set -uo pipefail

. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

print_banner "Release Check — Live Insight Dashboard"

started=$(date +%s)
cd "$PROJECT_DIR"

echo "=== [1/6] Versions ==="
if problems="$(verify_release_versions)"; then
    record VERSIONS "Release version ${PLUGIN_VERSION} (pom and docs)" PASS
else
    echo "$problems"
    record VERSIONS "Release version ${PLUGIN_VERSION} (pom and docs)" FAIL "see above"
fi

echo ""
echo "=== [2/6] Jar ==="
if build_plugin; then
    record JAR "Shaded jar builds and passes the jar check" PASS
else
    record JAR "Shaded jar builds and passes the jar check" FAIL "see above"
fi

echo ""
echo "=== [3/6] Playwright @smoke on Firefox and WebKit ==="
t0=$(date +%s)
if ensure_playwright_deps \
    && (cd tests/playwright && npx playwright install firefox webkit \
        && PW_BROWSERS=firefox,webkit npx playwright test --grep @smoke); then
    record BROWSERS "Playwright @smoke, Firefox + WebKit" PASS "" "$(( $(date +%s) - t0 ))"
else
    record BROWSERS "Playwright @smoke, Firefox + WebKit" FAIL "see above" "$(( $(date +%s) - t0 ))"
fi

echo ""
echo "=== [4/6] Docker gate with JMeter on Java 11 ==="
t0=$(date +%s)
if ! docker info >/dev/null 2>&1; then
    record JAVA11 "Docker E2E (D1-D24) on Java 11" FAIL "docker daemon unavailable"
elif JAVA_IMAGE=eclipse-temurin:11-jre IMAGE_NAME=jmeter-livedashboard-test:5.6.3-java11 \
        bash "$PROJECT_DIR/scripts/run-docker-tests.sh"; then
    record JAVA11 "Docker E2E (D1-D24) on Java 11" PASS "" "$(( $(date +%s) - t0 ))"
else
    record JAVA11 "Docker E2E (D1-D24) on Java 11" FAIL "see test-results/docker/jmeter.log" "$(( $(date +%s) - t0 ))"
fi

echo ""
echo "=== [5/6] Settings in a real JMeter (LID suite L8) ==="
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
echo "=== [6/6] The life of a run in a real JMeter (LID suite L7) ==="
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

elapsed=$(( $(date +%s) - started ))
print_summary "RELEASE CHECK SUMMARY (${elapsed}s)"
if [[ $FAIL -gt 0 ]]; then
    echo ""
    echo "Release check FAILED — do not publish."
    exit $FAIL
fi
echo ""
echo "Release check passed."
