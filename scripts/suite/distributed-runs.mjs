// The LID suite on distributed runs (the master test plan's mission M-LID-ROBUSTNESS-02): families L1, L2 and L3
// on a run with two remote engines, the late-samples counter, and JMeter's sample sender modes.
//
//   node scripts/suite/distributed-runs.mjs [--jar <file>] [--modes <mode>[,<mode>...]] [--out <dir>] [--mission <id>]
//        [--version <text>] [--scope <text>] [--judge <dir>] [--plant <fault>[,<fault>...]]
//
// Each mode is one run of test-plans/suite-distributed-runs.jmx on two jmeter-server engines (a and b) and a
// controller with -R, all three local JVMs on 127.0.0.1, from a copy of JMeter's bin and lib under <out>/jmeter
// holding the jar under test (--jar, else the one in JMETER_HOME's lib/ext; JMETER_HOME, else the project's own
// apache-jmeter-*). The dashboard runs on the controller. Modes (JMeter 5.6.3's `mode` property, set on the
// controller, which hands it to the engines: sample_sender_client_configured=true):
//   StrippedBatch   JMeter's default: each engine sends its samples every 100 samples or 60 s
//   Standard        each sample as it happens, one RMI call each
//   StrippedAsynch  each sample as it happens, through a queue (docs/TODO.md: "gives a true timeline")
//   DiskStore       every sample held on the engine's disk until its end (JMeter 5.6.3 has no Hold mode any more:
//                   "Unable to create a sample sender from mode or class:'Hold'")
//   Statistical     summaries by thread group and label every 100 samples or 60 s; the controller also writes
//                   SampleCount (jmeter.save.saveservice.sample_count=true), so JMeter's calculator over its file
//                   counts samples, not summaries (its rates are worked out again: see summaryRates)
// Each engine writes every sample it made, on the engine, before anything crosses RMI (the plan's JSR223 Listener,
// which JMeter leaves there): engine-a.csv and engine-b.csv, the oracle beside the controller's results.jtl.
// While the run goes on, the stream is recorded (scripts/perf/sse-probe.mjs, every slot whole) and /api/status read
// every 500 ms; after the end, the catch-up a tab gets (dashboard-final.json), JMeter's calculator over results.jtl
// (jmeter-aggregate.json) and per clock period (jmeter-buckets.json).
//
// Judged, per mode:
//   - the LID suite's families L1, L2 and L3 (lid-suite.mjs) over the run folder, with --engines: a remote
//     thread's name starts with its engine's host and port, and each engine's rows carry that engine's own
//     allThreads, so the thread oracle sums each engine's latest in the file's order (LID's documented rule:
//     CLAUDE.md "Thread counts are per engine too", LiveAggregator's threadsByEngine), and Max Threads in the
//     order the samples ended (EngineThreads);
//   - the grouped Timeline points (6 s, 10 s, 30 s, 1 min) against JMeter's numbers per clock period
//     (scripts/lib/chart-vs-jmeter.mjs, the Docker gate's D15);
//   - the distributed checks below (DIST), against both engines' own samples and the controller's file.
// A check whose failure is a documented difference names it (`known`): it still counts as failed, the exit code
// leaves it out, and a known difference the run should show but does not fails (take it out of KNOWN).
//
// --judge <dir> judges an earlier output folder again from what it saved, without JMeter (results to --out, else <dir>).
// --plant <fault>, with --judge: the planted faults, each must turn the checks it reaches red:
//   lose-engine-row   one row of engine a's own file left out (every count held to the engines must fail)
//   double-slot       one closed slot of the final catch-up counted twice (the slot sums must fail)
//   move-earlier      one sample moved from its slot to the slot before (the forward-only rule must fail)
//   late-zero         lateSamples read as 0 (the late-samples relation must fail where samples moved)
//   threads-one       maxThreads read as one engine's (the thread sum must fail)
//   log-one-engine    the controller's log read without engine b's "joined" line (the log check must fail)
//   closed-early      the controller's log read without its last lines, as when JMeter closes 5 s after the test (the idle check must fail)
//   known-gone        every known difference judged as gone: each must fail
//
// Ports: engines and the controller in 47201-47299 (DR_BASE_PORT, 15 a mode), the dashboard from 46201
// (DR_DASH_PORT, 10 a mode), each tried before use. RMI runs over JMeter's TLS with a key pair made for the run
// and deleted after it: JMeter 5.6.3 binds RMI on every interface without it (measured by M-LID-SETTINGS-01); over
// TLS it binds 127.0.0.1, so another host can reach no engine. The controller's own RMI objects take ports the
// system picks (client.rmi.localport 0): over TLS each object needs a port of its own, and JMeter's numbered ports
// ("one after the given base") collide. Every JVM in UTC, with a heap of 512 MB or less; the engines end with their test
// (server.exitaftertest), and a JVM still there at a mode's end is ended by its process id and named in run.json.
//
// Writes <out>/results.jsonl (format F3, suite lid: one check a line, the summary last) and <out>/<mode>/ (plan.jmx,
// engine-a.csv, engine-b.csv, results.jtl, jmeter.log, sse.ndjson, dashboard-final.json, jmeter-aggregate.json,
// jmeter-buckets.json, status.ndjson, run.json, lid-suite/; Statistical: aggregate-with-summary-rates.json too). Exit 0 when every check passed, 1 on a failure or a
// checker error, 2 when an input is unusable.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { jmeterHome, javaExe, privateHome, tcpOpen, canBind, request, catchup, decodeCatchup, parseCsv } from './l8-settings.mjs';
import { withSummaryRates } from './summary-rates.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const PLAN = path.join(PROJECT, 'test-plans', 'suite-distributed-runs.jmx');
const AGGREGATE = path.join(PROJECT, 'scripts', 'perf', 'jmeter-aggregate.groovy');
const BUCKETS = path.join(PROJECT, 'scripts', 'lib', 'jmeter-buckets.groovy');
const PROBE = path.join(PROJECT, 'scripts', 'perf', 'sse-probe.mjs');
const SUITE = path.join(HERE, 'lid-suite.mjs');
const CHARTS = path.join(PROJECT, 'scripts', 'lib', 'chart-vs-jmeter.mjs');

// --- arguments -------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const usage = 'usage: node scripts/suite/distributed-runs.mjs [--jar <file>] [--modes <mode>[,...]] [--out <dir>] [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--plant <fault>[,...]]';
const MODES = ['StrippedBatch', 'Standard', 'StrippedAsynch', 'DiskStore', 'Statistical'];
const judgeDir = opt('--judge', null);
const outDir = path.resolve(opt('--out', judgeDir || path.join(PROJECT, 'test-results', 'distributed-runs')));
const srcDir = judgeDir ? path.resolve(judgeDir) : outDir;   // the run folders: those of --judge, else the ones made now
const modes = (opt('--modes', MODES.join(','))).split(',').map((x) => x.trim()).filter(Boolean);
const plants = opt('--plant', null) ? opt('--plant').split(',').map((x) => x.trim()).filter(Boolean) : [];
const PLANTS = ['lose-engine-row', 'double-slot', 'move-earlier', 'late-zero', 'threads-one', 'log-one-engine', 'closed-early', 'known-gone'];
const mission = opt('--mission', null);
const version = opt('--version', null);
const scope = opt('--scope', 'distributed runs, two engines and a controller') + (plants.length ? ` (planted: ${plants.join(', ')})` : '');
const startedAt = new Date().toISOString();
const BASE_PORT = Number(process.env.DR_BASE_PORT || 47201);
const DASH_PORT = Number(process.env.DR_DASH_PORT || 46201);
const SCHEDULE = { threads: 2, loops: 40, think: 100 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (modes.some((m) => !MODES.includes(m)) || plants.some((p) => !PLANTS.includes(p))) { console.error(usage); process.exit(2); }
if (plants.length && !judgeDir) { console.error('distributed runs: --plant needs --judge <an output folder of this script>'); process.exit(2); }

// --- running one mode ------------------------------------------------------------------------
const JVM = ['-Xms128m', '-Xmx512m', '-XX:MaxMetaspaceSize=256m', '-Duser.timezone=UTC', '-Djava.rmi.server.hostname=127.0.0.1'];

function keyPair(java, dir) {
  const pw = crypto.randomBytes(12).toString('hex');
  const ks = path.join(dir, 'rmi-keystore.p12');
  const kt = spawnSync(path.join(path.dirname(java), process.platform === 'win32' ? 'keytool.exe' : 'keytool'), ['-genkeypair', '-alias', 'rmi', '-keyalg', 'RSA', '-keysize', '2048',
    '-validity', '1', '-keystore', ks, '-storetype', 'PKCS12', '-storepass', pw, '-keypass', pw, '-dname', 'CN=lid-distributed-runs'], { encoding: 'utf8', windowsHide: true });
  if (kt.status !== 0) throw new Error(`keytool failed: ${kt.stderr}`);
  return { ks, args: [`-Jserver.rmi.ssl.keystore.file=${ks}`, '-Jserver.rmi.ssl.keystore.type=PKCS12', `-Jserver.rmi.ssl.keystore.password=${pw}`, '-Jserver.rmi.ssl.keystore.alias=rmi',
    `-Jserver.rmi.ssl.truststore.file=${ks}`, '-Jserver.rmi.ssl.truststore.type=PKCS12', `-Jserver.rmi.ssl.truststore.password=${pw}`] };
}
const hidePw = (a) => a.replace(/(password=).*/, '$1(this run\'s own)');

function startJvm(java, args, dir, name) {
  const p = spawn(java, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const o = { proc: p, out: '', exited: false, code: null };
  p.stdout.on('data', (d) => { o.out += d; }); p.stderr.on('data', (d) => { o.out += d; });
  o.exit = new Promise((res) => p.on('exit', (code) => { o.exited = true; o.code = code; res(); }));
  o.name = name;
  return o;
}

async function runMode(mode, i, home, java) {
  const dir = path.join(outDir, mode);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(PLAN, path.join(dir, 'plan.jmx'));
  const B = BASE_PORT + 15 * i; const P = DASH_PORT + 10 * i;
  const ports = { engineA: [B, B + 1], engineB: [B + 2, B + 3], nongui: [B + 12, B + 14], dashboard: P };
  const run = { mode, ports, schedule: SCHEDULE, times: {}, jvms: {}, ended: [] };
  for (let p = B; p < B + 15; p++) if (!(await canBind('127.0.0.1', p)) || (await tcpOpen('127.0.0.1', p, 150))) { run.unusable = `port ${p} is taken`; break; }
  for (let p = P; p < P + 10 && !run.unusable; p++) if (!(await canBind('127.0.0.1', p)) || (await tcpOpen('127.0.0.1', p, 150))) run.unusable = `port ${p} is taken`;
  if (run.unusable) { fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(run, null, 1)); console.log(`[dr] ${mode}: not run: ${run.unusable}`); return run; }
  const tls = keyPair(java, dir);
  const jar = path.join(home, 'bin', 'ApacheJMeter.jar');
  const engine = (name, [q, local]) => startJvm(java, [...JVM, '-jar', jar, '-s', '-j', `engine-${name}.log`,
    `-Jserver_port=${q}`, `-Jserver.rmi.port=${q}`, `-Jserver.rmi.localport=${local}`, ...tls.args, '-Jserver.exitaftertest=true',
    `-Jdr.engine=${name}`, `-Jdr.engine.file=${path.join(dir, `engine-${name}.csv`)}`,
    `-Jdr.threads=${SCHEDULE.threads}`, `-Jdr.loops=${SCHEDULE.loops}`, `-Jdr.think=${SCHEDULE.think}`], dir, `engine ${name}`);
  const jvms = [];
  let ctl = null; let probe = null;
  try {
    const a = engine('a', ports.engineA); const b = engine('b', ports.engineB); jvms.push(a, b);
    for (let k = 0; k < 150 && !(/Created remote object/.test(a.out) && /Created remote object/.test(b.out)); k++) await sleep(200);
    run.enginesReady = /Created remote object/.test(a.out) && /Created remote object/.test(b.out);
    if (!run.enginesReady) throw new Error('an engine did not start listening within 30 s');
    const args = [...JVM, '-jar', jar, '-n', '-t', 'plan.jmx', '-l', 'results.jtl', '-j', 'jmeter.log',
      `-R127.0.0.1:${ports.engineA[0]},127.0.0.1:${ports.engineB[0]}`, ...tls.args,
      `-Jjmeterengine.nongui.port=${ports.nongui[0]}`, `-Jjmeterengine.nongui.maxport=${ports.nongui[1]}`,
      `-Jlive.dashboard.port=${P}`, '-Jlive.dashboard.open.browser=false', '-Jlive.dashboard.idle.timeout=5'];
    if (mode !== 'StrippedBatch') args.push(`-Jmode=${mode}`);
    if (mode === 'Statistical') args.push('-Jjmeter.save.saveservice.sample_count=true');
    run.controllerArgs = args.slice(args.indexOf('-n')).map(hidePw);
    run.times.start = Date.now();
    ctl = startJvm(java, args, dir, 'controller'); jvms.push(ctl);
    // the dashboard's port (it moves up by one when a port is taken)
    for (let k = 0; k < 300 && !run.port && !ctl.exited; k++) {
      for (let p = P; p < P + 10; p++) if (await tcpOpen('127.0.0.1', p, 100)) { run.port = p; break; }
      if (!run.port) await sleep(200);
    }
    if (!run.port) throw new Error(ctl.exited ? `the controller ended (exit ${ctl.code}) before its dashboard answered: see controller.out` : 'no dashboard answered within 60 s');
    run.times.dashboard = Date.now();
    probe = spawn(process.execPath, [PROBE, `http://127.0.0.1:${run.port}`, dir, '3', '2'], { cwd: dir, env: { ...process.env, SSE_PROBE_FULL_SLOTS: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let probeOut = ''; probe.stdout.on('data', (d) => { probeOut += d; }); probe.stderr.on('data', (d) => { probeOut += d; });
    const probeExit = new Promise((res) => probe.on('exit', res));
    // /api/status every 500 ms while the run goes on: what a tester watching the header sees
    const status = fs.createWriteStream(path.join(dir, 'status.ndjson'));
    while (!ctl.exited && Date.now() - run.times.start < 240000) {
      const s = await request('127.0.0.1', run.port, '/api/status', { timeout: 1000 });
      let j = null; try { j = s && JSON.parse(s.body); } catch { j = null; }
      if (j) status.write(JSON.stringify({ t: Date.now(), totalSamples: j.totalSamples, totalErrors: j.totalErrors, activeThreads: j.activeThreads, maxThreads: j.maxThreads, testRunning: j.testRunning }) + '\n');
      if (j && j.testRunning === false) { run.times.end = Date.now(); break; }
      await sleep(500);
    }
    status.end();
    const fin = run.times.end ? await catchup('127.0.0.1', run.port, {}) : null;
    if (fin) fs.writeFileSync(path.join(dir, 'dashboard-final.json'), JSON.stringify(fin));
    await Promise.race([probeExit, sleep(30000)]);
    if (probe.exitCode === null) { probe.kill(); run.ended.push('the stream probe, at its time limit'); }
    fs.writeFileSync(path.join(dir, 'sse-probe.log'), probeOut);
    await Promise.race([ctl.exit, sleep(60000)]);
    for (const e of [a, b]) await Promise.race([e.exit, sleep(30000)]);
  } catch (e) {
    run.error = String(e && e.message || e);
  } finally {
    for (const j of jvms) {
      if (!j.exited) { run.ended.push(`${j.name} (pid ${j.proc.pid}), still running at the mode's end`); j.proc.kill(); await Promise.race([j.exit, sleep(5000)]); }
      run.jvms[j.name] = { pid: j.proc.pid, exitCode: j.code };
      fs.writeFileSync(path.join(dir, `${j.name.replace(' ', '-')}.out`), j.out);
    }
    if (probe && probe.exitCode === null) probe.kill();
    fs.rmSync(tls.ks, { force: true });
  }
  run.times.done = Date.now();
  // JMeter's calculator over the controller's file, whole and per clock period
  const sep = process.platform === 'win32' ? ';' : ':';
  const cp = [path.join(home, 'lib', '*'), path.join(home, 'lib', 'ext', '*')].join(sep);
  const groovy = (script, extra, file) => {
    const r = spawnSync(java, ['-cp', cp, 'groovy.ui.GroovyMain', script, path.join(dir, 'results.jtl'), ...extra], { cwd: dir, encoding: 'utf8', env: { ...process.env, JMETER_HOME: home }, windowsHide: true, maxBuffer: 1 << 28 });
    if (r.status === 0 && r.stdout.trim()) fs.writeFileSync(path.join(dir, file), r.stdout); else run[`${file} error`] = String(r.stderr || r.error || '').split('\n').slice(0, 3).join(' | ');
  };
  if (fs.existsSync(path.join(dir, 'results.jtl'))) {
    groovy(AGGREGATE, [], 'jmeter-aggregate.json');
    groovy(BUCKETS, ['', '2000,6000,10000,30000,60000'], 'jmeter-buckets.json');
  }
  fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(run, null, 1));
  const rows = (f) => { try { return Math.max(0, fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => l.trim()).length - 1); } catch { return null; } };
  console.log(`[dr] ${mode}: dashboard ${run.port || 'none'}, engine a ${rows('engine-a.csv')} rows, engine b ${rows('engine-b.csv')} rows, controller ${rows('results.jtl')} rows, ${((run.times.done - run.times.start) / 1000).toFixed(1)} s${run.error ? ', error: ' + run.error : ''}${run.ended.length ? ', ended by pid: ' + run.ended.join('; ') : ''}`);
  return run;
}

// --- judging ---------------------------------------------------------------------------------
const DEF = {
  'LID-L1-034': "the controller's results file holds every sample the two engines made, once (Statistical: their counts by label)",
  'LID-L1-035': "the final totals and each sampler row's samples and errors are those of the samples both engines made",
  'LID-L1-036': "the final Max Threads is the most threads both engines ran together (their own samples' allThreads, summed)",
  'LID-L2-053': 'no sample is lost or counted twice: the live slots and the minute slots add up to the samples both engines made',
  'LID-L2-054': 'a sample is drawn in the slot it ended in or a later one, never an earlier one',
  'LID-L2-055': "the late-samples counter covers every sample drawn outside the slot it ended in, and is 0 only when every slot is the engines'",
  'LID-L2-056': 'every live slot holds the samples both engines ended in it (the true timeline)',
  'LID-L3-091': "the Timeline's grouped points (6 s, 10 s, 30 s, 1 min) on a distributed run are JMeter's for each clock period",
  'LID-L7-053': "the controller's log names the second engine joining and the first one finishing, and the run reads as running until the last engine has finished",
  'LID-L7-055': 'the dashboard stays for review after a distributed run, and closes on the idle timeout, not with JMeter',
};
const ENGINES = "both engines' own samples (engine-a.csv, engine-b.csv: the plan's JSR223 Listener writes each sample on its engine, before it crosses RMI)";
// The documented differences a mode shows. Each still fails; the exit code leaves it out; one that is gone fails.
const TIMELINE = 'docs/TODO.md: distributed timeline';
const STATISTICAL = 'C-0354';
// A known difference belongs to a mode and a check: its failing lines name it, and when none of the check's lines in
// that mode fails, one line says the difference is gone.
const KNOWN = [
  { modes: ['StrippedBatch', 'DiskStore'], checks: ['LID-L2-056', 'LID-L3-091'], known: TIMELINE },
  // Counted right, but drawn whole in the slot where the summary ended: its samples' own ends stay on the engine
  { modes: ['Statistical'], checks: ['LID-L2-056'], known: STATISTICAL },
];
// The LID suite's own lines in those modes: the failures the same cause makes.
const SUITE_KNOWN = [
  { modes: ['StrippedBatch', 'DiskStore'], known: TIMELINE, when: (l) => l.family === 'L2' && /^slots? /.test(l.where.replace(/^[^:]*: /, '')) },
];
const knownFor = (mode, id) => KNOWN.find((k) => k.modes.includes(mode) && k.checks.includes(id))?.known || null;

const lines = [];
const textOf = (v) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v));
const rel = (f) => path.relative(outDir, f).split(path.sep).join('/');
function add(mode, c) {
  let status = c.status; let note = c.note || '';
  if (!DEF[c.checkId]) { status = 'checker-error'; note = `checker bug: check id ${c.checkId} is not declared. ${note}`; }
  const k = status === 'fail' ? knownFor(mode, c.checkId) : null;
  let known = null;
  // --plant known-gone: each known difference judged as gone, so the line that says so must appear
  if (k && plants.includes('known-gone')) { status = 'pass'; note = `planted fault: the known difference ${k} judged as gone (it read: ${textOf(c.actual)}). ${note}`; }
  else if (k) known = k;
  const line = { type: 'check', suite: 'lid', checkId: c.checkId, family: c.checkId.split('-')[1], scenario: mode, ledgerId: null, runId: null, hub: null,
    where: `${mode}: ${c.where}`, expected: textOf(c.expected), actual: textOf(k && !known ? c.expected : c.actual), status, oracle: c.oracle, evidence: c.evidence ?? null, note: note.trim() };
  if (known) line.known = known;
  lines.push(line);
}
function knownGone(mode) {
  for (const k of KNOWN.filter((x) => x.modes.includes(mode))) for (const id of k.checks) {
    const mine = lines.filter((l) => l.scenario === mode && l.checkId === id);
    if (!mine.length || mine.some((l) => l.status === 'skip' || l.status === 'checker-error') && !mine.some((l) => l.status === 'fail')) continue;
    if (!mine.some((l) => l.status === 'fail' && l.known)) {
      lines.push({ type: 'check', suite: 'lid', checkId: id, family: id.split('-')[1], scenario: mode, ledgerId: null, runId: null, hub: null, where: `${mode}: the known difference ${k.known}`,
        expected: `at least one line of ${id} failing with ${k.known}`, actual: `all ${mine.length} lines pass`, status: 'fail', oracle: 'KNOWN in scripts/suite/distributed-runs.mjs', evidence: null,
        note: `the known difference ${k.known} is gone: take it out of KNOWN` });
    }
  }
}

const num = (x) => (x === '' || x == null ? null : Number(x));
function readRows(file) {
  const t = parseCsv(fs.readFileSync(file, 'utf8'));
  const h = t[0] || []; const ix = (n) => h.indexOf(n);
  return t.slice(1).filter((r) => r.length >= h.length - 1).map((r) => {
    const ts = num(r[ix('timeStamp')]); const elapsed = num(r[ix('elapsed')]); const idle = ix('IdleTime') >= 0 ? num(r[ix('IdleTime')]) || 0 : 0;
    const count = ix('SampleCount') >= 0 ? num(r[ix('SampleCount')]) : 1;
    const success = r[ix('success')] === 'true';
    return { ts, elapsed, idle, end: ts + elapsed + idle, label: r[ix('label')], success, thread: r[ix('threadName')], threads: num(r[ix('allThreads')]) || 0,
      count, errors: ix('ErrorCount') >= 0 ? num(r[ix('ErrorCount')]) : (success ? 0 : 1) };
  });
}
// jmeter.log's time of a line: every JVM of the run is in UTC (-Duser.timezone=UTC)
const logTimeUtc = (line) => { const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d),(\d{3})/.exec(line || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]) : null; };
const byLabel = (rows, f) => { const m = new Map(); for (const r of rows) m.set(r.label, (m.get(r.label) || 0) + f(r)); return m; };
const iso = (t) => new Date(t).toISOString().replace('.000Z', 'Z');
const most = (xs) => xs.reduce((m, x) => (x > m ? x : m), -Infinity);

function judgeMode(mode, dir) {
  const ev = (f) => rel(path.join(dir, f));
  const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
  if (run.unusable || run.error) return { unusable: run.unusable || run.error };
  for (const f of ['engine-a.csv', 'engine-b.csv', 'results.jtl', 'dashboard-final.json', 'jmeter.log']) if (!fs.existsSync(path.join(dir, f))) return { unusable: `${f} is missing` };
  const engines = [`127.0.0.1:${run.ports.engineA[0]}`, `127.0.0.1:${run.ports.engineB[0]}`];
  const eng = { a: readRows(path.join(dir, 'engine-a.csv')), b: readRows(path.join(dir, 'engine-b.csv')) };
  const ctl = readRows(path.join(dir, 'results.jtl'));
  const fin = decodeCatchup(JSON.parse(fs.readFileSync(path.join(dir, 'dashboard-final.json'), 'utf8')));
  let log = fs.readFileSync(path.join(dir, 'jmeter.log'), 'utf8').split(/\r?\n/);
  const status = fs.existsSync(path.join(dir, 'status.ndjson')) ? fs.readFileSync(path.join(dir, 'status.ndjson'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];
  const statistical = ctl.some((r) => r.count !== 1);
  const c = fin.cumulativeStats || {};
  const interval = fin.interval || 2000;
  // the planted faults (--plant, with --judge)
  const planted = {};
  if (plants.includes('lose-engine-row')) { eng.a.splice(Math.floor(eng.a.length / 2), 1); planted['lose-engine-row'] = true; }
  if (plants.includes('double-slot')) {
    const b = fin.recentBuckets.find((x, i) => i > 0 && x.overall.samples > 0);
    if (b) { b.overall.samples *= 2; for (const s of Object.values(b.samplers || {})) s.samples *= 2; planted['double-slot'] = true; }
  }
  if (plants.includes('move-earlier')) {
    const i = fin.recentBuckets.findIndex((x, k) => k > 0 && x.overall.samples > 0 && fin.recentBuckets[k - 1].timestamp === x.timestamp - interval);
    if (i > 0) {
      const b = fin.recentBuckets[i]; const p = fin.recentBuckets[i - 1];
      const [label, s] = Object.entries(b.samplers).find(([, v]) => v.samples > 0);
      b.overall.samples--; s.samples--; p.overall.samples++;
      p.samplers = p.samplers || {}; p.samplers[label] = p.samplers[label] || { samples: 0 }; p.samplers[label].samples++;
      planted['move-earlier'] = true;
    }
  }
  if (plants.includes('late-zero')) { c.lateSamples = 0; planted['late-zero'] = true; }
  if (plants.includes('threads-one')) { c.maxThreads = Math.floor((c.maxThreads || 0) / 2); planted['threads-one'] = true; }
  if (plants.includes('log-one-engine')) { log = log.filter((l) => !/engine '.*' joined/.test(l)); planted['log-one-engine'] = true; }
  if (plants.includes('closed-early')) { log = log.filter((l) => !/Idle timeout reached/.test(l)); planted['closed-early'] = true; }
  const all = [...eng.a, ...eng.b];
  const N = all.length; const E = all.filter((r) => !r.success).length;
  const labels = [...new Set(all.map((r) => r.label))].sort();

  // L1-034: the controller's file against the engines' own samples
  if (!statistical) {
    const key = (r) => [r.thread, r.label, r.ts, r.elapsed, r.success].join('|');
    const want = new Map(); for (const r of all) want.set(key(r), (want.get(key(r)) || 0) + 1);
    let extra = 0; for (const r of ctl) { const k = key(r); if (want.get(k)) want.set(k, want.get(k) - 1); else extra++; }
    const missing = [...want.values()].reduce((n, v) => n + v, 0);
    add(mode, { checkId: 'LID-L1-034', where: "the controller's results file", expected: `${N} samples (engine a ${eng.a.length}, engine b ${eng.b.length}), each once`,
      actual: `${ctl.length} rows; ${missing} of the engines' samples missing, ${extra} rows no engine made`, status: missing === 0 && extra === 0 ? 'pass' : 'fail',
      oracle: ENGINES, evidence: ev('results.jtl') });
  } else {
    const wn = byLabel(all, () => 1); const we = byLabel(all, (r) => (r.success ? 0 : 1));
    const gn = byLabel(ctl, (r) => r.count); const ge = byLabel(ctl, (r) => r.errors);
    const diff = [...new Set([...wn.keys(), ...gn.keys()])].filter((l) => wn.get(l) !== gn.get(l) || (we.get(l) || 0) !== (ge.get(l) || 0));
    add(mode, { checkId: 'LID-L1-034', where: "the controller's results file (summaries: SampleCount and ErrorCount by label)", expected: `${N} samples, ${E} failed, as the engines made them by label`,
      actual: `${ctl.length} summaries of ${ctl.reduce((n, r) => n + r.count, 0)} samples, ${ctl.reduce((n, r) => n + r.errors, 0)} failed${diff.length ? '; labels that differ: ' + diff.join(', ') : ''}`,
      status: diff.length ? 'fail' : 'pass', oracle: ENGINES, evidence: ev('results.jtl') });
  }
  // L1-035: LID's final counts against the engines'
  const rowsFin = fin.samplerStats || {};
  const cnt = [['TOTAL samples', N, c.totalSamples], ['TOTAL errors', E, c.totalErrors]];
  for (const l of labels) {
    cnt.push([`row '${l}' samples`, all.filter((r) => r.label === l).length, rowsFin[l]?.samples]);
    cnt.push([`row '${l}' errors`, all.filter((r) => r.label === l && !r.success).length, rowsFin[l]?.errors]);
  }
  for (const [w, want, got] of cnt) add(mode, { checkId: 'LID-L1-035', where: `final catch-up: ${w}`, expected: want, actual: got ?? 'none', status: got === want ? 'pass' : 'fail', oracle: ENGINES, evidence: ev('dashboard-final.json') });
  // L1-036: Max Threads against the threads both engines ran together. Statistical summaries carry no thread
  // counts (the controller's file writes 0, as JMeter's own reports then read it): there the file is the answer.
  {
    let want; let oracle = `${ENGINES}, by end time: at each sample's end, each engine's latest allThreads, summed; an engine's left out after its last sample (LID's documented rule)`;
    const ran = most(eng.a.map((r) => r.threads)) + most(eng.b.map((r) => r.threads));
    if (statistical) { want = Math.max(0, most(ctl.map((r) => r.threads))); oracle = "the controller's results file: a Statistical summary's allThreads (JMeter writes 0; its own reports read the same)"; }
    else {
      const seq = [...eng.a.map((r) => ({ ...r, e: 'a' })), ...eng.b.map((r) => ({ ...r, e: 'b' }))].sort((x, y) => x.end - y.end);
      const lastEnd = { a: most(eng.a.map((r) => r.end)), b: most(eng.b.map((r) => r.end)) };
      const latest = {}; want = 0;
      for (const r of seq) { latest[r.e] = r.threads; want = Math.max(want, Object.values(latest).reduce((n, t) => n + t, 0)); if (r.end === lastEnd[r.e]) delete latest[r.e]; }
    }
    add(mode, { checkId: 'LID-L1-036', where: 'final catch-up: maxThreads', expected: want, actual: c.maxThreads ?? 'none', status: c.maxThreads === want ? 'pass' : 'fail', oracle, evidence: ev('dashboard-final.json'),
      note: statistical ? `the engines' own samples: ${ran} threads at most` : '' });
  }
  // L2-053: the slots add up
  const sumOf = (bs) => (bs || []).reduce((n, b) => n + (b.overall?.samples || 0), 0);
  for (const [tier, bs] of [['live slots (2 s)', fin.recentBuckets], ['minute slots', fin.overviewBuckets]]) {
    const got = sumOf(bs);
    add(mode, { checkId: 'LID-L2-053', where: `final catch-up: the ${tier}, added up`, expected: N, actual: got, status: got === N ? 'pass' : 'fail', oracle: ENGINES, evidence: ev('dashboard-final.json') });
  }
  // the slots: the engines' samples by the slot of their end, against the dashboard's
  const slotWant = new Map(); const slotGot = new Map();
  const cell = (m, k, l, n) => { if (!m.has(k)) m.set(k, new Map()); const x = m.get(k); x.set(l, (x.get(l) || 0) + n); };
  for (const r of all) { const k = Math.floor(r.end / interval); cell(slotWant, k, '', 1); cell(slotWant, k, r.label, 1); }
  for (const b of fin.recentBuckets || []) {
    const k = Math.floor(b.timestamp / interval); cell(slotGot, k, '', b.overall?.samples || 0);
    for (const [l, s] of Object.entries(b.samplers || {})) cell(slotGot, k, l, s.samples || 0);
  }
  const ks = [...new Set([...slotWant.keys(), ...slotGot.keys()])].sort((x, y) => x - y);
  const at = (m, k, l) => m.get(k)?.get(l) || 0;
  let displaced = 0; let unequal = 0;
  for (const k of ks) for (const l of labels) { const d = at(slotWant, k, l) - at(slotGot, k, l); if (d > 0) displaced += d; if (d !== 0) unequal++; }
  for (const k of ks) if (at(slotWant, k, '') !== at(slotGot, k, '')) unequal++;
  const pattern = (m) => ks.map((k) => at(m, k, '')).join(' ');
  const late = c.lateSamples;
  if (statistical) {
    for (const id of ['LID-L2-054', 'LID-L2-055']) add(mode, { checkId: id, where: 'the live slots', expected: 'judged per sample', actual: 'not judged', status: 'skip', oracle: ENGINES,
      note: "a Statistical summary stands for up to 100 samples over up to 60 s and carries no sample's own end time: the slot a dashboard should draw it in has no answer" });
  } else {
    // L2-054: never earlier: at each slot's end the dashboard has drawn no more samples than had ended by then
    for (const l of ['', ...labels]) {
      let w = 0; let g = 0; let bad = null;
      for (const k of ks) { w += at(slotWant, k, l); g += at(slotGot, k, l); if (g > w && bad == null) bad = { k, w, g }; }
      add(mode, { checkId: 'LID-L2-054', where: `the live slots, ${l ? `row '${l}'` : 'TOTAL'}`, expected: "at each slot's end, no more samples drawn than had ended",
        actual: bad ? `by the end of slot ${iso(bad.k * interval)}: ${bad.g} drawn, ${bad.w} ended` : 'none drawn early', status: bad ? 'fail' : 'pass', oracle: ENGINES, evidence: ev('dashboard-final.json') });
    }
    // L2-055: each late sample leaves one cell (slot, row) and enters a later one, so the samples missing from the
    // cells add up to no more than lateSamples; 0 late means every cell is the engines'.
    const ok = late != null && late >= displaced && late <= c.totalSamples && (late > 0 || unequal === 0);
    add(mode, { checkId: 'LID-L2-055', where: 'final catch-up: lateSamples', expected: `at least ${displaced} (the samples missing from their slot and row), at most ${c.totalSamples} (totalSamples)${displaced ? '' : "; 0 only if every slot is the engines'"}`,
      actual: late ?? 'none', status: ok ? 'pass' : 'fail', oracle: ENGINES, evidence: ev('dashboard-final.json') });
  }
  // L2-056: the true timeline. Its line is also the distortion measured.
  add(mode, { checkId: 'LID-L2-056', where: 'the live slots (TOTAL and each row)', expected: `every slot as the engines ended it: ${pattern(slotWant)}`,
    actual: unequal === 0 ? 'every slot as the engines ended it' : `${displaced} of ${N} samples (${(100 * displaced / Math.max(1, N)).toFixed(1)} %) away from their slot and row, lateSamples ${late}: ${pattern(slotGot)}`,
    status: unequal === 0 ? 'pass' : 'fail', oracle: ENGINES, evidence: ev('dashboard-final.json') });
  // L3-091: the grouped points through the real page (D15's comparison)
  const L3_WHERE = 'the Timeline at 6 s, 10 s, 30 s and 1 min, the page given the final catch-up';
  const L3_ORACLE = "JMeter's calculator per clock period over results.jtl (scripts/lib/jmeter-buckets.groovy), D15's comparison (scripts/lib/chart-vs-jmeter.mjs)";
  if (statistical) add(mode, { checkId: 'LID-L3-091', where: L3_WHERE, expected: "JMeter's numbers per clock period", actual: 'not judged', status: 'skip', oracle: L3_ORACLE,
    note: "a Statistical summary has no sample's own end time: JMeter's periods over summaries are no answer" });
  else if (!fs.existsSync(path.join(dir, 'jmeter-buckets.json'))) add(mode, { checkId: 'LID-L3-091', where: L3_WHERE, expected: "JMeter's numbers per clock period", actual: 'no jmeter-buckets.json', status: 'checker-error', oracle: L3_ORACLE });
  else {
    const r = spawnSync(process.execPath, [CHARTS, path.join(dir, 'dashboard-final.json'), path.join(dir, 'jmeter-buckets.json'), ''], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
    const out = (r.stdout || '') + (r.stderr || '');
    fs.writeFileSync(path.join(dir, 'chart-vs-jmeter.txt'), out);
    const scopeLine = (out.match(/D15: compared .*/) || [''])[0].replace(/^D15: /, '');
    const diffs = (out.match(/D15: (\d+) value\(s\) differ/) || [])[1];
    const first = out.split('\n').filter((x) => /^ {2}\S/.test(x)).slice(0, 2).map((x) => x.trim()).join('; ');
    add(mode, { checkId: 'LID-L3-091', where: L3_WHERE, expected: "every point JMeter's for its clock period",
      actual: r.status === 0 ? `every point equal (${scopeLine})` : r.status === 1 ? `${diffs} values differ (${scopeLine}): ${first}` : out.trim().split('\n').slice(-1)[0],
      status: r.status === 0 ? 'pass' : r.status === 1 ? 'fail' : 'checker-error', oracle: L3_ORACLE, evidence: ev('chart-vs-jmeter.txt') });
  }
  // L7-053: the log and the running state
  {
    const L = (re) => log.filter((l) => re.test(l));
    const started = L(/LiveDashboardListener: .*Live Dashboard .* started: /);
    const joined = L(/Live Dashboard: engine '.*' joined \(2 engines running\)/);
    const finished = L(/Live Dashboard: engine '.*' finished \(1 engines still running\)/);
    const lastEnd = { [engines[0]]: most(eng.a.map((r) => r.end)), [engines[1]]: most(eng.b.map((r) => r.end)) };
    const firstDone = lastEnd[engines[0]] <= lastEnd[engines[1]] ? engines[0] : engines[1];
    const named = (l) => (/engine '([^']*)'/.exec(l) || [])[1];
    const okLog = started.length === 1 && joined.length === 1 && engines.includes(named(joined[0])) && finished.length === 1 && named(finished[0]) === firstDone;
    add(mode, { checkId: 'LID-L7-053', where: "the controller's jmeter.log", expected: `one "started", one "engine '<one of ${engines.join(', ')}>' joined (2 engines running)", one "engine '${firstDone}' finished (1 engines still running)"`,
      actual: `${started.length} started, ${joined.length} joined${joined[0] ? ` ('${named(joined[0])}')` : ''}, ${finished.length} finished${finished[0] ? ` ('${named(finished[0])}')` : ''}`,
      status: okLog ? 'pass' : 'fail', oracle: "LiveDashboardListener's lines (CLAUDE.md: startedHosts, the last engine's end ends the run) and the engines' own last samples", evidence: ev('jmeter.log') });
    const tFirst = finished[0] ? logTimeUtc(finished[0]) : null;
    const apart = Math.abs(lastEnd[engines[0]] - lastEnd[engines[1]]);
    const runningAfter = tFirst != null && status.some((s) => s.t > tFirst + 250 && s.testRunning === true);
    const endsRight = fin.testRunning === false;
    let st; let actual;
    if (tFirst == null || !status.length) { st = 'fail'; actual = tFirst == null ? 'no "finished" line to time it by' : 'no /api/status read'; }
    else if (apart < 1500) { st = endsRight ? 'pass' : 'fail'; actual = `the engines ended ${apart} ms apart, too close to read in between; final testRunning ${fin.testRunning}`; }
    else { st = runningAfter && endsRight ? 'pass' : 'fail'; actual = `testRunning ${runningAfter ? 'true' : 'never true'} after the first engine finished (${iso(tFirst)}), final testRunning ${fin.testRunning}`; }
    add(mode, { checkId: 'LID-L7-053', where: '/api/status every 500 ms and the final catch-up', expected: 'testRunning true after the first engine finished, false at the end', actual, status: st,
      oracle: "the engines' own last samples and the log's \"finished\" line", evidence: ev('status.ndjson') });
  }
  // L7-055: the dashboard outlives the run. The probe leaves some 3 s after the end, so the timeout comes after JMeter's own 5 s
  {
    const at = (re) => log.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i >= 0);
    const ended = at(/Test ended\. Dashboard remains at /); const idle = at(/Idle timeout reached \(5s with no clients\)/);
    add(mode, { checkId: 'LID-L7-055', where: "the controller's jmeter.log", expected: 'one "Test ended. Dashboard remains", then one "Idle timeout reached (5s with no clients)"',
      actual: `${ended.length} "Test ended", ${idle.length} "Idle timeout reached"`, status: ended.length === 1 && idle.length === 1 && idle[0] > ended[0] ? 'pass' : 'fail',
      oracle: 'docs/FEATURES.md "The dashboard outlives the test"', evidence: ev('jmeter.log') });
  }
  return { engines, planted, N, displaced, late, slots: { want: pattern(slotWant), got: pattern(slotGot) }, statistical };
}

// A Statistical run's rates are worked out again (summary-rates.mjs says why). They are this script's work, so they go to
// a file of their own (its name is returned), and jmeter-aggregate.json stays what JMeter's calculator wrote.
const SUMMARY_RATES = 'aggregate-with-summary-rates.json';
function summaryRates(dir) {
  const file = path.join(dir, 'jmeter-aggregate.json');
  if (!fs.existsSync(file)) return null;
  const all = [...readRows(path.join(dir, 'engine-a.csv')), ...readRows(path.join(dir, 'engine-b.csv'))];
  fs.writeFileSync(path.join(dir, SUMMARY_RATES), JSON.stringify(withSummaryRates(JSON.parse(fs.readFileSync(file, 'utf8')), all)));
  return SUMMARY_RATES;
}

// The LID suite's families over a mode's folder, its lines taken in with the mode named.
function suiteFor(mode, dir, info) {
  const out = path.join(dir, 'lid-suite');
  const fams = info.statistical ? 'L1,L3' : 'L1,L2,L3';
  const rates = info.statistical ? summaryRates(dir) : null;
  const r = spawnSync(process.execPath, [SUITE, dir, ...(rates ? ['--aggregate', rates] : []), '--families', fams, '--engines', info.engines.join(','), '--scope', mode, '--out', out,
    ...(mission ? ['--mission', mission] : []), ...(version ? ['--version', version] : [])], { encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
  const f = path.join(out, 'results.jsonl');
  if (!fs.existsSync(f)) { lines.push({ type: 'check', suite: 'lid', checkId: 'LID-L1-034', family: 'L1', scenario: mode, ledgerId: null, runId: null, hub: null, where: `${mode}: the LID suite over the folder`, expected: 'its results', actual: (r.stderr || r.stdout || '').split('\n').slice(0, 2).join(' | '), status: 'checker-error', oracle: '', evidence: null, note: '' }); return; }
  for (const l of fs.readFileSync(f, 'utf8').split('\n').filter((x) => x.trim()).map((x) => JSON.parse(x)).filter((x) => x.type === 'check')) {
    const line = { ...l, scenario: mode, where: `${mode}: ${l.where}`, evidence: l.evidence ? rel(path.resolve(out, l.evidence)) : null };
    // A Statistical summary is no sample: an oracle that reads one row of the file as one sample has no answer there.
    if (info.statistical && l.status !== 'skip' && (/^(results\.jtl|the results file)/.test(l.oracle || '') || l.checkId === 'LID-L2-048')) {
      Object.assign(line, { status: 'skip', note: `not judged: the oracle reads one row of results.jtl as one sample, and a Statistical row is a summary (it read ${l.status}). ${l.note || ''}`.trim() });
      delete line.known;
    }
    if (line.status === 'fail' && !line.known) { const k = SUITE_KNOWN.find((x) => x.modes.includes(mode) && x.when(line)); if (k) line.known = k.known; }
    lines.push(line);
  }
  console.log(`[dr] ${mode}: the LID suite (${fams}): ${(r.stdout || '').split('\n')[0]}`);
}

function finish() {
  const n = { checks: lines.length, passed: 0, failed: 0, skipped: 0, checkerErrors: 0 };
  for (const l of lines) { if (l.status === 'pass') n.passed++; else if (l.status === 'fail') n.failed++; else if (l.status === 'skip') n.skipped++; else n.checkerErrors++; }
  const summary = { type: 'summary', suite: 'lid', scope, mission, startedAt, endedAt: new Date().toISOString(), ...n, version };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'results.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : '') + JSON.stringify(summary) + '\n');
  const knownN = lines.filter((l) => l.known).length;
  console.log(`distributed runs ${scope}: ${n.checks} checks, ${n.passed} passed, ${n.failed} failed${knownN ? ` (${knownN} of them known differences)` : ''}, ${n.skipped} skipped, ${n.checkerErrors} checker errors`);
  for (const l of lines.filter((x) => (x.status === 'fail' && !x.known) || x.status === 'checker-error').slice(0, 10)) console.log(`  ${l.status} ${l.checkId} ${l.where}: expected ${l.expected}, got ${l.actual}${l.note ? ' (' + l.note + ')' : ''}`);
  const knownIds = [...new Set(lines.filter((l) => l.known).map((l) => `${l.scenario} ${l.checkId} (${l.known})`))];
  if (knownIds.length) console.log(`  known differences, failed and left out of the exit code: ${knownIds.length > 12 ? knownIds.slice(0, 12).join(', ') + ` and ${knownIds.length - 12} more` : knownIds.join(', ')}`);
  console.log(`results: ${path.join(outDir, 'results.jsonl')}`);
}

// --- main ------------------------------------------------------------------------------------
async function main() {
  if (!judgeDir) {
    const java = javaExe();
    const home0 = jmeterHome();
    const jarArg = opt('--jar', null) || fs.readdirSync(path.join(home0, 'lib', 'ext')).filter((n) => /^jmeter-live-dashboard-.*\.jar$/.test(n)).map((n) => path.join(home0, 'lib', 'ext', n))[0];
    if (!jarArg) { console.error(`distributed runs: no jmeter-live-dashboard jar in ${home0}/lib/ext; pass --jar`); process.exit(2); }
    const home = privateHome(home0, path.resolve(jarArg), path.join(outDir, 'jmeter'), 'dr');
    fs.writeFileSync(path.join(outDir, 'jar.json'), JSON.stringify({ jar: path.basename(jarArg), sha256: crypto.createHash('sha256').update(fs.readFileSync(jarArg)).digest('hex') }));
    for (const m of modes) await runMode(m, MODES.indexOf(m), home, java);
  }
  const reached = {}; let unusable = 0;
  for (const m of modes) {
    const dir = path.join(srcDir, m);
    if (!fs.existsSync(path.join(dir, 'run.json'))) { console.error(`[dr] ${m}: no run.json in ${dir}`); unusable++; continue; }
    let info;
    try { info = judgeMode(m, dir); } catch (e) { info = { unusable: `the judge threw: ${String(e && e.stack || e).split('\n').slice(0, 2).join(' | ')}` }; }
    if (info.unusable) { console.error(`[dr] ${m}: not judged: ${info.unusable}`); unusable++; continue; }
    for (const p of Object.keys(info.planted)) reached[p] = true;
    knownGone(m);
    console.log(`[dr] ${m}: ${info.N} samples; ${info.statistical ? 'summaries' : `${info.displaced} away from their slot, lateSamples ${info.late}`}; engines' slots ${info.slots.want}; dashboard's ${info.slots.got}`);
    if (!plants.length) suiteFor(m, dir, info);
  }
  finish();
  if (unusable) process.exit(2);
  if (plants.length) {
    const CAUGHT_BY = { 'lose-engine-row': ['LID-L1-034', 'LID-L1-035', 'LID-L2-053'], 'double-slot': ['LID-L2-053'], 'move-earlier': ['LID-L2-054'], 'late-zero': ['LID-L2-055'],
      'threads-one': ['LID-L1-036'], 'log-one-engine': ['LID-L7-053'], 'closed-early': ['LID-L7-055'], 'known-gone': KNOWN.flatMap((k) => k.checks) };
    const v = plants.map((p) => {
      const by = [...new Set(lines.filter((l) => l.status === 'fail' && !l.known && CAUGHT_BY[p].includes(l.checkId)).map((l) => l.checkId))];
      const ok = p === 'known-gone'
        ? KNOWN.every((k) => k.modes.filter((m) => modes.includes(m)).every((m) => k.checks.every((id) => lines.some((l) => l.scenario === m && l.checkId === id && l.status === 'fail' && /is gone/.test(l.note)))))
        : p === 'lose-engine-row' ? CAUGHT_BY[p].every((id) => by.includes(id)) : by.length > 0;
      return [p, (p === 'known-gone' || reached[p]) && ok, by];
    });
    console.log(`planted fault: ${v.map(([p, ok, by]) => `${p} ${ok ? 'caught it (' + by.join(', ') + ')' : 'MISSED it'}`).join(', ')}`);
    process.exit(v.every(([, ok]) => ok) ? 0 : 1);
  }
  process.exit(lines.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
