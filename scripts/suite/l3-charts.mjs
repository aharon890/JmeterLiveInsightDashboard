// The LID suite, family L3, the charts: every series of the six charts read from the chart and held to
// JMeter's numbers per clock period (the master test plan's mission M-LID-DISPLAY-02).
//
//   node scripts/suite/l3-charts.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--mission <id>]
//        [--version <text>] [--scope <text>] [--judge <dir>] [--plant <fault>[,<fault>...]]
//
// One real JMeter (JMETER_HOME, or apache-jmeter-* in the project; --jar <file> tests that jar in a copy
// of JMeter's bin and lib under <out>/jmeter, as families L7 and L8 do) runs test-plans/suite-l3-charts.jmx:
// real HTTP samples against JMeter's own HTTP Mirror Server inside the same JMeter, with delays, bodies of
// random size, keep-alive off on two samplers (a connect time on every sample), a sampler that fails part
// of the time, a sparse sampler and a second thread group that joins late and leaves early. The real page
// that the real server serves is read in headless Chromium (Playwright from tests/playwright):
//   - tab A, opened before the first sample, on the Timeline at Auto (2 s points), Σ Total switched on:
//     every chart drawn while the run goes on is recorded (each setOption of each chart), with the time of
//     every message of the stream;
//   - tab A2, opened in the middle of the run, on the Summary tab: the same record, after a catch-up;
//   - after the run's end, tab A again and tab B (a new tab, in a second time zone): every chart of both
//     tabs at every granularity (2s, 6s, 10s, 30s, 1m, Auto) and, for the two response time charts, every
//     metric (Mean, P50, P90, P95, P99, Max), in Clock and in Elapsed: each series' points, its style, the
//     SLA lines and whether they are drawn inside the chart, the X and Y axis labels as ECharts lays them
//     out, the legend's drawn texts, and the tooltip at three points of every view; then the SLA line with
//     the first line hidden by its legend entry.
// The oracle is JMeter's calculator per clock period over the run's results.jtl (scripts/lib/jmeter-buckets.groovy
// at 2, 6, 10, 30 and 60 s), in LID's documented rules and formats (docs/FEATURES.md "Timeline Tab",
// "Granularity Control", "Time Display", "SLA Display"; docs/Tutorial/03-Timeline-Tab.md, 06-Filter-Bar.md;
// the formats of l3-display.mjs, written from the docs): a point is the period [kG, (k+1)G) of sample end
// times, plotted at kG; rates are the period's samples (or bytes) over its length; means, error %, latency,
// connect and active threads the period's exact mean; Max its max; at 6, 10 and 30 s a percentile is the 2 s
// percentiles averaged by sample count (the docs' approximation), at 1 m the closed minute's exact value.
// Times: Clock is HH:MM:SS of the browser's own zone, worked out with Intl for that zone; Elapsed +HH:MM:SS
// of the whole seconds since the test's start.
//
// Two data sets (--data-set): other threads, pace, run length, failure rate, SLA thresholds (1: P95 200 ms
// and error rate 10 %, both inside the data; 2: P95 3000 ms, above every point, and no error-rate threshold),
// a sampler name over 30 characters (2) and other time zones (1: UTC and Asia/Kathmandu; 2: America/St_Johns
// and Asia/Tokyo). The predictions were written before the first run (evidence of M-LID-DISPLAY-02).
//
// --judge <dir> judges an earlier run folder again from what it saved, without JMeter or a browser.
// --plant <fault>: the planted faults, on a run folder this script wrote (--judge <dir>):
//   <a page fault of PAGE_FAULTS>  the page with one display bug, read on the Playwright mock server with the
//                                  run's own final catch-up in tab B's zone: the fault's checks must go red;
//   none                           the same read with the real page: the control, which must pass as tab B;
//   known-gone                     every known difference judged as gone: each must fail;
//   oracle-shifted                 JMeter's periods moved one 2 s slot later: every value check must fail;
//   oracle-incomplete              each label's last 2 s period left out of JMeter's numbers: LID-L3-090 must fail;
//   start-late                     the catch-up's test start moved after the first sample: LID-L3-082 must fail;
//   live-tampered                  the live record altered (the first update after each catch-up 1 s late, every
//                                  tenth update 1 s late, one point drawn again 10 % higher): LID-L3-083 to -086
//                                  must fail.
// A check whose failure is a documented difference names it (`known`): it still counts as failed, the exit
// code leaves it out, and a known difference the run should show but does not fails (take it out).
//
// Ports: the dashboard from L3C_BASE_PORT (45000), ten ports and the mirror's, each tried before use. No
// browser window opens (open.browser=false, headless pages); the JMeter this script starts has exited, or is
// killed, before it ends.
//
// Writes <out>/results.jsonl (format F3, suite lid, family L3: one check a line, the summary last), and
// <out>/run/ (plan.jmx, results.jtl, jmeter.log, jmeter.out, buckets.json, aggregate.json, final-catchup.json,
// live-A.json, live-A2.json, reads-A.json, reads-B.json, run.json, screenshots). Exit 0 when every check
// passed, 1 on a failure or a checker error, 2 when an input is unusable.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { jmeterHome, javaExe, privateHome, tcpOpen, canBind, request, catchup, parseCsv } from './l8-settings.mjs';
import { FMT } from './l3-display.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const PLAN = path.join(PROJECT, 'test-plans', 'suite-l3-charts.jmx');
const BUCKETS = path.join(PROJECT, 'scripts', 'lib', 'jmeter-buckets.groovy');
const AGGREGATE = path.join(PROJECT, 'scripts', 'perf', 'jmeter-aggregate.groovy');
const PAGE_FILE = path.join(PROJECT, 'src', 'main', 'resources', 'dashboard', 'index.html');

// --- arguments -------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const usage = 'usage: node scripts/suite/l3-charts.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--plant <fault>[,...]]';
const judgeDir = opt('--judge', null);
const jarArg = opt('--jar', null);
let dataSet = opt('--data-set', null);
const outDir = path.resolve(opt('--out', judgeDir || path.join(PROJECT, 'test-results', 'l3-charts', `data-set-${dataSet || 1}`)));
const plants = opt('--plant', null) ? opt('--plant').split(',').map((x) => x.trim()).filter(Boolean) : [];
const mission = opt('--mission', null);
const version = opt('--version', null);
const startedAt = new Date().toISOString();
const BASE_PORT = Number(process.env.L3C_BASE_PORT || 45000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (dataSet !== null && !['1', '2'].includes(dataSet)) { console.error(usage); process.exit(2); }
if (plants.length && !judgeDir) { console.error('l3 charts: --plant needs --judge <a run folder of this script>'); process.exit(2); }

// --- the data sets -----------------------------------------------------------------------------
const LONG_NAME = 'Checkout with a sampler name longer than thirty characters';
const DATA_SETS = {
  1: { J: { 'l3c.threads': 3, 'l3c.ramp': 20, 'l3c.duration': 150, 'l3c.late.threads': 2, 'l3c.late.delay': 40, 'l3c.late.duration': 50,
    'l3c.pace.min': 200, 'l3c.pace.max': 500, 'l3c.fail': 20, 'live.dashboard.sla.default.p95': 200, 'live.dashboard.sla.default.errorRate': 10 },
  zones: { A: 'UTC', B: 'Asia/Kathmandu' }, midAt: 25000, sla: { p95: 200, errorRate: 10 } },
  2: { J: { 'l3c.threads': 2, 'l3c.ramp': 10, 'l3c.duration': 190, 'l3c.late.threads': 3, 'l3c.late.delay': 60, 'l3c.late.duration': 70,
    'l3c.pace.min': 100, 'l3c.pace.max': 700, 'l3c.fail': 35, 'l3c.search.max': 400, 'l3c.report.max': 700, 'l3c.home.max': 90,
    'l3c.checkout': LONG_NAME, 'live.dashboard.sla.default.p95': 3000, 'live.dashboard.sla.default.errorRate': -1 },
  zones: { A: 'America/St_Johns', B: 'Asia/Tokyo' }, midAt: 47000, sla: { p95: 3000, errorRate: null } },
};

// --- the checks --------------------------------------------------------------------------------
const id = (n) => `LID-L3-${String(n).padStart(3, '0')}`;
export const L3C_DEF = {
  [id(62)]: "Response Time Over Time: each line (each sampler, Σ Total) at each metric and granularity = JMeter's numbers per clock period",
  [id(63)]: "the Summary tab's response time chart: each line at each metric and granularity = JMeter's numbers per clock period",
  [id(64)]: "Throughput Over Time: each sampler's line and Σ Total = the period's samples over its length",
  [id(65)]: "Throughput Over Time: Active Threads = the mean thread count of the period's samples",
  [id(66)]: "Error Rate Over Time: each sampler's line = the period's errors over its samples",
  [id(67)]: "Bytes Throughput Over Time: each '<name> (recv)' line = the period's received bytes over its length, in KB/s",
  [id(68)]: "Connect Time & Latency: each '(latency)' line = the period's mean latency",
  [id(69)]: "Connect Time & Latency: each '(connect)' line = the period's mean connect time",
  [id(70)]: 'each chart draws exactly the documented lines, by name',
  [id(71)]: 'each chart draws its lines as documented: Σ Total and Active Threads dashed, Active Threads on the second axis, the error lines filled, connect dashed, thinner, in its latency line\'s colour',
  [id(72)]: 'the SLA line on the response time charts: red, dashed, at the P95 threshold while the metric is P95 or P99; none at the other metrics or without a threshold',
  [id(73)]: 'the SLA line on the Error Rate chart: red, dashed, at the error-rate threshold; none without one',
  [id(74)]: 'an SLA line is drawn inside the chart (its axis reaches the threshold)',
  [id(75)]: 'hiding the first line by its legend entry leaves the SLA line drawn',
  [id(76)]: "the tooltip's first line = the point's time, in Clock or Elapsed",
  [id(77)]: "the tooltip's rows: each line's name and value in the documented format = JMeter's number for the period",
  [id(78)]: 'the Active Threads row of the tooltip = the mean thread count, not cut to a whole thread (the docs: exact values)',
  [id(79)]: 'legend names over 30 characters are cut to 27 and "...", shorter ones drawn whole',
  [id(80)]: "X-axis labels in Clock = HH:MM:SS of the tick in the browser's own time zone",
  [id(81)]: "X-axis labels in Elapsed = +HH:MM:SS of the whole seconds since the test's start, in any zone",
  [id(82)]: "the test's start that Elapsed counts from lies between JMeter's start and the first sample's start",
  [id(83)]: "live: every point drawn while the run went on = JMeter's final number for its 2 s period",
  [id(84)]: 'live: a point once drawn is never drawn again with another value',
  [id(85)]: 'live: the first update after a catch-up arrives within one update interval (2 s, +0.5 s), with no slot missing',
  [id(86)]: 'live: each later update arrives 2 s (+/- 0.5 s) after the one before and is drawn within 0.5 s of its arrival',
  [id(87)]: 'Y-axis labels of the response time and connect/latency charts in the documented units (ms, s from 1,000, m from 60,000)',
  [id(88)]: 'Auto draws the granularity its documented rule picks (the raw 2 s points below 150 points)',
  [id(89)]: 'the page raised no error while it was read',
  [id(90)]: "the oracle's periods add up to JMeter's whole-run calculator: count, errors and max of each label at every span",
};

// Documented differences: a failing line that matches is marked with its finding or candidate. `expect(ctx)`
// says whether the run should show it, so a difference that is gone fails (take it out of the list).
export const KNOWN = [
  { checkId: id(77), when: (l) => /tooltip rows, whole rates$/.test(l.where), known: 'F-122 (#151)', why: 'a whole throughput prints without its decimal, "50/s" for "50.0/s"', expect: () => true },
  // The tooltip's Active Threads row is Math.round of the period's mean: 2 for 2.47 (M-LID-DISPLAY-02). Every run with
  // a ramp shows it at 30s and 1m.
  { checkId: id(78), known: 'C-0172', why: "the tooltip's Active Threads row rounds the mean to a whole thread", expect: () => true },
  // Hiding the first line by its legend entry hides the SLA line too: the line is a markLine of the first series
  // (M-LID-DISPLAY-02). Shown wherever an SLA line is drawn to begin with.
  { checkId: id(75), known: 'C-0177', why: 'hiding the first line by its legend entry hides the SLA line with it', expect: (ctx) => ctx.sla.errorRate > 0 || (ctx.sla.p95 > 0 && !(ctx.sla.p95 > 2 * ctx.maxRt)) },
  // An SLA line above every point is not drawn: the axis ends at the data (M-LID-DISPLAY-02). Shown when the threshold
  // is above twice the run's largest response time, as in data set 2.
  { checkId: id(74), known: 'C-0173', why: 'an SLA threshold above the data draws no line: the axis ends below it', when: (l) => /response time chart|Response Time Over Time/i.test(l.where),
    expect: (ctx) => ctx.sla.p95 > 2 * ctx.maxRt },
];
function knownOf(line) {
  if (line.status !== 'fail') return null;
  const k = KNOWN.find((x) => x.checkId === line.checkId && (!x.when || x.when(line)));
  return k ? k.known : null;
}

// --- the page faults (planted, one at a time) ----------------------------------------------------
// Each: what it breaks, the page's text and its replacement (each must occur once), the checks that should
// catch it, and, where a data set may not reach it, what the run needs for that (else the fault is "not reached").
export const PAGE_FAULTS = {
  'bytes-per-1000': ['KB/s as bytes / 1000, not 1024', [['var kbData=data.map(v=>v!=null?v/1024:null);', 'var kbData=data.map(v=>v!=null?v/1000:null);']], [67, 77]],
  'threads-grouped-by-peak': ['the Active Threads point of a period is its peak, not its mean', [['var DS_MAX={maxResponseTime:1};', 'var DS_MAX={maxResponseTime:1,activeThreads:1};']], [65]],
  'p90-draws-p95': ['the P90 lines draw the P95 values', [['var data=wSlice(S.samplers[name]?.[metric]);', "var data=wSlice(S.samplers[name]?.[metric==='p90'?'p95':metric]);"]], [62, 63]],
  'latency-connect-swapped': ['the latency and connect lines swapped', [['var ct=wSlice(S.samplers[name]?.avgConnectTime),lt=wSlice(S.samplers[name]?.avgLatency);', 'var lt=wSlice(S.samplers[name]?.avgConnectTime),ct=wSlice(S.samplers[name]?.avgLatency);']], [68, 69]],
  'sla-line-missing-at-p99': ['no SLA line at P99', [["if(S.slaConfig.p95&&(metric==='p95'||metric==='p99'))", "if(S.slaConfig.p95&&(metric==='p95'))"]], [72]],
  'sla-line-at-80-percent': ['the P95 SLA line at 80 % of the threshold', [['data:[{yAxis:S.slaConfig.p95,', 'data:[{yAxis:S.slaConfig.p95*0.8,']], [72]],
  'error-sla-line-missing': ['no SLA line on the Error Rate chart', [['if(S.slaConfig.errorRate){erSeries.length&&', 'if(false&&S.slaConfig.errorRate){erSeries.length&&']], [73], (ctx) => ctx.sla.errorRate > 0],
  'elapsed-one-second-ahead': ['Elapsed labels one second ahead', [['var ms=ts-S.testStartTime;if(ms<0)ms=0;return\'+\'+fmtDur(ms)}', 'var ms=ts-S.testStartTime+1000;if(ms<0)ms=0;return\'+\'+fmtDur(ms)}']], [76, 81]],
  'clock-in-utc': ['Clock labels in UTC, not the browser\'s zone', [["return'+'+fmtDur(ms)}var d=new Date(ts);return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')", "return'+'+fmtDur(ms)}var d=new Date(ts);return String(d.getUTCHours()).padStart(2,'0')+':'+String(d.getUTCMinutes()).padStart(2,'0')"]], [76, 80]],
  'throughput-tooltip-no-unit': ['the throughput tooltip without "/s"', [["fmtN(p.value[1])+'/s';h+=", 'fmtN(p.value[1]);h+=']], [77]],
  'minute-percentile-averaged': ['at 1m the percentiles are the averaged 2 s values, not the closed minute\'s', [['if(usePct&&!cut){var e=ov(k);if(e!==undefined)val=e}', '']], [62, 63]],
  'legend-cut-at-20': ['legend names cut at 20 characters', [["function truncLegend(n){return n.length>30?n.substring(0,27)+'...':n}", "function truncLegend(n){return n.length>20?n.substring(0,17)+'...':n}"]], [79]],
  'summary-drops-first-point': ['the Summary chart drops its first point', [["if(shown('summaryRTChart'))S.charts.summaryRTChart.setOption(rtOpts,true);", "if(shown('summaryRTChart'))S.charts.summaryRTChart.setOption(Object.assign({},rtOpts,{series:rtOpts.series.map(s=>Object.assign({},s,{data:s.data.slice(1)}))}),true);"]], [63]],
  'total-missing-from-throughput': ['no Σ Total line on the Throughput chart', [['if(S.samplerVisibility[TOTAL_NAME]&&S.knownSamplers.length){tpSeries.push(', 'if(false){tpSeries.push(']], [64, 70]],
  'error-rate-not-weighted': ['a coarser error % point is the plain mean of its 2 s values', [['var DS_WEIGHTED={avgResponseTime:1,p50:1,p90:1,p95:1,p99:1,avgConnectTime:1,avgLatency:1,errorRate:1,activeThreads:1};', 'var DS_WEIGHTED={avgResponseTime:1,p50:1,p90:1,p95:1,p99:1,avgConnectTime:1,avgLatency:1,activeThreads:1};']], [66]],
  'rate-over-slots-present': ['a coarser rate divides by the slots that have the line, not by the period', [['val=any?sum/(open||cut?end-i:G/iv):null;', 'val=any?sum/(end-i):null;']], [64, 67]],
  'axis-ms-with-space': ['the response time axis labels "100 ms", with a space', [["return Math.round(n)+'ms'}", "return Math.round(n)+' ms'}"]], [87]],
  'auto-picks-6s': ['Auto picks 6s from 10 points, not 150', [['if(pts<150)return 1;', 'if(pts<10)return 1;']], [88]],
  'tooltip-logs-an-error': ['the throughput tooltip logs an error each time it shows', [["tpOpts.tooltip.formatter=params=>{if(!params.length)return'';", "tpOpts.tooltip.formatter=params=>{console.error('planted fault');if(!params.length)return'';"]], [89]],
  'connect-as-thick-as-latency': ['the connect lines as thick as the latency lines', [['lineStyle:{width:Math.max(1,S.lineThickness-1),type:\'dashed\'}', 'lineStyle:{width:S.lineThickness,type:\'dashed\'}']], [71]],
};

// --- JMeter's numbers: what each series must draw -----------------------------------------------------
const METRICS = ['avgResponseTime', 'p50', 'p90', 'p95', 'p99', 'maxResponseTime'];
const METRIC_NAME = { avgResponseTime: 'Mean', p50: 'P50', p90: 'P90', p95: 'P95', p99: 'P99', maxResponseTime: 'Max' };
const FIELD = { avgResponseTime: 'mean', p50: 'p50', p90: 'p90', p95: 'p95', p99: 'p99', maxResponseTime: 'max' };
const PCT = new Set(['p50', 'p90', 'p95', 'p99']);
const GRANS = [{ g: 1, label: '2s' }, { g: 3, label: '6s' }, { g: 5, label: '10s' }, { g: 15, label: '30s' }, { g: 30, label: '1m' }, { g: 0, label: 'Auto' }];
const SLOT = 2000; const MINUTE = 60000;
const TOTAL = 'Σ Total';
const CHARTS = { summaryRTChart: 'the Summary tab\'s Response Time chart', responseTimeChart: 'Response Time Over Time', throughputChart: 'Throughput Over Time',
  errorRateChart: 'Error Rate Over Time', bytesChart: 'Bytes Throughput Over Time', connectLatencyChart: 'Connect Time & Latency Over Time' };

// The value a line must draw at period k of span G (ms), or undefined where JMeter has no sample for it.
// kind: rt (with metric), rate, threads, error, bytes, latency, connect.
function want(ref, kind, row, G, k, metric) {
  const at = (span, key) => (((ref[String(span)] || {})[row] || {})[String(key)]);
  const r = at(G, k);
  switch (kind) {
    case 'rt': {
      if (!r) return undefined;
      if (!PCT.has(metric) || G === SLOT || G === MINUTE) return r[FIELD[metric]];
      // The docs: at 6, 10 and 30 s a percentile is the 2 s values averaged by sample count.
      let sw = 0; let sv = 0;
      for (let s = k; s < k + G; s += SLOT) { const q = at(SLOT, s); if (q) { sw += q.samples; sv += q[FIELD[metric]] * q.samples; } }
      return sw ? sv / sw : undefined;
    }
    case 'rate': return r ? r.samples / (G / 1000) : undefined;
    case 'threads': return r && r.threadSamples ? r.threads : undefined;
    case 'error': return r ? r.errorPct : undefined;
    case 'bytes': return r ? r.bytes / (G / 1000) / 1024 : undefined;
    case 'latency': return r ? r.latency : undefined;
    case 'connect': return r ? r.connect : undefined;
    default: throw new Error('no kind ' + kind);
  }
}
// The line of a chart: its kind and the row of JMeter's numbers it reads.
function lineOf(chartId, name) {
  const row = (n) => (n === TOTAL ? 'TOTAL' : n);
  if (chartId === 'summaryRTChart' || chartId === 'responseTimeChart') return { kind: 'rt', row: row(name) };
  if (chartId === 'throughputChart') return name === 'Active Threads' ? { kind: 'threads', row: 'TOTAL' } : { kind: 'rate', row: row(name) };
  if (chartId === 'errorRateChart') return { kind: 'error', row: row(name) };
  if (chartId === 'bytesChart') return { kind: 'bytes', row: name.replace(/ \(recv\)$/, '') };
  if (chartId === 'connectLatencyChart') return /\(connect\)$/.test(name) ? { kind: 'connect', row: name.replace(/ \(connect\)$/, '') } : { kind: 'latency', row: name.replace(/ \(latency\)$/, '') };
  return null;
}
const near = (a, b) => Math.abs(a - b) <= Math.max(1e-6 * Math.abs(b), 1e-9);
const hms = (t) => new Date(t).toISOString().slice(11, 19);
// Compares one drawn line with JMeter's numbers. A period JMeter has no sample for draws no point (a rate
// may read 0 there); every period JMeter has must have a point.
function compareLine(ref, chartId, s, G, metric) {
  const ln = lineOf(chartId, s.name);
  const rows = (ref[String(G)] || {})[ln.row] || {};
  let compared = 0; const bad = []; const seen = new Set();
  for (const [k, v] of s.data) {
    seen.add(String(k));
    const w = want(ref, ln.kind, ln.row, G, k, metric);
    if (w === undefined) {
      if (v != null && !(((ln.kind === 'rate') || (ln.kind === 'bytes')) && v === 0)) bad.push(`${hms(k)}: drawn ${v}, JMeter has no sample`);
      continue;
    }
    compared++;
    if (v == null || !near(v, w)) bad.push(`${hms(k)}: drawn ${v}, JMeter ${w}`);
  }
  for (const k of Object.keys(rows)) if (!seen.has(k) && !(ln.kind === 'threads' && !rows[k].threadSamples)) bad.push(`${hms(+k)}: no point, JMeter has ${rows[k].samples} samples`);
  return { compared, bad, points: s.data.length };
}

// --- the documented formats -------------------------------------------------------------------------
const NF_1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const NF_2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dur = (ms) => { const s = Math.floor(ms / 1000); return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((v) => String(v).padStart(2, '0')).join(':'); };
const clockFmt = {};
function clockText(t, zone) {
  if (!clockFmt[zone]) clockFmt[zone] = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  return clockFmt[zone].format(new Date(t));
}
const elapsedText = (t, start) => '+' + dur(Math.max(0, t - start));
const timeText = (t, mode, zone, start) => (mode === 'elapsed' ? elapsedText(t, start) : clockText(t, zone));
// The response time axis (docs/Tutorial/03-Timeline-Tab.md "Smart Y-Axis Formatting"): ms under 1,000, s from
// 1,000, m from 60,000, each label from its own value.
const axisMs = (v) => (v >= 60000 ? (v / 60000).toFixed(1) + 'm' : v >= 1000 ? (v / 1000).toFixed(1) + 's' : Math.round(v) + 'ms');
// A tooltip row's value as documented, for the line's kind.
function tipTexts(kind, v) {
  switch (kind) {
    case 'rt': case 'latency': case 'connect': return [FMT.short(v)];
    case 'rate': return [FMT.rate(v)];
    case 'error': return [FMT.pct(v)];
    case 'bytes': return [NF_2.format(v) + ' KB/s', NF_1.format(v) + ' KB/s'];
    case 'threads': { const one = NF_1.format(v); return Math.abs(v - Math.round(v)) < 0.05 ? [String(Math.round(v)), one] : [one]; }
    default: return [];
  }
}
const truncLegendDoc = (n) => (n.length > 30 ? n.substring(0, 27) + '...' : n);

// --- reading a chart in the page -----------------------------------------------------------------------
// Runs in the page: what one chart draws. light: only the time labels and the tooltips' first lines.
function readChartInPage({ id: cid, light }) {
  const c = window.S && S.charts[cid];
  const el = document.getElementById(cid);
  if (!c || !el || !el.getClientRects().length) return { missing: true };
  const opt = c.getOption();
  const model = c.getModel();
  const series = opt.series || [];
  const xa = model.getComponent('xAxis', 0).axis;
  const out = { xLabels: xa.getViewLabels().map((l) => ({ v: Number(l.tickValue), text: l.formattedLabel })) };
  const tipEl = () => [...c.getDom().querySelectorAll('div')].find((d) => d.style && d.style.zIndex === '9999999');
  const tips = [];
  const s0 = series[0];
  if (s0 && s0.data && s0.data.length) {
    const n = s0.data.length;
    for (const i of [...new Set([0, Math.floor(n / 2), n - 1])]) {
      c.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: i });
      const t = tipEl();
      if (!t) { tips.push({ i, x: s0.data[i][0], none: true }); continue; }
      const kids = [...t.children];
      tips.push({ i, x: s0.data[i][0], header: kids[0] ? kids[0].textContent : null,
        rows: light ? null : kids.slice(1).map((d) => { const sp = d.querySelectorAll('span'); return { name: sp[1] ? sp[1].textContent : null, value: sp[2] ? sp[2].textContent : null }; }) });
    }
    c.dispatchAction({ type: 'hideTip' });
  }
  out.tips = tips;
  if (light) return out;
  out.series = series.map((s) => ({ name: s.name, data: (s.data || []).map((p) => [p[0], p[1] == null ? null : p[1]]),
    lineType: (s.lineStyle && s.lineStyle.type) || 'solid', width: s.lineStyle ? s.lineStyle.width : null,
    color: s.itemStyle ? s.itemStyle.color : null, yAxisIndex: s.yAxisIndex || 0, area: !!s.areaStyle,
    markLine: ((s.markLine && s.markLine.data) || []).map((d) => ({ y: d.yAxis, color: d.lineStyle && d.lineStyle.color, type: d.lineStyle && d.lineStyle.type, label: d.label && d.label.formatter })) }));
  out.yAxes = (opt.yAxis || []).map((a) => a.name);
  const ya = model.getComponent('yAxis', 0).axis;
  out.yExtent = ya.scale.getExtent();
  out.yLabels = ya.getViewLabels().map((l) => ({ v: Number(l.tickValue), text: l.formattedLabel }));
  const rect = model.getComponent('grid', 0).coordinateSystem.getRect();
  out.grid = { y: rect.y, h: rect.height };
  // getDisplayList(true) rebuilds the list from the elements as they are now: without it a read right after an
  // action sees the list of the last frame painted (a hidden line's SLA line still listed).
  const list = c.getZr().storage.getDisplayList(true);
  out.redLines = list.filter((e) => e.style && e.style.stroke === '#ef4444' && e.shape && e.shape.y1 != null).map((e) => ({ y1: e.shape.y1, y2: e.shape.y2 }));
  out.texts = [...new Set(list.filter((e) => e.style && typeof e.style.text === 'string').map((e) => e.style.text))];
  const sla = series.flatMap((s) => ((s.markLine && s.markLine.data) || []).map((d) => d.yAxis)).filter((v) => v != null);
  out.slaPixels = sla.map((v) => ({ v, px: c.convertToPixel({ yAxisIndex: 0 }, v) }));
  return out;
}
// Runs in the page: hide the first line by its legend entry, read the red lines drawn, show it again.
function legendProbeInPage({ id: cid }) {
  const c = S.charts[cid]; const s0 = (c.getOption().series || [])[0];
  if (!s0) return { none: true };
  const red = () => c.getZr().storage.getDisplayList(true).filter((e) => e.style && e.style.stroke === '#ef4444' && e.shape && e.shape.y1 != null).length;
  const before = red();
  c.dispatchAction({ type: 'legendUnSelect', name: s0.name });
  const after = red();
  c.dispatchAction({ type: 'legendSelect', name: s0.name });
  return { first: s0.name, before, after, restored: red() };
}
// Installed before the page's own script: the time of every message of the stream, and every chart drawn.
const RECORDER = `(() => {
  window.__l3c = { msgs: [], draws: [], record: true };
  const ES = window.EventSource;
  function Recorded(url, o) {
    const es = new ES(url, o);
    for (const type of ['catchup', 'bucket', 'event']) es.addEventListener(type, (e) => {
      let d = null; try { d = JSON.parse(e.data); } catch (x) { d = null; }
      const rb = d && d.recentBuckets;
      window.__l3c.msgs.push({ t: Date.now(), type, ts: d && d.timestamp != null ? d.timestamp : null, n: rb ? rb.length : null,
        first: rb && rb.length ? rb[0].timestamp : null, last: rb && rb.length ? rb[rb.length - 1].timestamp : null,
        ev: d && d.event ? d.event : null, running: d && d.testRunning != null ? d.testRunning : null });
    });
    return es;
  }
  Recorded.prototype = ES.prototype; Recorded.CONNECTING = 0; Recorded.OPEN = 1; Recorded.CLOSED = 2;
  window.EventSource = Recorded;
  document.addEventListener('DOMContentLoaded', () => {
    const ec = window.echarts; if (!ec) return;
    const init = ec.init;
    ec.init = function (el, ...a) {
      const c = init.call(this, el, ...a); const so = c.setOption;
      c.setOption = function (o, ...r) {
        try { if (o && o.series && window.__l3c.record) window.__l3c.draws.push({ t: Date.now(), id: el.id, metric: window.S ? S.selectedMetric : null,
          series: o.series.map((s) => ({ name: s.name, data: (s.data || []).map((p) => [p[0], p[1] == null ? null : p[1]]) })) }); } catch (x) { /* record nothing */ }
        return so.call(this, o, ...r);
      };
      return c;
    };
  }, { once: true });
})()`;

// --- the browser --------------------------------------------------------------------------------------
let browserP = null;
const pwRequire = () => createRequire(path.join(PROJECT, 'tests', 'playwright', 'package.json'));
function browser() { if (!browserP) browserP = pwRequire()('playwright').chromium.launch(); return browserP; }
const { countShortTimers, settled } = createRequire(import.meta.url)(path.join(PROJECT, 'tests', 'playwright', 'setup', 'dashboard.js'));

async function openTab(url, zone, { html = null, recorder = true } = {}) {
  const b = await browser();
  const ctx = await b.newContext({ timezoneId: zone, locale: 'en-US', viewport: { width: 1500, height: 1000 } });
  await ctx.addInitScript(countShortTimers);
  // Screenshots and reads in the Light theme, the page's default: set it, so a stored choice cannot change it.
  await ctx.addInitScript(() => { try { localStorage.setItem('ld_darkMode', 'false'); localStorage.setItem('ld_timeDisplay', 'clock'); } catch { /* no storage */ } });
  if (recorder) await ctx.addInitScript(RECORDER);
  const page = await ctx.newPage();
  const tab = { url, zone, opened: Date.now(), errors: [], msgs: [], draws: [] };
  page.on('pageerror', (e) => tab.errors.push(String(e && e.message || e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) tab.errors.push(m.text()); });
  if (html) {
    const base = new URL(url); base.pathname = '/'; base.search = '';
    await page.route(base.href, (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
  }
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  Object.defineProperty(tab, 'page', { value: page, enumerable: false });
  Object.defineProperty(tab, 'ctx', { value: ctx, enumerable: false });
  return tab;
}
// One evaluate takes the records and empties them, so nothing recorded between two calls is lost.
async function pullTab(tab) {
  try {
    const r = await tab.page.evaluate('(() => { const x = window.__l3c; if (!x) return null; const r = { msgs: x.msgs, draws: x.draws }; x.msgs = []; x.draws = []; return r; })()');
    if (r) { tab.msgs.push(...r.msgs); tab.draws.push(...r.draws); }
  } catch { /* the page is closed */ }
}
async function click(page, sel) { await page.click(sel); await settled(page); }
async function totalOn(page) {
  // The Σ Total entry is the filter bar's first pill; it starts unchecked (docs/Tutorial/06-Filter-Bar.md).
  await page.waitForSelector('#samplerFilterList .sampler-pill');
  const on = await page.evaluate(() => !!S.samplerVisibility['\u03A3 Total']);
  if (!on) await click(page, '#samplerFilterList .sampler-pill');
}
async function setMode(page, mode) {
  const cur = await page.evaluate(() => S.timeDisplay);
  if (cur !== mode) await click(page, '#timeDisplayBtn');
}
// Every chart of a tab at every granularity and metric, in Clock and Elapsed.
async function readAll(tab, label) {
  const { page } = tab;
  await page.evaluate(() => { if (window.__l3c) window.__l3c.record = false; });
  await totalOn(page);
  const views = [];
  for (const t of ['summary', 'timeline']) {
    await click(page, `.tab-btn[data-tab="${t}"]`);
    await page.waitForTimeout(100);
    for (const mode of ['clock', 'elapsed']) {
      await setMode(page, mode);
      for (const { g, label: gl } of GRANS) {
        await click(page, `#granularityToggle [data-gran="${g}"]`);
        const light = mode === 'elapsed';
        for (const m of METRICS) {
          await click(page, `#metricToggle [data-metric="${m}"]`);
          const rtId = t === 'summary' ? 'summaryRTChart' : 'responseTimeChart';
          views.push({ tab: t, mode, g, gran: gl, metric: m, chart: rtId, read: await page.evaluate(readChartInPage, { id: rtId, light }) });
        }
        if (t === 'timeline') for (const cid of ['throughputChart', 'errorRateChart', 'bytesChart', 'connectLatencyChart']) {
          views.push({ tab: t, mode, g, gran: gl, metric: null, chart: cid, read: await page.evaluate(readChartInPage, { id: cid, light }) });
        }
      }
    }
  }
  // The legend probe, last: 2s, P95, Clock.
  await setMode(page, 'clock');
  await click(page, '#granularityToggle [data-gran="1"]');
  await click(page, '#metricToggle [data-metric="p95"]');
  const probes = {};
  probes.responseTimeChart = await page.evaluate(legendProbeInPage, { id: 'responseTimeChart' });
  probes.errorRateChart = await page.evaluate(legendProbeInPage, { id: 'errorRateChart' });
  const state = await page.evaluate(() => ({ testStartTime: S.testStartTime, testEndTime: S.testEndTime, interval: S.updateIntervalMs,
    slaConfig: S.slaConfig, known: S.knownSamplers.slice(), points: S.timestamps.length, overviewInterval: S.overviewInterval }));
  return { label, zone: tab.zone, views, probes, state, errors: tab.errors.slice() };
}
async function screenshots(tab, dir, name) {
  const { page } = tab;
  fs.mkdirSync(dir, { recursive: true });
  await click(page, '.tab-btn[data-tab="timeline"]');
  await click(page, '#granularityToggle [data-gran="15"]');
  await click(page, '#metricToggle [data-metric="p95"]');
  await setMode(page, 'clock');
  await page.screenshot({ path: path.join(dir, `${name}-timeline-30s-p95-clock-light.png`), fullPage: true });
  await setMode(page, 'elapsed');
  await page.screenshot({ path: path.join(dir, `${name}-timeline-30s-p95-elapsed-light.png`), fullPage: true });
  await setMode(page, 'clock');
  await click(page, '#granularityToggle [data-gran="1"]');
  const box = await page.locator('#throughputChart').boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.45);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(dir, `${name}-throughput-2s-tooltip-light.png`), clip: { x: box.x - 20, y: box.y - 60, width: box.width + 40, height: box.height + 80 } });
  }
  await click(page, '.tab-btn[data-tab="summary"]');
  await page.screenshot({ path: path.join(dir, `${name}-summary-2s-p95-light.png`), fullPage: true });
}

// --- the run -------------------------------------------------------------------------------------------
function watch(child) {
  const rec = { times: { spawn: Date.now() }, out: '' };
  child.stdout.on('data', (d) => { rec.out += d; }); child.stderr.on('data', (d) => { rec.out += d; });
  const exitP = new Promise((res) => child.on('exit', (code, signal) => { rec.exitCode = code; rec.signal = signal; rec.times.exit = Date.now(); res(); }));
  Object.defineProperty(rec, 'child', { value: child, enumerable: false });
  Object.defineProperty(rec, 'exitP', { value: exitP, enumerable: false });
  return rec;
}
async function freePorts(from) {
  for (let p = from; p < 46990; p += 11) {
    let ok = true;
    for (let q = p; q <= p + 10 && ok; q++) ok = (await canBind('127.0.0.1', q)) && !(await tcpOpen('127.0.0.1', q, 150));
    if (ok) return p;
  }
  return null;
}
function groovy(home, java, script, args, outFile) {
  const cp = [path.join(home, 'lib', '*'), path.join(home, 'lib', 'ext', '*')].join(path.delimiter);
  const r = spawnSync(java, ['-cp', cp, 'groovy.ui.GroovyMain', script, ...args], { env: { ...process.env, JMETER_HOME: home }, maxBuffer: 1 << 28, encoding: 'utf8', windowsHide: true });
  fs.writeFileSync(outFile, r.stdout || '');
  if (r.status !== 0) fs.writeFileSync(outFile + '.err', r.stderr || '');
  return r.status === 0;
}
async function runSet(env, ds, dir) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(PLAN, path.join(dir, 'plan.jmx'));
  const P = await freePorts(BASE_PORT);
  if (P === null) throw new Error('no eleven free ports from ' + BASE_PORT);
  const props = { 'live.dashboard.port': P, 'live.dashboard.open.browser': 'false', 'live.dashboard.idle.timeout': 10, 'l3c.port': P + 10, ...ds.J };
  const args = ['-Xms128m', '-Xmx512m', '-jar', path.join(env.home, 'bin', 'ApacheJMeter.jar'), '-n', '-t', 'plan.jmx', '-l', 'results.jtl', '-j', 'jmeter.log',
    ...Object.entries(props).map(([k, v]) => `-J${k}=${v}`)];
  const run = { dataSet: Number(dataSet), ports: { dashboard: P, mirror: P + 10 }, props, zones: ds.zones, jar: env.jar, jarSha: env.jarSha, times: {} };
  const jm = watch(spawn(env.java, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
  run.times.spawn = jm.times.spawn;
  const tabs = {};
  try {
    let port = null;
    for (let t0 = Date.now(); Date.now() - t0 < 60000 && jm.times.exit == null && port === null; await sleep(100)) {
      for (let q = P; q < P + 10; q++) if (await tcpOpen('127.0.0.1', q, 150)) { port = q; break; }
    }
    if (port === null) throw new Error('no dashboard answered on ports ' + P + ' to ' + (P + 9));
    run.port = port; run.times.found = Date.now();
    const base = `http://127.0.0.1:${port}/`;
    tabs.A = await openTab(base, ds.zones.A);
    await tabs.A.page.waitForFunction(() => window.S && S.connected, null, { timeout: 15000 });
    await totalOn(tabs.A.page);
    await click(tabs.A.page, '.tab-btn[data-tab="timeline"]');
    const t0 = Date.now(); let ended = null;
    while (Date.now() - t0 < 400000) {
      await pullTab(tabs.A); if (tabs.A2) await pullTab(tabs.A2);
      if (!tabs.A2 && Date.now() - t0 >= ds.midAt) {
        tabs.A2 = await openTab(base, ds.zones.A);
        await tabs.A2.page.waitForFunction(() => window.S && S.connected, null, { timeout: 15000 });
        await totalOn(tabs.A2.page);
      }
      const s = await request('127.0.0.1', port, '/api/status', { timeout: 1000 });
      let j = null; try { j = s && JSON.parse(s.body); } catch { j = null; }
      if (j && j.testRunning === false) { ended = Date.now(); break; }
      if (jm.times.exit != null) break;
      await sleep(1000);
    }
    run.times.ended = ended;
    // The final slots and the testEnded event reach the tabs a moment after /api/status says so.
    await sleep(4000);
    await pullTab(tabs.A); if (tabs.A2) await pullTab(tabs.A2);
    const cu = await catchup('127.0.0.1', port, {});
    fs.writeFileSync(path.join(dir, 'final-catchup.json'), JSON.stringify(cu));
    for (const k of ['A', 'A2']) if (tabs[k]) fs.writeFileSync(path.join(dir, `live-${k}.json`), JSON.stringify({ zone: tabs[k].zone, opened: tabs[k].opened, msgs: tabs[k].msgs, draws: tabs[k].draws, errors: tabs[k].errors }));
    fs.writeFileSync(path.join(dir, 'reads-A.json'), JSON.stringify(await readAll(tabs.A, 'A')));
    tabs.B = await openTab(base, ds.zones.B, { recorder: false });
    await tabs.B.page.waitForFunction(() => window.S && S.connected && S.timestamps.length > 0, null, { timeout: 15000 });
    fs.writeFileSync(path.join(dir, 'reads-B.json'), JSON.stringify(await readAll(tabs.B, 'B')));
    await screenshots(tabs.B, path.join(dir, 'screens'), `data-set-${dataSet}-tab-B`);
  } finally {
    for (const t of Object.values(tabs)) { try { await t.ctx.close(); } catch { /* closed */ } }
    await Promise.race([jm.exitP, sleep(90000)]);
    if (jm.times.exit == null) { run.killedAtLimit = true; jm.child.kill('SIGKILL'); await Promise.race([jm.exitP, sleep(5000)]); }
    run.exitCode = jm.exitCode; run.times.exit = jm.times.exit;
    fs.writeFileSync(path.join(dir, 'jmeter.out'), jm.out);
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(run, null, 1));
  }
  const jtl = path.join(dir, 'results.jtl');
  if (!groovy(env.home, env.java, BUCKETS, [jtl, '', [2000, 6000, 10000, 30000, 60000].join(',')], path.join(dir, 'buckets.json'))) throw new Error('jmeter-buckets.groovy failed (buckets.json.err)');
  if (!groovy(env.home, env.java, AGGREGATE, [jtl], path.join(dir, 'aggregate.json'))) throw new Error('jmeter-aggregate.groovy failed (aggregate.json.err)');
}

// The planted page faults: the run's final catch-up on the mock server, in tab B's zone.
async function readPlanted(dir, fault, zone) {
  let html = null;
  if (fault !== 'none') {
    const pf = PAGE_FAULTS[fault];
    html = fs.readFileSync(PAGE_FILE, 'utf8');
    for (const [from, to] of pf[1]) {
      const n = html.split(from).length - 1;
      if (n !== 1) throw new Error(`planted fault ${fault}: the page holds ${JSON.stringify(from.slice(0, 60))} ${n} times, not once`);
      html = html.replace(from, () => to);
    }
  }
  const { startServer } = pwRequire()(path.join(PROJECT, 'tests', 'playwright', 'setup', 'test-server.js'));
  const server = await startServer(0);
  try {
    const tab = await openTab(`http://127.0.0.1:${server.port}/`, zone, { html, recorder: false });
    await tab.page.waitForFunction(() => window.S && S.connected, null, { timeout: 15000 });
    const cu = JSON.parse(fs.readFileSync(path.join(dir, 'final-catchup.json'), 'utf8'));
    await tab.page.evaluate(async (p) => { await fetch('/test/send-catchup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) }); }, cu);
    await tab.page.waitForFunction(() => window.S && S.timestamps.length > 0 && S.testRunning === false, null, { timeout: 15000 });
    const reads = await readAll(tab, `planted ${fault}`);
    await tab.ctx.close();
    return reads;
  } finally { await server.close(); }
}

// --- judging -------------------------------------------------------------------------------------------
const out = [];
function add(line) { out.push({ type: 'check', suite: 'lid', family: 'L3', scenario: `data set ${dataSet}`, ledgerId: null, runId: null, hub: null, evidence: null, note: '', ...line }); }
const textOf = (v) => (v === undefined ? null : (v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v : JSON.stringify(v)));
function chk(n, where, expected, actual, ok, oracle, extra = {}) {
  add({ checkId: id(n), where, expected: textOf(expected), actual: textOf(actual), status: ok === 'skip' ? 'skip' : ok === null ? 'checker-error' : ok ? 'pass' : 'fail', oracle, ...extra });
}
const ORACLE = "JMeter's calculator per clock period over results.jtl (scripts/lib/jmeter-buckets.groovy), in LID's documented rules";
const DOCS = 'docs/FEATURES.md "Timeline Tab", "Granularity Control", "Time Display", "SLA Display"; docs/Tutorial/03-Timeline-Tab.md';

function judgeReads(reads, ctx) {
  const { ref, start, sla, names } = ctx;
  const W = (v) => `data set ${dataSet}, tab ${reads.label} (${reads.zone})${v ? ', ' + v : ''}`;
  const ev = `run/reads-${reads.label.replace(/\s.*/, '')}.json`;
  const evidence = reads.label.startsWith('planted') ? null : ev;
  const visible = names; // every sampler is visible: no hide pattern matches this plan's names
  for (const v of reads.views) {
    const r = v.read; const at = `${v.tab === 'summary' ? 'Summary' : 'Timeline'}, ${v.gran}${v.metric ? ', ' + METRIC_NAME[v.metric] : ''}, ${v.mode}: ${CHARTS[v.chart]}`;
    const G = (v.g || 1) * SLOT;
    if (r.missing) { chk(v.chart === 'summaryRTChart' ? 63 : 62, W(at), 'the chart drawn', 'no chart', null, ORACLE, { evidence }); continue; }
    // time labels and tooltip headers, in both modes
    const labelId = v.mode === 'clock' ? 80 : 81;
    const badL = r.xLabels.filter((l) => l.text !== timeText(l.v, v.mode, reads.zone, start));
    chk(labelId, W(at + ': X-axis labels'), r.xLabels.length ? `${r.xLabels.length} labels, each ${v.mode === 'clock' ? 'HH:MM:SS in ' + reads.zone : '+HH:MM:SS since the start'} (first ${timeText(r.xLabels[0].v, v.mode, reads.zone, start)})` : 'labels',
      badL.length ? badL.slice(0, 3).map((l) => `${l.text} at ${new Date(l.v).toISOString()}`).join('; ') : `${r.xLabels.length} labels as documented (first ${r.xLabels[0] && r.xLabels[0].text})`,
      r.xLabels.length ? badL.length === 0 : null, DOCS + '; Intl.DateTimeFormat for the zone', { evidence });
    const tipsBad = r.tips.filter((t) => t.none || t.header !== timeText(t.x, v.mode, reads.zone, start));
    chk(76, W(at + ': tooltip time'), r.tips.length ? `${r.tips.length} tooltips headed ${v.mode === 'clock' ? 'HH:MM:SS' : '+HH:MM:SS'} of their point` : 'tooltips',
      tipsBad.length ? tipsBad.map((t) => (t.none ? `no tooltip at point ${t.i}` : `${t.header} for ${new Date(t.x).toISOString()}`)).join('; ') : r.tips.map((t) => t.header).join(', '),
      r.tips.length ? tipsBad.length === 0 : null, DOCS, { evidence });
    if (v.mode !== 'clock') continue;
    // the lines
    const sNames = r.series.map((s) => s.name);
    let wantNames;
    if (v.chart === 'summaryRTChart' || v.chart === 'responseTimeChart') wantNames = [...visible, TOTAL];
    else if (v.chart === 'throughputChart') wantNames = [...visible, TOTAL, 'Active Threads'];
    else if (v.chart === 'errorRateChart') wantNames = [...visible];
    else if (v.chart === 'bytesChart') wantNames = visible.map((n) => `${n} (recv)`);
    else wantNames = visible.flatMap((n) => [`${n} (latency)`, `${n} (connect)`]);
    if (v.chart === 'throughputChart' || v.chart === 'errorRateChart' || v.chart === 'bytesChart' || v.chart === 'connectLatencyChart' || v.metric === 'p95') {
      chk(70, W(at + ': its lines'), [...wantNames].sort().join(' | '), [...sNames].sort().join(' | '), [...wantNames].sort().join('|') === [...sNames].sort().join('|'), DOCS, { evidence });
    }
    for (const s of r.series) {
      const ln = lineOf(v.chart, s.name); if (!ln) continue;
      const n = { rt: v.chart === 'summaryRTChart' ? 63 : 62, rate: 64, threads: 65, error: 66, bytes: 67, latency: 68, connect: 69 }[ln.kind];
      const c = compareLine(ref, v.chart, s, G, v.metric);
      chk(n, W(`${at}, line '${s.name}'`), `${c.points} points, each JMeter's ${ln.kind === 'rt' ? METRIC_NAME[v.metric] : ln.kind} for its ${v.gran === 'Auto' ? '2s' : v.gran} period`,
        c.bad.length ? `${c.bad.length} of ${c.points} differ: ${c.bad.slice(0, 3).join('; ')}` : `${c.compared} values equal JMeter's`, c.compared ? c.bad.length === 0 : null, ORACLE, { evidence });
    }
    // styles, once a chart (2s)
    if (v.g === 1 && (v.metric === 'p95' || !v.metric)) {
      const st = []; const sty = (name) => r.series.find((s) => s.name === name);
      if (v.chart === 'summaryRTChart' || v.chart === 'responseTimeChart' || v.chart === 'throughputChart') { const t = sty(TOTAL); st.push([`${TOTAL} dashed`, t ? t.lineType : 'missing', !!t && t.lineType === 'dashed']); }
      if (v.chart === 'throughputChart') {
        const a = sty('Active Threads');
        st.push(['Active Threads dashed, on the second axis "threads"', a ? `${a.lineType}, axis ${a.yAxisIndex} "${r.yAxes[a.yAxisIndex]}"` : 'missing', !!a && a.lineType === 'dashed' && a.yAxisIndex === 1 && r.yAxes[1] === 'threads']);
      }
      if (v.chart === 'errorRateChart') st.push(['every line filled', r.series.filter((s) => !s.area).map((s) => s.name).join(', ') || 'all filled', r.series.length > 0 && r.series.every((s) => s.area)]);
      if (v.chart === 'connectLatencyChart') for (const n of visible) {
        const l = sty(`${n} (latency)`); const c = sty(`${n} (connect)`);
        st.push([`'${n}': latency solid, connect dashed, thinner, the same colour`, l && c ? `latency ${l.lineType} ${l.width} ${l.color}; connect ${c.lineType} ${c.width} ${c.color}` : 'missing',
          !!l && !!c && l.lineType === 'solid' && c.lineType === 'dashed' && c.width < l.width && c.color === l.color]);
      }
      for (const [e, a, ok] of st) chk(71, W(`${at}: ${e}`), e, a, ok, DOCS, { evidence });
    }
    // SLA lines
    const marks = r.series.flatMap((s) => s.markLine.map((m) => ({ ...m, on: s.name })));
    if (v.chart === 'summaryRTChart' || v.chart === 'responseTimeChart') {
      const wantLine = sla.p95 > 0 && (v.metric === 'p95' || v.metric === 'p99');
      const okLine = wantLine ? marks.length === 1 && marks[0].y === sla.p95 && marks[0].color === '#ef4444' && marks[0].type === 'dashed' : marks.length === 0;
      chk(72, W(at + ': SLA line'), wantLine ? `one red dashed line at ${sla.p95} ms` : 'no SLA line', marks.length ? marks.map((m) => `${m.color} ${m.type} at ${m.y} (on '${m.on}')`).join('; ') : 'no SLA line', okLine, DOCS + ' "SLA Display"', { evidence });
      if (wantLine && marks.length) {
        const inside = r.slaPixels.every((p) => p.px >= r.grid.y - 0.5 && p.px <= r.grid.y + r.grid.h + 0.5) && r.yExtent[1] >= sla.p95;
        chk(74, W(at + ': the SLA line inside the chart'), `the axis reaches ${sla.p95} ms and the line lies inside the plot`, `axis 0 to ${r.yExtent[1]}, the line at pixel ${r.slaPixels.map((p) => Math.round(p.px)).join(',')} (plot ${Math.round(r.grid.y)} to ${Math.round(r.grid.y + r.grid.h)})`, inside, DOCS + ' "SLA Display": the line shows the limit', { evidence });
      }
    }
    if (v.chart === 'errorRateChart') {
      const wantLine = sla.errorRate > 0;
      const okLine = wantLine ? marks.length === 1 && marks[0].y === sla.errorRate && marks[0].color === '#ef4444' && marks[0].type === 'dashed' : marks.length === 0;
      chk(73, W(at + ': SLA line'), wantLine ? `one red dashed line at ${sla.errorRate} %` : 'no SLA line', marks.length ? marks.map((m) => `${m.color} ${m.type} at ${m.y}`).join('; ') : 'no SLA line', okLine, DOCS + ' "SLA Display"', { evidence });
      if (wantLine && marks.length) {
        const inside = r.slaPixels.every((p) => p.px >= r.grid.y - 0.5 && p.px <= r.grid.y + r.grid.h + 0.5) && r.yExtent[1] >= sla.errorRate;
        chk(74, W(at + ': the SLA line inside the chart'), `the axis reaches ${sla.errorRate} % and the line lies inside the plot`, `axis 0 to ${r.yExtent[1]}, the line at pixel ${r.slaPixels.map((p) => Math.round(p.px)).join(',')}`, inside, DOCS + ' "SLA Display"', { evidence });
      }
    }
    // tooltip rows
    const kindOf = (name) => (lineOf(v.chart, name) || {}).kind;
    const badT = []; let rowsSeen = 0; const thr = []; const whole = [];
    for (const t of r.tips) {
      if (t.none) { badT.push(`no tooltip at point ${t.i}`); continue; }
      const expRows = [];
      for (const s of r.series) {
        const ln = lineOf(v.chart, s.name); const pt = s.data.find((p) => p[0] === t.x);
        if (!pt || pt[1] == null) continue;
        const w = want(ref, ln.kind, ln.row, G, t.x, v.metric);
        // The wire carries a value to about 1e-6 of it (132.49999867 for JMeter's 132.5), so a value on a rounding edge
        // may print either way: both are taken.
        const e6 = w === undefined ? 0 : Math.max(1e-6 * Math.abs(w), 1e-9);
        expRows.push({ name: s.name, kind: ln.kind, texts: w === undefined ? [`${pt[1]} (JMeter has no sample)`] : [...new Set([...tipTexts(ln.kind, w), ...tipTexts(ln.kind, w - e6), ...tipTexts(ln.kind, w + e6)])], w });
      }
      if (expRows.length !== t.rows.length) badT.push(`${hms(t.x)}: ${t.rows.length} rows for ${expRows.length} lines`);
      for (const e of expRows) {
        const got = t.rows.find((x) => x.name === e.name);
        if (e.kind === 'threads') { thr.push({ x: t.x, w: e.w, got: got ? got.value : null, texts: e.texts }); continue; }
        rowsSeen++;
        if (!got) badT.push(`${hms(t.x)}: no row '${e.name}'`);
        else if (e.kind === 'rate' && Number.isInteger(e.w) && got.value === e.w.toLocaleString('en-US') + '/s') whole.push(`${hms(t.x)} '${e.name}': ${got.value}, want ${e.texts[0]}`);
        else if (!e.texts.includes(got.value)) badT.push(`${hms(t.x)} '${e.name}': ${got.value}, want ${e.texts.join(' or ')}`);
      }
    }
    chk(77, W(at + ': tooltip rows'), `${rowsSeen} rows at ${r.tips.length} points, each the line's value in its documented format`, badT.length ? `${badT.length} differ: ${badT.slice(0, 3).join('; ')}` : `${rowsSeen} rows as documented`, rowsSeen ? badT.length === 0 : null, ORACLE + ', in the documented formats', { evidence });
    // A whole rate printed without its decimal is the known F-122; kept on its own line so it cannot hide another difference.
    if (whole.length) chk(77, W(at + ': tooltip rows, whole rates'), `${whole.length} whole rates with one decimal ("N.0/s")`, whole.slice(0, 3).join('; '), false, 'docs/Tutorial/02-Summary-Tab.md, 04-Samplers-Tab.md: throughput with one decimal', { evidence });
    if (thr.length) {
      const bad = thr.filter((x) => !x.texts.includes(x.got));
      chk(78, W(at + ': tooltip row Active Threads'), thr.map((x) => x.texts[0]).join(', '), thr.map((x) => x.got).join(', '), bad.length === 0, ORACLE + '; FEATURES "Hover tooltips -- exact values"', { evidence });
    }
    // y labels of the ms axes
    if (v.chart === 'summaryRTChart' || v.chart === 'responseTimeChart' || v.chart === 'connectLatencyChart') {
      const bad = r.yLabels.filter((l) => l.text !== axisMs(l.v));
      chk(87, W(at + ': Y-axis labels'), `${r.yLabels.length} labels in ms / s / m by their own value`, bad.length ? bad.map((l) => `${l.text} for ${l.v}`).join('; ') : r.yLabels.map((l) => l.text).join(' '), r.yLabels.length ? bad.length === 0 : null, 'docs/Tutorial/03-Timeline-Tab.md "Smart Y-Axis Formatting"', { evidence });
    }
    // legend texts, once a chart (2s, P95 or no metric)
    if (v.g === 1 && (v.metric === 'p95' || !v.metric)) {
      const badN = r.series.filter((s) => !r.texts.includes(truncLegendDoc(s.name)) || (s.name.length > 30 && r.texts.includes(s.name)));
      chk(79, W(at + ': legend names'), r.series.map((s) => truncLegendDoc(s.name)).join(' | '), badN.length ? `not drawn as documented: ${badN.map((s) => s.name).join(' | ')}` : 'each drawn as documented', badN.length === 0, 'docs/FEATURES.md "Legend truncation"', { evidence });
    }
  }
  // Auto = 2s
  for (const t of ['summaryRTChart', 'responseTimeChart', 'throughputChart', 'errorRateChart', 'bytesChart', 'connectLatencyChart']) {
    for (const m of (t.endsWith('RTChart') || t === 'responseTimeChart') ? METRICS : [null]) {
      const a = reads.views.find((v) => v.chart === t && v.g === 0 && v.metric === m && v.mode === 'clock');
      const b = reads.views.find((v) => v.chart === t && v.g === 1 && v.metric === m && v.mode === 'clock');
      if (!a || !b || a.read.missing || b.read.missing) continue;
      const pts = reads.state.points;
      const same = JSON.stringify(a.read.series.map((s) => s.data)) === JSON.stringify(b.read.series.map((s) => s.data));
      chk(88, W(`${CHARTS[t]}${m ? ', ' + METRIC_NAME[m] : ''}: Auto with ${pts} points`), pts < 150 ? 'the 2s points' : 'a coarser granularity', same ? 'the 2s points' : 'other points', pts < 150 ? same : null, 'docs/FEATURES.md "Auto mode"', { evidence });
    }
  }
  // the legend probe
  for (const [cid, p] of Object.entries(reads.probes || {})) {
    const has = cid === 'errorRateChart' ? sla.errorRate > 0 : sla.p95 > 0;
    if (!has || p.none) continue;
    chk(75, W(`${CHARTS[cid]}, 2s, P95: line '${p.first}' hidden by its legend entry`), `the SLA line stays drawn (${p.before} red line before)`, p.before > 0 ? `${p.after} red line after, ${p.restored} once shown again` : 'not probed: no SLA line is drawn before (LID-L3-074)', p.before > 0 ? p.after > 0 : 'skip', 'docs/FEATURES.md "Legend toggle -- click legend items to show/hide individual series"; "Chart threshold marklines"', { evidence });
  }
  chk(89, W('page errors'), 'none', reads.errors.length ? reads.errors.slice(0, 3).join(' | ') : 'none', reads.errors.length === 0, 'the page', { evidence });
}

function judgeLive(live, label, ref, ctx) {
  if (!live) return;
  const W = (v) => `data set ${dataSet}, tab ${label} (${live.zone}), live${v ? ', ' + v : ''}`;
  const evidence = `run/live-${label}.json`;
  const firstSeen = new Map(); let compared = 0; const bad = []; const changed = []; let draws = 0;
  for (const d of live.draws) {
    if (!lineOf(d.id, 'x')) continue;
    draws++;
    for (const s of d.series) {
      if (typeof s.name !== 'string') continue; // a partial update names no line
      const ln = lineOf(d.id, s.name);
      for (const [k, v] of s.data) {
        const key = `${d.id}|${s.name}|${d.id.endsWith('RTChart') || d.id === 'responseTimeChart' ? d.metric : ''}|${k}`;
        if (firstSeen.has(key)) { const f = firstSeen.get(key); if (!((f == null && v == null) || (f != null && v != null && near(v, f)))) changed.push(`${d.id} '${s.name}' ${hms(k)}: ${f} then ${v}`); }
        else firstSeen.set(key, v);
        const w = want(ref, ln.kind, ln.row, SLOT, k, d.metric);
        if (w === undefined) { if (v != null && !((ln.kind === 'rate' || ln.kind === 'bytes') && v === 0)) bad.push(`${d.id} '${s.name}' ${hms(k)}: drawn ${v}, JMeter has no sample`); continue; }
        compared++;
        if (v == null || !near(v, w)) bad.push(`${d.id} '${s.name}' ${hms(k)}: drawn ${v}, JMeter ${w}`);
      }
    }
  }
  chk(83, W(`${draws} chart draws`), "every point JMeter's final number for its 2 s period", bad.length ? `${bad.length} of ${compared + bad.length} differ: ${bad.slice(0, 3).join('; ')}` : `${compared} values equal JMeter's`, compared ? bad.length === 0 : null, ORACLE, { evidence });
  chk(84, W(`${draws} chart draws`), 'no point drawn again with another value', changed.length ? `${changed.length} changed: ${changed.slice(0, 3).join('; ')}` : `${firstSeen.size} points, none changed`, firstSeen.size ? changed.length === 0 : null, 'docs/FEATURES.md "Granularity Control": once the period is over it never changes', { evidence });
  // cadence
  const cu = live.msgs.find((m) => m.type === 'catchup');
  const buckets = live.msgs.filter((m) => m.type === 'bucket' && m.ts != null && m.running !== false);
  if (cu && buckets.length) {
    // The first bucket after a catch-up is the slot after the catch-up's last (an empty catch-up: the run's first
    // slot, JMeter's first 2 s period). A slot closes one slot after it ends (docs/TODO.md: slots "stay open for one
    // slot of grace"; "A slot closes one slot after it ends"), and the server sends it at the next tick: so it is due
    // two intervals after its start, and for a tab that opens in the middle of a run at most one interval after the
    // catch-up. 0.5 s is the allowance for the tick and the page.
    const first = buckets.find((b) => b.t >= cu.t);
    const firstOfRun = Math.min(...Object.keys(ref[String(SLOT)].TOTAL || {}).map(Number));
    const wantSlot = cu.last != null ? cu.last + SLOT : firstOfRun;
    const due = Math.max(cu.t, wantSlot + 2 * SLOT) + 500;
    const ok = first ? first.ts === wantSlot && first.t <= due : null;
    chk(85, W(`the catch-up at ${new Date(cu.t).toISOString().slice(11, 23)} (${cu.n} slots${cu.last != null ? ', the last ' + hms(cu.last) : ''})`),
      `the next bucket is slot ${hms(wantSlot)}${cu.last != null ? ' (the next one)' : " (JMeter's first period)"}, by ${new Date(due).toISOString().slice(11, 23)} (its start + 2 intervals + 0.5 s${cu.last != null ? ': within ' + ((due - cu.t) / 1000).toFixed(2) + ' s of the catch-up' : ''})`,
      first ? `slot ${hms(first.ts)} at ${new Date(first.t).toISOString().slice(11, 23)}, ${((first.t - cu.t) / 1000).toFixed(2)} s after the catch-up` : 'no bucket after it', ok, 'docs/Tutorial/08-Live-Features.md: a bucket every update interval (2 s); docs/TODO.md: a slot closes one slot after it ends', { evidence });
    const gaps = []; const slow = [];
    for (let i = 1; i < buckets.length; i++) { const g = buckets[i].t - buckets[i - 1].t; gaps.push(g); if (g < 1500 || g > 2500) slow.push(`${hms(buckets[i].ts)}: ${(g / 1000).toFixed(2)} s`); }
    // drawn within 0.5 s: the first draw of a chart after each bucket
    const late = [];
    for (const b of buckets) {
      const d = live.draws.find((x) => x.t >= b.t);
      if (!d || d.t - b.t > 500) late.push(`${hms(b.ts)}: ${d ? ((d.t - b.t) / 1000).toFixed(2) + ' s' : 'never drawn'}`);
    }
    const sorted = [...gaps].sort((a, b) => a - b);
    chk(86, W(`${buckets.length} buckets`), 'each 2 s (1.5 to 2.5 s) after the one before, drawn within 0.5 s',
      slow.length || late.length ? `${slow.length} gaps off (${slow.slice(0, 3).join('; ')}), ${late.length} drawn late (${late.slice(0, 3).join('; ')})` : `gaps ${(sorted[0] / 1000).toFixed(2)} to ${(sorted[sorted.length - 1] / 1000).toFixed(2)} s, median ${(sorted[sorted.length >> 1] / 1000).toFixed(2)} s; every bucket drawn within 0.5 s`,
      gaps.length ? slow.length === 0 && late.length === 0 : null, 'docs/Tutorial/08-Live-Features.md: a bucket every update interval (2 s)', { evidence });
  } else chk(85, W('cadence'), 'a catch-up and buckets', 'none recorded', null, 'the recorder', { evidence });
  chk(89, W('page errors'), 'none', live.errors.length ? live.errors.slice(0, 3).join(' | ') : 'none', live.errors.length === 0, 'the page', { evidence });
}

function judgeRun(dir, ref, refOwn) {
  const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
  const jtl = parseCsv(fs.readFileSync(path.join(dir, 'results.jtl'), 'utf8'));
  const head = jtl.shift(); const col = (n) => head.indexOf(n);
  const rows = jtl.filter((r) => r.length === head.length).map((r) => ({ ts: Number(r[col('timeStamp')]), label: r[col('label')] }));
  const names = [...new Set(rows.map((r) => r.label))];
  const cu = JSON.parse(fs.readFileSync(path.join(dir, 'final-catchup.json'), 'utf8'));
  const start = plants.includes('start-late') ? Math.min(...rows.map((r) => r.ts)) + 5000 : cu.testStartTime;
  const firstStart = Math.min(...rows.map((r) => r.ts));
  chk(82, `data set ${dataSet}: the test's start`, `between JMeter's start (${new Date(run.times.spawn).toISOString()}) and the first sample's start (${new Date(firstStart).toISOString()})`,
    start ? new Date(start).toISOString() : null, start ? start >= run.times.spawn && start <= firstStart : null, 'the JMeter process start and results.jtl', { evidence: 'run/run.json' });
  // the oracle's own sums against JMeter's whole-run calculator
  const agg = JSON.parse(fs.readFileSync(path.join(dir, 'aggregate.json'), 'utf8'));
  const file = (agg.file && agg.file.samplers) || {};
  for (const span of ['2000', '6000', '10000', '30000', '60000']) {
    const bad = []; let n = 0;
    for (const [label, a] of Object.entries(file)) {
      const ps = Object.values((refOwn[span] || {})[label] || {});
      const cnt = ps.reduce((x, p) => x + p.samples, 0); const err = ps.reduce((x, p) => x + p.errors, 0); const mx = Math.max(...ps.map((p) => p.max));
      n++;
      if (cnt !== a.samples || err !== a.errors || mx !== a.max) bad.push(`${label}: ${cnt}/${err}/${mx} against ${a.samples}/${a.errors}/${a.max}`);
    }
    chk(90, `data set ${dataSet}: the oracle's ${Number(span) / 1000} s periods`, `${n} labels: samples, errors and max add up to JMeter's calculator over the whole file`, bad.length ? bad.join('; ') : `${n} labels add up`, n ? bad.length === 0 : null, 'scripts/perf/jmeter-aggregate.groovy over results.jtl', { evidence: 'run/buckets.json' });
  }
  const maxRt = Math.max(...Object.values((ref[String(SLOT)] || {}).TOTAL || {}).map((p) => p.max));
  return { ref, start, sla: DATA_SETS[dataSet].sla, names, run, maxRt };
}

// The planted fault live-tampered: what a page that drew late, or drew a point again, would have recorded.
function tamper(live) {
  const cu = live.msgs.find((m) => m.type === 'catchup');
  let n = 0; let firstDone = false;
  for (const m of live.msgs) {
    if (m.type !== 'bucket' || m.ts == null) continue;
    n++;
    if (!firstDone && cu && m.t >= cu.t) { m.t += 1000; firstDone = true; } else if (n % 10 === 0) m.t += 1000;
  }
  const seen = new Set();
  for (const d of live.draws) {
    if (!lineOf(d.id, 'x') || !d.series.length || !d.series[0].data.length) continue;
    if (seen.has(d.id)) { const p = d.series[0].data[0]; if (p[1] != null) { p[1] *= 1.1; break; } }
    seen.add(d.id);
  }
  return live;
}
function shifted(ref) {
  const out2 = {};
  for (const [span, rowsBy] of Object.entries(ref)) {
    out2[span] = {};
    for (const [row, ks] of Object.entries(rowsBy)) out2[span][row] = Object.fromEntries(Object.entries(ks).map(([k, v]) => [String(Number(k) + SLOT), v]));
  }
  return out2;
}

async function main() {
  const dir = path.join(outDir, 'run');
  if (!judgeDir) {
    if (dataSet === null) dataSet = '1';
    const env = { home: jmeterHome(), java: javaExe() };
    if (jarArg) env.home = privateHome(env.home, path.resolve(jarArg), path.join(outDir, 'jmeter'), 'l3c');
    const jars = fs.readdirSync(path.join(env.home, 'lib', 'ext')).filter((n) => /^jmeter-live-dashboard-.*\.jar$/.test(n));
    if (jars.length !== 1) { console.error(`l3 charts: ${path.join(env.home, 'lib', 'ext')} holds ${jars.length} jmeter-live-dashboard jars; exactly one is needed`); process.exit(2); }
    env.jar = jars[0]; env.jarSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(env.home, 'lib', 'ext', jars[0]))).digest('hex');
    try { await browser(); } catch (e) { console.error(`l3 charts: no headless Chromium (cd tests/playwright && npm ci && npx playwright install chromium): ${e.message}`); process.exit(2); }
    console.log(`[l3c] data set ${dataSet} on ${env.home} (${env.jar}, sha256 ${env.jarSha.slice(0, 12)})`);
    try { await runSet(env, DATA_SETS[dataSet], dir); } finally { if (browserP) (await browserP).close(); browserP = null; }
  } else {
    if (!fs.existsSync(path.join(dir, 'run.json'))) { console.error(`l3 charts: ${dir}/run.json is missing: --judge needs a folder this script wrote`); process.exit(2); }
    const saved = String(JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8')).dataSet);
    if (dataSet !== null && dataSet !== saved) { console.error(`l3 charts: ${outDir} holds data set ${saved}, not ${dataSet}`); process.exit(2); }
    dataSet = saved;
  }
  const own = JSON.parse(fs.readFileSync(path.join(dir, 'buckets.json'), 'utf8'));
  if (plants.includes('oracle-incomplete')) for (const rowsBy of [own['2000']]) for (const ks of Object.values(rowsBy || {})) { const last = Object.keys(ks).map(Number).sort((a, b) => a - b).pop(); delete ks[String(last)]; }
  const pagePlants = plants.filter((p) => PAGE_FAULTS[p] || p === 'none');
  const ref = plants.includes('oracle-shifted') ? shifted(own) : own;
  const ctx = judgeRun(dir, ref, own);
  let scope = opt('--scope', 'the charts of a real JMeter run') + (dataSet !== '1' ? `, data set ${dataSet}` : '');
  const verdicts = [];
  if (pagePlants.length) {
    for (const p of pagePlants) {
      const before = out.length;
      const reads = await readPlanted(dir, p, DATA_SETS[dataSet].zones.B);
      fs.writeFileSync(path.join(outDir, `reads-planted-${p}.json`), JSON.stringify(reads));
      judgeReads(reads, ctx);
      const lines = out.slice(before);
      lines.forEach((l) => { l.scenario = `data set ${dataSet}, planted ${p}`; const k = knownOf(l); if (k) l.known = k; });
      if (p === 'none') verdicts.push([p, !lines.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error'), 'passes as tab B must']);
      else {
        const wantIds = new Set(PAGE_FAULTS[p][2].map(id));
        const by = [...new Set(lines.filter((l) => wantIds.has(l.checkId) && l.status === 'fail' && !l.known).map((l) => l.checkId))];
        const red = lines.filter((l) => l.status === 'fail' && !l.known).length;
        const needs = PAGE_FAULTS[p][3];
        if (needs && !needs(ctx)) verdicts.push([p, true, `not reached: this data set has nothing it breaks (${red} red lines)`]);
        else verdicts.push([p, by.length > 0, by.length ? `caught by ${by.join(', ')} (${red} red lines)` : `MISSED (${red} red lines elsewhere)`]);
      }
    }
    if (browserP) (await browserP).close();
    scope += ` (planted: ${pagePlants.join(', ')})`;
  } else {
    for (const label of ['A', 'B']) {
      const f = path.join(dir, `reads-${label}.json`);
      if (fs.existsSync(f)) judgeReads(JSON.parse(fs.readFileSync(f, 'utf8')), ctx);
      else chk(89, `data set ${dataSet}, tab ${label}`, 'the tab read', 'no reads', null, 'the run');
    }
    for (const label of ['A', 'A2']) {
      const f = path.join(dir, `live-${label}.json`);
      if (fs.existsSync(f)) judgeLive(plants.includes('live-tampered') ? tamper(JSON.parse(fs.readFileSync(f, 'utf8'))) : JSON.parse(fs.readFileSync(f, 'utf8')), label, ref, ctx);
    }
    for (const l of out) { const k = knownOf(l); if (k) l.known = k; }
    // A known difference the run should show and does not show is gone: take it out of the list.
    for (const k of KNOWN) {
      if (k.expect && !k.expect(ctx)) continue;
      const hit = out.some((l) => l.known === k.known && l.checkId === k.checkId);
      if (plants.includes('known-gone') || !hit) chk(Number(k.checkId.slice(-3)), `data set ${dataSet}: the known difference ${k.known} (${k.why})`, 'shown by this run', plants.includes('known-gone') ? 'planted fault: gone' : 'not shown: gone, take it out of KNOWN', false, 'KNOWN');
    }
    if (plants.includes('known-gone')) scope += ' (planted: known-gone)';
    if (plants.includes('oracle-shifted')) scope += ' (planted: oracle-shifted, JMeter\'s periods one slot later)';
    for (const p of ['oracle-incomplete', 'start-late', 'live-tampered']) if (plants.includes(p)) scope += ` (planted: ${p})`;
  }
  const n = { checks: out.length, passed: 0, failed: 0, skipped: 0, checkerErrors: 0 };
  for (const l of out) { if (l.status === 'pass') n.passed++; else if (l.status === 'fail') n.failed++; else if (l.status === 'skip') n.skipped++; else n.checkerErrors++; }
  const summary = { type: 'summary', suite: 'lid', scope, mission, startedAt, endedAt: new Date().toISOString(), ...n, version };
  // One planted fault names its file; several share one (a name of every fault would pass Windows' 260 characters).
  const name = plants.length === 1 ? `results-planted-${plants[0]}.jsonl` : plants.length ? 'results-planted-page-faults.jsonl' : 'results.jsonl';
  const file = path.join(outDir, name);
  fs.writeFileSync(file, out.map((l) => JSON.stringify(l)).join('\n') + '\n' + JSON.stringify(summary) + '\n');
  const knownN = out.filter((l) => l.known).length;
  console.log(`l3 charts ${scope}: ${n.checks} checks, ${n.passed} passed, ${n.failed} failed${knownN ? ` (${knownN} of them known differences)` : ''}, ${n.skipped} skipped, ${n.checkerErrors} checker errors`);
  if (!plants.length) {
    const byId = {};
    for (const l of out.filter((x) => (x.status === 'fail' && !x.known) || x.status === 'checker-error')) (byId[l.checkId] = byId[l.checkId] || []).push(l);
    for (const [cid, ls] of Object.entries(byId)) { console.log(`  ${cid}: ${ls.length} ${ls[0].status} lines, e.g. ${ls[0].where}: expected ${ls[0].expected}, got ${ls[0].actual}`); }
  }
  console.log(`results: ${file}`);
  if (verdicts.length) {
    for (const [p, ok, what] of verdicts) console.log(`planted ${p}: ${ok ? 'ok' : 'NOT OK'}, ${what}`);
    process.exit(verdicts.every(([, ok]) => ok) ? 0 : 1);
  }
  if (plants.includes('oracle-shifted')) {
    const valueIds = new Set([62, 63, 64, 65, 66, 67, 68, 69, 77, 83].map(id));
    const reached = out.filter((l) => valueIds.has(l.checkId) && l.status !== 'checker-error');
    const missed = reached.filter((l) => l.status === 'pass');
    console.log(`planted oracle-shifted: ${reached.length - missed.length} of ${reached.length} value checks went red${missed.length ? '; still green: ' + missed.slice(0, 5).map((l) => l.where).join(' | ') : ''}`);
    process.exit(missed.length ? 1 : 0);
  }
  const JUDGE_PLANTS = { 'oracle-incomplete': [90], 'start-late': [82], 'live-tampered': [83, 84, 85, 86] };
  const jp = plants.filter((p) => JUDGE_PLANTS[p]);
  if (jp.length) {
    let ok = true;
    for (const p of jp) {
      const ids = JUDGE_PLANTS[p].map(id);
      const red = ids.filter((c) => out.some((l) => l.checkId === c && l.status === 'fail' && !l.known));
      console.log(`planted ${p}: ${red.length === ids.length ? 'ok' : 'NOT OK'}, ${red.length} of ${ids.length} checks red (${red.join(', ') || 'none'})`);
      ok = ok && red.length === ids.length;
    }
    process.exit(ok ? 0 : 1);
  }
  if (plants.includes('known-gone')) {
    // Each known difference this run should show must have turned into a failing line of its own.
    const due = KNOWN.filter((k) => !k.expect || k.expect(ctx));
    const red = due.filter((k) => out.some((l) => l.status === 'fail' && !l.known && l.checkId === k.checkId && l.actual === 'planted fault: gone' && l.where.includes(k.known)));
    console.log(`planted known-gone: ${red.length} of ${due.length} known differences this run shows went red (${KNOWN.length - due.length} not expected here)`);
    process.exit(due.length && red.length === due.length ? 0 : 1);
  }
  process.exit(out.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}
export { readAll, openTab, readChartInPage, compareLine, want };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
// made with love for performance testing
