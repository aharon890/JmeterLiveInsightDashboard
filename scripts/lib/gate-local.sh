#!/usr/bin/env bash
# =============================================================================
#  The Docker gate on an installed JMeter (GATE_JMETER_HOME)
#
#  run-docker-tests.sh reaches its containers through `docker` and docker_run only.
#  Sourced by it when GATE_JMETER_HOME names a JMeter folder, this file answers those
#  two names with processes of this computer, so the same checks run on its own
#  system and Java and there is no second copy of the gate:
#
#      GATE_JMETER_HOME=/path/to/apache-jmeter-5.6.3 ./scripts/run-docker-tests.sh
#
#  What stands for what:
#   - the image: a copy of that JMeter's bin and lib, with the built jar as its only LID
#     jar. The installed one is not touched. Java is JAVA_HOME's (common.sh).
#   - a container: that JMeter started by its own bin/jmeter; the container's paths (/test,
#     /results, /scripts) become the folders -v gives them. It runs in UTC, as a container does.
#   - -p 127.0.0.1:H:7566: port-forward.mjs, from 127.0.0.1:H to the dashboard.
#   - bind=0.0.0.0: an address that Java does not call loopback and no other computer can
#     reach, so D3b and D16a hold here and no port is open to the network: fe80::1%lo0 on
#     macOS (the loopback interface's own link-local address); elsewhere GATE_LOCAL_BIND
#     names one, an address of a host-only network for example.
#   - an engine: a JMeter server on 127.0.0.1 with TLS and a key pair made for this run,
#     because without TLS JMeter's server listens on every interface. Its name is its
#     address, which is what a controller puts before its thread names.
#
#  Proven on macOS (2026-12-24) and on Windows 11 in Git Bash (2026-12-25), M-LID-COMPATIBILITY-01.
# =============================================================================

GATE_LOCAL_DIR="$RESULTS_DIR/gate-local/this-run"
GATE_LOCAL_HOME="$GATE_LOCAL_DIR/jmeter"
GATE_LOCAL_JAVA="${JAVA_HOME:+$JAVA_HOME/bin/}java"
if [[ -z "${GATE_LOCAL_BIND:-}" && "$(uname -s)" == "Darwin" ]]; then
    GATE_LOCAL_BIND="fe80::1%lo0"
fi

# The files that stand for one container: its pid, its exit code, its output.
_gate_local_file() { printf '%s/%s.%s' "$GATE_LOCAL_DIR" "$(printf '%s' "$1" | tr ':' '_')" "$2"; }

# A free port of 127.0.0.1.
gate_local_free_port() {
    node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })'
}

# Refuses what cannot give an answer, before anything starts.
gate_local_check() {
    if ! _is_jmeter_home "$GATE_JMETER_HOME"; then
        echo "ERROR: GATE_JMETER_HOME is no JMeter folder (bin/jmeter and lib/ext): $GATE_JMETER_HOME" >&2
        return 1
    fi
    if [[ -n "${GROOVY_VERSION:-}" ]]; then
        echo "ERROR: GROOVY_VERSION changes the gate's image; an installed JMeter runs with the Groovy it has" >&2
        return 1
    fi
    if [[ -z "${GATE_LOCAL_BIND:-}" ]]; then
        echo "ERROR: name an address of a host-only network in GATE_LOCAL_BIND: D3b and D16a need a dashboard bound" >&2
        echo "       beyond loopback, and this must not open a port to the network." >&2
        return 1
    fi
    if [[ "$GATE_LOCAL_DIR" == *" "* ]]; then
        echo "ERROR: JMeter's bin/jmeter does not start from a folder with a space: $GATE_LOCAL_DIR" >&2
        return 1
    fi
    case "$GATE_LOCAL_BIND" in
        0.0.0.0|::|0:0:0:0:0:0:0:0) echo "ERROR: GATE_LOCAL_BIND=$GATE_LOCAL_BIND would open the dashboard to the network" >&2; return 1 ;;
    esac
    if node -e 'const s = require("net").connect(7566, process.argv[1]); s.on("connect", () => process.exit(0)); s.on("error", () => process.exit(1))' "$GATE_LOCAL_BIND"; then
        echo "ERROR: something already listens on $GATE_LOCAL_BIND port 7566" >&2
        return 1
    fi
}

# `docker build`: the copy of the installed JMeter, and the key pair of this run's engines.
_gate_local_build() {
    [[ -d "$GATE_LOCAL_DIR" ]] && rm -rf "$GATE_LOCAL_DIR"
    mkdir -p "$GATE_LOCAL_HOME" || return 1
    cp -R "$GATE_JMETER_HOME/bin" "$GATE_JMETER_HOME/lib" "$GATE_LOCAL_HOME/" || return 1
    rm -f "$GATE_LOCAL_HOME"/lib/ext/jmeter-live-dashboard-*.jar
    cp "$PLUGIN_JAR" "$GATE_LOCAL_HOME/lib/ext/" || return 1
    # bin/jmeter starts java and waits for it, so stopping the script would leave the java running. This java
    # writes its own process id and then becomes the real one.
    mkdir -p "$GATE_LOCAL_DIR/java-home/bin"
    printf '#!/usr/bin/env bash\n[[ "$1" != -version && -n "${GATE_LOCAL_PID_FILE:-}" ]] && echo $$ > "$GATE_LOCAL_PID_FILE"\nexec "%s" "$@"\n' \
        "$(command -v "$GATE_LOCAL_JAVA")" > "$GATE_LOCAL_DIR/java-home/bin/java"
    chmod +x "$GATE_LOCAL_DIR/java-home/bin/java"
    GATE_LOCAL_KEY_PASSWORD="$(node -p 'require("crypto").randomBytes(12).toString("hex")')"
    "${GATE_LOCAL_JAVA%java}keytool" -genkeypair -alias rmi -keyalg RSA -keysize 2048 -validity 1 -storetype PKCS12 \
        -keystore "$GATE_LOCAL_DIR/rmi-keystore.p12" -storepass "$GATE_LOCAL_KEY_PASSWORD" \
        -keypass "$GATE_LOCAL_KEY_PASSWORD" -dname CN=lid-gate-local >/dev/null 2>&1 || {
        echo "[LOCAL] keytool made no key pair" >&2; return 1; }
    echo "[LOCAL] the gate runs on $("$GATE_LOCAL_JAVA" -version 2>&1 | sed -n 1p), $(uname -sm), in a copy of the installed JMeter"
}

# The calculator's class path. Java on Windows takes D:/ paths joined by ";", also when Git Bash starts it.
_gate_local_class_path() {
    local lib="$GATE_LOCAL_HOME/lib" sep=":"
    if command -v cygpath >/dev/null 2>&1; then lib="$(cygpath -m "$lib")"; sep=";"; fi
    printf '%s' "$lib/*$sep$lib/ext/*"
}

# `docker run`: reads the options the gate uses, turns the container's paths into this computer's, starts java.
_gate_local_run() {
    local background=0 rmi=0 name="" port="" entry="" arg prefix
    local from=() to=() args=() jvm="-Duser.timezone=UTC -Djava.awt.headless=true"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            -d) background=1; shift ;;
            --rm) shift ;;
            --name) name="$2"; shift 2 ;;
            --hostname|--network) shift 2 ;;
            --entrypoint) entry="$2"; shift 2 ;;
            -p) port="${2%:*}"; port="${port##*:}"; shift 2 ;;
            -e) case "$2" in JVM_ARGS=-Djava.rmi.server.hostname=*) jvm="$jvm -Djava.rmi.server.hostname=127.0.0.1"; rmi=1 ;;
                    *) echo "[LOCAL] unknown -e $2" >&2; return 2 ;; esac; shift 2 ;;
            -v) prefix="${2%:ro}"; to+=("${prefix%:*}"); from+=("${prefix##*:}"); shift 2 ;;
            -*) echo "[LOCAL] unknown option of docker run: $1" >&2; return 2 ;;
            *) shift; break ;; # the image's name
        esac
    done
    local server=0 client=0 k
    for arg in "$@"; do
        for ((k = 0; k < ${#from[@]}; k++)); do
            case "$arg" in "${from[$k]}"|"${from[$k]}"/*) arg="${to[$k]}${arg#"${from[$k]}"}"; break ;; esac
        done
        case "$arg" in
            /opt/apache-jmeter-*/lib/*) arg="$(_gate_local_class_path)" ;;
            -Jlive.dashboard.bind=0.0.0.0) arg="-Jlive.dashboard.bind=$GATE_LOCAL_BIND" ;;
            -Jserver.rmi.ssl.disable=true|-Jserver.rmi.localport=*) continue ;;
            -s) server=1 ;;
            -n) client=1 ;;
        esac
        args+=("$arg")
    done
    if [[ "$entry" == java ]]; then
        "$GATE_LOCAL_JAVA" -Duser.timezone=UTC "${args[@]}"
        return
    fi
    if [[ $client -eq 1 ]]; then args+=(-Jjmeterengine.nongui.port=0); fi # JMeter's own stop port, open to the network otherwise
    if [[ $server -eq 1 ]]; then
        args+=(-j "$(_gate_local_file "$name" jmeter.log)" "-Jserver_port=${name##*:}" "-Jserver.rmi.port=${name##*:}"
            "-Jserver.rmi.localport=$(gate_local_free_port)")
    fi
    if [[ $rmi -eq 1 ]]; then # an engine or its controller
        args+=("-Jserver.rmi.ssl.keystore.file=$GATE_LOCAL_DIR/rmi-keystore.p12" -Jserver.rmi.ssl.keystore.type=PKCS12
            "-Jserver.rmi.ssl.keystore.password=$GATE_LOCAL_KEY_PASSWORD" -Jserver.rmi.ssl.keystore.alias=rmi
            "-Jserver.rmi.ssl.truststore.file=$GATE_LOCAL_DIR/rmi-keystore.p12" -Jserver.rmi.ssl.truststore.type=PKCS12
            "-Jserver.rmi.ssl.truststore.password=$GATE_LOCAL_KEY_PASSWORD")
    fi
    if [[ $background -eq 0 ]]; then
        JAVA_HOME="$GATE_LOCAL_DIR/java-home" JRE_HOME="" JVM_ARGS="$jvm" "$GATE_LOCAL_HOME/bin/jmeter" "${args[@]}"
        return
    fi
    local pid_file exit_file log_file
    pid_file="$(_gate_local_file "$name" pid)"; exit_file="$(_gate_local_file "$name" exit)"; log_file="$(_gate_local_file "$name" log)"
    rm -f "$pid_file" "$exit_file"
    (
        JAVA_HOME="$GATE_LOCAL_DIR/java-home" JRE_HOME="" JVM_ARGS="$jvm" GATE_LOCAL_PID_FILE="$pid_file" \
            "$GATE_LOCAL_HOME/bin/jmeter" "${args[@]}" > "$log_file" 2>&1 &
        jmeter_pid=$!
        forward_pid=""
        if [[ -n "$port" ]]; then
            node "$PROJECT_DIR/scripts/lib/port-forward.mjs" "$port" "$GATE_LOCAL_BIND" 7566 >> "$log_file" 2>&1 &
            forward_pid=$!
        fi
        wait "$jmeter_pid"; code=$?
        # Docker stops publishing the port when the container ends
        [[ -n "$forward_pid" ]] && kill "$forward_pid" 2>/dev/null && wait "$forward_pid" 2>/dev/null
        echo "$code" > "$exit_file"
    ) >/dev/null 2>&1 &
    for ((k = 0; k < 100; k++)); do [[ -s "$pid_file" ]] && return 0; [[ -f "$exit_file" ]] && return 1; sleep 0.1; done
    return 1
}

# `docker rm -f`: stops only what this file started, by its pid.
_gate_local_rm() {
    local name pid_file exit_file k
    for name in "$@"; do
        pid_file="$(_gate_local_file "$name" pid)"; exit_file="$(_gate_local_file "$name" exit)"
        [[ -s "$pid_file" ]] || continue
        if [[ ! -f "$exit_file" ]]; then
            kill "$(cat "$pid_file")" 2>/dev/null
            for ((k = 0; k < 100; k++)); do [[ -f "$exit_file" ]] && break; sleep 0.1; done
            [[ -f "$exit_file" ]] || kill -9 "$(cat "$pid_file")" 2>/dev/null
        fi
        rm -f "$pid_file"
    done
}

# `docker inspect -f`: the two formats the gate asks for.
_gate_local_inspect() {
    local format="$2" name="$3" running=true code=0
    [[ -s "$(_gate_local_file "$name" pid)" ]] || return 1
    if [[ -f "$(_gate_local_file "$name" exit)" ]]; then running=false; code="$(cat "$(_gate_local_file "$name" exit)")"; fi
    case "$format" in
        '{{.State.Running}}') echo "$running" ;;
        '{{.State.Running}} {{.State.ExitCode}}') echo "$running $code" ;;
        *) echo "[LOCAL] unknown format of docker inspect: $format" >&2; return 2 ;;
    esac
}

# After the last check: the copy of JMeter and the key pair go, the logs stay.
gate_local_clean() { rm -rf "$GATE_LOCAL_HOME" "$GATE_LOCAL_DIR/java-home" "$GATE_LOCAL_DIR/rmi-keystore.p12"; }

docker() {
    local command="$1"; shift
    case "$command" in
        info) return 0 ;;
        build) _gate_local_build ;;
        run) _gate_local_run "$@" ;;
        inspect) _gate_local_inspect "$@" ;;
        logs) if [[ "$1" == --tail ]]; then tail -n "$2" "$(_gate_local_file "$3" log)"; else cat "$(_gate_local_file "$1" log)"; fi ;;
        rm) shift; _gate_local_rm "$@" ;; # rm -f
        network) return 0 ;; # the engines and the controller meet on 127.0.0.1
        *) echo "[LOCAL] docker $command has no stand-in (scripts/lib/gate-local.sh)" >&2; return 2 ;;
    esac
}
docker_run() { docker "$@"; }
docker_host_path() { printf '%s\n' "$1"; }
