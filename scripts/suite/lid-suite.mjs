// The LID suite, families L1, L2, L3, L5 and L6: the dashboard's numbers, as a client received them,
// against JMeter's own and against the run's JTL, on any run; what the page prints of them (L3);
// its verdicts, SLA and Apdex (L5); and its errors (L6).
//
//   node scripts/suite/lid-suite.mjs <run-dir> [--children <regex>] [--out <dir>] [--scope <text>]
//        [--mission <id>] [--version <text>] [--mutant] [--families L1,L2,L3,L5]
//        [--states <dir>] [--page-fault <name>[,<name>...]]
//        [--sla-p95 <ms>] [--sla-error-rate <percent>] [--report <dir>] [--l5-require]
//        [--error-limit <n>] [--l6-require]
//   node scripts/suite/lid-suite.mjs --families L3 --states scripts/suite/l3-states --out <dir>
//
// <run-dir> holds what one run left:
//   results.jtl            the run's CSV results file (JMeter's default columns, IdleTime included)
//   sse.ndjson             the stream as scripts/perf/sse-probe.mjs recorded it, with
//                          SSE_PROBE_FULL_SLOTS=1 so every closed slot is kept whole
//   jmeter-aggregate.json  JMeter's own calculator over results.jtl (scripts/perf/jmeter-aggregate.groovy);
//                          when it is missing and JMETER_HOME names a JMeter folder, the suite runs it
//   dashboard-final.json   (L3, L5) the catch-up a tab opened after the run's end received
//   jmeter-report/         (L5) JMeter's HTML report of results.jtl (jmeter -g), made with the run's
//                          Apdex properties; scripts/suite/run-local.sh makes it; --report names another
// --children names the transaction steps: the sub-result labels of a Transaction Controller that
// generates a parent sample (the gate's plan: '^TX step '). JMeter's live view and the dashboard's
// TOTAL count such a transaction once; the JTL writes its steps as rows of their own. The default,
// LID_SUITE_CHILDREN or none, suits a plan without such transactions.
//
// L1, final numbers: the final update (testRunning false) and the catch-up a tab opened after the
// run gets, TOTAL and every sampler row, against JMeter's calculator: TOTAL against its live view,
// rows against its file view, exactly as the Docker gate's D13 holds them.
// L2, live numbers:
//   - every closed slot, from the live stream or the first catch-up, rebuilt from the JTL: a slot
//     holds the samples whose end (start + elapsed + idle) falls in [k*interval, (k+1)*interval),
//     a transaction's steps in their parent's slot, as LID documents (LiveAggregator.addSample; the
//     gate's chart-vs-jmeter.mjs). Held exactly: counts, min, max, percentiles; to the 7 significant
//     digits the wire carries: means, rates, error %, mean threads;
//   - every slot from the first sample's to the last one's arrived once;
//   - each update's totals while the test runs, between two bounds: at least every sample whose
//     slot had closed (less the late samples the run counted), at most every sample that had
//     ended by the moment the update was built (no later than the first counted sample's start + elapsedTime), give or
//     take CLOCK_MS for the two clocks (below). When the two bounds hold the same samples, the mean and percentiles are
//     held exactly;
//   - the late-samples counter, reported.
// The percent points are the Aggregate Report's (its 90/95/99 are float-widened: 0.9f, ...); the
// suite checks its own arithmetic against JMeter's calculator over the whole run first.
//
// L3, what the page prints: scripts/suite/l3-display.mjs, which says what it reads. It opens the real
// index.html in Chromium (Playwright, from tests/playwright) on the mock server and sends it the run's
// final catch-up, then the hand-made states of --states; the run needs only results.jtl,
// jmeter-aggregate.json and dashboard-final.json, the states nothing.
// L5, the verdicts: scripts/suite/l5-verdicts.mjs, which says what it holds. --sla-p95 and
// --sla-error-rate give the thresholds the run was started with, as typed (none: both off);
// --l5-require makes a run that does not reach every verdict and both edges a checker error.
// L6, the errors: scripts/suite/l6-errors.mjs, which says what it holds. --error-limit gives the
// live.dashboard.error.samples.max the run was started with (default 100); --l6-require makes a run
// that lacks a kind of error the family needs a checker error.
//
// --families picks the families (default L1,L2; L3 adds the browser, so it runs when asked). With
// L3 alone the run folder is optional.
//
// --mutant checks a copy of the recording with one slot shifted by one interval and the final
// update's sample count raised by one, and with L3 the page with two planted faults
// (l3-display.mjs GATE_FAULTS), with L5 one final verdict, one live verdict and the final Apdex
// changed, and with L6 two counts, the records' order and one record's time changed; it exits 0 only when every family run catches it, and with L3 each fault. --page-fault plants the named faults (PAGE_FAULTS) instead and exits 0 only when L3 catches
// each one: the red proof.
//
// A failed check on a documented difference, waiting for a decision or a fix, names it in its
// `known` field (l3-display.mjs KNOWN). It still counts as failed in the summary; the exit code leaves
// it out, and so does a mutant's "caught".
//
// Writes <out>/results.jsonl (format F3: one check a line, the summary last; default
// <run-dir>/lid-suite). Exit 0 when every check passed, 1 on a failure or a checker error, 2 when
// an input is unusable.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { L3_DEF, knownOf, runL3, PAGE_FAULTS, GATE_FAULTS, faultCaughtBy } from './l3-display.mjs';
import { L5_DEF, runL5 } from './l5-verdicts.mjs';
import { L6_DEF, runL6 } from './l6-errors.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// --- arguments -------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const families = new Set(opt('--families', 'L1,L2').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean));
const runDir = argv[0] && !argv[0].startsWith('--') ? argv[0] : null;
const statesDir = opt('--states', null);
const usage = 'usage: node lid-suite.mjs <run-dir> [--children <regex>] [--out <dir>] [--scope <text>] [--mission <id>] [--version <text>] [--mutant] [--families L1,L2,L3,L5,L6] [--states <dir>] [--page-fault <name>[,<name>...]] [--sla-p95 <ms>] [--sla-error-rate <percent>] [--report <dir>] [--l5-require] [--error-limit <n>] [--l6-require]';
if ([...families].some((x) => !['L1', 'L2', 'L3', 'L5', 'L6'].includes(x)) || (!runDir && (families.has('L1') || families.has('L2') || families.has('L5') || families.has('L6') || !statesDir))) {
  console.error(usage);
  process.exit(2);
}
const l12 = families.has('L1') || families.has('L2');
const l5 = families.has('L5');
const l6 = families.has('L6');
const needsStream = l12 || l5 || l6;
const errorLimit = Number(opt('--error-limit', '100'));
if (!Number.isInteger(errorLimit)) { console.error('lid suite: --error-limit takes a whole number'); process.exit(2); }
const mutant = argv.includes('--mutant');
const pageFaults = opt('--page-fault', null) ? opt('--page-fault').split(',').map((x) => x.trim()).filter(Boolean)
  : (mutant && families.has('L3') ? GATE_FAULTS : []);
for (const pf of pageFaults) if (!PAGE_FAULTS[pf]) { console.error(`lid suite: no planted fault named ${pf}; known: ${Object.keys(PAGE_FAULTS).join(', ')}`); process.exit(2); }
const childArg = opt('--children', process.env.LID_SUITE_CHILDREN || '');
const child = childArg ? new RegExp(childArg) : null;
const outDir = opt('--out', path.join(runDir || '.', mutant ? 'lid-suite-mutant' : pageFaults.length ? 'lid-suite-fault' : 'lid-suite'));
const scope = opt('--scope', runDir ? path.basename(path.resolve(runDir)) : 'the hand-made states')
  + (mutant && (l12 || l5 || l6) ? ' (mutant: ' + [l12 ? 'one slot shifted, one count changed' : null, l5 ? 'two verdicts and the Apdex changed' : null,
    l6 ? 'two error counts, the records\' order and one record\'s time changed' : null].filter(Boolean).join('; ') + (pageFaults.length ? '; the page with ' + pageFaults.join(' and ') + ')' : ')')
    : pageFaults.length ? ` (the page with ${pageFaults.join(' and ')})` : '');
const mission = opt('--mission', null);
const version = opt('--version', null);
const startedAt = new Date().toISOString();

// --- the checks this suite declares ----------------------------------------------------------
const TOTAL_FIELDS = [   // dashboard cumulative field, JMeter field, exact?
  ['totalSamples', 'samples', true], ['totalErrors', 'errors', true], ['overallErrorRate', 'errorPct', false],
  ['avgResponseTime', 'mean', false], ['minResponseTime', 'min', true], ['maxResponseTime', 'max', true],
  ['p50', 'median', true], ['p90', 'p90', true], ['p95', 'p95', true], ['p99', 'p99', true],
  ['overallThroughput', 'throughput', false], ['receivedKBs', 'receivedKBs', false], ['sentKBs', 'sentKBs', false]];
const ROW_FIELDS = [
  ['samples', 'samples', true], ['errors', 'errors', true], ['errorRate', 'errorPct', false],
  ['avgResponseTime', 'mean', false], ['minResponseTime', 'min', true], ['maxResponseTime', 'max', true],
  ['p50', 'median', true], ['p90', 'p90', true], ['p95', 'p95', true], ['p99', 'p99', true],
  ['throughput', 'throughput', false], ['receivedKBs', 'receivedKBs', false], ['sentKBs', 'sentKBs', false]];
const SLOT_FIELDS = [    // slot field, exact?
  ['samples', true], ['errors', true], ['errorRate', false], ['avgResponseTime', false],
  ['minResponseTime', true], ['maxResponseTime', true], ['p50', true], ['p90', true], ['p95', true], ['p99', true],
  ['throughput', false], ['receivedBytesPerSec', false], ['sentBytesPerSec', false],
  ['avgConnectTime', false], ['avgLatency', false], ['activeThreads', false]];
const ROW_SLOT_FIELDS = SLOT_FIELDS.filter(([f]) => f !== 'activeThreads');
const BOUND_SUMS = [['totalSamples', 'n'], ['totalErrors', 'err'], ['totalBytes', 'bytes'], ['totalSentBytes', 'sent']];
const MOMENT_EXACT = ['avgResponseTime', 'p50', 'p90', 'p95', 'p99'];

const DEF = {};
const id = (fam, n) => `LID-${fam}-${String(n).padStart(3, '0')}`;
TOTAL_FIELDS.forEach(([f], i) => { DEF[id('L1', 1 + i)] = `final TOTAL ${f} = JMeter's live Aggregate Report`; });
ROW_FIELDS.forEach(([f], i) => { DEF[id('L1', 14 + i)] = `final sampler row ${f} = JMeter's Aggregate Report row`; });
DEF['LID-L1-027'] = 'the final sampler rows are the labels of the JTL';
DEF['LID-L1-028'] = 'the final update (testRunning false) arrived';
SLOT_FIELDS.forEach(([f], i) => { DEF[id('L2', 1 + i)] = `closed slot TOTAL ${f} = the JTL's samples ending in it`; });
ROW_SLOT_FIELDS.forEach(([f], i) => { DEF[id('L2', 17 + i)] = `closed slot sampler ${f} = the JTL's samples ending in it`; });
DEF['LID-L2-032'] = "a closed slot's sampler rows are the labels with samples in it";
DEF['LID-L2-033'] = "every slot from the first sample's to the last one's arrived once";
BOUND_SUMS.forEach(([f], i) => { DEF[id('L2', 34 + i)] = `an update's TOTAL ${f} lies between its two bounds`; });
DEF['LID-L2-038'] = "an update's TOTAL minResponseTime lies between its two bounds";
DEF['LID-L2-039'] = "an update's TOTAL maxResponseTime lies between its two bounds";
DEF['LID-L2-040'] = "an update's sampler samples lie between its two bounds";
DEF['LID-L2-041'] = "an update's sampler errors lie between its two bounds";
MOMENT_EXACT.forEach((f, i) => { DEF[id('L2', 42 + i)] = `an update whose bounds agree: TOTAL ${f} exact`; });
DEF['LID-L2-047'] = 'the late-samples counter is reported';
DEF['LID-L2-048'] = "the suite's own arithmetic equals JMeter's calculator over the whole run";
Object.assign(DEF, L3_DEF, L5_DEF, L6_DEF);

const ORACLE = {
  L1: "JMeter's calculator (SamplingStatCalculator) over results.jtl, scripts/perf/jmeter-aggregate.groovy",
  slot: "results.jtl: the samples whose end (start + elapsed + idle) falls in the slot, a transaction's steps in their parent's slot (LID's documented rule); the Aggregate Report's percent points",
  bounds: "results.jtl up to the moment: at least the samples of the closed slots, at most the samples ended by the update's build time",
};

// --- result lines (F3) -----------------------------------------------------------------------
const lines = [];
const textOf = (v) => (v === undefined ? null : (v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v : JSON.stringify(v)));
function add(c) {
  let { status, note = '' } = c;
  if (!DEF[c.checkId]) { note = `checker bug: check id ${c.checkId} is not declared. ${note}`; status = 'checker-error'; }
  const line = { type: 'check', suite: 'lid', checkId: c.checkId, family: c.checkId.split('-')[1], scenario: null, ledgerId: null,
    runId: null, hub: null, where: c.where, expected: textOf(c.expected), actual: textOf(c.actual), status,
    oracle: c.oracle, evidence: c.evidence ?? null, note };
  const known = status === 'fail' ? (c.known || knownOf(line)) : null;
  if (known) line.known = known;
  lines.push(line);
}
const rel = (f) => path.relative(outDir, f).split(path.sep).join('/');
function finish(code) {
  const n = { checks: lines.length, passed: 0, failed: 0, skipped: 0, checkerErrors: 0 };
  for (const l of lines) {
    if (l.status === 'pass') n.passed++; else if (l.status === 'fail') n.failed++;
    else if (l.status === 'skip') n.skipped++; else n.checkerErrors++;
  }
  const summary = { type: 'summary', suite: 'lid', scope, mission, startedAt, endedAt: new Date().toISOString(), ...n, version };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'results.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + (lines.length ? '\n' : '') + JSON.stringify(summary) + '\n');
  const fam = (f) => { const ls = lines.filter((l) => l.family === f); return `${f}: ${ls.filter((l) => l.status === 'pass').length} of ${ls.length} passed, ${ls.filter((l) => l.status === 'fail').length} failed`; };
  const knownN = lines.filter((l) => l.known).length;
  console.log(`lid suite ${scope}: ${n.checks} checks, ${n.passed} passed, ${n.failed} failed${knownN ? ` (${knownN} of them known differences)` : ''}, ${n.skipped} skipped, ${n.checkerErrors} checker errors (${[...families].sort().map(fam).join('; ')})`);
  for (const l of lines.filter((x) => (x.status === 'fail' && !x.known) || x.status === 'checker-error').slice(0, 8)) {
    console.log(`  ${l.status} ${l.checkId} ${l.where}: expected ${l.expected}, got ${l.actual}${l.note ? ' (' + l.note + ')' : ''}`);
  }
  const knownIds = [...new Set(lines.filter((l) => l.known).map((l) => `${l.checkId} (${l.known})`))];
  if (knownIds.length) console.log(`  known differences, failed and left out of the exit code: ${knownIds.join(', ')}`);
  console.log(`results: ${path.join(outDir, 'results.jsonl')}`);
  if (code != null) process.exit(code);
  if (mutant || pageFaults.length) {
    const verdicts = [];
    if (mutant) for (const f of ['L1', 'L2', 'L5', 'L6'].filter((x) => families.has(x))) verdicts.push([f, lines.some((l) => l.family === f && l.status === 'fail' && !l.known)]);
    for (const pf of pageFaults) { const by = faultCaughtBy(pf, lines); verdicts.push([`L3 ${pf}`, by.length > 0, by]); }
    console.log(`${mutant ? 'mutant' : 'planted fault'}: ${verdicts.map(([w, ok, by]) => `${w} ${ok ? 'caught it' + (by ? ' (' + by.join(', ') + ')' : '') : 'MISSED it'}`).join(', ')}`);
    process.exit(verdicts.every(([, ok]) => ok) ? 0 : 1);
  }
  process.exit(lines.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}
function unusable(msg) {
  add({ checkId: l12 ? 'LID-L1-028' : l5 ? 'LID-L5-002' : l6 ? 'LID-L6-001' : 'LID-L3-016', where: runDir, expected: 'a usable run folder', actual: msg, status: 'checker-error', oracle: '', note: msg });
  console.error('lid suite: ' + msg);
  finish(2);
}

// --- comparisons -----------------------------------------------------------------------------
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const TEN_S = 10000;   // LID: percentiles are exact up to 10 s; above it they may read up to 0.1% low (CLAUDE.md)
function same(got, want, exact, field) {
  if (want === null || want === undefined) return got === null || got === undefined;
  if (!isNum(got) || !isNum(want)) return false;
  if (exact && /^p\d\d$/.test(field) && want > TEN_S) return got <= want && got >= want * 0.999;
  return exact ? got === want : Math.abs(got - want) <= Math.max(1e-6 * Math.abs(want), 1e-9);
}

// JMeter's StatCalculator.getPercentPoint: target rank Math.round(n * p), then the first value whose
// cumulative count reaches it. The Aggregate Report passes its 90/95/99 as float / 100f.
const PCT = { p50: 0.5, p90: Math.fround(0.9), p95: Math.fround(0.95), p99: Math.fround(0.99) };
function percentPoint(sorted, p) {
  if (!sorted.length) return null;
  if (p >= 1) return sorted[sorted.length - 1];
  const target = Math.floor(sorted.length * p + 0.5);
  return sorted[Math.max(0, target - 1)];
}

// Statistics of a set of JTL rows, in the dashboard's field names.
function stats(rows, sec, withThreads) {
  const n = rows.length;
  const el = rows.map((r) => r.elapsed).sort((a, b) => a - b);
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  const err = rows.filter((r) => !r.success).length;
  const th = rows.map((r) => r.threads).filter((t) => t > 0);
  const o = {
    samples: n, errors: err, errorRate: n ? (err * 100) / n : 0,
    avgResponseTime: n ? sum('elapsed') / n : null, minResponseTime: n ? el[0] : null, maxResponseTime: n ? el[n - 1] : null,
    p50: n ? percentPoint(el, PCT.p50) : null, p90: n ? percentPoint(el, PCT.p90) : null,
    p95: n ? percentPoint(el, PCT.p95) : null, p99: n ? percentPoint(el, PCT.p99) : null,
    throughput: n / sec, receivedBytesPerSec: sum('bytes') / sec, sentBytesPerSec: sum('sent') / sec,
    avgConnectTime: n ? sum('connect') / n : null, avgLatency: n ? sum('latency') / n : null,
  };
  if (withThreads) o.activeThreads = n ? (th.length ? th.reduce((s, t) => s + t, 0) / th.length : 0) : null;
  return o;
}

// --- inputs ----------------------------------------------------------------------------------
const jtlFile = runDir ? path.join(runDir, 'results.jtl') : null;
const sseFile = runDir ? path.join(runDir, 'sse.ndjson') : null;
const aggFile = runDir ? path.join(runDir, 'jmeter-aggregate.json') : null;
if (runDir && !fs.existsSync(jtlFile)) unusable(`no results.jtl in ${runDir}`);
if (needsStream && !fs.existsSync(sseFile)) unusable(`no sse.ndjson in ${runDir} (record the run with scripts/perf/sse-probe.mjs)`);

// RFC 4180: quoted fields may hold commas, doubled quotes and line breaks.
function parseCsv(text) {
  const out = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(f); f = ''; if (row.length > 1 || row[0] !== '') out.push(row); row = [];
    } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); out.push(row); }
  return out;
}
const csv = runDir ? parseCsv(fs.readFileSync(jtlFile, 'utf8')) : [];
const head = csv.shift() || [];
const col = (name) => head.indexOf(name);
for (const need of ['timeStamp', 'elapsed', 'label', 'success']) if (runDir && col(need) < 0) unusable(`results.jtl has no ${need} column`);
const num = (r, name) => { const i = col(name); const v = i < 0 ? 0 : Number(r[i]); return Number.isFinite(v) ? v : 0; };
const rows = [];
const lastTop = new Map();   // thread -> its latest top-level row: a step's parent
for (const r of csv) {
  const label = r[col('label')];
  const ts = num(r, 'timeStamp'); const elapsed = num(r, 'elapsed');
  if (!label || !(ts > 0)) continue;
  const allT = num(r, 'allThreads'); const grpT = num(r, 'grpThreads');
  const row = { label, ts, elapsed, end: ts + elapsed + num(r, 'IdleTime'), success: r[col('success')] === 'true',
    bytes: num(r, 'bytes'), sent: num(r, 'sentBytes'), latency: num(r, 'Latency'), connect: num(r, 'Connect'),
    threads: allT > 0 ? allT : grpT, thread: col('threadName') >= 0 ? r[col('threadName')] : '', top: !(child && child.test(label)),
    code: col('responseCode') >= 0 ? r[col('responseCode')] : '', message: col('responseMessage') >= 0 ? r[col('responseMessage')] : '',
    url: col('URL') >= 0 ? r[col('URL')] : '', failureMessage: col('failureMessage') >= 0 ? r[col('failureMessage')] : '', i: rows.length };
  if (row.top) { row.at = row.end; lastTop.set(row.thread, row); } else {
    const parent = lastTop.get(row.thread);
    row.at = parent ? parent.end : row.end;   // a step reaches listeners, and its slot, with its parent
    row.orphan = !parent;
    row.parentLabel = parent ? parent.label : null;
  }
  rows.push(row);
}
if (runDir && !rows.length) unusable('results.jtl holds no samples');
const top = rows.filter((r) => r.top);
const orphans = rows.filter((r) => r.orphan).length;

let events = [];
if (needsStream) try { events = fs.readFileSync(sseFile, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)); }
catch (e) { unusable('sse.ndjson is not one JSON object a line: ' + e.message); }
const liveBuckets = events.filter((e) => e.ev === 'bucket' && e.phase === 'live');
if (needsStream && !liveBuckets.length) unusable('sse.ndjson holds no live update');
const firstCatchup = events.find((e) => e.ev === 'catchup' && e.phase === 'live');
const lateCatchup = events.find((e) => e.ev === 'catchup' && e.phase === 'late');
const interval = liveBuckets.find((e) => e.interval)?.interval || 2000;
// JMeter stamps a sample with its own clock (sampleresult.useNanoTime, true by default: System.nanoTime, set against
// the wall clock when JMeter starts and every nanoThreadSleep ms), LID builds an update on the wall clock. The two
// differ by a few ms: a replay of 600 rows 20 ms apart had LID count a sample whose recorded end was 2 ms after the
// build time (M-LID-CALCULATIONS-03, run-replay-b). The upper bounds allow that much and a little more.
const CLOCK_MS = 20;

if (runDir && !fs.existsSync(aggFile) && process.env.JMETER_HOME) {
  const home = process.env.JMETER_HOME; const sep = process.platform === 'win32' ? ';' : ':';
  const r = spawnSync('java', ['-cp', `${home}/lib/*${sep}${home}/lib/ext/*`, 'groovy.ui.GroovyMain',
    path.join(HERE, '..', 'perf', 'jmeter-aggregate.groovy'), jtlFile, ...(childArg ? [childArg] : [])], { encoding: 'utf8', env: { ...process.env, JMETER_HOME: home } });
  if (r.status === 0 && r.stdout.trim()) fs.writeFileSync(aggFile, r.stdout);
  else console.error('lid suite: JMeter\'s calculator failed: ' + (r.stderr || r.error || '').toString().split('\n').slice(0, 3).join(' | '));
}
let agg = null;
try { agg = JSON.parse(fs.readFileSync(aggFile, 'utf8')); } catch { agg = null; }

// --- L3: what the page prints ------------------------------------------------------------------
if (families.has('L3')) {
  const root = path.join(HERE, '..', '..');
  try {
    await runL3({ root, runDir, add, rel, jtl: runDir ? rows : null, child, statesDir, faults: pageFaults, outDir, scope });
  } catch (e) {
    add({ checkId: 'LID-L3-061', where: `${scope}: the browser run`, expected: 'L3 ran to its end', actual: String(e && e.stack || e).split('\n').slice(0, 3).join(' | '),
      status: 'checker-error', oracle: '', note: 'L3 stopped part way: tests/playwright needs npm ci, and Chromium npx playwright install chromium' });
  }
}
// --- L5: the verdicts ------------------------------------------------------------------------
if (l5) {
  try {
    runL5({ rows, events, agg, add, rel, sseFile, interval, clockMs: CLOCK_MS, percentPoint, PCT, mutant, require: argv.includes('--l5-require'),
      sla: { p95: opt('--sla-p95', null), errorRate: opt('--sla-error-rate', null) },
      reportDir: opt('--report', path.join(runDir, 'jmeter-report')), dashFinal: path.join(runDir, 'dashboard-final.json') });
  } catch (e) {
    add({ checkId: 'LID-L5-004', where: `${scope}: family L5`, expected: 'L5 ran to its end', actual: String(e && e.stack || e).split('\n').slice(0, 3).join(' | '),
      status: 'checker-error', oracle: '', note: 'L5 stopped part way' });
  }
}
// --- L6: the errors --------------------------------------------------------------------------
if (l6) {
  try {
    runL6({ rows, events, agg, add, rel, sseFile, interval, clockMs: CLOCK_MS, limit: errorLimit, child, mutant, require: argv.includes('--l6-require'),
      reportDir: opt('--report', path.join(runDir, 'jmeter-report')), dashFinal: path.join(runDir, 'dashboard-final.json') });
  } catch (e) {
    add({ checkId: 'LID-L6-018', where: `${scope}: family L6`, expected: 'L6 ran to its end', actual: String(e && e.stack || e).split('\n').slice(0, 3).join(' | '),
      status: 'checker-error', oracle: '', note: 'L6 stopped part way' });
  }
}
if (!l12) finish();

// --- the mutant ------------------------------------------------------------------------------
if (mutant) {
  const k = liveBuckets.findIndex((e) => e.ts != null && e.overall?.samples > 0);
  if (k >= 0) liveBuckets[k] = { ...liveBuckets[k], ts: liveBuckets[k].ts + interval };
  const fin = [...liveBuckets].reverse().find((e) => e.testRunning === false && e.cumulative);
  if (fin) fin.cumulative = { ...fin.cumulative, totalSamples: fin.cumulative.totalSamples + 1 };
}

const evSse = rel(sseFile);
const stamp = (t) => (isNum(t) ? new Date(t).toISOString().replace('.000Z', 'Z') : String(t));

// --- L2-048: the suite's own arithmetic against JMeter's calculator --------------------------
if (agg?.live?.total) {
  const mine = stats(top, 1, false); const t = agg.live.total;
  const pairs = [['samples', 'samples'], ['errors', 'errors'], ['minResponseTime', 'min'], ['maxResponseTime', 'max'],
    ['p50', 'median'], ['p90', 'p90'], ['p95', 'p95'], ['p99', 'p99'], ['avgResponseTime', 'mean']];
  const off = pairs.filter(([m, j]) => !same(mine[m], t[j], m !== 'avgResponseTime', m)).map(([m, j]) => `${m} ${mine[m]} against ${t[j]}`);
  add({ checkId: 'LID-L2-048', where: 'whole run, TOTAL', expected: "JMeter's calculator", actual: off.length ? off.join('; ') : 'the same 9 values',
    status: off.length ? 'checker-error' : 'pass', oracle: ORACLE.L1, evidence: rel(aggFile),
    note: off.length ? 'the suite rebuilds slots with this arithmetic, so its L2 lines cannot be trusted' : '' });
} else {
  add({ checkId: 'LID-L2-048', where: 'whole run, TOTAL', expected: "JMeter's calculator", actual: 'no jmeter-aggregate.json', status: 'skip',
    oracle: ORACLE.L1, note: 'set JMETER_HOME, or run scripts/perf/jmeter-aggregate.groovy into the run folder' });
}

// --- L1: the final numbers -------------------------------------------------------------------
const finalUpdate = [...liveBuckets].reverse().find((e) => e.testRunning === false);
add({ checkId: 'LID-L1-028', where: 'the live stream', expected: 'an update with testRunning false', actual: finalUpdate ? `received at ${stamp(finalUpdate.t)}` : 'none',
  status: finalUpdate ? 'pass' : 'fail', oracle: 'LiveAggregator.closeDue: the test end always sends a final message', evidence: evSse });
const l1Sources = [];
if (finalUpdate?.cumulative && finalUpdate.samplerStats) l1Sources.push(['final update', finalUpdate.cumulative, finalUpdate.samplerStats]);
if (lateCatchup?.cumulative && lateCatchup.samplerStats) l1Sources.push(['catch-up after the end', lateCatchup.cumulative, lateCatchup.samplerStats]);
if (!agg?.live?.total || !agg?.file?.samplers) {
  for (const [n] of TOTAL_FIELDS.entries()) add({ checkId: id('L1', 1 + n), where: 'final TOTAL', expected: "JMeter's calculator", actual: null, status: 'skip', oracle: ORACLE.L1, note: 'no jmeter-aggregate.json' });
} else {
  for (const [src, cum, rowsGot] of l1Sources) {
    TOTAL_FIELDS.forEach(([f, j, exact], i) => {
      const want = agg.live.total[j]; const got = cum[f];
      add({ checkId: id('L1', 1 + i), where: `${src}: TOTAL ${f}`, expected: want, actual: got, status: same(got, want, exact, f) ? 'pass' : 'fail', oracle: ORACLE.L1, evidence: evSse });
    });
    const names = [...new Set([...Object.keys(rowsGot), ...Object.keys(agg.file.samplers)])].sort();
    const missing = names.filter((x) => !rowsGot[x]); const extra = names.filter((x) => !agg.file.samplers[x]);
    add({ checkId: 'LID-L1-027', where: `${src}: sampler rows`, expected: `${Object.keys(agg.file.samplers).length} labels of the JTL`,
      actual: missing.length || extra.length ? `missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'}` : `the same ${Object.keys(rowsGot).length}`,
      status: missing.length || extra.length ? 'fail' : 'pass', oracle: ORACLE.L1, evidence: evSse });
    for (const name of names) {
      if (!rowsGot[name] || !agg.file.samplers[name]) continue;
      ROW_FIELDS.forEach(([f, j, exact], i) => {
        const want = agg.file.samplers[name][j]; const got = rowsGot[name][f];
        add({ checkId: id('L1', 14 + i), where: `${src}: row '${name}' ${f}`, expected: want, actual: got, status: same(got, want, exact, f) ? 'pass' : 'fail', oracle: ORACLE.L1, evidence: evSse });
      });
    }
  }
}

// --- L2: every closed slot -------------------------------------------------------------------
const sec = interval / 1000;
const slotOf = (r) => Math.floor(r.at / interval);
const bySlot = new Map();
for (const r of rows) { const k = slotOf(r); if (!bySlot.has(k)) bySlot.set(k, []); bySlot.get(k).push(r); }
const topSlots = top.map(slotOf);
const firstSlot = Math.min(...topSlots); const lastSlot = Math.max(...topSlots);

const slots = [];   // {k, overall, samplers, source, t}
for (const e of liveBuckets) if (e.ts != null) slots.push({ k: Math.floor(e.ts / interval), ts: e.ts, overall: e.overall, samplers: e.samplers || {}, source: 'live update', t: e.t });
const liveKs = new Set(slots.map((s) => s.k));
for (const b of firstCatchup?.recentBuckets || []) {
  const k = Math.floor(b.ts / interval);
  if (!liveKs.has(k)) slots.push({ k, ts: b.ts, overall: b.overall, samplers: b.samplers || {}, source: 'first catch-up', t: firstCatchup.t });
}
const fullSlots = slots.some((s) => Object.values(s.samplers).some((v) => v && 'avgResponseTime' in v));

const seen = new Map();
for (const s of slots) seen.set(s.k, (seen.get(s.k) || 0) + 1);
const gaps = []; const twice = [];
for (let k = firstSlot; k <= lastSlot; k++) if (!seen.has(k)) gaps.push(stamp(k * interval));
for (const [k, c] of seen) if (c > 1) twice.push(stamp(k * interval));
const outside = [...seen.keys()].filter((k) => k < firstSlot || k > lastSlot).map((k) => stamp(k * interval));
add({ checkId: 'LID-L2-033', where: `slots ${stamp(firstSlot * interval)} to ${stamp(lastSlot * interval)} (${lastSlot - firstSlot + 1})`,
  expected: 'each once, none outside', actual: gaps.length || twice.length || outside.length
    ? `missing: ${gaps.join(', ') || 'none'}; twice: ${twice.join(', ') || 'none'}; outside: ${outside.join(', ') || 'none'}` : `each once (${slots.length})`,
  status: gaps.length || twice.length || outside.length ? 'fail' : 'pass', oracle: ORACLE.slot, evidence: evSse,
  note: !firstCatchup?.recentBuckets && gaps.some((g) => Date.parse(g) < Math.min(...[...liveKs].map((k) => k * interval)))
    ? 'the probe connected late, and its first catch-up was recorded without SSE_PROBE_FULL_SLOTS=1' : '' });

for (const s of slots.sort((a, b) => a.k - b.k)) {
  const inSlot = bySlot.get(s.k) || [];
  const where = `slot ${stamp(s.ts)} (${s.source})`;
  const want = stats(inSlot.filter((r) => r.top), sec, true);
  SLOT_FIELDS.forEach(([f, exact], i) => {
    const got = s.overall?.[f];
    add({ checkId: id('L2', 1 + i), where: `${where}: TOTAL ${f}`, expected: want[f], actual: got, status: same(got, want[f], exact, f) ? 'pass' : 'fail', oracle: ORACLE.slot, evidence: evSse });
  });
  const labels = [...new Set(inSlot.map((r) => r.label))].sort();
  const gotLabels = Object.keys(s.samplers).sort();
  const lMiss = labels.filter((x) => !s.samplers[x]); const lExtra = gotLabels.filter((x) => !labels.includes(x));
  add({ checkId: 'LID-L2-032', where: `${where}: sampler rows`, expected: labels.length ? labels.join(', ') : 'none',
    actual: gotLabels.length ? gotLabels.join(', ') : 'none', status: lMiss.length || lExtra.length ? 'fail' : 'pass', oracle: ORACLE.slot, evidence: evSse });
  for (const label of labels) {
    const got = s.samplers[label]; if (!got) continue;
    const w = stats(inSlot.filter((r) => r.label === label), sec, false);
    ROW_SLOT_FIELDS.forEach(([f, exact], i) => {
      if (!fullSlots && f !== 'samples' && f !== 'errors') return;
      add({ checkId: id('L2', 17 + i), where: `${where}: '${label}' ${f}`, expected: w[f], actual: got[f], status: same(got[f], w[f], exact, f) ? 'pass' : 'fail', oracle: ORACLE.slot, evidence: evSse });
    });
  }
}
if (!fullSlots) {
  ROW_SLOT_FIELDS.forEach(([f], i) => {
    if (f === 'samples' || f === 'errors') return;
    add({ checkId: id('L2', 17 + i), where: `every slot: sampler ${f}`, expected: null, actual: null, status: 'skip', oracle: ORACLE.slot,
      note: 'the recording kept only the counts of each slot; record with SSE_PROBE_FULL_SLOTS=1' });
  });
}

// --- L2: each update's totals between two bounds ---------------------------------------------
const finalCum = (finalUpdate || liveBuckets[liveBuckets.length - 1]).cumulative || {};
const late = isNum(finalCum.lateSamples) ? finalCum.lateSamples : null;
add({ checkId: 'LID-L2-047', where: 'the final update: cumulative lateSamples', expected: 'a number', actual: late,
  status: late === null ? 'fail' : 'pass', oracle: 'the plan: the late-samples counter is reported', evidence: evSse,
  note: late ? `${late} sample(s) arrived after their slot had closed; the lower bounds allow for them` : '' });
const agg0 = (rs) => ({ n: rs.length, err: rs.filter((r) => !r.success).length, bytes: rs.reduce((s, r) => s + r.bytes, 0), sent: rs.reduce((s, r) => s + r.sent, 0) });
for (const e of liveBuckets) {
  if (e.testRunning === false || !e.cumulative || e.ts == null || !isNum(e.cumulative.elapsedTime) || !(e.cumulative.totalSamples > 0)) continue;
  const c = e.cumulative;
  const kClosed = Math.floor(e.ts / interval);
  // elapsedTime runs from the first sample LID had received, which is no later than the earliest start among the
  // samples it must have counted (A): that start + elapsedTime is a moment no earlier than the update's build time.
  // The samples' times come from JMeter's clock and the build time from LID's: see CLOCK_MS.
  const A = top.filter((r) => slotOf(r) <= kClosed);
  const now = (A.length ? Math.min(...A.map((r) => r.ts)) : Infinity) + c.elapsedTime + CLOCK_MS;
  const B = top.filter((r) => r.at <= now);
  const a = agg0(A); const b = agg0(B); const slack = late || 0;
  const where = `update received ${stamp(e.t)} (slots closed through ${stamp(e.ts)}, built by ${isNum(now) ? stamp(now - CLOCK_MS) : 'an unknown moment'})`;
  BOUND_SUMS.forEach(([f, k], i) => {
    const lo = Math.max(0, a[k] - (k === 'n' || k === 'err' ? slack : 0)); const hi = b[k];
    const lowOk = k === 'n' || k === 'err' ? c[f] >= lo : (slack ? true : c[f] >= lo);
    add({ checkId: id('L2', 34 + i), where: `${where}: ${f}`, expected: `between ${lo} and ${hi}`, actual: c[f],
      status: isNum(c[f]) && lowOk && c[f] <= hi ? 'pass' : 'fail', oracle: ORACLE.bounds, evidence: evSse });
  });
  if (B.length) {
    const minB = Math.min(...B.map((r) => r.elapsed)); const maxB = Math.max(...B.map((r) => r.elapsed));
    const minA = A.length ? Math.min(...A.map((r) => r.elapsed)) : maxB; const maxA = A.length ? Math.max(...A.map((r) => r.elapsed)) : minB;
    add({ checkId: 'LID-L2-038', where: `${where}: minResponseTime`, expected: `between ${minB} and ${minA}`, actual: c.minResponseTime,
      status: isNum(c.minResponseTime) && c.minResponseTime >= minB && (slack || c.minResponseTime <= minA) ? 'pass' : 'fail', oracle: ORACLE.bounds, evidence: evSse });
    add({ checkId: 'LID-L2-039', where: `${where}: maxResponseTime`, expected: `between ${maxA} and ${maxB}`, actual: c.maxResponseTime,
      status: isNum(c.maxResponseTime) && c.maxResponseTime <= maxB && (slack || c.maxResponseTime >= maxA) ? 'pass' : 'fail', oracle: ORACLE.bounds, evidence: evSse });
  }
  if (A.length === B.length && !slack) {
    const w = stats(A, 1, false);
    MOMENT_EXACT.forEach((f, i) => {
      add({ checkId: id('L2', 42 + i), where: `${where}: ${f}`, expected: w[f], actual: c[f], status: same(c[f], w[f], f !== 'avgResponseTime', f) ? 'pass' : 'fail', oracle: ORACLE.bounds, evidence: evSse });
    });
  }
  for (const [label, s] of Object.entries(e.samplerStats || {})) {
    const Ar = rows.filter((r) => r.label === label && slotOf(r) <= kClosed); const Br = rows.filter((r) => r.label === label && r.at <= now);
    const ar = agg0(Ar); const br = agg0(Br);
    for (const [f, k, n] of [['samples', 'n', 40], ['errors', 'err', 41]]) {
      const lo = Math.max(0, ar[k] - slack);
      add({ checkId: id('L2', n), where: `${where}: '${label}' ${f}`, expected: `between ${lo} and ${br[k]}`, actual: s[f],
        status: isNum(s[f]) && s[f] >= lo && s[f] <= br[k] ? 'pass' : 'fail', oracle: ORACLE.bounds, evidence: evSse });
    }
  }
}
if (orphans) console.log(`lid suite: ${orphans} step row(s) matched --children with no top-level row before them in their thread; placed by their own end`);
finish();
// made with love for performance testing
