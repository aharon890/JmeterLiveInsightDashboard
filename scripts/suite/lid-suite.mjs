// The LID suite, families L1, L2, L3, L5 and L6: the dashboard's numbers, as a client received them,
// against JMeter's own and against the run's JTL, on any run; what the page prints of them (L3);
// its verdicts, SLA and Apdex (L5); and its errors (L6).
//
//   node scripts/suite/lid-suite.mjs <run-dir> [--children <regex>] [--out <dir>] [--scope <text>]
//        [--mission <id>] [--version <text>] [--mutant] [--families L1,L2,L3,L5]
//        [--states <dir>] [--page-fault <name>[,<name>...]]
//        [--sla-p95 <ms>] [--sla-error-rate <percent>] [--report <dir>] [--l5-require]
//        [--error-limit <n>] [--l6-require] [--recording-fault <name>[,<name>...] | all]
//        [--engines <host:port>[,<host:port>...]] [--aggregate <file name>]
//   node scripts/suite/lid-suite.mjs --families L3 --states scripts/suite/l3-states --out <dir>
//
// <run-dir> holds what one run left:
//   results.jtl            the run's CSV results file (JMeter's default columns, IdleTime included)
//   sse.ndjson             the stream as scripts/perf/sse-probe.mjs recorded it, with
//                          SSE_PROBE_FULL_SLOTS=1 so every closed slot is kept whole
//   jmeter-aggregate.json  JMeter's own calculator over results.jtl (scripts/perf/jmeter-aggregate.groovy);
//                          when it is missing and JMETER_HOME names a JMeter folder, the suite runs it
//   dashboard-final.json   (L3, L5) the catch-up a tab opened after the run's end received
//   jmeter.log             (L2, optional) JMeter's log: when the test ended, for the slots after the last sample
//   jmeter-report/         (L5) JMeter's HTML report of results.jtl (jmeter -g), made with the run's
//                          Apdex properties; scripts/suite/run-local.sh makes it; --report names another
// --children names the transaction steps: the sub-result labels of a Transaction Controller that
// generates a parent sample (the gate's plan: '^TX step '). JMeter's live view and the dashboard's
// TOTAL count such a transaction once; the JTL writes its steps as rows of their own. The default,
// LID_SUITE_CHILDREN or none, suits a plan without such transactions. The pattern goes to JMeter's calculator, which
// lists the labels it found (jmeter-aggregate.json, "steps"); the suite takes those and reads no pattern itself. A
// jmeter-aggregate.json made with another pattern, or with none, is refused: the two would not mean the same steps.
//
// L1, final numbers: the final update (testRunning false) and the catch-up a tab opened after the
// run gets, TOTAL and every sampler row, against JMeter's calculator: TOTAL against its live view,
// rows against its file view, exactly as the Docker gate's D13 holds them. What JMeter's calculator
// does not give is held to the JTL itself: the byte totals to the top-level rows' bytes and
// sentBytes (a parent holds its sub-results' bytes), every row's connect time and latency to the
// means of its rows' Connect and Latency, and the final catch-up's hierarchy to how the JTL nests
// each sub-result (JMeter renames a request's own sub-results <request>-<n>: a followed redirect's
// hops, a page's container and resources; a transaction's steps keep their names).
// L2, live numbers:
//   - every closed slot, from the live stream or the first catch-up, rebuilt from the JTL: a slot
//     holds the samples whose end (start + elapsed + idle) falls in [k*interval, (k+1)*interval),
//     a transaction's steps in their parent's slot, as LID documents (LiveAggregator.addSample; the
//     gate's chart-vs-jmeter.mjs). Held exactly: counts, min, max, percentiles; to the 7 significant
//     digits the wire carries: means, rates, error %, mean threads;
//   - every slot from the first sample's to the last one's arrived once, and so did the quiet ones after it: LID
//     closes every slot while the test runs, empty or not (LiveAggregator.closeDue), so a test whose last seconds have
//     no sample goes on to its own end. None may start after that end, which jmeter.log gives (without the log: when
//     the probe received the final update);
//   - each update's totals while the test runs, between two bounds: at least every sample whose
//     slot had closed (less the late samples the run counted), at most every sample that had
//     ended by the moment the update was built (no later than the first counted sample's start + elapsedTime), give or
//     take CLOCK_MS for the two clocks (below). When the two bounds hold the same samples, the mean and percentiles are
//     held exactly;
//   - each update's byte totals, and each row's mean connect time and latency, within what the
//     update's own sample count allows: the closed slots' samples and that many more of those that
//     may have arrived, the smallest and the largest (countBounds);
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
// --engines names the remote engines of a distributed run (-R), as JMeter names them: a remote thread's name is
// "<engine>-<thread group> <n>-<m>", and a row's allThreads counts that engine's threads only. LID sums each engine's
// latest count, and drops an engine's once it has finished (CLAUDE.md "Thread counts are per engine too";
// LiveAggregator's threadsByEngine, engineFinished). So with --engines the thread oracle (L2's mean threads of a
// slot, L3's Max Threads and header) sums, at each row in the results file's order, every engine's latest count,
// an engine's left out after its last row. scripts/suite/distributed-runs.mjs passes it.
//
// --aggregate names another file of the run folder to read JMeter's numbers from, in place of jmeter-aggregate.json
// (distributed-runs.mjs: the rates of a Statistical run).
//
// --families picks the families (default L1,L2; L3 adds the browser, so it runs when asked). With
// L3 alone the run folder is optional.
//
// --mutant checks a copy of the recording with one slot shifted by one interval and the final
// update's sample count raised by one, and with L3 the page with two planted faults
// (l3-display.mjs GATE_FAULTS), with L5 one final verdict, one live verdict and the final Apdex
// changed, and with L6 two counts, the records' order and one record's time changed; it exits 0 only when every family run catches it, and with L3 each fault. --page-fault plants the named faults (PAGE_FAULTS) instead and exits 0 only when L3 catches
// each one: the red proof. --recording-fault
// plants named faults in the recording, the final catch-up or its hierarchy, each on its own L1 or
// L2 check (RECORDING_FAULTS; `all` plants the ten any run can show; quiet-slot-dropped and slot-after-the-end are
// planted by name, one at a time, on a recording with quiet slots at its end), and exits 0 only when each is caught.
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
const usage = 'usage: node lid-suite.mjs <run-dir> [--engines <host:port>[,...]] [--aggregate <file name>] [--children <regex>] [--out <dir>] [--scope <text>] [--mission <id>] [--version <text>] [--mutant] [--families L1,L2,L3,L5,L6] [--states <dir>] [--page-fault <name>[,<name>...]] [--sla-p95 <ms>] [--sla-error-rate <percent>] [--report <dir>] [--l5-require] [--error-limit <n>] [--l6-require] [--recording-fault <name>[,<name>...] | all]';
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
// --recording-fault plants named faults (RECORDING_FAULTS, below) in the recording, the final catch-up or the hierarchy
// before L1 and L2 read them; `all` plants every one. Each lands on its own check, so all can go in one run.
const recordingFaultArg = opt('--recording-fault', null);
const planted = [];   // the recording faults planted, with the checks that must catch them (see RECORDING_FAULTS)
const pageFaults = opt('--page-fault', null) ? opt('--page-fault').split(',').map((x) => x.trim()).filter(Boolean)
  : (mutant && families.has('L3') ? GATE_FAULTS : []);
for (const pf of pageFaults) if (!PAGE_FAULTS[pf]) { console.error(`lid suite: no planted fault named ${pf}; known: ${Object.keys(PAGE_FAULTS).join(', ')}`); process.exit(2); }
const childArg = opt('--children', process.env.LID_SUITE_CHILDREN || '');
const engines = opt('--engines', null) ? opt('--engines').split(',').map((x) => x.trim()).filter(Boolean) : null;
const outDir = opt('--out', path.join(runDir || '.', mutant ? 'lid-suite-mutant' : pageFaults.length || recordingFaultArg ? 'lid-suite-fault' : 'lid-suite'));
const scope = opt('--scope', runDir ? path.basename(path.resolve(runDir)) : 'the hand-made states')
  + (mutant && (l12 || l5 || l6) ? ' (mutant: ' + [l12 ? 'one slot shifted, one count changed' : null, l5 ? 'two verdicts and the Apdex changed' : null,
    l6 ? 'two error counts, the records\' order and one record\'s time changed' : null].filter(Boolean).join('; ') + (pageFaults.length ? '; the page with ' + pageFaults.join(' and ') + ')' : ')')
    : pageFaults.length ? ` (the page with ${pageFaults.join(' and ')})` : '')
  + (recordingFaultArg ? ` (planted in the recording: ${recordingFaultArg})` : '');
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
DEF['LID-L1-029'] = "final TOTAL totalBytes = the bytes of the JTL's top-level rows";
DEF['LID-L1-030'] = "final TOTAL totalSentBytes = the sentBytes of the JTL's top-level rows";
DEF['LID-L1-031'] = "final sampler row avgConnectTime = the mean of its JTL rows' Connect";
DEF['LID-L1-032'] = "final sampler row avgLatency = the mean of its JTL rows' Latency";
DEF['LID-L1-033'] = 'the final hierarchy names the parent of every sub-result row as the JTL nests it';
SLOT_FIELDS.forEach(([f], i) => { DEF[id('L2', 1 + i)] = `closed slot TOTAL ${f} = the JTL's samples ending in it`; });
ROW_SLOT_FIELDS.forEach(([f], i) => { DEF[id('L2', 17 + i)] = `closed slot sampler ${f} = the JTL's samples ending in it`; });
DEF['LID-L2-032'] = "a closed slot's sampler rows are the labels with samples in it";
DEF['LID-L2-033'] = "every slot from the first sample's to the last one's arrived once, and the quiet ones after it, to the test's end";
BOUND_SUMS.forEach(([f], i) => { DEF[id('L2', 34 + i)] = `an update's TOTAL ${f} lies between its two bounds`; });
DEF['LID-L2-038'] = "an update's TOTAL minResponseTime lies between its two bounds";
DEF['LID-L2-039'] = "an update's TOTAL maxResponseTime lies between its two bounds";
DEF['LID-L2-040'] = "an update's sampler samples lie between its two bounds";
DEF['LID-L2-041'] = "an update's sampler errors lie between its two bounds";
MOMENT_EXACT.forEach((f, i) => { DEF[id('L2', 42 + i)] = `an update whose bounds agree: TOTAL ${f} exact`; });
DEF['LID-L2-047'] = 'the late-samples counter is reported';
DEF['LID-L2-048'] = "the suite's own arithmetic equals JMeter's calculator over the whole run";
DEF['LID-L2-049'] = "an update's TOTAL totalBytes lies within what its own totalSamples allows";
DEF['LID-L2-050'] = "an update's TOTAL totalSentBytes lies within what its own totalSamples allows";
DEF['LID-L2-051'] = "an update's sampler avgConnectTime lies within what its own samples allow";
DEF['LID-L2-052'] = "an update's sampler avgLatency lies within what its own samples allow";
Object.assign(DEF, L3_DEF, L5_DEF, L6_DEF);

const ORACLE = {
  L1: "JMeter's calculator (SamplingStatCalculator) over results.jtl, scripts/perf/jmeter-aggregate.groovy",
  jtl: "results.jtl: the top-level rows' bytes and sentBytes, each label's rows' Connect and Latency (the columns JMeter writes from the same SampleResult getters)",
  nest: "results.jtl: a sub-result row (--children) belongs to the row JMeter renamed it after (<parent>-<n>) in its top-level group, else to that group's top-level row",
  count: "results.jtl up to the moment, as the two bounds, with the update's own sample count: the closed slots' samples and that many more of those that may have arrived, the smallest and the largest",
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
  if (mutant || pageFaults.length || planted.length) {
    const verdicts = [];
    for (const p of planted) {
      const by = [...new Set(lines.filter((l) => l.status === 'fail' && !l.known && p.checks.includes(l.checkId) && (!p.where || l.where.includes(p.where))).map((l) => l.checkId))];
      verdicts.push(p.applied ? [`recording ${p.name}`, by.length > 0, by.length ? by : undefined] : [`recording ${p.name} (not planted: ${p.why})`, false]);
    }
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
const aggFile = runDir ? path.join(runDir, opt('--aggregate', 'jmeter-aggregate.json')) : null;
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

// JMeter's calculator over the run: its numbers, and the labels of the transaction steps (--children).
let calculatorSaid = '';
if (runDir && !fs.existsSync(aggFile) && process.env.JMETER_HOME) {
  const home = process.env.JMETER_HOME; const sep = process.platform === 'win32' ? ';' : ':';
  const r = spawnSync('java', ['-cp', `${home}/lib/*${sep}${home}/lib/ext/*`, 'groovy.ui.GroovyMain',
    path.join(HERE, '..', 'perf', 'jmeter-aggregate.groovy'), jtlFile, ...(childArg ? [childArg] : [])], { encoding: 'utf8', env: { ...process.env, JMETER_HOME: home } });
  if (r.status === 0 && r.stdout.trim()) fs.writeFileSync(aggFile, r.stdout);
  else { calculatorSaid = (r.stderr || r.error || '').toString().split('\n').slice(0, 3).join(' | '); console.error('lid suite: JMeter\'s calculator failed: ' + calculatorSaid); }
}
let agg = null;
try { agg = JSON.parse(fs.readFileSync(aggFile, 'utf8')); } catch { agg = null; }
if (runDir && childArg && !agg) unusable(`--children '${childArg}': no readable ${path.basename(aggFile)} to name the steps${calculatorSaid ? ` (JMeter's calculator: ${calculatorSaid})` : ' (set JMETER_HOME and the suite makes it)'}`);
if (agg && (agg.steps?.pattern ?? '') !== childArg) {
  unusable(`${path.basename(aggFile)} was made with ${agg.steps?.pattern ? `the steps '${agg.steps.pattern}'` : 'no steps named (or by an older calculator)'}, --children is ${childArg ? `'${childArg}'` : 'not given'}: give both the same, or remove the file and set JMETER_HOME`);
}
const stepLabels = new Set(agg?.steps?.labels ?? []);

const csv = runDir ? parseCsv(fs.readFileSync(jtlFile, 'utf8')) : [];
const head = csv.shift() || [];
const col = (name) => head.indexOf(name);
for (const need of ['timeStamp', 'elapsed', 'label', 'success']) if (runDir && col(need) < 0) unusable(`results.jtl has no ${need} column`);
const num = (r, name) => { const i = col(name); const v = i < 0 ? 0 : Number(r[i]); return Number.isFinite(v) ? v : 0; };
const rows = [];
const lastTop = new Map();   // thread -> its latest top-level row: a step's parent
const groupOf = new Map();   // thread -> the rows of its latest top-level group, in the JTL's order
for (const r of csv) {
  const label = r[col('label')];
  const ts = num(r, 'timeStamp'); const elapsed = num(r, 'elapsed');
  if (!label || !(ts > 0)) continue;
  const allT = num(r, 'allThreads'); const grpT = num(r, 'grpThreads');
  const row = { label, ts, elapsed, end: ts + elapsed + num(r, 'IdleTime'), success: r[col('success')] === 'true',
    bytes: num(r, 'bytes'), sent: num(r, 'sentBytes'), latency: num(r, 'Latency'), connect: num(r, 'Connect'),
    threads: allT > 0 ? allT : grpT, thread: col('threadName') >= 0 ? r[col('threadName')] : '', top: !stepLabels.has(label),
    code: col('responseCode') >= 0 ? r[col('responseCode')] : '', message: col('responseMessage') >= 0 ? r[col('responseMessage')] : '',
    url: col('URL') >= 0 ? r[col('URL')] : '', failureMessage: col('failureMessage') >= 0 ? r[col('failureMessage')] : '', i: rows.length };
  if (row.top) { row.at = row.end; lastTop.set(row.thread, row); groupOf.set(row.thread, [row]); } else {
    const parent = lastTop.get(row.thread);
    row.at = parent ? parent.end : row.end;   // a step reaches listeners, and its slot, with its parent
    row.orphan = !parent;
    row.parentLabel = parent ? parent.label : null;
    // JMeter writes a sub-result right after its parent, depth first, and renames a request's own sub-results
    // <request>-<n> (a followed redirect's hops, a page's container and resources); a transaction's steps keep their
    // names. So a renamed row's parent is the latest row of its group with the name before -<n>, else the group's top.
    const g = groupOf.get(row.thread) || [];
    const dash = label.lastIndexOf('-');
    const base = dash > 0 && dash < label.length - 1 && [...label.slice(dash + 1)].every((ch) => ch >= '0' && ch <= '9') ? label.slice(0, dash) : null;
    const named = base !== null ? [...g].reverse().find((x) => x.label === base) : null;
    row.nestParent = named ? named.label : row.parentLabel;
    g.push(row);
  }
  rows.push(row);
}
if (runDir && !rows.length) unusable('results.jtl holds no samples');
// A distributed run: each row's thread count becomes the sum of every engine's latest, in the file's order (--engines).
if (engines) {
  const engineOf = (r) => engines.find((e) => r.thread.startsWith(e + '-')) ?? null;
  const last = new Map();
  rows.forEach((r, i) => { r.engine = engineOf(r); if (r.engine) last.set(r.engine, i); });
  const strays = rows.filter((r) => !r.engine).length;
  if (strays) unusable(`--engines: ${strays} rows of results.jtl name none of the engines ${engines.join(', ')} in their thread names`);
  const latest = new Map();
  rows.forEach((r, i) => {
    if (r.threads > 0) latest.set(r.engine, r.threads);
    r.ownThreads = r.threads;
    r.threads = [...latest.values()].reduce((n, t) => n + t, 0);
    if (last.get(r.engine) === i) latest.delete(r.engine);
  });
}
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

// --- L3: what the page prints ------------------------------------------------------------------
if (families.has('L3')) {
  const root = path.join(HERE, '..', '..');
  try {
    await runL3({ root, runDir, aggFile, add, rel, jtl: runDir ? rows : null, statesDir, faults: pageFaults, outDir, scope });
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
    runL6({ rows, events, agg, add, rel, sseFile, interval, clockMs: CLOCK_MS, limit: errorLimit, mutant, require: argv.includes('--l6-require'),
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
// When the test ended, in epoch ms (LID-L2-033): the line "Notifying test listeners of end of test" of jmeter.log. The
// log's times name no zone; its line "Running test (<epoch ms>)" gives one moment both ways, and so the zone. A log
// without the two lines (none kept, a remote run's) leaves the arrival of the final update at the probe.
const testEnd = (() => {
  let log = '';
  try { log = fs.readFileSync(path.join(runDir, 'jmeter.log'), 'utf8'); } catch { /* the run kept no log */ }
  const asUtc = (s) => Date.parse(s.replace(' ', 'T').replace(',', '.') + 'Z');
  const began = log.match(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3}) .*Running test \((\d+)\)/m);
  const ended = [...log.matchAll(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d,\d{3}) .*Notifying test listeners of end of test/gm)].pop();
  if (began && ended) return { at: asUtc(ended[1]) - asUtc(began[1]) + Number(began[2]), from: 'jmeter.log' };
  const last = [...liveBuckets].reverse().find((e) => e.testRunning === false && isNum(e.t));
  return last ? { at: last.t, from: "the final update's arrival" } : null;
})();

// The moment of an update while the test runs (LID-L2-034 to -052): the last slot it had closed, and the latest moment
// it can have been built. elapsedTime runs from the first sample LID had received, which is no later than the earliest
// start among the samples it must have counted (those of the closed slots): that start + elapsedTime is a moment no
// earlier than the update's build time. The samples' times come from JMeter's clock and the build time from LID's:
// see CLOCK_MS.
function momentOf(e) {
  const kClosed = Math.floor(e.ts / interval);
  const A = top.filter((r) => Math.floor(r.at / interval) <= kClosed);
  const now = (A.length ? Math.min(...A.map((r) => r.ts)) : Infinity) + e.cumulative.elapsedTime + CLOCK_MS;
  return { kClosed, now };
}
const isLive = (e) => e.testRunning !== false && e.cumulative && e.ts != null && isNum(e.cumulative.elapsedTime) && e.cumulative.totalSamples > 0;
// An update that says it holds n samples holds every sample of A (their slot had closed) and n - |A| more of those in
// B but not in A (ended by the moment it was built). So a sum over its samples lies between the sum over A plus the
// n - |A| smallest of the rest and the sum over A plus the n - |A| largest: much tighter than [sum A, sum B] when
// samples are in flight, and exact when n says which. null when n lies outside the two bounds (LID-L2-034, -040 say so).
function countBounds(A, B, n, key) {
  const inA = new Set(A.map((r) => r.i));
  const rest = B.filter((r) => !inA.has(r.i)).map((r) => r[key]).sort((x, y) => x - y);
  const k = n - A.length;
  if (!Number.isInteger(n) || k < 0 || k > rest.length) return null;
  const base = A.reduce((t, r) => t + r[key], 0);
  return { lo: base + rest.slice(0, k).reduce((t, v) => t + v, 0), hi: base + rest.slice(rest.length - k).reduce((t, v) => t + v, 0), k, free: rest.length };
}
const sumOf = (rs, key) => rs.reduce((t, r) => t + r[key], 0);
const byLabel = new Map();
for (const r of rows) { if (!byLabel.has(r.label)) byLabel.set(r.label, []); byLabel.get(r.label).push(r); }
const dashFinalFile = path.join(runDir, 'dashboard-final.json');
let dashFinal = null;
try { dashFinal = JSON.parse(fs.readFileSync(dashFinalFile, 'utf8')); } catch { dashFinal = null; }

// --- planted recording faults (--recording-fault): each must turn its own check red --------------
// A sub-result row is picked where the run has one (the rows only real HTTP samples add), else any row.
const RECORDING_FAULTS = {
  'final-total-bytes': { checks: ['LID-L1-029'], what: "the final totalBytes one byte more" },
  'final-total-sent': { checks: ['LID-L1-030'], what: "the final totalSentBytes one byte less" },
  'final-row-connect': { checks: ['LID-L1-031'], what: "one final row's avgConnectTime 0.5 ms more" },
  'final-row-latency': { checks: ['LID-L1-032'], what: "another final row's avgLatency 1 ms more" },
  'final-row-dropped': { checks: ['LID-L1-027'], what: 'a third final row left out' },
  'hierarchy-parent': { checks: ['LID-L1-033'], what: "one sub-result given its top-level row as its parent, or a parent the JTL never names" },
  'live-total-bytes': { checks: ['LID-L2-049'], what: "one live update's totalBytes one byte over the most its count allows" },
  'live-total-sent': { checks: ['LID-L2-050'], what: "one live update's totalSentBytes one byte under the least its count allows" },
  'live-row-connect': { checks: ['LID-L2-051'], what: "one live update's row avgConnectTime 0.5 ms over the most its count allows" },
  'live-row-latency': { checks: ['LID-L2-052'], what: "one live update's row avgLatency 1 ms under the least its count allows (or over the most)" },
  'quiet-slot-dropped': { byName: true, checks: ['LID-L2-033'], what: 'the first slot after the last sample left out' },
  'slot-after-the-end': { byName: true, checks: ['LID-L2-033'], what: "an empty slot that starts after the test's end" },
};
if (recordingFaultArg) {
  const names = recordingFaultArg === 'all' ? Object.keys(RECORDING_FAULTS).filter((n) => !RECORDING_FAULTS[n].byName) : recordingFaultArg.split(',').map((x) => x.trim()).filter(Boolean);
  for (const n of names) if (!RECORDING_FAULTS[n]) { console.error(`lid suite: no recording fault named ${n}; known: all, ${Object.keys(RECORDING_FAULTS).join(', ')}`); process.exit(2); }
  const fin = [...liveBuckets].reverse().find((e) => e.testRunning === false && e.cumulative && e.samplerStats);
  const finals = [fin, lateCatchup].filter((x) => x?.cumulative && x.samplerStats);
  const finRows = fin ? Object.keys(fin.samplerStats) : [];
  const subs = finRows.filter((x) => (byLabel.get(x) || []).some((r) => !r.top));
  const pick = (i) => (subs.length > i ? subs[i] : finRows[i % Math.max(1, finRows.length)]);
  const plant = (name, applied, where, why) => planted.push({ name, ...RECORDING_FAULTS[name], applied, where, why });
  const live = liveBuckets.filter(isLive);
  const lastSampleSlot = Math.max(...top.map((r) => Math.floor(r.at / interval)));
  // An update and its two bounds, for the live faults: one whose count leaves room (so the old bounds still pass) first.
  const liveTarget = (key, rowLabel) => {
    let best = null;
    for (const e of live) {
      const { kClosed, now } = momentOf(e);
      const pool = rowLabel ? rows.filter((r) => r.label === rowLabel) : top;
      const A = pool.filter((r) => Math.floor(r.at / interval) <= kClosed); const B = pool.filter((r) => r.at <= now);
      const n = rowLabel ? e.samplerStats?.[rowLabel]?.samples : e.cumulative.totalSamples;
      if (!(n > 0)) continue;
      const bd = countBounds(A, B, n, key);
      if (!bd) continue;
      const cand = { e, bd, n, roomy: bd.k > 0 && bd.k < bd.free };
      if (!best || (cand.roomy && !best.roomy)) best = cand;
      if (best.roomy) break;
    }
    return best;
  };
  const quiet = liveBuckets.filter((x) => x.ts != null && Math.floor(x.ts / interval) > lastSampleSlot);
  for (const name of names) {
    if (name.startsWith('final-') && !finals.length) { plant(name, false, null, 'no final update'); continue; }
    if (name === 'final-total-bytes') { for (const x of finals) x.cumulative = { ...x.cumulative, totalBytes: x.cumulative.totalBytes + 1 }; plant(name, true, 'TOTAL totalBytes'); }
    else if (name === 'final-total-sent') { for (const x of finals) x.cumulative = { ...x.cumulative, totalSentBytes: x.cumulative.totalSentBytes - 1 }; plant(name, true, 'TOTAL totalSentBytes'); }
    else if (name === 'final-row-connect' || name === 'final-row-latency') {
      const label = pick(name === 'final-row-connect' ? 0 : 1); const fld = name === 'final-row-connect' ? 'avgConnectTime' : 'avgLatency';
      for (const x of finals) if (x.samplerStats[label]) x.samplerStats[label] = { ...x.samplerStats[label], [fld]: x.samplerStats[label][fld] + (fld === 'avgConnectTime' ? 0.5 : 1) };
      plant(name, !!label, `row '${label}' ${fld}`, 'no row');
    } else if (name === 'final-row-dropped') {
      const label = pick(2);
      for (const x of finals) { const c = { ...x.samplerStats }; delete c[label]; x.samplerStats = c; }
      plant(name, !!label, 'sampler rows', 'no row');
    } else if (name === 'hierarchy-parent') {
      // A sub-result two levels deep first: given its top-level row as its parent, the way a flat reading of the JTL would.
      const inHier = rows.filter((r) => !r.top && r.nestParent && dashFinal?.hierarchy?.[r.label]);
      const child = inHier.find((r) => r.parentLabel && r.parentLabel !== dashFinal.hierarchy[r.label]) || inHier[0];
      if (!child) { plant(name, false, null, 'no sub-result in the hierarchy of dashboard-final.json'); continue; }
      const wrong = child.parentLabel && child.parentLabel !== dashFinal.hierarchy[child.label] ? child.parentLabel : 'a sampler the JTL never names';
      dashFinal.hierarchy = { ...dashFinal.hierarchy, [child.label]: wrong };
      plant(name, true, `'${child.label}'`);
    } else if (name === 'live-total-bytes' || name === 'live-total-sent') {
      const key = name === 'live-total-bytes' ? 'bytes' : 'sent'; const fld = key === 'bytes' ? 'totalBytes' : 'totalSentBytes';
      const t = liveTarget(key, null);
      if (!t || (key === 'sent' && t.bd.lo < 1)) { plant(name, false, null, 'no live update with its two bounds'); continue; }
      t.e.cumulative = { ...t.e.cumulative, [fld]: key === 'bytes' ? t.bd.hi + 1 : t.bd.lo - 1 };
      plant(name, true, `update received ${stamp(t.e.t)} `);
    } else if (name === 'quiet-slot-dropped') {
      const e = quiet.find((x) => Math.floor(x.ts / interval) === lastSampleSlot + 1);
      if (!e || quiet.length < 2) { plant(name, false, null, 'the run has fewer than two slots after its last sample'); continue; }
      liveBuckets.splice(liveBuckets.indexOf(e), 1);
      plant(name, true, 'slots ');
    } else if (name === 'slot-after-the-end') {
      if (!quiet.length || !testEnd) { plant(name, false, null, 'the run has no slot after its last sample to copy'); continue; }
      liveBuckets.push({ ...quiet[0], ts: (Math.floor(testEnd.at / interval) + 1) * interval });
      plant(name, true, 'slots ');
    } else {
      const key = name === 'live-row-connect' ? 'connect' : 'latency'; const fld = key === 'connect' ? 'avgConnectTime' : 'avgLatency';
      let t = null; let label = null;
      for (const l of [...subs, ...finRows.filter((x) => !subs.includes(x))]) { const c = liveTarget(key, l); if (c && (!t || (c.roomy && !t.roomy))) { t = c; label = l; } if (t?.roomy) break; }
      if (!t) { plant(name, false, null, 'no live update with its two bounds'); continue; }
      const lo = t.bd.lo / t.n; const hi = t.bd.hi / t.n;
      const v = key === 'connect' ? hi + 0.5 : (lo >= 1 ? lo - 1 : hi + 1);
      t.e.samplerStats = { ...t.e.samplerStats, [label]: { ...t.e.samplerStats[label], [fld]: v } };
      plant(name, true, `update received ${stamp(t.e.t)} `);
    }
  }
  for (const p of planted) console.log(`planted: ${p.name}: ${p.applied ? p.what + (p.where ? ' (' + p.where.trim() + ')' : '') : 'NOT planted, ' + p.why}`);
}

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

// --- L1: what only the JTL holds: bytes, connect time and latency; the hierarchy ---------------
// JMeter's calculator has no Connect or Latency column and no byte totals, so these are held to the JTL itself. A
// parent already holds its sub-results' bytes (SampleResult.addSubResult adds them), so the totals are the top-level
// rows' sums; each row's means are over that label's rows, sub-results included, as LID records them.
if (!l1Sources.length) {
  for (const cid of ['LID-L1-029', 'LID-L1-030', 'LID-L1-031', 'LID-L1-032']) add({ checkId: cid, where: 'the final numbers', expected: 'a final update or a catch-up after the end', actual: 'none', status: 'skip', oracle: ORACLE.jtl, note: 'nothing to compare (LID-L1-028)' });
}
for (const [src, cum, rowsGot] of l1Sources) {
  for (const [cid, fld, key] of [['LID-L1-029', 'totalBytes', 'bytes'], ['LID-L1-030', 'totalSentBytes', 'sent']]) {
    const want = sumOf(top, key); const got = cum[fld];
    add({ checkId: cid, where: `${src}: TOTAL ${fld}`, expected: want, actual: got, status: got === want ? 'pass' : 'fail', oracle: ORACLE.jtl, evidence: evSse,
      note: rows.length > top.length ? `every row of the JTL sums to ${sumOf(rows, key)}: the ${rows.length - top.length} sub-result rows are inside their parents` : '' });
  }
  for (const name of Object.keys(rowsGot).sort()) {
    const rs = byLabel.get(name); if (!rs) continue;   // a row the JTL lacks: LID-L1-027 names it
    for (const [cid, fld, key] of [['LID-L1-031', 'avgConnectTime', 'connect'], ['LID-L1-032', 'avgLatency', 'latency']]) {
      const want = sumOf(rs, key) / rs.length; const got = rowsGot[name][fld];
      add({ checkId: cid, where: `${src}: row '${name}' ${fld}`, expected: want, actual: got, status: same(got, want, false, fld) ? 'pass' : 'fail', oracle: ORACLE.jtl, evidence: evSse });
    }
  }
}
// The hierarchy (the rows' indent and Hide Children) comes in the catch-up a tab gets: dashboard-final.json.
{
  const want = new Map();   // sub-result label -> the parents the JTL nests it under
  for (const r of rows) if (!r.top && r.nestParent && r.nestParent !== r.label) { if (!want.has(r.label)) want.set(r.label, new Set()); want.get(r.label).add(r.nestParent); }
  // LID leaves the key out when no row has a parent (LiveAggregator: "if (!parentMap.isEmpty())"): an empty hierarchy.
  const got = dashFinal && dashFinal.hierarchy === undefined ? {} : dashFinal?.hierarchy;
  if (!got || typeof got !== 'object') {
    add({ checkId: 'LID-L1-033', where: 'final catch-up: hierarchy', expected: want.size ? `${want.size} sub-result labels with their parents` : 'none', actual: dashFinal ? 'no hierarchy' : 'no dashboard-final.json',
      status: dashFinal ? 'fail' : 'skip', oracle: ORACLE.nest, evidence: dashFinal ? rel(dashFinalFile) : null, note: dashFinal ? '' : 'take the catch-up after the run (scripts/suite/run-local.sh does)' });
  } else {
    for (const name of [...new Set([...want.keys(), ...Object.keys(got)])].sort()) {
      const exp = want.get(name); const g = got[name];
      add({ checkId: 'LID-L1-033', where: `final catch-up: hierarchy of '${name}'`, expected: exp ? [...exp].join(' or ') : 'no parent: not a sub-result in the JTL', actual: g === undefined ? 'no parent' : g,
        status: exp ? (exp.has(g) ? 'pass' : 'fail') : 'fail', oracle: ORACLE.nest, evidence: rel(dashFinalFile) });
    }
    if (!want.size && !Object.keys(got).length) add({ checkId: 'LID-L1-033', where: 'final catch-up: hierarchy', expected: 'none', actual: 'none', status: 'pass', oracle: ORACLE.nest, evidence: rel(dashFinalFile),
      note: 'the run has no sub-result rows (or --children names none)' });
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
// The quiet slots after the last sample. A slot closes two behind the clock, on a tick that comes once a slot, so the
// ones up to three before the test's end must have arrived; the end itself closes no slot that is still empty.
const endSlot = testEnd ? Math.max(lastSlot, Math.floor(testEnd.at / interval)) : lastSlot;
const dueTo = Math.max(lastSlot, endSlot - 3, ...[...seen.keys()].filter((k) => k <= endSlot));
for (let k = firstSlot; k <= dueTo; k++) if (!seen.has(k)) gaps.push(stamp(k * interval));
for (const [k, c] of seen) if (c > 1) twice.push(stamp(k * interval));
const outside = [...seen.keys()].filter((k) => k < firstSlot || k > endSlot).map((k) => stamp(k * interval));
add({ checkId: 'LID-L2-033', where: `slots ${stamp(firstSlot * interval)} to ${stamp(lastSlot * interval)} (${lastSlot - firstSlot + 1})`
    + (dueTo > lastSlot ? `, ${dueTo - lastSlot} quiet to ${stamp(dueTo * interval)}` : '') + (testEnd ? `; the test's end ${stamp(testEnd.at)} (${testEnd.from})` : ''),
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
const countLines = { total: 0, rows: 0 };
for (const e of liveBuckets) {
  if (!isLive(e)) continue;
  const c = e.cumulative;
  const { kClosed, now } = momentOf(e);   // the samples' clock against LID's: momentOf, CLOCK_MS
  const A = top.filter((r) => slotOf(r) <= kClosed);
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
  // The bytes, held with the update's own count (countBounds): a byte total that fits [sum A, sum B] but not the
  // samples the update says it holds is wrong.
  for (const [cid, fld, key] of [['LID-L2-049', 'totalBytes', 'bytes'], ['LID-L2-050', 'totalSentBytes', 'sent']]) {
    if (slack) continue;
    const bd = countBounds(A, B, c.totalSamples, key);
    if (!bd) continue;   // the count lies outside its two bounds: LID-L2-034 fails
    countLines.total++;
    add({ checkId: cid, where: `${where}: ${fld} of ${c.totalSamples} samples`, expected: bd.lo === bd.hi ? bd.lo : `between ${bd.lo} and ${bd.hi}`, actual: c[fld],
      status: isNum(c[fld]) && c[fld] >= bd.lo && c[fld] <= bd.hi ? 'pass' : 'fail', oracle: ORACLE.count, evidence: evSse });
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
    // The row's mean connect time and latency over the samples it says it holds (countBounds), to the wire's 7 digits.
    for (const [cid, fld, key] of [['LID-L2-051', 'avgConnectTime', 'connect'], ['LID-L2-052', 'avgLatency', 'latency']]) {
      if (slack || !(s.samples > 0)) continue;
      const bd = countBounds(Ar, Br, s.samples, key);
      if (!bd) continue;   // the count lies outside its two bounds: LID-L2-040 fails
      countLines.rows++;
      const lo = bd.lo / s.samples; const hi = bd.hi / s.samples; const tol = (v) => Math.max(1e-6 * Math.abs(v), 1e-9);
      add({ checkId: cid, where: `${where}: '${label}' ${fld} of ${s.samples} samples`, expected: lo === hi ? lo : `between ${lo} and ${hi}`, actual: s[fld],
        status: isNum(s[fld]) && s[fld] >= lo - tol(lo) && s[fld] <= hi + tol(hi) ? 'pass' : 'fail', oracle: ORACLE.count, evidence: evSse });
    }
  }
}
// A check that compared nothing is never a pass (F-056): say why, or call it a checker error.
for (const [ids, n] of [[['LID-L2-049', 'LID-L2-050'], countLines.total], [['LID-L2-051', 'LID-L2-052'], countLines.rows]]) {
  if (n) continue;
  const why = late ? `${late} late sample(s): the closed slots' samples are not all counted, so no update has a count to hold them to`
    : !liveBuckets.some(isLive) ? 'no update while the test ran' : '';
  for (const cid of ids) add({ checkId: cid, where: 'every update while the test ran', expected: 'at least one update to hold', actual: 'none held', status: why ? 'skip' : 'checker-error', oracle: ORACLE.count, evidence: evSse,
    note: why || 'every update had a count outside its two bounds, or no row had samples' });
}
if (orphans) console.log(`lid suite: ${orphans} step row(s) matched --children with no top-level row before them in their thread; placed by their own end`);
finish();
// made with love for performance testing
