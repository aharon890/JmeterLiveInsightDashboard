#!/usr/bin/env bash
# =============================================================================
#  Docker E2E Runner — Live Insight Dashboard
#
#  Builds the plugin on the host, builds the JMeter image, runs the docker
#  smoke plan in a container, and asserts against the LIVE dashboard while the
#  test runs (the plugin's output is an HTTP server, not a report file).
#
#  PLATFORM: macOS, Linux, WSL2 and Git Bash on Windows.
#  Windows needs care with docker -v: MSYS rewrites POSIX-looking arguments
#  into Windows paths before docker.exe sees them, mangling the CONTAINER side
#  into e.g. /test/C:/Program Files/Git/test/docker-smoke-test.jmx. That is
#  handled by docker_run()/docker_host_path() in lib/common.sh — do not inline
#  a bare `docker run` with volume mounts here or Windows breaks again.
#
#  GATE_JMETER_HOME=<a JMeter folder> runs the same checks on a JMeter installed on
#  this computer instead of an image, with this computer's Java and without Docker
#  (lib/gate-local.sh answers for docker). Results: test-results/gate-local.
# =============================================================================
set -uo pipefail

. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/common.sh"

IMAGE_NAME="${IMAGE_NAME:-jmeter-livedashboard-test:5.6.3}"
CONTAINER_NAME="ld-smoke-$$"
DOCKER_RESULTS="$RESULTS_DIR/docker"
PRINTED_HOST=localhost # the host in the start line's link: localhost for a 0.0.0.0 bind
SUMMARY_TITLE="DOCKER E2E SUMMARY"
if [[ -n "${GATE_JMETER_HOME:-}" ]]; then
    . "$PROJECT_DIR/scripts/lib/gate-local.sh"
    gate_local_check || exit 1
    DOCKER_RESULTS="$RESULTS_DIR/gate-local"
    PRINTED_HOST="\\[?$GATE_LOCAL_BIND\\]?" # LID prints an IPv6 address without its brackets (F-170); right with them too
    SUMMARY_TITLE="GATE ON AN INSTALLED JMETER: SUMMARY"
fi
CONTAINER_EXT="/opt/apache-jmeter-5.6.3/lib/ext"
SMOKE_PLAN="docker-smoke-test.jmx"
# The plan's sub-result labels: the steps of its transaction that generates a
# parent sample. The JTL writes them as rows of their own, but JMeter's live
# reports and the dashboard's TOTAL count each transaction once (D10, D13).
SMOKE_CHILDREN='^TX step '
# Smoke plan runs 30s thread groups; idle timeout 10s; generous margin for JVM start.
EXIT_DEADLINE_S=120

# 7566 is the port a REAL dashboard listens on, so defaulting the E2E to it put
# the test in direct competition with the developer's own browser: a dashboard
# tab left open holds an EventSource, keeps the server alive past its idle
# timeout, and D5 then fails looking exactly like a product bug. Default
# somewhere nothing else claims; an explicit DASHBOARD_PORT still wins.
if [[ "${DASHBOARD_PORT_EXPLICIT:-0}" == "0" ]]; then
    DASHBOARD_PORT=7599
fi

print_banner "Docker E2E Runner — Live Insight Dashboard"

if ! docker info >/dev/null 2>&1; then
    echo "ERROR: Docker daemon is not running. Start Docker Desktop and retry." >&2
    exit 1
fi

# A better default only lowers the odds of a collision; this removes the
# guesswork. Fail now, naming the cause, rather than letting it resurface as a
# baffling D5 failure two minutes from here.
if dashboard_status "$DASHBOARD_PORT" >/dev/null 2>&1; then
    cat >&2 <<EOF
ERROR: something is already serving a dashboard on port $DASHBOARD_PORT.

  The E2E needs the port to itself: it asserts on /api/status and on the
  container exiting once no SSE client is left. An existing dashboard (or a
  browser tab still holding one open) breaks both.

  Close it, or run the suite elsewhere:

      DASHBOARD_PORT=7601 bash scripts/run-docker-tests.sh
EOF
    exit 1
fi

# Distributed scenario (D9-D11): two jmeter-server engines and a controller on a
# private network. Names double as hostnames, which JMeter reports per engine.
DIST_NET="ld-dist-$$"
DIST_ENGINES=("ld-engine-1-$$" "ld-engine-2-$$")
DIST_CONTROLLER="ld-controller-$$"
DIST_RESULTS="$DOCKER_RESULTS/distributed"
if [[ -n "${GATE_JMETER_HOME:-}" ]]; then # no names on 127.0.0.1: each engine is its address
    DIST_ENGINES=("127.0.0.1:$(gate_local_free_port)" "127.0.0.1:$(gate_local_free_port)")
fi

cleanup() {
    [[ -n "${PROBE_PID:-}" ]] && kill "$PROBE_PID" 2>/dev/null
    [[ -n "${L5_PROBE_PID:-}" ]] && kill "$L5_PROBE_PID" 2>/dev/null
    [[ -n "${L6_PROBE_PID:-}" ]] && kill "$L6_PROBE_PID" 2>/dev/null
    docker rm -f "$CONTAINER_NAME" "${DIST_ENGINES[@]}" "$DIST_CONTROLLER" >/dev/null 2>&1 || true
    docker network rm "$DIST_NET" >/dev/null 2>&1 || true
    [[ -n "${GATE_JMETER_HOME:-}" ]] && gate_local_clean
    return 0
}
trap cleanup EXIT

# --- Build plugin (host-side; the container only runs it) ---
build_plugin || exit 1
require_plugin_jar

# --- Build image ---
echo "[DOCKER] Building JMeter image $IMAGE_NAME ..."
if ! docker build ${JAVA_IMAGE:+--build-arg JAVA_IMAGE="$JAVA_IMAGE"} -t "$IMAGE_NAME" -f "$PROJECT_DIR/docker/Dockerfile.jmeter" "$PROJECT_DIR/docker/"; then
    echo "[DOCKER] Image build FAILED" >&2
    exit 1
fi

# GROOVY_VERSION (4 or later) puts that Groovy in place of JMeter's own, in a second layer on the image just
# built. JMeter 5.6.3 ships Groovy 3.0.20, which cannot read the classes of Java 25 and later ("Unsupported
# class file major version"): a script that names one (Thread, Math, an import) stops its thread, and this
# gate's plans do. Such an image is not JMeter as Apache ships it: suite L91
# (scripts/suite/l91-versions.mjs) says so in its row. Unset, nothing here runs.
if [[ -n "${GROOVY_VERSION:-}" ]]; then
    echo "[DOCKER] Groovy $GROOVY_VERSION in place of JMeter's own ..."
    if ! docker build --build-arg GROOVY_VERSION="$GROOVY_VERSION" -t "$IMAGE_NAME" - <<LAYER
FROM $IMAGE_NAME
USER root
ARG GROOVY_VERSION
RUN set -e; apt-get update; apt-get install -y --no-install-recommends wget; cd "\$JMETER_HOME/lib"; \\
    for old in groovy-*.jar; do \\
      part=\$(echo "\$old" | sed 's/-[0-9].*//'); new="\$part-\$GROOVY_VERSION.jar"; \\
      from="https://repo1.maven.org/maven2/org/apache/groovy/\$part/\$GROOVY_VERSION/\$new"; \\
      wget -q "\$from" "\$from.sha1"; echo "\$(cut -c1-40 "\$new.sha1")  \$new" | sha1sum -c -; \\
      rm "\$old" "\$new.sha1"; \\
    done; rm -rf /var/lib/apt/lists/*
USER 1000:1000
LAYER
    then
        echo "[DOCKER] Image build with Groovy $GROOVY_VERSION FAILED" >&2
        exit 1
    fi
fi

mkdir -p "$DOCKER_RESULTS"
rm -f "$DOCKER_RESULTS/results.jtl" "$DOCKER_RESULTS/jmeter.log"

# --- Run the smoke plan ---
# bind=0.0.0.0 is required: the default bind is localhost, which is unreachable
# through Docker's published port. The port itself is published on 127.0.0.1 only
# (Docker's default is every address of the computer), because this run has no access
# link: whoever reached it could read and stop it. The jar and the plan are mounted
# read-only. The docker smoke plan leaves port/bind/
# open-browser element properties EMPTY so these -J flags actually govern.
#
# Precedence is NOT uniform, which is worth knowing before editing a plan:
#   port, interval, ...        saved element value wins over -J
#   bind, open.browser         -J wins over the saved element value
# The exceptions are deliberate — see LiveDashboardListener.getBindConfig() and
# shouldOpenBrowser(): both describe the machine, not the test, and the GUI
# writes both into every saved plan, so a headless box must be able to force
# -Jlive.dashboard.bind=0.0.0.0 and -Jlive.dashboard.open.browser=false.
# Consequence: automation never has to rewrite a .jmx for either.
echo "[DOCKER] Starting $SMOKE_PLAN in container $CONTAINER_NAME ..."
docker_run run -d --name "$CONTAINER_NAME" \
    -p "127.0.0.1:${DASHBOARD_PORT}:7566" \
    -v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR"):ro" \
    -v "$(docker_host_path "$TEST_PLANS/$SMOKE_PLAN"):/test/$SMOKE_PLAN:ro" \
    -v "$(docker_host_path "$DOCKER_RESULTS"):/results" \
    "$IMAGE_NAME" \
    -n -t "/test/$SMOKE_PLAN" \
    -l /results/results.jtl \
    -j /results/jmeter.log \
    -Jlive.dashboard.bind=0.0.0.0 \
    -Jlive.dashboard.open.browser=false \
    -Jlive.dashboard.idle.timeout=10 \
    >/dev/null || { echo "[DOCKER] container start FAILED" >&2; exit 1; }

# --- D1: dashboard comes up ---
if wait_for_dashboard "$DASHBOARD_PORT" 45; then
    record D1 "Dashboard reachable through published port" PASS
else
    record D1 "Dashboard reachable through published port" FAIL "no /api/status answer in 45s"
    echo "--- container log tail ---"; docker logs --tail 30 "$CONTAINER_NAME" 2>&1 || true
    print_summary "$SUMMARY_TITLE"; exit $FAIL
fi

# --- The LID suite's recording (read by D17 and D18, and by D19 for the trend arrows) ---
# LID's own stream probe records every update as a client receives it, each closed slot
# whole (SSE_PROBE_FULL_SLOTS=1), so scripts/suite/lid-suite.mjs can hold the numbers of
# every moment to the JTL, not only the final ones. It started before the first sample has
# ended, or its first catch-up holds the slots it missed; it leaves 3 s after the test
# ends, then takes the catch-up a tab opened after the run gets, and D5's idle timeout
# starts once it has gone.
rm -f "$DOCKER_RESULTS/sse.ndjson" "$DOCKER_RESULTS/sse-probe.log"
SSE_PROBE_FULL_SLOTS=1 node "$PROJECT_DIR/scripts/perf/sse-probe.mjs" "http://localhost:${DASHBOARD_PORT}" \
    "$DOCKER_RESULTS" 3 2 > "$DOCKER_RESULTS/sse-probe.log" 2>&1 &
PROBE_PID=$!

# --- D1b: the running jar names its build ---
# /api/status reads the version from the jar's manifest, which only a real jar has.
reported="$(status_field "$DASHBOARD_PORT" pluginVersion)"
if [[ "$reported" == "\"$PLUGIN_VERSION\"" ]]; then
    record D1b "/api/status pluginVersion is the pom's" PASS
else
    record D1b "/api/status pluginVersion is the pom's" FAIL "got ${reported:-nothing}, expected \"$PLUGIN_VERSION\""
fi

# --- D2: test is running and producing samples ---
sleep 5
running="$(status_field "$DASHBOARD_PORT" testRunning)"
samples="$(status_field "$DASHBOARD_PORT" totalSamples)"
if [[ "$running" == "true" ]]; then
    record D2a "testRunning true mid-run" PASS
else
    record D2a "testRunning true mid-run" FAIL "testRunning=$running"
fi
if [[ "${samples:-0}" =~ ^[0-9]+$ ]] && [[ "${samples:-0}" -gt 0 ]]; then
    record D2b "samples flowing (totalSamples=$samples)" PASS
else
    record D2b "samples flowing" FAIL "totalSamples=$samples"
fi

# --- D3: dashboard page serves ---
# Capture first, grep second: `curl | grep -q` under pipefail fails the
# pipeline when grep quits at first match and curl takes the SIGPIPE.
page="$(curl -sf "http://localhost:${DASHBOARD_PORT}/" || true)"
if grep -q "liveIndicator" <<< "$page"; then
    record D3 "dashboard HTML serves" PASS
else
    record D3 "dashboard HTML serves" FAIL
fi

# --- D3b: a bind beyond loopback answers to any host name ---
# The container's dashboard is bound to 0.0.0.0, where the network decides the name it is
# reached by: a Docker or Kubernetes service name, a proxy's upstream. The Host check that
# guards a loopback bind must not apply here, or every such setup gets a 403.
named="$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: loadgen01:7566' "http://localhost:${DASHBOARD_PORT}/api/status" || true)"
if [[ "$named" == "200" ]]; then
    record D3b "0.0.0.0 bind answers to another host name" PASS
else
    record D3b "0.0.0.0 bind answers to another host name" FAIL "HTTP ${named:-none}"
fi

# --- D4: SSE stream delivers catchup ---
# curl exits 28 when --max-time cuts the endless stream; that's expected.
sse="$(curl -sN --max-time 6 "http://localhost:${DASHBOARD_PORT}/api/events" 2>/dev/null | head -c 4096 || true)"
if grep -q "catchup" <<< "$sse"; then
    record D4 "SSE catchup event delivered" PASS
else
    record D4 "SSE catchup event delivered" FAIL
fi

# --- D12: the dashboard names the plan it runs ---
# The name used to come from a property JMeter never sets, so every run read
# "JMeter Load Test". Non-GUI JMeter knows the plan only as the script it
# loaded (FileServer), which no unit test can stand in for, so pin it here.
# The plan's name contains no XML entities, so the raw attribute is the name.
plan_name="$(grep -o 'testclass="TestPlan" testname="[^"]*"' "$PROJECT_DIR/test-plans/$SMOKE_PLAN" | sed 's/.*testname="//; s/"$//')"
dash_name="$(dashboard_status "$DASHBOARD_PORT" | sed -n 's/.*"testName":"\([^"]*\)".*/\1/p')"
if [[ -n "$plan_name" && "$dash_name" == "$plan_name" ]]; then
    record D12 "dashboard shows the plan's name ($dash_name)" PASS
else
    record D12 "dashboard shows the plan's name" FAIL "dashboard='${dash_name:-unread}' plan='${plan_name:-unread}'"
fi

# --- D7: per-sampler aggregation ran under real JMeter ---
# Everything above proves the plumbing works; nothing yet proves the aggregation
# that is the actual product. D7 and D8 cover it, and they have to run HERE,
# before D5 waits for the container to exit and takes the server with it.
#
# docker-smoke-test.jmx produces exactly 15 labels: 6 JSR223 samplers in the
# first two thread groups; in the third, 6 more, 2 transactions and the Debug
# Sampler, which counts even though the dashboard hides it. The "Think Time" and
# "Pacing" elements are timers, not samplers. Poll rather than read once: the
# groups ramp over 5s, so knownSamplers is still climbing when the dashboard
# first answers, and a single read races it.
if wait_for_status_field "$DASHBOARD_PORT" knownSamplers 15 25; then
    record D7 "all 15 samplers registered (knownSamplers=$(status_field "$DASHBOARD_PORT" knownSamplers))" PASS
else
    record D7 "all 15 samplers registered" FAIL "knownSamplers=$(status_field "$DASHBOARD_PORT" knownSamplers)"
fi

# --- D8: percentiles computed from real samples ---
# Percentiles only ever ran against mock data before this. /api/history returns
# an ARRAY of bucket objects, so status_field's sed is not usable — it would
# match the first p95 in an arbitrary bucket.
#
# Buckets legitimately carry "p95": null when they hold no samples (see
# LiveAggregator.getStatsMap), so the assertion is "at least one bucket has a
# non-zero p95", never "no bucket is null". Requiring non-zero matters: a
# percentile calculation that silently failed would report 0, not an error.
history="$(curl -sf "http://localhost:${DASHBOARD_PORT}/api/history" || true)"
p95="$(grep -oE '"p95":[[:space:]]*[0-9]+(\.[0-9]+)?' <<< "$history" \
       | grep -vE ':[[:space:]]*0(\.0+)?$' | head -1)"
if [[ -n "$p95" ]]; then
    record D8 "non-zero percentile in /api/history ($p95)" PASS
else
    record D8 "non-zero percentile in /api/history" FAIL "no bucket reported a non-zero p95"
fi

# --- D13 (capture): the dashboard's final numbers ---
# Taken once the run has ended, while the server stays up for review (it exits
# on the idle timeout, which D5 then waits out). The catch-up carries the
# finished run's TOTAL and per-sampler statistics in full; they are compared
# with JMeter's own after D6, once results.jtl is complete. D14 reads its
# hidden list and hierarchy.
DASH_FINAL="$DOCKER_RESULTS/dashboard-final.json"
rm -f "$DASH_FINAL" "$DOCKER_RESULTS/jmeter-aggregate.json" "$DOCKER_RESULTS/jmeter-aggregate.err"
for _ in $(seq 1 90); do
    [[ "$(status_field "$DASHBOARD_PORT" testRunning)" == "false" ]] && break
    sleep 1
done
curl -sN --max-time 3 "http://localhost:${DASHBOARD_PORT}/api/events" 2>/dev/null \
    | awk '/^event: catchup/ { getline; sub(/^data: /, ""); print; exit }' > "$DASH_FINAL" || true

# --- D5: container exits cleanly after test end + idle timeout ---
waited=0
while [[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null)" == "true" ]]; do
    sleep 2
    waited=$((waited + 2))
    if [[ $waited -ge $EXIT_DEADLINE_S ]]; then break; fi
done
state="$(docker inspect -f '{{.State.Running}} {{.State.ExitCode}}' "$CONTAINER_NAME" 2>/dev/null || echo "gone 0")"
if [[ "$state" == "false 0" ]]; then
    record D5 "clean container exit within ${EXIT_DEADLINE_S}s" PASS
else
    record D5 "clean container exit within ${EXIT_DEADLINE_S}s" FAIL "state=$state"
fi

# --- D6: results written ---
if file_size_gt "$DOCKER_RESULTS/results.jtl" 100; then
    record D6 "results.jtl written ($(stat_size "$DOCKER_RESULTS/results.jtl") bytes)" PASS
else
    record D6 "results.jtl written" FAIL
fi

# --- D13: the dashboard's numbers equal JMeter's own ---
# The plugin is a reporter, and JMeter's Aggregate Report is the reference for
# every number it shows. Until this check, the gate compared one number with
# JMeter (D10's total count) and every wrong-number bug was found by hand.
# JMeter's own calculator (SamplingStatCalculator, behind the Aggregate and
# Summary Reports) runs over this run's results.jtl inside the image, so the
# host needs nothing new; scripts/lib/dashboard-vs-jmeter.groovy then compares
# TOTAL and every sampler, field by field (exact where JMeter's value is exact).
# SMOKE_CHILDREN lets it leave the transaction's steps out of the total, as JMeter's report does.
JM_HOME=/opt/apache-jmeter-5.6.3
in_image() {
    docker_run run --rm --entrypoint java \
        -v "$(docker_host_path "$PROJECT_DIR/scripts"):/scripts:ro" \
        -v "$(docker_host_path "$DOCKER_RESULTS"):/results" \
        "$IMAGE_NAME" -cp "$JM_HOME/lib/*:$JM_HOME/lib/ext/*" groovy.ui.GroovyMain "$@"
}
if [[ ! -s "$DASH_FINAL" ]]; then
    record D13 "dashboard numbers = JMeter's Aggregate Report" FAIL "no final catch-up captured"
elif ! in_image /scripts/perf/jmeter-aggregate.groovy /results/results.jtl "$SMOKE_CHILDREN" \
        > "$DOCKER_RESULTS/jmeter-aggregate.json" 2> "$DOCKER_RESULTS/jmeter-aggregate.err"; then
    record D13 "dashboard numbers = JMeter's Aggregate Report" FAIL "JMeter's calculator failed (see jmeter-aggregate.err)"
else
    d13="$(in_image /scripts/lib/dashboard-vs-jmeter.groovy \
        /results/dashboard-final.json /results/jmeter-aggregate.json 2>&1)"
    d13_rc=$?
    echo "$d13" | sed 's/^/  /'
    d13_scope="$(sed -n 's/^D13: compared \([0-9]*\) values in \([0-9]*\) rows.*/\1 values, \2 rows/p' <<< "$d13")"
    if [[ $d13_rc -eq 0 ]]; then
        record D13 "dashboard numbers = JMeter's Aggregate Report (${d13_scope})" PASS
    else
        # The first wrong value, or the reason the comparison could not run
        d13_first="$(grep -m1 ' :: ' <<< "$d13" | sed 's/^ *//')"
        record D13 "dashboard numbers = JMeter's Aggregate Report" FAIL "${d13_first:-$(tail -1 <<< "$d13")}"
    fi
fi

# --- D14: the hidden list and the transaction hierarchy from a real run ---
# Both are built from what real JMeter delivers: the Debug Sampler matches a
# default hide pattern, and the Checkout Transaction's steps arrive as its
# sub-results. The unit tests feed hand-made results; only a real run shows
# JMeter's own results produce them. The Browse Transaction generates no parent
# sample, so its steps arrive on their own and must not appear. The catch-up is
# one line of JSON and no label here holds a ] or }, so a match is enough.
hidden="$(grep -o '"hiddenSamplers":\[[^]]*\]' "$DASH_FINAL" 2>/dev/null)"
hierarchy="$(grep -o '"hierarchy":{[^}]*}' "$DASH_FINAL" 2>/dev/null)"
pairs="$(grep -o '"[^"]*":"[^"]*"' <<< "${hierarchy#\"hierarchy\":}" | wc -l)"
if [[ "$hidden" == '"hiddenSamplers":["Debug Sampler"]' && $((pairs)) -eq 2 ]] \
        && grep -qF '"TX step 1 - add to cart":"Checkout Transaction"' <<< "$hierarchy" \
        && grep -qF '"TX step 2 - pay":"Checkout Transaction"' <<< "$hierarchy"; then
    record D14 "Debug Sampler hidden; both TX steps under Checkout Transaction" PASS
else
    record D14 "Debug Sampler hidden; both TX steps under Checkout Transaction" FAIL \
        "${hidden:-no hiddenSamplers} ${hierarchy:-no hierarchy}"
fi

# --- D15: the Timeline's grouped points = JMeter's numbers per clock period ---
# At 6s/10s/30s/1m the Timeline plots one point per clock period [kG, (k+1)G), which is how
# JMeter's own over-time graphs define a point. JMeter's calculator computes every period
# from this run's JTL inside the image (jmeter-buckets.groovy); chart-vs-jmeter.mjs loads the
# real index.html with the run's final catch-up and compares every plotted point: Average, Max,
# throughput and error % for each sampler and the total, and P95 at 1m. Points used to be
# groups counted from the window's start, which match a JMeter period only by chance.
# Needs Node and the Playwright install in tests/playwright, as the WEB layer does.
d15_iv="$(grep -o '"interval":[0-9]*' "$DASH_FINAL" 2>/dev/null | head -1 | cut -d: -f2)"
d15_spans="$(for g in 3 5 15 30; do printf '%s,' $(( g * ${d15_iv:-2000} )); done)"
if [[ ! -s "$DASH_FINAL" ]]; then
    record D15 "Timeline points = JMeter's per clock period" FAIL "no final catch-up captured"
elif ! in_image /scripts/lib/jmeter-buckets.groovy /results/results.jtl "$SMOKE_CHILDREN" "${d15_spans%,}" \
        > "$DOCKER_RESULTS/jmeter-buckets.json" 2> "$DOCKER_RESULTS/jmeter-buckets.err"; then
    record D15 "Timeline points = JMeter's per clock period" FAIL "JMeter's calculator failed (see jmeter-buckets.err)"
else
    d15="$(node "$PROJECT_DIR/scripts/lib/chart-vs-jmeter.mjs" "$DASH_FINAL" \
        "$DOCKER_RESULTS/jmeter-buckets.json" "$SMOKE_CHILDREN" 2>&1)"
    d15_rc=$?
    echo "$d15" | sed 's/^/  /'
    d15_scope="$(sed -n 's/^D15: compared \([0-9]*\) values in \([0-9]*\) chart points.*/\1 values, \2 points/p' <<< "$d15")"
    if [[ $d15_rc -eq 0 ]]; then
        record D15 "Timeline points = JMeter's per clock period (${d15_scope})" PASS
    else
        record D15 "Timeline points = JMeter's per clock period" FAIL \
            "$(grep -m1 -E 'differ|D15:' <<< "$d15")"
    fi
fi

# --- D17: the LID suite, families L1 and L2, on this run ---
# D13 holds the final numbers a late tab gets; D17 holds what a tab open during the run
# received. L1: the final update and the late catch-up, TOTAL and every row, against
# JMeter's calculator (D13's jmeter-aggregate.json). L2: every closed slot rebuilt from the
# JTL, exactly; each update's totals between the samples whose slot had closed and those
# ended by the moment it was built; every slot arrived once. One result line per check
# (the test system's format F3) in docker/lid-suite/results.jsonl.
# The probe leaves by itself once the run has ended; one that is still there 30 s after
# the container exited is stopped, and the checks below then say what it missed.
for _ in $(seq 1 30); do kill -0 "$PROBE_PID" 2>/dev/null || break; sleep 1; done
kill "$PROBE_PID" 2>/dev/null; wait "$PROBE_PID" 2>/dev/null; PROBE_PID=
LID_SUITE="$PROJECT_DIR/scripts/suite/lid-suite.mjs"
suite_version="LID $(git -C "$PROJECT_DIR" rev-parse --short HEAD 2>/dev/null) ($PLUGIN_VERSION)"
if [[ ! -s "$DOCKER_RESULTS/sse.ndjson" ]]; then
    record D17 "L1 and L2: every update = the JTL and JMeter's calculator" FAIL "the probe recorded nothing (see sse-probe.log)"
else
    d17="$(node "$LID_SUITE" "$DOCKER_RESULTS" --children "$SMOKE_CHILDREN" --scope "gate plain run" --version "$suite_version" 2>&1)"
    d17_rc=$?
    echo "$d17" | sed 's/^/  /'
    d17_scope="$(sed -n 's/^lid suite gate plain run: \([0-9]*\) checks.*/\1 checks/p' <<< "$d17")"
    if [[ $d17_rc -eq 0 ]]; then
        record D17 "L1 and L2: every update = the JTL and JMeter's calculator (${d17_scope})" PASS
    else
        record D17 "L1 and L2: every update = the JTL and JMeter's calculator" FAIL \
            "$(grep -m1 -E '^  (fail|checker-error) |lid suite: ' <<< "$d17" | sed 's/^ *//')"
    fi
fi

# --- D18: the suite catches a wrong recording ---
# The same recording with one slot moved by one interval and the final count raised by
# one: L1 and L2 must both fail it, or D17's PASS would say nothing.
if [[ ! -s "$DOCKER_RESULTS/sse.ndjson" ]]; then
    record D18 "L1 and L2 fail a recording with one slot shifted and one count changed" FAIL "no recording"
else
    d18="$(node "$LID_SUITE" "$DOCKER_RESULTS" --children "$SMOKE_CHILDREN" --scope "gate plain run" --version "$suite_version" --mutant 2>&1)"
    d18_rc=$?
    if [[ $d18_rc -eq 0 ]]; then
        record D18 "L1 and L2 fail a recording with one slot shifted and one count changed" PASS
    else
        record D18 "L1 and L2 fail a recording with one slot shifted and one count changed" FAIL \
            "$(grep -m1 '^mutant:' <<< "$d18" || tail -1 <<< "$d18")"
    fi
fi

# --- D19: the LID suite, family L3, on this run and on the hand-made states ---
# What the page prints. The real index.html in Chromium (tests/playwright, as D15) is sent
# this run's final catch-up (D13's dashboard-final.json), then each state of
# scripts/suite/l3-states (zero, one sample, minutes, 1,234,567 samples, the ms/s edge,
# every SLA status and Apdex colour), and read as text: every card, badge and tab count,
# every cell of the Samplers and Recent Errors tables, sort, search, the Columns menu,
# Hide Children and Export CSV, against JMeter's calculator (D13's jmeter-aggregate.json)
# in LID's documented formats. A failure on a documented difference that waits for a
# decision or a fix (the suite's KNOWN list) stays a failed line, marked `known`, in
# docker/lid-suite-l3/results.jsonl, and does not fail D19.
if [[ ! -s "$DASH_FINAL" || ! -s "$DOCKER_RESULTS/jmeter-aggregate.json" ]]; then
    record D19 "L3: the page prints this run and the hand-made states as documented" FAIL \
        "no final catch-up or no output of JMeter's calculator (see D13)"
else
    d19="$(node "$LID_SUITE" "$DOCKER_RESULTS" --families L3 --states "$PROJECT_DIR/scripts/suite/l3-states" \
        --children "$SMOKE_CHILDREN" --scope "gate plain run" --version "$suite_version" \
        --out "$DOCKER_RESULTS/lid-suite-l3" 2>&1)"
    d19_rc=$?
    echo "$d19" | sed 's/^/  /'
    d19_scope="$(sed -n 's/^lid suite gate plain run: \([0-9]*\) checks.*/\1 checks/p' <<< "$d19")"
    d19_known="$(sed -n 's/.*(\([0-9]*\) of them known differences).*/, \1 known differences/p' <<< "$d19" | head -1)"
    if [[ $d19_rc -eq 0 ]]; then
        record D19 "L3: the page prints this run and the hand-made states as documented (${d19_scope}${d19_known})" PASS
    else
        record D19 "L3: the page prints this run and the hand-made states as documented" FAIL \
            "$(grep -m1 -E '^  (fail|checker-error) |lid suite: ' <<< "$d19" | sed 's/^ *//')"
    fi
fi

# --- D20: L3 catches a wrong page ---
# The same reads of a page with two planted faults (l3-display.mjs GATE_FAULTS: the Max
# Threads card shows the active threads, the Average cells are rounded instead of cut): L3
# must fail on each, or D19's PASS would say nothing. scripts/suite/l3-display.mjs holds
# 30 such faults for a red proof run by hand (--page-fault).
if [[ ! -s "$DASH_FINAL" || ! -s "$DOCKER_RESULTS/jmeter-aggregate.json" ]]; then
    record D20 "L3 fails a page with two planted faults" FAIL "no final catch-up or no output of JMeter's calculator (see D13)"
else
    d20="$(node "$LID_SUITE" "$DOCKER_RESULTS" --families L3 --states "$PROJECT_DIR/scripts/suite/l3-states" \
        --children "$SMOKE_CHILDREN" --scope "gate plain run" --version "$suite_version" --mutant \
        --out "$DOCKER_RESULTS/lid-suite-l3-mutant" 2>&1)"
    d20_rc=$?
    if [[ $d20_rc -eq 0 ]]; then
        record D20 "L3 fails a page with two planted faults" PASS
    else
        record D20 "L3 fails a page with two planted faults" FAIL \
            "$(grep -m1 '^mutant:' <<< "$d20" || tail -1 <<< "$d20")"
    fi
fi

# =============================================================================
#  The access link: live.dashboard.access.token (D16a-e)
#
#  Bound beyond localhost a dashboard is open to whoever can reach its port, unless it is
#  given a token. The run above had none, so its log must carry the warning (D16a). A
#  second, short run asks for a generated token. Only real JMeter shows the three parts
#  together: the property read from -J, the link on the start line, and the refusal.
#
#  Runs after D5, so the first container has exited and DASHBOARD_PORT is free.
# =============================================================================
if grep -q "has no access link" "$DOCKER_RESULTS/jmeter.log" 2>/dev/null; then
    record D16a "an open dashboard beyond localhost warns at start" PASS
else
    record D16a "an open dashboard beyond localhost warns at start" FAIL "no warning in jmeter.log"
fi

echo ""
echo "[DOCKER] Access link: $SMOKE_PLAN with live.dashboard.access.token=generate ..."
ACCESS_RESULTS="$DOCKER_RESULTS/access-link"
mkdir -p "$ACCESS_RESULTS"
rm -f "$ACCESS_RESULTS/results.jtl" "$ACCESS_RESULTS/jmeter.log" "$ACCESS_RESULTS/cookies.txt"
docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
docker_run run -d --name "$CONTAINER_NAME" \
    -p "127.0.0.1:${DASHBOARD_PORT}:7566" \
    -v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR"):ro" \
    -v "$(docker_host_path "$TEST_PLANS/$SMOKE_PLAN"):/test/$SMOKE_PLAN:ro" \
    -v "$(docker_host_path "$ACCESS_RESULTS"):/results" \
    "$IMAGE_NAME" \
    -n -t "/test/$SMOKE_PLAN" \
    -l /results/results.jtl \
    -j /results/jmeter.log \
    -Jlive.dashboard.bind=0.0.0.0 \
    -Jlive.dashboard.open.browser=false \
    -Jlive.dashboard.idle.timeout=5 \
    -Jlive.dashboard.access.token=generate \
    >/dev/null || { echo "[DOCKER] container start FAILED" >&2; exit 1; }

# The link is where a teammate or a pipeline takes it from: the start line of jmeter.log.
# /api/status cannot be polled here: without the link it is refused, which is the point.
access_link=""
for _ in $(seq 1 45); do
    access_link="$(sed -n 's/.*Live Dashboard .* started: \(http[^[:space:]]*\).*/\1/p' "$ACCESS_RESULTS/jmeter.log" 2>/dev/null | head -1)"
    [[ -n "$access_link" ]] && break
    sleep 1
done
access_token="${access_link##*token=}"
access_code() { curl -s -o /dev/null -w '%{http_code}' "$@" || true; }

if [[ "$access_link" =~ ^http://${PRINTED_HOST}:7566/\?token=[0-9a-f]{48}$ ]]; then
    record D16b "the start line prints the access link" PASS
else
    record D16b "the start line prints the access link" FAIL "start line address: ${access_link:-none in 45s}"
    echo "--- container log tail ---"; docker logs --tail 30 "$CONTAINER_NAME" 2>&1 || true
fi

without_api="$(access_code "http://localhost:${DASHBOARD_PORT}/api/status")"
without_page="$(access_code "http://localhost:${DASHBOARD_PORT}/")"
if [[ "$without_api" == "401" && "$without_page" == "401" ]]; then
    record D16c "without the link the page and the data are refused" PASS
else
    record D16c "without the link the page and the data are refused" FAIL "/api/status HTTP ${without_api:-none}, / HTTP ${without_page:-none}"
fi

# A browser: the link once, then the plain address with the cookie it set. The cookie is named
# after the port in the browser's address (the published port), not the 7566 the server listens
# on inside the container: two containers published side by side keep their own cookies.
opened="$(access_code -c "$ACCESS_RESULTS/cookies.txt" "http://localhost:${DASHBOARD_PORT}/?token=${access_token}")"
remembered="$(access_code -b "$ACCESS_RESULTS/cookies.txt" "http://localhost:${DASHBOARD_PORT}/api/status")"
cookie_names="$(awk '$6 ~ /^ld_access_/ {print $6}' "$ACCESS_RESULTS/cookies.txt" 2>/dev/null | tr '\n' ' ')"
if [[ "$opened" == "302" && "$remembered" == "200" && "$cookie_names" == "ld_access_${DASHBOARD_PORT} " ]]; then
    record D16d "the link sets a cookie named after the published port, and the plain address then answers" PASS
else
    record D16d "the link sets a cookie named after the published port, and the plain address then answers" FAIL "link HTTP ${opened:-none}, then /api/status HTTP ${remembered:-none}, cookie: ${cookie_names:-none} (expected ld_access_${DASHBOARD_PORT})"
fi

# A script: the token in a header.
scripted="$(access_code -H "Authorization: token ${access_token}" "http://localhost:${DASHBOARD_PORT}/api/status")"
if [[ "$scripted" == "200" ]]; then
    record D16e "a script's Authorization header is accepted" PASS
else
    record D16e "a script's Authorization header is accepted" FAIL "HTTP ${scripted:-none}"
fi
docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true

# =============================================================================
#  The verdicts: SLA and Apdex on a designed run (D21, D22)
#
#  test-plans/suite-l5-verdicts.jmx gives every sample an exact response time and result,
#  so under an SLA of 250 ms P95 and 5 % errors its samplers reach PASS, WARN and FAIL on
#  both metrics, both edges (exactly 80 % of a threshold, exactly the threshold), a sampler
#  that degrades and one that recovers, transaction steps and an empty transaction. The
#  LID suite's family L5 holds every verdict, final and live, to the written rule over
#  JMeter's numbers from the JTL, and the Apdex to JMeter's HTML report of the same JTL
#  (jmeter -g in the image). L1 and L2 run on it too. Runs after D16, on the same port.
# =============================================================================
echo ""
L5_PLAN="suite-l5-verdicts.jmx"
L5_RESULTS="$DOCKER_RESULTS/verdicts"
L5_SLA_P95=250
L5_SLA_ERRORS=5
L5_ARGS=("-Jlive.dashboard.sla.default.p95=$L5_SLA_P95" "-Jlive.dashboard.sla.default.errorRate=$L5_SLA_ERRORS"
    -Jl5.pace=10 -Jl5.tx.pace=400)
echo "[DOCKER] Verdicts: $L5_PLAN under an SLA of ${L5_SLA_P95} ms P95 and ${L5_SLA_ERRORS} % errors ..."
mkdir -p "$L5_RESULTS"
rm -rf "$L5_RESULTS/jmeter-report" "$L5_RESULTS/lid-suite" "$L5_RESULTS/lid-suite-mutant"
rm -f "$L5_RESULTS/results.jtl" "$L5_RESULTS/jmeter.log" "$L5_RESULTS/sse.ndjson" "$L5_RESULTS/sse-probe.log" \
    "$L5_RESULTS/dashboard-final.json" "$L5_RESULTS/jmeter-aggregate.json" "$L5_RESULTS/jmeter-aggregate.err" \
    "$L5_RESULTS/jmeter-report.log" "$L5_RESULTS/jmeter-report.out"
l5_ok=1
docker_run run -d --name "$CONTAINER_NAME" \
    -p "127.0.0.1:${DASHBOARD_PORT}:7566" \
    -v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR"):ro" \
    -v "$(docker_host_path "$TEST_PLANS/$L5_PLAN"):/test/$L5_PLAN:ro" \
    -v "$(docker_host_path "$L5_RESULTS"):/results" \
    "$IMAGE_NAME" \
    -n -t "/test/$L5_PLAN" \
    -l /results/results.jtl \
    -j /results/jmeter.log \
    -Jlive.dashboard.bind=0.0.0.0 \
    -Jlive.dashboard.open.browser=false \
    -Jlive.dashboard.idle.timeout=5 \
    "${L5_ARGS[@]}" \
    >/dev/null || { echo "[DOCKER] verdicts container start FAILED" >&2; l5_ok=0; }
if [[ $l5_ok -eq 1 ]] && wait_for_dashboard "$DASHBOARD_PORT" 45; then
    SSE_PROBE_FULL_SLOTS=1 node "$PROJECT_DIR/scripts/perf/sse-probe.mjs" "http://localhost:${DASHBOARD_PORT}" \
        "$L5_RESULTS" 3 2 > "$L5_RESULTS/sse-probe.log" 2>&1 &
    L5_PROBE_PID=$!
    for _ in $(seq 1 120); do
        [[ "$(status_field "$DASHBOARD_PORT" testRunning)" == "false" ]] && break
        sleep 1
    done
    curl -sN --max-time 3 "http://localhost:${DASHBOARD_PORT}/api/events" 2>/dev/null \
        | awk '/^event: catchup/ { getline; sub(/^data: /, ""); print; exit }' > "$L5_RESULTS/dashboard-final.json" || true
    for _ in $(seq 1 30); do kill -0 "$L5_PROBE_PID" 2>/dev/null || break; sleep 1; done
    kill "$L5_PROBE_PID" 2>/dev/null; wait "$L5_PROBE_PID" 2>/dev/null; L5_PROBE_PID=
    for _ in $(seq 1 60); do
        [[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null)" == "true" ]] || break
        sleep 1
    done
    in_image /scripts/perf/jmeter-aggregate.groovy /results/verdicts/results.jtl "$SMOKE_CHILDREN" \
        > "$L5_RESULTS/jmeter-aggregate.json" 2> "$L5_RESULTS/jmeter-aggregate.err" || true
    # JMeter's HTML report of the same file, with the run's properties (its Apdex thresholds).
    docker_run run --rm -v "$(docker_host_path "$L5_RESULTS"):/results" "$IMAGE_NAME" \
        -g /results/results.jtl -o /results/jmeter-report -j /results/jmeter-report.log "${L5_ARGS[@]}" \
        > "$L5_RESULTS/jmeter-report.out" 2>&1 || true
else
    l5_ok=0
    echo "--- container log tail ---"; docker logs --tail 30 "$CONTAINER_NAME" 2>&1 || true
fi
docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true

# --- D21: the verdicts = the written rule over JMeter's numbers; the Apdex = JMeter's report ---
# --l5-require: a run that reaches fewer verdicts or edges than designed fails, so the run
# cannot quietly stop showing the rule.
L5_SUITE_ARGS=(--children "$SMOKE_CHILDREN" --sla-p95 "$L5_SLA_P95" --sla-error-rate "$L5_SLA_ERRORS" --l5-require
    --scope "gate verdicts run" --version "$suite_version")
if [[ $l5_ok -ne 1 || ! -s "$L5_RESULTS/sse.ndjson" || ! -s "$L5_RESULTS/jmeter-aggregate.json" ]]; then
    record D21 "L5: every SLA verdict = the written rule; Apdex = JMeter's HTML report" FAIL \
        "no recording or no output of JMeter's calculator (see $L5_RESULTS)"
else
    d21="$(node "$LID_SUITE" "$L5_RESULTS" --families L1,L2,L5 "${L5_SUITE_ARGS[@]}" --out "$L5_RESULTS/lid-suite" 2>&1)"
    d21_rc=$?
    echo "$d21" | sed 's/^/  /'
    d21_scope="$(sed -n 's/^lid suite gate verdicts run: \([0-9]*\) checks.*/\1 checks/p' <<< "$d21")"
    if [[ $d21_rc -eq 0 ]]; then
        record D21 "L5: every SLA verdict = the written rule; Apdex = JMeter's HTML report (${d21_scope}, with L1 and L2)" PASS
    else
        record D21 "L5: every SLA verdict = the written rule; Apdex = JMeter's HTML report" FAIL \
            "$(grep -m1 -E '^  (fail|checker-error) |lid suite: ' <<< "$d21" | sed 's/^ *//')"
    fi
fi

# --- D22: L5 catches a wrong recording ---
# The same recording with one final verdict, one live verdict, the final Apdex and the
# thresholds changed, and one row left out: L5 must fail it, or D21's PASS would say nothing.
if [[ $l5_ok -ne 1 || ! -s "$L5_RESULTS/sse.ndjson" ]]; then
    record D22 "L5 fails a recording with two verdicts, the Apdex and the thresholds changed" FAIL "no recording"
else
    d22="$(node "$LID_SUITE" "$L5_RESULTS" --families L5 "${L5_SUITE_ARGS[@]}" --mutant --out "$L5_RESULTS/lid-suite-mutant" 2>&1)"
    d22_rc=$?
    if [[ $d22_rc -eq 0 ]]; then
        record D22 "L5 fails a recording with two verdicts, the Apdex and the thresholds changed" PASS
    else
        record D22 "L5 fails a recording with two verdicts, the Apdex and the thresholds changed" FAIL \
            "$(grep -m1 '^mutant:' <<< "$d22" || tail -1 <<< "$d22")"
    fi
fi

# =============================================================================
#  The errors: counts by code and by sampler, the records, their limit and times (D23, D24)
#
#  test-plans/suite-l6-errors.jmx runs real HTTP samples against JMeter's own HTTP Mirror
#  Server, started inside the same JMeter, and fails in every way the Errors tab must show:
#  HTTP error statuses, a failed assertion, a refused connection (a non-HTTP code), a script
#  failure with no code, failed steps inside transactions; 30 failed rows against a record
#  limit of 20. The LID suite's family L6 holds every count and record, final and live, to the
#  failed rows of the JTL, and the counts to JMeter's Aggregate Report and HTML report of the
#  same JTL. D23 also runs L6 on the plain run (D17's recording) and the verdicts run (D21's).
#  Runs after D22, on the same port.
# =============================================================================
echo ""
L6_PLAN="suite-l6-errors.jmx"
L6_RESULTS="$DOCKER_RESULTS/errors"
L6_LIMIT=20
L6_CHILDREN='^TX order step '
L6_ARGS=("-Jlive.dashboard.error.samples.max=$L6_LIMIT" -Jl6.pace=300)
echo "[DOCKER] Errors: $L6_PLAN with a record limit of $L6_LIMIT ..."
mkdir -p "$L6_RESULTS"
rm -rf "$L6_RESULTS/jmeter-report" "$L6_RESULTS/lid-suite" "$L6_RESULTS/lid-suite-mutant"
rm -f "$L6_RESULTS/results.jtl" "$L6_RESULTS/jmeter.log" "$L6_RESULTS/sse.ndjson" "$L6_RESULTS/sse-probe.log" \
    "$L6_RESULTS/dashboard-final.json" "$L6_RESULTS/jmeter-aggregate.json" "$L6_RESULTS/jmeter-aggregate.err" \
    "$L6_RESULTS/jmeter-report.log" "$L6_RESULTS/jmeter-report.out"
l6_ok=1
docker_run run -d --name "$CONTAINER_NAME" \
    -p "127.0.0.1:${DASHBOARD_PORT}:7566" \
    -v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR"):ro" \
    -v "$(docker_host_path "$TEST_PLANS/$L6_PLAN"):/test/$L6_PLAN:ro" \
    -v "$(docker_host_path "$L6_RESULTS"):/results" \
    "$IMAGE_NAME" \
    -n -t "/test/$L6_PLAN" \
    -l /results/results.jtl \
    -j /results/jmeter.log \
    -Jlive.dashboard.bind=0.0.0.0 \
    -Jlive.dashboard.open.browser=false \
    -Jlive.dashboard.idle.timeout=5 \
    "${L6_ARGS[@]}" \
    >/dev/null || { echo "[DOCKER] errors container start FAILED" >&2; l6_ok=0; }
if [[ $l6_ok -eq 1 ]] && wait_for_dashboard "$DASHBOARD_PORT" 45; then
    SSE_PROBE_FULL_SLOTS=1 node "$PROJECT_DIR/scripts/perf/sse-probe.mjs" "http://localhost:${DASHBOARD_PORT}" \
        "$L6_RESULTS" 3 2 > "$L6_RESULTS/sse-probe.log" 2>&1 &
    L6_PROBE_PID=$!
    for _ in $(seq 1 120); do
        [[ "$(status_field "$DASHBOARD_PORT" testRunning)" == "false" ]] && break
        sleep 1
    done
    curl -sN --max-time 3 "http://localhost:${DASHBOARD_PORT}/api/events" 2>/dev/null \
        | awk '/^event: catchup/ { getline; sub(/^data: /, ""); print; exit }' > "$L6_RESULTS/dashboard-final.json" || true
    for _ in $(seq 1 30); do kill -0 "$L6_PROBE_PID" 2>/dev/null || break; sleep 1; done
    kill "$L6_PROBE_PID" 2>/dev/null; wait "$L6_PROBE_PID" 2>/dev/null; L6_PROBE_PID=
    for _ in $(seq 1 60); do
        [[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null)" == "true" ]] || break
        sleep 1
    done
    in_image /scripts/perf/jmeter-aggregate.groovy /results/errors/results.jtl "$L6_CHILDREN" \
        > "$L6_RESULTS/jmeter-aggregate.json" 2> "$L6_RESULTS/jmeter-aggregate.err" || true
    docker_run run --rm -v "$(docker_host_path "$L6_RESULTS"):/results" "$IMAGE_NAME" \
        -g /results/results.jtl -o /results/jmeter-report -j /results/jmeter-report.log "${L6_ARGS[@]}" \
        > "$L6_RESULTS/jmeter-report.out" 2>&1 || true
else
    l6_ok=0
    echo "--- container log tail ---"; docker logs --tail 30 "$CONTAINER_NAME" 2>&1 || true
fi
docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true

# --- D23: the errors = the failed rows of the JTL, on the errors run and the other two ---
# --l6-require on the errors run: a run that lacks a kind of error it was built to hold fails,
# so it cannot quietly stop showing a rule. The plain and verdicts runs hold fewer kinds, so
# there L6 judges what they have. Failed lines that a candidate names (`known`) stay counted.
L6_SUITE_ARGS=(--scope "gate errors run" --version "$suite_version")
if [[ $l6_ok -ne 1 || ! -s "$L6_RESULTS/sse.ndjson" || ! -s "$L6_RESULTS/jmeter-aggregate.json" ]]; then
    record D23 "L6: every error count and record = the failed rows of the JTL" FAIL \
        "no recording or no output of JMeter's calculator (see $L6_RESULTS)"
else
    d23="$(node "$LID_SUITE" "$L6_RESULTS" --families L6 --children "$L6_CHILDREN" --error-limit "$L6_LIMIT" --l6-require \
        "${L6_SUITE_ARGS[@]}" --out "$L6_RESULTS/lid-suite" 2>&1)"
    d23_rc=$?
    d23_plain="$(node "$LID_SUITE" "$DOCKER_RESULTS" --families L6 --children "$SMOKE_CHILDREN" \
        --scope "gate plain run" --version "$suite_version" --out "$DOCKER_RESULTS/lid-suite-l6" 2>&1)"
    d23_plain_rc=$?
    d23_verdicts="$(node "$LID_SUITE" "$L5_RESULTS" --families L6 --children "$SMOKE_CHILDREN" \
        --scope "gate verdicts run" --version "$suite_version" --out "$L5_RESULTS/lid-suite-l6" 2>&1)"
    d23_verdicts_rc=$?
    printf '%s\n%s\n%s\n' "$d23" "$d23_plain" "$d23_verdicts" | sed 's/^/  /'
    d23_scope="$(printf '%s\n%s\n%s\n' "$d23" "$d23_plain" "$d23_verdicts" | sed -n 's/^lid suite gate \([a-z]*\) run: \([0-9]*\) checks.*/\2 on the \1 run/p' | paste -sd, - | sed 's/,/, /g')"
    if [[ $d23_rc -eq 0 && $d23_plain_rc -eq 0 && $d23_verdicts_rc -eq 0 ]]; then
        record D23 "L6: every error count and record = the failed rows of the JTL (${d23_scope})" PASS
    else
        record D23 "L6: every error count and record = the failed rows of the JTL" FAIL \
            "$(printf '%s\n%s\n%s\n' "$d23" "$d23_plain" "$d23_verdicts" | grep -m1 -E '^  (fail|checker-error) |lid suite: ' | sed 's/^ *//')"
    fi
fi

# --- D24: L6 catches a wrong recording ---
# The errors run's recording with one count by code and one live count by sampler raised, the
# oldest record dropped, the two newest swapped and one record's time moved: L6 must fail it,
# or D23's PASS would say nothing.
if [[ $l6_ok -ne 1 || ! -s "$L6_RESULTS/sse.ndjson" ]]; then
    record D24 "L6 fails a recording with two counts, the records and a time changed" FAIL "no recording"
else
    d24="$(node "$LID_SUITE" "$L6_RESULTS" --families L6 --children "$L6_CHILDREN" --error-limit "$L6_LIMIT" \
        "${L6_SUITE_ARGS[@]}" --mutant --out "$L6_RESULTS/lid-suite-mutant" 2>&1)"
    d24_rc=$?
    if [[ $d24_rc -eq 0 ]]; then
        record D24 "L6 fails a recording with two counts, the records and a time changed" PASS
    else
        record D24 "L6 fails a recording with two counts, the records and a time changed" FAIL \
            "$(grep -m1 '^mutant:' <<< "$d24" || tail -1 <<< "$d24")"
    fi
fi

# =============================================================================
#  Real HTTP samples: connect time, latency, bytes and the rows sub-results make (D25, D26)
#
#  Every other plan here has connect time and latency 0, or no sub-results. test-plans/
#  suite-l2-http.jmx runs real HTTP samples against JMeter's own HTTP Mirror Server, started
#  inside the same JMeter: a redirect JMeter follows (two hops, two sub-results), one HttpClient
#  follows (none), a page with three embedded resources (a container and four sub-results), and
#  a transaction that generates a parent sample around a GET and a second such page (sub-results
#  two levels deep); two resources fail now and then. Three threads. The LID suite's L1 and L2
#  hold the totals' bytes to the JTL's top-level rows, every row's connect time and latency to its
#  rows' Connect and Latency, the hierarchy to how the JTL nests each sub-result, and each update's
#  bytes and means to what its own count allows; L6 the errors of the sub-results. Runs after D24,
#  on the same port.
# =============================================================================
echo ""
L2H_PLAN="suite-l2-http.jmx"
L2H_RESULTS="$DOCKER_RESULTS/http"
L2H_CHILDREN='^TX checkout step |-[0-9]+$'
L2H_ARGS=(-Jl2h.threads=3 -Jl2h.loops=10 -Jl2h.pace=200)
echo "[DOCKER] HTTP: $L2H_PLAN with three threads ..."
mkdir -p "$L2H_RESULTS"
rm -rf "$L2H_RESULTS/jmeter-report" "$L2H_RESULTS/lid-suite" "$L2H_RESULTS/lid-suite-fault" "$L2H_RESULTS/lid-suite-mutant"
rm -f "$L2H_RESULTS/results.jtl" "$L2H_RESULTS/jmeter.log" "$L2H_RESULTS/sse.ndjson" "$L2H_RESULTS/sse-probe.log" \
    "$L2H_RESULTS/dashboard-final.json" "$L2H_RESULTS/jmeter-aggregate.json" "$L2H_RESULTS/jmeter-aggregate.err" \
    "$L2H_RESULTS/jmeter-report.log" "$L2H_RESULTS/jmeter-report.out"
l2h_ok=1
docker_run run -d --name "$CONTAINER_NAME" \
    -p "127.0.0.1:${DASHBOARD_PORT}:7566" \
    -v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR"):ro" \
    -v "$(docker_host_path "$TEST_PLANS/$L2H_PLAN"):/test/$L2H_PLAN:ro" \
    -v "$(docker_host_path "$L2H_RESULTS"):/results" \
    "$IMAGE_NAME" \
    -n -t "/test/$L2H_PLAN" \
    -l /results/results.jtl \
    -j /results/jmeter.log \
    -Jlive.dashboard.bind=0.0.0.0 \
    -Jlive.dashboard.open.browser=false \
    -Jlive.dashboard.idle.timeout=5 \
    "${L2H_ARGS[@]}" \
    >/dev/null || { echo "[DOCKER] HTTP container start FAILED" >&2; l2h_ok=0; }
if [[ $l2h_ok -eq 1 ]] && wait_for_dashboard "$DASHBOARD_PORT" 45; then
    SSE_PROBE_FULL_SLOTS=1 node "$PROJECT_DIR/scripts/perf/sse-probe.mjs" "http://localhost:${DASHBOARD_PORT}" \
        "$L2H_RESULTS" 3 2 > "$L2H_RESULTS/sse-probe.log" 2>&1 &
    L2H_PROBE_PID=$!
    for _ in $(seq 1 120); do
        [[ "$(status_field "$DASHBOARD_PORT" testRunning)" == "false" ]] && break
        sleep 1
    done
    curl -sN --max-time 3 "http://localhost:${DASHBOARD_PORT}/api/events" 2>/dev/null \
        | awk '/^event: catchup/ { getline; sub(/^data: /, ""); print; exit }' > "$L2H_RESULTS/dashboard-final.json" || true
    for _ in $(seq 1 30); do kill -0 "$L2H_PROBE_PID" 2>/dev/null || break; sleep 1; done
    kill "$L2H_PROBE_PID" 2>/dev/null; wait "$L2H_PROBE_PID" 2>/dev/null; L2H_PROBE_PID=
    for _ in $(seq 1 60); do
        [[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null)" == "true" ]] || break
        sleep 1
    done
    in_image /scripts/perf/jmeter-aggregate.groovy /results/http/results.jtl "$L2H_CHILDREN" \
        > "$L2H_RESULTS/jmeter-aggregate.json" 2> "$L2H_RESULTS/jmeter-aggregate.err" || true
    docker_run run --rm -v "$(docker_host_path "$L2H_RESULTS"):/results" "$IMAGE_NAME" \
        -g /results/results.jtl -o /results/jmeter-report -j /results/jmeter-report.log "${L2H_ARGS[@]}" \
        > "$L2H_RESULTS/jmeter-report.out" 2>&1 || true
else
    l2h_ok=0
    echo "--- container log tail ---"; docker logs --tail 30 "$CONTAINER_NAME" 2>&1 || true
fi
docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true

# --- D25: L1, L2 and L6 on real HTTP samples = the JTL and JMeter's calculator ---
L2H_SUITE_ARGS=(--children "$L2H_CHILDREN" --scope "gate HTTP run" --version "$suite_version")
if [[ $l2h_ok -ne 1 || ! -s "$L2H_RESULTS/sse.ndjson" || ! -s "$L2H_RESULTS/jmeter-aggregate.json" ]]; then
    record D25 "L1, L2 and L6 on real HTTP samples = the JTL and JMeter's calculator" FAIL \
        "no recording or no output of JMeter's calculator (see $L2H_RESULTS)"
else
    d25="$(node "$LID_SUITE" "$L2H_RESULTS" --families L1,L2,L6 "${L2H_SUITE_ARGS[@]}" --out "$L2H_RESULTS/lid-suite" 2>&1)"
    d25_rc=$?
    echo "$d25" | sed 's/^/  /'
    d25_scope="$(sed -n 's/^lid suite gate HTTP run: \([0-9]*\) checks.*/\1 checks/p' <<< "$d25")"
    if [[ $d25_rc -eq 0 && -n "$d25_scope" ]]; then
        record D25 "L1, L2 and L6 on real HTTP samples = the JTL and JMeter's calculator (${d25_scope})" PASS
    else
        record D25 "L1, L2 and L6 on real HTTP samples = the JTL and JMeter's calculator" FAIL \
            "$(grep -m1 -E '^  (fail|checker-error) |lid suite: ' <<< "$d25" | sed 's/^ *//')"
    fi
fi

# --- D26: the HTTP checks catch a wrong recording ---
# Ten faults planted in the HTTP run's recording, each on its own check (lid-suite.mjs
# RECORDING_FAULTS: the final byte totals, a row's connect time and latency, a sub-result row
# dropped, a wrong parent, and the same four while the run went on, inside the bounds the
# older checks use), then the gate's mutant (a slot moved, a count raised): every one must fail.
if [[ $l2h_ok -ne 1 || ! -s "$L2H_RESULTS/sse.ndjson" ]]; then
    record D26 "L1 and L2 fail the HTTP run's recording with each of 10 planted faults and the mutant" FAIL "no recording"
else
    d26="$(node "$LID_SUITE" "$L2H_RESULTS" "${L2H_SUITE_ARGS[@]}" --recording-fault all --out "$L2H_RESULTS/lid-suite-fault" 2>&1)"
    d26_rc=$?
    d26m="$(node "$LID_SUITE" "$L2H_RESULTS" "${L2H_SUITE_ARGS[@]}" --mutant --out "$L2H_RESULTS/lid-suite-mutant" 2>&1)"
    d26m_rc=$?
    if [[ $d26_rc -eq 0 && $d26m_rc -eq 0 ]]; then
        record D26 "L1 and L2 fail the HTTP run's recording with each of 10 planted faults and the mutant" PASS
    else
        record D26 "L1 and L2 fail the HTTP run's recording with each of 10 planted faults and the mutant" FAIL \
            "$( (grep -m1 -E '^planted fault:' <<< "$d26"; grep -m1 '^mutant:' <<< "$d26m") | tr '\n' ' ')"
    fi
fi

# =============================================================================
#  Distributed run: 2 engines + controller (D9-D11)
#
#  The dashboard lives on the controller, where JMeter hands EACH engine its own
#  copy of the listener. Before this was checked against real JMeter, the code
#  assumed one copy served every engine: the dashboard counted one engine's
#  samples (306 of 613) and one engine's threads, and looked perfectly healthy.
#  Only a real -R run can pin that, so it lives here, not in the unit tests.
#
#  Runs after D5, so the local container has exited and DASHBOARD_PORT is free.
#  Default sample sender mode on purpose: it is what users get. The engines need
#  no plugin jar — the controller replaces the listener before shipping the plan.
# =============================================================================
echo ""
echo "[DOCKER] Distributed run: ${DIST_ENGINES[*]} driven by $DIST_CONTROLLER ..."
mkdir -p "$DIST_RESULTS"
rm -f "$DIST_RESULTS/results.jtl" "$DIST_RESULTS/jmeter.log"
docker network create "$DIST_NET" >/dev/null || { echo "[DOCKER] network create FAILED" >&2; exit 1; }

dist_ok=1
for engine in "${DIST_ENGINES[@]}"; do
    # java.rmi.server.hostname: the controller must reach the engine's remote
    # object by a name that resolves on this network, not the container's IP
    # as the engine sees it.
    docker_run run -d --name "$engine" --hostname "$engine" --network "$DIST_NET" \
        -e JVM_ARGS="-Djava.rmi.server.hostname=$engine" \
        "$IMAGE_NAME" -s -Jserver.rmi.ssl.disable=true -Jserver.rmi.localport=50000 \
        >/dev/null || { echo "[DOCKER] engine $engine start FAILED" >&2; dist_ok=0; }
done
for engine in "${DIST_ENGINES[@]}"; do
    waited=0
    until docker logs "$engine" 2>&1 | grep -q "Created remote object"; do
        sleep 1; waited=$((waited + 1))
        if [[ $waited -ge 45 ]]; then
            echo "[DOCKER] engine $engine not ready in 45s" >&2
            docker logs --tail 20 "$engine" 2>&1 || true
            dist_ok=0; break
        fi
    done
done

if [[ $dist_ok -eq 1 ]]; then
    docker_run run -d --name "$DIST_CONTROLLER" --hostname "$DIST_CONTROLLER" --network "$DIST_NET" \
        -p "127.0.0.1:${DASHBOARD_PORT}:7566" \
        -e JVM_ARGS="-Djava.rmi.server.hostname=$DIST_CONTROLLER" \
        -v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR"):ro" \
        -v "$(docker_host_path "$TEST_PLANS/$SMOKE_PLAN"):/test/$SMOKE_PLAN:ro" \
        -v "$(docker_host_path "$DIST_RESULTS"):/results" \
        "$IMAGE_NAME" \
        -n -t "/test/$SMOKE_PLAN" \
        -R "$(IFS=,; echo "${DIST_ENGINES[*]}")" \
        -Jserver.rmi.ssl.disable=true \
        -l /results/results.jtl \
        -j /results/jmeter.log \
        -Jlive.dashboard.bind=0.0.0.0 \
        -Jlive.dashboard.open.browser=false \
        -Jlive.dashboard.idle.timeout=15 \
        >/dev/null || { echo "[DOCKER] controller start FAILED" >&2; dist_ok=0; }
fi

# The dashboard's final numbers must be read in the window between the last
# engine finishing (testRunning=false) and the idle shutdown 15s later. Polling
# at 1s leaves ample margin; a missed window reads as empty and fails loudly.
dash_total=""; dash_threads=""
if [[ $dist_ok -eq 1 ]] && wait_for_dashboard "$DASHBOARD_PORT" 60; then
    for _ in $(seq 1 $EXIT_DEADLINE_S); do
        [[ "$(status_field "$DASHBOARD_PORT" testRunning)" == "false" ]] && break
        sleep 1
    done
    dash_total="$(status_field "$DASHBOARD_PORT" totalSamples)"
    dash_threads="$(status_field "$DASHBOARD_PORT" maxThreads)"
else
    echo "--- controller log tail ---"; docker logs --tail 30 "$DIST_CONTROLLER" 2>&1 || true
fi

# The JTL is complete only once the controller has exited.
waited=0
while [[ "$(docker inspect -f '{{.State.Running}}' "$DIST_CONTROLLER" 2>/dev/null)" == "true" ]]; do
    sleep 2; waited=$((waited + 2))
    [[ $waited -ge $EXIT_DEADLINE_S ]] && break
done

# Remote thread names carry the engine's hostname as a prefix, which is how a
# JTL row is attributed to its engine. The total counts top-level rows only:
# transaction steps are rows of their own in the JTL, but JMeter's live reports
# and the dashboard count each transaction once. The steps' labels hold no
# comma, so field 3 is their label.
jtl="$DIST_RESULTS/results.jtl"
jtl_total=0; per_engine=()
if [[ -f "$jtl" ]]; then
    jtl_total="$(awk -F, -v child="$SMOKE_CHILDREN" 'NR > 1 && $3 !~ child { n++ } END { print n + 0 }' "$jtl")"
    for engine in "${DIST_ENGINES[@]}"; do
        per_engine+=("$(grep -c ",$engine-" "$jtl")")
    done
fi

# --- D9: both engines really ran ---
# Without this, D10 would pass trivially for a run where one engine never
# joined: the dashboard and the JTL would agree on one engine's samples.
if [[ ${#per_engine[@]} -eq 2 && "${per_engine[0]}" -gt 0 && "${per_engine[1]}" -gt 0 ]]; then
    record D9 "both engines produced samples (${per_engine[0]} + ${per_engine[1]})" PASS
else
    record D9 "both engines produced samples" FAIL "per-engine JTL rows: ${per_engine[*]:-none}"
fi

# --- D10: the dashboard counted every engine's samples ---
if [[ "$dash_total" =~ ^[0-9]+$ && "$dash_total" -gt 0 && "$dash_total" -eq "$jtl_total" ]]; then
    record D10 "dashboard total = JTL top-level rows across engines ($dash_total)" PASS
else
    record D10 "dashboard total = JTL top-level rows across engines" FAIL "dashboard=${dash_total:-unread} jtl=$jtl_total"
fi

# --- D11: the thread gauge sums the engines ---
# docker-smoke-test.jmx runs 5 + 5 + 2 threads, so two engines peak at 24. One
# engine's share (12) is exactly what the pre-fix gauge reported.
if [[ "$dash_threads" == "24" ]]; then
    record D11 "maxThreads sums both engines (24)" PASS
else
    record D11 "maxThreads sums both engines (24)" FAIL "maxThreads=${dash_threads:-unread}"
fi

print_summary "$SUMMARY_TITLE"
echo ""
echo "  Results: $DOCKER_RESULTS"

exit $FAIL
