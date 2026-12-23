// The LID suite, family L12: hard conditions on one JMeter, each case held to predictions written before its first
// run (the master test plan's mission M-LID-ROBUSTNESS-01).
//
//   node scripts/suite/l12-hard-conditions.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--cases <ids>]
//        [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--fault no-effect|known-gone]
//
// JMeter: JMETER_HOME, or apache-jmeter-* in the project; --jar <file> tests that jar in a copy of JMeter's bin and
// lib under <out>/jmeter, as families L7 and L8 do. One JMeter at a time, non-GUI, test-plans/suite-l12-hard-
// conditions.jmx with a schedule this script writes (every sample's label, end, response time, success and
// sub-results), so the results file, the dashboard and the script agree on every sample. The cases:
//   - empty: a run with no sample at all (data set 1: no sampler runs, a Flow Control Action pauses 8 s; data set 2:
//     3 threads whose sampler sits in an If Controller that is never true, 10 s): the stream, /api/history,
//     /api/status, the page while it runs and after the end;
//   - names: 500 sampler names from a generator (paths, other scripts, markup, 300-character names, lookalike pairs,
//     the page's own words, the default hide patterns), each sampled 3 times (data set 2: 2), every tenth failing
//     once: the names the server sends, the Samplers table and the filter bar of the page;
//   - history: live.dashboard.window.max=60 on a run of about 210 s (data set 2: update interval 3 s, 200 s), with
//     samplers that first appear at 40 s and 130 s, a transaction with two steps and a hidden sampler: /api/history,
//     the minute slots against the results file, a page that watched the whole run and one opened at the end;
//     on the same run a page paused from 20 s to 160 s (data set 2: 15 s to 150 s), longer than its buffer, against
//     a page never paused; and pages whose browser clock is 5 minutes ahead and behind (Playwright's clock, never
//     the PC's) against one on the true clock, all three on the 1m window;
//   - slow: 500 samplers with 1,000-character names (data set 2: 700, update interval 1 s), about 25 samples a
//     second for 270 s (data set 2: 200 s): beside a reader that reads everything (scripts/perf/sse-probe.mjs) and a
//     page, a reader that stops reading after its catch-up, two pages whose script is held busy (40 s and 150 s),
//     two readers that never read their catch-up, then a new reader and a /api/history request; later two
//     /api/history requests that never read, a new reader and a new page.
// The cases names, history and slow are also judged by the LID suite's families L1 and L2 (lid-suite.mjs over the
// case's folder: the stream as the probe recorded it against JMeter's calculator and the results file); their lines
// are added to this family's, with their own families.
//
// Every check names a control: a case, or a part of one, where the condition was not reached, and the same check
// judged on the control must FAIL (else it is a checker error). A check whose failure is a documented difference
// names its candidate (`known`): it still counts as failed, the exit code leaves it out, and it fails without `known`
// the day the difference is gone. --fault no-effect judges every check on its control (each must fail); --fault
// known-gone judges every known check as if its difference were gone (each must fail). --data-set 2 plays every case
// with another generator seed, size and pace.
//
// No browser window opens: every JMeter gets -Jlive.dashboard.open.browser=false, the pages are headless Chromium
// (Playwright from tests/playwright, UTC, en-US, the Light theme). Every JVM runs -Duser.timezone=UTC
// -Jjmeterengine.nongui.port=0. Ports: free high ports from L12_BASE_PORT (48000), twenty a case, each tried before
// use; the dashboard binds 127.0.0.1 and the script reads netstat to see that it listens there only. Nothing is left
// running: every JMeter this script started has exited, or is killed, before the script ends. No token is written.
//
// Writes <out>/results.jsonl (format F3, suite lid, family L12: one check a line, then the L1 and L2 lines, the
// summary last), <out>/cases.json, and <out>/<case>/ for each case (obs.json, schedule.json, plan.jmx, results.jtl,
// jmeter.log, jmeter.out, sse.ndjson, lid-suite/). Exit 0 when every check passed, 1 on a failure or a checker
// error, 2 when an input is unusable.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { jmeterHome, javaExe, privateHome, tcpOpen, canBind, request, parseCsv } from './l8-settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const PLAN = path.join(PROJECT, 'test-plans', 'suite-l12-hard-conditions.jmx');
const PROBE = path.join(PROJECT, 'scripts', 'perf', 'sse-probe.mjs');
const SUITE = path.join(HERE, 'lid-suite.mjs');

// --- arguments -------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const usage = 'usage: node scripts/suite/l12-hard-conditions.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--cases <ids>] [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--fault no-effect|known-gone]';
const judgeDir = opt('--judge', null);
const outDir = path.resolve(opt('--out', judgeDir || path.join(PROJECT, 'test-results', 'l12-hard-conditions')));
const caseList = opt('--cases', null) ? opt('--cases').split(',').map((p) => p.trim()).filter(Boolean) : null;
const fault = opt('--fault', null);
const jarArg = opt('--jar', null);
if (fault && !['no-effect', 'known-gone'].includes(fault)) { console.error(usage); process.exit(2); }
const mission = opt('--mission', null);
const version = opt('--version', null);
let scope = opt('--scope', 'hard conditions on one JMeter') + (fault ? ` (planted fault: ${fault})` : '');
const startedAt = new Date().toISOString();
const BASE_PORT = Number(process.env.L12_BASE_PORT || 48000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The two data sets. Times in seconds after the run's start (l12.t0).
const DATA_SETS = {
  1: { seed: 120001,
    empty: { threads: 1, tailMs: 8000, props: { 'l12.sampling': 'off' } },
    names: { threads: 1, reps: 3, paceMs: 33, elMax: 25, firstAt: 3 },
    history: { interval: 2, length: 210, pauseAt: 20, resumeAt: 160, readAt: [100, 150], lateAt: 195 },
    slow: { interval: 2, nameLength: 1000, length: 270, r1At: 25, freezeAt: 30, freezeShort: 40, freezeLong: 150, stallAt: 32, n1At: 50, hAt: 52,
      historyStallAt: 150, n2At: 155, p2At: 157, r1ResumeAt: 175, historyStallEnd: 235 } },
  2: { seed: 120002,
    empty: { threads: 3, tailMs: 10000, props: { 'l12.ifTrue': 'false' } },
    names: { threads: 2, reps: 2, paceMs: 40, elMax: 60, firstAt: 3 },
    history: { interval: 3, length: 200, pauseAt: 15, resumeAt: 150, readAt: [95, 140], lateAt: 185 },
    slow: { interval: 1, nameLength: 700, length: 200, r1At: 25, freezeAt: 30, freezeShort: 25, freezeLong: 100, stallAt: 32, n1At: 45, hAt: 47,
      historyStallAt: 115, n2At: 120, p2At: 122, r1ResumeAt: 125, historyStallEnd: 170 } },
};
let dataSet = opt('--data-set', null);
if (dataSet !== null && !DATA_SETS[dataSet]) { console.error(usage); process.exit(2); }
const WINDOW_MAX = 60; // live.dashboard.window.max of the history and slow cases, seconds
const CLOCK_OFFSET = 5 * 60 * 1000;

// --- the schedules: what each case's JMeter is to sample -------------------------------------------
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const shuffle = (a, r) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
// Samples (each with end and el, ms) onto n threads: a thread takes a sample only after its last one ended.
function assign(samples, n) {
  const free = new Array(n).fill(-Infinity); const th = Array.from({ length: n }, () => []);
  for (const s of [...samples].sort((a, b) => a.end - b.end)) {
    let k = free.findIndex((f) => f + 5 <= s.end - s.el);
    if (k < 0) { k = free.indexOf(Math.min(...free)); s.end = free[k] + 5 + s.el; }
    th[k].push(s); free[k] = s.end;
  }
  return th;
}
// The 500 names: none is a name of Object.prototype (F-188 and F-190 are filed); none holds a tab or a line break.
function generateNames(r) {
  const names = [];
  const add = (n) => { if (!names.includes(n)) names.push(n); };
  ['Σ Total', 'Total', 'TOTAL', 'Waiting for data...', 'No errors', 'JSR223 helper of the names case', 'Debug probe of the names case'].forEach(add);
  ['<b>bold</b> request', '<img src=x onerror="window.__l12xss=1"> image', '</script><script>window.__l12xss=2</script> close', '&amp; entity',
    '"double quoted" request', "'single quoted' request", 'a<b and b>a', 'GET /a,b,c with commas', 'say "hi", then go', '\\backslash\\path',
    '{"json":"like"}', '${notAVariable}', '%2F%2e%2e encoded', 'emoji 🚀 order', 'Tab-free\u00a0no-break space'].forEach(add);
  // Lookalike pairs: each must stay two names.
  ['Login', 'Login ', 'Café NFC', 'Cafe\u0301 NFC', 'Pay order', 'Раy order', 'search item', 'Search item', 'Zero\u200bwidth', 'Zerowidth',
    'two  spaces', 'two spaces', 'Ⅳ roman', 'IV roman'].forEach(add);
  const scripts = [(i) => `בקשה מספר ${i}`, (i) => `طلب رقم ${i}`, (i) => `请求 ${i} 号`, (i) => `запрос номер ${i}`, (i) => `Crème brûlée ${i}`,
    (i) => `Ελληνικά αίτημα ${i}`, (i) => `リクエスト ${i}`, (i) => `요청 ${i}`, (i) => `Ünïcödé ${i}`, (i) => `ทดสอบ ${i}`];
  for (let i = 0; i < 100; i++) add(scripts[i % scripts.length](i));
  const long = (i) => { let s = `Long name ${i} `; const w = ['alpha', 'βeta', 'gamma', 'δelta', 'epsilon', 'ζeta', 'eta', 'θeta']; while (s.length < 300) s += w[Math.floor(r() * w.length)] + ' '; return s.slice(0, 300); };
  for (let i = 0; i < 10; i++) add(long(i));
  const verbs = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];
  const parts = ['api', 'v1', 'v2', 'orders', 'items', 'users', 'cart', 'search', 'login', 'pay', 'stock', 'report'];
  let k = 0;
  while (names.length < 500) { add(`${verbs[k % verbs.length]} /${parts[Math.floor(r() * parts.length)]}/${parts[Math.floor(r() * parts.length)]}/${k}`); k++; }
  return names.slice(0, 500);
}
const HIDDEN_NAMES = ['JSR223 helper of the names case', 'Debug probe of the names case'];

function scheduleOf(id, ds) {
  const D = DATA_SETS[ds]; const r = rng(D.seed + id.length * 7919);
  if (id === 'empty') {
    const th = Array.from({ length: D.empty.threads }, (_, t) => Array.from({ length: 5 }, (__, i) => ({ end: 1000 + i * 500 + t * 50, el: 20, ok: true, label: `Never run ${t}-${i}` })));
    return { threads: th, names: [], failures: {}, length: D.empty.tailMs / 1000 };
  }
  if (id === 'names') {
    const c = D.names; const names = generateNames(r); const samples = [];
    let t = c.firstAt * 1000; const failures = {};
    for (let rep = 0; rep < c.reps; rep++) {
      for (const i of shuffle(names.map((_, j) => j), r)) {
        const fail = rep === 0 && i % 10 === 0;
        if (fail) failures[names[i]] = 1;
        samples.push({ end: t, el: 2 + Math.floor(r() * (c.elMax - 2)), ok: !fail, label: names[i] });
        t += c.paceMs / c.threads;
      }
    }
    return { threads: assign(samples, c.threads), names, failures, length: t / 1000 };
  }
  if (id === 'history') {
    const c = D.history; const s = []; const L = c.length * 1000;
    const every = (label, from, step, el, failEvery, sub) => { let n = 0; for (let t = from; t <= L; t += step) { n++; s.push({ end: t, el: el + Math.floor(r() * el), ok: !(failEvery && n % failEvery === 0), label, sub: sub ? sub(n) : undefined }); } };
    every('Home', 1000, 1000, 40, 0); every('Search', 1250, 1000, 80, 0); every('Login', 1500, 1000, 60, 7); every('Report', 1750, 1000, 150, 0);
    every('Late A', 40000, 2000, 50, 5);
    every('Checkout flow', 40500, 3000, 0, 0, (n) => [{ label: 'Checkout step 1', el: 30, ok: true }, { label: 'Checkout step 2', el: 45, ok: n % 4 !== 0 }]);
    every('Debug late', 41000, 4000, 10, 0); every('Late B', 130000, 2000, 70, 6);
    for (const x of s) if (x.sub) { x.el = x.sub.reduce((a, b) => a + b.el, 0) + 2; x.ok = x.sub.every((y) => y.ok); }
    return { threads: assign(s, 3), names: [...new Set(s.map((x) => x.label))], failures: {}, length: c.length };
  }
  if (id === 'slow') {
    const c = D.slow; const names = []; const pad = 'abcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 500; i++) { let n = `Slow sampler ${String(i).padStart(3, '0')} `; while (n.length < c.nameLength) n += pad[Math.floor(r() * pad.length)]; names.push(n); }
    const s = []; let t = 500;
    for (const i of shuffle(names.map((_, j) => j), r)) { s.push({ end: t, el: 5 + Math.floor(r() * 30), ok: true, label: names[i] }); t += 40; }
    for (; t <= c.length * 1000; t += 40) s.push({ end: t, el: 5 + Math.floor(r() * 30), ok: r() > 0.02, label: names[Math.floor(r() * names.length)] });
    return { threads: assign(s, 2), names, failures: {}, length: c.length };
  }
  throw new Error(`no schedule for ${id}`);
}

// --- running: JMeter, the probe, the pages, raw readers ---------------------------------------------
function watchProcess(child, label) {
  const rec = { label, times: { spawn: Date.now() }, out: '' };
  child.stdout.on('data', (d) => { rec.out += d; }); child.stderr.on('data', (d) => { rec.out += d; });
  const exitP = new Promise((res) => child.on('exit', (code, signal) => { rec.exitCode = code; rec.signal = signal; rec.times.exit = Date.now(); res(); }));
  Object.defineProperty(rec, 'child', { value: child, enumerable: false });
  Object.defineProperty(rec, 'exitP', { value: exitP, enumerable: false });
  return rec;
}
const exited = (rec) => rec.times.exit != null;
function startJMeter(dir, env, props) {
  const args = ['-Duser.timezone=UTC', '-Xms128m', '-Xmx512m', '-jar', path.join(env.home, 'bin', 'ApacheJMeter.jar'), '-n', '-t', 'plan.jmx', '-l', 'results.jtl', '-j', 'jmeter.log',
    '-Jjmeterengine.nongui.port=0', ...Object.entries({ 'live.dashboard.open.browser': 'false', 'live.dashboard.bind': '127.0.0.1', ...props }).map(([k, v]) => `-J${k}=${v}`)];
  const rec = watchProcess(spawn(env.java, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }), 'jmeter');
  rec.args = args.slice(args.indexOf('-n'));
  return rec;
}
async function waitPort(rec, port, ms = 60000) {
  const t0 = Date.now();
  while (!exited(rec) && Date.now() - t0 < ms) { if (await tcpOpen('127.0.0.1', port, 150)) { rec.times.found = Date.now(); return true; } await sleep(100); }
  return false;
}
async function waitT0(dir, rec, ms = 60000) {
  const t0 = Date.now();
  while (!exited(rec) && Date.now() - t0 < ms) {
    let log = ''; try { log = fs.readFileSync(path.join(dir, 'jmeter.log'), 'utf8'); } catch { /* not yet */ }
    const m = /L12 t0 (\d+)/.exec(log); if (m) return Number(m[1]);
    await sleep(100);
  }
  return null;
}
async function waitExit(rec, ms) { await Promise.race([rec.exitP, sleep(ms)]); if (!exited(rec)) { rec.killedAtLimit = true; rec.child.kill('SIGKILL'); await Promise.race([rec.exitP, sleep(5000)]); } }
// The local addresses that listen on the port, from netstat (Windows: netstat -ano; macOS and Linux: netstat -an).
function listeners(port) {
  const win = process.platform === 'win32';
  const r = spawnSync('netstat', win ? ['-ano'] : ['-an'], { encoding: 'utf8', windowsHide: true });
  return [...new Set((r.stdout || '').split(/\r?\n/).filter((l) => /LISTEN/i.test(l) && /tcp/i.test(l)).map((l) => l.trim().split(/\s+/)[win ? 1 : 3])
    .filter((a) => a && new RegExp(`[:.]${port}$`).test(a)))];
}
async function getJson(port, p, timeout = 5000) {
  const r = await request('127.0.0.1', port, p, { timeout, maxBytes: 1 << 26 });
  if (!r) return { status: null, json: null };
  let json = null; try { json = JSON.parse(r.body); } catch { json = null; }
  return { status: r.status, json, bytes: Buffer.byteLength(r.body || '') };
}
function startProbe(dir, port, linger) {
  const child = spawn(process.execPath, [PROBE, `http://127.0.0.1:${port}`, dir, String(linger), '30'], { cwd: dir, env: { ...process.env, SSE_PROBE_FULL_SLOTS: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  return watchProcess(child, 'probe');
}
const objects = (m) => (m && m.cols ? Object.fromEntries(Object.entries(m.rows).map(([k, row]) => [k, Object.fromEntries(m.cols.map((c, i) => [c, row[i]]))])) : m);
function decode(d) {
  if (!d || typeof d !== 'object') return d;
  if (d.samplerStats) d.samplerStats = objects(d.samplerStats);
  for (const k of ['recentBuckets', 'overviewBuckets']) for (const b of d[k] || []) b.samplers = objects(b.samplers);
  if (Array.isArray(d)) for (const b of d) b.samplers = objects(b.samplers);
  return d;
}
// A raw reader of /api/events or /api/history: how it reads is the case's (read all; stop after the catch-up;
// never read). No Accept-Encoding: the server sends plain JSON, so what waits for the reader is the JSON itself.
function rawReader(port, label, pathName, how) {
  const c = { label, path: pathName, how, connectAt: Date.now(), bytes: 0, catchupAt: null, catchupBytes: null, frames: [], endAt: null, closeAt: null, stalledAt: null, resumedAt: null };
  let res = null; let buf = '';
  const req = http.request({ host: '127.0.0.1', port, path: pathName, headers: { Accept: pathName === '/api/events' ? 'text/event-stream' : 'application/json' } }, (r) => {
    res = r; c.status = r.statusCode; c.headersAt = Date.now();
    if (how === 'never') { r.pause(); c.stalledAt = Date.now(); }
    r.on('data', (d) => {
      c.bytes += d.length;
      if (pathName !== '/api/events') return;
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = (/^event: (\S+)/m.exec(block) || [])[1];
        if (ev === 'catchup' && c.catchupAt == null) { c.catchupAt = Date.now(); c.catchupBytes = block.length; if (how === 'stall-after-catchup') { r.pause(); c.stalledAt = Date.now(); } }
        else if (ev === 'bucket') { const m = /"timestamp":(\d+)/.exec(block.slice(0, 4096)) || /"timestamp":(\d+)/.exec(block); c.frames.push([Date.now(), block.length, m ? Number(m[1]) : null]); }
      }
    });
    r.on('end', () => { c.endAt = Date.now(); });
    r.on('close', () => { c.closeAt = c.closeAt || Date.now(); });
    r.on('error', () => {});
  });
  req.on('error', (e) => { c.error = String(e.code || e.message); c.closeAt = c.closeAt || Date.now(); });
  req.end();
  Object.defineProperty(c, 'resume', { value: () => { if (res) { c.resumedAt = Date.now(); res.resume(); } }, enumerable: false });
  Object.defineProperty(c, 'destroy', { value: () => { c.destroyedAt = c.destroyedAt || Date.now(); req.destroy(); }, enumerable: false });
  return c;
}

let browserP = null;
function browser() {
  if (!browserP) { const req = createRequire(path.join(PROJECT, 'tests', 'playwright', 'package.json')); browserP = req('playwright').chromium.launch(); }
  return browserP;
}
// Installed before the page's own script: the Light theme, long tasks, and what its EventSource got (no data kept).
const PAGE_INIT = `(() => {
  try { localStorage.setItem('ld_darkMode', 'false'); } catch (e) {}
  window.__l12 = { long: [], es: [] };
  try { new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__l12.long.push(Math.round(e.duration)))).observe({ entryTypes: ['longtask'] }); } catch (e) {}
  const ES = window.EventSource;
  function Wrapped(u, o) {
    const es = new ES(u, o); const log = window.__l12.es;
    es.addEventListener('open', () => log.push(['open', Date.now()]));
    es.addEventListener('error', () => log.push(['error', Date.now()]));
    es.addEventListener('catchup', (e) => log.push(['catchup', Date.now(), e.data.length]));
    es.addEventListener('bucket', (e) => { const i = e.data.indexOf('"timestamp":'); const m = i >= 0 ? /^\\d+/.exec(e.data.slice(i + 12, i + 30)) : null; log.push(['bucket', Date.now(), e.data.length, m ? Number(m[0]) : null]); });
    return es;
  }
  Wrapped.prototype = ES.prototype; Wrapped.CONNECTING = 0; Wrapped.OPEN = 1; Wrapped.CLOSED = 2;
  window.EventSource = Wrapped;
})()`;
async function openPage(port, name, offsetMs = 0) {
  const b = await browser();
  const ctx = await b.newContext({ timezoneId: 'UTC', locale: 'en-US', viewport: { width: 1400, height: 900 } });
  if (offsetMs) await ctx.clock.install({ time: Date.now() + offsetMs });
  await ctx.addInitScript(PAGE_INIT);
  const page = await ctx.newPage();
  const rec = { name, offsetMs, opened: Date.now(), errors: [], consoleErrors: [], failures: [], reads: {} };
  page.on('pageerror', (e) => rec.errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_|EventSource/i.test(m.text())) rec.consoleErrors.push(m.text().slice(0, 300)); });
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
  Object.defineProperty(rec, 'page', { value: page, enumerable: false });
  Object.defineProperty(rec, 'ctx', { value: ctx, enumerable: false });
  return rec;
}
// Runs in the page: what it shows now (the header, the cards, the Summary chart's lines, the filter bar).
function viewInPage(opts) {
  const $ = (id) => document.getElementById(id);
  const txt = (id) => ($(id) ? $(id).textContent.trim() : null);
  const shown = (id) => { const e = $(id); return !!e && getComputedStyle(e).display !== 'none'; };
  const v = { now: Date.now(), elapsed: txt('elapsed'), status: txt('testStatus'), live: txt('liveLabel'), paused: $('btnPause') ? $('btnPause').textContent.trim() : null,
    cards: { samples: txt('valSamples'), errorRate: txt('valErrorRate'), duration: txt('valDuration'), threads: txt('valThreads'), avg: txt('valAvgRT'), p95: txt('valP95'), throughput: txt('valThroughput'), errors: txt('valTotalErrors') },
    apdexShown: shown('apdexBadge'), nan: /\bNaN\b/.test(document.body.innerText),
    state: window.S ? { start: S.testStartTime, end: S.testEndTime, points: S.timestamps.length, ovHead: S.ovHead, lastTs: S.timestamps.length ? S.timestamps[S.timestamps.length - 1] : null,
      buffer: S.pauseBuffer.length, cap: maxSeriesPoints(), window: S.windowSeconds, known: S.knownSamplers.length } : null,
    es: window.__l12 ? window.__l12.es.slice() : [], long: window.__l12 ? window.__l12.long.slice() : [] };
  const c = window.S && S.charts && S.charts.summaryRTChart;
  if (c) { const o = c.getOption(); v.series = (o.series || []).map((s) => ({ name: s.name, data: (s.data || []).map((p) => [p[0], p[1] == null ? null : p[1]]) })); }
  if (opts && opts.pills) v.pills = [...document.querySelectorAll('#samplerFilterList .sampler-pill')].map((p) => { const n = p.querySelector('.sampler-name'); return { name: n ? n.textContent : null, title: n ? n.title : null, checked: p.classList.contains('checked') }; });
  return v;
}
function tableInPage() {
  return [...document.querySelectorAll('#samplerTableBody tr')].map((r) => {
    const n = r.querySelector('.sampler-name-text'); const cell = r.querySelector('.sampler-name-cell');
    return n ? { name: n.textContent, title: n.getAttribute('title'), total: r.classList.contains('total-sampler-row'), indent: cell ? (cell.getAttribute('style') || '') : '' } : { text: r.textContent.trim() };
  });
}
function errorsInPage() { return [...document.querySelectorAll('#errorTableBody tr')].slice(0, 20).map((r) => [...r.querySelectorAll('td')].map((td) => td.textContent.trim())); }
function injectedInPage() {
  const q = (s) => document.querySelectorAll(s).length;
  return { flag: window.__l12xss || null, img: q('#samplerTableBody img, #samplerFilterList img'), b: q('#samplerTableBody b, #samplerFilterList b'), script: q('#samplerTableBody script, #samplerFilterList script') };
}
// Every step on a page has 15 s. A step that times out is recorded on the page (the step, its error, and whether the
// page's script still answers); a page whose script no longer answers is stuck and is left out of the steps after it.
// So one page cannot stop the case: the checks that need its reads fail, with the failure in their note.
const within = (pr, ms, what) => { pr.catch(() => {}); return Promise.race([pr, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: no answer in ${ms / 1000} s`)), ms))]); };
async function step(p, what, fn) {
  if (p.stuck) return undefined;
  try { return await within(fn(), 15000, what); } catch (e) {
    const alive = await within(p.page.evaluate(() => document.readyState), 5000, 'its script').catch((x) => String(x.message || x).split('\n')[0]);
    p.failures.push({ step: what, at: Date.now(), error: String(e.message || e).split('\n')[0].slice(0, 200), script: alive });
    if (alive !== 'complete' && alive !== 'interactive') p.stuck = true;
    return undefined;
  }
}
const ev = (p, what, fn, arg) => step(p, what, () => p.page.evaluate(fn, arg));
const tap = (p, sel) => step(p, `click ${sel}`, () => p.page.click(sel, { timeout: 14000 }));
// The X axis's time labels as the page's own formatter writes them for each point drawn, in the mode the page is in.
function labelsInPage() {
  const c = window.S && S.charts && S.charts.summaryRTChart; if (!c) return null;
  const o = c.getOption(); const f = o.xAxis && o.xAxis[0] && o.xAxis[0].axisLabel ? o.xAxis[0].axisLabel.formatter : null;
  const xs = [...new Set((o.series || []).flatMap((q) => (q.data || []).map((p) => p[0])))].sort((a, b) => a - b);
  return { mode: S.timeDisplay, labels: typeof f === 'function' ? xs.map((x) => [x, f(x)]) : null };
}
// Both modes' labels: the page's own Clock/Elapsed button pressed, read, and pressed back.
async function readLabels(p, key) {
  const one = await ev(p, `labels ${key}`, labelsInPage); await tap(p, '#timeDisplayBtn'); await sleep(500);
  const two = await ev(p, `labels ${key}`, labelsInPage); await tap(p, '#timeDisplayBtn'); await sleep(300);
  p.reads[key].labels = [one, two];
}
// A read: the Summary tab's view (and the filter bar); with full, then the Samplers and Errors tabs too.
async function readPage(p, key, { full = false } = {}) {
  const v = (await ev(p, `read ${key}`, viewInPage, { pills: true })) || { missing: true };
  v.at = Date.now();
  p.reads[key] = v;
  if (full) await readTabs([p], key);
  return v;
}
// The Samplers table (names, titles, indent) and the Errors table of each page, read page after page on each tab.
async function readTabs(ps, key) {
  for (const p of ps) await tap(p, '.tab-btn[data-tab="samplers"]');
  await sleep(400);
  for (const p of ps) { p.reads[key].table = await ev(p, `table ${key}`, tableInPage); p.reads[key].injected = await ev(p, `markup ${key}`, injectedInPage); }
  for (const p of ps) await tap(p, '.tab-btn[data-tab="errors"]');
  await sleep(400);
  for (let i = 0; i < 4; i++) {
    const rows = []; for (const p of ps) rows.push((await ev(p, `errors ${key}`, errorsInPage)) || []);
    ps.forEach((p, j) => { p.reads[key].errorRows = rows[j]; });
    if (rows.every((q) => eq(q.map((row) => row[0]), rows[0].map((row) => row[0])))) break;
    await sleep(700);
  }
  for (const p of ps) await tap(p, '.tab-btn[data-tab="summary"]');
  await sleep(400);
}
// Pages read right after the same update: retried until they show the same last slot and the same Total Samples.
async function readTogether(ps, key, lead) {
  if (lead) await nextUpdate(lead);
  for (let i = 0; i < 12; i++) {
    for (const p of ps) await readPage(p, key);
    const vs = ps.map((p) => p.reads[key]);
    if (vs.every((v) => v.state && vs[0].state && v.state.lastTs === vs[0].state.lastTs && v.cards.samples === vs[0].cards.samples)) return true;
    await sleep(250);
  }
  return false;
}
// Waits until the page has drawn a new update (its last slot moved on), so pages read right after it saw the same one.
async function nextUpdate(p, ms = 8000) {
  const last = () => ev(p, 'its last slot', () => (window.S && S.timestamps.length ? S.timestamps[S.timestamps.length - 1] : null));
  const s0 = await last();
  const t0 = Date.now();
  while (Date.now() - t0 < ms && !p.stuck) { const s = await last(); if (s !== s0) return s; await sleep(100); }
  return null;
}
// A screenshot of the page as it is (the Light theme), in <case>/shots/: what a candidate shows the owner.
async function shot(p, dir, name) { try { fs.mkdirSync(path.join(dir, 'shots'), { recursive: true }); await p.page.screenshot({ path: path.join(dir, 'shots', `${name}.png`) }); } catch { /* the page is gone */ } }
async function closePages(pages) { for (const p of pages) { try { await p.ctx.close(); } catch { /* closed */ } } }
async function waitLabel(p, re, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { let l = null; try { l = await ev(p, 'its label', () => document.getElementById('liveLabel').textContent); } catch { l = null; } if (re.test(l || '')) return Date.now(); await sleep(150); } return null; }
async function waitEnded(port, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const s = await getJson(port, '/api/status', 1500); if (s.json && s.json.testRunning === false) return { at: Date.now(), status: s.json }; await sleep(250); }
  return null;
}
async function pollClients(port, list, stop) { while (!stop.done) { const s = await getJson(port, '/api/status', 1500); list.push([Date.now(), s.json ? s.json.connectedClients : null, s.json ? s.json.totalSamples : null]); await sleep(1000); } }
const until = async (t0, sec) => { const w = t0 + sec * 1000 - Date.now(); if (w > 0) await sleep(w); };
function freeze(p, ms) { return p.page.evaluate((m) => { setTimeout(() => { const e = performance.now() + m; while (performance.now() < e) { /* the tab is frozen */ } }, 0); return true; }, ms); }

// --- one case ---------------------------------------------------------------------------------
async function runCase(id, x, env) {
  const dir = path.join(outDir, id);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const sched = scheduleOf(id, dataSet);
  fs.writeFileSync(path.join(dir, 'schedule.json'), JSON.stringify({ threads: sched.threads }));
  fs.writeFileSync(path.join(dir, 'plan.jmx'), fs.readFileSync(PLAN, 'utf8'));
  const D = DATA_SETS[dataSet];
  const props = { 'live.dashboard.port': x.P, 'live.dashboard.idle.timeout': 5, 'l12.schedule': 'schedule.json', 'l12.threads': sched.threads.length, 'l12.tailMs': 0 };
  if (id === 'empty') Object.assign(props, { 'l12.threads': D.empty.threads, 'l12.tailMs': D.empty.tailMs }, D.empty.props);
  if (id === 'history') Object.assign(props, { 'live.dashboard.window.max': WINDOW_MAX, 'live.dashboard.update.interval': D.history.interval });
  if (id === 'slow') Object.assign(props, { 'live.dashboard.window.max': WINDOW_MAX, 'live.dashboard.update.interval': D.slow.interval });
  const o = { id, dataSet: Number(dataSet), P: x.P, props, pages: {}, readers: {}, api: {}, clients: [], marks: {} };
  const pages = []; const readers = [];
  const jm = startJMeter(dir, env, props); o.jm = jm;
  let probe = null; const stop = { done: false }; let poller = null;
  try {
    if (!(await waitPort(jm, x.P))) throw new Error(`no dashboard on ${x.P}`);
    o.listen = listeners(x.P);
    if (!o.listen.length || o.listen.some((a) => !/^127\.0\.0\.1[:.]/.test(a))) throw new Error(`the dashboard listens on ${o.listen.join(', ') || 'nothing netstat shows'}, not on 127.0.0.1 only`);
    probe = startProbe(dir, x.P, 4);
    poller = pollClients(x.P, o.clients, stop);
    if (id === 'empty') await caseEmpty(o, x, pages, jm, dir);
    else if (id === 'names') await caseNames(o, x, pages, jm, dir, sched);
    else if (id === 'history') await caseHistory(o, x, pages, jm, dir, D.history);
    else if (id === 'slow') await caseSlow(o, x, pages, readers, jm, dir, D.slow);
  } catch (e) { o.error = String(e && e.stack || e); }
  for (const p of pages) o.pages[p.name] = { name: p.name, offsetMs: p.offsetMs, opened: p.opened, errors: p.errors, consoleErrors: p.consoleErrors, failures: p.failures, stuck: !!p.stuck, reads: p.reads };
  for (const r of readers) { r.destroy(); o.readers[r.label] = r; }
  await closePages(pages);
  stop.done = true; if (poller) await poller;
  if (probe) await waitExit(probe, 60000);
  await waitExit(jm, 90000);
  o.schedule = { names: sched.names, failures: sched.failures, rows: sched.threads.map((t) => t.length), plannedEnds: sched.threads.map((t) => t.map((s) => s.end)) };
  fs.writeFileSync(path.join(dir, 'obs.json'), JSON.stringify(o, null, 1));
  console.log(`[l12] ${id}: JMeter exit ${jm.exitCode}${jm.killedAtLimit ? ' (killed at the limit)' : ''}${o.error ? ' ERROR ' + o.error.split('\n')[0] : ''}`);
  if (['names', 'history', 'slow'].includes(id) && !o.error) runLidSuite(dir, id, env);
}

async function caseEmpty(o, x, pages, jm, dir) {
  const p = await openPage(x.P, 'control'); pages.push(p);
  await sleep(4000);
  await readPage(p, 'running', { full: true });
  o.api.historyRunning = await getJson(x.P, '/api/history');
  o.api.statusRunning = await getJson(x.P, '/api/status');
  const end = await waitEnded(x.P, 60000); o.marks.ended = end && end.at;
  o.marks.endedLabel = await waitLabel(p, /ENDED/, 8000);
  await readPage(p, 'ended', { full: true });
  await shot(p, dir, 'control-ended');
  o.api.historyEnded = await getJson(x.P, '/api/history');
  o.api.statusEnded = await getJson(x.P, '/api/status');
}

async function caseNames(o, x, pages, jm, dir, sched) {
  const p = await openPage(x.P, 'control'); pages.push(p);
  const t0 = await waitT0(dir, jm); o.t0 = t0;
  await until(t0, 20);
  await readPage(p, 'running', { full: true });
  const end = await waitEnded(x.P, 180000); o.marks.ended = end && end.at;
  o.marks.endedLabel = await waitLabel(p, /ENDED/, 8000);
  await sleep(1000);
  await readPage(p, 'ended', { full: true });
  o.api.history = await getJson(x.P, '/api/history', 20000);
  if (o.api.history.json) o.api.history.json = decode(o.api.history.json);
  o.api.lateCatchup = await catchupOf(x.P);
}
// The catch-up a new tab gets (the first event of /api/events), its size, and the time it took.
function catchupOf(port) {
  return new Promise((resolve) => {
    const t0 = Date.now(); let buf = ''; let done = false;
    const finish = (v) => { if (!done) { done = true; req.destroy(); resolve(v); } };
    const req = http.request({ host: '127.0.0.1', port, path: '/api/events', headers: { Accept: 'text/event-stream' } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c) => {
        buf += c; const i = buf.indexOf('\n\n');
        if (i < 0) return;
        const block = buf.slice(0, i);
        if (!/^event: catchup/m.test(block)) { buf = buf.slice(i + 2); return; }
        const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
        let d = null; try { d = decode(JSON.parse(data)); } catch (e) { d = { parseError: String(e) }; }
        finish({ ms: Date.now() - t0, bytes: Buffer.byteLength(data), data: d });
      });
      res.on('end', () => finish(null));
    });
    req.setTimeout(60000, () => finish(null)); req.on('error', () => finish(null)); req.end();
  });
}

async function caseHistory(o, x, pages, jm, dir, c) {
  const control = await openPage(x.P, 'control'); const paused = await openPage(x.P, 'paused');
  const ahead = await openPage(x.P, 'ahead', CLOCK_OFFSET); const behind = await openPage(x.P, 'behind', -CLOCK_OFFSET); const clockControl = await openPage(x.P, 'clock-control');
  pages.push(control, paused, ahead, behind, clockControl);
  const t0 = await waitT0(dir, jm); o.t0 = t0;
  await until(t0, 5);
  for (const p of [ahead, behind, clockControl]) await tap(p, '#windowToggle [data-window="60"]');
  await until(t0, c.pauseAt);
  await tap(paused, '#btnPause'); o.marks.pausedAt = Date.now();
  await until(t0, c.pauseAt + 2 * c.interval + 1);
  await nextUpdate(control);
  await readPage(control, 'pause-early'); await readPage(paused, 'pause-early');
  for (const [i, s] of c.readAt.entries()) {
    await until(t0, s);
    o.marks[`together${i + 1}`] = await readTogether([clockControl, ahead, behind], `running-${i + 1}`, clockControl);
    if (i === 0) for (const p of [clockControl, ahead, behind]) await shot(p, dir, `${p.name}-running-1`);
    await readTabs([clockControl, ahead, behind], `running-${i + 1}`);
  }
  await until(t0, c.resumeAt - 2);
  await nextUpdate(control);
  await readPage(control, 'pause-held'); await readPage(paused, 'pause-held');
  await readTabs([control, paused], 'pause-held');
  await tap(paused, '#btnPause'); o.marks.resumedAt = Date.now();
  await sleep(500);
  o.marks.togetherResumed = await readTogether([control, paused], 'pause-resumed', null);
  await readTabs([control, paused], 'pause-resumed');
  await until(t0, c.lateAt);
  const late = await openPage(x.P, 'late'); pages.push(late); o.marks.lateOpened = Date.now();
  const end = await waitEnded(x.P, 120000); o.marks.ended = end && end.at;
  o.marks.endedLabel = await waitLabel(control, /ENDED/, 8000);
  await sleep(1500);
  const all = [control, paused, late, clockControl, ahead, behind];
  for (const p of all) await readPage(p, 'ended');
  for (const p of [control, late]) await shot(p, dir, `${p.name}-ended`);
  await readTabs(all, 'ended');
  for (const p of [clockControl, ahead, behind]) await readLabels(p, 'ended');
  o.api.history = await getJson(x.P, '/api/history', 20000);
  if (o.api.history.json) o.api.history.json = decode(o.api.history.json);
  o.api.lateCatchup = await catchupOf(x.P);
}

async function caseSlow(o, x, pages, readers, jm, dir, c) {
  const control = await openPage(x.P, 'control'); const short = await openPage(x.P, 'frozen-short'); const long = await openPage(x.P, 'frozen-long');
  pages.push(control, short, long);
  const t0 = await waitT0(dir, jm); o.t0 = t0;
  await until(t0, c.r1At); readers.push(rawReader(x.P, 'R1', '/api/events', 'stall-after-catchup'));
  await until(t0, c.freezeAt);
  await freeze(short, c.freezeShort * 1000); await freeze(long, c.freezeLong * 1000); o.marks.frozenAt = Date.now();
  await until(t0, c.stallAt); readers.push(rawReader(x.P, 'R2', '/api/events', 'never'), rawReader(x.P, 'R3', '/api/events', 'never'));
  await until(t0, c.n1At); readers.push(rawReader(x.P, 'N1', '/api/events', 'read'));
  await until(t0, c.hAt); readers.push(rawReader(x.P, 'H', '/api/history', 'read'));
  await until(t0, c.historyStallAt); readers.push(rawReader(x.P, 'R4', '/api/history', 'never'), rawReader(x.P, 'R5', '/api/history', 'never'));
  await until(t0, c.n2At); readers.push(rawReader(x.P, 'N2', '/api/events', 'read'));
  await until(t0, c.p2At); const p2 = await openPage(x.P, 'new-page'); pages.push(p2);
  await until(t0, c.r1ResumeAt); readers.find((r) => r.label === 'R1').resume();
  await until(t0, c.freezeAt + c.freezeLong + 2);
  await until(t0, c.historyStallEnd);
  for (const r of readers.filter((q) => ['R2', 'R3', 'R4', 'R5'].includes(q.label))) r.destroy();
  o.marks.historyStallEnded = Date.now();
  const end = await waitEnded(x.P, 200000); o.marks.ended = end && end.at;
  o.marks.endedLabel = await waitLabel(control, /ENDED/, 8000);
  await sleep(2000);
  for (const p of [control, short, long, p2]) await readPage(p, 'ended');
}

function runLidSuite(dir, id, env) {
  const args = [SUITE, dir, '--families', 'L1,L2', '--out', path.join(dir, 'lid-suite'), '--scope', `the LID suite over family L12's case ${id}${dataSet !== '1' ? ', data set ' + dataSet : ''}`];
  if (id === 'history') args.push('--children', '^Checkout flow-\\d+$');
  if (mission) args.push('--mission', mission);
  const r = spawnSync(process.execPath, args, { cwd: PROJECT, env: { ...process.env, JMETER_HOME: env.home }, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26 });
  fs.writeFileSync(path.join(dir, 'lid-suite.out'), (r.stdout || '') + (r.stderr || ''));
  console.log(`[l12] ${id}: lid-suite L1, L2 exit ${r.status}: ${((r.stdout || '').split('\n').find((l) => /checks,/.test(l)) || '').trim()}`);
}

// --- reading a run back ----------------------------------------------------------------------
function readJtl(file) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const csv = parseCsv(text); const head = csv.shift() || []; const col = (n) => head.indexOf(n);
  // A transaction's steps follow it in its own thread; another thread's row can be written between them (seen in a
  // real run: a Login row between Checkout flow and Checkout flow-0), so the parent is the thread's last top row.
  const rows = []; let bad = 0; const parents = new Map();
  for (const row of csv) {
    const ts = Number(row[col('timeStamp')]);
    if (!(ts > 0) || row.length !== head.length) { bad++; continue; }
    const r = { ts, elapsed: Number(row[col('elapsed')]), label: row[col('label')], success: row[col('success')] === 'true', thread: row[col('threadName')], idle: Number(row[col('IdleTime')]) || 0 };
    r.end = r.ts + r.elapsed + r.idle;
    const parent = parents.get(r.thread);
    if (parent && r.label.startsWith(parent.label + '-') && /-\d+$/.test(r.label) && r.ts >= parent.ts && r.end <= parent.end + 1) { r.child = true; r.slotEnd = parent.end; } else { parents.set(r.thread, r); r.slotEnd = r.end; }
    rows.push(r);
  }
  return { head, rows, bad };
}
function readNdjson(file) { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } }
const cache = {};
function load(id) {
  if (id in cache) return cache[id];
  const d = path.join(outDir, id);
  if (!fs.existsSync(path.join(d, 'obs.json'))) return (cache[id] = null);
  const o = JSON.parse(fs.readFileSync(path.join(d, 'obs.json'), 'utf8'));
  o.jtl = readJtl(path.join(d, 'results.jtl'));
  o.sse = readNdjson(path.join(d, 'sse.ndjson'));
  try { o.log = fs.readFileSync(path.join(d, 'jmeter.log'), 'utf8'); } catch { o.log = ''; }
  return (cache[id] = o);
}

// --- what the checks compare ------------------------------------------------------------------------
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Passes when every value the check expects is the actual one; the actual's other fields are there to read, not judged.
const plain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const r = (expected, actual, ok) => ({ expected, actual, ok: ok !== undefined ? !!ok : plain(expected) && plain(actual) ? Object.keys(expected).every((k) => eq(expected[k], actual[k])) : eq(expected, actual) });
const sortU = (a) => [...a].sort((p, q) => (p < q ? -1 : p > q ? 1 : 0));
const read = (o, page, key) => (o && o.pages && o.pages[page] && o.pages[page].reads ? o.pages[page].reads[key] : undefined);
const num = (t) => { if (t == null) return null; const m = /-?[\d,]+(\.\d+)?/.exec(String(t)); return m ? Number(m[0].replace(/,/g, '')) : null; };
const secs = (t) => { const m = /^(\d+):(\d\d):(\d\d)$/.exec(String(t || '')); return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null; };
const topRows = (o) => (o.jtl ? o.jtl.rows.filter((x) => !x.child) : []);
const buckets = (o) => o.sse.filter((l) => l.ev === 'bucket' && l.phase === 'live');
// The end's broadcast can close two slots at once; only its newest message carries the summaries
// (LiveAggregator, "only the newest message carries them"), so the final update is the last one.
// The update interval the run's stream reports (ms): the case's own, so a control of another case is judged at its own.
const intervalOf = (o) => { const c = o.sse.find((l) => l.ev === 'catchup' && l.interval > 0); return c ? c.interval : 2000; };
const finalBucket = (o) => { const b = buckets(o).filter((l) => l.testRunning === false); return b.length ? b[b.length - 1] : null; };
const logMs = (line) => { const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d),(\d{3})/.exec(line || ''); return m ? Date.parse(`${m[1]}T${m[2]}.${m[3]}Z`) : null; };
const logLine = (o, re) => (o.log.split(/\r?\n/).find((l) => re.test(l)) || null);
// The run's start and end as JMeter logs them (every JVM runs in UTC).
const runSpan = (o) => { const a = logMs(logLine(o, /StandardJMeterEngine: Running the test!/)); const b = logMs(logLine(o, /StandardJMeterEngine: Notifying test listeners of end of test/)); return a && b ? (b - a) / 1000 : null; };
const seriesOf = (v) => (v && v.series ? v.series.map((s) => ({ name: s.name, data: s.data })) : null);
const pointsOf = (v) => (v && v.series && v.series[0] ? v.series[0].data.length : null);
const pillsOf = (v) => (v && v.pills ? v.pills.map((p) => [p.name, p.checked]) : null);
const tableOf = (v) => (v && v.table ? v.table.map((t) => [t.name, t.title, t.indent]) : null);
// JMeter's StatCalculator.getPercentPoint, as lid-suite.mjs holds it: rank round(n * p), the value that reaches it.
const PCT = { p50: 0.5, p90: Math.fround(0.9), p95: Math.fround(0.95), p99: Math.fround(0.99) };
const percentPoint = (sorted, p) => (sorted.length ? sorted[Math.max(0, Math.floor(sorted.length * p + 0.5) - 1)] : null);
function minuteStats(rows) {
  const el = rows.map((q) => q.elapsed).sort((a, b) => a - b);
  return { samples: rows.length, errors: rows.filter((q) => !q.success).length, minResponseTime: el[0], maxResponseTime: el[el.length - 1],
    avgResponseTime: Number((el.reduce((a, b) => a + b, 0) / el.length).toPrecision(7)), p50: percentPoint(el, PCT.p50), p90: percentPoint(el, PCT.p90), p95: percentPoint(el, PCT.p95), p99: percentPoint(el, PCT.p99) };
}
const pick = (m, keys) => (m ? Object.fromEntries(keys.map((k) => [k, m[k]])) : null);
// Counts, extremes and percentiles exactly; the mean to the 7 significant digits the wire carries (as lid-suite.mjs).
const sameStats = (got, want) => !!got && !!want && MINUTE_KEYS.every((k) => (k === 'avgResponseTime' ? got[k] != null && Math.abs(got[k] - want[k]) <= Math.max(1e-6 * Math.abs(want[k]), 1e-9) : got[k] === want[k]));
// What a page's Full chart covers: a minute point (on a minute, the next point a minute or more later) its minute, a live
// point its slot. Returns the kind of each point and the run's slots (first sample's to last one's) that no point covers.
function coverage(o, v, iv) {
  const xs = v && v.series && v.series[0] ? v.series[0].data.map((p) => p[0]) : [];
  const kind = xs.map((x, i) => (x % 60000 === 0 && i + 1 < xs.length && xs[i + 1] - x >= 60000 ? 'minute' : 'live'));
  const spans = xs.map((x, i) => [x, x + (kind[i] === 'minute' ? 60000 : iv)]);
  const ends = topRows(o).map((q) => q.slotEnd); const missing = [];
  if (ends.length) for (let t = Math.floor(Math.min(...ends) / iv) * iv; t <= Math.floor(Math.max(...ends) / iv) * iv; t += iv) if (!spans.some(([a, b]) => t >= a && t < b)) missing.push(t);
  return { xs, kind, missing, minutes: kind.filter((k) => k === 'minute').length, live: kind.filter((k) => k === 'live').length };
}
const firstMinuteOf = (o) => Math.floor(topRows(o).reduce((a, q) => Math.min(a, q.slotEnd), Infinity) / 60000) * 60000;
const span = (ts) => (ts.length ? `${new Date(ts[0]).toISOString().slice(11, 19)} to ${new Date(ts[ts.length - 1]).toISOString().slice(11, 19)} (${ts.length} slots)` : 'none');
const MINUTE_KEYS = ['samples', 'errors', 'minResponseTime', 'maxResponseTime', 'avgResponseTime', 'p50', 'p90', 'p95', 'p99'];
// A page's clock against the host's: a read keeps both (now in the page, at on the host).
const skew = (v) => (v ? Math.round((v.now - v.at) / 1000) : null);
const esCount = (v, kind) => (v && v.es ? v.es.filter((e) => e[0] === kind).length : null);
const frameDue = (o) => { const iv = (DATA_SETS[o.dataSet].slow || {}).interval * 1000; return buckets(o).filter((b) => b.ts != null).map((b) => b.t - (b.ts + iv)); };
const reader = (o, label) => (o && o.readers ? o.readers[label] : undefined);
// The moment a reader's JSON waiting at the server passed 32 MiB: the frames the probe got after the reader stopped
// reading, summed in order (each frame's size is its JSON, which is what the server counts).
function passed32(o, since) {
  let sum = 0; for (const b of buckets(o)) { if (b.t < since) continue; sum += b.size; if (sum > 32 * 1024 * 1024) return b.t; }
  return null;
}

// --- the checks --------------------------------------------------------------------------------------
// case: the case (or case:part) judged; control: where the condition was not reached, on which the check must fail.
const DOC = {
  feat: 'docs/FEATURES.md', life: 'docs/FEATURES.md "Server Lifecycle"', window: 'docs/FEATURES.md "Time Window"', pause: 'docs/FEATURES.md "Pause Updates"; docs/Tutorial/08-Live-Features.md',
  hide: 'docs/FEATURES.md "Auto-Hide Patterns"', catchup: 'docs/FEATURES.md "Catch-Up Payload" and "Auto-Reconnect"', retention: 'docs/FEATURES.md "Time Window" (the 1-minute slots); docs/Tutorial/10-Configuration.md window.max',
  header: 'docs/FEATURES.md header: "Elapsed time -- live timer that freezes when the test ends"',
};
const KNOWN = { clock: 'C-0400', minuteGap: 'C-0401', permits: 'C-0404' };
const CHECKS = [
  // empty
  { n: 1, case: 'empty', control: 'names', row: 'LID-R-040', what: 'the results file holds its header and no sample row', rule: 'the run made no sample',
    f: (o) => r({ header: true, rows: 0 }, { header: !!(o.jtl && o.jtl.head.includes('timeStamp')), rows: o.jtl ? o.jtl.rows.length : null }) },
  { n: 2, case: 'empty', control: 'names', row: 'LID-R-040', what: 'while it runs the stream sends the catch-up and no update with a slot', rule: `${DOC.life}; LiveAggregator: no slot before the first sample`,
    f: (o) => r({ catchups: 1, updatesWithSlot: 0 }, { catchups: o.sse.filter((l) => l.ev === 'catchup' && l.phase === 'live').length, updatesWithSlot: buckets(o).filter((b) => b.testRunning !== false && b.ts != null).length }) },
  { n: 3, case: 'empty', control: 'names', row: 'LID-R-040', what: 'at the end one update with no slot: 0 samples, 0 errors, no Apdex, no sampler row; then testEnded', rule: 'the results file (no sample)',
    f: (o) => { const f = finalBucket(o); return r({ final: 1, slot: null, samples: 0, errors: 0, apdex: null, rows: 0, testEnded: true },
      { final: buckets(o).filter((b) => b.testRunning === false).length, slot: f ? f.ts ?? null : 'none', samples: f && f.cumulative ? f.cumulative.totalSamples : null, errors: f && f.cumulative ? f.cumulative.totalErrors : null,
        apdex: f && f.cumulative ? (f.cumulative.apdex ?? null) : 'none', rows: f && f.samplerStats ? Object.keys(f.samplerStats).length : null, testEnded: o.sse.some((l) => l.ev === 'event' && l.event === 'testEnded') }); } },
  { n: 4, case: 'empty', control: 'names', row: 'LID-S-020', what: '/api/history is [] while it runs and after; /api/status counts 0 samples and 0 samplers, and testRunning false after', rule: 'the results file (no sample)',
    f: (o) => r({ historyRunning: [], historyEnded: [], samples: [0, 0], samplers: [0, 0], runningAfter: false },
      { historyRunning: o.api.historyRunning && o.api.historyRunning.json, historyEnded: o.api.historyEnded && o.api.historyEnded.json,
        samples: [o.api.statusRunning, o.api.statusEnded].map((s) => (s && s.json ? s.json.totalSamples : null)), samplers: [o.api.statusRunning, o.api.statusEnded].map((s) => (s && s.json ? s.json.knownSamplers : null)),
        runningAfter: o.api.statusEnded && o.api.statusEnded.json ? o.api.statusEnded.json.testRunning : null }) },
  { n: 5, case: 'empty', control: 'names', row: 'LID-R-040', what: 'the page while it runs: Total Samples 0, error rate 0, Total Errors 0, the Samplers table "Waiting for data...", the Errors table "No errors", no Apdex badge, LIVE', rule: `inventory LID-R-040; docs/Tutorial/05-Errors-Tab.md "Zero errors"`,
    f: (o) => { const v = read(o, 'control', 'running'); return r({ samples: 0, errorRate: 0, errors: 0, table: 'Waiting for data...', errorTable: 'No errors', apdex: false, live: 'LIVE' },
      { samples: num(v && v.cards.samples), errorRate: num(v && v.cards.errorRate), errors: num(v && v.cards.errors), table: v && v.table ? (v.table.length === 1 ? v.table[0].text ?? 'a row' : `${v.table.length} rows`) : null,
        errorTable: v && v.errorRows ? (v.errorRows.length === 1 ? v.errorRows[0].join(' ') : `${v.errorRows.length} rows`) : null, apdex: v ? v.apdexShown : null, live: v ? v.live : null }); } },
  { n: 6, case: 'empty', control: 'names', row: 'LID-R-040', what: "after the end: ENDED; the header's Elapsed and the Duration card both read the run's length from its start (no first sample), within a second of JMeter's log", rule: `${DOC.feat} Duration; inventory LID-R-040 "Duration counts from test start"; jmeter.log`,
    f: (o) => { const v = read(o, 'control', 'ended'); const span = runSpan(o); const e = secs(v && v.elapsed); const d = secs(v && v.cards.duration);
      return r({ live: 'ENDED', elapsedVsLog: 'within 1 s', durationVsLog: 'within 1 s' }, { live: v ? v.live : null, elapsed: v ? v.elapsed : null, duration: v ? v.cards.duration : null, log: span,
        elapsedVsLog: e != null && span != null && Math.abs(e - span) <= 1 ? 'within 1 s' : `${e} vs ${span}`, durationVsLog: d != null && span != null && Math.abs(d - span) <= 1 ? 'within 1 s' : `${d} vs ${span}` },
      !!v && v.live === 'ENDED' && e != null && d != null && span != null && Math.abs(e - span) <= 1 && Math.abs(d - span) <= 1); } },
  { n: 7, case: 'empty', control: 'names', row: 'LID-R-040', what: 'no chart draws a point, no NaN is printed, and the page throws no error', rule: 'docs/Tutorial/05-Errors-Tab.md "Zero errors: Tab shows empty charts"',
    f: (o) => { const v = read(o, 'control', 'ended'); const p = o.pages.control || {}; return r({ points: 0, nan: false, errors: [] }, { points: v && v.series ? v.series.reduce((a, s) => a + s.data.length, 0) : null, nan: v ? v.nan : null, errors: [...(p.errors || []), ...(p.consoleErrors || [])] }); } },
  // Predicted a "no value" mark (the workbook's rule to follow Grafana where JMeter has nothing); but JMeter has an answer:
  // its Aggregate Report shows its TOTAL row from the start (StatVisualizer.clearData adds it, an empty
  // SamplingStatCalculator), and an empty row reads 0 in Average and in every percentile. So 0 ms is JMeter's answer.
  { n: 8, case: 'empty', control: 'names', row: 'LID-R-040', what: "the Average and P95 cards read 0 ms for a run with no sample, as the TOTAL row of JMeter's Aggregate Report reads 0 before its first sample", rule: "JMeter 5.6.3's Aggregate Report (StatVisualizer.clearData: the TOTAL row, an empty SamplingStatCalculator, from the start)",
    f: (o) => { const v = read(o, 'control', 'ended'); const act = v ? [v.cards.avg, v.cards.p95] : null;
      return r({ cards: ['0 ms', '0 ms'], samples: 0 }, { cards: act, samples: o.jtl ? o.jtl.rows.length : null }); } },
  { n: 9, case: 'empty', control: 'names', row: 'LID-R-040', what: "JMeter ran the plan to its end with no sample: exit 0, LID's start line and its end line in jmeter.log", rule: DOC.life,
    f: (o) => r({ exit: 0, start: true, end: true, rows: 0 }, { exit: o.jm.exitCode, start: /Live Dashboard \S+ started: /.test(o.log), end: /Test ended\. Dashboard remains at /.test(o.log), rows: o.jtl ? o.jtl.rows.length : null }) },
  // names
  { n: 10, case: 'names', control: 'empty', row: 'LID-R-037', what: "the late catch-up's sampler list and the final update's sampler rows are exactly the generator's 500 names, byte for byte", rule: "the generator's list (schedule.json)",
    f: (o, x) => { const want = sortU(x.names); const c = o.api.lateCatchup && o.api.lateCatchup.data; const f = finalBucket(o);
      return r({ catchup: want.length, final: want.length, same: true }, { catchup: c && c.knownSamplers ? c.knownSamplers.length : null, final: f && f.samplerStats ? Object.keys(f.samplerStats).length : null,
        same: !!c && eq(sortU(c.knownSamplers || []), want) && !!f && eq(sortU(Object.keys(f.samplerStats || {})), want) }); } },
  { n: 11, case: 'names', control: 'empty', row: 'LID-R-037', what: 'the hidden list is exactly the two names the default hide patterns match', rule: DOC.hide,
    f: (o, x) => { const c = o.api.lateCatchup && o.api.lateCatchup.data; return r(sortU(HIDDEN_NAMES), c ? sortU(c.hiddenSamplers || []) : null); } },
  { n: 12, case: 'names', control: 'empty', row: 'LID-R-038', what: "the Samplers table: a row a name below the total, each row's text and title the name as typed, no element made from a name, no page error", rule: `${DOC.feat} Samplers table (names cut with an ellipsis, the full name in the tooltip)`,
    f: (o, x) => { const v = read(o, 'control', 'ended'); const rows = v && v.table ? v.table.filter((t) => t.name != null && !t.total) : [];
      const p = o.pages.control || {};
      return r({ rows: x.names.length, names: true, titles: true, injected: { flag: null, img: 0, b: 0, script: 0 }, errors: [] },
        { rows: rows.length, names: eq(sortU(rows.map((t) => t.name)), sortU(x.names)), titles: rows.length > 0 && rows.every((t) => t.title === t.name), injected: v ? v.injected : null, errors: [...(p.errors || []), ...(p.consoleErrors || [])] }); } },
  { n: 13, case: 'names', control: 'empty', row: 'LID-R-037', what: 'the filter bar: Σ Total and a pill a name, each pill the name as typed, the hidden two unchecked and every other checked', rule: `${DOC.hide}; ${DOC.feat} filter bar`,
    f: (o, x) => { const v = read(o, 'control', 'ended'); const pills = v && v.pills ? v.pills.slice(1) : [];
      return r({ pills: x.names.length + 1, names: true, unchecked: sortU(HIDDEN_NAMES) }, { pills: v && v.pills ? v.pills.length : null, names: eq(sortU(pills.map((p) => p.name)), sortU(x.names)), unchecked: sortU(pills.filter((p) => !p.checked).map((p) => p.name)) }); } },
  { n: 14, case: 'names', control: 'empty', row: 'LID-R-037', what: 'the error summary names exactly the samplers that failed, each with its count of failed rows', rule: 'the results file; the schedule',
    f: (o, x) => { const c = o.api.lateCatchup && o.api.lateCatchup.data; const by = c && c.errorSummary ? c.errorSummary.bySampler || c.errorSummary.samplers || null : null;
      const got = by ? Object.fromEntries(Object.entries(by).map(([k, v]) => [k, typeof v === 'number' ? v : (v.count ?? v.errors ?? v.total ?? null)])) : null;
      return r(Object.fromEntries(sortU(Object.keys(x.failures)).map((k) => [k, x.failures[k]])), got ? Object.fromEntries(sortU(Object.keys(got)).map((k) => [k, got[k]])) : null); } },
  // history
  { n: 20, case: 'history', control: 'names', row: 'LID-R-021', what: '/api/history after the end holds only the last 60 s of slots: at least 60 s of them, at most one slot more, none older; the run is older than that', rule: DOC.retention,
    f: (o) => { const iv = intervalOf(o); const h = o.api.history && Array.isArray(o.api.history.json) ? o.api.history.json : null; const ts = h ? h.map((b) => b.timestamp) : [];
      const first = topRows(o).reduce((a, q) => Math.min(a, q.slotEnd), Infinity); const lastEnd = ts.length ? ts[ts.length - 1] + iv : null; const min = Math.ceil(WINDOW_MAX * 1000 / iv);
      return r({ slots: `${min} or ${min + 1}`, spacing: [iv], oldestAfterLimit: true, runOlder: true }, { slots: ts.length >= min && ts.length <= min + 1 ? `${min} or ${min + 1}` : ts.length,
        spacing: [...new Set(ts.slice(1).map((t, i) => t - ts[i]))], oldestAfterLimit: ts.length ? ts[0] >= lastEnd - WINDOW_MAX * 1000 - iv : null, runOlder: ts.length ? first < ts[0] : null }); } },
  { n: 21, case: 'history', control: 'names', row: 'LID-R-022', what: "the late catch-up's minute slots: one a minute from the first sample's to the last one's, each minute's numbers (Total and every sampler) those of the results file's samples that ended in it; some minutes older than the live window", rule: `${DOC.retention}; the results file; JMeter's percentile rule`,
    f: (o) => { const c = o.api.lateCatchup && o.api.lateCatchup.data; const ov = c ? c.overviewBuckets || [] : []; const rows = o.jtl ? o.jtl.rows : [];
      const byMin = new Map(); for (const q of rows) { const k = Math.floor(q.slotEnd / 60000) * 60000; if (!byMin.has(k)) byMin.set(k, []); byMin.get(k).push(q); }
      const want = [...byMin.keys()].sort((a, b) => a - b); const live0 = c && c.recentBuckets && c.recentBuckets.length ? c.recentBuckets[0].timestamp : Infinity;
      const bad = [];
      for (const b of ov) { const g = byMin.get(b.timestamp) || [];
        const tot = minuteStats(g.filter((q) => !q.child)); if (!sameStats(b.overall, tot)) bad.push(`${new Date(b.timestamp).toISOString().slice(11, 16)} Total ${JSON.stringify(pick(b.overall, MINUTE_KEYS))} vs ${JSON.stringify(pick(tot, MINUTE_KEYS))}`);
        const labels = [...new Set(g.map((q) => q.label))];
        for (const l of labels) { const s = minuteStats(g.filter((q) => q.label === l)); const got = b.samplers ? b.samplers[l] : null; if (!sameStats(got, s)) bad.push(`${new Date(b.timestamp).toISOString().slice(11, 16)} ${l}`); }
        if (b.samplers && Object.keys(b.samplers).length !== labels.length) bad.push(`${new Date(b.timestamp).toISOString().slice(11, 16)} ${Object.keys(b.samplers).length} samplers for ${labels.length}`); }
      const older = ov.filter((b) => b.timestamp + 60000 <= live0).length;
      return r({ minutes: want.length, timestamps: true, differences: [], olderThanLive: 'at least 2' }, { minutes: ov.length, timestamps: eq(ov.map((b) => b.timestamp), want), differences: bad.slice(0, 8), olderThanLive: older >= 2 ? 'at least 2' : older }); } },
  { n: 22, case: 'history', control: 'names', row: 'LID-R-024', what: "the page that watched the whole run (Full) draws it from its first minute: minute points first, then at most ceil(60 s / interval) + 10 live points", rule: `${DOC.window} "In Full, the part of the run older than the live window is charted from the 1-minute slots, so a long test still shows from its first minute"; inventory LID-R-024`,
    f: (o) => { const iv = intervalOf(o); const c = coverage(o, read(o, 'control', 'ended'), iv); const cap = Math.ceil(WINDOW_MAX * 1000 / iv) + 10;
      return r({ first: firstMinuteOf(o), minutePoints: 'at least 2', livePoints: `at most ${cap}` }, { first: c.xs[0] ?? null, minutePoints: c.minutes >= 2 ? 'at least 2' : c.minutes, livePoints: c.live <= cap ? `at most ${cap}` : c.live }); } },
  { n: 23, case: 'history', control: 'names', row: 'LID-R-024', what: 'a page opened after the limit was passed draws, once the run has ended, the run from its first minute, and where it and the page that watched the whole run draw a point of the same kind at the same time, the same values', rule: `${DOC.window} "so a long test still shows from its first minute, including after a page reload"`,
    f: (o) => { const iv = intervalOf(o); const a = read(o, 'control', 'ended'); const b = read(o, 'late', 'ended'); const ca = coverage(o, a, iv); const cb = coverage(o, b, iv);
      const after = o.pages.late && o.t0 ? o.pages.late.opened - o.t0 > WINDOW_MAX * 1000 : null; const diff = []; let common = 0;
      if (a && b && a.series && b.series) for (const sa of a.series) { const sb = b.series.find((q) => q.name === sa.name); if (!sb) { diff.push(`no line ${sa.name}`); continue; }
        sa.data.forEach((p, i) => { const j = cb.xs.indexOf(p[0]); if (j < 0 || ca.kind[i] !== cb.kind[j]) return; common++; if (!eq(p[1], sb.data[j][1])) diff.push(`${sa.name} at ${new Date(p[0]).toISOString().slice(11, 19)}`); }); }
      return r({ openedAfterLimit: true, first: firstMinuteOf(o), sameWhereBoth: [] }, { openedAfterLimit: after, first: cb.xs[0] ?? null, sameWhereBoth: common > 0 ? diff.slice(0, 6) : 'no common point', points: [ca.xs.length, cb.xs.length] }); } },
  { n: 24, case: 'history', control: 'names', row: 'LID-R-024', what: 'after the end, in Full, the page that watched the whole run and the page opened late leave no part of the run out: each 2 s slot from the first sample\'s to the last one\'s lies in a drawn minute point or is a drawn live point; the run is longer than the live window', rule: `${DOC.window} "In Full, the part of the run older than the live window is charted from the 1-minute slots ... and so is the minute the 2-second slots begin in once the oldest of its slots have been dropped"`, known: KNOWN.minuteGap,
    f: (o) => { const iv = intervalOf(o); const ca = coverage(o, read(o, 'control', 'ended'), iv); const cb = coverage(o, read(o, 'late', 'ended'), iv);
      const long = (o.jtl && o.jtl.rows.length ? (Math.max(...topRows(o).map((q) => q.slotEnd)) - firstMinuteOf(o)) : 0) > (WINDOW_MAX * 1000 + 60000);
      return r({ longerThanWindow: true, controlLeavesOut: 'none', lateLeavesOut: 'none' }, { longerThanWindow: long, controlLeavesOut: ca.xs.length ? span(ca.missing) : 'no chart', lateLeavesOut: cb.xs.length ? span(cb.missing) : 'no chart' }); } },
  // pause
  { n: 30, case: 'history:paused', control: 'history:control', row: 'LID-R-010', what: 'while paused the page holds still (Total Samples and the chart), while updates go on arriving', rule: DOC.pause,
    f: (o, x, who) => { const a = read(o, who, 'pause-early'); const b = read(o, who, 'pause-held'); const ca = read(o, 'control', 'pause-early'); const cb = read(o, 'control', 'pause-held');
      return r({ held: true, updatesArrived: true }, { held: !!a && !!b && a.cards.samples === b.cards.samples && eq(seriesOf(a), seriesOf(b)), updatesArrived: !!ca && !!cb && ca.cards.samples !== cb.cards.samples, samples: a && b ? [a.cards.samples, b.cards.samples] : null }); } },
  { n: 31, case: 'history:paused', control: 'history:paused-early', row: 'LID-R-010', what: 'the buffer stops at ceil(60 s / interval) + 10 updates, the older ones dropped (more updates came than it holds)', rule: 'inventory LID-R-010 (the buffer is capped at the points the page keeps)',
    f: (o, x, who, key) => { const v = read(o, 'paused', key || 'pause-held'); const iv = DATA_SETS[o.dataSet].history.interval; const cap = Math.ceil(WINDOW_MAX / iv) + 10;
      const came = Math.floor(((v ? v.at : 0) - (o.marks.pausedAt || 0)) / (iv * 1000)); return r({ buffer: cap, overflowed: true }, { buffer: v && v.state ? v.state.buffer : null, overflowed: came > cap, updatesWhilePaused: came }); } },
  { n: 32, case: 'history:resumed', control: 'history:held', row: 'LID-S-087', what: 'right after Resume the paused page shows what the page never paused shows: the lines point for point, the cards, the filter bar (names first seen in the dropped part included, the hidden one unchecked), the Samplers table with the steps under their transaction', rule: `${DOC.pause} "On resume, all buffered data is replayed so no data is lost"`,
    f: (o, x, who, key) => { const k = key || 'pause-resumed'; const a = read(o, 'control', k); const b = read(o, 'paused', k);
      const parts = { lines: !!a && !!b && eq(seriesOf(a), seriesOf(b)), cards: !!a && !!b && eq(a.cards, b.cards), filterBar: !!a && !!b && eq(pillsOf(a), pillsOf(b)), table: !!a && !!b && eq(tableOf(a), tableOf(b)),
        lateNames: !!b && !!b.pills && ['Late A', 'Checkout flow'].every((n) => b.pills.some((p) => p.name === n)), hidden: !!b && !!b.pills && b.pills.some((p) => p.name === 'Debug late' && !p.checked) };
      return r({ lines: true, cards: true, filterBar: true, table: true, lateNames: true, hidden: true }, parts); } },
  { n: 33, case: 'history:ended', control: 'history:held', row: 'LID-R-010', what: 'at the end the page that was paused still shows what the page never paused shows', rule: DOC.pause,
    f: (o, x, who, key) => { const k = key || 'ended'; const a = read(o, 'control', k); const b = read(o, 'paused', k);
      return r({ lines: true, cards: true, filterBar: true, table: true }, { lines: !!a && !!b && eq(seriesOf(a), seriesOf(b)), cards: !!a && !!b && eq(a.cards, b.cards), filterBar: !!a && !!b && eq(pillsOf(a), pillsOf(b)), table: !!a && !!b && eq(tableOf(a), tableOf(b)) }); } },
  // the browser clock
  { n: 40, case: 'history:skewed', control: 'history:true-clock', row: 'LID-C-021', what: 'with the browser clock 5 min ahead and behind, the cards, the Duration card and the Samplers table read what the page on the true clock reads', rule: `${DOC.feat}: the cards and the table are the server's figures`,
    f: (o, x, who) => { const [ah, be] = who === 'true' ? ['clock-control', 'clock-control'] : ['ahead', 'behind']; const out = {}; let ok = true;
      for (const i of [1, 2]) { const c = read(o, 'clock-control', `running-${i}`); const a = read(o, ah, `running-${i}`); const b = read(o, be, `running-${i}`);
        const same = !!c && !!a && !!b && eq(a.cards, c.cards) && eq(b.cards, c.cards) && eq(tableOf(a), tableOf(c)) && eq(tableOf(b), tableOf(c)); out[`read${i}`] = same; ok = ok && same; }
      const sk = [skew(read(o, ah, 'running-1')), skew(read(o, be, 'running-1'))]; out.clocks = sk;
      return r({ read1: true, read2: true, clocks: [300, -300] }, out, ok && Math.abs(sk[0] - 300) <= 3 && Math.abs(sk[1] + 300) <= 3); } },
  { n: 41, case: 'history:skewed', control: 'history:true-clock', row: 'LID-S-027', what: "the Errors table's times read the same on the three pages", rule: `${DOC.feat} Time Display: the samples' own times`,
    f: (o, x, who) => { const [ah, be] = who === 'true' ? ['clock-control', 'clock-control'] : ['ahead', 'behind']; const c = read(o, 'clock-control', 'running-2'); const a = read(o, ah, 'running-2'); const b = read(o, be, 'running-2');
      const sk = [skew(a), skew(b)]; const t = (v) => (v && v.errorRows ? v.errorRows.slice(0, 5).map((row) => row[0]) : null);
      return r({ same: true, clocks: [300, -300] }, { same: !!t(c) && t(c).length > 0 && eq(t(a), t(c)) && eq(t(b), t(c)), clocks: sk, times: t(c) }, !!t(c) && t(c).length > 0 && eq(t(a), t(c)) && eq(t(b), t(c)) && Math.abs(sk[0] - 300) <= 3 && Math.abs(sk[1] + 300) <= 3); } },
  { n: 42, case: 'history:skewed', control: 'history:true-clock', row: 'LID-C-021', what: "the header's Elapsed while the run goes on reads the time since the test started on every page, whatever the browser's clock (within 2 s of the page on the true clock)", rule: DOC.header, known: KNOWN.clock,
    f: (o, x, who) => { const [ah, be] = who === 'true' ? ['clock-control', 'clock-control'] : ['ahead', 'behind']; const c = read(o, 'clock-control', 'running-1'); const a = read(o, ah, 'running-1'); const b = read(o, be, 'running-1');
      const sk = [skew(a), skew(b)]; const d = (v) => (secs(v && v.elapsed) != null && secs(c && c.elapsed) != null ? secs(v.elapsed) - secs(c.elapsed) : (v ? v.elapsed : null));
      const act = { ahead: d(a), behind: d(b), trueClock: c ? c.elapsed : null, clocks: sk };
      const okSkew = Math.abs(sk[0] - 300) <= 3 && Math.abs(sk[1] + 300) <= 3;
      return r({ ahead: 'within 2 s', behind: 'within 2 s', clocks: [300, -300] }, act, okSkew && typeof act.ahead === 'number' && Math.abs(act.ahead) <= 2 && typeof act.behind === 'number' && Math.abs(act.behind) <= 2); } },
  { n: 43, case: 'history:skewed', control: 'history:true-clock', row: 'LID-C-028', what: 'the 1m window while the run goes on draws the last 60 s of the run on every page, whatever the browser clock (the same points as the page on the true clock)', rule: `${DOC.window} "1m: Last 60 seconds"; "While the test runs it ends now"`, known: KNOWN.clock,
    f: (o, x, who) => { const [ah, be] = who === 'true' ? ['clock-control', 'clock-control'] : ['ahead', 'behind']; const c = read(o, 'clock-control', 'running-1'); const a = read(o, ah, 'running-1'); const b = read(o, be, 'running-1');
      const sk = [skew(a), skew(b)]; const okSkew = Math.abs(sk[0] - 300) <= 3 && Math.abs(sk[1] + 300) <= 3;
      const act = { trueClock: pointsOf(c), ahead: pointsOf(a), behind: pointsOf(b), clocks: sk };
      return r({ ahead: 'same points', behind: 'same points', clocks: [300, -300] }, act, okSkew && pointsOf(c) > 0 && eq(seriesOf(a), seriesOf(c)) && eq(seriesOf(b), seriesOf(c))); } },
  { n: 44, case: 'history:skewed', control: 'history:true-clock', row: 'LID-C-028', what: "after the end the window and the header's Elapsed read the same on the three pages (cut from the run's end)", rule: `${DOC.window} "On a finished run: the window is the last minutes of the run"`,
    f: (o, x, who) => { const [ah, be] = who === 'true' ? ['clock-control', 'clock-control'] : ['ahead', 'behind']; const c = read(o, 'clock-control', 'ended'); const a = read(o, ah, 'ended'); const b = read(o, be, 'ended');
      const sk = [skew(a), skew(b)]; const okSkew = Math.abs(sk[0] - 300) <= 3 && Math.abs(sk[1] + 300) <= 3;
      return r({ lines: true, elapsed: true, clocks: [300, -300] }, { lines: !!c && pointsOf(c) > 0 && eq(seriesOf(a), seriesOf(c)) && eq(seriesOf(b), seriesOf(c)), elapsed: !!c && !!a && !!b && a.elapsed === c.elapsed && b.elapsed === c.elapsed, clocks: sk, values: [c && c.elapsed, a && a.elapsed, b && b.elapsed] },
        okSkew && !!c && pointsOf(c) > 0 && eq(seriesOf(a), seriesOf(c)) && eq(seriesOf(b), seriesOf(c)) && a.elapsed === c.elapsed && b.elapsed === c.elapsed); } },
  { n: 45, case: 'history:skewed', control: 'history:true-clock', row: 'LID-S-027', what: 'after the end the X axis time labels, in Clock and in Elapsed mode, read the same on the three pages, whatever the browser clock', rule: 'docs/FEATURES.md "Time Display" (Clock: the time in the browser\'s zone; Elapsed: since the test start)',
    f: (o, x, who) => { const [ah, be] = who === 'true' ? ['clock-control', 'clock-control'] : ['ahead', 'behind']; const c = read(o, 'clock-control', 'ended'); const a = read(o, ah, 'ended'); const b = read(o, be, 'ended');
      const sk = [skew(a), skew(b)]; const okSkew = Math.abs(sk[0] - 300) <= 3 && Math.abs(sk[1] + 300) <= 3;
      const mode = (v, m) => (v && v.labels ? (v.labels.find((q) => q && q.mode === m) || {}).labels || null : null);
      const same = (m) => { const l = mode(c, m); return !!l && l.length > 0 && eq(mode(a, m), l) && eq(mode(b, m), l); };
      return r({ clock: true, elapsed: true, clocks: [300, -300] }, { clock: same('clock'), elapsed: same('elapsed'), clocks: sk, labels: (mode(c, 'elapsed') || []).length, first: [mode(c, 'clock'), mode(c, 'elapsed')].map((l) => (l && l[0] ? l[0][1] : null)) },
        okSkew && same('clock') && same('elapsed')); } },
  // the slow reader
  { n: 50, case: 'slow', control: 'names', row: 'LID-R-031', what: 'the reader that reads everything gets every slot once, in order, none more than 1 s later than its usual delay after the slot (its median), while the others stall; so does the page never frozen (one catch-up, no reconnect)', rule: 'DashboardServer.SseClient: a reader that stops reading blocks that thread and no other; inventory LID-R-031',
    f: (o) => { const b = buckets(o).filter((q) => q.ts != null); const iv = (DATA_SETS[o.dataSet].slow || {}).interval * 1000; const ts = b.map((q) => q.ts);
      const gaps = ts.slice(1).filter((t, i) => t - ts[i] !== iv).length; const lag = frameDue(o); const stalled = !!reader(o, 'R2');
      const v = read(o, 'control', 'ended'); const pageBuckets = v ? v.es.filter((e) => e[0] === 'bucket' && e[3] != null).map((e) => e[3]) : [];
      const med = lag.length ? [...lag].sort((p, q) => p - q)[Math.floor(lag.length / 2)] : null; const late = lag.length ? Math.max(...lag) - med : null;
      return r({ stalled: true, gaps: 0, laterThanUsualMs: 'at most 1000', pageCatchups: 1, pageErrors: 0, pageSlots: ts.length },
        { stalled, gaps, laterThanUsualMs: late != null && late <= 1000 ? 'at most 1000' : late, usualDelayMs: med, pageCatchups: esCount(v, 'catchup'), pageErrors: esCount(v, 'error'), pageSlots: new Set(pageBuckets).size }); } },
  { n: 51, case: 'slow', control: 'slow:N1', row: 'LID-R-031', what: 'the reader that stopped after its catch-up is dropped once what waits for it passes 32 MiB: when it reads again, its stream ends', rule: 'inventory LID-R-031; DashboardServer.SseClient 1,000 frames or 32 MiB',
    f: (o, x, who) => { const c = reader(o, who || 'R1'); const t32 = c ? passed32(o, c.stalledAt || c.catchupAt || c.connectAt) : null;
      const fell = o.clients.filter((q, i) => i > 0 && q[1] != null && o.clients[i - 1][1] != null && q[1] < o.clients[i - 1][1]).map((q) => q[0]);
      return r({ ended: true, notBefore32MiB: true }, { ended: !!c && c.resumedAt != null && ((c.endAt != null && c.endAt >= c.resumedAt) || (c.closeAt != null && c.closeAt >= c.resumedAt && (c.destroyedAt == null || c.closeAt < c.destroyedAt))), notBefore32MiB: t32 != null && fell.length > 0 && fell[0] >= t32 - 4000, firstDropAt: fell.length && o.t0 ? Math.round((fell[0] - o.t0) / 1000) : null, at32MiB: t32 && o.t0 ? Math.round((t32 - o.t0) / 1000) : null }); } },
  { n: 52, case: 'slow:frozen-short', control: 'slow:new-page', row: 'LID-R-031', what: 'the page frozen for less than the limit is not dropped: one catch-up, no reconnect, and at the end it shows what the page never frozen shows, having applied every update', rule: `${DOC.catchup}; inventory LID-R-031`,
    f: (o, x, who) => { const c = read(o, 'control', 'ended'); const v = read(o, who || 'frozen-short', 'ended'); const slots = (w) => (w ? new Set(w.es.filter((e) => e[0] === 'bucket' && e[3] != null).map((e) => e[3])).size : null);
      return r({ catchups: 1, errors: 0, slots: slots(c), lines: true, cards: true }, { catchups: esCount(v, 'catchup'), errors: esCount(v, 'error'), slots: slots(v), lines: !!c && !!v && eq(seriesOf(c), seriesOf(v)), cards: !!c && !!v && eq(c.cards, v.cards) }); } },
  { n: 53, case: 'slow:frozen-long', control: 'slow:frozen-short', row: 'LID-R-031', what: 'the page frozen past the limit is dropped and, when its script runs again, opens a new connection by itself within 5 s, gets a new catch-up, and at the end shows what the page never frozen shows', rule: `inventory LID-R-031 "the page then reconnects and gets a fresh catch-up"; ${DOC.catchup}; docs/FEATURES.md "Auto-Reconnect" (waits 3 seconds, reconnects)`,
    f: (o, x, who) => { const c = read(o, 'control', 'ended'); const v = read(o, who || 'frozen-long', 'ended'); const D = DATA_SETS[o.dataSet].slow;
      const thaw = (o.marks.frozenAt || 0) + (who === 'frozen-short' ? D.freezeShort : D.freezeLong) * 1000; const err = v ? v.es.find((e) => e[0] === 'error') : null; const reopen = err ? v.es.find((e) => e[0] === 'open' && e[1] > err[1]) : null; const back = v ? v.es.filter((e) => e[0] === 'catchup')[1] : null;
      return r({ catchups: 2, reconnectWithin5s: true, lines: true, cards: true }, { catchups: esCount(v, 'catchup'), reconnectWithin5s: !!err && !!reopen && err[1] - thaw <= 5000 && reopen[1] - thaw <= 5000, catchupWaitedSeconds: reopen && back ? Math.round((back[1] - reopen[1]) / 100) / 10 : null, lines: !!c && !!v && eq(seriesOf(c), seriesOf(v)), cards: !!c && !!v && eq(c.cards, v.cards) }); } },
  { n: 54, case: 'slow:N1', control: 'slow:control-start', row: 'LID-R-030', what: 'a new reader gets its catch-up within 5 s while two other readers have stopped reading theirs', rule: `${DOC.catchup} (the catch-up is sent on connection); DashboardServer.SseClient: a stalled reader "blocks that thread and no other"`, known: KNOWN.permits,
    f: (o, x, who) => { const n = who === 'control-start' ? null : reader(o, 'N1'); const r2 = reader(o, 'R2'); const r3 = reader(o, 'R3');
      const stalled = !!n && !!r2 && !!r3 && r2.connectAt < n.connectAt && r3.connectAt < n.connectAt && (r2.bytes || 0) < 4 << 20 && (r3.bytes || 0) < 4 << 20;
      const wait = n && n.catchupAt ? Math.round((n.catchupAt - n.connectAt) / 100) / 10 : null; const h = reader(o, 'H'); const hWait = h && h.endAt ? Math.round((h.endAt - h.connectAt) / 100) / 10 : null;
      return r({ stalledBeside: true, catchupWithin5s: true }, { stalledBeside: stalled, catchupWithin5s: wait != null && wait <= 5 ? true : wait, historyAnsweredAfterSeconds: hWait }, stalled && wait != null && wait <= 5); } },
  { n: 55, case: 'slow:N2', control: 'slow:control-start', row: 'LID-R-030', what: 'a new reader and a new page get their catch-up within 5 s while two /api/history requests have stopped reading', rule: `${DOC.catchup}; DashboardServer.handleHistory (no limit on a stalled request)`, known: KNOWN.permits,
    f: (o, x, who) => { const n = who === 'control-start' ? null : reader(o, 'N2'); const r4 = reader(o, 'R4'); const r5 = reader(o, 'R5'); const p = o.pages['new-page'];
      const stalled = !!n && !!r4 && !!r5 && r4.connectAt < n.connectAt && r5.connectAt < n.connectAt && (r4.bytes || 0) < 4 << 20 && (r5.bytes || 0) < 4 << 20;
      const wait = n && n.catchupAt ? Math.round((n.catchupAt - n.connectAt) / 100) / 10 : null; const pv = p && p.reads.ended; const pc = pv ? pv.es.find((e) => e[0] === 'catchup') : null;
      const pWait = pc && p ? Math.round((pc[1] - p.opened) / 100) / 10 : null; const held = r4 && r4.destroyedAt && n ? Math.round((r4.destroyedAt - n.connectAt) / 100) / 10 : null;
      return r({ stalledBeside: true, readerWithin5s: true, pageWithin5s: true }, { stalledBeside: stalled, readerWithin5s: wait != null && wait <= 5 ? true : wait, pageWithin5s: pWait != null && pWait <= 5 ? true : pWait, stallLastedSeconds: held }, stalled && wait != null && wait <= 5 && pWait != null && pWait <= 5); } },
  { n: 56, case: 'slow', control: 'names', row: 'LID-R-031', what: 'JMeter keeps its pace while readers stall: every sample planned from the first stall to the end of the last ends within 250 ms of its planned moment', rule: "the schedule; the results file",
    f: (o) => { const stalled = !!reader(o, 'R2'); const late = []; const before = []; const byThread = new Map();
      // The stalls run from the first reader that stops (r1At) to the end of the /api/history stall; on the control
      // (the names case, no stall) every sample is judged.
      const D = DATA_SETS[o.dataSet].slow; const from = o.id === 'slow' ? D.r1At * 1000 : -Infinity; const to = o.id === 'slow' ? D.historyStallEnd * 1000 : Infinity;
      for (const q of topRows(o)) { const k = q.thread; if (!byThread.has(k)) byThread.set(k, []); byThread.get(k).push(q); }
      const threads = [...byThread.keys()].sort();
      threads.forEach((k, ti) => { const plan = (o.schedule.plannedEnds || [])[Number((/(\d+)$/.exec(k) || [0, ti + 1])[1]) - 1] || [];
        byThread.get(k).forEach((q, i) => { if (plan[i] == null || !o.t0) return; const d = q.end - (o.t0 + plan[i]); if (plan[i] >= from && plan[i] <= to) late.push(d); else if (plan[i] < from) before.push(d); }); });
      const worst = late.length ? Math.max(...late) : null;
      return r({ stalled: true, worstMs: 'at most 250' }, { stalled, worstMs: worst != null && worst <= 250 ? 'at most 250' : worst, samples: late.length, worstBeforeTheStallsMs: before.length ? Math.max(...before) : null }); } },
];
const L12_DEF = {};
for (const c of CHECKS) { c.checkId = `LID-L12-${String(c.n).padStart(3, '0')}`; if (L12_DEF[c.checkId]) throw new Error(`check ${c.checkId} used twice`); L12_DEF[c.checkId] = c.what; }

// A case:part names the page or reader a check judges; its control is another part (or another case).
// Returns [obs, who, key] for f: who is the page or reader, key the moment.
function subject(ref) {
  const [id, part] = ref.split(':');
  const o = load(id);
  const map = { paused: ['paused'], control: ['control'], 'paused-early': ['paused', 'pause-early'], resumed: ['paused', 'pause-resumed'], held: ['paused', 'pause-held'], ended: ['paused', 'ended'],
    skewed: ['skewed'], 'true-clock': ['true'], N1: ['N1'], N2: ['N2'], 'control-start': ['control-start'], 'frozen-short': ['frozen-short'], 'frozen-long': ['frozen-long'], 'new-page': ['new-page'] };
  const [who, key] = part ? (map[part] || [part]) : [undefined, undefined];
  return { o, who, key };
}

// --- judging ---------------------------------------------------------------------------------
const out = [];
const textOf = (v) => (v === undefined ? null : (v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v : JSON.stringify(v)));
function judge(ctx, skipped) {
  for (const c of CHECKS) {
    const caseId = c.case.split(':')[0];
    if (caseList && !caseList.includes(caseId)) continue;
    const base = { type: 'check', suite: 'lid', checkId: c.checkId, family: 'L12', scenario: c.case, ledgerId: null, runId: null, hub: null,
      where: `${c.row}: ${c.what} (case ${c.case})`, oracle: c.rule, evidence: `${caseId}/obs.json` };
    if (skipped[caseId]) { out.push({ ...base, expected: null, actual: null, status: 'skip', note: skipped[caseId] }); continue; }
    const x = ctx[caseId];
    const ref = fault === 'no-effect' ? c.control : c.case;
    const s = subject(ref);
    if (!s.o || !x) { out.push({ ...base, expected: null, actual: null, status: 'checker-error', note: `no run of ${ref} in ${outDir}` }); continue; }
    let v;
        try { v = c.f(s.o, x, s.who, s.key); } catch (e) { out.push({ ...base, expected: null, actual: null, status: 'checker-error', note: `the check threw: ${e.message}` }); continue; }
    let status = v.ok ? 'pass' : 'fail'; let note = s.o.error ? `the case stopped early: ${s.o.error.split('\n')[0]}` : '';
    const fails = Object.values(s.o.pages || {}).flatMap((p) => (p.failures || []).map((x) => `${p.name}: ${x.step} (${x.error}; its script: ${x.script})`));
    if (fails.length) note = `${note}${note ? '; ' : ''}steps a page did not take: ${fails.slice(0, 3).join('; ')}${fails.length > 3 ? ` and ${fails.length - 3} more` : ''}`; let known = null;
    if (fault !== 'no-effect') {
      const cs = subject(c.control);
      if (!cs.o) { status = 'checker-error'; note += ` no run of the control ${c.control}`; } else {
        let cv; try { cv = c.f(cs.o, x, cs.who, cs.key); } catch (e) { cv = { ok: false, actual: `threw: ${e.message}` }; }
        if (cv.ok) { status = 'checker-error'; note += ` the check passes on its control ${c.control} too (${textOf(cv.actual)}): it cannot tell the condition from its absence`; }
        else note += ` control ${c.control}: ${textOf(cv.actual)} (fails, as it must)`;
      }
    }
    // known-gone, as families L7 and L8: the line a known check gives the day its difference is gone (a fail that
    // says to take the difference out), so the exit code is seen to turn red.
    if (c.known && status !== 'checker-error') {
      if (fault === 'known-gone') { status = 'fail'; note = `planted fault: the known difference ${c.known} gone. ${note}`; v = { ...v, actual: v.expected }; }
      else if (status === 'fail') known = c.known;
      else { status = 'fail'; note = `the known difference ${c.known} is gone: take it out of the check. ${note}`; }
    }
    const line = { ...base, expected: textOf(v.expected), actual: textOf(v.actual), status, note: note.trim() };
    if (known) line.known = known;
    out.push(line);
  }
}
function suiteLines(ids) {
  for (const id of ids) {
    const f = path.join(outDir, id, 'lid-suite', 'results.jsonl');
    if (!fs.existsSync(f)) continue;
    for (const l of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) { const j = JSON.parse(l); if (j.type === 'check') out.push({ ...j, scenario: `L12 case ${id}${j.scenario ? ': ' + j.scenario : ''}`, evidence: j.evidence ? `${id}/lid-suite/${j.evidence}` : `${id}/lid-suite/results.jsonl` }); }
  }
}

const CASE_IDS = ['empty', 'names', 'history', 'slow'];
async function main() {
  const skipped = {}; const ctx = {};
  const ctxFile = path.join(outDir, 'cases.json');
  const wanted = CASE_IDS.filter((id) => !caseList || caseList.includes(id));
  if (judgeDir) {
    if (!fs.existsSync(ctxFile)) { console.error(`l12: ${ctxFile} is missing: --judge needs a folder this script wrote`); process.exit(2); }
    const saved = JSON.parse(fs.readFileSync(ctxFile, 'utf8'));
    Object.assign(ctx, saved.ctx); Object.assign(skipped, saved.skipped);
    if (dataSet !== null && dataSet !== String(saved.dataSet || 1)) { console.error(`l12: ${outDir} holds data set ${saved.dataSet || 1}, not ${dataSet}`); process.exit(2); }
    dataSet = String(saved.dataSet || 1);
  } else {
    if (dataSet === null) dataSet = '1';
    const env = { home: jmeterHome(), java: javaExe() };
    if (jarArg) env.home = privateHome(env.home, path.resolve(jarArg), path.join(outDir, 'jmeter'), 'l12');
    const jars = fs.readdirSync(path.join(env.home, 'lib', 'ext')).filter((n) => /^jmeter-live-dashboard-.*\.jar$/.test(n));
    if (jars.length !== 1) { console.error(`l12: ${path.join(env.home, 'lib', 'ext')} holds ${jars.length} jmeter-live-dashboard jars; exactly one is needed`); process.exit(2); }
    try { await browser(); } catch (e) { console.error(`l12: no headless Chromium (cd tests/playwright && npm ci && npx playwright install chromium): ${e.message}`); process.exit(2); }
    fs.mkdirSync(outDir, { recursive: true });
    const saved = fs.existsSync(ctxFile) ? JSON.parse(fs.readFileSync(ctxFile, 'utf8')) : null;
    if (saved && String(saved.dataSet) === dataSet) { Object.assign(ctx, saved.ctx); Object.assign(skipped, saved.skipped); }
    console.log(`[l12] cases ${wanted.join(', ')}, data set ${dataSet}, on ${env.home} (${jars[0]})`);
    let next = BASE_PORT;
    const free20 = async (from) => { for (let p = from; p < from + 20; p++) if (!(await canBind('127.0.0.1', p)) || (await tcpOpen('127.0.0.1', p, 150))) return false; return true; };
    try {
      for (const id of wanted) {
        while (!(await free20(next))) next += 20;
        const sched = scheduleOf(id, dataSet);
        ctx[id] = { P: next, names: sched.names, failures: sched.failures };
        delete skipped[id];
        next += 20;
        await runCase(id, ctx[id], env);
      }
    } finally { if (browserP) (await browserP).close(); }
    fs.writeFileSync(ctxFile, JSON.stringify({ ctx, skipped, jmeter: env.home, jar: jars[0], dataSet: Number(dataSet) }, null, 1));
  }
  if (dataSet !== '1') scope += `, data set ${dataSet}`;
  judge(ctx, skipped);
  if (!fault) suiteLines(wanted);
  const n = { checks: out.length, passed: 0, failed: 0, skipped: 0, checkerErrors: 0 };
  for (const l of out) { if (l.status === 'pass') n.passed++; else if (l.status === 'fail') n.failed++; else if (l.status === 'skip') n.skipped++; else n.checkerErrors++; }
  const summary = { type: 'summary', suite: 'lid', scope, mission, startedAt, endedAt: new Date().toISOString(), ...n, version };
  const file = path.join(outDir, fault ? `results-fault-${fault}.jsonl` : 'results.jsonl');
  fs.writeFileSync(file, out.map((l) => JSON.stringify(l)).join('\n') + '\n' + JSON.stringify(summary) + '\n');
  const knownN = out.filter((l) => l.known).length;
  console.log(`l12 ${scope}: ${n.checks} checks, ${n.passed} passed, ${n.failed} failed${knownN ? ` (${knownN} of them known differences)` : ''}, ${n.skipped} skipped, ${n.checkerErrors} checker errors`);
  for (const l of out.filter((q) => (q.status === 'fail' && !q.known) || q.status === 'checker-error')) console.log(`  ${l.status} ${l.checkId} ${l.where}: expected ${l.expected}, got ${l.actual}${l.note ? ' (' + l.note + ')' : ''}`);
  const knownIds = [...new Set(out.filter((l) => l.known).map((l) => `${l.checkId} (${l.known})`))];
  if (knownIds.length) console.log(`  known differences, failed and left out of the exit code: ${knownIds.join(', ')}`);
  console.log(`results: ${file}`);
  if (fault) {
    const def = (l) => CHECKS.find((c) => c.checkId === l.checkId);
    const reached = out.filter((l) => l.status !== 'skip' && def(l) && (fault === 'known-gone' ? def(l).known : !def(l).known));
    const missed = reached.filter((l) => l.status === 'pass' || (l.status === 'fail' && l.known));
    console.log(`planted fault ${fault}: ${reached.length - missed.length} of ${reached.length} checks it reaches went red${missed.length ? '; MISSED: ' + missed.map((l) => l.checkId).join(', ') : ''}`);
    process.exit(missed.length ? 1 : 0);
  }
  process.exit(out.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}
export { L12_DEF, CHECKS, scheduleOf, generateNames };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
// made with love for performance testing
