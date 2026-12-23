// The LID suite, family L14: what LID costs JMeter (the master test plan's mission M-LID-COST-01). The perf harness's
// own plan (test-plans/perf/perf-harness.jmx, its Groovy inlined as scripts/perf/run-scenario.sh does) runs with the
// dashboard and without it (the same plan minus the listener, in a JMeter whose lib/ext has no LID jar, as the
// harness's *-noplugin scenarios), and every figure of the run with LID is held to the run without it.
//
//   node scripts/suite/l14-cost.mjs [--case fixed|long] [--out <dir>] [--jar <file>] [--home-lid <dir> --home-plain <dir>]
//        [--pairs N] [--duration S] [--rate R] [--threads N] [--labels N] [--plant leak|burn] [--no-browser]
//        [--mission <id>] [--version <text>] [--scope <text>]
//   node scripts/suite/l14-cost.mjs --judge <dir> [--recording-fault <name>|all]
//
// The cases:
//   - fixed (the default): a small fixed rate, the harness's steady profile at its smoke rate: 60 threads paced to
//     200 samples a second, 30 sampler names, 2 % errors of 4 kinds, 5 threads of a 3-step transaction, 300 s. Pairs
//     run back to back and alternate (with LID first in odd pairs, without first in even ones), 3 pairs by default.
//   - long: 100 sampler names at the same rate for 4,200 s (70 minutes: past the 1 h live window), the run with LID
//     and the run without it at the same time, so both see the same host; a page reload at 4,080 s, as the harness's
//     A2-1000-70m.
// The run with LID has what the harness gives it: the stream recorder (scripts/perf/sse-probe.mjs) and one headless
// Chromium tab (scripts/perf/browser-watch.mjs); --no-browser leaves the tab out.
//
// What is measured, in each JVM alike: the processor time of the whole process (JIT and GC included), the heap and
// threads every 5 s (scripts/suite/l14-cost-probe.groovy, JMeter's own start-up hook, so the plan is the same with and
// without LID); the live set, the plugin's own bytes and its frozen slots by a class histogram (jcmd
// GC.class_histogram, one full collection, as scripts/perf/heap-histo.sh); the GC log; the results file (load,
// throughput, response times); the summariser; the host's processor (Node's os.cpus every 10 s) and the test beds'
// and perf hubs' containers (docker stats) before and after. After each run with LID the harness's own comparison
// (scripts/perf/compare.py) is run over its folder.
//
// The limits are this family's working answers (M-LID-COST-01, 2026-12-23), set from the figures measured on 1.7.0
// with room for a slower or busier machine, and each far inside what its planted fault moves: LID added 0.24 to 0.58 %
// of one core (limit 5; the burn adds 20), 4.6 to 4.8 MB of live set at 34 names after 5 min (limit 25; the leak adds
// 73) and 17 MB at 104 names after 60 min (limit 60), 0.2 MB after the window filled (limit 3 beyond the run without);
// throughput moved 0.05 to 0.14 % (limit 1 %), the mean 0.1 to 0.7 % (limit 3 %), the load 0.4 to 0.7 % below plan
// (limit 2 %); the reload took 3.9 s (limit 15 s). docs/TODO.md holds the figures. A count that a candidate explains
// exactly (KNOWN) stays failed with `known` and leaves the exit code alone; where it no longer happens the line fails
// as gone (--recording-fault known-gone shows it).
//
// Planted faults: --plant leak (a JSR223 Listener in the run with LID that keeps 2 KB of every sample) and --plant
// burn (one that spins 1 ms of processor on every sample) are real faults in a real run: the checks they reach must
// fail. --recording-fault moves one figure of a judged folder past its check's limit (all: each in turn); each must
// turn its checks red, and the script says which went red.
//
// Every JVM: -Duser.timezone=UTC, -Jjmeterengine.nongui.port=0, JMeter's own default heap and collector (bin/jmeter's
// HEAP and GC_ALGO). The dashboard binds 127.0.0.1 on a free port from L14_BASE_PORT (48400), checked with netstat;
// no browser window opens; no token is written. Nothing is left running: every JMeter this script started has ended,
// or is killed, before it ends.
//
// Writes <out>/results.jsonl (format F3, suite lid, family L14, the summary last), <out>/figures.json, and a folder a
// run (obs.json, plan.jmx, results.jtl, jmeter.log, gc.log, cost.ndjson, livesets.ndjson, host.ndjson, sse.ndjson,
// browser.ndjson, report.md of the harness). Exit 0 when every check passed or failed only as a known difference, 1 on
// another failure or a checker error, 2 when an input is unusable.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { jmeterHome, javaExe, tcpOpen } from './l8-settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const PLAN_DIR = path.join(PROJECT, 'test-plans', 'perf');
const PERF = path.join(PROJECT, 'scripts', 'perf');
const PROBE_GROOVY = path.join(HERE, 'l14-cost-probe.groovy');

const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const has = (name) => argv.includes(name);
const usage = 'usage: node scripts/suite/l14-cost.mjs [--case fixed|long] [--out <dir>] [--jar <file>] [--home-lid <dir> --home-plain <dir>] [--pairs N] [--duration S] [--rate R] [--threads N] [--labels N] [--plant leak|burn] [--no-browser] [--mission <id>] [--version <text>] [--scope <text>] | --judge <dir> [--recording-fault <name>|all]';
const judgeDir = opt('--judge', null);
const caseName = opt('--case', 'fixed');
if (!['fixed', 'long'].includes(caseName)) { console.error(usage); process.exit(2); }
const plant = opt('--plant', null);
if (plant && !['leak', 'burn'].includes(plant)) { console.error(usage); process.exit(2); }
const recordingFault = opt('--recording-fault', null);
const outDir = path.resolve(opt('--out', judgeDir || path.join(PROJECT, 'test-results', 'l14-cost')));
const mission = opt('--mission', null);
const version = opt('--version', null);
const BASE_PORT = Number(process.env.L14_BASE_PORT || 48400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- the cases ---------------------------------------------------------------------------------
// The harness's steady profile (run-scenario.sh): 30 names, lognormal response times around 50 ms, 2 % errors of 4
// kinds, 5 threads of a 3-step transaction. At its smoke rate, 200 a second, which needs 60 threads (threads >= rate
// x ~0.3 s, the harness's pacing rule).
const CASES = {
  fixed: { duration: 300, threads: 60, ramp: 5, rate: 200, labels: 30, pairs: 3, linger: 30, reloadAt: 0, together: false,
    histoAt: (d) => [60, d - 10] },
  long: { duration: 4200, threads: 60, ramp: 5, rate: 200, labels: 100, pairs: 1, linger: 60, reloadAt: 4080, together: true,
    histoAt: (d) => { const a = []; for (let s = 300; s < d - 30; s += 300) a.push(s); a.push(d - 15); return a; } },
};
// The working answers (M-LID-COST-01, 2026-12-23): see the header.
const LIMITS = {
  loadShare: 0.02,          // 002: each run's paced samples within 2 % of rate x (duration - ramp / 2)
  throughputShare: 0.01,    // 003: top-level samples and the steady rate with LID within 1 % of the run without
  meanShare: 0.03,          // 004: the paced samples' mean response time within 3 % (sampling noise is ~0.5 %)
  cpuAddedPctOfCore: 5,     // 005: processor added in the steady window, in % of one core
  liveAddedMB: { fixed: 25, long: 60 },   // 006 and 011: live set added (with - without), MB
  flatMB: 3,                // 012: growth of the live set with LID after the live window filled, MB
  slotsTolerance: 3,        // 013: frozen slots against the window's and the minutes' count
  reloadMs: 15000,          // 014: a reload at 68 min shows the data again within this
  endS: 45,                 // 007: JMeter ends within the idle timeout + linger + this after its test
};
const IDLE_TIMEOUT_S = 10;
const LIVE_WINDOW_S = 3600;   // live.dashboard.window.max's default: the live tier keeps 1,800 slots of 2 s
const KNOWN = { catchupPin: 'C-0444' };   // an open connection keeps the slots of its catch-up past the prune

const CHECKS = [
  { n: '001', title: 'LID ran in the run with it and not in the run without it', control: 'recording fault no-lid' },
  { n: '002', title: 'each run generated the planned load', control: 'recording fault load-short' },
  { n: '003', title: 'throughput with LID equals the run without it', control: 'recording fault throughput-down' },
  { n: '004', title: 'response times with LID equal the run without it', control: 'recording fault mean-up' },
  { n: '005', title: 'the processor LID adds', control: 'plant burn; recording fault cpu-up' },
  { n: '006', title: 'the memory LID adds at the end of the run', control: 'plant leak; recording fault live-up' },
  { n: '007', title: "JMeter's health with LID", control: 'recording fault health' },
  { n: '011', title: 'the memory LID holds once its live window is full (60 min)', control: 'recording fault live-up' },
  { n: '012', title: 'the memory LID holds stays flat after its live window filled', control: 'recording fault leak-after-window' },
  { n: '013', title: 'the live tier is pruned to its window and the minute tier holds the run', control: 'recording fault unpruned' },
  { n: '014', title: 'a page reloaded after 68 minutes shows the data again', control: 'recording fault reload-slow' },
];
const RECORDING_FAULTS = {
  'no-lid': ['001'], 'load-short': ['002'], 'throughput-down': ['003'], 'mean-up': ['004'], 'cpu-up': ['005'],
  'live-up': ['006', '011'], health: ['007'], 'leak-after-window': ['012'], unpruned: ['013'], 'reload-slow': ['014'], 'known-gone': ['013'],
};

// --- small tools ---------------------------------------------------------------------------------
const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean); } catch { return []; } };
const readJsonLines = (f) => readLines(f).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const MB = 1024 * 1024;

function python() {
  for (const p of ['python3', 'python']) { const r = spawnSync(p, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', windowsHide: true }); if (r.status === 0 && r.stdout.trim() === '3') return p; }
  return null;
}

// A CSV line of JMeter's results file, quotes respected.
function csvSplit(line) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}

// --- the plan --------------------------------------------------------------------------------------
// As run-scenario.sh: the five JSR223 elements get their Groovy inline; the run without LID loses the listener block.
// A planted fault is a JSR223 Listener at the plan's top, in the run with LID only.
const PLANTS = {
  leak: "def l = props.get('l14.leak'); if (l == null) { l = java.util.Collections.synchronizedList(new ArrayList()); props.put('l14.leak', l) }; l.add(new byte[2048])",
  burn: 'long until = System.nanoTime() + 1000000L; long x = 0; while (System.nanoTime() < until) { x++ }; vars.put("l14.burn", String.valueOf(x & 1))',
};
function preparePlan(plugin, plantName) {
  let src = fs.readFileSync(path.join(PLAN_DIR, 'perf-harness.jmx'), 'utf8');
  let n = 0;
  src = src.replace(/<stringProp name="filename">\$\{__P\(perf\.dir,[^}]*\}\/([\w.-]+\.groovy)<\/stringProp>(\s*<stringProp name="parameters">[^<]*<\/stringProp>\s*)<stringProp name="script"><\/stringProp>/g,
    (m, file, params) => { n++; return '<stringProp name="filename"></stringProp>' + params + '<stringProp name="script">' + xmlEscape(fs.readFileSync(path.join(PLAN_DIR, file), 'utf8')) + '</stringProp>'; });
  if (n !== 5) throw new Error(`expected 5 JSR223 elements to inline, found ${n}`);
  if (!plugin) {
    let k = 0;
    src = src.replace(/\s*<com\.jmeterinsight\.livedashboard\.plugin\.LiveDashboardListener\b[\s\S]*?<\/com\.jmeterinsight\.livedashboard\.plugin\.LiveDashboardListener>\s*<hashTree\/>/, () => { k++; return ''; });
    if (k !== 1) throw new Error('listener block not found');
  }
  if (plugin && plantName) {
    const el = `<JSR223Listener guiclass="TestBeanGUI" testclass="JSR223Listener" testname="L14 planted fault ${plantName}"><stringProp name="scriptLanguage">groovy</stringProp><stringProp name="filename"></stringProp><stringProp name="parameters"></stringProp><stringProp name="cacheKey">true</stringProp><stringProp name="script">${xmlEscape(PLANTS[plantName])}</stringProp></JSR223Listener><hashTree/>\n      `;
    const at = src.indexOf('<ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="load">');
    if (at < 0) throw new Error('thread group "load" not found');
    src = src.slice(0, at) + el + src.slice(at);
  }
  return src;
}

// --- JMeter homes --------------------------------------------------------------------------------
// --home-lid and --home-plain name two prepared copies; otherwise --jar (or the LID jar in JMeter's lib/ext) goes into
// a copy of JMeter's bin and lib under <out>/jmeter-lid, and <out>/jmeter-plain is the same copy with no LID jar.
function homes() {
  const hl = opt('--home-lid', null); const hp = opt('--home-plain', null);
  const ok = (d) => d && fs.existsSync(path.join(d, 'bin', 'ApacheJMeter.jar'));
  const lidJars = (d) => fs.readdirSync(path.join(d, 'lib', 'ext')).filter((x) => /^jmeter-live-dashboard-.*\.jar$/.test(x));
  if (hl || hp) {
    if (!ok(hl) || !ok(hp)) { console.error('l14: --home-lid and --home-plain must both name a JMeter'); process.exit(2); }
    if (lidJars(hl).length !== 1 || lidJars(hp).length !== 0) { console.error('l14: --home-lid needs exactly one LID jar in lib/ext, --home-plain none'); process.exit(2); }
    return { lid: path.resolve(hl), plain: path.resolve(hp), jar: path.join(hl, 'lib', 'ext', lidJars(hl)[0]) };
  }
  const home = jmeterHome();
  const jar = path.resolve(opt('--jar', path.join(home, 'lib', 'ext', lidJars(home)[0] || 'none.jar')));
  if (!fs.existsSync(jar)) { console.error(`l14: no LID jar at ${jar}`); process.exit(2); }
  const make = (dest, withJar) => {
    fs.rmSync(dest, { recursive: true, force: true });
    for (const d of ['bin', 'lib']) fs.cpSync(path.join(home, d), path.join(dest, d), { recursive: true });
    for (const x of lidJars(dest)) fs.rmSync(path.join(dest, 'lib', 'ext', x));
    if (withJar) fs.copyFileSync(jar, path.join(dest, 'lib', 'ext', path.basename(jar)));
    return dest;
  };
  return { lid: make(path.join(outDir, 'jmeter-lid'), true), plain: make(path.join(outDir, 'jmeter-plain'), false), jar };
}

// bin/jmeter(.bat)'s own options for Java 9 and later, its HEAP and GC_ALGO: JMeter as a user who changed nothing runs it.
const JAVA9 = ['java.desktop/sun.awt', 'java.desktop/sun.swing', 'java.desktop/javax.swing.text.html', 'java.desktop/java.awt', 'java.desktop/java.awt.font',
  'java.base/java.lang', 'java.base/java.lang.invoke', 'java.base/java.lang.reflect', 'java.base/java.util', 'java.base/java.text', 'java.desktop/sun.awt.shell'].flatMap((m) => ['--add-opens', `${m}=ALL-UNNAMED`]);
const JMETER_JVM = ['-XX:+HeapDumpOnOutOfMemoryError', '-Xms1g', '-Xmx1g', '-XX:MaxMetaspaceSize=256m', '-XX:+UseG1GC', '-XX:MaxGCPauseMillis=100', '-XX:G1ReservePercent=20',
  '-Djava.security.egd=file:/dev/urandom', '-Duser.language=en', '-Duser.region=EN'];

// --- the host --------------------------------------------------------------------------------------
function cpuTimes() { return os.cpus().map((c) => c.times).reduce((a, t) => { const busy = t.user + t.nice + t.sys + t.irq; a.busy += busy; a.all += busy + t.idle; return a; }, { busy: 0, all: 0 }); }
async function hostBusyPct(ms = 3000) { const a = cpuTimes(); await sleep(ms); const b = cpuTimes(); return round(100 * (b.busy - a.busy) / Math.max(1, b.all - a.all), 1); }
// Only the test beds' and the perf hubs' containers are named.
function dockerStats() {
  const r = spawnSync('docker', ['stats', '--no-stream', '--format', '{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
  if (r.status !== 0) return { error: 'docker stats did not answer' };
  return Object.fromEntries((r.stdout || '').split(/\r?\n/).filter((l) => /^(petstorems-control-plane|tails-control-plane|perfhub-)/.test(l)).map((l) => { const [n, c, m] = l.split('|'); return [n, { cpu: c, mem: m }]; }));
}
async function hostNote() { return { at: new Date().toISOString(), hostBusyPct: await hostBusyPct(), containers: dockerStats() }; }
function startHostSampler(file, everyMs = 10000) {
  let last = cpuTimes();
  const t = setInterval(() => { const now = cpuTimes(); fs.appendFileSync(file, JSON.stringify({ t: Date.now(), busyPct: round(100 * (now.busy - last.busy) / Math.max(1, now.all - last.all), 1) }) + '\n'); last = now; }, everyMs);
  return () => clearInterval(t);
}
function listeners(port) {
  const win = process.platform === 'win32';
  const r = spawnSync('netstat', win ? ['-ano'] : ['-an'], { encoding: 'utf8', windowsHide: true });
  return [...new Set((r.stdout || '').split(/\r?\n/).filter((l) => /LISTEN/i.test(l) && /tcp/i.test(l)).map((l) => l.trim().split(/\s+/)[win ? 1 : 3]).filter((a) => a && new RegExp(`[:.]${port}$`).test(a)))];
}
async function freePort(from) { for (let p = from; p < from + 200; p++) if (!(await tcpOpen('127.0.0.1', p, 150)) && listeners(p).length === 0) return p; throw new Error('no free port'); }

// The live set: one class histogram (one full collection) of the JVM, as heap-histo.sh takes it.
function histogram(java, pid) {
  const jcmd = path.join(path.dirname(java), process.platform === 'win32' ? 'jcmd.exe' : 'jcmd');
  const t = Date.now();
  const r = spawnSync(jcmd, [String(pid), 'GC.class_histogram'], { encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 1 << 26 });
  const lines = (r.stdout || '').split(/\r?\n/);
  const rows = []; let total = null;
  for (const l of lines) {
    const m = /^\s*\d+:\s+(\d+)\s+(\d+)\s+(\S+)/.exec(l); if (m) { rows.push({ n: Number(m[1]), bytes: Number(m[2]), cls: m[3] }); continue; }
    const tm = /^Total\s+(\d+)\s+(\d+)/.exec(l.trim()); if (tm) total = { instances: Number(tm[1]), bytes: Number(tm[2]) };
  }
  const plugin = rows.filter((x) => x.cls.startsWith('com.jmeterinsight.'));
  const frozen = rows.find((x) => x.cls === 'com.jmeterinsight.livedashboard.engine.FrozenBucket');
  return { t, ms: Date.now() - t, ok: r.status === 0 && total != null, totalBytes: total ? total.bytes : null, instances: total ? total.instances : null,
    pluginShallowBytes: plugin.reduce((a, x) => a + x.bytes, 0), frozenBuckets: frozen ? frozen.n : 0,
    top: rows.slice(0, 12).map((x) => `${x.n} ${x.bytes} ${x.cls}`), pluginClasses: plugin.map((x) => `${x.n} ${x.bytes} ${x.cls}`) };
}
function processMemory(pid) {
  if (process.platform === 'win32') {
    const r = spawnSync('powershell', ['-NoProfile', '-Command', `$p = Get-Process -Id ${pid}; "$($p.WorkingSet64) $($p.PrivateMemorySize64)"`], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const [ws, priv] = (r.stdout || '').trim().split(/\s+/).map(Number); return { workingSet: ws || null, privateBytes: priv || null };
  }
  const r = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' });
  return { workingSet: Number((r.stdout || '').trim()) * 1024 || null, privateBytes: null };
}

// --- one run -----------------------------------------------------------------------------------------
function knobs(c) {
  return { threads: c.threads, ramp: c.ramp, rate: c.rate, labels: c.labels, rt_base_ms: 50, error_pct: 2, error_kinds: 4, tx_threads: 5, duration: c.duration };
}
async function startRun(dir, { plugin, home, java, c, port, browser, plantName }) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plan.jmx'), preparePlan(plugin, plantName));
  const J = { ...knobs(c), 'jmeterengine.nongui.port': 0, 'jsr223.init.file': PROBE_GROOVY, 'l14.probe.file': path.join(dir, 'cost.ndjson'), 'l14.probe.ms': 5000 };
  if (plugin) Object.assign(J, { 'live.dashboard.port': port, 'live.dashboard.bind': '127.0.0.1', 'live.dashboard.open.browser': 'false', 'live.dashboard.idle.timeout': IDLE_TIMEOUT_S });
  const args = [...JAVA9, ...JMETER_JVM, '-Duser.timezone=UTC', '-Xlog:gc:file=gc.log:utctime,uptimemillis', '-jar', path.join(home, 'bin', 'ApacheJMeter.jar'),
    '-n', '-t', 'plan.jmx', '-l', 'results.jtl', '-j', 'jmeter.log', ...Object.entries(J).map(([k, v]) => `-J${k}=${v}`)];
  const obs = { plugin, port: plugin ? port : null, browser: plugin && browser, plant: plugin ? plantName || null : null, home: path.basename(home), case: c.name,
    duration: c.duration, rate: c.rate, threads: c.threads, labels: c.labels, ramp: c.ramp, linger: c.linger, reloadAt: c.reloadAt, args: args.slice(args.indexOf('-n')),
    hostBefore: await hostNote(), spawnAt: Date.now(), livesets: [], procMem: [] };
  const child = spawn(java, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  obs.pid = child.pid;
  let out = '';
  child.stdout.on('data', (d) => { out += d; const m = /Starting standalone test @ .*\((\d{12,})\)/.exec(out); if (m && !obs.testStart) obs.testStart = Number(m[1]); const e = /Tidying up \.\.\.\s+@ .*\((\d{12,})\)/.exec(out); if (e && !obs.testEnd) obs.testEnd = Number(e[1]); });
  child.stderr.on('data', (d) => { out += d; });
  const exitP = new Promise((res) => child.on('exit', (code, sig) => { obs.exitCode = code; obs.signal = sig; obs.exitAt = Date.now(); res(); }));
  const rec = { dir, obs, child, exitP, java, out: () => out, readers: [] };
  rec.stopHost = startHostSampler(path.join(dir, 'host.ndjson'));
  return rec;
}
async function attachReaders(rec, c) {
  const { obs, dir } = rec;
  if (!obs.plugin) return;
  const t0 = Date.now();
  while (obs.exitAt == null && Date.now() - t0 < 90000) { if (await tcpOpen('127.0.0.1', obs.port, 150)) break; await sleep(200); }
  obs.portOpenAt = Date.now(); obs.listeners = listeners(obs.port);
  const probe = spawn(process.execPath, [path.join(PERF, 'sse-probe.mjs'), `http://127.0.0.1:${obs.port}`, dir, String(c.linger), '60'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  rec.readers.push(new Promise((res) => probe.on('exit', res)));
  if (obs.browser) {
    const bw = spawn(process.execPath, [path.join(PERF, 'browser-watch.mjs'), `http://127.0.0.1:${obs.port}/`, dir, '30', String(c.duration >= 3600 ? 600 : 120), String(c.linger), String(c.reloadAt)],
      { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let bo = ''; bw.stdout.on('data', (d) => { bo += d; }); bw.stderr.on('data', (d) => { bo += d; });
    rec.readers.push(new Promise((res) => bw.on('exit', (code) => { fs.writeFileSync(path.join(dir, 'browser.out'), bo); obs.browserExit = code; res(); })));
  }
}
async function waitStart(rec, ms = 90000) { const t0 = Date.now(); while (!rec.obs.testStart && rec.obs.exitAt == null && Date.now() - t0 < ms) await sleep(100); return rec.obs.testStart; }
function takeHistogram(rec, offsetS) {
  if (rec.obs.exitAt != null) return;
  const h = histogram(rec.java, rec.obs.pid); h.offsetS = offsetS; h.atS = round((h.t - rec.obs.testStart) / 1000, 1);
  rec.obs.livesets.push(h); fs.appendFileSync(path.join(rec.dir, 'livesets.ndjson'), JSON.stringify(h) + '\n');
  const pm = processMemory(rec.obs.pid); pm.offsetS = offsetS; rec.obs.procMem.push(pm);
}
async function finishRun(rec, c) {
  const { obs, dir } = rec;
  const limit = (obs.testStart || obs.spawnAt) + (c.duration + c.linger + IDLE_TIMEOUT_S + 240) * 1000;
  while (obs.exitAt == null && Date.now() < limit) await sleep(500);
  if (obs.exitAt == null) { obs.killedAtLimit = true; rec.child.kill('SIGKILL'); await Promise.race([rec.exitP, sleep(10000)]); }
  await Promise.race([Promise.all(rec.readers), sleep(60000)]);
  rec.stopHost();
  obs.hostAfter = await hostNote();
  fs.writeFileSync(path.join(dir, 'jmeter.out'), rec.out().replace(/([?&]token=)[^\s&"]+/g, '$1<redacted>'));
  fs.writeFileSync(path.join(dir, 'obs.json'), JSON.stringify(obs, null, 1));
  // The harness's files for compare.py: stats.txt as its docker stats line (time|CPU %|memory), scenario.json, JMeter's
  // own Aggregate Report numbers over the results file.
  const probe = readJsonLines(path.join(dir, 'cost.ndjson'));
  const stats = [];
  for (let i = 1; i < probe.length; i++) { const a = probe[i - 1], b = probe[i]; stats.push(`${b.t}|${round(100 * (b.cpuNs - a.cpuNs) / 1e6 / Math.max(1, b.t - a.t), 2)}%|${round(b.heapUsed / MB, 1)}MiB / ${round(b.heapCommitted / MB, 1)}MiB`); }
  fs.writeFileSync(path.join(dir, 'stats.txt'), stats.join('\n') + '\n');
  const git = spawnSync('git', ['-C', PROJECT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify({ name: path.basename(dir), what: `L14 ${c.name}: ${c.labels} samplers at ${c.rate}/s, ${obs.plugin ? 'with' : 'without'} LID`,
    duration: c.duration, plugin: obs.plugin ? 1 : 0, browser: obs.browser ? 1 : 0, reloadAt: c.reloadAt, linger: c.linger,
    jargs: Object.entries(knobs(c)).map(([k, v]) => `-J${k}=${v}`).join(' '), started: new Date(obs.testStart || obs.spawnAt).toISOString(),
    jar: obs.plugin ? 'jmeter-live-dashboard (lib/ext of ' + obs.home + ')' : 'none', gitSha: (git.stdout || '').trim() || 'unknown' }));
  if (obs.plugin) {
    const cp = [path.join(rec.home, 'lib', '*'), path.join(rec.home, 'lib', 'ext', '*')].join(path.delimiter);
    const ag = spawnSync(rec.java, ['-Duser.timezone=UTC', '-cp', cp, 'groovy.ui.GroovyMain', path.join(PERF, 'jmeter-aggregate.groovy'), path.join(dir, 'results.jtl'), '^tx-step-'], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26, env: { ...process.env, JMETER_HOME: rec.home } });
    fs.writeFileSync(path.join(dir, 'jmeter-aggregate.json'), ag.stdout || ''); if (ag.status !== 0) fs.writeFileSync(path.join(dir, 'jmeter-aggregate.err'), ag.stderr || '');
    const py = python();
    if (py) { const cmp = spawnSync(py, [path.join(PERF, 'compare.py'), dir], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 }); obs.compareExit = cmp.status; fs.writeFileSync(path.join(dir, 'compare.out'), (cmp.stdout || '') + (cmp.stderr || '')); }
    fs.writeFileSync(path.join(dir, 'obs.json'), JSON.stringify(obs, null, 1));
  }
  console.log(`[l14] ${path.basename(dir)}: JMeter exit ${obs.exitCode}${obs.killedAtLimit ? ' (killed at the limit)' : ''}, ${obs.livesets.length} histograms${obs.plugin ? `, compare.py exit ${obs.compareExit}` : ''}`);
}
async function runTogether(specs, c) {
  const recs = [];
  for (const s of specs) { const r = await startRun(s.dir, s); r.home = s.home; recs.push(r); }
  await Promise.all(recs.map((r) => attachReaders(r, c)));
  for (const r of recs) await waitStart(r);
  const at = [...new Set(c.histoAt(c.duration))].filter((x) => x > 0 && x < c.duration).sort((x, y) => x - y);
  for (const off of at) {
    for (const r of recs) { const due = r.obs.testStart + off * 1000; while (Date.now() < due && r.obs.exitAt == null) await sleep(Math.min(1000, Math.max(10, due - Date.now()))); takeHistogram(r, off); }
  }
  for (const r of recs) await finishRun(r, c);
}

async function runCase() {
  const base = CASES[caseName];
  const c = { ...base, name: caseName };
  for (const k of ['duration', 'rate', 'threads', 'labels', 'pairs']) if (opt('--' + k, null) != null) c[k] = Number(opt('--' + k));
  if (opt('--duration', null) != null && caseName === 'long') c.reloadAt = Math.max(0, c.duration - 120);
  const browser = !has('--no-browser');
  const h = homes(); const java = javaExe();
  fs.mkdirSync(outDir, { recursive: true });
  const meta = { case: caseName, startedAt: new Date().toISOString(), plant, browser, c: { ...c, histoAt: c.histoAt(c.duration) }, jar: path.basename(h.jar),
    jarSha256: crypto.createHash('sha256').update(fs.readFileSync(h.jar)).digest('hex'), java: spawnSync(java, ['-version'], { encoding: 'utf8' }).stderr.split(/\r?\n/)[0],
    cpu: os.cpus()[0] && os.cpus()[0].model, logicalCpus: os.cpus().length, platform: `${os.type()} ${os.release()}`, memGB: round(os.totalmem() / 1024 ** 3, 1) };
  fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 1));
  console.log(`[l14] case ${caseName}: ${c.labels} samplers at ${c.rate}/s for ${c.duration} s, jar ${meta.jar} (sha256 ${meta.jarSha256.slice(0, 12)})${plant ? ', planted fault ' + plant : ''}`);
  let port = await freePort(BASE_PORT);
  if (c.together) {
    await runTogether([{ dir: path.join(outDir, caseName, 'p1-with'), plugin: true, home: h.lid, java, c, port, browser, plantName: plant },
      { dir: path.join(outDir, caseName, 'p1-without'), plugin: false, home: h.plain, java, c, port: null, browser: false }], c);
  } else {
    for (let p = 1; p <= c.pairs; p++) {
      const order = p % 2 === 1 ? [true, false] : [false, true];
      for (const plugin of order) {
        port = plugin ? await freePort(port) : port;
        await runTogether([{ dir: path.join(outDir, caseName, `p${p}-${plugin ? 'with' : 'without'}`), plugin, home: plugin ? h.lid : h.plain, java, c, port, browser, plantName: plant }], c);
        if (plugin) port++;
      }
    }
  }
  meta.endedAt = new Date().toISOString(); fs.writeFileSync(path.join(outDir, 'meta.json'), JSON.stringify(meta, null, 1));
}

// --- the figures of one run, from its folder only -------------------------------------------------------
function figuresOf(dir) {
  const obs = readJson(path.join(dir, 'obs.json'));
  if (!obs) return null;
  const f = { dir: path.basename(dir), plugin: obs.plugin, case: obs.case, duration: obs.duration, rate: obs.rate, ramp: obs.ramp, labels: obs.labels, plant: obs.plant };
  const t0 = obs.testStart; const tEnd = obs.testEnd || (t0 + obs.duration * 1000);
  f.testStart = t0; f.testEnd = tEnd;
  // The results file: top-level rows (not the transaction's steps), the paced ones (req-*), their end times.
  const lines = readLines(path.join(dir, 'results.jtl'));
  const head = lines.length ? csvSplit(lines[0]) : [];
  const ix = (n) => head.indexOf(n);
  let top = 0, paced = 0, pacedSum = 0, errors = 0, steady = 0;
  const ws = t0 + 65000, we = tEnd - 15000;
  for (const l of lines.slice(1)) {
    const r = csvSplit(l); const label = r[ix('label')];
    if (/^tx-step-/.test(label)) continue;
    top++;
    const end = Number(r[ix('timeStamp')]) + Number(r[ix('elapsed')]);
    if (end >= ws && end < we) steady++;
    if (r[ix('success')] !== 'true') errors++;
    if (/^req-/.test(label)) { paced++; pacedSum += Number(r[ix('elapsed')]); }
  }
  Object.assign(f, { jtlRows: Math.max(0, lines.length - 1), topLevel: top, paced, pacedMeanMs: paced ? round(pacedSum / paced, 3) : null, errors,
    steadyRate: round(steady / ((we - ws) / 1000), 3), steadyWindowS: round((we - ws) / 1000, 1), plannedPaced: obs.rate * (obs.duration - obs.ramp / 2) });
  // The processor and heap, from the probe inside the JVM.
  const p = readJsonLines(path.join(dir, 'cost.ndjson')).filter((x) => !x.final);
  const at = (t, after) => (after ? p.find((x) => x.t >= t) : [...p].reverse().find((x) => x.t <= t));
  const cpu = (a, b) => (a && b && b.t > a.t ? round(100 * (b.cpuNs - a.cpuNs) / 1e6 / (b.t - a.t), 3) : null);
  const s0 = at(ws, true), s1 = at(we, false), w0 = at(t0, true), w1 = at(tEnd, false);
  f.cpuSteadyPctOfCore = cpu(s0, s1); f.cpuTestPctOfCore = cpu(w0, w1);
  f.cpuTestSeconds = w0 && w1 ? round((w1.cpuNs - w0.cpuNs) / 1e9, 2) : null;
  const final = readJsonLines(path.join(dir, 'cost.ndjson')).find((x) => x.final);
  f.cpuProcessSeconds = final ? round(final.cpuNs / 1e9, 2) : (p.length ? round(p[p.length - 1].cpuNs / 1e9, 2) : null);
  const during = p.filter((x) => x.t >= t0 && x.t <= tEnd);
  f.heapUsedMaxMB = during.length ? round(Math.max(...during.map((x) => x.heapUsed)) / MB, 1) : null;
  f.threadsMax = during.length ? Math.max(...during.map((x) => x.threads)) : null;
  f.gcCountTest = w0 && w1 ? w1.gcCount - w0.gcCount : null; f.gcMsTest = w0 && w1 ? w1.gcMs - w0.gcMs : null;
  f.probeLines = p.length;
  // The live set at each histogram.
  f.livesets = (obs.livesets || []).filter((h) => h.ok).map((h) => ({ offsetS: h.offsetS, atS: h.atS, liveMB: round(h.totalBytes / MB, 2), pluginShallowMB: round(h.pluginShallowBytes / MB, 3), frozenBuckets: h.frozenBuckets, ms: h.ms }));
  f.histogramsFailed = (obs.livesets || []).filter((h) => !h.ok).length;
  f.procMem = obs.procMem || [];
  // The GC log: collections the JVM chose to make in full. A histogram's own is "Heap Inspection Initiated GC";
  // JMeter itself calls System.gc() once as its engine starts, with LID and without it.
  const gc = readLines(path.join(dir, 'gc.log'));
  f.fullGcs = gc.filter((l) => /Pause Full/.test(l) && !/Heap Inspection|System\.gc\(\)/.test(l)).length;
  f.explicitGcs = gc.filter((l) => /Pause Full \(System\.gc\(\)\)/.test(l)).length;
  f.youngPauses = gc.filter((l) => /Pause Young/.test(l)).length;
  // JMeter's log: errors that end runs, and LID's own start line.
  const log = readLines(path.join(dir, 'jmeter.log'));
  f.oomLines = log.filter((l) => /OutOfMemoryError/.test(l)).length;
  f.lidStartLine = log.some((l) => /Live Dashboard [\d.]+ started: http:\/\/127\.0\.0\.1:/.test(l));
  f.lidLogLines = log.filter((l) => /com\.jmeterinsight|Live Dashboard|Live Insight Dashboard/.test(l)).length;
  const summ = log.map((l) => /summary =\s+(\d+) in ([\d:]+) =\s+([\d.]+)\/s Avg:\s+(\d+)/.exec(l)).filter(Boolean).pop();
  f.summariser = summ ? { samples: Number(summ[1]), rate: Number(summ[3]), avg: Number(summ[4]) } : null;
  // The stream the recorder received, and the page.
  const sse = readJsonLines(path.join(dir, 'sse.ndjson'));
  f.updates = sse.filter((e) => e.ev && !e.ev.startsWith('_') && e.ev !== 'catchup' && e.phase !== 'late').length;
  const br = readJsonLines(path.join(dir, 'browser.ndjson'));
  const reload = br.find((e) => e.kind === 'reload');
  f.reload = reload ? { ms: reload.ms, points: reload.points, startedS: round((reload.t - reload.ms - f.testStart) / 1000, 1) } : null;
  f.pageErrors = br.filter((e) => e.kind === 'pageerror' || e.kind === 'console-error').length;
  const bs = br.filter((e) => e.kind === 'sample' && e.heapUsed);
  f.pageHeapMaxMB = bs.length ? round(Math.max(...bs.map((e) => e.heapUsed)) / 1e6, 1) : null;
  const catchups = sse.filter((e) => e.ev === 'catchup');
  f.catchupBytes = catchups.length ? catchups[catchups.length - 1].size : null;
  // The host while it ran, and the JVM's end.
  const host = readJsonLines(path.join(dir, 'host.ndjson')).filter((x) => x.t >= t0 && x.t <= tEnd).map((x) => x.busyPct);
  f.hostBusyPct = host.length ? { min: Math.min(...host), mean: round(host.reduce((a, b) => a + b, 0) / host.length, 1), max: Math.max(...host) } : null;
  f.hostBefore = obs.hostBefore; f.hostAfter = obs.hostAfter;
  Object.assign(f, { exitCode: obs.exitCode, killed: !!obs.killedAtLimit, endAfterTestS: obs.exitAt && tEnd ? round((obs.exitAt - tEnd) / 1000, 1) : null, listeners: obs.listeners || null,
    compareExit: obs.compareExit ?? null, linger: obs.linger });
  return f;
}

// --- the checks -------------------------------------------------------------------------------------
const ORACLE = 'the run without LID: the same plan minus the listener, in the same JMeter with no LID jar';
function judgePair(w, o, pairName, lines) {
  const id = (n) => `LID-L14-${n}`;
  const add = (n, where, expected, actual, ok, note = '', evidence = null, known = null) => lines.push({ type: 'check', suite: 'lid', checkId: id(n), family: 'L14', scenario: pairName, ledgerId: null, runId: w ? w.dir : null, hub: null,
    where, expected: String(expected), actual: String(actual), status: ok === null ? 'checker-error' : ok ? 'pass' : 'fail', oracle: ORACLE, evidence, note, ...(known ? { known } : {}) });
  if (!w || !o) { add('001', `${pairName}: both runs`, 'a run with LID and one without', `${w ? 'with' : 'no with'}, ${o ? 'without' : 'no without'}`, null); return; }
  const cname = w.case;
  // 001
  const ran = w.lidStartLine && w.updates >= 0.8 * (w.duration / 2) && (w.listeners || []).every((a) => /^127\.0\.0\.1[:.]/.test(a)) && (w.listeners || []).length > 0;
  const absent = !o.lidStartLine && o.lidLogLines === 0;
  add('001', `${pairName}: LID's start line, its updates, its address; the run without: no LID line`, `with: start line, >= ${Math.ceil(0.8 * w.duration / 2)} updates, 127.0.0.1 only; without: none`,
    `with: start line ${w.lidStartLine}, ${w.updates} updates, listens ${JSON.stringify(w.listeners)}; without: ${o.lidLogLines} LID lines`, ran && absent);
  // 002
  for (const r of [w, o]) {
    const share = r.paced / r.plannedPaced - 1;
    add('002', `${pairName}: ${r.plugin ? 'with' : 'without'} LID, paced samples (req-*) in results.jtl`, `${r.plannedPaced} +- ${LIMITS.loadShare * 100} %`, `${r.paced} (${round(share * 100, 2)} %)`, Math.abs(share) <= LIMITS.loadShare);
  }
  // 003
  const dTop = w.topLevel / o.topLevel - 1; const dRate = w.steadyRate / o.steadyRate - 1;
  add('003', `${pairName}: top-level samples and the steady rate (65 s after the start to 15 s before the end, between the histograms)`, `with = without +- ${LIMITS.throughputShare * 100} %`,
    `${w.topLevel} vs ${o.topLevel} (${round(dTop * 100, 3)} %); ${w.steadyRate}/s vs ${o.steadyRate}/s (${round(dRate * 100, 3)} %)`, Math.abs(dTop) <= LIMITS.throughputShare && Math.abs(dRate) <= LIMITS.throughputShare);
  // 004
  const dMean = w.pacedMeanMs / o.pacedMeanMs - 1;
  add('004', `${pairName}: mean response time of the paced samples`, `with = without +- ${LIMITS.meanShare * 100} %`, `${w.pacedMeanMs} ms vs ${o.pacedMeanMs} ms (${round(dMean * 100, 2)} %)`, Math.abs(dMean) <= LIMITS.meanShare);
  // 005
  const added = w.cpuSteadyPctOfCore != null && o.cpuSteadyPctOfCore != null ? round(w.cpuSteadyPctOfCore - o.cpuSteadyPctOfCore, 3) : null;
  add('005', `${pairName}: JMeter's processor in the steady window, % of one core`, `added <= ${LIMITS.cpuAddedPctOfCore}`,
    added == null ? 'no probe lines' : `${w.cpuSteadyPctOfCore} with, ${o.cpuSteadyPctOfCore} without: added ${added}`, added == null ? null : added <= LIMITS.cpuAddedPctOfCore);
  // 006
  const lw = w.livesets[w.livesets.length - 1], lo = o.livesets[o.livesets.length - 1];
  const addedMB = lw && lo ? round(lw.liveMB - lo.liveMB, 2) : null;
  add('006', `${pairName}: live set at the last histogram (${lw ? lw.offsetS : '?'} s), MB`, `added <= ${LIMITS.liveAddedMB[cname]}`,
    addedMB == null ? 'no histogram' : `${lw.liveMB} with (LID's own objects ${lw.pluginShallowMB}), ${lo.liveMB} without: added ${addedMB}`, addedMB == null ? null : addedMB <= LIMITS.liveAddedMB[cname]);
  // 007
  const endLimit = IDLE_TIMEOUT_S + w.linger + LIMITS.endS;
  const healthy = w.oomLines === 0 && w.fullGcs === 0 && w.exitCode === 0 && !w.killed && w.endAfterTestS != null && w.endAfterTestS <= endLimit && w.histogramsFailed === 0;
  add('007', `${pairName}: with LID: OutOfMemoryError lines, full collections JMeter chose, exit, end after the test`, `0, 0, exit 0, ended within ${endLimit} s`,
    `${w.oomLines}, ${w.fullGcs}, exit ${w.exitCode}${w.killed ? ' (killed)' : ''}, ${w.endAfterTestS} s; without: ${o.oomLines}, ${o.fullGcs}, exit ${o.exitCode}`, healthy);
  if (cname !== 'long') return;
  // 011
  const at60w = w.livesets.find((x) => x.offsetS === 3600), at60o = o.livesets.find((x) => x.offsetS === 3600);
  const added60 = at60w && at60o ? round(at60w.liveMB - at60o.liveMB, 2) : null;
  add('011', `${pairName}: live set at 3,600 s, MB`, `added <= ${LIMITS.liveAddedMB.long}`, added60 == null ? 'no histogram at 3,600 s' : `${at60w.liveMB} with, ${at60o.liveMB} without: added ${added60}`,
    added60 == null ? null : added60 <= LIMITS.liveAddedMB.long);
  // 012
  const after = w.livesets.filter((x) => x.offsetS >= 3600);
  const growth = after.length >= 2 ? round(after[after.length - 1].liveMB - after[0].liveMB, 2) : null;
  const ctrl = o.livesets.filter((x) => x.offsetS >= 3600); const ctrlGrowth = ctrl.length >= 2 ? round(ctrl[ctrl.length - 1].liveMB - ctrl[0].liveMB, 2) : null;
  add('012', `${pairName}: growth of the live set with LID from 3,600 s to ${after.length ? after[after.length - 1].offsetS : '?'} s, MB`, `<= ${LIMITS.flatMB} more than the run without`,
    growth == null ? 'fewer than two histograms after 3,600 s' : `${growth} with, ${ctrlGrowth} without`, growth == null || ctrlGrowth == null ? null : growth - ctrlGrowth <= LIMITS.flatMB);
  // 013: frozen slots at the last histogram: the live tier keeps window.max / interval slots, the minute tier every minute
  // of the run so far (the open slots are TimeBuckets, not counted).
  if (lw) {
    const atMs = w.testStart + lw.atS * 1000; const firstMs = w.testStart;
    const liveSlots = Math.min(1800, Math.floor((atMs - firstMs) / 2000)); const minutes = Math.floor(atMs / 60000) - Math.floor(firstMs / 60000);
    const expected = liveSlots + minutes;
    const ok = Math.abs(lw.frozenBuckets - expected) <= LIMITS.slotsTolerance;
    // C-0444, a known difference: a page that connects after the live window filled keeps the slots its catch-up was
    // sent (DashboardServer.handleSseEvents holds the catch-up for as long as the connection is open), so they outlive
    // the prune. What it explains: the catch-up's slots that are older than the window at the histogram. The line still
    // fails, with `known`, and leaves the exit code alone; it fails without `known` where the difference does not explain
    // the count, and fails as gone where the count is the docs' own while the difference says it should not be.
    const conn = w.reload && w.reload.startedS != null ? w.reload.startedS : null;
    const pinned = conn == null ? 0 : Math.min(Math.floor(conn / 2), Math.max(0, Math.floor((lw.atS - LIVE_WINDOW_S - Math.max(0, conn - LIVE_WINDOW_S)) / 2)));
    let known = null; let note = '';
    if (pinned > LIMITS.slotsTolerance) {
      if (!ok && Math.abs(lw.frozenBuckets - (expected + pinned)) <= LIMITS.slotsTolerance) { known = KNOWN.catchupPin; note = `${KNOWN.catchupPin}: the page reloaded at ${conn} s keeps its catch-up's ${pinned} slots older than the window (${expected + pinned} expected with it)`; }
      else if (ok) note = `the known difference ${KNOWN.catchupPin} is gone (${pinned} slots expected beside the window): take it out of the check`;
    }
    add('013', `${pairName}: FrozenBucket objects at ${lw.offsetS} s (class histogram)`, `${liveSlots} live slots + ${minutes} minute slots = ${expected} +- ${LIMITS.slotsTolerance}`, `${lw.frozenBuckets}`,
      ok && pinned <= LIMITS.slotsTolerance, note, null, known);
  }
  // 014
  add('014', `${pairName}: the page reloaded at ${w.reload ? '4,080' : '?'} s: time until its charts hold the data again`, `<= ${LIMITS.reloadMs} ms, points drawn, no page error`,
    w.reload ? `${w.reload.ms} ms, ${w.reload.points} points, ${w.pageErrors} page errors` : 'no reload recorded', w.reload ? w.reload.ms <= LIMITS.reloadMs && w.reload.points > 0 && w.pageErrors === 0 : null);
}

function applyRecordingFault(name, pairs) {
  for (const p of pairs) {
    const w = p.with; if (!w) continue;
    if (name === 'no-lid') { p.with = { ...p.without, dir: w.dir, case: w.case, linger: w.linger }; }
    if (name === 'load-short') { w.paced = Math.round(w.paced * 0.9); }
    if (name === 'throughput-down') { w.topLevel = Math.round(w.topLevel * 0.97); w.steadyRate = round(w.steadyRate * 0.97, 3); }
    if (name === 'mean-up') { w.pacedMeanMs = round(w.pacedMeanMs * 1.1, 3); }
    if (name === 'cpu-up') { w.cpuSteadyPctOfCore = round(w.cpuSteadyPctOfCore + LIMITS.cpuAddedPctOfCore * 2, 3); }
    if (name === 'live-up') { w.livesets = w.livesets.map((x) => ({ ...x, liveMB: round(x.liveMB + LIMITS.liveAddedMB.long * 2, 2) })); }
    if (name === 'health') { w.fullGcs += 1; }
    if (name === 'leak-after-window') { w.livesets = w.livesets.map((x) => ({ ...x, liveMB: x.offsetS > 3600 ? round(x.liveMB + 0.5 * (x.offsetS - 3600) / 60, 2) : x.liveMB })); }
    if (name === 'unpruned') { w.livesets = w.livesets.map((x) => ({ ...x, frozenBuckets: x.frozenBuckets + Math.max(0, Math.floor((x.atS - 3600) / 2)) + 10 })); }
    if (name === 'reload-slow') { if (w.reload) w.reload = { ...w.reload, ms: LIMITS.reloadMs * 2 }; }
    if (name === 'known-gone') {
      // As if C-0444 were fixed: the last histogram holds the docs' count, so the known line must fail as gone.
      const lw = w.livesets[w.livesets.length - 1];
      if (lw && w.reload) { const atMs = w.testStart + lw.atS * 1000; lw.frozenBuckets = Math.min(1800, Math.floor(lw.atS / 2)) + Math.floor(atMs / 60000) - Math.floor(w.testStart / 60000); }
    }
  }
}

// The figures as tables: one row a run, then one a pair (with - without) and the spread over the pairs of a case.
function figuresTable(meta, figures, pairs) {
  const fmt = (x) => (x == null ? '-' : typeof x === 'number' ? String(x) : x);
  const beds = (h) => (h && h.containers ? Object.entries(h.containers).filter(([n]) => /control-plane/.test(n)).map(([n, v]) => `${n.replace('-control-plane', '')} ${v.cpu}`).join(', ') : '-');
  const L = [`# L14 figures: ${meta.case || ''}`, '', `${meta.platform || ''}; ${meta.cpu || ''}, ${meta.logicalCpus || '?'} logical processors, ${meta.memGB || '?'} GB; ${meta.java || ''}; JMeter 5.6.3; ${meta.jar || ''} (sha256 ${(meta.jarSha256 || '').slice(0, 12)})`, '',
    '| Run | LID | Top-level samples | Paced | Steady rate /s | Paced mean ms | Processor, steady, % of one core | Processor in the test, s | Live set at the last histogram, MB | LID objects (shallow), MB | Frozen slots | Heap used max, MB | Full GCs (JVM) | Host busy % (min, mean, max) | Beds before; after |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const [k, f] of Object.entries(figures)) {
    if (!f) continue;
    const l = f.livesets[f.livesets.length - 1] || {};
    L.push(`| ${k} | ${f.plugin ? 'with' : 'without'} | ${f.topLevel} | ${f.paced} | ${f.steadyRate} | ${f.pacedMeanMs} | ${fmt(f.cpuSteadyPctOfCore)} | ${fmt(f.cpuTestSeconds)} | ${fmt(l.liveMB)} | ${fmt(l.pluginShallowMB)} | ${fmt(l.frozenBuckets)} | ${fmt(f.heapUsedMaxMB)} | ${f.fullGcs} | ${f.hostBusyPct ? `${f.hostBusyPct.min}, ${f.hostBusyPct.mean}, ${f.hostBusyPct.max}` : '-'} | ${beds(f.hostBefore)}; ${beds(f.hostAfter)} |`);
  }
  L.push('', '| Pair | Throughput with / without | Paced mean with / without | Processor added, % of one core | Processor with / without | Live set added, MB |', '|---|---|---|---|---|---|');
  const by = {};
  for (const p of pairs) {
    const w = p.with, o = p.without; if (!w || !o) continue;
    const lw = w.livesets[w.livesets.length - 1], lo = o.livesets[o.livesets.length - 1];
    const r = { thr: round(w.topLevel / o.topLevel, 4), mean: round(w.pacedMeanMs / o.pacedMeanMs, 4), cpuAdd: w.cpuSteadyPctOfCore == null || o.cpuSteadyPctOfCore == null ? null : round(w.cpuSteadyPctOfCore - o.cpuSteadyPctOfCore, 3),
      cpuRatio: w.cpuSteadyPctOfCore == null || !o.cpuSteadyPctOfCore ? null : round(w.cpuSteadyPctOfCore / o.cpuSteadyPctOfCore, 3), liveAdd: lw && lo ? round(lw.liveMB - lo.liveMB, 2) : null };
    (by[w.case] = by[w.case] || []).push(r);
    L.push(`| ${p.name} | ${r.thr} | ${r.mean} | ${fmt(r.cpuAdd)} | ${fmt(r.cpuRatio)} | ${fmt(r.liveAdd)} |`);
  }
  for (const [cn, rs] of Object.entries(by)) {
    if (rs.length < 2) continue;
    const span = (k) => { const v = rs.map((r) => r[k]).filter((x) => x != null); return v.length ? `${Math.min(...v)} to ${Math.max(...v)}` : '-'; };
    L.push(`| ${cn}: the spread over ${rs.length} pairs | ${span('thr')} | ${span('mean')} | ${span('cpuAdd')} | ${span('cpuRatio')} | ${span('liveAdd')} |`);
  }
  const curves = Object.entries(figures).filter(([, f]) => f && f.livesets.length > 3);
  if (curves.length) {
    L.push('', '## Live set over time (class histograms), MB', '', `| s | ${curves.map(([k]) => k).join(' | ')} | frozen slots (${curves[0][0]}) |`, `|---|${curves.map(() => '---').join('|')}|---|`);
    const offs = [...new Set(curves.flatMap(([, f]) => f.livesets.map((x) => x.offsetS)))].sort((a, b) => a - b);
    for (const off of offs) L.push(`| ${off} | ${curves.map(([, f]) => fmt((f.livesets.find((x) => x.offsetS === off) || {}).liveMB)).join(' | ')} | ${fmt((curves[0][1].livesets.find((x) => x.offsetS === off) || {}).frozenBuckets)} |`);
  }
  return L.join('\n') + '\n';
}

function judge(dir) {
  const meta = readJson(path.join(dir, 'meta.json')) || {};
  const caseDirs = ['fixed', 'long'].filter((cn) => fs.existsSync(path.join(dir, cn)));
  if (!caseDirs.length) { console.error(`l14: no fixed/ or long/ folder in ${dir}`); process.exit(2); }
  const figures = {}; const pairs = [];
  for (const cn of caseDirs) {
    const runs = fs.readdirSync(path.join(dir, cn)).filter((n) => /^p\d+-(with|without)$/.test(n)).sort();
    for (const r of runs) figures[`${cn}/${r}`] = figuresOf(path.join(dir, cn, r));
    const ps = [...new Set(runs.map((r) => r.split('-')[0]))];
    for (const p of ps) pairs.push({ name: `${cn} ${p}`, with: figures[`${cn}/${p}-with`], without: figures[`${cn}/${p}-without`] });
  }
  const run = (faultName) => {
    const ps = JSON.parse(JSON.stringify(pairs));
    if (faultName) applyRecordingFault(faultName, ps);
    const lines = []; for (const p of ps) judgePair(p.with, p.without, p.name, lines); return lines;
  };
  const write = (lines, file, scope) => {
    const n = { checks: lines.length, passed: 0, failed: 0, skipped: 0, checkerErrors: 0 };
    for (const l of lines) { if (l.status === 'pass') n.passed++; else if (l.status === 'fail') n.failed++; else if (l.status === 'skip') n.skipped++; else n.checkerErrors++; }
    const summary = { type: 'summary', suite: 'lid', scope, mission, startedAt: meta.startedAt || null, endedAt: new Date().toISOString(), ...n, version,
      environment: `${meta.platform || ''}; ${meta.cpu || ''} (${meta.logicalCpus || '?'} logical processors, ${meta.memGB || '?'} GB); ${meta.java || ''}; JMeter 5.6.3`,
      versions: `${meta.jar || ''} sha256 ${meta.jarSha256 || ''}` };
    fs.writeFileSync(path.join(dir, file), lines.map((l) => JSON.stringify(l)).join('\n') + '\n' + JSON.stringify(summary) + '\n');
    return n;
  };
  const scope = opt('--scope', `what LID costs JMeter (${caseDirs.join(', ')})`) + (meta.plant ? ` (planted fault: ${meta.plant})` : '');
  fs.writeFileSync(path.join(dir, 'figures.json'), JSON.stringify({ meta, figures }, null, 1));
  fs.writeFileSync(path.join(dir, 'figures.md'), figuresTable(meta, figures, pairs));
  if (recordingFault) {
    const names = recordingFault === 'all' ? Object.keys(RECORDING_FAULTS) : [recordingFault];
    let missed = 0; let reachedN = 0;
    for (const nm of names) {
      if (!RECORDING_FAULTS[nm]) { console.error(`l14: no recording fault ${nm}`); process.exit(2); }
      const lines = run(nm); write(lines, `results-recording-fault-${nm}.jsonl`, `${scope} (recording fault: ${nm})`);
      const targets = RECORDING_FAULTS[nm].map((x) => `LID-L14-${x}`);
      const reached = lines.filter((l) => targets.includes(l.checkId) && l.status !== 'skip');
      if (!reached.length) { console.log(`recording fault ${nm}: reaches no check in this folder`); continue; }
      reachedN++;
      const red = reached.filter((l) => l.status === 'fail' && !l.known);
      const ok = red.length > 0 && [...new Set(reached.map((l) => l.checkId))].every((cid) => red.some((l) => l.checkId === cid));
      if (!ok) missed++;
      console.log(`recording fault ${nm}: ${red.length} of ${reached.length} lines of ${targets.join(', ')} went red${ok ? '' : ' MISSED'}`);
    }
    console.log(`recording faults: ${reachedN - missed} of ${reachedN} caught`);
    process.exit(missed ? 1 : 0);
  }
  const lines = run(null);
  const n = write(lines, 'results.jsonl', scope);
  const knownN = lines.filter((l) => l.known).length;
  console.log(`l14 ${scope}: ${n.checks} checks, ${n.passed} passed, ${n.failed} failed${knownN ? ` (${knownN} of them known differences)` : ''}, ${n.checkerErrors} checker errors`);
  for (const l of lines.filter((x) => x.status !== 'pass')) console.log(`  ${l.status}${l.known ? ` (known: ${l.known})` : ''} ${l.checkId} ${l.where}: expected ${l.expected}, got ${l.actual}${l.note ? ` (${l.note})` : ''}`);
  if (meta.plant) {
    const target = meta.plant === 'leak' ? 'LID-L14-006' : 'LID-L14-005';
    const hit = lines.filter((l) => l.checkId === target);
    const red = hit.filter((l) => l.status === 'fail').length;
    console.log(`planted fault ${meta.plant}: ${red} of ${hit.length} lines of ${target} went red${red === hit.length && hit.length ? '' : ' MISSED'}`);
    process.exit(red === hit.length && hit.length ? 0 : 1);
  }
  console.log(`results: ${path.join(dir, 'results.jsonl')}`);
  process.exit(lines.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}

async function main() {
  if (judgeDir) { judge(path.resolve(judgeDir)); return; }
  await runCase();
  judge(outDir);
}
export { CHECKS, LIMITS, RECORDING_FAULTS, preparePlan, figuresOf };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
// made with love for performance testing
