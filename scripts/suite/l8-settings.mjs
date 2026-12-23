// The LID suite, family L8: every setting proven by its effect on a real JMeter run.
//
//   node scripts/suite/l8-settings.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--jobs <n>] [--cases <ids>]
//        [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--fault no-effect|known-gone]
//
// Each case is one run of test-plans/suite-l8-settings.jmx in a real JMeter (JMETER_HOME, else the
// project's own apache-jmeter-*; its lib/ext must hold the jar to test), with the listener element's
// values and the -J properties of that case. While it runs, the script reads the dashboard as a user
// and a pipeline would: which port answers, the start line of jmeter.log, /api/config, /api/status,
// the page, the catch-up a tab gets after the run, the answers to a request without the access link
// or with another Host, when the server stops and when JMeter exits. Then every check is judged
// against the setting's documented rule (README.md "Configuration", docs/Tutorial/10-Configuration.md,
// docs/FEATURES.md) over the run's own results file:
//   - every check names a control case, a run without the setting (or with the value that must lose),
//     and the same check judged on the control must FAIL: a check that passes on its control cannot
//     tell the setting from its absence, and is a checker error. The control is each check's own
//     planted fault, on every run (the lesson of M-WIR-SETTINGS-01);
//   - a check whose failure is a documented difference, waiting for a decision or a fix, names it
//     (`known`): it still counts as failed, the exit code leaves it out, and it FAILS without `known`
//     the day the difference is gone, so the list is kept true;
//   - which wins, the element or -J: for each setting with an element value, both given, and the
//     documented winner read back (bind and open.browser: -J; enabled, error.samples.max and
//     access.token: the property only; every other: the element).
// --jar <file> tests that jar: in a copy of JMeter's bin and lib under <out>/jmeter, in place of the
// jar there (the release check passes the jar it built). --data-set 2 plays the schedule 36 times
// 25 ms apart instead of 24 times 40 ms apart (1, the default): the same checks on other numbers.
// --judge <dir> judges an earlier run folder again without JMeter. --fault no-effect judges every
// case on its control's run (a setting that has no effect): every check with a control must fail.
// --fault known-gone judges every known check as if its difference were gone: each must fail.
//
// No browser opens: every case passes -Jlive.dashboard.open.browser=false, except the open.browser
// cases, which run with java.awt.headless=true, an os.name that names no system and a PATH that
// holds only Java's own folder, so the plugin's attempt to open one is a debug line in jmeter.log and
// nothing else. Ports: free high ports from L8_BASE_PORT (47600), twenty a case, each one tried
// before use; the cases that need the documented default 7566 run only when 7566-7575 are free, and
// are skipped with the reason otherwise. A bind beyond loopback uses an address of a host-only
// interface (L8_HOST_ONLY_BIND, else a WSL, Hyper-V, VirtualBox or Docker adapter found on the
// machine), never a LAN address; with none the case is skipped with the reason.
//
// Writes <out>/results.jsonl (format F3, suite lid, family L8: one check a line, the summary last)
// and <out>/<case>/ for each run (plan.jmx, results.jtl, jmeter.log, jmeter.out, obs.json).
// Exit 0 when every check passed, 1 on a failure or a checker error, 2 when an input is unusable.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const PLAN = path.join(PROJECT, 'test-plans', 'suite-l8-settings.jmx');

// --- arguments -------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const usage = 'usage: node scripts/suite/l8-settings.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--jobs <n>] [--cases <ids>] [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--fault no-effect|known-gone]';
const judgeDir = opt('--judge', null);
const jarArg = opt('--jar', null);
const outDir = path.resolve(opt('--out', judgeDir || path.join(PROJECT, 'test-results', 'l8-settings')));
const jobs = Math.max(1, Number(opt('--jobs', '3')) || 3);
// --cases: case ids separated by commas, * standing for any text (no regular expression is built
// from the command line).
const globMatch = (pattern, text) => {
  const parts = pattern.split('*');
  if (parts.length === 1) return pattern === text;
  if (!text.startsWith(parts[0]) || !text.endsWith(parts[parts.length - 1])) return false;
  let at = parts[0].length; const stop = text.length - parts[parts.length - 1].length;
  for (const mid of parts.slice(1, -1)) { const i = text.indexOf(mid, at); if (i < 0 || i + mid.length > stop) return false; at = i + mid.length; }
  return at <= stop;
};
const casePatterns = opt('--cases', null) ? opt('--cases').split(',').map((p) => p.trim()).filter(Boolean) : null;
const caseFilter = casePatterns ? { test: (id) => casePatterns.some((p) => globMatch(p, id)) } : null;
const fault = opt('--fault', null);
if (fault && !['no-effect', 'known-gone'].includes(fault)) { console.error(usage); process.exit(2); }
const mission = opt('--mission', null);
const version = opt('--version', null);
let scope = opt('--scope', 'settings in a real JMeter') + (fault ? ` (planted fault: ${fault})` : '');
const startedAt = new Date().toISOString();
const BASE_PORT = Number(process.env.L8_BASE_PORT || 47600);
// Two data sets of the plan's schedule: 24 iterations 40 ms apart (1, the default) and 36 iterations
// 25 ms apart (2), so other row counts, error rates (Login 4 of 24 and 7 of 36), Apdex scores and slot
// fillings. A case that sizes its own run (loops, pace) keeps its size in both.
const DATA_SETS = { 1: { loops: 24, pace: 40 }, 2: { loops: 36, pace: 25 } };
let dataSet = opt('--data-set', null);
if (dataSet !== null && !DATA_SETS[dataSet]) { console.error(usage); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- JMeter and Java -------------------------------------------------------------------------
function jmeterHome() {
  const isHome = (d) => d && fs.existsSync(path.join(d, 'bin', 'ApacheJMeter.jar'));
  if (process.env.JMETER_HOME) {
    if (isHome(process.env.JMETER_HOME)) return path.resolve(process.env.JMETER_HOME);
    console.error(`l8: JMETER_HOME is ${process.env.JMETER_HOME}, which holds no bin/ApacheJMeter.jar`); process.exit(2);
  }
  const local = fs.readdirSync(PROJECT).filter((n) => /^apache-jmeter-/.test(n)).map((n) => path.join(PROJECT, n)).find(isHome);
  if (local) return local;
  console.error('l8: no JMeter: set JMETER_HOME, or put apache-jmeter-* in the project'); process.exit(2);
}
function javaExe() {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  if (process.env.JAVA_HOME && fs.existsSync(path.join(process.env.JAVA_HOME, 'bin', exe))) return path.join(process.env.JAVA_HOME, 'bin', exe);
  for (const d of (process.env.PATH || '').split(path.delimiter)) if (d && fs.existsSync(path.join(d, exe))) return path.join(d, exe);
  console.error('l8: no java on PATH or in JAVA_HOME'); process.exit(2);
}

// --jar: a copy of JMeter's bin and lib under <out>/jmeter, its lib/ext holding the given jar in place of
// any jmeter-live-dashboard jar, so the jar just built is the one tested and the JMeter it came from is
// never changed. Made again only when the jar differs.
// dest and tag let family L7 (l7-lifecycle.mjs) make its own copy the same way.
function privateHome(home, jar, dest = path.join(outDir, 'jmeter'), tag = 'l8') {
  if (!fs.existsSync(jar)) { console.error(`${tag}: no jar at ${jar}`); process.exit(2); }
  const stamp = path.join(dest, `${tag}-jar.sha256`);
  const sha = crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex');
  if (!(fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === sha)) {
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    fs.cpSync(path.join(home, 'lib'), path.join(dest, 'lib'), { recursive: true });
    const bin = path.join(dest, 'bin'); fs.mkdirSync(bin);
    for (const n of fs.readdirSync(path.join(home, 'bin'))) if (/\.(jar|properties|bat|xml|parameters|conf)$|^jmeter(-server)?$/.test(n)) fs.cpSync(path.join(home, 'bin', n), path.join(bin, n));
    for (const n of fs.readdirSync(path.join(dest, 'lib', 'ext'))) if (/^jmeter-live-dashboard-.*\.jar$/.test(n)) fs.rmSync(path.join(dest, 'lib', 'ext', n));
    fs.copyFileSync(jar, path.join(dest, 'lib', 'ext', path.basename(jar)));
    fs.writeFileSync(stamp, sha);
  }
  console.log(`[${tag}] testing ${path.basename(jar)} (sha256 ${sha.slice(0, 12)}) in a copy of ${home}`);
  return dest;
}

// A host-only address for the bind beyond loopback: never one a LAN can reach.
function hostOnlyAddress() {
  if (process.env.L8_HOST_ONLY_BIND) return process.env.L8_HOST_ONLY_BIND;
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (!/wsl|hyper-v|vethernet|virtualbox|vboxnet|docker|vmnet/i.test(name)) continue;
    const a = (addrs || []).find((x) => x.family === 'IPv4' && !x.internal);
    if (a) return a.address;
  }
  return null;
}

// --- the cases -------------------------------------------------------------------------------
// element: the listener element's values (written into the plan); J: the -J properties; jvm: Java
// options. {P} and {Q} are the case's two free port ranges, {P+1} the port after {P}. Every case
// gets -Jlive.dashboard.port={P} (unless it sets the port another way), open.browser=false (unless
// browser: true) and idle.timeout=4 (unless it sets the idle timeout), so it ends a few seconds
// after its run. loops and pace size the run (by default the data set's: 24 iterations of 9 samples,
// 40 ms apart, about 9 s, in data set 1).
const LISTENER_DEBUG = '-Lcom.jmeterinsight.livedashboard.plugin.LiveDashboardListener=DEBUG';
const NO_BROWSER_JVM = ['-Djava.awt.headless=true', '-Dos.name=LID-L8-no-browser'];
const TOKEN16 = 'L8own.token_16~-';
const CASES = [
  { id: 'base', title: 'no setting given: the defaults, on port {P}' },
  // port (LID-P-001)
  { id: 'port-default', title: 'no port anywhere: the documented default 7566', noPort: true, needs7566: true },
  { id: 'port-J', title: 'Port field cleared, -J port {Q}', element: { 'live.dashboard.port': '' }, J: { 'live.dashboard.port': '{Q}' } },
  { id: 'port-element-vs-J', title: 'element port {Q}, -J port {P}', element: { 'live.dashboard.port': '{Q}' }, J: { 'live.dashboard.port': '{P}' } },
  { id: 'port-busy', title: 'port {P} taken by another program', holdPort: true },
  { id: 'port-element-word', title: "element port 'abc', -J port {Q}", element: { 'live.dashboard.port': 'abc' }, J: { 'live.dashboard.port': '{Q}' } },
  { id: 'port-J-word', title: "-J port 'abc', no element value", noPort: true, J: { 'live.dashboard.port': 'abc' }, needs7566: true },
  // bind (LID-P-002)
  { id: 'bind-element', title: 'element bind 127.0.0.1, no -J', element: { 'live.dashboard.bind': '127.0.0.1' } },
  { id: 'bind-J-vs-element', title: 'element bind localhost (as the GUI saves it), -J bind 127.0.0.1', element: { 'live.dashboard.bind': 'localhost' }, J: { 'live.dashboard.bind': '127.0.0.1' } },
  { id: 'bind-host-only', title: 'bind beyond loopback (a host-only interface), no access token', hostOnly: true, J: { 'live.dashboard.bind': '{HOST}' } },
  { id: 'bind-host-only-not-required', title: 'bind beyond loopback, access.token=not_required', hostOnly: true, J: { 'live.dashboard.bind': '{HOST}', 'live.dashboard.access.token': 'not_required' } },
  { id: 'bind-not-here', title: 'bind 192.0.2.1, an address of no interface here', J: { 'live.dashboard.bind': '192.0.2.1' }, expectNoDashboard: true },
  { id: 'bind-unresolvable', title: 'bind no-such-host.invalid, a name that resolves to nothing', J: { 'live.dashboard.bind': 'no-such-host.invalid' }, expectNoDashboard: true },
  // access token (LID-P-013)
  { id: 'token-generate', title: 'access.token=generate', J: { 'live.dashboard.access.token': 'generate' } },
  { id: 'token-own', title: `access.token = a token of 16 characters (${TOKEN16})`, J: { 'live.dashboard.access.token': TOKEN16 } },
  { id: 'token-15', title: 'access.token = 15 characters, one short', J: { 'live.dashboard.access.token': 'L8short.token15' } },
  { id: 'token-bad-char', title: "access.token = 16 characters with a '/'", J: { 'live.dashboard.access.token': 'L8bad/token-16ch' } },
  { id: 'token-empty', title: 'access.token given empty (-Jlive.dashboard.access.token=)', J: { 'live.dashboard.access.token': '' } },
  { id: 'token-element', title: 'access.token=generate in the element only', element: { 'live.dashboard.access.token': 'generate' } },
  // open.browser (LID-P-006): no browser can open in these runs, the attempt is a debug line
  { id: 'browser-default', title: 'open.browser nowhere: the default true', browser: true },
  { id: 'browser-element-false', title: 'element open.browser false, no -J', browser: true, element: { 'live.dashboard.open.browser': 'false' } },
  { id: 'browser-J-false-vs-element', title: 'element open.browser true (as the GUI saves it), -J false', browser: true, element: { 'live.dashboard.open.browser': 'true' }, J: { 'live.dashboard.open.browser': 'false' } },
  { id: 'browser-J-true-vs-element', title: 'element open.browser false, -J true', browser: true, element: { 'live.dashboard.open.browser': 'false' }, J: { 'live.dashboard.open.browser': 'true' } },
  { id: 'browser-J-yes', title: '-J open.browser=yes, no element value', browser: true, J: { 'live.dashboard.open.browser': 'yes' } },
  // update interval (LID-P-003)
  { id: 'interval-J-1', title: '-J update.interval=1', J: { 'live.dashboard.update.interval': '1' } },
  { id: 'interval-element-vs-J', title: 'element update.interval 5, -J 1', element: { 'live.dashboard.update.interval': '5' }, J: { 'live.dashboard.update.interval': '1' }, loops: 40, pace: 50 },
  { id: 'interval-J-1000', title: '-J update.interval=1000 (the old millisecond unit)', J: { 'live.dashboard.update.interval': '1000' } },
  { id: 'interval-J-999', title: '-J update.interval=999 (just below the millisecond rule)', J: { 'live.dashboard.update.interval': '999' } },
  { id: 'interval-J-0', title: '-J update.interval=0', J: { 'live.dashboard.update.interval': '0' } },
  { id: 'interval-element-0', title: 'element update.interval 0, -J 3', element: { 'live.dashboard.update.interval': '0' }, J: { 'live.dashboard.update.interval': '3' } },
  { id: 'interval-J-word', title: "-J update.interval='fast'", J: { 'live.dashboard.update.interval': 'fast' } },
  { id: 'interval-element-word', title: "element update.interval 'fast', -J 3", element: { 'live.dashboard.update.interval': 'fast' }, J: { 'live.dashboard.update.interval': '3' } },
  // history (LID-P-004)
  { id: 'history-90', title: '-J window.max=90 on a run of about 150 s', J: { 'live.dashboard.window.max': '90' }, loops: 160, pace: 100, long: true },
  { id: 'history-30', title: '-J window.max=30, below the 60 s minimum', J: { 'live.dashboard.window.max': '30' } },
  { id: 'history-0', title: '-J window.max=0', J: { 'live.dashboard.window.max': '0' } },
  { id: 'history-element-vs-J', title: 'element window.max 120, -J 90', element: { 'live.dashboard.window.max': '120' }, J: { 'live.dashboard.window.max': '90' } },
  { id: 'history-element-word', title: "element window.max 'hour', -J 90", element: { 'live.dashboard.window.max': 'hour' }, J: { 'live.dashboard.window.max': '90' } },
  // hide patterns (LID-P-005)
  { id: 'hide-J', title: "-J hide.patterns='Setup*'", J: { 'live.dashboard.hide.patterns': 'Setup*' } },
  { id: 'hide-element-vs-J', title: "element hide.patterns 'Login', -J 'Setup*'", element: { 'live.dashboard.hide.patterns': 'Login' }, J: { 'live.dashboard.hide.patterns': 'Setup*' } },
  { id: 'hide-glob', title: "-J hide.patterns='?ome page,[Setup]*' (one character, and brackets as text)", J: { 'live.dashboard.hide.patterns': '?ome page,[Setup]*' } },
  { id: 'hide-J-empty', title: '-J hide.patterns= (empty)', J: { 'live.dashboard.hide.patterns': '' } },
  // SLA (LID-P-007, P-008)
  { id: 'sla-p95-J', title: '-J sla.default.p95=1000', J: { 'live.dashboard.sla.default.p95': '1000' } },
  { id: 'sla-p95-element-vs-J', title: 'element sla.default.p95 1000, -J 3000', element: { 'live.dashboard.sla.default.p95': '1000' }, J: { 'live.dashboard.sla.default.p95': '3000' } },
  { id: 'sla-p95-J-3000', title: '-J sla.default.p95=3000', J: { 'live.dashboard.sla.default.p95': '3000' } },
  { id: 'sla-p95-unit', title: "-J sla.default.p95='1000ms'", J: { 'live.dashboard.sla.default.p95': '1000ms' } },
  { id: 'sla-error-J', title: '-J sla.default.errorRate=20', J: { 'live.dashboard.sla.default.errorRate': '20' } },
  { id: 'sla-error-element-vs-J', title: 'element sla.default.errorRate 20, -J 50', element: { 'live.dashboard.sla.default.errorRate': '20' }, J: { 'live.dashboard.sla.default.errorRate': '50' } },
  { id: 'sla-error-J-50', title: '-J sla.default.errorRate=50', J: { 'live.dashboard.sla.default.errorRate': '50' } },
  // Apdex (LID-P-009, P-014, P-015)
  { id: 'apdex-J', title: '-J apdex.threshold=100', J: { 'live.dashboard.apdex.threshold': '100' } },
  { id: 'apdex-J-word', title: '-J apdex.threshold=fast', J: { 'live.dashboard.apdex.threshold': 'fast' } },
  { id: 'apdex-element-vs-J', title: 'element apdex.threshold 100, -J 1000', element: { 'live.dashboard.apdex.threshold': '100' }, J: { 'live.dashboard.apdex.threshold': '1000' } },
  { id: 'apdex-jmeter-T', title: "-J JMeter's apdex_satisfied_threshold=1000", J: { 'jmeter.reportgenerator.apdex_satisfied_threshold': '1000' } },
  { id: 'apdex-lid-over-jmeter', title: "-J apdex.threshold=100 and JMeter's apdex_satisfied_threshold=1000", J: { 'live.dashboard.apdex.threshold': '100', 'jmeter.reportgenerator.apdex_satisfied_threshold': '1000' } },
  { id: 'apdex-jmeter-F', title: "-J JMeter's apdex_tolerated_threshold=1000", J: { 'jmeter.reportgenerator.apdex_tolerated_threshold': '1000' } },
  // error records (LID-P-010)
  { id: 'errors-5', title: '-J error.samples.max=5', J: { 'live.dashboard.error.samples.max': '5' } },
  { id: 'errors-0', title: '-J error.samples.max=0', J: { 'live.dashboard.error.samples.max': '0' } },
  { id: 'errors-negative', title: '-J error.samples.max=-1', J: { 'live.dashboard.error.samples.max': '-1' } },
  { id: 'errors-element', title: 'element error.samples.max 5, no -J', element: { 'live.dashboard.error.samples.max': '5' } },
  // idle timeout (LID-P-011): no tab is opened, so the countdown starts at the test's end
  { id: 'idle-3', title: '-J idle.timeout=3, no tab', J: { 'live.dashboard.idle.timeout': '3' }, noSse: true },
  { id: 'idle-10', title: '-J idle.timeout=10, no tab', J: { 'live.dashboard.idle.timeout': '10' }, noSse: true },
  { id: 'idle-0', title: '-J idle.timeout=0, no tab: JMeter is stopped by this script 15 s after the end', J: { 'live.dashboard.idle.timeout': '0' }, noSse: true, keepAlive: 15000 },
  { id: 'idle-element-vs-J', title: 'element idle.timeout 3, -J 10, no tab', element: { 'live.dashboard.idle.timeout': '3' }, J: { 'live.dashboard.idle.timeout': '10' }, noSse: true },
  { id: 'idle-element-word', title: "element idle.timeout 'soon', -J 3, no tab", element: { 'live.dashboard.idle.timeout': 'soon' }, J: { 'live.dashboard.idle.timeout': '3' }, noSse: true },
  // enabled (LID-P-012)
  { id: 'disabled', title: '-J enabled=false', element: { 'live.dashboard.port': '{P}' }, J: { 'live.dashboard.enabled': 'false' }, expectNoDashboard: true },
  { id: 'disabled-element', title: 'element enabled false, no -J', element: { 'live.dashboard.enabled': 'false' } },
  { id: 'enabled-J-no', title: '-J enabled=no', J: { 'live.dashboard.enabled': 'no' } },
  // the test's name (LID-P-016)
  { id: 'name-J', title: '-JtestPlanName="L8 settings, named run"', J: { testPlanName: 'L8 settings, named run' } },
  { id: 'name-blank', title: '-JtestPlanName of spaces only', J: { testPlanName: '   ' } },
  // JMeter's timestamp (LID-P-017)
  { id: 'timestamp-end', title: '-Jsampleresult.timestamp.start=false (the results file writes end times)', J: { 'sampleresult.timestamp.start': 'false' } },
  // the test switch (LID-P-019): Shutdown with and without it
  { id: 'shutdown', title: 'Shutdown (POST /api/stop-now with the page\'s token) 3 s into a run of about 60 s', loops: 160, pace: 40, shutdownAt: 3000 },
  // JMeter's distributed sample sender (LID-P-018): one jmeter-server on 127.0.0.1 ({Q}, its RMI bound to
  // loopback), this JMeter its controller
  { id: 'remote-batch', title: "a distributed run (one jmeter-server on 127.0.0.1), JMeter's default sample sender", remote: {} },
  { id: 'remote-asynch', title: 'the same distributed run with -Jmode=StrippedAsynch on the controller', remote: { mode: 'StrippedAsynch' } },
  // the listener panel (LID-P-004): a plan's window.max shown in the GUI's minutes field and saved back, headless
  { id: 'history-panel', title: 'plans with window.max 90, 150, 30 and 3600 s opened in the listener panel and saved', panel: ['90', '150', '30', '3600'] },
  // Windows PowerShell 5.1 splits an unquoted -J at its first dot (LID's docs/TESTING.md, CLAUDE.md "Windows notes")
  { id: 'powershell-unquoted', title: 'jmeter.bat from Windows PowerShell, -Jlive.dashboard.update.interval=5 unquoted (the other -J quoted)', powershell: 'unquoted', J: { 'live.dashboard.update.interval': '5' } },
  { id: 'powershell-quoted', title: "jmeter.bat from Windows PowerShell, '-Jlive.dashboard.update.interval=5' quoted", powershell: 'quoted', J: { 'live.dashboard.update.interval': '5' } },
  { id: 'shutdown-test-mode', title: 'the same Shutdown with the Java property live.dashboard.test.mode=true', loops: 160, pace: 40, shutdownAt: 3000, jvm: ['-Dlive.dashboard.test.mode=true'] },
];

// --- the checks -------------------------------------------------------------------------------
// Each: the map row, the case, the control (the run whose same check must fail; null: none), what is
// checked, the documented rule it holds the run to, and f(o, x) -> { expected, actual, ok }: o is
// what a run left, x the case being judged (its ports and address), so a control is judged against
// the case's own expectations.
const DOC = {
  readme: 'README.md "Configuration"',
  t10: 'docs/Tutorial/10-Configuration.md',
  prec: 'docs/Tutorial/10-Configuration.md "Property Precedence"',
  feat: 'docs/FEATURES.md',
  samplers: 'docs/Tutorial/04-Samplers-Tab.md "SLA" (PASS under 80 %, WARN 80 to 100 %, FAIL over)',
  apdex: "Tutorial 10: Apdex T in ms, F is JMeter's apdex_tolerated_threshold; FEATURES: (satisfied + tolerating / 2) / samples, every row, successes up to T satisfied, up to F tolerating",
  code: 'the code says the rule; the docs are silent (the working answer of M-WIR-SETTINGS-01, call C5: a value that cannot be used is warned about and the default stands)',
};
const LABELS = ['Home page', 'Login', 'Search', 'Report', 'Checkout', 'JSR223 helper', 'Debug probe', '[Setup] Login', 'Setup step'];
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const r = (expected, actual, ok) => ({ expected, actual, ok: ok === undefined ? eq(expected, actual) : !!ok });
const answered = (o) => o.found ?? null;
const startUrl = (o) => { const m = /Live Dashboard \S+ started: (\S+)/.exec(o.log || ''); return m ? m[1] : null; };
const logHas = (o, re) => re.test(o.log || '');
const logLine = (o, re) => ((o.log || '').split(/\r?\n/).find((l) => re.test(l)) || null);
const cfg = (o, k) => (o.config ? o.config[k] : undefined);
const cu = (o) => o.catchup || {};
const apdexOf = (o) => (o.catchup && o.catchup.cumulativeStats ? o.catchup.cumulativeStats.apdex : undefined);
const round4 = (v) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v);
const sla = (o, label, key) => { const s = cu(o).slaStatus; return s && s[label] ? s[label][key] : undefined; };
const hidden = (o) => (cu(o).hiddenSamplers ? [...cu(o).hiddenSamplers].sort() : undefined);
const records = (o) => cu(o).recentErrors;
const failedRows = (o) => (o.jtl || []).filter((x) => !x.success);
const browserAttempt = (o) => logHas(o, /Could not auto-open browser/);
const tokenOf = (o) => { const u = startUrl(o); const m = u && /[?&]token=([^&\s]+)/.exec(u); return m ? m[1] : null; };
const secondsBetween = (o, a, b) => { const ta = logTime(logLine(o, a)); const tb = logTime(logLine(o, b)); return ta != null && tb != null ? (tb - ta) / 1000 : null; };
// JMeter writes jmeter.log in its JVM's time zone. L7 and L8 give their JVMs none, so it is the host's, unless
// JAVA_TOOL_OPTIONS (or _JAVA_OPTIONS, or JVM_ARGS for jmeter.bat) sets -Duser.timezone=UTC, as the test system runs
// every JVM: then the log is in UTC, and reading it as the host's time put every log time off by the host's offset
// (M-LID-SELFTEST-02: LID-L7-019 read "exit 0, 7207 s" on a correct run, on a host two hours ahead of UTC).
const LOG_IN_UTC = /(^|\s)-Duser\.timezone=(UTC|GMT|Z|Etc\/UTC|Etc\/GMT)(\s|$)/
  .test([process.env.JAVA_TOOL_OPTIONS, process.env._JAVA_OPTIONS, process.env.JVM_ARGS].filter(Boolean).join(' '));
function logTime(line) {
  const m = line && /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d),(\d{3})/.exec(line);
  if (!m) return null;
  const p = [+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]];
  return LOG_IN_UTC ? Date.UTC(...p) : new Date(...p).getTime();
}
// Apdex worked out from the results file: every row, successes up to T satisfied, up to F tolerating.
function apdexFromJtl(o, T, F) {
  const rows = o.jtl || [];
  if (!rows.length) return null;
  let s = 0; let t = 0;
  for (const x of rows) if (x.success) { if (x.elapsed <= T) s++; else if (x.elapsed <= F) t++; }
  return round4((s + t / 2) / rows.length);
}
// The dashboard's Apdex T, F and score against the score worked out from the results file with T and F.
function apdexCheck(o, T, F) {
  const c = cu(o).cumulativeStats || {};
  const want = apdexFromJtl(o, T, F);
  return r({ T, F, apdex: want }, { T: c.apdexThreshold ?? null, F: c.apdexToleratedThreshold ?? null, apdex: round4(c.apdex) ?? null }, want != null && c.apdexThreshold === T && c.apdexToleratedThreshold === F && round4(c.apdex) === want);
}
// The live slots of the catch-up against the results file, by each sample's end (or by the
// timestamp as the run wrote it, when the run says its timestamp is the end): every closed slot's
// count per sampler. Returns { slots, mismatches, first }.
function slotsAgainstJtl(o, interval, timestampIsEnd) {
  const buckets = cu(o).recentBuckets || [];
  const want = new Map();
  for (const x of o.jtl || []) {
    const end = timestampIsEnd ? x.ts : x.ts + x.elapsed + x.idle;
    const k = Math.floor(end / interval) * interval;
    if (!want.has(k)) want.set(k, {});
    want.get(k)[x.label] = (want.get(k)[x.label] || 0) + 1;
  }
  let mismatches = 0; const first = [];
  for (const b of buckets) {
    const got = {};
    for (const [label, row] of Object.entries(b.samplers || {})) if (row.samples > 0) got[label] = row.samples;
    const exp = want.get(b.timestamp) || {};
    if (!eq(sortObj(got), sortObj(exp))) { mismatches++; if (first.length < 2) first.push({ slot: b.timestamp, expected: exp, actual: got }); }
  }
  const covered = buckets.reduce((n, b) => n + Object.values(b.samplers || {}).reduce((m, row) => m + (row.samples || 0), 0), 0);
  return { slots: buckets.length, mismatches, first, covered, rows: (o.jtl || []).length };
}
const sortObj = (m) => Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1)));
const spacing = (o) => { const ts = (cu(o).recentBuckets || []).map((b) => b.timestamp); const d = new Set(); for (let i = 1; i < ts.length; i++) d.add(ts[i] - ts[i - 1]); return [...d].sort((a, b) => a - b); };
// The plugin's stderr line for a dashboard that did not start (null when there is none).
const notStartedLine = (o) => { const m = /Live Dashboard: NOT started[^\r\n]*/.exec(o.out || ''); return m ? m[0] : null; };
const completeJtl = (o, loops) => {
  const rows = o.jtl || [];
  const by = {}; for (const x of rows) by[x.label] = (by[x.label] || 0) + 1;
  return { rows: rows.length, labels: Object.keys(by).length, each: [...new Set(Object.values(by))] };
};

const CHECKS = [
  // --- port, LID-P-001
  { id: 'LID-L8-001', row: 'LID-P-001', case: 'port-default', control: 'base', what: 'no port in the element or -J: the dashboard answers on 7566', rule: `${DOC.readme}: port default 7566`,
    f: (o) => r(7566, answered(o)) },
  { id: 'LID-L8-002', row: 'LID-P-001', case: 'port-J', control: 'base', what: 'Port field cleared: -J live.dashboard.port is used', rule: `${DOC.prec}: clearing the Port field hands control back to -J`,
    f: (o, x) => r(x.Q, answered(o)) },
  { id: 'LID-L8-003', row: 'LID-P-001', case: 'port-J', control: 'base', what: "the start line of jmeter.log names the port it answers on", rule: `${DOC.feat}: "the log is the only place that records which"`,
    f: (o, x) => r(`http://localhost:${x.Q}`, startUrl(o)) },
  { id: 'LID-L8-004', row: 'LID-P-001', case: 'port-element-vs-J', control: 'base', what: 'element port and -J port both given: the element wins', rule: `${DOC.prec}: the element's own value wins, -J is the fallback`,
    f: (o, x) => r(x.Q, answered(o)) },
  { id: 'LID-L8-005', row: 'LID-P-001', case: 'port-busy', control: 'base', what: 'the port is taken: the dashboard moves to the next one', rule: `${DOC.t10}: "Auto-increments to next available port" ; ${DOC.feat}`,
    f: (o, x) => r(x.P + 1, answered(o)) },
  { id: 'LID-L8-006', row: 'LID-P-001', case: 'port-busy', control: 'base', what: "the move is logged: 'Port N was in use, using port N+1 instead'", rule: `${DOC.feat}: logs "Port 7566 was in use, using port 7567 instead"`,
    f: (o, x) => r(`Port ${x.P} was in use, using port ${x.P + 1} instead`, (logLine(o, /was in use, using port/) || '').replace(/^.*?(Port \d+ was in use.*)$/, '$1').trim() || null) },
  { id: 'LID-L8-007', row: 'LID-P-001', case: 'port-element-word', control: 'port-J', what: "element port 'abc' (not a number): jmeter.log says the value cannot be used", rule: DOC.code, known: 'C-0145',
    f: (o) => r('a warning naming live.dashboard.port', logLine(o, /WARN.*live\.dashboard\.port/) ? 'a warning naming live.dashboard.port' : 'no word in jmeter.log') },
  { id: 'LID-L8-008', row: 'LID-P-001', case: 'port-element-word', control: 'port-element-vs-J', what: "element port 'abc': the dashboard falls back to -J", rule: DOC.code,
    f: (o, x) => r(x.Q, answered(o)) },
  { id: 'LID-L8-009', row: 'LID-P-001', case: 'port-J-word', control: 'port-J', what: "-J port 'abc': the default 7566 stands", rule: DOC.code,
    f: (o) => r(7566, answered(o)) },
  { id: 'LID-L8-010', row: 'LID-P-001', case: 'port-J-word', control: 'base', what: "-J port 'abc': jmeter.log says the value cannot be used", rule: DOC.code,
    f: (o) => r('a warning naming live.dashboard.port', logLine(o, /WARN.*live\.dashboard\.port/) ? 'a warning naming live.dashboard.port' : 'no word in jmeter.log') },
  // --- bind, LID-P-002
  { id: 'LID-L8-011', row: 'LID-P-002', case: 'bind-element', control: 'base', what: 'element bind 127.0.0.1, no -J: the element is used (start line)', rule: `${DOC.prec}; ${DOC.t10}: Bind Address`,
    f: (o, x) => r(`http://127.0.0.1:${x.P}`, startUrl(o)) },
  { id: 'LID-L8-012', row: 'LID-P-002', case: 'bind-J-vs-element', control: 'base', what: 'element bind localhost, -J 127.0.0.1: -J wins (start line)', rule: `${DOC.prec}: bind and open.browser are the exceptions, -J beats the saved element value`,
    f: (o, x) => r(`http://127.0.0.1:${x.P}`, startUrl(o)) },
  { id: 'LID-L8-013', row: 'LID-P-002', case: 'base', control: 'bind-host-only', what: 'on the default localhost bind a request whose Host is another name gets 403', rule: `${DOC.t10} "Tips": on the localhost bind any other host name gets a 403`,
    f: (o) => r(403, o.codes ? o.codes.otherHost : null) },
  { id: 'LID-L8-014', row: 'LID-P-002', case: 'bind-host-only', control: 'base', what: 'bound beyond loopback, no access token: jmeter.log warns that anyone who can reach the port can read the run and stop JMeter', rule: `${DOC.t10}: "jmeter.log says so at start"`,
    f: (o, x) => r(true, (o.log || '').includes(`bound to ${x.HOST} and has no access link`)) },
  { id: 'LID-L8-015', row: 'LID-P-002', case: 'bind-host-only', control: 'base', what: 'bound beyond loopback: the dashboard answers on that address, and to any Host', rule: `${DOC.t10}: "type the address of one interface"; the Host check is the localhost bind's`,
    f: (o) => r([200, 200], [o.codes ? o.codes.plain : null, o.codes ? o.codes.otherHost : null]) },
  { id: 'LID-L8-016', row: 'LID-P-002', case: 'bind-not-here', control: 'base', what: 'a bind address of no interface here: no dashboard, the reason on stderr and in jmeter.log, and the run goes on', rule: `${DOC.feat}: the failure "is printed to stderr as Live Dashboard: NOT started"; code: the message names the address`,
    f: (o) => r([true, true, null], [/Live Dashboard: NOT started \(Could not start the dashboard on 192\.0\.2\.1/.test(o.out || ''), logHas(o, /no network interface on this machine has address 192\.0\.2\.1/), answered(o)]) },
  { id: 'LID-L8-017', row: 'LID-P-002', case: 'bind-not-here', control: null, what: 'a bind address of no interface here: the results file is complete (9 samplers, each once an iteration) and JMeter exits 0', rule: 'a dashboard that cannot start must not cost the run (LiveDashboardListener.startDashboard)',
    f: (o, x) => r({ rows: 9 * x.loops, labels: 9, each: [x.loops], exit: 0 }, { ...completeJtl(o), exit: o.exitCode }) },
  { id: 'LID-L8-018', row: 'LID-P-002', case: 'bind-not-here', control: 'base', what: 'the stderr line "Live Dashboard: NOT started" is ASCII only, so a Windows console prints it as written', rule: 'LiveDashboardListener.startDashboard: "ASCII only: System.err encodes with the platform default charset, and a Windows console at cp437/cp850 turns a dash or any other non-ASCII character into mojibake"', known: 'C-0147',
    f: (o) => { const l = notStartedLine(o); return r('a NOT started line of ASCII only', l === null ? 'no NOT started line' : (/[^\x20-\x7e]/.test(l) ? `non-ASCII at "${l.slice(Math.max(0, l.search(/[^\x20-\x7e]/) - 12), l.search(/[^\x20-\x7e]/) + 14)}"` : 'a NOT started line of ASCII only')); } },
  { id: 'LID-L8-019', row: 'LID-P-002', case: 'bind-unresolvable', control: 'base', what: 'a bind name that resolves to nothing: no dashboard, an ASCII "NOT started" line on stderr, and the run goes on', rule: `${DOC.feat}: the failure "is printed to stderr as Live Dashboard: NOT started"`,
    f: (o) => { const l = notStartedLine(o); return r([true, true, null], [l !== null, l !== null && !/[^\x20-\x7e]/.test(l), answered(o)]); } },
  { id: 'LID-L8-020', row: 'LID-P-002', case: 'bind-unresolvable', control: null, what: 'a bind name that resolves to nothing: the results file is complete and JMeter exits 0', rule: 'a dashboard that cannot start must not cost the run (LiveDashboardListener.startDashboard)',
    f: (o, x) => r({ rows: 9 * x.loops, labels: 9, each: [x.loops], exit: 0 }, { ...completeJtl(o), exit: o.exitCode }) },
  // --- access token, LID-P-013
  { id: 'LID-L8-021', row: 'LID-P-013', case: 'token-generate', control: 'base', what: 'access.token=generate: the start line carries a 48-character token', rule: `${DOC.t10}: "generate makes an access link ... prints it on the start line"; README`,
    f: (o) => r(true, /^[0-9a-f]{48}$/.test(tokenOf(o) || ''), /^[0-9a-f]{48}$/.test(tokenOf(o) || '')) },
  { id: 'LID-L8-022', row: 'LID-P-013', case: 'token-generate', control: 'base', what: 'with an access link: 401 without it, 200 with the header, 302 and the cookie for /?token=', rule: `${DOC.t10} "The access link": without the link "This dashboard needs its access link"; a script sends the token in a header`,
    f: (o) => r([401, 200, 302, true], o.codes ? [o.codes.plain, o.codes.withToken, o.codes.tokenLink, o.codes.cookie] : null) },
  { id: 'LID-L8-023', row: 'LID-P-013', case: 'token-own', control: 'base', what: 'a token of your own of 16 characters is the link: printed on the start line, asked for', rule: `${DOC.t10}: "A token of your own (16 to 128 letters, digits, -, _, ., ~)"`,
    f: (o) => r([TOKEN16, 401, 200], [tokenOf(o), o.codes ? o.codes.plain : null, o.codes ? o.codes.withToken : null]) },
  { id: 'LID-L8-024', row: 'LID-P-013', case: 'token-15', control: 'token-own', what: 'a token of 15 characters cannot be used: a generated token instead, and jmeter.log says why', rule: `${DOC.t10} (16 to 128); AccessLink: a value that is no usable token becomes a generated one, with a note`,
    f: (o) => r([true, true], [/^[0-9a-f]{48}$/.test(tokenOf(o) || ''), logHas(o, /live\.dashboard\.access\.token cannot be used as a token/)]) },
  { id: 'LID-L8-025', row: 'LID-P-013', case: 'token-bad-char', control: 'token-own', what: "a token with a '/' cannot be used: a generated token instead, and jmeter.log says why", rule: `${DOC.t10} (letters, digits, -, _, ., ~)`,
    f: (o) => r([true, true], [/^[0-9a-f]{48}$/.test(tokenOf(o) || ''), logHas(o, /live\.dashboard\.access\.token cannot be used as a token/)]) },
  { id: 'LID-L8-026', row: 'LID-P-013', case: 'token-empty', control: 'token-generate', what: 'access.token given empty counts as not set: open on localhost, no token on the start line', rule: `${DOC.t10} "In a pipeline": an empty value counts as not set`,
    f: (o) => r([null, 200], [tokenOf(o), o.codes ? o.codes.plain : null]) },
  { id: 'LID-L8-027', row: 'LID-P-013', case: 'token-element', control: 'token-generate', what: 'access.token in the element only is not read: no access link', rule: `${DOC.t10}: "A -J property only; it is never saved in a plan"`,
    f: (o) => r([null, 200], [tokenOf(o), o.codes ? o.codes.plain : null]) },
  { id: 'LID-L8-028', row: 'LID-P-013', case: 'bind-host-only-not-required', control: 'bind-host-only', what: 'bound beyond loopback with access.token=not_required: no warning', rule: `${DOC.t10}: "not_required states that this is intended and silences the warning"`,
    f: (o, x) => r(false, (o.log || '').includes(`bound to ${x.HOST} and has no access link`)) },
  { id: 'LID-L8-029', row: 'LID-P-013', case: 'token-generate', control: null, what: "the end-of-run line gives the dashboard's address with its access link", rule: `${DOC.t10}: the link is what reaches the dashboard`, known: 'F-091',
    f: (o) => { const l = logLine(o, /Dashboard remains at/); const t = tokenOf(o); return r(true, !!(l && t && l.includes(t)), !!(l && t && l.includes(t))); } },
  // --- open.browser, LID-P-006
  { id: 'LID-L8-030', row: 'LID-P-006', case: 'browser-default', control: 'browser-element-false', what: 'open.browser nowhere: the default true, the dashboard tries to open a browser', rule: `${DOC.readme}: open.browser default true`,
    f: (o) => r(true, browserAttempt(o)) },
  { id: 'LID-L8-031', row: 'LID-P-006', case: 'browser-element-false', control: 'browser-default', what: 'element open.browser false, no -J: no browser', rule: DOC.prec,
    f: (o) => r(false, browserAttempt(o)) },
  { id: 'LID-L8-032', row: 'LID-P-006', case: 'browser-J-false-vs-element', control: 'browser-default', what: 'element true (as the GUI saves it), -J false: -J wins, no browser', rule: `${DOC.prec}: the exception, -J beats the saved element value`,
    f: (o) => r(false, browserAttempt(o)) },
  { id: 'LID-L8-033', row: 'LID-P-006', case: 'browser-J-true-vs-element', control: 'browser-element-false', what: 'element false, -J true: -J wins, a browser is opened', rule: `${DOC.prec}: the exception`,
    f: (o) => r(true, browserAttempt(o)) },
  { id: 'LID-L8-034', row: 'LID-P-006', case: 'browser-J-yes', control: 'browser-J-false-vs-element', what: '-J open.browser=yes: read as true (a browser is opened), or a warning names the value', rule: `${DOC.code}; WIR's rundata=yes read as off without a word is F-093`, known: 'C-0148',
    f: (o) => { const ok = browserAttempt(o) || logHas(o, /WARN.*open\.browser/); return r('a browser opened, or a warning', ok ? 'a browser opened, or a warning' : 'no browser, no word', ok); } },
  // --- update interval, LID-P-003
  { id: 'LID-L8-035', row: 'LID-P-003', case: 'interval-J-1', control: 'base', what: '-J update.interval=1: one-second updates (/api/config and the catch-up)', rule: `${DOC.t10}: Data push interval in seconds`,
    f: (o) => r([1000, 1000], [cfg(o, 'updateIntervalMs'), cu(o).interval]) },
  { id: 'LID-L8-036', row: 'LID-P-003', case: 'interval-J-1', control: 'base', what: '-J update.interval=1: the live slots are one second apart', rule: `${DOC.t10}; CLAUDE.md: slots at the update interval, aligned to the clock`,
    f: (o) => r([1000], spacing(o)) },
  { id: 'LID-L8-037', row: 'LID-P-003', case: 'interval-J-1', control: 'interval-element-vs-J', what: "-J update.interval=1: every live slot holds the results file's samples that ended in that second", rule: 'a sample belongs to the slot holding its end time (CLAUDE.md, "Slots follow JMeter\'s timing model")',
    f: (o) => { const s = slotsAgainstJtl(o, 1000, false); return r({ mismatches: 0, covered: s.rows }, { mismatches: s.mismatches, covered: s.covered }, s.slots > 3 && s.mismatches === 0 && s.covered === s.rows); } },
  { id: 'LID-L8-038', row: 'LID-P-003', case: 'interval-element-vs-J', control: 'interval-J-1', what: 'element update.interval 5, -J 1: the element wins, five-second slots', rule: DOC.prec,
    f: (o) => r([5000, 5000], [cfg(o, 'updateIntervalMs'), cu(o).interval]) },
  { id: 'LID-L8-039', row: 'LID-P-003', case: 'interval-J-1000', control: 'base', what: '-J update.interval=1000: read as milliseconds, one-second updates', rule: `${DOC.t10}: "A value of 1000 or more is read as milliseconds"`,
    f: (o) => r([1000, [1000]], [cfg(o, 'updateIntervalMs'), spacing(o)]) },
  { id: 'LID-L8-040', row: 'LID-P-003', case: 'interval-J-1000', control: 'interval-J-1', what: '-J update.interval=1000: jmeter.log says it was read as milliseconds and names 1 (seconds)', rule: 'LiveDashboardListener: the warning names the value in seconds to use',
    f: (o) => r(true, logHas(o, /update\.interval=1000 from -J is read as milliseconds.*use 1 /)) },
  { id: 'LID-L8-041', row: 'LID-P-003', case: 'interval-J-999', control: 'interval-J-1000', what: '-J update.interval=999: below 1000 it is seconds, 999 s', rule: `${DOC.t10}: seconds, 1000 or more read as milliseconds`,
    f: (o) => r(999000, cfg(o, 'updateIntervalMs')) },
  { id: 'LID-L8-042', row: 'LID-P-003', case: 'interval-J-0', control: 'interval-J-1', what: '-J update.interval=0: refused with a warning, the default 2 s stands', rule: `${DOC.t10}: "1 or more"; ${DOC.code}`,
    f: (o) => r([2000, true], [cfg(o, 'updateIntervalMs'), logHas(o, /Ignoring invalid -Jlive\.dashboard\.update\.interval=0/)]) },
  { id: 'LID-L8-043', row: 'LID-P-003', case: 'interval-element-0', control: 'interval-J-1', what: 'element update.interval 0, -J 3: the element value is refused with a warning, -J is used', rule: `${DOC.code}; the code falls through to -J`,
    f: (o) => r([3000, true], [cfg(o, 'updateIntervalMs'), logHas(o, /Ignoring invalid live\.dashboard\.update\.interval '0' from the test element/)]) },
  { id: 'LID-L8-044', row: 'LID-P-003', case: 'interval-J-word', control: 'interval-J-1', what: "-J update.interval='fast': the default 2 s stands and jmeter.log names the setting", rule: DOC.code,
    f: (o) => r([2000, true], [cfg(o, 'updateIntervalMs'), !!logLine(o, /WARN.*live\.dashboard\.update\.interval/)]) },
  { id: 'LID-L8-045', row: 'LID-P-003', case: 'interval-element-word', control: 'base', what: "element update.interval 'fast', -J 3: -J is used and jmeter.log says the element's value cannot be used", rule: DOC.code, known: 'C-0145',
    f: (o) => r([3000, true], [cfg(o, 'updateIntervalMs'), !!logLine(o, /WARN.*live\.dashboard\.update\.interval/)]) },
  // --- history, LID-P-004
  { id: 'LID-L8-046', row: 'LID-P-004', case: 'history-90', control: 'base', what: '-J window.max=90: /api/config and the catch-up say 90 s', rule: `${DOC.t10}: Retention of the 2-second slots, in seconds`,
    f: (o) => r([90000, 90000], [cfg(o, 'maxRetentionMs'), cu(o).maxRetentionMs]) },
  { id: 'LID-L8-047', row: 'LID-P-004', case: 'history-90', control: 'base', what: '-J window.max=90 on a run of about 150 s: the live slots kept after the run span the last 90 s only (86 to 90 s between the first and the last kept slot\'s start, at 2 s slots), the run\'s start is gone from them', rule: `${DOC.t10}: retention of the 2-second slots`,
    f: (o) => { const b = cu(o).recentBuckets || []; const jtl = o.jtl || []; if (!b.length || !jtl.length) return r('slots', 'none', false);
      const firstEnd = Math.min(...jtl.map((x) => x.ts + x.elapsed)); const firstSlot = Math.floor(firstEnd / 2000) * 2000;
      const span = (b[b.length - 1].timestamp - b[0].timestamp) / 1000;
      return r('the first kept slot after the run\'s first slot; kept span 86 to 90 s', `first kept slot ${(b[0].timestamp - firstSlot) / 1000} s after the run's first; kept span ${span} s`, b[0].timestamp > firstSlot && span >= 86 && span <= 90); } },
  { id: 'LID-L8-048', row: 'LID-P-004', case: 'history-90', control: 'base', what: '-J window.max=90: the 1-minute slots still cover the whole run', rule: `${DOC.t10}: "The 1-minute slots cover the whole run regardless"`,
    f: (o) => { const ov = cu(o).overviewBuckets || []; const n = ov.reduce((s, x) => s + Object.values(x.samplers || {}).reduce((m, y) => m + (y.samples || 0), 0), 0); const lb = cu(o).recentBuckets || []; const live = lb.reduce((s, x) => s + Object.values(x.samplers || {}).reduce((m, y) => m + (y.samples || 0), 0), 0);
      return r({ minuteSlotsHold: (o.jtl || []).length, liveSlotsHoldFewer: true }, { minuteSlotsHold: n, liveSlotsHoldFewer: live < n }); } },
  { id: 'LID-L8-049', row: 'LID-P-004', case: 'history-30', control: 'history-90', what: '-J window.max=30: raised to the 60 s minimum, with a warning', rule: `${DOC.t10}: "Values below 60 are raised to 60"`,
    f: (o) => r([60000, true], [cfg(o, 'maxRetentionMs'), logHas(o, /window\.max=30 from -J is below the minimum/)]) },
  { id: 'LID-L8-050', row: 'LID-P-004', case: 'history-0', control: 'history-90', what: '-J window.max=0: ignored with a warning, the default 3600 s stands', rule: `${DOC.t10}: "0 or less is ignored"`,
    f: (o) => r([3600000, true], [cfg(o, 'maxRetentionMs'), logHas(o, /Ignoring invalid -Jlive\.dashboard\.window\.max=0/)]) },
  { id: 'LID-L8-051', row: 'LID-P-004', case: 'history-element-vs-J', control: 'history-90', what: 'element window.max 120, -J 90: the element wins', rule: DOC.prec,
    f: (o) => r(120000, cfg(o, 'maxRetentionMs')) },
  { id: 'LID-L8-052', row: 'LID-P-004', case: 'history-element-word', control: 'history-element-vs-J', what: "element window.max 'hour', -J 90: -J is used and jmeter.log says the element's value cannot be used", rule: DOC.code, known: 'C-0145',
    f: (o) => r([90000, true], [cfg(o, 'maxRetentionMs'), !!logLine(o, /WARN.*live\.dashboard\.window\.max/)]) },
  // --- hide patterns, LID-P-005
  { id: 'LID-L8-053', row: 'LID-P-005', case: 'base', control: 'hide-J', what: 'the default patterns JSR223*,Debug*,BeanShell* hide JSR223 helper and Debug probe', rule: `${DOC.readme}: hide.patterns default`,
    f: (o) => r(['Debug probe', 'JSR223 helper'], hidden(o)) },
  { id: 'LID-L8-054', row: 'LID-P-005', case: 'hide-J', control: 'base', what: "-J hide.patterns='Setup*': Setup step is hidden, nothing else", rule: `${DOC.t10}: Comma-separated wildcard patterns for samplers hidden by default`,
    f: (o) => r([['Setup*'], ['Setup step']], [cfg(o, 'hidePatterns'), hidden(o)]) },
  { id: 'LID-L8-055', row: 'LID-P-005', case: 'hide-element-vs-J', control: 'hide-J', what: "element 'Login', -J 'Setup*': the element wins, Login is hidden", rule: DOC.prec,
    f: (o) => r(['Login'], hidden(o)) },
  { id: 'LID-L8-056', row: 'LID-P-005', case: 'hide-glob', control: 'base', what: "'?ome page,[Setup]*': ? is one character, brackets are text", rule: `${DOC.t10}: "* any characters, ? exactly one, everything else literal"`,
    f: (o) => r(['Home page', '[Setup] Login'], hidden(o)) },
  { id: 'LID-L8-057', row: 'LID-P-005', case: 'hide-J-empty', control: 'hide-J', what: "-J hide.patterns= (empty): JMeter removes the property (its warning 'Removing JMeter property'), so the default patterns stand", rule: `JMeter: -Jname= with no value removes the property; ${DOC.readme}: hide.patterns default JSR223*,Debug*,BeanShell*`,
    f: (o) => r([true, ['Debug probe', 'JSR223 helper']], [logHas(o, /Removing JMeter property: live\.dashboard\.hide\.patterns/), hidden(o)]) },
  // --- SLA, LID-P-007, P-008
  { id: 'LID-L8-058', row: 'LID-P-007', case: 'sla-p95-J', control: 'base', what: '-J sla.default.p95=1000: Checkout (P95 2000 ms) FAIL, Home page (50 ms) PASS', rule: DOC.samplers,
    f: (o) => r([1000, 'FAIL', 'PASS'], [cu(o).slaConfig ? cu(o).slaConfig.p95 : null, sla(o, 'Checkout', 'p95'), sla(o, 'Home page', 'p95')]) },
  { id: 'LID-L8-059', row: 'LID-P-007', case: 'sla-p95-element-vs-J', control: 'sla-p95-J-3000', what: 'element p95 1000, -J 3000: the element wins, Checkout FAIL', rule: DOC.prec,
    f: (o) => r([1000, 'FAIL'], [cu(o).slaConfig ? cu(o).slaConfig.p95 : null, sla(o, 'Checkout', 'p95')]) },
  { id: 'LID-L8-060', row: 'LID-P-007', case: 'sla-p95-unit', control: 'base', what: "-J sla.default.p95='1000ms': not dropped without a word (a warning, or the number read)", rule: 'F-137', known: 'F-137',
    f: (o) => { const ok = (cu(o).slaConfig && cu(o).slaConfig.p95 === 1000) || !!logLine(o, /WARN.*sla\.default\.p95/); return r('the threshold read, or a warning', ok ? 'the threshold read, or a warning' : 'SLA off, no word', ok); } },
  { id: 'LID-L8-061', row: 'LID-P-008', case: 'sla-error-J', control: 'base', what: '-J sla.default.errorRate=20: Checkout (25 %) FAIL, Login (16.7 %, 19.4 % in data set 2) WARN, Home page (0 %) PASS', rule: DOC.samplers,
    f: (o) => r([20, 'FAIL', 'WARN', 'PASS'], [cu(o).slaConfig ? cu(o).slaConfig.errorRate : null, sla(o, 'Checkout', 'errorRate'), sla(o, 'Login', 'errorRate'), sla(o, 'Home page', 'errorRate')]) },
  { id: 'LID-L8-062', row: 'LID-P-008', case: 'sla-error-element-vs-J', control: 'sla-error-J-50', what: 'element errorRate 20, -J 50: the element wins, Checkout FAIL', rule: DOC.prec,
    f: (o) => r([20, 'FAIL'], [cu(o).slaConfig ? cu(o).slaConfig.errorRate : null, sla(o, 'Checkout', 'errorRate')]) },
  // --- Apdex, LID-P-009, P-014, P-015
  { id: 'LID-L8-063', row: 'LID-P-009', case: 'base', control: 'apdex-J', what: "no Apdex setting: T 500, F 1500, the score worked out from the results file", rule: DOC.apdex,
    f: (o) => apdexCheck(o, 500, 1500, true) },
  { id: 'LID-L8-064', row: 'LID-P-009', case: 'apdex-J', control: 'base', what: '-J apdex.threshold=100: T 100, the score worked out from the results file', rule: DOC.apdex,
    f: (o) => apdexCheck(o, 100, 1500) },
  { id: 'LID-L8-065', row: 'LID-P-009', case: 'apdex-J-word', control: 'apdex-J', what: '-J apdex.threshold=fast: the default T 500 stands, the score worked out from the results file', rule: `${DOC.apdex}; ${DOC.code}`,
    f: (o) => apdexCheck(o, 500, 1500) },
  { id: 'LID-L8-066', row: 'LID-P-009', case: 'apdex-J-word', control: 'base', what: '-J apdex.threshold=fast: a warning names the value it cannot use', rule: 'F-137: a threshold that is not a plain number is dropped without a word', known: 'F-137',
    f: (o) => { const l = logLine(o, /WARN.*apdex\.threshold/); return r('a warning naming live.dashboard.apdex.threshold', l ? 'a warning naming live.dashboard.apdex.threshold' : 'no word in jmeter.log'); } },
  { id: 'LID-L8-067', row: 'LID-P-009', case: 'apdex-element-vs-J', control: 'apdex-jmeter-T', what: 'element apdex.threshold 100, -J 1000: the element wins', rule: DOC.prec,
    f: (o) => apdexCheck(o, 100, 1500) },
  { id: 'LID-L8-068', row: 'LID-P-014', case: 'apdex-jmeter-T', control: 'base', what: "JMeter's apdex_satisfied_threshold=1000 and no LID setting: T 1000", rule: `${DOC.t10}: apdex.threshold defaults to JMeter's apdex_satisfied_threshold`,
    f: (o) => apdexCheck(o, 1000, 1500) },
  { id: 'LID-L8-069', row: 'LID-P-014', case: 'apdex-lid-over-jmeter', control: 'apdex-jmeter-T', what: "LID's apdex.threshold=100 beside JMeter's 1000: LID's wins for the dashboard", rule: `${DOC.t10}: live.dashboard.apdex.threshold is the dashboard's Apdex T`,
    f: (o) => apdexCheck(o, 100, 1500) },
  { id: 'LID-L8-070', row: 'LID-P-015', case: 'apdex-jmeter-F', control: 'base', what: "JMeter's apdex_tolerated_threshold=1000: F 1000 (Report at 1200 ms is frustrated)", rule: `${DOC.t10}: "F is always JMeter's jmeter.reportgenerator.apdex_tolerated_threshold"`,
    f: (o) => apdexCheck(o, 500, 1000) },
  // --- error records, LID-P-010
  { id: 'LID-L8-071', row: 'LID-P-010', case: 'errors-5', control: 'base', what: '-J error.samples.max=5: the 5 newest failed rows are kept, newest first', rule: `${DOC.t10}: "Maximum number of recent error samples retained"`,
    f: (o) => { const want = failedRows(o).slice(-5).reverse().map((x) => `${x.label} ${x.code}`); const got = (records(o) || []).map((x) => `${x.sampler} ${x.responseCode}`); return r(want, got, want.length === 5 && eq(want, got)); } },
  { id: 'LID-L8-072', row: 'LID-P-010', case: 'errors-0', control: 'base', what: '-J error.samples.max=0: no record is kept; the counts by code and by sampler still count every failure', rule: `${DOC.t10}: maximum retained`,
    f: (o) => { const by = cu(o).errorSummary ? Object.values(cu(o).errorSummary.bySampler || {}).reduce((a, b) => a + b, 0) : null; return r([0, failedRows(o).length], [(records(o) || []).length, by], failedRows(o).length > 0 && eq([0, failedRows(o).length], [(records(o) || []).length, by])); } },
  { id: 'LID-L8-073', row: 'LID-P-010', case: 'errors-negative', control: 'errors-5', what: '-J error.samples.max=-1: refused with a warning, the default 100 stands (every failed row kept)', rule: DOC.code, known: 'C-0145',
    f: (o) => r([failedRows(o).length, true], [(records(o) || []).length, !!logLine(o, /WARN.*error\.samples\.max/)]) },
  { id: 'LID-L8-074', row: 'LID-P-010', case: 'errors-element', control: 'errors-5', what: 'error.samples.max in the element only is not read: every failed row kept (under 100)', rule: `${DOC.prec}: "Two settings have no element value at all ... error.samples.max"`,
    f: (o) => r(failedRows(o).length, (records(o) || []).length, failedRows(o).length > 5 && (records(o) || []).length === failedRows(o).length) },
  // --- idle timeout, LID-P-011
  { id: 'LID-L8-075', row: 'LID-P-011', case: 'idle-3', control: 'idle-10', what: '-J idle.timeout=3, no tab: the server stops 3 s after the test ended', rule: `${DOC.t10}: "Seconds the server stays up after the test has ended with no browser connected"`,
    f: (o) => { const s = secondsBetween(o, /Test ended\. Dashboard remains/, /Idle timeout reached/); return r('3.0 to 3.5 s', s == null ? 'no stop in jmeter.log' : `${s} s`, s != null && s >= 3 && s <= 3.5); } },
  { id: 'LID-L8-076', row: 'LID-P-011', case: 'idle-3', control: 'idle-0', what: '-J idle.timeout=3: the port is closed and JMeter has exited within 5 s of the test\'s end', rule: `${DOC.feat}: "stops only on the idle timeout"; JMeter exits when the server stops`,
    f: (o) => { const d = o.times && o.times.end && o.times.exit ? (o.times.exit - o.times.end) / 1000 : null; return r('exit 0 within 5 s', d == null ? 'no exit seen' : `exit ${o.exitCode} after ${d.toFixed(1)} s`, d != null && d <= 5 && o.exitCode === 0 && !o.killed); } },
  { id: 'LID-L8-077', row: 'LID-P-011', case: 'idle-0', control: 'idle-3', what: '-J idle.timeout=0: the server stays up (15 s after the end it still answers, no idle stop in jmeter.log)', rule: `${DOC.t10}: "Set to 0 to disable"; ${DOC.feat}: keeps the server up until JMeter exits`,
    f: (o) => r([true, false], [!!o.stillAnswering, logHas(o, /Idle timeout reached/)]) },
  { id: 'LID-L8-078', row: 'LID-P-011', case: 'idle-element-vs-J', control: 'idle-10', what: 'element idle.timeout 3, -J 10: the element wins, the server stops 3 s after the end', rule: DOC.prec,
    f: (o) => { const s = secondsBetween(o, /Test ended\. Dashboard remains/, /Idle timeout reached/); return r('3.0 to 3.5 s', s == null ? 'no stop in jmeter.log' : `${s} s`, s != null && s >= 3 && s <= 3.5); } },
  { id: 'LID-L8-079', row: 'LID-P-011', case: 'idle-element-word', control: 'idle-10', what: "element idle.timeout 'soon', -J 3: the element's value cannot be used, -J's 3 s is", rule: `${DOC.prec}; ${DOC.code}`,
    f: (o) => { const s = secondsBetween(o, /Test ended\. Dashboard remains/, /Idle timeout reached/); return r('3.0 to 3.5 s', s == null ? 'no stop in jmeter.log' : `${s} s`, s != null && s >= 3 && s <= 3.5); } },
  { id: 'LID-L8-080', row: 'LID-P-011', case: 'idle-element-word', control: 'idle-3', what: "element idle.timeout 'soon': jmeter.log says the element's value cannot be used", rule: DOC.code, known: 'C-0145',
    f: (o) => { const l = logLine(o, /WARN.*idle\.timeout/); return r('a warning naming live.dashboard.idle.timeout', l ? 'a warning naming live.dashboard.idle.timeout' : 'no word in jmeter.log'); } },
  // --- enabled, LID-P-012
  { id: 'LID-L8-081', row: 'LID-P-012', case: 'disabled', control: 'base', what: '-J enabled=false: no port opens during the run (each of the 10 tried every 250 ms) and jmeter.log says "Live Dashboard is disabled"', rule: `${DOC.t10}: "Enable or disable the dashboard listener entirely"; inventory LID-S-007`,
    f: (o) => r([0, true, null], [o.portSeenOpen || 0, logHas(o, /Live Dashboard is disabled/), startUrl(o)]) },
  { id: 'LID-L8-082', row: 'LID-P-012', case: 'disabled', control: null, what: '-J enabled=false: the results file is complete (9 samplers, each once an iteration), JMeter exits 0 at the test\'s end', rule: 'the mission\'s "done when": enabled=false leaves a complete results file',
    f: (o, x) => { const d = o.times && o.times.lastRow && o.times.exit ? (o.times.exit - o.times.lastRow) / 1000 : null; return r({ rows: 9 * x.loops, labels: 9, each: [x.loops], exit: 0, exitsWithin5s: true }, { ...completeJtl(o), exit: o.exitCode, exitsWithin5s: d != null && d <= 5 }); } },
  { id: 'LID-L8-083', row: 'LID-P-012', case: 'enabled-J-no', control: 'disabled', what: '-J enabled=no: JMeter warns that it cannot read the value, and the default (on) stands: the dashboard starts', rule: `${DOC.t10}: enabled default true; JMeter's own boolean property reader warns and keeps the default for a value other than true, false, t, f or a number`,
    f: (o, x) => r([true, x.P], [logHas(o, /fetching boolean property:'live\.dashboard\.enabled'/), answered(o)]) },
  { id: 'LID-L8-084', row: 'LID-P-012', case: 'disabled-element', control: 'disabled', what: 'enabled false in the element only is not read: the dashboard starts', rule: `${DOC.prec}: "Two settings have no element value at all ... enabled"`,
    f: (o, x) => r(x.P, answered(o)) },
  // --- the test's name, LID-P-016
  { id: 'LID-L8-085', row: 'LID-P-016', case: 'name-J', control: 'base', what: '-JtestPlanName: the dashboard is named so (/api/status and the catch-up)', rule: 'inventory LID-P-016; LiveDashboardListener.resolveTestName: an explicit -JtestPlanName first',
    f: (o) => r(['L8 settings, named run', 'L8 settings, named run'], [o.status ? o.status.testName : null, cu(o).testName]) },
  { id: 'LID-L8-086', row: 'LID-P-016', case: 'name-blank', control: 'name-J', what: '-JtestPlanName of spaces only: the plan\'s own name', rule: 'resolveTestName: a blank override is no override',
    f: (o) => r('LID suite L8: settings', o.status ? o.status.testName : null) },
  // --- JMeter's timestamp, LID-P-017
  { id: 'LID-L8-087', row: 'LID-P-017', case: 'timestamp-end', control: 'base', what: 'sampleresult.timestamp.start=false: every live slot still holds the samples that ended in it (the results file\'s timestamp is now the end)', rule: "inventory LID-P-017: the plugin reads the start and end times, so both settings give the same slots; JMeter's timestamp property decides the results file's column",
    f: (o) => { const s = slotsAgainstJtl(o, 2000, true); return r({ mismatches: 0, covered: s.rows }, { mismatches: s.mismatches, covered: s.covered }, s.slots > 2 && s.mismatches === 0 && s.covered === s.rows); } },
  { id: 'LID-L8-088', row: 'LID-P-017', case: 'base', control: 'timestamp-end', what: 'the default (timestamp = start): every live slot holds the samples that ended in it, start + elapsed', rule: 'CLAUDE.md: a sample belongs to the slot holding its end time',
    f: (o) => { const s = slotsAgainstJtl(o, 2000, false); return r({ mismatches: 0, covered: s.rows }, { mismatches: s.mismatches, covered: s.covered }, s.slots > 2 && s.mismatches === 0 && s.covered === s.rows); } },
  // --- the test switch, LID-P-019
  { id: 'LID-L8-089', row: 'LID-P-019', case: 'shutdown', control: 'shutdown-test-mode', what: 'Shutdown with the page\'s token: 200, then JMeter ends its own process (logged) within 2 s', rule: `${DOC.feat} "Shutdown": stops the test immediately and terminates the JMeter process`,
    f: (o) => { const d = o.times && o.times.shutdown && o.times.exit ? (o.times.exit - o.times.shutdown) / 1000 : null; return r([200, true, 'exit within 2 s'], [o.codes ? o.codes.shutdown : null, logHas(o, /Shutting down JMeter process/), d != null && d <= 2 ? 'exit within 2 s' : `exit after ${d == null ? '?' : d.toFixed(1)} s`]); } },
  { id: 'LID-L8-090', row: 'LID-P-019', case: 'shutdown-test-mode', control: 'shutdown', what: 'live.dashboard.test.mode=true: Shutdown stops the test but not the process; the dashboard still answers after the run', rule: 'inventory LID-P-019: when true, Shutdown does not call System.exit (a switch for the unit tests)',
    f: (o) => r([200, false, true], [o.codes ? o.codes.shutdown : null, logHas(o, /Shutting down JMeter process/), !!(o.statusEnd && o.statusEnd.testRunning === false)]) },
  { id: 'LID-L8-091', row: 'LID-P-019', case: 'shutdown', control: null, what: 'Shutdown stops the run early: fewer rows than the plan\'s 1,440', rule: `${DOC.feat} "Shutdown"`,
    f: (o, x) => r(`fewer than ${9 * x.loops}`, (o.jtl || []).length, (o.jtl || []).length > 0 && (o.jtl || []).length < 9 * x.loops) },
  // --- the distributed sample sender, LID-P-018
  { id: 'LID-L8-092', row: 'LID-P-018', case: 'remote-asynch', control: 'remote-batch', what: 'a distributed run with -Jmode=StrippedAsynch: every live slot holds the samples that ended in it (a true timeline)', rule: 'docs/TODO.md "Distributed runs": -Jmode=StrippedAsynch on the controller sends samples as they happen and gives a true timeline',
    f: (o) => { const s = slotsAgainstJtl(o, 2000, false); return r({ mismatches: 0, covered: s.rows }, { mismatches: s.mismatches, covered: s.covered }, s.slots > 2 && s.rows > 0 && s.mismatches === 0 && s.covered === s.rows); } },
  { id: 'LID-L8-093', row: 'LID-P-018', case: 'remote-batch', control: null, what: "the default sender: the totals are the results file's, and every sample counted outside its own slot is counted in lateSamples", rule: 'docs/TODO.md "Distributed runs": totals correct across engines; a batch held longer goes into the oldest open slot and is counted in lateSamples',
    f: (o) => { const d = displaced(o); const c = cu(o).cumulativeStats || {}; return r({ totalSamples: (o.jtl || []).length, lateSamples: d }, { totalSamples: c.totalSamples ?? null, lateSamples: c.lateSamples ?? null }, (o.jtl || []).length > 0 && c.totalSamples === (o.jtl || []).length && c.lateSamples === d); } },
  { id: 'LID-L8-094', row: 'LID-P-018', case: 'remote-asynch', control: null, what: "-Jmode=StrippedAsynch: the totals are the results file's and no sample is late", rule: 'docs/TODO.md "Distributed runs": same totals',
    f: (o) => { const c = cu(o).cumulativeStats || {}; return r({ totalSamples: (o.jtl || []).length, lateSamples: 0 }, { totalSamples: c.totalSamples ?? null, lateSamples: c.lateSamples ?? null }, (o.jtl || []).length > 0); } },
  // --- the listener panel, LID-P-004
  { id: 'LID-L8-095', row: 'LID-P-004', case: 'history-panel', control: null, what: "a plan's window.max of 90 s opened in the listener panel and saved back stays 90 s", rule: 'Tutorial 10: the property is in seconds, the panel in minutes; nothing written says that opening and saving a plan changes it', known: 'C-0146',
    f: (o) => { const l = (o.panel || []).find((x) => x.seconds === '90'); return r('90', l ? l.saved : null); } },
  { id: 'LID-L8-096', row: 'LID-P-004', case: 'history-panel', control: null, what: 'whole minutes in the plan (3600 s) show as 60 in the panel and are saved back unchanged', rule: 'Tutorial 10: Chart History Limit, 60 (minutes)',
    f: (o) => { const l = (o.panel || []).find((x) => x.seconds === '3600'); return r(['60', '3600'], l ? [l.shown, l.saved] : null); } },
  // --- Windows PowerShell, the -J split (LID's docs/TESTING.md)
  { id: 'LID-L8-097', row: 'LID-P-003', case: 'powershell-unquoted', control: 'powershell-quoted', what: 'from Windows PowerShell an unquoted -Jlive.dashboard.update.interval=5 does not reach LID: 2 s slots', rule: 'docs/TESTING.md: "Quote -J arguments in PowerShell. Unquoted, PowerShell splits" them; CLAUDE.md: the setting is silently ignored',
    f: (o) => r(2000, cfg(o, 'updateIntervalMs')) },
  { id: 'LID-L8-098', row: 'LID-P-003', case: 'powershell-quoted', control: 'powershell-unquoted', what: "from Windows PowerShell a quoted '-Jlive.dashboard.update.interval=5' reaches LID: 5 s slots", rule: 'docs/TESTING.md',
    f: (o) => r(5000, cfg(o, 'updateIntervalMs')) },
];
// The samples LID counted outside the slot of their end: for each slot and sampler, those of the
// results file's that the slot lacks.
function displaced(o) {
  const want = new Map();
  for (const x of o.jtl || []) { const k = `${Math.floor((x.ts + x.elapsed + x.idle) / 2000) * 2000}|${x.label}`; want.set(k, (want.get(k) || 0) + 1); }
  const got = new Map();
  for (const b of cu(o).recentBuckets || []) for (const [label, row] of Object.entries(b.samplers || {})) got.set(`${b.timestamp}|${label}`, row.samples || 0);
  let n = 0; for (const [k, v] of want) n += Math.max(0, v - (got.get(k) || 0));
  return n;
}
const L8_DEF = {};
// Check ids are written in the source and never renumbered (the playbook: stable across runs and
// versions); a new check takes the next number after the highest here.
CHECKS.forEach((c) => {
  if (!/^LID-L8-\d{3}$/.test(c.id || '') || L8_DEF[c.id]) throw new Error(`check id ${c.id} missing, malformed or used twice`);
  c.checkId = c.id; L8_DEF[c.id] = c.what;
});

// --- running the cases -----------------------------------------------------------------------
function tcpOpen(host, port, ms = 300) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false));
  });
}
function canBind(host, port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, host, () => srv.close(() => resolve(true)));
  });
}
async function freeRange(from, n) {
  for (let p = from; p < from + n; p++) if (!(await canBind('127.0.0.1', p)) || (await tcpOpen('127.0.0.1', p, 150))) return false;
  return true;
}
function request(host, port, pathName, { method = 'GET', headers = {}, timeout = 3000, maxBytes = 1 << 22 } = {}) {
  return new Promise((resolve) => {
    const req = http.request({ host, port, path: pathName, method, headers, timeout }, (res) => {
      const chunks = []; let n = 0;
      res.on('data', (c) => { n += c.length; if (n <= maxBytes) chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => resolve({ status: res.statusCode, headers: res.headers, body: '' }));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end();
  });
}
// The catch-up a tab gets: the first event of /api/events; the connection is closed right after.
function catchup(host, port, headers) {
  return new Promise((resolve) => {
    let buf = ''; let done = false;
    const finish = (v) => { if (!done) { done = true; req.destroy(); resolve(v); } };
    const req = http.request({ host, port, path: '/api/events', headers: { Accept: 'text/event-stream', ...headers } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          if (/^event: catchup/m.test(block)) {
            const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
            try { finish(JSON.parse(data)); } catch (e) { finish({ parseError: String(e) }); }
          }
        }
      });
      res.on('end', () => finish(null));
    });
    req.setTimeout(15000, () => finish(null));
    req.on('error', () => finish(null));
    req.end();
  });
}
const objects = (m) => (m && m.cols ? Object.fromEntries(Object.entries(m.rows).map(([k, row]) => [k, Object.fromEntries(m.cols.map((c, i) => [c, row[i]]))])) : m);
function decodeCatchup(d) {
  if (!d || typeof d !== 'object') return d;
  if (d.samplerStats) d.samplerStats = objects(d.samplerStats);
  for (const k of ['recentBuckets', 'overviewBuckets']) for (const b of d[k] || []) b.samplers = objects(b.samplers);
  return d;
}
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function fill(v, x) { return String(v).replace(/\{P\+1\}/g, String(x.P + 1)).replace(/\{P\}/g, String(x.P)).replace(/\{Q\}/g, String(x.Q)).replace(/\{HOST\}/g, x.HOST || ''); }

async function runCase(c, x, home, java) {
  const dir = path.join(outDir, c.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const element = Object.entries(c.element || {}).map(([k, v]) => `<stringProp name="${xmlEsc(k)}">${xmlEsc(fill(v, x))}</stringProp>`).join('\n        ');
  fs.writeFileSync(path.join(dir, 'plan.jmx'), fs.readFileSync(PLAN, 'utf8').replace('<!-- L8 element values -->', element || '<!-- no element values -->'));
  const J = { 'l8.loops': String(c.loops || DATA_SETS[dataSet].loops), 'l8.pace': String(c.pace || DATA_SETS[dataSet].pace) };
  if (!c.browser) J['live.dashboard.open.browser'] = 'false';
  if (!c.noPort && !(c.element && 'live.dashboard.port' in c.element)) J['live.dashboard.port'] = '{P}';
  if (!(c.J && 'live.dashboard.idle.timeout' in c.J) && !(c.element && 'live.dashboard.idle.timeout' in c.element)) J['live.dashboard.idle.timeout'] = '4';
  Object.assign(J, c.J || {});
  const args = ['-Xms128m', '-Xmx384m', ...(c.browser ? NO_BROWSER_JVM : []), ...(c.jvm || []), '-jar', path.join(home, 'bin', 'ApacheJMeter.jar'),
    '-n', '-t', 'plan.jmx', '-l', 'results.jtl', '-j', 'jmeter.log', ...(c.browser ? [LISTENER_DEBUG] : []),
    ...Object.entries(J).map(([k, v]) => `-J${k}=${fill(v, x)}`)];
  const env = { ...process.env };
  if (c.browser) env.PATH = path.dirname(java);   // nothing a browser could be opened with
  if (c.panel) return runPanel(c, x, home, java, dir);
  const host = c.hostOnly ? x.HOST : '127.0.0.1';
  const watch = [];
  for (let p = x.P; p < x.P + (c.remote ? 10 : 20); p++) watch.push(p);
  if (c.needs7566) for (let p = 7566; p <= 7575; p++) watch.push(p);
  const o = { case: c.id, title: fill(c.title, x), ports: { P: x.P, Q: x.Q, HOST: x.HOST || null }, args: args.slice(args.indexOf('-n')), jvm: [...(c.browser ? NO_BROWSER_JVM : []), ...(c.jvm || [])], times: {}, codes: {} };
  let holder = null;
  if (c.holdPort) { holder = net.createServer(); await new Promise((res) => holder.listen(x.P, '127.0.0.1', res)); }
  let server = null; let serverOut = '';
  let rmi = [];
  if (c.remote) {
    // One jmeter-server on ports of this case's second range. JMeter 5.6.3 binds its RMI registry and
    // objects to every interface whatever java.rmi.server.hostname says (measured: 0.0.0.0 and [::]),
    // so RMI runs over JMeter's TLS with client authentication, both sides holding a key pair made
    // for this one run and deleted after it: a host without it cannot use the server. Over TLS JMeter
    // binds to java.rmi.server.hostname, 127.0.0.1 (measured); the client's own objects take free ports.
    const pw = crypto.randomBytes(12).toString('hex');
    const ks = path.join(dir, 'rmi-keystore.p12');
    const kt = spawnSync(path.join(path.dirname(java), process.platform === 'win32' ? 'keytool.exe' : 'keytool'), ['-genkeypair', '-alias', 'rmi', '-keyalg', 'RSA', '-keysize', '2048',
      '-validity', '1', '-keystore', ks, '-storetype', 'PKCS12', '-storepass', pw, '-keypass', pw, '-dname', 'CN=lid-l8-settings'], { encoding: 'utf8', windowsHide: true });
    if (kt.status !== 0) throw new Error(`keytool failed: ${kt.stderr}`);
    rmi = [`-Jserver.rmi.ssl.keystore.file=${ks}`, '-Jserver.rmi.ssl.keystore.type=PKCS12', `-Jserver.rmi.ssl.keystore.password=${pw}`, '-Jserver.rmi.ssl.keystore.alias=rmi',
      `-Jserver.rmi.ssl.truststore.file=${ks}`, '-Jserver.rmi.ssl.truststore.type=PKCS12', `-Jserver.rmi.ssl.truststore.password=${pw}`];
    server = spawn(java, ['-Xms128m', '-Xmx384m', '-Djava.rmi.server.hostname=127.0.0.1', '-jar', path.join(home, 'bin', 'ApacheJMeter.jar'), '-s', '-j', 'server.log',
      `-Jserver_port=${x.Q}`, `-Jserver.rmi.port=${x.Q}`, `-Jserver.rmi.localport=${x.Q + 1}`, ...rmi, '-Jserver.exitaftertest=true',
      // the plan runs on the server, so the schedule's size is the server's property
      `-Jl8.loops=${J['l8.loops']}`, `-Jl8.pace=${J['l8.pace']}`],
    { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    server.stdout.on('data', (d) => { serverOut += d; }); server.stderr.on('data', (d) => { serverOut += d; });
    for (let i = 0; i < 100 && !/Created remote object/.test(serverOut); i++) await sleep(200);
    o.remote = { ready: /Created remote object/.test(serverOut), reachableBeyondLoopback: x.HOST ? await tcpOpen(x.HOST, x.Q, 300) : null };
    args.splice(args.indexOf('-jar'), 0, '-Djava.rmi.server.hostname=127.0.0.1');
    args.push(`-R127.0.0.1:${x.Q}`, ...rmi);
    if (c.remote.mode) args.push(`-Jmode=${c.remote.mode}`);
    o.args = args.slice(args.indexOf('-n')).map((a) => a.replace(/(password=).*/, '$1(this run\'s own)'));
  }
  const t0 = Date.now(); o.times.spawn = t0;
  let child;
  if (c.powershell) {
    // jmeter.bat, as a tester types it in Windows PowerShell 5.1: every -J quoted but the one under test.
    const q = (a) => `'${a.replace(/'/g, "''")}'`;
    const words = ['-n', '-t', 'plan.jmx', '-l', 'results.jtl', '-j', 'jmeter.log', ...Object.entries(J).map(([k, v]) => {
      const a = `-J${k}=${fill(v, x)}`; return c.powershell === 'unquoted' && k === 'live.dashboard.update.interval' ? a : q(a); })];
    const command = `& ${q(path.join(home, 'bin', 'jmeter.bat'))} ${words.join(' ')}`;
    o.powershellCommand = command;
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } else child = spawn(java, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  let exited = false;
  const exitP = new Promise((res) => child.on('exit', (code) => { exited = true; o.exitCode = code; o.times.exit = Date.now(); res(); }));
  const readLog = () => { try { return fs.readFileSync(path.join(dir, 'jmeter.log'), 'utf8'); } catch { return ''; } };
  try {
    // 1. the port that answers (or none, for a case that must open none)
    o.portSeenOpen = 0;
    while (!exited && Date.now() - t0 < 90000) {
      for (const p of watch) {
        if (p === x.P && c.holdPort) continue;
        if (await tcpOpen(host, p, 150)) {
          if (c.expectNoDashboard) { o.portSeenOpen++; o.openPorts = [...new Set([...(o.openPorts || []), p])]; } else if (!o.found) { o.found = p; o.times.found = Date.now(); }
        }
      }
      if (o.found) break;
      await sleep(c.expectNoDashboard ? 100 : 200);
    }
    if (o.found) {
      // 2. the start line (its token, if any), then what a user and a pipeline read
      let token = null;
      for (let i = 0; i < 50 && !token; i++) { const m = /Live Dashboard \S+ started: (\S+)/.exec(readLog()); if (m) { const t = /[?&]token=([^&\s]+)/.exec(m[1]); token = t ? t[1] : ''; } else await sleep(100); }
      const auth = token ? { Authorization: `token ${token}` } : {};
      const st = (h) => request(host, o.found, '/api/status', { headers: h });
      const plain = await st({}); o.codes.plain = plain ? plain.status : null;
      if (token) {
        const w = await st(auth); o.codes.withToken = w ? w.status : null;
        const link = await request(host, o.found, `/?token=${encodeURIComponent(token)}`); o.codes.tokenLink = link ? link.status : null;
        o.codes.cookie = !!(link && [].concat(link.headers['set-cookie'] || []).some((s) => s.startsWith(`ld_access_${o.found}=`)));
      }
      const other = await st({ Host: 'example.invalid', ...auth }); o.codes.otherHost = other ? other.status : null;
      const conf = await request(host, o.found, '/api/config', { headers: auth });
      try { o.config = JSON.parse(conf.body); } catch { o.config = null; }
      const s1 = await st(auth); try { o.status = JSON.parse(s1.body); } catch { o.status = null; }
      if (c.shutdownAt) {
        await sleep(Math.max(0, c.shutdownAt - (Date.now() - o.times.found)));
        const page = await request(host, o.found, '/', { headers: auth });
        const m = page && /var LD_TOKEN='([^']+)'/.exec(page.body);
        o.codes.pageToken = !!(m && m[1] !== '__LD_STOP_TOKEN__');
        o.times.shutdown = Date.now();
        const sd = m ? await request(host, o.found, '/api/stop-now', { method: 'POST', headers: { ...auth, 'X-Stop-Token': m[1] } }) : null;
        o.codes.shutdown = sd ? sd.status : null;
      }
      // 3. the run's end. Short status requests: the server stays only the idle timeout (4 s) after
      // the end, and one slow answer must not use it up (seen once with 5 JVMs on the machine).
      while (!exited && Date.now() - t0 < (c.long ? 400000 : 150000)) {
        const s = await request(host, o.found, '/api/status', { headers: auth, timeout: 1000 });
        let j = null; try { j = s && JSON.parse(s.body); } catch { j = null; }
        if (j && j.testRunning === false) { o.statusEnd = j; o.times.end = Date.now(); break; }
        await sleep(300);
      }
      // 4. the catch-up a tab gets after the run
      if (!c.noSse && !exited && o.statusEnd) o.catchup = decodeCatchup(await catchup(host, o.found, auth));
      // 5. when the server stops, and JMeter with it
      const limit = c.keepAlive || 30000;
      const from = Date.now();
      while (!exited && Date.now() - from < limit) {
        if (!(await tcpOpen(host, o.found, 200))) { o.times.closed = o.times.closed || Date.now(); }
        await sleep(200);
      }
      if (c.keepAlive && !exited) {
        const s = await st(auth); o.stillAnswering = !!(s && s.status === 200);
        o.killedOnPurpose = true; child.kill();
      }
    }
    await Promise.race([exitP, sleep(30000)]);
    if (!exited) { o.killed = true; child.kill(); await Promise.race([exitP, sleep(5000)]); }
  } finally {
    if (holder) holder.close();
    if (server) {
      for (let i = 0; i < 50 && server.exitCode === null; i++) await sleep(200);
      if (server.exitCode === null) { o.remote.serverKilled = true; server.kill(); await sleep(500); }
      fs.writeFileSync(path.join(dir, 'server.out'), serverOut);
      fs.rmSync(path.join(dir, 'rmi-keystore.p12'), { force: true });
    }
  }
  o.out = out;
  fs.writeFileSync(path.join(dir, 'jmeter.out'), out);
  fs.writeFileSync(path.join(dir, 'obs.json'), JSON.stringify(o, null, 1));
  console.log(`[l8] ${c.id}: ${o.found ? 'dashboard on ' + o.found : 'no dashboard'}, exit ${o.exitCode}${o.killed ? ' (killed at the time limit)' : o.killedOnPurpose ? ' (stopped by the case)' : ''}, ${((o.times.exit - t0) / 1000).toFixed(1)} s`);
  return o;
}

// The listener panel, headless, in JMeter's own class path (scripts/suite/l8-panel.groovy).
async function runPanel(c, x, home, java, dir) {
  const sep = process.platform === 'win32' ? ';' : ':';
  const cp = [path.join(home, 'lib', '*'), path.join(home, 'lib', 'ext', '*')].join(sep);
  const res = spawnSync(java, ['-Djava.awt.headless=true', '-cp', cp, 'groovy.ui.GroovyMain', path.join(HERE, 'l8-panel.groovy'), home, ...c.panel], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 120000 });
  const out = (res.stdout || '') + (res.stderr || '');
  const panel = (res.stdout || '').split(/\r?\n/).map((l) => l.trim().split(' ')).filter((w) => w.length === 3 && /^\d+$/.test(w[0])).map(([seconds, shown, saved]) => ({ seconds, shown, saved }));
  const o = { case: c.id, title: c.title, panel, exitCode: res.status, times: {}, codes: {} };
  fs.writeFileSync(path.join(dir, 'jmeter.out'), out);
  fs.writeFileSync(path.join(dir, 'obs.json'), JSON.stringify(o, null, 1));
  console.log(`[l8] ${c.id}: ${panel.map((p) => `${p.seconds} s shows ${p.shown}, saved ${p.saved}`).join('; ') || 'no answer (' + out.slice(0, 200) + ')'}`);
  return o;
}

// --- reading a run back ----------------------------------------------------------------------
function parseCsv(text) {
  const out = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(f); f = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; if (row.length > 1 || row[0] !== '') out.push(row); row = []; }
    else f += ch;
  }
  if (f !== '' || row.length) { row.push(f); out.push(row); }
  return out;
}
function load(dir, id) {
  const d = path.join(dir, id);
  if (!fs.existsSync(path.join(d, 'obs.json'))) return null;
  const o = JSON.parse(fs.readFileSync(path.join(d, 'obs.json'), 'utf8'));
  try { o.log = fs.readFileSync(path.join(d, 'jmeter.log'), 'utf8'); } catch { o.log = ''; }
  o.jtl = [];
  try {
    const csv = parseCsv(fs.readFileSync(path.join(d, 'results.jtl'), 'utf8'));
    const head = csv.shift() || [];
    const col = (n) => head.indexOf(n);
    for (const row of csv) {
      const ts = Number(row[col('timeStamp')]);
      if (!(ts > 0)) continue;
      o.jtl.push({ ts, elapsed: Number(row[col('elapsed')]), idle: col('IdleTime') >= 0 ? Number(row[col('IdleTime')]) || 0 : 0, label: row[col('label')], code: row[col('responseCode')], success: row[col('success')] === 'true' });
    }
    // the moment JMeter wrote its last row: its end
    if (o.jtl.length) o.times.lastRow = Math.max(...o.jtl.map((x) => x.ts + x.elapsed));
    if (o.jtl.length && o.args && o.args.some((a) => a === '-Jsampleresult.timestamp.start=false')) o.times.lastRow = Math.max(...o.jtl.map((x) => x.ts));
  } catch { /* no results file: the checks that need one fail */ }
  return o;
}

// --- judging ---------------------------------------------------------------------------------
const lines = [];
const textOf = (v) => (v === undefined ? null : (v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v : JSON.stringify(v)));
function judge(dir, ctxOf, skipped) {
  const obs = {};
  const get = (id) => (id in obs ? obs[id] : (obs[id] = load(dir, id)));
  for (const c of CHECKS) {
    const caseDef = CASES.find((k) => k.id === c.case);
    const base = { type: 'check', suite: 'lid', checkId: c.checkId, family: 'L8', scenario: c.case, ledgerId: null, runId: null, hub: null,
      where: `${c.row}: ${c.what} (case ${c.case}: ${caseDef ? fill(caseDef.title, ctxOf(c.case) || {}) : '?'})`, oracle: c.rule, evidence: `${c.case}/obs.json` };
    if (caseFilter && !caseFilter.test(c.case)) continue;
    if (skipped[c.case]) { lines.push({ ...base, expected: null, actual: null, status: 'skip', note: skipped[c.case] }); continue; }
    const x0 = ctxOf(c.case);
    const x = x0 && { loops: (caseDef && caseDef.loops) || DATA_SETS[dataSet].loops, ...x0 };
    const subject = fault === 'no-effect' && c.control ? get(c.control) : get(c.case);
    if (!subject || !x) { lines.push({ ...base, expected: null, actual: null, status: 'checker-error', note: `no run of ${fault === 'no-effect' && c.control ? c.control : c.case} in ${dir}` }); continue; }
    let v;
    try { v = c.f(subject, x); } catch (e) { lines.push({ ...base, expected: null, actual: null, status: 'checker-error', note: `the check threw: ${e.message}` }); continue; }
    let status = v.ok ? 'pass' : 'fail'; let note = ''; let known = null;
    // The control: the same check on the run without the setting must fail.
    if (c.control && fault !== 'no-effect') {
      if (skipped[c.control]) note = `control ${c.control} skipped: ${skipped[c.control]}`;
      else {
        const co = get(c.control);
        if (!co) { status = 'checker-error'; note = `no run of the control ${c.control}`; } else {
          let cv; try { cv = c.f(co, x); } catch (e) { cv = { ok: false, actual: `threw: ${e.message}` }; }
          if (cv.ok) { status = 'checker-error'; note = `the check passes on its control ${c.control} too (${textOf(cv.actual)}): it cannot tell the setting from its absence`; }
          else note = `control ${c.control}: ${textOf(cv.actual)} (fails, as it must)`;
        }
      }
    }
    if (c.known && status !== 'checker-error') {
      const k = c.known;
      if (fault === 'known-gone') { status = 'fail'; note = `planted fault: the known difference ${k} gone. ${note}`; v = { ...v, actual: v.expected }; }
      else if (status === 'fail') known = k;
      else { status = 'fail'; note = `the known difference ${k} is gone: take it out of KNOWN. ${note}`; }
    }
    const line = { ...base, expected: textOf(v.expected), actual: textOf(v.actual), status, note: note.trim() };
    if (known) line.known = known;
    lines.push(line);
  }
}

async function main() {
  const skipped = {};
  const ctx = {};
  const ctxFile = path.join(outDir, 'cases.json');
  const wanted = CASES.filter((c) => !caseFilter || caseFilter.test(c.id) || CHECKS.some((k) => k.control === c.id && caseFilter.test(k.case)));
  if (judgeDir) {
    if (!fs.existsSync(ctxFile)) { console.error(`l8: ${ctxFile} is missing: --judge needs a folder this script wrote`); process.exit(2); }
    const saved = JSON.parse(fs.readFileSync(ctxFile, 'utf8'));
    Object.assign(ctx, saved.ctx); Object.assign(skipped, saved.skipped);
    if (dataSet !== null && dataSet !== String(saved.dataSet || 1)) { console.error(`l8: ${outDir} holds data set ${saved.dataSet || 1}, not ${dataSet}`); process.exit(2); }
    dataSet = String(saved.dataSet || 1);
  } else {
    if (dataSet === null) dataSet = '1';
    let home = jmeterHome(); const java = javaExe();
    if (jarArg) home = privateHome(home, path.resolve(jarArg));
    const jars = fs.readdirSync(path.join(home, 'lib', 'ext')).filter((n) => /^jmeter-live-dashboard-.*\.jar$/.test(n));
    if (jars.length !== 1) { console.error(`l8: ${path.join(home, 'lib', 'ext')} holds ${jars.length} jmeter-live-dashboard jars; exactly one is needed`); process.exit(2); }
    fs.mkdirSync(outDir, { recursive: true });
    const HOST = hostOnlyAddress();
    const free7566 = await freeRange(7566, 10);
    console.log(`[l8] ${wanted.length} cases, data set ${dataSet}, on ${home} (${jars[0]}), ${jobs} at a time; host-only address ${HOST || 'none'}; 7566-7575 ${free7566 ? 'free' : 'in use'}`);
    let next = BASE_PORT;
    for (const c of wanted) {
      if (c.hostOnly && !HOST) { skipped[c.id] = 'no host-only interface on this machine (L8_HOST_ONLY_BIND names one); a LAN address is never used'; continue; }
      if (c.powershell && process.platform !== 'win32') { skipped[c.id] = 'Windows PowerShell 5.1 is a Windows case'; continue; }
      if (c.needs7566 && !free7566) { skipped[c.id] = 'a port of 7566-7575 is in use: the documented default cannot be tried without taking another program\'s port'; continue; }
      while (!(await freeRange(next, 20))) next += 20;
      ctx[c.id] = { P: next, Q: next + 10, HOST };
      next += 20;
    }
    // the 7566 cases one at a time: they share the default port
    const queue = wanted.filter((c) => ctx[c.id]);
    const shared = queue.filter((c) => c.needs7566);
    const rest = queue.filter((c) => !c.needs7566).sort((a, b) => (b.long ? 1 : 0) - (a.long ? 1 : 0));
    const home2 = home;
    let i = 0;
    const worker = async () => { while (i < rest.length) { const c = rest[i++]; await runCase(c, ctx[c.id], home2, java); } };
    const sharedWorker = async () => { for (const c of shared) await runCase(c, ctx[c.id], home2, java); };
    await Promise.all([...Array.from({ length: Math.max(1, jobs - (shared.length ? 1 : 0)) }, worker), sharedWorker()]);
    fs.writeFileSync(ctxFile, JSON.stringify({ ctx, skipped, jmeter: home, jar: jars[0], dataSet: Number(dataSet) }, null, 1));
  }
  if (dataSet !== '1') scope += `, data set ${dataSet}`;
  judge(outDir, (id) => ctx[id], skipped);
  const n = { checks: lines.length, passed: 0, failed: 0, skipped: 0, checkerErrors: 0 };
  for (const l of lines) { if (l.status === 'pass') n.passed++; else if (l.status === 'fail') n.failed++; else if (l.status === 'skip') n.skipped++; else n.checkerErrors++; }
  const summary = { type: 'summary', suite: 'lid', scope, mission, startedAt, endedAt: new Date().toISOString(), ...n, version };
  fs.writeFileSync(path.join(outDir, fault ? `results-fault-${fault}.jsonl` : 'results.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n' + JSON.stringify(summary) + '\n');
  const knownN = lines.filter((l) => l.known).length;
  console.log(`l8 ${scope}: ${n.checks} checks, ${n.passed} passed, ${n.failed} failed${knownN ? ` (${knownN} of them known differences)` : ''}, ${n.skipped} skipped, ${n.checkerErrors} checker errors`);
  for (const l of lines.filter((x) => (x.status === 'fail' && !x.known) || x.status === 'checker-error').slice(0, 40)) console.log(`  ${l.status} ${l.checkId} ${l.where}: expected ${l.expected}, got ${l.actual}${l.note ? ' (' + l.note + ')' : ''}`);
  const knownIds = [...new Set(lines.filter((l) => l.known).map((l) => `${l.checkId} (${l.known})`))];
  if (knownIds.length) console.log(`  known differences, failed and left out of the exit code: ${knownIds.join(', ')}`);
  console.log(`results: ${path.join(outDir, fault ? `results-fault-${fault}.jsonl` : 'results.jsonl')}`);
  if (fault) {
    // A planted fault must turn every check it reaches red. no-effect reaches the checks with a
    // control that are not known: a known check fails already, and known-gone is its planted fault.
    const def = (l) => CHECKS.find((c) => c.checkId === l.checkId);
    const reached = lines.filter((l) => l.status !== 'skip' && (fault === 'known-gone' ? def(l).known : def(l).control && !def(l).known));
    const missed = reached.filter((l) => l.status === 'pass' || (l.status === 'fail' && l.known));
    console.log(`planted fault ${fault}: ${reached.length - missed.length} of ${reached.length} checks it reaches went red${missed.length ? '; MISSED: ' + missed.map((l) => l.checkId).join(', ') : ''}`);
    process.exit(missed.length ? 1 : 0);
  }
  process.exit(lines.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}
// The helpers family L7 (l7-lifecycle.mjs) shares: finding JMeter and Java, a copy of JMeter with a given jar,
// ports, requests, the catch-up, a results file. Given their folder, they read no option of this script.
export { L8_DEF, CASES, CHECKS, jmeterHome, javaExe, privateHome, tcpOpen, canBind, freeRange, request, catchup, decodeCatchup, parseCsv, logTime };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
// made with love for performance testing
