// The LID suite, family L4, the exported snapshot: every card, cell, chart line, tooltip and label of the file that
// Export Snapshot downloads, held to the page it was exported from, at the moment of export (the master test plan's
// mission M-LID-DISPLAY-03).
//
//   node scripts/suite/l4-snapshot.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--mission <id>]
//        [--version <text>] [--scope <text>] [--judge <dir>] [--plant <fault>[,<fault>...]]
//
// One real JMeter (JMETER_HOME, or apache-jmeter-* in the project; --jar <file> tests that jar in a copy of JMeter's
// bin and lib under <out>/jmeter, as families L3 charts, L7 and L8 do) runs test-plans/suite-l4-snapshot.jmx: real HTTP
// samples against JMeter's own HTTP Mirror Server inside the same JMeter, a parent-sample transaction whose first step
// fails part of the time, a sparse sampler, a second thread group that joins late. The real page the real server
// serves is read in headless Chromium (Playwright from tests/playwright), in the data set's time zone and language:
//   - in the middle of the run, with the page's Pause Updates on (a state that holds still), and
//   - after the run's end, in the data set's page states (the metric, Σ Total, hidden samplers, Clock or Elapsed, the
//     palette, the line width, the granularity, the tab),
// each time: the page is read (the header, the eight cards, the badges, the Errors tab's count, the filter pills, every
// cell of the Samplers table, the Recent Errors table and the page's records past its 50 rows, both error charts, every
// line of the six charts at every metric with its style and SLA line, the axes' names and labels, the legend, the
// tooltip at three points, both CSV files, Copy Summary), then Export Snapshot is clicked, the file is opened from disk
// in a new browser context (no server) and read the same way, through the snapshot's own controls. After the first
// final state the snapshot's controls (palette, line, a pill, None, All, Clock / Elapsed, every column's sort, the
// search) are driven on both and the two compared after each step. Every page error of the snapshot is recorded, on
// load and through every control (the Playwright suite's page-error watch did not see the snapshot views).
// The oracle is the page at the moment of export (docs/Tutorial/09-Export-Snapshot.md: "All cumulative data at the
// time of export"; its lists of what is and is not included). Differences the docs name are not counted: no Σ Total
// pill (so All and None leave Σ Total as exported), the error table's 100 rows against the
// page's 50, every stored point at any Granularity, and the snapshot's "SNAPSHOT" badge and file name prefixes.
//
// Two data sets (--data-set): other threads, run length, failure rate, SLA thresholds, error limit, window, names, zone
// and language (1: America/New_York, en-US, fewer than 50 errors, P95 200 ms and error rate 10 %; 2: Asia/Kolkata,
// de-DE, 150 error records kept, live.dashboard.window.max=60 so the page holds minute points before the window,
// names with markup, quotes and non-ASCII letters, a page set to 6s). The predictions were written before the first
// run (evidence of M-LID-DISPLAY-03).
//
// --judge <dir> judges an earlier run folder again from what it saved, without JMeter or a browser.
// --plant <fault>: the planted faults, on a run folder this script wrote (--judge <dir>):
//   <a fault of PAGE_FAULTS>  the page with one fault in its snapshot code (or, for page-*, in the page), exported
//                             on the Playwright mock server from the run's own final catch-up: its checks must go red;
//   none                      the same with the real page: the control, which must pass;
//   known-gone                every known difference judged as gone: each must fail;
//   page-tampered             the page's reading altered (one card, one cell, one point): the comparisons must fail.
// A check whose failure is a documented difference names it (`known`): it still counts as failed, the exit code
// leaves it out, and a known difference the run should show but does not fails (take it out).
//
// Ports: the dashboard from L4S_BASE_PORT (45400), ten ports and the mirror's, each tried before use. No browser
// window opens (open.browser=false, headless pages); the JMeter this script starts has exited, or is killed, before
// it ends.
//
// Writes <out>/results.jsonl (format F3, suite lid, family L4: one check a line, the summary last), and <out>/run/
// (plan.jmx, ds.properties, results.jtl, jmeter.log, jmeter.out, final-catchup.json, run.json, view-<name>.json with
// both readings, snapshot-<name>.html, the CSV files, screenshots). Exit 0 when every check passed, 1 on a failure or
// a checker error, 2 when an input is unusable.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { jmeterHome, javaExe, privateHome, tcpOpen, canBind, request, catchup } from './l8-settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const PLAN = path.join(PROJECT, 'test-plans', 'suite-l4-snapshot.jmx');
const PAGE_FILE = path.join(PROJECT, 'src', 'main', 'resources', 'dashboard', 'index.html');

// --- arguments -------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const usage = 'usage: node scripts/suite/l4-snapshot.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--plant <fault>[,...]]';
const judgeDir = opt('--judge', null);
const jarArg = opt('--jar', null);
let dataSet = opt('--data-set', null);
const outDir = path.resolve(opt('--out', judgeDir || path.join(PROJECT, 'test-results', 'l4-snapshot', `data-set-${dataSet || 1}`)));
const plants = opt('--plant', null) ? opt('--plant').split(',').map((x) => x.trim()).filter(Boolean) : [];
const mission = opt('--mission', null);
const version = opt('--version', null);
const startedAt = new Date().toISOString();
const BASE_PORT = Number(process.env.L4S_BASE_PORT || 45400);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (dataSet !== null && !['1', '2'].includes(dataSet)) { console.error(usage); process.exit(2); }
if (plants.length && !judgeDir) { console.error('l4 snapshot: --plant needs --judge <a run folder of this script>'); process.exit(2); }

// --- the data sets -----------------------------------------------------------------------------
const METRICS = ['avgResponseTime', 'p50', 'p90', 'p95', 'p99', 'maxResponseTime'];
const METRIC_NAME = { avgResponseTime: 'Average', p50: 'P50', p90: 'P90', p95: 'P95', p99: 'P99', maxResponseTime: 'Max' };
const TOTAL = 'Σ Total';
// A page state: the metric, Σ Total, the samplers shown (null: all; else their names' indexes in knownSamplers),
// Clock or Elapsed, palette, line width (1 to 3), granularity (data-gran), the tab open at export.
const DATA_SETS = {
  1: { J: { 'l4s.threads': 3, 'l4s.ramp': 10, 'l4s.duration': 70, 'l4s.late.threads': 2, 'l4s.late.delay': 20, 'l4s.late.duration': 30,
    'l4s.pace.min': 200, 'l4s.pace.max': 500, 'l4s.fail': 10, 'live.dashboard.sla.default.p95': 200, 'live.dashboard.sla.default.errorRate': 10 },
  zone: 'America/New_York', locale: 'en-US', midAt: 32000,
  views: [
    { name: 'final-default', metric: 'p95', total: false, shown: null, time: 'clock', palette: 'default', line: 2, gran: 0, tab: 'summary', controls: true },
    { name: 'final-total-p99-elapsed', metric: 'p99', total: true, shown: 'all-but-first', time: 'elapsed', palette: 'okabe-ito', line: 3, gran: 0, tab: 'timeline' },
    { name: 'final-total-only', metric: 'avgResponseTime', total: true, shown: [], time: 'clock', palette: 'default', line: 2, gran: 0, tab: 'summary' },
    { name: 'final-one-and-total', metric: 'maxResponseTime', total: true, shown: [1], time: 'clock', palette: 'high-contrast', line: 1, gran: 0, tab: 'timeline' },
  ] },
  2: { J: { 'l4s.threads': 3, 'l4s.ramp': 5, 'l4s.duration': 130, 'l4s.late.threads': 3, 'l4s.late.delay': 50, 'l4s.late.duration': 40,
    'l4s.pace.min': 100, 'l4s.pace.max': 400, 'l4s.fail': 40, 'l4s.search.max': 400, 'l4s.home.max': 90,
    'l4s.checkout': 'Checkout & <b>"Peak"</b> — Ünïcode, over thirty characters', 'l4s.buy': 'Kauf — Ünïcode',
    testPlanName: 'Snapshot & <b>"L4"</b> — Ünïcode', 'live.dashboard.window.max': 60, 'live.dashboard.error.samples.max': 150,
    'live.dashboard.sla.default.p95': 150, 'live.dashboard.sla.default.errorRate': -1 },
  zone: 'Asia/Kolkata', locale: 'de-DE', midAt: 50000,
  views: [
    { name: 'final-default', metric: 'p95', total: false, shown: null, time: 'clock', palette: 'default', line: 2, gran: 0, tab: 'summary', controls: true },
    { name: 'final-6s-total-p90-elapsed', metric: 'p90', total: true, shown: null, time: 'elapsed', palette: 'high-contrast', line: 1, gran: 3, tab: 'timeline' },
    { name: 'final-total-only', metric: 'p99', total: true, shown: [], time: 'elapsed', palette: 'okabe-ito', line: 3, gran: 0, tab: 'timeline' },
    { name: 'final-one-and-total', metric: 'maxResponseTime', total: true, shown: [0], time: 'clock', palette: 'default', line: 2, gran: 0, tab: 'summary' },
  ] },
};

// --- the checks --------------------------------------------------------------------------------
const id = (n) => `LID-L4-${String(n).padStart(3, '0')}`;
export const L4_DEF = {
  [id(1)]: 'the file is named live-dashboard-snapshot_<UTC time of the export>.html (docs/Tutorial/09-Export-Snapshot.md)',
  [id(2)]: "the file's title and heading are the page's test name",
  [id(3)]: "the subtitle: the export's date and time in the browser's language and zone, the state of the run as the page's header names it (from a paused page also since when it was paused), the page's Duration and Total Samples",
  [id(4)]: "the eight cards: each label, value and error mark = the page's",
  [id(5)]: "the SLA and Apdex badges: text and colour = the page's",
  [id(6)]: "the Apdex badge's tooltip (its thresholds) = the page's",
  [id(7)]: "the Errors tab's count = the page's",
  [id(8)]: "the filter pills: every sampler, in the page's order, checked as on the page, in the page's colour (no Σ Total pill, documented)",
  [id(9)]: "the Samplers table's Σ Total row: every cell = the page's",
  [id(10)]: "the Samplers table: every sampler's row, every cell, its indent, tooltip and colour = the page's",
  [id(11)]: "the Samplers table's rows in the page's order",
  [id(12)]: 'sorting by each column, one click and two: the same order as the page after the same clicks',
  [id(13)]: 'the search box: the same rows as the page for the same text',
  [id(14)]: "the snapshot's Export CSV of the samplers = the page's file, cell for cell; named snapshot-samplers_<UTC>.csv",
  [id(15)]: "the snapshot's Export CSV of the errors = the page's first 100 records; named snapshot-errors_<UTC>.csv",
  [id(16)]: "Copy Summary: the same lines as the page's (text and table)",
  [id(17)]: "the Recent Errors table: its first 50 rows = the page's, every cell",
  [id(18)]: "the Recent Errors table past 50: up to 100 rows, each = the page's own record in the page's format",
  [id(19)]: "Errors by Response Code: every slice's name and count = the page's",
  [id(20)]: "Errors by Sampler: every bar's name, count and colour = the page's",
  [id(21)]: "each chart draws the page's lines, by name",
  [id(22)]: "each line's points = the page's, at every metric",
  [id(23)]: "each line's style = the page's: dashed or not, width, colour, axis, fill",
  [id(24)]: "the SLA lines: on the same charts and metrics, at the same value, red and dashed, as on the page",
  [id(25)]: "the X-axis labels = the page's, in Clock and Elapsed",
  [id(26)]: "the Y-axis names = the page's",
  [id(27)]: "the Y-axis labels = the page's",
  [id(28)]: "the legend's texts = the page's (names over 30 characters cut to 27 and '...')",
  [id(29)]: "the tooltip's first line (the point's time) = the page's",
  [id(30)]: "the tooltip's rows: each line's name and value as the page prints them",
  [id(31)]: "the snapshot's controls (palette, line, a pill, None, All, Clock / Elapsed): after each, the charts = the page's in the same state",
  [id(32)]: 'the snapshot raised no page error, on load or through any control',
  [id(33)]: 'the page raised no error while it was read and exported',
  [id(34)]: 'the paused page held still while it was read and exported (the known state)',
  [id(35)]: "a page at another granularity exports every stored point: the snapshot's lines = the page's at 2s (documented)",
  [id(36)]: 'the minute points the page holds before its window are in the snapshot (documented: "1-minute points before that")',
  [id(37)]: 'the run: JMeter ran the plan and exited 0',
  [id(38)]: "the Samplers table: every sampler's SLA badge = the page's (docs/Tutorial/04-Samplers-Tab.md; 09-Export-Snapshot.md does not name it among what is left out)",
};

// Differences already written down: a failing line that matches is marked with its candidate or the docs' entry. Each
// matches only the lines its difference explains (`when`, on what the judge found for that line), so another fault on
// the same check still counts. `expect` says whether the run should show it: a difference that is gone fails (take it
// out of this list). The candidates are of M-LID-DISPLAY-03 (tmp/master-test-plan/candidates/).
const tag = (l) => l._tags || {};
export const KNOWN = [
  { known: 'C-0182', why: "the snapshot's tooltips are ECharts' own: the date and time (Clock or Elapsed alike) and the raw value, no unit, no rounding",
    checkIds: [29, 30], when: (l) => tag(l).tipDefault === true, expect: () => true },
  { known: 'C-0180 (docs/TODO.md:52)', why: 'the snapshot draws Σ Total on Throughput where the page hides it',
    checkIds: [21, 27, 28, 31], when: (l) => tag(l).totalDiff === 'extra' && tag(l).cid === 'throughputChart', expect: (ctx, views) => views.some((v) => !v.view.total) },
  { known: 'C-0181', why: 'with Σ Total on and fewer than two samplers shown, the snapshot draws no Σ Total line, nor the SLA line it carries',
    checkIds: [21, 24, 25, 27, 28, 31], when: (l) => tag(l).totalDiff === 'missing',
    expect: (ctx, views) => views.some((v) => v.view.total && Array.isArray(v.view.shown) && v.view.shown.length < 2) },
  { known: 'C-0183', why: "the snapshot's response time axis is named after the metric ('P95 (ms)', the page: 'Response Time (ms)'), and its ms labels are not whole",
    checkIds: [26, 27], when: (l) => (l.checkId === id(26) ? tag(l).yNameMetric === true : tag(l).fracMs === true && !tag(l).totalDiff), expect: () => true },
  { known: 'C-0184', why: 'a numeric column of the snapshot sorts the other way: largest first on the first click, where the page puts the smallest first',
    checkIds: [12], when: (l) => tag(l).numeric === true && tag(l).reversed === true, expect: (ctx, views) => views.some((v) => v.controls) },
  { known: 'C-0185', why: "the snapshot's Apdex badge has no tooltip (the page's names its thresholds)",
    checkIds: [6], when: (l) => tag(l).titleLost === true, expect: (ctx, views) => views.some((v) => v.page.static.badges.some((b) => /^Apdex/.test(b.text) && b.title)) },
  { known: 'C-0638', why: "the snapshot's Samplers table has no PASS, WARN or FAIL badge on its rows",
    checkIds: [38], when: (l) => tag(l).badgeLost === true, expect: (ctx, views) => views.some((v) => v.page.table.some((r) => r.badge)) },
  { known: 'docs/TODO.md:45', why: "the page's Recent Errors table keeps its Clock times after a switch to Elapsed until the next update (the snapshot writes Elapsed)",
    checkIds: [17], when: (l) => tag(l).errTime === true, expect: (ctx, views) => views.some((v) => v.view.time === 'elapsed' && v.page.errors.rows.length) },
];
function knownOf(line) {
  if (line.status !== 'fail') return null;
  const k = KNOWN.find((x) => x.checkIds.map(id).includes(line.checkId) && (!x.when || x.when(line)));
  return k ? k.known : null;
}

// --- the planted faults (one at a time) ----------------------------------------------------------
// Each: what it breaks, the page's text and its replacement (each must occur once), the checks that should catch it,
// where a data set may not reach it, what the run needs (else, when nothing caught it, the fault is "not reached"),
// and the page state it is read in (the first of the data set's views it picks; the first view else). Most are in the snapshot's own code (inside exportSnapshot's
// template); page-* are in the page itself.
export const PAGE_FAULTS = {
  'snap-file-name': ['the file named dashboard-snapshot_ (no "live-")', [["a.download='live-dashboard-snapshot_'+ts+'.html';", "a.download='dashboard-snapshot_'+ts+'.html';"]], [1]],
  'snap-title': ['the file\'s title without the test name', [['<title>${escH(snap.testName)} — Dashboard Snapshot</title>', '<title>Dashboard Snapshot</title>']], [2]],
  'snap-subtitle-samples-are-errors': ['the subtitle\'s Samples shows the errors', [['Samples: ${fmtN(snap.cumulative&&snap.cumulative.totalSamples!=null?snap.cumulative.totalSamples:0)}', 'Samples: ${fmtN(snap.cumulative&&snap.cumulative.totalErrors!=null?snap.cumulative.totalErrors:0)}']], [3]],
  'snap-status-always-running': ['the subtitle calls every run Running', [['Status when saved: ${snap.status}', 'Status when saved: Running']], [3]],
  'snap-card-p95-is-mean': ['the P95 card shows the mean', [["'<div class=\"summary-card\"><div class=\"card-value\">'+fMs(p95)+'</div>", "'<div class=\"summary-card\"><div class=\"card-value\">'+fMs(tAvg)+'</div>"]], [4]],
  'snap-card-rate-in-its-own-words': ['the Throughput card in other words than the page\'s', [["'+fmtRate(tTP)+'</div>", "'+fN(tTP)+'/s</div>"]], [4]],
  'snap-tooltip-raw-rate': ['the Throughput chart\'s tooltip writes the raw value', [["series.forEach(function(s){s.tooltip={valueFormatter:tipRate}});", ""]], [30]],
  'snap-badges-dropped': ['the SLA badge left out', [['${slaBadge}${apdexBadge}', '${apdexBadge}']], [5]],
  'snap-tab-count-records': ['the Errors tab counts the kept records', [["Errors (${fmtN(snap.cumulative&&snap.cumulative.totalErrors!=null?snap.cumulative.totalErrors:snap.recentErrors.length)})", 'Errors (${fmtN(snap.recentErrors.length)})']], [7]],
  'snap-pill-unchecked': ['every pill starts unchecked', [["samplerChecks+='<div class=\"sampler-pill'+(isChecked?' checked':'')+'\"", "samplerChecks+='<div class=\"sampler-pill'+(false?' checked':'')+'\""]], [8]],
  'snap-total-row-p90-is-p95': ['the Σ Total row\'s P90 shows the P95', [["fCellMs(c.p50)+'</td><td>'+fCellMs(c.p90)+'</td>", "fCellMs(c.p50)+'</td><td>'+fCellMs(c.p95)+'</td>"]], [9]],
  'snap-cell-ms-rounded': ['the table\'s ms cells rounded, not cut', [['function fCellMs(n){return NF_INT.format(Math.trunc(n||0))}\nfunction fKB', 'function fCellMs(n){return NF_INT.format(Math.round(n||0))}\nfunction fKB']], [9, 10]],
  'snap-indent-lost': ['the steps of a transaction not indented', [["var isChild=!!D.hierarchy[n],indent=isChild?'padding-left:24px':'';", "var isChild=!!D.hierarchy[n],indent='';"]], [10]],
  'snap-name-sort-reversed': ['the Sampler column sorts Z to A first', [["return sortAsc?va.localeCompare(vb):vb.localeCompare(va);return sortAsc?va-vb:vb-va});", "return sortAsc?vb.localeCompare(va):va.localeCompare(vb);return sortAsc?va-vb:vb-va});"]], [12]],
  'snap-search-case': ['the search matches case', [["return!filter||n.toLowerCase().indexOf(filter)>=0", "return!filter||n.indexOf(filter)>=0"]], [13], (ctx) => ctx.searchCase],
  'snap-csv-mean-rounded': ['the samplers CSV rounds the mean', [['var s=D.samplerStats[n];rows.push([n,s.samples||0,s.errors||0,(s.errorRate||0).toFixed(2),Math.trunc(s.avgResponseTime||0)', 'var s=D.samplerStats[n];rows.push([n,s.samples||0,s.errors||0,(s.errorRate||0).toFixed(2),Math.round(s.avgResponseTime||0)']], [14]],
  'snap-errors-csv-local-time': ['the errors CSV\'s Time in local time', [["D.recentErrors.forEach(function(e){rows.push([new Date(e.timestamp).toISOString(),", "D.recentErrors.forEach(function(e){rows.push([fT(e.timestamp),"]], [15]],
  'snap-copy-drops-a-card': ['Copy Summary leaves out the last card', [["cards.forEach(function(c){var lbl=c.querySelector('.card-label')", "Array.prototype.slice.call(cards,0,-1).forEach(function(c){var lbl=c.querySelector('.card-label')"]], [16]],
  'snap-error-code-is-message': ['the error table\'s Code shows the message', [["'<td><span class=\"error-code-badge\">'+eH(e.responseCode||'')+'</span>", "'<td><span class=\"error-code-badge\">'+eH(e.responseMessage||'')+'</span>"]], [17, 18]],
  'snap-error-rows-50': ['the error table cut at 50 rows', [['var h=\'\';errs.forEach(function(e){h+=\'<tr><td>\'+fT(e.timestamp)', 'var h=\'\';errs.slice(0,50).forEach(function(e){h+=\'<tr><td>\'+fT(e.timestamp)']], [18], (ctx) => ctx.errorRecords > 50],
  'snap-pie-drops-a-code': ['Errors by Response Code leaves out the first code', [['var pieData=[];for(var k in es.byCode)pieData.push({name:k,value:es.byCode[k]});', 'var pieData=[];for(var k in es.byCode)pieData.push({name:k,value:es.byCode[k]});pieData.shift();']], [19]],
  'snap-bar-plus-one': ['Errors by Sampler one higher', [['sorted.forEach(function(e){bNames.push(e[0]);bVals.push(e[1])});', 'sorted.forEach(function(e){bNames.push(e[0]);bVals.push(e[1]+1)});']], [20]],
  'snap-no-active-threads': ['no Active Threads line on Throughput', [["series.push({name:'Active Threads',type:'line'", "if(0)series.push({name:'Active Threads',type:'line'"]], [21]],
  'snap-bytes-per-1000': ['KB/s as bytes / 1000', [['var kbData=data.map(function(v){return v!=null?v/1024:null});', 'var kbData=data.map(function(v){return v!=null?v/1000:null});']], [22]],
  'snap-p90-draws-p95': ['the P90 lines draw the P95 values', [['var series=[];names.forEach(function(n){var data=D.samplers[n]?.[metric]||[];', "var series=[];names.forEach(function(n){var data=D.samplers[n]?.[metric==='p90'?'p95':metric]||[];"]], [22]],
  'snap-latency-connect-swapped': ['latency and connect swapped', [['var ct=D.samplers[n]?.avgConnectTime||[],lt=D.samplers[n]?.avgLatency||[];', 'var lt=D.samplers[n]?.avgConnectTime||[],ct=D.samplers[n]?.avgLatency||[];']], [22]],
  'snap-total-solid': ['the Σ Total line solid', [["series.push({name:'\\\\u03A3 Total',type:'line',symbol:'none',smooth:true,connectNulls:true,lineStyle:{width:D.lineThickness+1,type:'dashed'},data:ts.map(function(t,j){return[t,totalRaw[j]]})", "series.push({name:'\\\\u03A3 Total',type:'line',symbol:'none',smooth:true,connectNulls:true,lineStyle:{width:D.lineThickness+1,type:'solid'},data:ts.map(function(t,j){return[t,totalRaw[j]]})"]], [23], null, (v) => v.total && (v.shown === null || v.shown === 'all-but-first')],
  'snap-palette-shifted': ['each sampler takes the next palette colour', [['function gc(n,i){return D.customColors[n]||themeColor(COLORS[Math.max(0,i)%COLORS.length],darkMode())}', 'function gc(n,i){return D.customColors[n]||themeColor(COLORS[(i+1)%COLORS.length],darkMode())}']], [8, 23, 31]],
  'snap-sla-at-80-percent': ['the P95 SLA line at 80 % of the threshold', [["series[0].markLine={silent:true,data:[{yAxis:D.slaConfig.p95,", "series[0].markLine={silent:true,data:[{yAxis:D.slaConfig.p95*0.8,"]], [24], (ctx) => ctx.slaP95],
  'snap-elapsed-ahead': ['Elapsed one second ahead', [["function fT(ts){if(D.timeDisplay==='elapsed'&&D.testStartTime){var ms=ts-D.testStartTime;", "function fT(ts){if(D.timeDisplay==='elapsed'&&D.testStartTime){var ms=ts-D.testStartTime+1000;"]], [25, 31]],
  'snap-clock-in-utc': ['Clock in UTC, not the browser\'s zone', [["var d=new Date(ts);return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')+':'+String(d.getSeconds()).padStart(2,'0')}\nfunction fDur", "var d=new Date(ts);return String(d.getUTCHours()).padStart(2,'0')+':'+String(d.getUTCMinutes()).padStart(2,'0')+':'+String(d.getSeconds()).padStart(2,'0')}\nfunction fDur"]], [25, 17]],
  'snap-y-name-rt': ['the response time axis named "ms"', [["var opts=commonOpts((mLabels[metric]||'P95')+' (ms)');opts.series=series;", "var opts=commonOpts('ms');opts.series=series;"]], [26]],
  'snap-legend-cut-20': ['legend names cut at 20 characters', [["function tL(n){return n.length>30?n.substring(0,27)+'...':n}", "function tL(n){return n.length>20?n.substring(0,17)+'...':n}"]], [28], (ctx) => ctx.longNames],
  'snap-line-control-ignored': ['the Line buttons change nothing', [['function setLine(w){D.lineThickness=w;', 'function setLine(w){']], [31]],
  'snap-logs-an-error': ['the snapshot logs an error when its Timeline is drawn', [["list.forEach(function(id){var el=document.getElementById(id);if(!el)return;var c=echarts.init(el);renderChart(c,id)});", "list.forEach(function(id){var el=document.getElementById(id);if(!el)return;var c=echarts.init(el);renderChart(c,id)});if(t==='timeline')console.error('planted fault');"]], [32]],
  'snap-row-badge-always-pass': ['every row of the table marked PASS', [["<div class=\"sampler-name-cell\" style=\"'+indent+'\"><span style=", "<div class=\"sampler-name-cell\" style=\"'+indent+'\"><span class=\"sla-badge-mini sla-badge-pass\">PASS</span><span style="]], [38]],
  'page-logs-an-error': ['the page logs an error when its Samplers tab opens', [["if(tab==='samplers'&&S.samplerTableDirty)renderSamplerTable();", "if(tab==='samplers'){console.error('planted fault');if(S.samplerTableDirty)renderSamplerTable()}"]], [33]],
};

// --- reading a document: the page and the snapshot alike -----------------------------------------
// Runs in the page or in the snapshot (window.S exists only in the page).
function readStaticIn() {
  const txt = (e) => (e ? e.textContent : null);
  const isPage = !!window.S;
  const cards = [...document.querySelectorAll('.summary-card')].map((c) => ({ label: txt(c.querySelector('.card-label')), value: txt(c.querySelector('.card-value')), error: c.classList.contains('card-error') }));
  const badgeEls = isPage ? ['slaBadge', 'apdexBadge'].map((x) => document.getElementById(x)).filter((b) => b && b.style.display !== 'none')
    : [...document.querySelectorAll('.header-right .status-badge')].filter((b) => b.textContent !== 'SNAPSHOT');
  const badges = badgeEls.map((b) => ({ text: b.textContent, cls: b.className, title: b.title || '' }));
  const pills = [...document.querySelectorAll(isPage ? '#samplerFilterList .sampler-pill' : '#samplerFilters .sampler-pill')].map((p) => {
    const nm = p.querySelector('.sampler-name'); const dot = p.querySelector('.sampler-color-dot');
    return { name: nm ? nm.title : null, checked: p.classList.contains('checked'), color: dot ? dot.style.background : null };
  });
  const st = isPage ? { knownSamplers: S.knownSamplers.slice(), visibility: { ...S.samplerVisibility }, records: S.recentErrors.length, ovHead: S.ovHead, points: S.timestamps.length,
    testRunning: S.testRunning, paused: S.paused, metric: S.selectedMetric, timeDisplay: S.timeDisplay, palette: S.currentPalette, line: S.lineThickness, status: txt(document.getElementById('testStatus')), gran: S.granularity,
    slaConfig: S.slaConfig, cumulative: S.cumulative, hierarchy: S.hierarchy, interval: S.updateIntervalMs, testStartTime: S.testStartTime } : null;
  return { title: document.title, h1: txt(document.querySelector('h1')), sub: txt(document.querySelector('.report-subtitle')), cards, badges,
    errTab: txt(document.querySelector('.tab-btn[data-tab="errors"]')), pills, bodyClass: document.body.className, state: st };
}
function readTableIn() {
  return [...document.querySelectorAll('#samplerTableBody tr')].map((tr) => {
    const td = [...tr.children]; const nameEl = tr.querySelector('.sampler-name-text'); const cell = tr.querySelector('.sampler-name-cell');
    const sq = cell ? [...cell.children].find((e) => e.tagName === 'SPAN' && e.style.width === '8px') : null;
    const bd = tr.querySelector('.sla-badge-mini');
    return { name: nameEl ? nameEl.textContent : (td[0] ? td[0].textContent : null), total: tr.classList.contains('total-sampler-row'), indent: cell ? (cell.style.paddingLeft || '') : '',
      title: nameEl ? nameEl.title : '', square: sq ? sq.style.background : null, badge: bd ? `${bd.textContent} (${bd.className.replace('sla-badge-mini', '').trim()})` : null, cells: td.slice(1).map((c) => c.textContent), errCls: td.slice(1).map((c) => c.classList.contains('cell-error')) };
  });
}
function readErrorsIn() {
  const rows = [...document.querySelectorAll('#errorTableBody tr')].map((tr) => [...tr.children].map((c) => c.textContent));
  const chart = (cid) => { const el = document.getElementById(cid); const c = el && window.echarts && echarts.getInstanceByDom(el); return c ? c.getOption() : null; };
  const pie = chart('errorPieChart'); const bar = chart('errorBarChart');
  return { rows, pie: pie ? (pie.series[0].data || []).map((d) => ({ name: d.name, value: d.value })) : null,
    bar: bar ? { names: bar.xAxis[0].data, values: (bar.series[0].data || []).map((d) => (d && typeof d === 'object' ? d.value : d)), colors: (bar.series[0].data || []).map((d) => (d && d.itemStyle ? d.itemStyle.color : null)) } : null };
}
// The page's own records past its 50 rows, in the page's own format: what its table would print for them.
function pageRecordsIn() {
  return S.recentErrors.slice(0, 100).map((e) => [fmtTime(e.timestamp), e.sampler || '', e.responseCode || '', (e.responseMessage || '').substring(0, 60), (e.failureMessage || '').substring(0, 60), (e.requestUrl || '').substring(0, 60)]);
}
// One chart, as drawn: its lines, styles, SLA lines, axes, legend and three tooltips.
function readChartIn({ cid, tips }) {
  const el = document.getElementById(cid);
  const c = el && window.echarts && echarts.getInstanceByDom(el);
  if (!c || !el.getClientRects().length) return { missing: true };
  const opt = c.getOption(); const model = c.getModel();
  const series = (opt.series || []).map((s) => ({ name: s.name, data: (s.data || []).map((p) => [p[0], p[1] == null ? null : p[1]]),
    lineType: (s.lineStyle && s.lineStyle.type) || 'solid', width: s.lineStyle ? s.lineStyle.width : null, color: s.itemStyle ? s.itemStyle.color : null,
    yAxisIndex: s.yAxisIndex || 0, area: !!s.areaStyle,
    markLine: ((s.markLine && s.markLine.data) || []).map((d) => ({ y: d.yAxis, color: d.lineStyle && d.lineStyle.color, type: d.lineStyle && d.lineStyle.type, label: d.label && d.label.formatter })) }));
  const yAxes = (opt.yAxis || []).map((a, i) => ({ name: a.name, labels: model.getComponent('yAxis', i).axis.getViewLabels().map((l) => l.formattedLabel) }));
  const xLabels = model.getComponent('xAxis', 0).axis.getViewLabels().map((l) => ({ v: Number(l.tickValue), text: l.formattedLabel }));
  const lg = (opt.legend || [])[0] || {};
  const legend = series.map((s) => (typeof lg.formatter === 'function' ? lg.formatter(s.name) : s.name));
  const drawn = new Set(c.getZr().storage.getDisplayList(true).filter((e) => e.style && typeof e.style.text === 'string').map((e) => e.style.text));
  const out = { series, yAxes, xLabels, legend, legendDrawn: legend.map((t) => drawn.has(t)) };
  if (tips && series[0] && series[0].data.length) {
    const tipEl = () => [...c.getDom().querySelectorAll('div')].find((d) => d.style && d.style.zIndex === '9999999');
    // at points the first line has a value: at a gap ECharts leaves the tooltip as it was, on the page and the snapshot alike
    const at = series[0].data.map((p, i) => (p[1] == null ? -1 : i)).filter((i) => i >= 0); out.tips = [];
    for (const i of [...new Set([at[0], at[Math.floor(at.length / 2)], at[at.length - 1]])].filter((i) => i !== undefined)) {
      c.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: i });
      const t = tipEl();
      if (!t) { out.tips.push({ i, x: series[0].data[i][0], none: true }); continue; }
      let header = null; const walk = (e) => { if (header !== null) return; if (!e.children.length && e.textContent.trim()) { header = e.textContent; return; } for (const k of e.children) walk(k); };
      walk(t);
      const rows = [...t.querySelectorAll('*')].filter((e) => [...e.children].filter((k) => k.tagName === 'SPAN').length >= 3)
        .map((e) => { const sp = [...e.children].filter((k) => k.tagName === 'SPAN'); return [sp[1].textContent, sp[2].textContent]; });
      out.tips.push({ i, x: series[0].data[i][0], header, rows });
    }
    c.dispatchAction({ type: 'hideTip' });
  }
  return out;
}

// --- the browser --------------------------------------------------------------------------------------
let browserP = null;
const pwRequire = () => createRequire(path.join(PROJECT, 'tests', 'playwright', 'package.json'));
function browser() { if (!browserP) browserP = pwRequire()('playwright').chromium.launch(); return browserP; }
const { countShortTimers, settled } = createRequire(import.meta.url)(path.join(PROJECT, 'tests', 'playwright', 'setup', 'dashboard.js'));
// Copy Summary writes to the clipboard; recorded here instead (headless Chromium gives no clipboard to read back).
const CLIPBOARD = `(() => {
  window.__clip = [];
  const rec = async (items) => { for (const it of items) for (const t of it.types) { const b = await it.getType(t); window.__clip.push({ type: t, text: await b.text() }); } };
  const cb = { write: rec, writeText: async (t) => { window.__clip.push({ type: 'text/plain', text: t }); } };
  try { Object.defineProperty(navigator, 'clipboard', { value: cb, configurable: true }); } catch (e) { /* kept */ }
})()`;

async function openContext(zone, locale) {
  const b = await browser();
  const ctx = await b.newContext({ timezoneId: zone, locale, viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
  await ctx.addInitScript(countShortTimers);
  // Read and screenshot in the Light theme, the page's default: set it, so a stored choice cannot change it.
  await ctx.addInitScript(() => { try { localStorage.setItem('ld_darkMode', 'false'); localStorage.setItem('ld_timeDisplay', 'clock'); } catch { /* no storage */ } });
  await ctx.addInitScript(CLIPBOARD);
  return ctx;
}
function watchErrors(page, sink) {
  page.on('pageerror', (e) => sink.push(`uncaught: ${String(e && e.message || e)}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) sink.push(`console.error: ${m.text()}`); });
}
async function click(page, sel) { await page.click(sel); await settled(page); }
async function clickNth(page, sel, n) { await page.locator(sel).nth(n).click(); await settled(page); }
// A pill is clicked on its name: its middle can be its colour dot (a short name), which opens the colour picker.
async function clickPill(page, sel, n) { await page.locator(sel).nth(n).locator('.sampler-name').click(); await settled(page); }

// The page's state: metric, Σ Total, samplers shown, time, palette, line, granularity, tab.
async function setPage(page, v) {
  await page.waitForSelector('#samplerFilterList .sampler-pill');
  await click(page, `#paletteToggle .filter-toggle-btn:nth-child(${({ default: 1, 'okabe-ito': 2, 'high-contrast': 3 })[v.palette]})`);
  await click(page, `#lineToggle .filter-toggle-btn:nth-child(${v.line})`);
  await click(page, `#granularityToggle [data-gran="${v.gran}"]`);
  await click(page, `#metricToggle [data-metric="${v.metric}"]`);
  const st = await page.evaluate(() => ({ known: S.knownSamplers.slice(), vis: { ...S.samplerVisibility }, time: S.timeDisplay }));
  if (st.time !== v.time) await click(page, '#timeDisplayBtn');
  const want = v.shown === null ? st.known.map(() => true) : v.shown === 'all-but-first' ? st.known.map((_, i) => i !== 0) : st.known.map((_, i) => v.shown.includes(i));
  for (let i = 0; i < st.known.length; i++) if (!!st.vis[st.known[i]] !== want[i]) await clickPill(page, '#samplerFilterList .sampler-pill', i + 1);
  if (!!st.vis[TOTAL] !== v.total) await clickPill(page, '#samplerFilterList .sampler-pill', 0);
  await page.waitForTimeout(250); await settled(page);
  const got = await page.evaluate(() => ({ vis: { ...S.samplerVisibility }, m: S.selectedMetric, t: S.timeDisplay, p: S.currentPalette, l: S.lineThickness, g: S.granularity }));
  const bad = st.known.filter((n, i) => !!got.vis[n] !== want[i]);
  if (bad.length || !!got.vis[TOTAL] !== v.total || got.m !== v.metric || got.t !== v.time || got.p !== v.palette || got.l !== v.line || got.g !== v.gran) {
    throw new Error(`the page's state for ${v.name} was not set: ${JSON.stringify(got)}`);
  }
  await click(page, `.tab-btn[data-tab="${v.tab}"]`);
}
// Reads a document (the page or a snapshot) whole. For the page, the metric loop ends at the view's metric; the
// snapshot's controls are its own (setMetric, swTab).
async function readDoc(page, isPage, viewMetric, dir, tag) {
  const r = { static: await page.evaluate(readStaticIn), charts: {}, downloads: {}, clip: null };
  const metricSel = (m) => (isPage ? `#metricToggle [data-metric="${m}"]` : `#metricToggle button[onclick*="'${m}'"]`);
  const order = [...METRICS.filter((m) => m !== viewMetric), viewMetric];
  const tab = async (t) => { await click(page, `.tab-btn[data-tab="${t}"]`); await page.waitForTimeout(120); await settled(page); };
  await tab('summary');
  for (const m of order) { await click(page, metricSel(m)); r.charts[`summaryRTChart|${m}`] = await page.evaluate(readChartIn, { cid: 'summaryRTChart', tips: true }); }
  await tab('timeline');
  for (const m of order) { await click(page, metricSel(m)); r.charts[`responseTimeChart|${m}`] = await page.evaluate(readChartIn, { cid: 'responseTimeChart', tips: true }); }
  for (const cid of ['throughputChart', 'errorRateChart', 'bytesChart', 'connectLatencyChart']) r.charts[cid] = await page.evaluate(readChartIn, { cid, tips: true });
  await tab('samplers');
  r.table = await page.evaluate(readTableIn);
  await tab('errors');
  r.errors = await page.evaluate(readErrorsIn);
  if (isPage) r.records = await page.evaluate(pageRecordsIn);
  // both CSV files and Copy Summary
  for (const [kind, sel] of [['sampler', isPage ? "button[onclick=\"exportTableCSV('sampler')\"]" : "button[onclick=\"exportCSV('sampler')\"]"], ['error', isPage ? "button[onclick=\"exportTableCSV('error')\"]" : "button[onclick=\"exportCSV('error')\"]"]]) {
    await tab(kind === 'sampler' ? 'samplers' : 'errors');
    const t0 = Date.now();
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click(sel)]);
    const f = path.join(dir, `${tag}-${kind}s.csv`); await dl.saveAs(f);
    r.downloads[kind] = { name: dl.suggestedFilename(), t0, t1: Date.now(), file: path.basename(f), text: fs.readFileSync(f, 'utf8') };
  }
  await tab('samplers');
  await page.evaluate(() => { window.__clip = []; });
  await page.click(isPage ? 'button[onclick="copySummary(this)"]' : 'button[onclick="copySummary()"]');
  await page.waitForFunction(() => window.__clip.length >= 1, null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
  r.clip = await page.evaluate(() => window.__clip.slice());
  return r;
}
async function exportFrom(page, file) {
  const t0 = Date.now();
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('button[onclick="exportSnapshot()"]')]);
  await dl.saveAs(file);
  return { name: dl.suggestedFilename(), t0, t1: Date.now(), bytes: fs.statSync(file).size };
}
async function openSnapshot(file, zone, locale, errors) {
  const ctx = await openContext(zone, locale);
  const page = await ctx.newPage(); watchErrors(page, errors);
  await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
  await page.waitForFunction(() => window.echarts && document.querySelector('#summaryCards .summary-card'), null, { timeout: 15000 });
  await settled(page);
  return { ctx, page };
}
// The texts the browser itself writes for a moment in this zone and language (the snapshot's subtitle).
async function localeTexts(page, t0, t1) {
  return page.evaluate(([a, b]) => { const s = new Set(); for (let t = a - 1000; t <= b + 1000; t += 1000) s.add(new Date(t).toLocaleString()); return [...s]; }, [t0, t1]);
}

// One export: read the page, export, read the snapshot.
async function exportView(page, v, dir, ds, pageErrors) {
  // A page at another granularity is read at 2s: the snapshot draws every stored point (documented), which is what
  // the page draws at 2s. It is set back before the export, so the export is made at the view's granularity.
  if (v.gran > 1) await click(page, '#granularityToggle [data-gran="1"]');
  const p = await readDoc(page, true, v.metric, dir, `${v.name}-page`);
  if (v.gran > 1) await click(page, `#granularityToggle [data-gran="${v.gran}"]`);
  await click(page, `.tab-btn[data-tab="${v.tab}"]`);
  const pageAgain = await page.evaluate(readStaticIn);
  const file = path.join(dir, `snapshot-${v.name}.html`);
  const ex = await exportFrom(page, file);
  const pageAfter = await page.evaluate(readStaticIn);
  const snapErrors = [];
  const snap = await openSnapshot(file, ds.zone, ds.locale, snapErrors);
  const s = await readDoc(snap.page, false, v.metric, dir, `${v.name}-snapshot`);
  s.localeTexts = await localeTexts(snap.page, ex.t0, ex.t1);
  const view = { view: v, export: ex, page: p, pageAgain, pageAfter, snapshot: s, snapErrors, pageErrors: pageErrors.slice() };
  return { view, snap };
}
// The controls of the snapshot, driven on both: each step done on the page and in the snapshot, then both read.
async function drivePair(page, snapPage, known) {
  const steps = [];
  const readBoth = async (label) => {
    const one = async (pg) => { const o = {}; for (const cid of ['responseTimeChart', 'throughputChart', 'errorRateChart', 'bytesChart', 'connectLatencyChart']) o[cid] = await pg.evaluate(readChartIn, { cid, tips: false }); return o; };
    steps.push({ label, page: await one(page), snapshot: await one(snapPage) });
  };
  const both = async (pageSel, snapSel) => { await click(page, pageSel); await click(snapPage, snapSel); await page.waitForTimeout(250); await settled(page); };
  // the snapshot draws every stored point (documented): a page at another granularity is compared at 2s
  if ((await page.evaluate(() => S.granularity)) > 1) await click(page, '#granularityToggle [data-gran="1"]');
  await click(page, '.tab-btn[data-tab="timeline"]'); await click(snapPage, '.tab-btn[data-tab="timeline"]'); await snapPage.waitForTimeout(150); await settled(snapPage);
  await readBoth('Timeline as exported');
  for (const [i, p] of [[2, 'okabe-ito'], [3, 'high-contrast'], [1, 'default']]) { await both(`#paletteToggle .filter-toggle-btn:nth-child(${i})`, `#paletteToggle button[onclick*="'${p}'"]`); await readBoth(`palette ${p}`); }
  for (const w of [1, 3, 2]) { await both(`#lineToggle .filter-toggle-btn:nth-child(${w})`, `#lineToggle button[onclick="setLine(${w})"]`); await readBoth(`line ${w}`); }
  const k = known.length > 1 ? 1 : 0;
  await clickPill(page, '#samplerFilterList .sampler-pill', k + 1); await clickPill(snapPage, '#samplerFilters .sampler-pill', k); await page.waitForTimeout(250); await settled(page);
  await readBoth(`pill of ${known[k]} off`);
  await clickPill(page, '#samplerFilterList .sampler-pill', k + 1); await clickPill(snapPage, '#samplerFilters .sampler-pill', k); await page.waitForTimeout(250); await settled(page);
  await readBoth(`pill of ${known[k]} on`);
  const totalWas = await page.evaluate(() => !!S.samplerVisibility['\u03A3 Total']);
  await both('#filterBar button.filter-link-btn:has-text("None")', '#filterBar button.filter-link-btn:has-text("None")');
  // The page's None and All also set Σ Total; the snapshot has no Σ Total pill (documented), so it keeps the export's.
  if (totalWas !== (await page.evaluate(() => !!S.samplerVisibility['\u03A3 Total']))) { await clickPill(page, '#samplerFilterList .sampler-pill', 0); await page.waitForTimeout(250); await settled(page); }
  await readBoth('None (Σ Total as exported)');
  await both('#filterBar button.filter-link-btn:has-text("All")', '#filterBar button.filter-link-btn:has-text("All")');
  if (totalWas !== (await page.evaluate(() => !!S.samplerVisibility['\u03A3 Total']))) { await clickPill(page, '#samplerFilterList .sampler-pill', 0); await page.waitForTimeout(250); await settled(page); }
  await readBoth('All (Σ Total as exported)');
  await both('#timeDisplayBtn', '#timeBtn'); await readBoth('time toggled');
  await both('#timeDisplayBtn', '#timeBtn'); await readBoth('time toggled back');
  // the sort, every column, one click and two; then the search
  await click(page, '.tab-btn[data-tab="samplers"]'); await click(snapPage, '.tab-btn[data-tab="samplers"]');
  const names = async (pg) => pg.evaluate(() => [...document.querySelectorAll('#samplerTableBody tr:not(.total-sampler-row) .sampler-name-text')].map((e) => e.textContent));
  const heads = await page.evaluate(() => [...document.querySelectorAll('#samplerTable thead th')].map((th) => th.textContent));
  const sorts = [];
  for (let i = 0; i < heads.length; i++) {
    for (const n of [1, 2]) {
      await clickNth(page, '#samplerTable thead th', i); await clickNth(snapPage, '#samplerTable thead th', i);
      sorts.push({ column: heads[i], clicks: n, page: await names(page), snapshot: await names(snapPage) });
    }
  }
  await clickNth(page, '#samplerTable thead th', 0); await clickNth(snapPage, '#samplerTable thead th', 0);
  const searches = [];
  for (const q of ['o', 'LOGIN', 'zz']) {
    await page.fill('#samplerSearch', q); await snapPage.fill('#samplerSearch', q); await settled(page); await settled(snapPage);
    searches.push({ text: q, page: await names(page), snapshot: await names(snapPage) });
  }
  await page.fill('#samplerSearch', ''); await snapPage.fill('#samplerSearch', '');
  return { steps, sorts, searches };
}
async function screenshots(page, snapPage, dir, tag) {
  fs.mkdirSync(dir, { recursive: true });
  for (const t of ['summary', 'timeline']) {
    await click(page, `.tab-btn[data-tab="${t}"]`); await click(snapPage, `.tab-btn[data-tab="${t}"]`); await snapPage.waitForTimeout(200);
    await page.screenshot({ path: path.join(dir, `${tag}-page-${t}-light.png`), fullPage: t === 'summary' });
    await snapPage.screenshot({ path: path.join(dir, `${tag}-snapshot-${t}-light.png`), fullPage: t === 'summary' });
  }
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
  // the same span above any base: a fixed ceiling of 46990 left no port to try from a base above it (L4S_BASE_PORT=48670)
  for (let p = from; p < from + 1590; p += 11) {
    let ok = true;
    for (let q = p; q <= p + 10 && ok; q++) ok = (await canBind('127.0.0.1', q)) && !(await tcpOpen('127.0.0.1', q, 150));
    if (ok) return p;
  }
  return null;
}
// java.util.Properties text: \uXXXX for every character outside ASCII, so the names survive any console code page.
const propText = (o) => Object.entries(o).map(([k, v]) => `${k}=${String(v).replace(/\\/g, '\\\\').replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))}`).join('\n') + '\n';

async function runSet(env, ds, dir) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(PLAN, path.join(dir, 'plan.jmx'));
  const P = await freePorts(BASE_PORT);
  if (P === null) throw new Error('no eleven free ports from ' + BASE_PORT);
  const props = { 'live.dashboard.port': P, 'live.dashboard.open.browser': 'false', 'live.dashboard.idle.timeout': 10, 'l4s.port': P + 10, ...ds.J };
  fs.writeFileSync(path.join(dir, 'ds.properties'), propText(props));
  const args = ['-Xms128m', '-Xmx512m', '-jar', path.join(env.home, 'bin', 'ApacheJMeter.jar'), '-n', '-t', 'plan.jmx', '-l', 'results.jtl', '-j', 'jmeter.log', '-q', 'ds.properties'];
  const run = { dataSet: Number(dataSet), ports: { dashboard: P, mirror: P + 10 }, props, zone: ds.zone, locale: ds.locale, jar: env.jar, jarSha: env.jarSha, times: {}, views: [] };
  const jm = watch(spawn(env.java, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
  run.times.spawn = jm.times.spawn;
  const opened = [];
  try {
    let port = null;
    for (let t0 = Date.now(); Date.now() - t0 < 60000 && jm.times.exit == null && port === null; await sleep(100)) {
      for (let q = P; q < P + 10; q++) if (await tcpOpen('127.0.0.1', q, 150)) { port = q; break; }
    }
    if (port === null) throw new Error('no dashboard answered on ports ' + P + ' to ' + (P + 9));
    run.port = port; run.times.found = Date.now();
    const ctx = await openContext(ds.zone, ds.locale); opened.push(ctx);
    const page = await ctx.newPage(); const pageErrors = []; watchErrors(page, pageErrors);
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.S && S.connected, null, { timeout: 15000 });
    // Mid-run: Pause Updates holds the page still; read, export, read again, then resume.
    await page.waitForFunction(() => S.timestamps.length > 0, null, { timeout: 60000 });
    const t0 = Date.now(); while (Date.now() - t0 < ds.midAt) await sleep(500);
    const beforePause = Date.now(); await click(page, '#btnPause'); const pausedBetween = [beforePause, Date.now()];
    await page.waitForTimeout(300);
    const mv = { name: 'mid-run-paused', metric: 'p95', tab: 'summary', pausedBetween };
    const mid = await exportView(page, mv, dir, ds, pageErrors);
    mid.view.pageFinal = await page.evaluate(readStaticIn);
    fs.writeFileSync(path.join(dir, `view-${mv.name}.json`), JSON.stringify(mid.view)); run.views.push(mv.name);
    await mid.snap.ctx.close();
    await click(page, '#btnPause');
    let ended = null;
    for (let t1 = Date.now(); Date.now() - t1 < 400000; await sleep(1000)) {
      const s = await request('127.0.0.1', port, '/api/status', { timeout: 1000 });
      let j = null; try { j = s && JSON.parse(s.body); } catch { j = null; }
      if (j && j.testRunning === false) { ended = Date.now(); break; }
      if (jm.times.exit != null) break;
    }
    run.times.ended = ended;
    await sleep(4000); // the final slots and the testEnded event reach the tab a moment after /api/status says so
    await page.waitForFunction(() => S.testRunning === false, null, { timeout: 15000 });
    fs.writeFileSync(path.join(dir, 'final-catchup.json'), JSON.stringify(await catchup('127.0.0.1', port, {})));
    for (const v of ds.views) {
      await setPage(page, v);
      const ev = await exportView(page, v, dir, ds, pageErrors);
      if (v.controls) {
        ev.view.controls = await drivePair(page, ev.snap.page, ev.view.page.static.state.knownSamplers);
        await screenshots(page, ev.snap.page, path.join(dir, 'screens'), `data-set-${dataSet}-${v.name}`);
      }
      ev.view.pageErrors = pageErrors.slice();
      fs.writeFileSync(path.join(dir, `view-${v.name}.json`), JSON.stringify(ev.view)); run.views.push(v.name);
      await ev.snap.ctx.close();
    }
  } finally {
    for (const c of opened) { try { await c.close(); } catch { /* closed */ } }
    await Promise.race([jm.exitP, sleep(90000)]);
    if (jm.times.exit == null) { run.killedAtLimit = true; jm.child.kill('SIGKILL'); await Promise.race([jm.exitP, sleep(5000)]); }
    run.exitCode = jm.exitCode; run.times.exit = jm.times.exit;
    fs.writeFileSync(path.join(dir, 'jmeter.out'), jm.out);
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(run, null, 1));
  }
}

// The planted faults: the run's final catch-up on the mock server, the first final view's state, one export.
async function readPlanted(dir, fault, ds) {
  let html = null;
  if (fault !== 'none') {
    const pf = PAGE_FAULTS[fault];
    html = fs.readFileSync(PAGE_FILE, 'utf8').replace(/\r\n/g, '\n'); // a Windows checkout may hold CRLF
    for (const [from, to] of pf[1]) {
      const n = html.split(from).length - 1;
      if (n !== 1) throw new Error(`planted fault ${fault}: the page holds ${JSON.stringify(from.slice(0, 70))} ${n} times, not once`);
      html = html.replace(from, () => to);
    }
  }
  const { startServer } = pwRequire()(path.join(PROJECT, 'tests', 'playwright', 'setup', 'test-server.js'));
  const server = await startServer(0);
  const pdir = path.join(outDir, 'planted', fault); fs.rmSync(pdir, { recursive: true, force: true }); fs.mkdirSync(pdir, { recursive: true });
  try {
    const ctx = await openContext(ds.zone, ds.locale);
    const page = await ctx.newPage(); const pageErrors = []; watchErrors(page, pageErrors);
    const base = `http://127.0.0.1:${server.port}/`;
    if (html) await page.route(base, (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.S && S.connected, null, { timeout: 15000 });
    const cu = JSON.parse(fs.readFileSync(path.join(dir, 'final-catchup.json'), 'utf8'));
    await page.evaluate(async (p) => { await fetch('/test/send-catchup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) }); }, cu);
    await page.waitForFunction(() => window.S && S.timestamps.length > 0 && S.testRunning === false, null, { timeout: 15000 });
    await page.waitForTimeout(300);
    const v = (fault !== 'none' && PAGE_FAULTS[fault][4] && ds.views.find(PAGE_FAULTS[fault][4])) || ds.views[0];
    await setPage(page, v);
    const ev = await exportView(page, v, pdir, ds, pageErrors);
    ev.view.controls = await drivePair(page, ev.snap.page, ev.view.page.static.state.knownSamplers);
    ev.view.pageErrors = pageErrors.slice();
    await ev.snap.ctx.close(); await ctx.close();
    return ev.view;
  } finally { await server.close(); }
}

// --- judging -------------------------------------------------------------------------------------------
const out = [];
function add(line) { out.push({ type: 'check', suite: 'lid', family: 'L4', scenario: `data set ${dataSet}`, ledgerId: null, runId: null, hub: null, evidence: null, note: '', ...line }); }
const textOf = (v) => (v === undefined ? null : (v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v : JSON.stringify(v)));
function chk(n, where, expected, actual, ok, extra = {}) {
  add({ checkId: id(n), where, expected: textOf(expected), actual: textOf(actual), status: ok === 'skip' ? 'skip' : ok === null ? 'checker-error' : ok ? 'pass' : 'fail', oracle: 'the page at the moment of export', ...extra });
}
const DOCS = 'docs/Tutorial/09-Export-Snapshot.md';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const near = (a, b) => (a == null && b == null) || (a != null && b != null && Math.abs(a - b) <= Math.max(1e-9 * Math.abs(b), 1e-9));
const hms = (t) => new Date(t).toISOString().slice(11, 19);
// "2026-12-21 13:29:18" in a zone: what ECharts' default tooltip writes for a time axis point
function localDateTime(t, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}
// A value as the page prints it ("1,234 ms", "1.2 s", "2.50%", "1.23 KB/sec") as a number and the half step it was rounded
// to; the snapshot's raw value must fall within it. A rate ("16.7/sec") is none: the snapshot writes it in the page's words.
function pageValue(text) {
  const m = /^(-?[\d,]*\.?\d+)\s*(min|ms|s|%|KB\/s)?(?!\S)/.exec(String(text).trim());
  if (!m) return null;
  const num = Number(m[1].replace(/,/g, '')); const dec = (m[1].split('.')[1] || '').length;
  const f = m[2] === 'min' ? 60000 : m[2] === 's' ? 1000 : 1;
  return { v: num * f, tol: 0.5 * Math.pow(10, -dec) * f + 1e-9 };
}
function tipValuesAgree(pageRows, snapRows, totalDiff) {
  const drop = (rows, extra) => rows.filter((r) => !(extra && r[0] === TOTAL));
  // ECharts' own tooltip also lists a line with no point there, as "-"; the page leaves it out
  const pr = drop(pageRows || [], totalDiff === 'missing'); const sr = drop(snapRows || [], totalDiff === 'extra').filter((r) => r[1] !== '-');
  if (pr.length !== sr.length) return false;
  return pr.every((r, i) => { if (sr[i][0] === r[0] && sr[i][1] === r[1]) return true; const pv = pageValue(r[1]); const sv = Number(String(sr[i][1]).replace(/,/g, '')); return sr[i][0] === r[0] && pv && !isNaN(sv) && Math.abs(sv - pv.v) <= pv.tol; });
}
const short = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return s && s.length > 240 ? s.slice(0, 237) + '...' : s; };
const CHART_NAME = { summaryRTChart: "the Summary tab's Response Time chart", responseTimeChart: 'Response Time Over Time', throughputChart: 'Throughput Over Time',
  errorRateChart: 'Error Rate Over Time', bytesChart: 'Bytes Throughput Over Time', connectLatencyChart: 'Connect Time & Latency Over Time' };
const utcStamp = (t) => new Date(t).toISOString().replace(/[:.]/g, '-').substring(0, 19);
const stampsIn = (t0, t1) => { const s = new Set(); for (let t = t0 - 1000; t <= t1 + 1000; t += 1000) s.add(utcStamp(t)); return s; };

// The lines of one chart, page against snapshot.
function compareChart(W, ev, chartKey, p, s, ctx, metric) {
  const [cid] = chartKey.split('|');
  const at = `${CHART_NAME[cid]}${metric ? ', ' + METRIC_NAME[metric] : ''}`;
  if (!p || p.missing || !s || s.missing) { chk(21, W(at), 'the chart drawn on both', `page ${p && !p.missing ? 'drawn' : 'missing'}, snapshot ${s && !s.missing ? 'drawn' : 'missing'}`, null, { evidence: ev }); return; }
  const pn = p.series.map((x) => x.name); const sn = s.series.map((x) => x.name);
  // the known differences of Σ Total only where it is the whole difference in the lines drawn
  const onlyTotal = same(pn.filter((n) => n !== TOTAL), sn.filter((n) => n !== TOTAL));
  const totalDiff = !onlyTotal ? null : pn.includes(TOTAL) && !sn.includes(TOTAL) ? 'missing' : !pn.includes(TOTAL) && sn.includes(TOTAL) ? 'extra' : null;
  const T = (more) => ({ evidence: ev, _tags: { cid, totalDiff, ...more } });
  // C-0183: the response time axis named after the metric; ms labels with extra steps between the page's whole ms
  const yNameMetric = (cid === 'summaryRTChart' || cid === 'responseTimeChart') && p.yAxes[0] && p.yAxes[0].name === 'Response Time (ms)' && s.yAxes[0] && /^(Average|P50|P90|P95|P99|Max) \(ms\)$/.test(s.yAxes[0].name);
  const fracMs = p.yAxes.length === s.yAxes.length && p.yAxes.some((a, i) => !same(a.labels, s.yAxes[i].labels)) && p.yAxes.every((a, i) => {
    const sl = s.yAxes[i].labels; const extra = sl.filter((x) => !a.labels.includes(x));
    return a.labels.every((x) => sl.includes(x)) && extra.every((x) => /^\d+\.\d+ms$/.test(x));
  });
  chk(21, W(at + ': its lines'), pn.join(' | ') || '(none)', sn.join(' | ') || '(none)', same(pn, sn), T());
  const byName = (arr, n) => arr.find((x) => x.name === n);
  for (const ps of p.series) {
    const ss = byName(s.series, ps.name); if (!ss) continue;
    const bad = []; const len = Math.max(ps.data.length, ss.data.length);
    for (let i = 0; i < len; i++) {
      const a = ps.data[i]; const b = ss.data[i];
      if (!a || !b || a[0] !== b[0] || !near(b[1], a[1])) bad.push(`${a ? hms(a[0]) : '-'}: page ${a ? a[1] : 'no point'}, snapshot ${b ? (b[0] !== (a && a[0]) ? hms(b[0]) + ' ' : '') + b[1] : 'no point'}`);
    }
    chk(22, W(`${at}, line '${ps.name}'`), `${ps.data.length} points as the page draws them`, bad.length ? `${bad.length} of ${len} differ: ${bad.slice(0, 3).join('; ')}` : `${ss.data.length} points equal`, ps.data.length ? bad.length === 0 : null, { evidence: ev });
    if (!metric || metric === ctx.viewMetric) {
      const st = (x) => ({ dashed: x.lineType, width: x.width, color: x.color, axis: x.yAxisIndex, fill: x.area });
      chk(23, W(`${at}, line '${ps.name}': style`), st(ps), st(ss), same(st(ps), st(ss)), { evidence: ev });
    }
  }
  const sla = (arr) => arr.map((x) => (x.markLine.length ? `${x.name}: ${x.markLine.map((m) => `${m.y} ${m.color} ${m.type} ${m.label}`).join(', ')}` : null)).filter(Boolean);
  if (cid !== 'throughputChart' && cid !== 'bytesChart' && cid !== 'connectLatencyChart') chk(24, W(at + ': SLA line'), sla(p.series).join('; ') || 'none', sla(s.series).join('; ') || 'none', same(sla(p.series), sla(s.series)), T());
  if (!metric || metric === ctx.viewMetric) {
    const xl = (r) => r.xLabels.map((l) => l.text);
    chk(25, W(at + ': X-axis labels'), short(xl(p).join(' ')), short(xl(s).join(' ')), p.xLabels.length ? same(p.xLabels, s.xLabels) : null, T());
    chk(26, W(at + ': Y-axis names'), p.yAxes.map((a) => a.name).join(' | '), s.yAxes.map((a) => a.name).join(' | '), same(p.yAxes.map((a) => a.name), s.yAxes.map((a) => a.name)), T({ yNameMetric }));
    chk(27, W(at + ': Y-axis labels'), p.yAxes.map((a) => a.labels.join(' ')).join(' | '), s.yAxes.map((a) => a.labels.join(' ')).join(' | '), same(p.yAxes.map((a) => a.labels), s.yAxes.map((a) => a.labels)), T({ fracMs }));
    const lgP = p.legend.filter((_, i) => p.legendDrawn[i]); const lgS = s.legend.filter((_, i) => s.legendDrawn[i]);
    chk(28, W(at + ': legend'), lgP.join(' | '), lgS.join(' | '), same(lgP, lgS), T());
  }
  if (p.tips && s.tips) {
    for (let i = 0; i < p.tips.length; i++) {
      const a = p.tips[i]; const b = s.tips[i] || { none: true };
      const where = `${at}: tooltip at point ${a.i} (${hms(a.x)})`;
      // ECharts' own tooltip writes the point's date and time in the browser's zone, whatever Clock or Elapsed says
      const echartsHeader = ctx.zone ? localDateTime(a.x, ctx.zone) : null;
      chk(29, W(where + ', first line'), a.none ? 'no tooltip' : a.header, b.none ? 'no tooltip' : b.header, !a.none && !b.none ? a.header === b.header : null,
        T({ tipDefault: !b.none && b.header === echartsHeader }));
      const rows = (t) => (t.rows || []).map((r) => r.join(': '));
      // the rows agree as numbers: the snapshot's raw value, rounded as the page prints it, is the page's
      const agree = !a.none && !b.none && tipValuesAgree(a.rows, b.rows, totalDiff);
      chk(30, W(where + ', rows'), short(rows(a).join(' | ')), short(rows(b).join(' | ')), !a.none && !b.none ? same(a.rows, b.rows) : null, T({ tipDefault: agree }));
    }
  }
}
function judgeView(view, ctxBase) {
  const v = view.view; const p = view.page; const s = view.snapshot;
  const ev = `run/view-${v.name}.json`;
  const W = (x) => `data set ${dataSet}, ${v.name}${x ? ': ' + x : ''}`;
  const ctx = { ...ctxBase, viewMetric: v.metric };
  const ps = p.static; const ss = s.static;
  // 1 the file name
  const m = /^live-dashboard-snapshot_(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)\.html$/.exec(view.export.name);
  chk(1, W('the file name'), `live-dashboard-snapshot_<one of ${[...stampsIn(view.export.t0, view.export.t1)].slice(0, 2).join(', ')}...>.html`, view.export.name, !!m && stampsIn(view.export.t0, view.export.t1).has(m[1]), { evidence: ev });
  // 2 title and heading
  chk(2, W("the file's title and heading"), `${ps.h1} — Dashboard Snapshot | ${ps.h1}`, `${ss.title} | ${ss.h1}`, ss.title === `${ps.h1} — Dashboard Snapshot` && ss.h1 === ps.h1, { evidence: ev });
  // 3 the subtitle
  const sm = /^Snapshot: (.*) \| Status when saved: ([^|]+) \| Duration: (\S+) \| Samples: (\S+)$/.exec(ss.sub || '');
  const header = (ps.state.status || '').split(',')[0]; // the header adds the time to "Connection lost"
  // A paused page's file says since when: the time of the click, which lies between the moments before and after it.
  const states = v.pausedBetween ? [] : [header];
  if (v.pausedBetween) for (let t = v.pausedBetween[0]; t < v.pausedBetween[1] + 1000; t += 1000) states.push(`${header}, updates paused since ${localDateTime(Math.min(t, v.pausedBetween[1]), ctxBase.zone).slice(11)}, not the final numbers`);
  const state = sm && states.includes(sm[2]) ? sm[2] : states[0];
  const card = (r, label) => { const c = r.cards.find((x) => x.label === label); return c ? c.value : null; };
  chk(3, W('the subtitle'), `Snapshot: <${s.localeTexts[0]}, as the browser writes the export's moment> | Status when saved: ${state} | Duration: ${card(ps, 'Duration')} | Samples: ${card(ps, 'Total Samples')}`, ss.sub,
    !!sm && s.localeTexts.includes(sm[1]) && sm[2] === state && sm[3] === card(ps, 'Duration') && sm[4] === card(ps, 'Total Samples'), { evidence: ev });
  // 4 the cards
  for (let i = 0; i < Math.max(ps.cards.length, ss.cards.length); i++) {
    const a = ps.cards[i] || {}; const b = ss.cards[i] || {};
    chk(4, W(`card ${i + 1} '${a.label}'`), `${a.label}: ${a.value}${a.error ? ' (marked)' : ''}`, `${b.label}: ${b.value}${b.error ? ' (marked)' : ''}`, a.label === b.label && a.value === b.value && a.error === b.error, { evidence: ev });
  }
  // 5, 6 the badges
  const bt = (r) => r.badges.map((b) => `${b.text} [${b.cls}]`).join(' | ') || 'none';
  chk(5, W('the badges'), bt(ps), bt(ss), same(ps.badges.map((b) => [b.text, b.cls]), ss.badges.map((b) => [b.text, b.cls])), { evidence: ev });
  const ap = (r) => (r.badges.find((b) => /^Apdex/.test(b.text)) || {}).title;
  const apP = ap(ps);
  chk(6, W("the Apdex badge's tooltip"), apP == null ? 'no Apdex badge' : apP || '(none)', ap(ss) == null ? 'no Apdex badge' : ap(ss) || '(none)', apP == null ? 'skip' : apP === ap(ss),
    { evidence: ev, note: apP == null ? 'the page shows no Apdex badge' : '', _tags: { titleLost: !!apP && ap(ss) === '' } });
  // 7 the Errors tab
  chk(7, W("the Errors tab's label"), ps.errTab, ss.errTab, ps.errTab.replace(/\s+/g, ' ').trim() === ss.errTab.replace(/\s+/g, ' ').trim(), { evidence: ev });
  // 8 the pills
  const pp = ps.pills.filter((x) => x.name !== TOTAL);
  chk(8, W('the filter pills'), pp.map((x) => `${x.name}${x.checked ? '' : ' (off)'} ${x.color}`).join(' | '), ss.pills.map((x) => `${x.name}${x.checked ? '' : ' (off)'} ${x.color}`).join(' | '), same(pp, ss.pills), { evidence: ev });
  // 9-11 the table
  const pt = p.table.find((r) => r.total); const st = s.table.find((r) => r.total);
  chk(9, W('the Σ Total row'), pt ? pt.cells.join(' | ') : 'no row', st ? st.cells.join(' | ') : 'no row', !!pt && !!st && same(pt.cells, st.cells) && same(pt.errCls, st.errCls), { evidence: ev });
  const rows = (t) => t.filter((r) => !r.total);
  for (const a of rows(p.table)) {
    const b = rows(s.table).find((r) => r.name === a.name);
    const txt = (r) => (r ? `${r.cells.join(' | ')}; indent ${r.indent || 'none'}; ${r.square}; "${r.title}"` : 'no row');
    chk(10, W(`the row '${a.name}'`), txt(a), txt(b), !!b && same(a.cells, b.cells) && same(a.errCls, b.errCls) && a.indent === b.indent && a.square === b.square && a.title === b.title, { evidence: ev });
    // 38 the row's SLA badge; a run folder read before this check was there has none to compare
    if (a.badge !== undefined) chk(38, W(`the SLA badge of '${a.name}'`), a.badge || 'none', b ? b.badge || 'none' : 'no row', !!b && a.badge === b.badge, { evidence: ev, _tags: { badgeLost: !!b && !!a.badge && !b.badge } });
  }
  for (const b of rows(s.table)) if (!rows(p.table).some((a) => a.name === b.name)) chk(10, W(`the row '${b.name}'`), 'no such row on the page', b.cells.join(' | '), false, { evidence: ev });
  chk(11, W('the order of the rows'), rows(p.table).map((r) => r.name).join(' | '), rows(s.table).map((r) => r.name).join(' | '), same(rows(p.table).map((r) => r.name), rows(s.table).map((r) => r.name)), { evidence: ev });
  // 14, 15 the CSV files
  const dS = s.downloads.sampler; const dP = p.downloads.sampler;
  const ms = /^snapshot-samplers_(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)\.csv$/.exec(dS.name);
  chk(14, W('the samplers CSV'), `snapshot-samplers_<UTC>.csv holding the page's ${dP.text.split('\n').length} lines`, `${dS.name}: ${dS.text === dP.text ? 'the same ' + dS.text.split('\n').length + ' lines' : 'differs: ' + short(firstDiff(dP.text, dS.text))}`,
    !!ms && stampsIn(dS.t0, dS.t1).has(ms[1]) && dS.text === dP.text, { evidence: ev });
  const eS = s.downloads.error; const eP = p.downloads.error;
  const want = eP.text.split('\n').slice(0, 101).join('\n');
  const me = /^snapshot-errors_(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d)\.csv$/.exec(eS.name);
  chk(15, W('the errors CSV'), `snapshot-errors_<UTC>.csv holding the page's first ${Math.min(100, eP.text.split('\n').length - 1)} records (of ${eP.text.split('\n').length - 1})`,
    `${eS.name}: ${eS.text === want ? 'the same ' + (eS.text.split('\n').length - 1) + ' records' : 'differs: ' + short(firstDiff(want, eS.text))}`, !!me && stampsIn(eS.t0, eS.t1).has(me[1]) && eS.text === want, { evidence: ev });
  // 16 Copy Summary
  const clipOf = (c, type) => ((c || []).find((x) => x.type === type) || {}).text;
  const tdText = (h) => (h || '').replace(/<caption[^>]*>.*?<\/caption>/, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  const cp = clipOf(p.clip, 'text/plain'); const cs = clipOf(s.clip, 'text/plain');
  chk(16, W('Copy Summary, text'), short(cp), short(cs), cp != null ? cp === cs : null, { evidence: ev });
  const hp = clipOf(p.clip, 'text/html'); const hs = clipOf(s.clip, 'text/html');
  chk(16, W('Copy Summary, table'), short(tdText(hp)), short(tdText(hs)), hp != null ? tdText(hp) === tdText(hs) : null, { evidence: ev });
  // 17, 18 the error table
  const pr = p.errors.rows; const sr = s.errors.rows;
  const bad17 = []; for (let i = 0; i < Math.min(50, pr.length); i++) if (!same(pr[i], sr[i])) bad17.push(`row ${i + 1}: page ${short(pr[i])}, snapshot ${short(sr[i])}`);
  // the page's documented stale Time column (Clock times after a switch to Elapsed): every other cell equal
  const errTime = v.time === 'elapsed' && pr.length > 0 && pr.slice(0, 50).every((r, i) => !/^\+/.test(r[0]) && sr[i] && /^\+/.test(sr[i][0]) && same(r.slice(1), sr[i].slice(1)));
  chk(17, W('the Recent Errors table, rows 1 to 50'), `${Math.min(50, pr.length)} rows as on the page`, bad17.length ? `${bad17.length} differ: ${bad17.slice(0, 2).join('; ')}` : `${Math.min(50, pr.length)} rows equal`, pr.length ? bad17.length === 0 : 'skip',
    { evidence: ev, note: pr.length ? '' : 'no errors', _tags: { errTime } });
  const recs = p.records; const wantN = Math.min(100, ps.state.records);
  const bad18 = []; for (let i = 50; i < recs.length; i++) if (!same(recs[i], sr[i])) bad18.push(`row ${i + 1}: page's record ${short(recs[i])}, snapshot ${short(sr[i])}`);
  chk(18, W('the Recent Errors table past 50 rows'), `${wantN} rows (the page keeps ${ps.state.records} records)`, `${sr.length} rows${bad18.length ? `, ${bad18.length} differ: ${bad18.slice(0, 2).join('; ')}` : ''}`,
    ps.state.records > 50 ? sr.length === wantN && bad18.length === 0 : 'skip', { evidence: ev, note: ps.state.records > 50 ? '' : `the page keeps ${ps.state.records} records, none past 50` });
  // 19, 20 the error charts
  chk(19, W('Errors by Response Code'), short(p.errors.pie), short(s.errors.pie), p.errors.pie ? same(p.errors.pie, s.errors.pie) : null, { evidence: ev });
  chk(20, W('Errors by Sampler'), short(p.errors.bar), short(s.errors.bar), p.errors.bar ? same(p.errors.bar, s.errors.bar) : null, { evidence: ev });
  // 21-30 the charts
  for (const k of Object.keys(p.charts)) {
    const [, metric] = k.split('|');
    compareChart(W, ev, k, p.charts[k], s.charts[k], ctx, metric || null);
  }
  // 32, 33 page errors
  chk(32, W('page errors in the snapshot'), 'none', view.snapErrors.length ? short(view.snapErrors.slice(0, 3).join(' / ')) : 'none', view.snapErrors.length === 0, { evidence: ev });
  chk(33, W('page errors in the page'), 'none', view.pageErrors.length ? short(view.pageErrors.slice(0, 3).join(' / ')) : 'none', view.pageErrors.length === 0, { evidence: ev });
  // 34 the paused state held
  if (v.name === 'mid-run-paused') {
    const sig = (r) => JSON.stringify([r.cards, r.badges, r.errTab, r.state.points, r.state.records, r.state.cumulative && r.state.cumulative.totalSamples]);
    chk(34, W('the paused page before, during and after the export'), sig(ps), [sig(view.pageAgain), sig(view.pageAfter)].every((x) => x === sig(ps)) ? 'unchanged' : `changed: ${short(sig(view.pageAfter))}`,
      ps.state.paused && ps.state.testRunning && [sig(view.pageAgain), sig(view.pageAfter)].every((x) => x === sig(ps)), { evidence: ev, note: `paused ${ps.state.paused}, running ${ps.state.testRunning}` });
  }
  // 35 another granularity
  if (v.gran > 1) {
    // The page was read at 2s and exported at the view's granularity: the snapshot's lines must be the page's 2s lines.
    const lines = out.filter((l) => l.checkId === id(22) && l.where.startsWith(W('')));
    const bad = lines.filter((l) => l.status !== 'pass');
    chk(35, W(`exported at granularity ${v.gran} (${view.pageAgain.state.gran} on the page at the export)`), "every line = the page's 2s line", lines.length ? `${lines.length - bad.length} of ${lines.length} lines equal` : 'no lines',
      lines.length ? view.pageAgain.state.gran === v.gran && bad.length === 0 : null, { evidence: ev });
  }
  // 36 the minute points
  if (ps.state.ovHead > 0) {
    const rt = s.charts[`responseTimeChart|${v.metric}`]; const prt = p.charts[`responseTimeChart|${v.metric}`];
    // a line both draw (the snapshot may draw none: C-0181)
    const name = prt && !prt.missing && rt && !rt.missing ? (prt.series.find((x) => rt.series.some((y) => y.name === x.name)) || {}).name : undefined;
    const first = (r) => (name !== undefined ? r.series.find((x) => x.name === name).data.slice(0, ps.state.ovHead).map((x) => x[0]) : []);
    const gaps = first(rt).slice(1).map((t, i) => t - first(rt)[i]);
    chk(36, W(`the minute points before the window${name !== undefined ? `, line '${name}'` : ''}`), `${ps.state.ovHead} minute points, as on the page: ${name !== undefined ? first(prt).map(hms).join(' ') : ''}`,
      name !== undefined ? `${first(rt).map(hms).join(' ')} (gaps ${gaps.join(', ') || 'none'} ms)` : 'no line drawn on both',
      name !== undefined ? same(first(prt), first(rt)) && first(rt).length === ps.state.ovHead && gaps.every((g) => g === 60000) : 'skip',
      { evidence: ev, note: name !== undefined ? '' : 'the snapshot draws no line the page draws here' });
  }
  // 31 and 12, 13 the controls
  if (view.controls) {
    for (const st of view.controls.steps) {
      for (const cid of Object.keys(st.page)) {
        const a = st.page[cid]; const b = st.snapshot[cid];
        const sig = (r) => (r && !r.missing ? r.series.map((x) => [x.name, x.lineType, x.width, x.color, x.yAxisIndex, x.data.length, x.data.map((d) => d[1])]) : 'missing');
        const xl = (r) => (r && !r.missing ? r.xLabels.map((l) => l.text).join(' ') : 'missing');
        const sa = sig(a); const sb = sig(b);
        const diff = sa === 'missing' || sb === 'missing' ? 'a chart missing' : describeSeriesDiff(sa, sb);
        const an = sa === 'missing' ? [] : sa.map((x) => x[0]); const bn = sb === 'missing' ? [] : sb.map((x) => x[0]);
        const totalDiff = an.includes(TOTAL) && !bn.includes(TOTAL) ? 'missing' : !an.includes(TOTAL) && bn.includes(TOTAL) ? 'extra' : null;
        // the rest equal once the Σ Total line is set aside: only then is the difference the known one
        const rest = (x) => (x === 'missing' ? x : x.filter((y) => y[0] !== TOTAL));
        const onlyTotal = !!totalDiff && !describeSeriesDiff(rest(sa), rest(sb)) && xl(a) === xl(b);
        chk(31, W(`control '${st.label}': ${CHART_NAME[cid]}`), `the page's ${a && !a.missing ? a.series.length : 0} lines; labels ${short(xl(a))}`, diff || (xl(a) === xl(b) ? 'equal' : `labels ${short(xl(b))}`),
          sa !== 'missing' && sb !== 'missing' ? !diff && xl(a) === xl(b) : null, { evidence: ev, _tags: { cid, totalDiff: onlyTotal ? totalDiff : null } });
      }
    }
    const first = view.controls.sorts[0] && view.controls.sorts[0].column;
    for (const so of view.controls.sorts) {
      // the known difference: the same rows in the other order (ties aside, the page's reversed)
      const other = view.controls.sorts.find((x) => x.column === so.column && x.clicks !== so.clicks);
      const reversed = !!other && same(so.snapshot, other.page);
      chk(12, W(`sort by '${so.column}', ${so.clicks} click${so.clicks > 1 ? 's' : ''}`), so.page.join(' | '), so.snapshot.join(' | '), same(so.page, so.snapshot),
        { evidence: ev, _tags: { numeric: so.column !== first, reversed } });
    }
    for (const se of view.controls.searches) chk(13, W(`search '${se.text}'`), se.page.join(' | ') || '(no rows)', se.snapshot.join(' | ') || '(no rows)', same(se.page, se.snapshot), { evidence: ev });
  }
}
function describeSeriesDiff(a, b) {
  const an = a.map((x) => x[0]); const bn = b.map((x) => x[0]);
  if (!same(an, bn)) return `lines ${bn.join(' | ') || '(none)'}`;
  for (let i = 0; i < a.length; i++) {
    const [n, t, w, c, ax, len, vals] = a[i]; const [, t2, w2, c2, ax2, len2, vals2] = b[i];
    if (t !== t2 || w !== w2 || c !== c2 || ax !== ax2) return `'${n}': ${t2}, width ${w2}, ${c2}, axis ${ax2} (page ${t}, width ${w}, ${c}, axis ${ax})`;
    if (len !== len2 || vals.some((v, j) => !near(vals2[j], v))) return `'${n}': other points`;
  }
  return '';
}
function firstDiff(a, b) {
  const la = a.split('\n'); const lb = b.split('\n');
  for (let i = 0; i < Math.max(la.length, lb.length); i++) if (la[i] !== lb[i]) return `line ${i + 1}: page ${la[i] === undefined ? '(none)' : la[i]}, snapshot ${lb[i] === undefined ? '(none)' : lb[i]}`;
  return '';
}

function contextOf(views) {
  const any = views[0];
  const st = any ? any.page.static.state : {};
  return { searchCase: true, errorRecords: st.records || 0, totalDrawn: views.some((v) => v.view.total), slaP95: !!(st.slaConfig && st.slaConfig.p95),
    longNames: (st.knownSamplers || []).some((n) => n.length > 20), zone: DATA_SETS[dataSet].zone };
}

async function main() {
  const dir = path.join(outDir, 'run');
  if (judgeDir) {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
    if (dataSet !== null && dataSet !== String(saved.dataSet || 1)) { console.error(`l4 snapshot: ${outDir} holds data set ${saved.dataSet || 1}, not ${dataSet}`); process.exit(2); }
    dataSet = String(saved.dataSet || 1);
  } else {
    dataSet = dataSet || '1';
    const home0 = jmeterHome(); const java = javaExe();
    const home = jarArg ? privateHome(home0, path.resolve(jarArg), path.join(outDir, 'jmeter'), 'l4') : home0;
    const jars = fs.readdirSync(path.join(home, 'lib', 'ext')).filter((n) => /^jmeter-live-dashboard-.*\.jar$/.test(n));
    if (jars.length !== 1) { console.error(`l4 snapshot: ${path.join(home, 'lib', 'ext')} holds ${jars.length} jmeter-live-dashboard jars; exactly one is needed`); process.exit(2); }
    const jar = path.join(home, 'lib', 'ext', jars[0]);
    const env = { home, java, jar: jars[0], jarSha: crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex') };
    console.log(`[l4] data set ${dataSet}: ${jars[0]} in ${home}`);
    try { await runSet(env, DATA_SETS[dataSet], dir); } finally { if (browserP) (await browserP).close(); browserP = null; }
  }
  const ds = DATA_SETS[dataSet];
  const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
  const loadViews = () => run.views.map((n) => JSON.parse(fs.readFileSync(path.join(dir, `view-${n}.json`), 'utf8')));
  let scope = opt('--scope', 'the exported snapshot against the page, a real JMeter run') + (dataSet !== '1' ? `, data set ${dataSet}` : '');
  const verdicts = [];
  let cleanPass = null;
  const pagePlants = plants.filter((p) => PAGE_FAULTS[p] || p === 'none');
  if (pagePlants.length) {
    const ctx = contextOf(loadViews());
    for (const p of pagePlants) {
      const before = out.length;
      let view;
      try { view = await readPlanted(dir, p, ds); } catch (e) { chk(32, `data set ${dataSet}, planted ${p}`, 'the planted read', String(e && e.message || e).slice(0, 300), null); verdicts.push([p, false, 'the read broke: ' + String(e && e.message || e).slice(0, 200)]); continue; }
      judgeView(view, ctx);
      const lines = out.slice(before);
      lines.forEach((l) => { l.scenario = `data set ${dataSet}, planted ${p}`; l.evidence = null; const k = knownOf(l); if (k) l.known = k; });
      if (p === 'none') verdicts.push([p, !lines.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error'), 'passes as the real run must']);
      else {
        const wantIds = new Set(PAGE_FAULTS[p][2].map(id));
        const by = [...new Set(lines.filter((l) => wantIds.has(l.checkId) && l.status === 'fail' && !l.known).map((l) => l.checkId))];
        const red = lines.filter((l) => l.status === 'fail' && !l.known).length;
        const needs = PAGE_FAULTS[p][3];
        if (by.length) verdicts.push([p, true, `caught by ${by.join(', ')} (${red} red lines)`]);
        else if (needs && !needs(ctx)) verdicts.push([p, true, `not reached: this data set has nothing it breaks (${red} red lines)`]);
        else verdicts.push([p, false, `MISSED (${red} red lines elsewhere)`]);
      }
    }
    if (browserP) (await browserP).close();
    scope += ` (planted: ${pagePlants.join(', ')})`;
  } else {
    let views = loadViews();
    if (plants.includes('page-tampered')) views = views.map(tamper);
    const ctx = contextOf(views);
    if (plants.includes('page-tampered')) {
      // the clean judgement first: a tampered line is one that passed there and fails here
      for (const v of loadViews()) judgeView(v, ctx);
      cleanPass = new Set(out.filter((l) => l.status === 'pass').map((l) => l.checkId + '|' + l.where));
      out.length = 0;
    }
    for (const v of views) judgeView(v, ctx);
    chk(37, `data set ${dataSet}: JMeter`, 'exit 0', `exit ${run.exitCode}${run.killedAtLimit ? ' (killed at the limit)' : ''}`, run.exitCode === 0, { oracle: 'the run' });
    for (const l of out) { const k = knownOf(l); if (k) l.known = k; }
    for (const k of KNOWN) {
      if (k.expect && !k.expect(ctx, views)) continue;
      const hit = out.some((l) => l.known === k.known);
      if (plants.includes('known-gone') || !hit) chk(k.checkIds[0], `data set ${dataSet}: the known difference ${k.known} (${k.why})`, 'shown by this run', plants.includes('known-gone') ? 'planted fault: gone' : 'not shown: gone, take it out of KNOWN', false);
    }
    if (plants.includes('known-gone')) scope += ' (planted: known-gone)';
    if (plants.includes('page-tampered')) scope += ' (planted: page-tampered)';
  }
  const n = { checks: out.length, passed: 0, failed: 0, skipped: 0, checkerErrors: 0 };
  for (const l of out) { if (l.status === 'pass') n.passed++; else if (l.status === 'fail') n.failed++; else if (l.status === 'skip') n.skipped++; else n.checkerErrors++; }
  const summary = { type: 'summary', suite: 'lid', scope, mission, startedAt, endedAt: new Date().toISOString(), ...n, version,
    environment: `${process.platform}, headless Chromium (Playwright from tests/playwright), ${ds.zone}, ${ds.locale}`, versions: run.jarSha ? `${run.jar} sha256 ${run.jarSha.slice(0, 12)}` : null };
  // one file a set of faults, so a later run of other faults keeps it
  const name = plants.length === 1 ? `results-planted-${plants[0]}.jsonl` : plants.length ? `results-planted-${plants[0]}-and-${plants.length - 1}-more.jsonl` : 'results.jsonl';
  const file = path.join(outDir, name);
  fs.writeFileSync(file, out.map((l) => { const { _tags, ...rest } = l; return JSON.stringify(rest); }).join('\n') + '\n' + JSON.stringify(summary) + '\n');
  const knownN = out.filter((l) => l.known).length;
  console.log(`l4 snapshot ${scope}: ${n.checks} checks, ${n.passed} passed, ${n.failed} failed${knownN ? ` (${knownN} of them known differences)` : ''}, ${n.skipped} skipped, ${n.checkerErrors} checker errors`);
  if (!plants.length || plants.includes('page-tampered')) {
    const byId = {};
    for (const l of out.filter((x) => (x.status === 'fail' && !x.known) || x.status === 'checker-error')) (byId[l.checkId] = byId[l.checkId] || []).push(l);
    for (const [cid, ls] of Object.entries(byId)) console.log(`  ${cid}: ${ls.length} ${ls[0].status} lines, e.g. ${ls[0].where}: expected ${ls[0].expected}, got ${ls[0].actual}`);
  }
  console.log(`results: ${file}`);
  if (verdicts.length) {
    for (const [p, ok, what] of verdicts) console.log(`planted ${p}: ${ok ? 'ok' : 'NOT OK'}, ${what}`);
    process.exit(verdicts.every(([, ok]) => ok) ? 0 : 1);
  }
  if (plants.includes('page-tampered')) {
    const ids = [4, 10, 22].map(id);
    const red = ids.filter((c) => out.some((l) => l.checkId === c && l.status === 'fail' && cleanPass && cleanPass.has(l.checkId + '|' + l.where)));
    console.log(`planted page-tampered: ${red.length} of ${ids.length} comparisons red (${red.join(', ') || 'none'})`);
    process.exit(red.length === ids.length ? 0 : 1);
  }
  if (plants.includes('known-gone')) {
    const due = KNOWN.filter((k) => !k.expect || k.expect(contextOf(loadViews()), loadViews()));
    const red = due.filter((k) => out.some((l) => l.status === 'fail' && !l.known && l.checkId === id(k.checkIds[0]) && l.actual === 'planted fault: gone' && l.where.includes(k.known)));
    console.log(`planted known-gone: ${red.length} of ${due.length} known differences this run shows went red (${KNOWN.length - due.length} not expected here)`);
    process.exit(due.length && red.length === due.length ? 0 : 1);
  }
  process.exit(out.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}
// page-tampered: the page's reading of each view altered in one card, one cell and one point.
function tamper(view) {
  const v = JSON.parse(JSON.stringify(view));
  const c = v.page.static.cards[0]; if (c) c.value += ' (tampered)';
  const r = v.page.table.find((x) => !x.total); if (r) r.cells[0] += ' (tampered)';
  const k = Object.keys(v.page.charts).find((x) => v.page.charts[x].series && v.page.charts[x].series[0] && v.page.charts[x].series[0].data.length);
  if (k) { const d = v.page.charts[k].series[0].data; d[0] = [d[0][0], (d[0][1] || 0) * 1.1 + 1]; }
  return v;
}
export { readChartIn, readStaticIn, readTableIn };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
// made with love for performance testing
