#!/usr/bin/env bash
# One plan on a local JMeter with this project's plugin, leaving the folder the LID suite
# (scripts/suite/lid-suite.mjs) reads, as the Docker gate leaves test-results/docker/:
#
#   results.jtl            the run's results file
#   jmeter.log             JMeter's log
#   sse.ndjson             LID's own stream probe (scripts/perf/sse-probe.mjs), every slot whole
#   dashboard-final.json   the catch-up a tab opened after the run gets (taken as D13 takes it)
#   jmeter-aggregate.json  JMeter's calculator over results.jtl (scripts/perf/jmeter-aggregate.groovy)
#   jmeter-report/         JMeter's HTML report of results.jtl (jmeter -g), made with the same JMeter
#                          arguments as the run, so its Apdex uses the run's thresholds (family L5)
#
#   scripts/suite/run-local.sh <plan.jmx> <out-dir> [JMeter arguments, such as -Jname=value ...]
#
# The JMeter is found as scripts/build.sh finds it (JMETER_HOME, the project's own
# apache-jmeter-*, then PATH); its lib/ext must hold the plugin jar to test, which
# scripts/build.sh puts there. LID_SUITE_CHILDREN names the plan's transaction steps for
# JMeter's calculator, as the suite's --children does. The dashboard listens on
# LID_SUITE_PORT (7611), so the gate's 7599 and a developer's 7566 stay free; nothing may
# answer there already. Small runs only: script samplers, no test bed.
set -uo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

plan="${1:-}"
out="${2:-}"
if [[ ! -f "$plan" || -z "$out" ]]; then
    echo "usage: scripts/suite/run-local.sh <plan.jmx> <out-dir> [-Jname=value ...]" >&2
    exit 2
fi
shift 2
require_jmeter
port="${LID_SUITE_PORT:-7611}"
if dashboard_status "$port" >/dev/null 2>&1; then
    echo "ERROR: a dashboard already answers on port $port; close it or set LID_SUITE_PORT" >&2
    exit 1
fi
jar="$(ls "$JMETER_EXT"/jmeter-live-dashboard-*.jar 2>/dev/null | head -1)"
if [[ -z "$jar" ]]; then
    echo "ERROR: no jmeter-live-dashboard jar in $JMETER_EXT; run scripts/build.sh" >&2
    exit 1
fi
mkdir -p "$out"
rm -f "$out/results.jtl" "$out/jmeter.log" "$out/jmeter.out" "$out/sse.ndjson" "$out/sse-probe.log" \
    "$out/dashboard-final.json" "$out/jmeter-aggregate.json" "$out/jmeter-aggregate.err" \
    "$out/jmeter-report.log" "$out/jmeter-report.out"
# jmeter -g refuses a report folder that holds files; this one is the script's own.
rm -rf "$out/jmeter-report"
echo "[suite] $(basename "$plan") on $JMETER_HOME, $(basename "$jar"), dashboard port $port"

run_jmeter -n -t "$plan" -l "$out/results.jtl" -j "$out/jmeter.log" \
    "-Jlive.dashboard.port=$port" "-Jlive.dashboard.open.browser=false" \
    "-Jlive.dashboard.idle.timeout=5" "$@" > "$out/jmeter.out" 2>&1 &
jmeter_pid=$!
if ! wait_for_dashboard "$port" 60; then
    echo "ERROR: no dashboard on port $port within 60 s (see $out/jmeter.log)" >&2
    kill "$jmeter_pid" 2>/dev/null
    exit 1
fi
SSE_PROBE_FULL_SLOTS=1 node "$PROJECT_DIR/scripts/perf/sse-probe.mjs" "http://localhost:$port" \
    "$out" 3 2 > "$out/sse-probe.log" 2>&1 &
probe_pid=$!

# The run's end, then the catch-up a tab opened after it gets, while the server stays up
# for review (it stops on the idle timeout once the probe has gone).
until [[ "$(status_field "$port" testRunning)" == "false" ]]; do
    kill -0 "$jmeter_pid" 2>/dev/null || break
    sleep 1
done
curl -sN --max-time 3 "http://localhost:$port/api/events" 2>/dev/null \
    | awk '/^event: catchup/ { getline; sub(/^data: /, ""); print; exit }' > "$out/dashboard-final.json" || true
for _ in $(seq 1 30); do kill -0 "$probe_pid" 2>/dev/null || break; sleep 1; done
kill "$probe_pid" 2>/dev/null
wait "$probe_pid" 2>/dev/null
wait "$jmeter_pid"
jmeter_rc=$?

# Java on Windows reads a Windows path list: D:/x/lib/*;D:/x/lib/ext/* (Git Bash converts no
# path inside a joined class path).
jm_home="$JMETER_HOME"; sep=":"; groovy_file="$PROJECT_DIR/scripts/perf/jmeter-aggregate.groovy"; jtl="$out/results.jtl"
if command -v cygpath >/dev/null 2>&1; then
    jm_home="$(cygpath -m "$JMETER_HOME")"; sep=";"
    groovy_file="$(cygpath -m "$groovy_file")"; jtl="$(cygpath -m "$jtl")"
fi
JMETER_HOME="$jm_home" java -cp "$jm_home/lib/*${sep}$jm_home/lib/ext/*" groovy.ui.GroovyMain \
    "$groovy_file" "$jtl" ${LID_SUITE_CHILDREN:+"$LID_SUITE_CHILDREN"} \
    > "$out/jmeter-aggregate.json" 2> "$out/jmeter-aggregate.err" || true

# JMeter's HTML report of the same file. The run's arguments go along (-J only matter): its
# Apdex thresholds (jmeter.reportgenerator.apdex_*) then match the dashboard's. A failure here
# leaves no report, which the suite reports as a skip; the run itself stays judged.
report_args=()
for a in "$@"; do case "$a" in -J*) report_args+=("$a") ;; esac; done
run_jmeter -g "$out/results.jtl" -o "$out/jmeter-report" -j "$out/jmeter-report.log" \
    ${report_args[@]+"${report_args[@]}"} > "$out/jmeter-report.out" 2>&1 || true

samples="$(awk 'NR > 1 { n++ } END { print n + 0 }' "$out/results.jtl" 2>/dev/null)"
echo "[suite] JMeter exit $jmeter_rc; results.jtl $samples rows; dashboard-final.json $(wc -c < "$out/dashboard-final.json" | tr -d ' ') bytes; jmeter-aggregate.json $(wc -c < "$out/jmeter-aggregate.json" | tr -d ' ') bytes; jmeter-report $([[ -f "$out/jmeter-report/content/js/dashboard.js" ]] && echo made || echo missing)"
[[ -s "$out/results.jtl" && -s "$out/dashboard-final.json" && -s "$out/jmeter-aggregate.json" ]] || exit 1
exit "$jmeter_rc"
# made with love for performance testing
