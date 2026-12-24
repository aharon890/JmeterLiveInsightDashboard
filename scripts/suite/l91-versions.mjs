// The LID suite, family L91: versions and systems (the master test plan's mission M-LID-COMPATIBILITY-01). README.md
// says "JMeter 5.6.3+, Java 11+": each version it names, the newest ones, and the three browser engines, one cell each.
//
//   node scripts/suite/l91-versions.mjs --cells java-11,java-17,... --out <new dir> [--mission <id>] [--version <text>]
//   node scripts/suite/l91-versions.mjs --judge <dir>       judge a saved run again
//   node scripts/suite/l91-versions.mjs --reread <dir>      read a saved run's files again (gate.log, each jmeter.log,
//                                                           report.json), save what they say, then judge
//   node scripts/suite/l91-versions.mjs --self-test <dir>   red proof over a saved run, see below
//
// On demand: before a release, or when a new Java, JMeter or Playwright is out. The cells:
//   java-<n>      the whole Docker gate (scripts/run-docker-tests.sh) in an image with Java <n>, about 5 minutes. JMeter
//                 5.6.3's own Groovy (3.0.20) cannot read the classes of Java 25 or later: a script that names one
//                 (Thread, Math, an import) stops its thread, and the gate's plans do. So there the image holds
//                 Groovy 4 (GROOVY_VERSION) in its place. That shows LID on that
//                 Java, not JMeter as Apache ships it, and the table's row says so.
//   installed     the same gate on the JMeter installed on this computer (JMETER_HOME or the project's own), with
//                 JAVA_HOME's Java, on this computer's system (GATE_JMETER_HOME, scripts/lib/gate-local.sh)
//   plain-<n>     that installed JMeter, nothing in it changed, on Java <n> (L91_JAVA_<n> names its folder), with a plan
//                 that holds no script (suite-l91-no-scripts.jmx): what a tester gets there. L1 and L2 hold the numbers.
//   chromium, firefox, webkit   the whole browser suite (tests/playwright). Firefox runs in Playwright's own Linux
//                 container on a Mac, where Playwright's Firefox does not start (L91_CONTAINER=firefox,webkit asks for it).
//
// The oracles: the gate's own list of checks (the ids in its source) and its own references; what JMeter's log says of its
// version, Java and system; the browser suite's own list of tests.
//
// Red proof: --self-test judges a saved run unchanged first (nothing may move), then once for each check with that check's
// own fact spoiled: it must go red, and no other check of any cell may move. Then FILE_PLANTS: a fault in a copy of the
// cell's own files, read as a real run's files are, with the unchanged copy read first as the control.
//
// Images are named lid-l91:java-<n>, never the gate's own, and stay for the next run. Writes <out>/data.json,
// <out>/results.jsonl (format F3, suite lid, family L91, the summary last), <out>/table.md and a folder a cell.
// Exit 0 when every check passed, 1 on any failure, 2 when it could not run.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { jmeterHome, freeRange, request } from './l8-settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const PW = path.join(PROJECT, 'tests', 'playwright');
const argv = process.argv.slice(2);
const opt = (name, dflt = null) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const saved = opt('--judge') || opt('--self-test') || opt('--reread');
const OUT = path.resolve(saved || opt('--out', path.join(PROJECT, 'test-results', 'l91-versions')));
const die = (m) => { console.error(`l91: ${m}`); process.exit(2); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const JMETER = '5.6.3'; // the version README.md names, and still the newest (jmeter.apache.org, 2026-12-24)
const OWN_GROOVY = '3.0.20'; // what JMeter 5.6.3 ships
const NEW_GROOVY = process.env.L91_GROOVY || '4.0.34';
const BROWSERS = ['chromium', 'firefox', 'webkit'];
const home = process.env.HOME || process.env.USERPROFILE || '\0';
/** No path of this computer in a saved fact. */
const clean = (s) => String(s).split(PROJECT).join('<lid>').split(home).join('<home>');

function cellOf(id) {
  let m;
  if ((m = id.match(/^java-(\d+)$/))) return { id, kind: 'gate', java: Number(m[1]), system: 'Linux', groovy: Number(m[1]) >= 25 ? NEW_GROOVY : OWN_GROOVY };
  if (id === 'installed') return { id, kind: 'gate', java: null, system: { darwin: 'Mac OS X', linux: 'Linux', win32: 'Windows' }[process.platform], groovy: OWN_GROOVY };
  if ((m = id.match(/^plain-(\d+)$/))) return { id, kind: 'plain', java: Number(m[1]), system: { darwin: 'Mac OS X', linux: 'Linux', win32: 'Windows' }[process.platform], groovy: OWN_GROOVY };
  if (BROWSERS.includes(id)) return { id, kind: 'browser' };
  return die(`no such cell: ${id}`);
}

// ------------------------------------------------------------------------------------------------- running the cells
/** Runs a command to its end, its output in a file; resolves to the exit code. */
const runTo = (file, cmd, args, o = {}) => new Promise((done) => {
  const fd = fs.openSync(file, 'w');
  const p = spawn(cmd, args, { stdio: ['ignore', fd, fd], ...o });
  p.on('error', (e) => { fs.writeSync(fd, `\n${e.message}\n`); fs.closeSync(fd); done(-1); });
  p.on('exit', (code) => { fs.closeSync(fd); done(code); });
});
const javaVersion = (java) => (String(spawnSync(java, ['-version'], { encoding: 'utf8' }).stderr).match(/version "([^"]+)"/) || [])[1];
const groovyIn = (names) => (names.join('\n').match(/^groovy-(\d[^\n]*)\.jar$/m) || [])[1] || 'none';

/** What each jmeter.log under a folder says of the JMeter that wrote it. */
function logsUnder(dir) {
  const out = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'this-run') walk(f); } else if (e.name === 'jmeter.log') {
        const t = fs.readFileSync(f, 'utf8'); const say = (re) => (t.match(re) || [])[1] || 'not said';
        out.push({ run: path.relative(dir, d) || 'plain', jmeter: say(/JMeter: Version (\S+)/), java: say(/JMeter: java\.version=(\S+)/), system: say(/JMeter: os\.name=(.+)/).trim(), arch: say(/JMeter: os\.arch=(\S+)/) });
      }
    }
  })(dir);
  return out.sort((a, b) => a.run.localeCompare(b.run));
}

/** The facts that lie in a cell's own files, read after its run and again by --reread. */
const read = {
  gate(cell, dir) {
    const log = fs.readFileSync(path.join(dir, 'gate.log'), 'utf8');
    const summary = log.slice(Math.max(0, log.lastIndexOf('SUMMARY\n')));
    const results = path.join(dir, 'results', cell.id === 'installed' ? 'gate-local' : 'docker');
    return { lines: [...summary.matchAll(/^ +\[(PASS|FAIL|SKIP)\] (D\d+[a-z]?): (.*)$/gm)].map((m) => ({ id: m[2], status: m[1], text: clean(m[3]) })), logs: fs.existsSync(results) ? logsUnder(results) : [] };
  },
  plain: (cell, dir) => ({ logs: logsUnder(dir) }),
  browser(cell, dir) {
    const report = path.join(dir, 'report.json');
    return { ran: fs.existsSync(report) ? testsOf(JSON.parse(fs.readFileSync(report, 'utf8'))) : [] };
  },
};

const collect = {
  async gate(cell, dir) {
    const env = { ...process.env, RESULTS_DIR: path.join(dir, 'results') };
    delete env.GROOVY_VERSION; delete env.GATE_JMETER_HOME; // the cell says what runs, not the caller's shell
    if (cell.id === 'installed') env.GATE_JMETER_HOME = jmeterHome();
    else { env.IMAGE_NAME = `lid-l91:${cell.id}`; env.JAVA_IMAGE = `eclipse-temurin:${cell.java}-jre`; if (cell.groovy !== OWN_GROOVY) env.GROOVY_VERSION = cell.groovy; }
    const code = await runTo(path.join(dir, 'gate.log'), 'bash', [path.join(PROJECT, 'scripts', 'run-docker-tests.sh')], { cwd: PROJECT, env });
    const groovy = cell.id === 'installed' ? groovyIn(fs.readdirSync(path.join(env.GATE_JMETER_HOME, 'lib')))
      : groovyIn(String(spawnSync('docker', ['run', '--rm', '--entrypoint', 'ls', env.IMAGE_NAME, `/opt/apache-jmeter-${JMETER}/lib`], { encoding: 'utf8' }).stdout).split('\n'));
    const source = fs.readFileSync(path.join(PROJECT, 'scripts', 'run-docker-tests.sh'), 'utf8');
    return { code, ids: [...new Set([...source.matchAll(/\brecord (D\d+[a-z]?) /g)].map((m) => m[1]))], groovy, ...read.gate(cell, dir) };
  },

  async plain(cell, dir) {
    const jre = process.env[`L91_JAVA_${cell.java}`]; if (!jre) return { skip: `L91_JAVA_${cell.java} names no Java ${cell.java}` };
    const exe = (h, n) => path.join(h, 'bin', process.platform === 'win32' ? `${n}.exe` : n);
    const from = jmeterHome(); const jm = path.join(dir, 'jmeter');
    for (const d of ['bin', 'lib']) fs.cpSync(path.join(from, d), path.join(jm, d), { recursive: true });
    const ext = path.join(jm, 'lib', 'ext'); for (const f of fs.readdirSync(ext)) if (/^jmeter-live-dashboard-/.test(f)) fs.rmSync(path.join(ext, f));
    fs.copyFileSync(builtJar(), path.join(ext, path.basename(builtJar())));
    const plan = path.join(PROJECT, 'test-plans', 'suite-l91-no-scripts.jmx'); let port = 49700; while (!(await freeRange(port, 10))) port += 10;
    const out = fs.openSync(path.join(dir, 'console.log'), 'w');
    const p = spawn(exe(jre, 'java'), ['-Duser.timezone=UTC', '-jar', path.join(jm, 'bin', 'ApacheJMeter.jar'), '-n', '-t', plan, '-l', path.join(dir, 'results.jtl'), '-j', path.join(dir, 'jmeter.log'),
      '-Jjmeterengine.nongui.port=0', '-Jlive.dashboard.open.browser=false', `-Jlive.dashboard.port=${port}`, '-Jlive.dashboard.idle.timeout=8'], { stdio: ['ignore', out, out] });
    const ended = new Promise((r) => p.on('exit', r));
    for (let i = 0; i < 150; i++) { const up = await request('127.0.0.1', port, '/api/status').catch(() => null); if (up && up.status === 200) break; await sleep(100); }
    // LID's own probe records what a tab gets, first to last, and leaves 3 s after the run
    await runTo(path.join(dir, 'sse-probe.log'), process.execPath, [path.join(PROJECT, 'scripts', 'perf', 'sse-probe.mjs'), `http://127.0.0.1:${port}`, dir, '3', '2'], { env: { ...process.env, SSE_PROBE_FULL_SLOTS: '1' } });
    const code = await Promise.race([ended, sleep(60_000).then(() => { p.kill(); return 'stopped after 60 s'; })]);
    // JMeter's calculator is a Groovy script, so it runs on this computer's own Java
    const calc = spawnSync(process.env.JAVA_HOME ? exe(process.env.JAVA_HOME, 'java') : 'java', ['-cp', [path.join(jm, 'lib', '*'), path.join(ext, '*')].join(path.delimiter), 'groovy.ui.GroovyMain',
      path.join(PROJECT, 'scripts', 'perf', 'jmeter-aggregate.groovy'), path.join(dir, 'results.jtl')], { encoding: 'utf8', maxBuffer: 1 << 28 });
    fs.writeFileSync(path.join(dir, 'jmeter-aggregate.json'), calc.stdout || '');
    await runTo(path.join(dir, 'lid-suite.log'), process.execPath, [path.join(HERE, 'lid-suite.mjs'), dir, '--families', 'L1,L2', '--scope', cell.id, '--out', path.join(dir, 'lid-suite')], { cwd: PROJECT });
    const res = path.join(dir, 'lid-suite', 'results.jsonl');
    const lines = fs.existsSync(res) ? fs.readFileSync(res, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.type === 'check') : [];
    const jtl = fs.existsSync(path.join(dir, 'results.jtl')) ? fs.readFileSync(path.join(dir, 'results.jtl'), 'utf8').trim().split('\n').length - 1 : 0;
    const groovy = groovyIn(fs.readdirSync(path.join(jm, 'lib'))); fs.rmSync(jm, { recursive: true, force: true });
    return { code, samples: jtl, groovy, ...read.plain(cell, dir), suite: { L1: tally(lines, 'L1'), L2: tally(lines, 'L2') } };
  },

  async browser(cell, dir) {
    const v = JSON.parse(fs.readFileSync(path.join(PW, 'node_modules', '@playwright', 'test', 'package.json'), 'utf8')).version;
    const inContainer = (process.env.L91_CONTAINER || (process.platform === 'darwin' ? 'firefox' : '')).split(',').includes(cell.id);
    const workers = process.env.L91_WORKERS || '4'; const cli = ['node_modules/@playwright/test/cli.js', 'test'];
    const env = { TZ: 'UTC', PW_BROWSERS: cell.id };
    const ask = `require('@playwright/test')['${cell.id}'].launch().then(async (b) => { console.log(b.browserType().name() + ' ' + b.version() + ' on ' + process.platform + ' ' + process.arch); await b.close(); })`;
    const list = spawnSync(process.execPath, [...cli, '--list', '--reporter=json'], { cwd: PW, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, PW_BROWSERS: 'chromium' } });
    const report = path.join(dir, 'report.json'); let code; let said;
    if (inContainer) {
      const base = ['run', '--rm', '--init', '--ipc=host', '--network', 'none', '--name', `lid-l91-${cell.id}-${process.pid}`, '-v', `${PROJECT}:/lid`, '-v', `${dir}:/out`, '-w', '/lid/tests/playwright',
        ...Object.entries({ ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: '/out/report.json' }).flatMap(([k, x]) => ['-e', `${k}=${x}`]), `mcr.microsoft.com/playwright:v${v}-noble`];
      said = spawnSync('docker', [...base, 'node', '-e', ask], { encoding: 'utf8' }).stdout;
      code = await runTo(path.join(dir, 'playwright.log'), 'docker', [...base, 'node', ...cli, `--workers=${workers}`, '--reporter=json']);
    } else {
      said = spawnSync(process.execPath, ['-e', ask], { cwd: PW, encoding: 'utf8' }).stdout;
      code = await runTo(path.join(dir, 'playwright.log'), process.execPath, [...cli, `--workers=${workers}`, '--reporter=json'], { cwd: PW, env: { ...process.env, ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: report } });
    }
    return { code, said: String(said).trim(), container: inContainer, playwright: v, listed: testsOf(JSON.parse(list.stdout)).map((t) => t.name), ...read.browser(cell, dir) };
  },
};
const tally = (lines, family) => {
  const of = lines.filter((l) => l.family === family); const is = (...st) => of.filter((l) => st.includes(l.status)).map((l) => l.checkId);
  return { passed: is('pass').length, failed: is('fail', 'checker-error'), skipped: is('skip') };
};
const suiteSays = (t) => `${t.passed} passed, ${t.failed.length} failed, ${t.skipped.length ? `skipped: ${t.skipped.join(', ')}` : '0 skipped'}`;
/** Each test of a Playwright JSON report: its name, its status, and whether it is a known fault's test that fails as it should. */
function testsOf(report) {
  const out = [];
  (function walk(s, titles) {
    for (const x of s.suites || []) walk(x, [...titles, x.title]);
    for (const sp of s.specs || []) for (const t of sp.tests) {
      const last = t.results.at(-1);
      out.push({ name: [...titles, sp.title].join(' > '), project: t.projectName, status: t.status, expected: t.expectedStatus, error: t.status === 'expected' || !last || !last.errors[0] ? undefined : clean(String(last.errors[0].message).replace(/\u001b\[[0-9;]*m/g, '')).slice(0, 400) });
    }
  })(report, []);
  return out;
}
function builtJar() {
  const dir = path.join(PROJECT, 'target'); const jars = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^jmeter-live-dashboard-[\d.]+\.jar$/.test(f)) : [];
  return jars.length === 1 ? path.join(dir, jars[0]) : die(`target/ holds ${jars.length} built jars: run ./scripts/build.sh`);
}

// ------------------------------------------------------------------------------------------------------- the checks
const all = (list, say) => (new Set(list.map(say)).size === 1 ? say(list[0]) : list.map((x) => `${x.run}: ${say(x)}`).join(', ') || 'no log');
const GATE_RUNS = ['access-link', 'distributed', 'errors', 'http', 'plain', 'verdicts'];
const names = (a, n = 5) => a.slice(0, n).join(', ') + (a.length > n ? ` and ${a.length - n} more` : '');
// kinds: the cells a check belongs to; j(d, cell) returns [expected, actual, ok, note]; spoil(d, cell) plants its own fault
const CHECKS = [
  { n: 1, kinds: ['gate'], where: 'every check the gate holds reported, once', oracle: 'the ids in run-docker-tests.sh',
    j: (d) => { const got = d.lines.map((l) => l.id); const missing = d.ids.filter((i) => !got.includes(i)); return [`${d.ids.length} checks`, `${got.length} lines${missing.length ? `, without ${names(missing)}` : ''}`, d.ids.length > 0 && missing.length === 0 && got.length === d.ids.length]; },
    spoil: (d) => { d.lines.pop(); } },
  { n: 2, kinds: ['gate'], where: 'every one of them passed, none was skipped', oracle: "the gate's own references: JMeter's Aggregate Report, its HTML report and the JTL",
    j: (d) => { const bad = d.lines.filter((l) => l.status !== 'PASS'); return ['0 failed or skipped', `${bad.length} failed or skipped`, d.lines.length > 0 && bad.length === 0, bad.map((l) => `${l.id} ${l.status}: ${l.text}`).join(' | ').slice(0, 900)]; },
    spoil: (d) => { d.lines[0].status = 'SKIP'; } },
  { n: 3, kinds: ['gate'], where: "the gate's exit code", oracle: 'run-docker-tests.sh: the number of failed checks', j: (d) => ['0', String(d.code), d.code === 0], spoil: (d) => { d.code = 1; } },
  { n: 4, kinds: ['gate', 'plain'], where: 'every JMeter of the cell ran on its Java', oracle: "JMeter's log",
    j: (d, c) => { const want = c.java === null ? 'one Java' : `Java ${c.java}`; const got = all(d.logs, (l) => l.java); return [want, got, d.logs.length > 0 && d.logs.every((l) => (c.java === null ? l.java === d.logs[0].java && /^\d/.test(l.java) : Number(l.java.split('.')[0]) === c.java))]; },
    spoil: (d) => { d.logs[0].java = '8.0.1'; } },
  { n: 5, kinds: ['gate', 'plain'], where: 'every JMeter of the cell is the version README.md names', oracle: "README.md; JMeter's log", j: (d) => [JMETER, all(d.logs, (l) => l.jmeter), d.logs.length > 0 && d.logs.every((l) => l.jmeter === JMETER)], spoil: (d) => { d.logs[0].jmeter = '5.6.2'; } },
  { n: 6, kinds: ['gate', 'plain'], where: 'every JMeter of the cell ran on its system', oracle: "JMeter's log", j: (d, c) => [c.system, all(d.logs, (l) => l.system), d.logs.length > 0 && d.logs.every((l) => l.system.startsWith(c.system))], spoil: (d) => { d.logs[0].system = 'Solaris'; } },
  { n: 7, kinds: ['gate', 'plain'], where: "the Groovy in that JMeter's lib", oracle: "JMeter 5.6.3's own, or the one the cell names", j: (d, c) => [c.groovy, d.groovy, d.groovy === c.groovy], spoil: (d) => { d.groovy = '2.4.16'; } },
  { n: 8, kinds: ['gate'], where: 'a log of each of the six runs', oracle: 'run-docker-tests.sh', j: (d) => [GATE_RUNS.join(', '), d.logs.map((l) => l.run).join(', '), d.logs.map((l) => l.run).join() === GATE_RUNS.join()], spoil: (d) => { d.logs.pop(); } },
  { n: 9, kinds: ['plain'], where: 'the plan ran to its end: its samples in the results file, exit code 0', oracle: 'suite-l91-no-scripts.jmx: 2 threads x 20 loops x 3 samplers', j: (d) => ['120 samples, exit 0', `${d.samples} samples, exit ${d.code}`, d.samples === 120 && d.code === 0], spoil: (d) => { d.samples = 0; } },
  { n: 10, kinds: ['plain'], where: "L1: the dashboard's final numbers = JMeter's calculator", oracle: "JMeter's SamplingStatCalculator (jmeter-aggregate.groovy)", 
    // LID-L1-033 judges sub-results, and this plan makes none
    j: (d) => ['0 failed, skipped: LID-L1-033', suiteSays(d.suite.L1), d.suite.L1.passed > 100 && d.suite.L1.failed.length === 0 && d.suite.L1.skipped.join() === 'LID-L1-033', names(d.suite.L1.failed)], spoil: (d) => { d.suite.L1.passed--; d.suite.L1.failed.push('LID-L1-001'); } },
  { n: 11, kinds: ['plain'], where: 'L2: every slot and update = the results file', oracle: 'the JTL', 
    j: (d) => ['0 failed, 0 skipped', suiteSays(d.suite.L2), d.suite.L2.passed > 100 && d.suite.L2.failed.length + d.suite.L2.skipped.length === 0, names(d.suite.L2.failed)], spoil: (d) => { d.suite.L2.passed--; d.suite.L2.skipped.push('LID-L2-001'); } },
  { n: 12, kinds: ['browser'], where: 'every test of the browser suite ran in this browser, once', oracle: 'playwright test --list',
    j: (d, c) => { const got = d.ran.filter((t) => t.project === c.id).map((t) => t.name); const missing = d.listed.filter((x) => !got.includes(x)); return [`${d.listed.length} tests`, `${got.length} tests${missing.length ? `, without ${names(missing, 2)}` : ''}`, d.listed.length > 0 && missing.length === 0 && got.length === d.listed.length]; },
    spoil: (d) => { d.ran.splice(d.ran.findIndex((t) => t.status === 'expected'), 1); } },
  { n: 13, kinds: ['browser'], where: 'every test ended as the suite expects: none failed, flaky or skipped', oracle: 'the suite; a known fault has a test that must fail',
    j: (d) => { const bad = d.ran.filter((t) => t.status !== 'expected'); return ['0 others', `${bad.length} others`, d.ran.length > 0 && bad.length === 0, bad.map((t) => `${t.status}: ${t.name}: ${t.error || ''}`).join(' | ').slice(0, 1500)]; },
    spoil: (d) => { d.ran[0].status = 'flaky'; } },
  { n: 14, kinds: ['browser'], where: 'the browser that started is the one the cell names', oracle: "the browser's own version", j: (d, c) => [c.id, d.said || 'it did not start', d.said.startsWith(`${c.id} `)], spoil: (d) => { d.said = 'opera 1'; } },
];
const idOf = (c) => `LID-L91-${String(c.n).padStart(3, '0')}`;

function judge(data) {
  const lines = [];
  for (const [id, d] of Object.entries(data.cells)) {
    const cell = cellOf(id); if (id === 'installed') cell.system = data.meta.system;
    for (const c of CHECKS.filter((x) => x.kinds.includes(cell.kind))) {
      const line = { type: 'check', suite: 'lid', checkId: idOf(c), family: 'L91', scenario: id, ledgerId: null, runId: null, hub: null, where: c.where }; const end = { oracle: c.oracle, evidence: null };
      if (d.skip) { lines.push({ ...line, expected: '', actual: '', status: 'skip', ...end, note: d.skip }); continue; }
      try { const [expected, actual, ok, note = ''] = c.j(d, cell); lines.push({ ...line, expected, actual, status: ok ? 'pass' : 'fail', ...end, note }); } catch (e) { lines.push({ ...line, expected: '', actual: '', status: 'checker-error', ...end, note: clean(e.message) }); }
    }
  }
  return lines;
}

/** Changes the first match of re in a file; no match is an error, so a plant that planted nothing cannot pass. */
function change(file, re, to) { const t = fs.readFileSync(file, 'utf8'); if (!re.test(t)) throw new Error(`nothing to change in ${path.basename(file)}`); fs.writeFileSync(file, t.replace(re, to)); }
/** The files under dir that a cell's facts are read from. */
function factFiles(dir, at = dir) {
  return fs.readdirSync(at, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'this-run' ? [] : factFiles(dir, path.join(at, e.name))) : ['gate.log', 'jmeter.log', 'report.json'].includes(e.name) ? [path.relative(dir, path.join(at, e.name))] : []));
}
const aLog = (dir) => path.join(dir, factFiles(dir).filter((f) => f.endsWith('jmeter.log')).at(-1));
const summaryLine = (re, to) => (dir) => { const f = path.join(dir, 'gate.log'); const t = fs.readFileSync(f, 'utf8'); const at = t.lastIndexOf('SUMMARY\n'); const tail = t.slice(at); if (at < 0 || !re.test(tail)) throw new Error('nothing to change in gate.log'); fs.writeFileSync(f, t.slice(0, at) + tail.replace(re, to)); };
/** The first test of a browser report goes through fn(spec, test). */
function report(dir, fn) {
  const f = path.join(dir, 'report.json'); const j = JSON.parse(fs.readFileSync(f, 'utf8')); let done = false;
  (function walk(s) { for (const x of s.suites || []) walk(x); if (!done && s.specs && s.specs.length) { fn(s.specs, s.specs[0].tests[0]); done = true; } })(j);
  if (!done) throw new Error('nothing to change in report.json'); fs.writeFileSync(f, JSON.stringify(j));
}
// n: the check that must go red, and the only one
const FILE_PLANTS = [
  { kinds: ['gate'], n: 1, what: 'the gate cut off after its first line', plant: summaryLine(/(\n +\[PASS\] D1:[^\n]*\n)[\s\S]*$/, '$1') },
  { kinds: ['gate'], n: 1, what: 'one line of the gate gone', plant: summaryLine(/\n +\[PASS\] D17:[^\n]*/, '') },
  { kinds: ['gate'], n: 2, what: 'one line of the gate failed', plant: summaryLine(/\[PASS\] D13:/, '[FAIL] D13:') },
  { kinds: ['gate'], n: 2, what: 'one line of the gate skipped', plant: summaryLine(/\[PASS\] D3b:/, '[SKIP] D3b:') },
  { kinds: ['gate'], n: 8, what: 'one run left no log', plant: (dir) => fs.rmSync(aLog(dir)) },
  { kinds: ['gate', 'plain'], n: 4, what: 'one run on another Java', plant: (dir) => change(aLog(dir), /java\.version=\S+/, 'java.version=8.0.1') },
  { kinds: ['gate', 'plain'], n: 5, what: 'one run on another JMeter', plant: (dir) => change(aLog(dir), /JMeter: Version \S+/, 'JMeter: Version 5.6.2') },
  { kinds: ['gate', 'plain'], n: 6, what: 'one run on another system', plant: (dir) => change(aLog(dir), /os\.name=.+/, 'os.name=Solaris') },
  { kinds: ['browser'], n: 12, what: 'a test left out', plant: (dir) => report(dir, (specs) => specs.shift()) },
  { kinds: ['browser'], n: 12, what: 'a test run in another browser', plant: (dir) => report(dir, (specs, t) => { t.projectName = 'another'; }) },
  { kinds: ['browser'], n: 13, what: 'a test failed', plant: (dir) => report(dir, (specs, t) => { t.status = 'unexpected'; }) },
  { kinds: ['browser'], n: 13, what: 'a test skipped', plant: (dir) => report(dir, (specs, t) => { t.status = 'skipped'; }) },
];
/** Each file plant on each cell, in a copy; returns how many were planted and what was wrong. */
function plantInFiles(data, now) {
  const bad = []; let planted = 0; const at = path.join(OUT, 'planted'); fs.rmSync(at, { recursive: true, force: true });
  for (const [id, d] of Object.entries(data.cells)) {
    if (d.skip) continue; const cell = cellOf(id); const files = factFiles(path.join(OUT, id));
    const tryOne = (plant) => {
      const dir = path.join(at, id); fs.rmSync(dir, { recursive: true, force: true });
      for (const f of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.copyFileSync(path.join(OUT, id, f), path.join(dir, f)); }
      if (plant) plant(dir);
      const copy = JSON.parse(JSON.stringify(data)); Object.assign(copy.cells[id], read[cell.kind](cell, dir));
      return judge(copy).filter((x, k) => x.status !== now[k].status || x.actual !== now[k].actual);
    };
    try {
      const moved = tryOne(null); if (moved.length) { bad.push(`control: ${id}'s own files, read again, moved ${moved.map((x) => x.checkId).join(', ')}`); continue; }
      for (const p of FILE_PLANTS.filter((x) => x.kinds.includes(cell.kind))) {
        const red = tryOne(p.plant); planted++; const want = `LID-L91-${String(p.n).padStart(3, '0')}`;
        if (red.length !== 1 || red[0].checkId !== want || red[0].status !== 'fail' || red[0].scenario !== id) bad.push(`${id}, ${p.what}: ${want} should fail alone, got ${red.map((x) => `${x.checkId} ${x.status}`).join(', ') || 'nothing'}`);
      }
    } catch (e) { bad.push(`${id}: ${e.message}`); }
  }
  fs.rmSync(at, { recursive: true, force: true });
  return { planted, bad };
}

function selfTest(data) {
  const now = judge(data); const copy = () => JSON.parse(JSON.stringify(data)); const bad = []; let planted = 0;
  if (JSON.stringify(judge(copy())) !== JSON.stringify(now)) bad.push('control: the unchanged facts were judged differently');
  if (!now.length) bad.push('control: nothing to judge');
  for (const [i, l] of now.entries()) {
    if (l.status !== 'pass') { bad.push(`control: ${l.checkId} on ${l.scenario} is ${l.status} before anything was planted`); continue; }
    const d = copy(); CHECKS.find((c) => idOf(c) === l.checkId).spoil(d.cells[l.scenario]); const lines = judge(d); planted++;
    if (lines[i].status !== 'fail') bad.push(`${l.checkId} on ${l.scenario} stayed ${lines[i].status} with its fault planted`);
    const others = lines.filter((x, k) => k !== i && x.status !== now[k].status).map((x) => `${x.checkId} on ${x.scenario}`); if (others.length) bad.push(`${l.checkId} on ${l.scenario} also moved ${others.join(', ')}`);
  }
  const files = plantInFiles(data, now); bad.push(...files.bad);
  console.log(`l91 self-test: ${planted} spoiled facts and ${files.planted} faults planted in files over ${now.length} checks of ${Object.keys(data.cells).length} cells; ${bad.length} wrong`);
  for (const b of bad) console.log(`  WRONG ${b}`);
  return bad.length ? 1 : 0;
}

/** Version x result, a row a cell. */
function table(data, lines) {
  const rows = Object.entries(data.cells).map(([id, d]) => {
    const of = lines.filter((l) => l.scenario === id); const bad = of.filter((l) => l.status !== 'pass'); const cell = cellOf(id);
    const on = d.skip ? '' : cell.kind === 'browser' ? `${d.said}${d.container ? " (Playwright's container)" : ''}` : d.logs.length ? `Java ${d.logs[0].java}, ${d.logs[0].system} ${d.logs[0].arch}, JMeter ${d.logs[0].jmeter} ${d.groovy === OWN_GROOVY ? 'as Apache ships it' : `with Groovy ${d.groovy} put in place of its own, not as Apache ships it`}` : 'no log';
    const result = d.skip ? 'skipped' : cell.kind === 'gate' ? `gate ${d.lines.filter((l) => l.status === 'PASS').length} of ${d.ids.length}` : cell.kind === 'plain' ? `a plan without scripts: ${d.samples} samples; L1: ${suiteSays(d.suite.L1)}; L2: ${suiteSays(d.suite.L2)}`
      : `${d.ran.filter((t) => t.status === 'expected').length} of ${d.listed.length} tests as expected (${d.ran.filter((t) => t.status === 'expected' && t.expected === 'failed').length} of them known faults that fail)`;
    return `| ${id} | ${on} | ${result} | ${bad.length ? `${of.length - bad.length} of ${of.length}: ${bad.map((l) => `${l.checkId} ${l.status}`).join(', ')}` : `${of.length} of ${of.length}`} |`;
  });
  // two things a reader must not mix up: LID on a new Java, and JMeter's own Groovy there
  const newJava = Object.keys(data.cells).some((id) => cellOf(id).java >= 25);
  const note = newJava ? [`\nOn Java 25 and later JMeter ${JMETER}'s own Groovy (${OWN_GROOVY}) cannot read Java's own classes, with LID or without it: a Groovy element whose script names one (Thread, Math, System, an import) stops its thread with "Unsupported class file major version", and a script of JMeter's variables, text and numbers alone runs. LID itself is not the limit: the \`plain\` rows show it on JMeter as Apache ships it, with a plan that holds no script.`] : [];
  return ['| Cell | What ran | Result | L91 checks passed |', '|---|---|---|---|', ...rows, ...note].join('\n') + '\n';
}

async function main() {
  const dataFile = path.join(OUT, 'data.json'); let data;
  if (saved) {
    if (!fs.existsSync(dataFile)) die('data.json is missing: a folder this script wrote is needed');
    data = JSON.parse(fs.readFileSync(dataFile, 'utf8')); if (opt('--self-test')) process.exit(selfTest(data));
    if (opt('--reread')) {
      for (const [id, d] of Object.entries(data.cells)) if (!d.skip) Object.assign(d, read[cellOf(id).kind](cellOf(id), path.join(OUT, id)));
      fs.writeFileSync(dataFile, JSON.stringify(data, null, 1));
    }
  } else {
    const cells = (opt('--cells') || die('--cells names what to run')).split(',').map((c) => cellOf(c.trim()));
    fs.mkdirSync(OUT, { recursive: true });
    // a folder is run cell by cell: a later call adds its cells to it
    data = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) : { meta: { system: cellOf('installed').system, startedAt: new Date().toISOString() }, cells: {} };
    for (const cell of cells) {
      const dir = path.join(OUT, cell.id); if (fs.existsSync(dir)) die(`${cell.id} has a folder in --out already: use a new one`);
      fs.mkdirSync(dir); const startedAt = new Date().toISOString();
      data.cells[cell.id] = { ...(await collect[cell.kind](cell, dir)), startedAt, endedAt: new Date().toISOString() };
      if (cell.kind !== 'browser') data.cells[cell.id].jar = crypto.createHash('sha256').update(fs.readFileSync(builtJar())).digest('hex');
      data.meta.endedAt = new Date().toISOString(); fs.writeFileSync(dataFile, JSON.stringify(data, null, 1));
      console.log(`[l91] ${cell.id}: ${Math.round((Date.now() - Date.parse(startedAt)) / 1000)} s`);
    }
  }
  const lines = judge(data); const count = (s) => lines.filter((l) => l.status === s).length;
  const summary = { type: 'summary', suite: 'lid', scope: `family L91: ${Object.keys(data.cells).join(', ')}`, mission: opt('--mission'), startedAt: data.meta.startedAt, endedAt: data.meta.endedAt, checks: lines.length, passed: count('pass'), failed: count('fail'), skipped: count('skip'), checkerErrors: count('checker-error'),
    version: opt('--version', 'the built jar'), environment: `${process.platform} ${process.arch}` };
  fs.writeFileSync(path.join(OUT, 'results.jsonl'), [...lines, summary].map((l) => JSON.stringify(l)).join('\n') + '\n');
  fs.writeFileSync(path.join(OUT, 'table.md'), table(data, lines));
  console.log(table(data, lines)); console.log(`l91: ${lines.length} checks, ${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped, ${summary.checkerErrors} checker errors`);
  for (const l of lines.filter((x) => x.status !== 'pass')) console.log(`  ${l.status} ${l.checkId} ${l.scenario}: ${l.where}: ${l.status === 'skip' ? l.note : `expected ${l.expected}, got ${l.actual}${l.note ? ` (${l.note})` : ''}`}`);
  process.exit(lines.some((l) => l.status === 'fail' || l.status === 'checker-error') ? 1 : 0);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
