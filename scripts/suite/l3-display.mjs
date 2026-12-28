// The LID suite, family L3: what the page prints, read as text from the real index.html and held to
// JMeter's calculator in LID's documented formats (docs/Tutorial/02-Summary-Tab.md, 04-Samplers-Tab.md,
// 05-Errors-Tab.md, docs/FEATURES.md). Called by lid-suite.mjs; see its header for the command.
//
// What is read (one result line a value, as the other families do):
//   - the eight Summary cards, the Error Rate card's red, the six trend arrows;
//   - the header's Threads, the SLA badge, the Apdex badge and its tooltip, the Errors tab's count;
//   - the Samplers table: its columns, the Σ Total row and every row's cells, the red Error % cells,
//     each row's SLA badge, colour square, indent and "(child of ...)" title; sort by every column both
//     ways, search, the Columns menu (after a redraw and a reload too), Hide/Show Children, Export CSV;
//   - the Recent Errors table: its heading, every row's six cells, each row against the results file.
// On a real run (the run folder's dashboard-final.json, the catch-up a tab opened after the run gets)
// the expected values are JMeter's calculator over results.jtl (jmeter-aggregate.json, its plan view):
// the cards, the Σ Total row and the rows. The results file gives what JMeter's
// calculator has no field for: the highest thread count, the transaction steps' parents, the failed
// samples, and the Apdex by the documented formula. The table is read twice: opened after the
// catch-up (a new tab), and open when the catch-up arrives (a reconnect). The trend arrows are read
// after each update the stream probe recorded (sse.ndjson), replayed in order.
// On a hand-made state (scripts/suite/l3-states/*.json) the state's own numbers are the oracle; each
// state also writes some texts out by hand, and the suite's formats must give them (LID-L3-059).
//
// A check that fails on a documented difference that waits for a decision or a fix names it in
// `known` (KNOWN below): it is still a failed line in the results, and the suite's exit code leaves
// it out, so the gate stays a test of everything else.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parentsByLabel } from './nesting.mjs';

const id = (n) => `LID-L3-${String(n).padStart(3, '0')}`;
export const L3_DEF = {
  [id(1)]: "card Total Samples = JMeter's sample count, grouped",
  [id(2)]: "card Error Rate = JMeter's error %, 2 decimals",
  [id(3)]: 'card Error Rate is red exactly when the error rate is above 0',
  [id(4)]: "card Duration = HH:MM:SS of JMeter's first-start-to-last-end span",
  [id(5)]: 'card Max Threads = the highest thread count of the results file, grouped',
  [id(6)]: "card Average Response Time = JMeter's mean, cut to whole ms, in ms, s or min",
  [id(7)]: "card P95 = JMeter's 95th percentile, in ms, s or min",
  [id(8)]: "card Throughput = JMeter's throughput, in the words of its Aggregate Report",
  [id(9)]: "card Total Errors = JMeter's error count, grouped",
  [id(10)]: 'trend arrow = the documented rule on two consecutive updates',
  [id(11)]: 'header Threads = active/max',
  [id(12)]: "Errors tab count = JMeter's error count",
  [id(13)]: 'header SLA badge = the worst status by the documented rule, hidden without a threshold',
  [id(14)]: 'header Apdex badge = the documented formula over the results file, 2 decimals, its colour band',
  [id(15)]: 'Apdex badge tooltip names both thresholds',
  [id(16)]: 'Samplers table rows: Σ Total first, then every label once',
  // the Median column's cells have a number of their own (43): it came later, and a check keeps its number
  ...Object.fromEntries(['# Samples', 'Errors', 'Error %', 'Average (ms)', '90% Line (ms)', '95% Line (ms)', '99% Line (ms)', 'Min (ms)',
    'Max (ms)', 'Throughput', 'Received KB/sec', 'Sent KB/sec'].flatMap((c, i) => [
    [id(17 + i), `Σ Total row ${c} = JMeter's TOTAL in the documented format`],
    [id(29 + i), `sampler row ${c} = JMeter's row in the documented format`]])),
  [id(41)]: 'Error % cell is red exactly when above 0',
  [id(42)]: 'Samplers table columns: the 14 documented columns in order',
  [id(43)]: "Σ Total and sampler rows, Median (ms) = JMeter's median in the documented format",
  [id(44)]: "throughput in JMeter's units: per second, per minute below 1/s, per hour below 1/min",
  [id(45)]: 'row SLA badge = none without a threshold, else the worst status by the documented rule',
  [id(46)]: "row colour square = the palette's colour at the sampler's place, as its pill's dot",
  [id(47)]: 'a transaction step is indented with "(child of <parent>)", other rows are not',
  [id(48)]: 'Hide Children hides exactly the step rows; Show Children brings them back',
  [id(49)]: 'sort by a column: Σ Total first, rows in the column\'s order, the header marked',
  [id(50)]: 'search: Σ Total and exactly the names that contain the term, in any case',
  [id(51)]: 'Columns menu: the column is hidden in the header and every row, others shown; kept after a redraw and a reload',
  [id(52)]: 'Export CSV: the file name, the 14 headers, one line a sampler sorted by name, no Σ Total',
  [id(53)]: "Export CSV: every cell = JMeter's value in the CSV's format",
  [id(54)]: 'Export CSV ignores the search, the hidden columns and Hide Children',
  [id(55)]: "Recent Errors heading = (JMeter's error count, showing N) and the rows shown",
  [id(56)]: "the Recent Errors heading's help says how many results the table shows, and why it can hold more rows than the count",
  [id(57)]: 'Recent Errors rows: the records newest first, at most 50: Time, Sampler, Code, Message and URL cut at 60',
  [id(58)]: 'each Recent Errors row is a failed sample of the results file',
  [id(59)]: "the suite's formats give the texts a state writes out by hand",
  [id(60)]: 'an empty run: "Waiting for data..." and "No errors"',
  [id(61)]: 'the page raised no error while it was read',
};

// Documented differences: a failing line that matches is marked with its finding or candidate. The
// `when` test makes the mark exact: the known wrong text, not any failure of that check.
// The candidates were found by this family (mission M-LID-DISPLAY-01, 2026-12-20).
export const KNOWN = [
  { checkId: id(5), known: 'F-092', when: (l) => typeof l.expected === 'string' && l.actual === l.expected.replace(/,/g, ''),
    why: 'the Max Threads card has no thousands comma' },
  { checkId: id(45), known: 'C-0054', when: (l) => l.actual === 'no badge' && /the Samplers tab open when the catch-up arrives/.test(l.where),
    why: 'the rows are drawn before the catch-up\'s SLA statuses are taken' },
  { checkId: id(14), known: 'C-0059', when: (l) => l.expected === 'hidden' && /^Apdex /.test(l.actual || ''),
    why: 'a catch-up without an Apdex leaves the badge of before' },
];
export function knownOf(line) {
  if (line.status !== 'fail') return null;
  const k = KNOWN.find((x) => x.checkId === line.checkId && (!x.when || x.when(line)));
  return k ? k.known : null;
}

// --- LID's documented formats, written from the docs, not from the page's code ----------------
const NF_INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const NF_2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
// Java's DecimalFormat("#.0") or ("#.00000"), which JMeter writes a rate with: no thousands comma, no
// zero before the point, and a value exactly between two last digits goes to the even one. Such a value
// has d + 1 binary places, so the test for it is exact.
function javaFixed(v, d) {
  const halves = v * 2 ** (d + 1);
  let text = v.toFixed(d);
  if (Number.isInteger(halves) && halves % 2 === 1) { const n = Math.floor(v * 10 ** d); text = ((n % 2 ? n + 1 : n) / 10 ** d).toFixed(d); }
  return text.replace(/^0\./, '.');
}
// JMeter's Aggregate Report throughput (org.apache.jorphan.gui.RateRenderer with "#.0"): per second,
// per minute below 1/s, per hour below 1/min.
function jmeterRate(r) {
  let v = num(r); let unit = 'sec';
  if (v < 1) { v *= 60; unit = 'min'; }
  if (v < 1) { v *= 60; unit = 'hour'; }
  return { unit, text: javaFixed(v, 1) + '/' + unit };
}
export const FMT = {
  count: (n) => NF_INT.format(Math.round(num(n))),                 // "12,345": every count, grouped
  pct: (x) => num(x).toFixed(2) + '%',                               // "4.05%"
  dur: (ms) => { const s = Math.floor(num(ms) / 1000);               // "HH:MM:SS"
    return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((v) => String(v).padStart(2, '0')).join(':'); },
  short: (ms) => { const v = num(ms);                                // "314 ms", "1.2 s", "1.5 min"
    return v >= 60000 ? (v / 60000).toFixed(1) + ' min' : v >= 1000 ? (v / 1000).toFixed(1) + ' s' : Math.round(v) + ' ms'; },
  cellMs: (ms) => NF_INT.format(Math.trunc(num(ms))),                // "1,077": whole ms, cut, as the Aggregate Report
  rate: (r) => jmeterRate(r).text,                                   // "15.2/sec", "46.3/min", ".0/hour"
  kb: (k) => NF_2.format(num(k)),                                    // "12.34"
};
const unitOf = (text) => { const m = /\/(sec|min|hour)$/.exec(text || ''); return m ? m[1] : null; };
// Percentiles above 10 s may read up to 0.1% low (LID's documented bound, CLAUDE.md): every text a
// value in [0.999 x, x] gives.
function pctTexts(want, fmt) {
  const v = num(want);
  if (v <= 10000) return [fmt(v)];
  const out = new Set();
  for (let x = Math.ceil(v * 0.999); x <= v; x++) out.add(fmt(x));
  return [...out];
}

const COLS = ['# Samples', 'Errors', 'Error %', 'Average (ms)', 'Median (ms)', '90% Line (ms)', '95% Line (ms)', '99% Line (ms)', 'Min (ms)', 'Max (ms)',
  'Throughput', 'Received KB/sec', 'Sent KB/sec'];
const COL_KEYS = ['samples', 'errors', 'errorPct', 'mean', 'median', 'p90', 'p95', 'p99', 'min', 'max', 'throughput', 'receivedKBs', 'sentKBs'];
const MEDIAN = COL_KEYS.indexOf('median'); const RATE = COL_KEYS.indexOf('throughput');
// the check of column i in a row whose checks begin at base: 17 (Σ Total) or 29 (a sampler); the median's is 43
const checkOf = (base, i) => (i === MEDIAN ? 43 : base + (i > MEDIAN ? i - 1 : i));
const SORT_KEYS = ['samples', 'errors', 'errorRate', 'avg', 'p50', 'p90', 'p95', 'p99', 'min', 'max', 'throughput', 'receivedKBs', 'sentKBs'];
const MENU_KEYS = ['samples', 'errors', 'errorRate', 'avg', 'p50', 'p90', 'p95', 'p99', 'min', 'max', 'throughput', 'receivedKBs', 'sentKBs'];
function cellTexts(key, v) {
  switch (key) {
    case 'samples': case 'errors': return [FMT.count(v)];
    case 'errorPct': return [FMT.pct(v)];
    case 'mean': case 'min': case 'max': return [FMT.cellMs(v)];
    case 'median': case 'p90': case 'p95': case 'p99': return pctTexts(v, FMT.cellMs);
    case 'throughput': return [FMT.rate(v)];
    default: return [FMT.kb(v)];
  }
}
// The CSV's formats (inventory LID-C-039): no grouping, error % without the sign, the mean cut,
// throughput per second with five decimals (as the Aggregate Report's "Save Table Data"), KB/s to two.
function csvTexts(key, v) {
  switch (key) {
    case 'samples': case 'errors': return [String(Math.round(num(v)))];
    case 'errorPct': return [num(v).toFixed(2)];
    case 'mean': return [String(Math.trunc(num(v)))];
    case 'min': case 'max': return [String(Math.round(num(v)))];
    case 'median': case 'p90': case 'p95': case 'p99': return pctTexts(v, (x) => String(Math.round(x)));
    case 'throughput': return [javaFixed(num(v), 5)];
    default: return [num(v).toFixed(2)];
  }
}
const slaRule = (v, t) => (v > t ? 'FAIL' : v > t * 0.8 ? 'WARN' : 'PASS');
function slaOf(row, sla) {
  if (!sla || !(sla.p95 > 0 || sla.errorRate > 0)) return null;
  const s = [];
  if (sla.p95 > 0) s.push(slaRule(num(row.p95), sla.p95));
  if (sla.errorRate > 0) s.push(slaRule(num(row.errorPct), sla.errorRate));
  return s.includes('FAIL') ? 'FAIL' : s.includes('WARN') ? 'WARN' : 'PASS';
}
const hexRgb = (h) => { const n = parseInt(h.slice(1), 16); return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`; };

// --- the oracle: what the page should print -----------------------------------------------------
// Field names are JMeter's (jmeter-aggregate.json): samples, errors, errorPct, mean, min, max, median,
// p90, p95, p99, throughput, receivedKBs, sentKBs.
const fromWire = (c) => ({ samples: c.totalSamples ?? c.samples, errors: c.totalErrors ?? c.errors,
  errorPct: c.overallErrorRate ?? c.errorRate, mean: c.avgResponseTime, min: c.minResponseTime, max: c.maxResponseTime,
  median: c.p50, p90: c.p90, p95: c.p95, p99: c.p99, throughput: c.overallThroughput ?? c.throughput,
  receivedKBs: c.receivedKBs, sentKBs: c.sentKBs });

function runOracle({ agg, catchup, jtl }) {
  const T = agg.plan.total;
  // A label that is a step of two transactions: LID shows the one it met first, and with two threads the file cannot
  // say which that was, so either one it names is right (LID-L1-033 holds the hierarchy itself).
  const children = {};
  for (const [label, parents] of parentsByLabel(jtl)) {
    const named = catchup.hierarchy?.[label];
    children[label] = parents.has(named) ? named : [...parents][0];
  }
  // The documented Apdex: every result, steps included, but an empty transaction; satisfied up to T,
  // tolerating up to F, both inclusive; failed samples frustrated.
  const c = catchup.cumulativeStats || {};
  const at = c.apdexThreshold ?? 500; const af = c.apdexToleratedThreshold ?? 1500;
  const scored = jtl.filter((r) => !String(r.message || '').startsWith('Number of samples in transaction : 0'));
  const sat = scored.filter((r) => r.success && r.elapsed <= at).length;
  const tol = scored.filter((r) => r.success && r.elapsed > at && r.elapsed <= af).length;
  return {
    source: "JMeter's calculator over results.jtl (jmeter-aggregate.json), in LID's documented formats",
    total: T, rows: agg.plan.samplers,
    durationMs: T.throughput > 0 ? (T.samples / T.throughput) * 1000 : 0,
    maxThreads: Math.max(0, ...jtl.map((r) => r.threadsAtEnd ?? r.threads ?? 0)),
    activeThreads: catchup.testRunning === false ? 0 : (c.activeThreads ?? 0),
    apdex: scored.length ? (sat + tol / 2) / scored.length : null, apdexT: at, apdexF: af,
    sla: catchup.slaConfig || {}, children, errorsTotal: T.errors,
    records: catchup.recentErrors || [], known: catchup.knownSamplers || [],
    failed: jtl.filter((r) => !r.success),
  };
}
function stateOracle(state) {
  const cu = state.catchup; const c = cu.cumulativeStats || {};
  const rows = {};
  for (const [k, v] of Object.entries(cu.samplerStats || {})) rows[k] = fromWire(v);
  return {
    source: `the hand-made state ${state.name} (its own numbers), in LID's documented formats`,
    total: fromWire(c), rows, durationMs: c.elapsedTime ?? 0, maxThreads: c.maxThreads ?? 0, activeThreads: c.activeThreads ?? 0,
    apdex: c.apdex ?? null, apdexT: c.apdexThreshold, apdexF: c.apdexToleratedThreshold, sla: cu.slaConfig || {},
    children: cu.hierarchy || {}, errorsTotal: c.totalErrors ?? 0, records: cu.recentErrors || [], known: cu.knownSamplers || [],
    failed: null,
  };
}
// The page decodes per-sampler maps from columns, as the server sends them (Columnar).
function columnar(m) {
  if (!m || m.cols) return m;
  const names = Object.keys(m); if (!names.length) return { cols: [], rows: {} };
  const cols = [...new Set(names.flatMap((n) => Object.keys(m[n])))];
  return { cols, rows: Object.fromEntries(names.map((n) => [n, cols.map((k) => m[n][k] ?? null)])) };
}
function wireCatchup(cu) {
  const d = JSON.parse(JSON.stringify(cu));
  if (d.samplerStats) d.samplerStats = columnar(d.samplerStats);
  for (const b of d.recentBuckets || []) b.samplers = columnar(b.samplers || {});
  for (const b of d.overviewBuckets || []) b.samplers = columnar(b.samplers || {});
  return d;
}

// --- planted faults: the page with one known display bug, which L3 must catch -------------------
// Each: what it breaks, the page's text and its replacement (each must occur once), and the checks
// that should catch it. Caught means a failed line of one of those checks that is not a known difference.
export const PAGE_FAULTS = {
  'mean-cell-rounded': ['the Average (ms) cells rounded, not cut', [["function fmtCellMs(n){return NF_INT.format(Math.trunc(n||0))}", "function fmtCellMs(n){return NF_INT.format(Math.round(n||0))}"]], [20, 32]],
  'p95-card-shows-p90': ['the P95 card shows P90', [["setText('valP95',fmtMs(cum.p95));", "setText('valP95',fmtMs(cum.p90));"]], [7]],
  'error-rate-one-decimal': ['error % with one decimal', [["function fmtPct(n){if(n==null||isNaN(n))return'0%';return n.toFixed(2)+'%'}", "function fmtPct(n){if(n==null||isNaN(n))return'0%';return n.toFixed(1)+'%'}"]], [2, 19, 31]],
  'p90-p95-cells-swapped': ['the rows\' P90 and P95 cells swapped', [["'>'+fmtCellMs(s.p90)+'</td><td'+hs('p95')+'>'+fmtCellMs(s.p95)", "'>'+fmtCellMs(s.p95)+'</td><td'+hs('p95')+'>'+fmtCellMs(s.p90)"]], [33, 34]],
  'total-row-sums-rows': ['the Σ Total samples summed from the rows', [["    var tS=c.totalSamples||0,", "    var tS=Object.values(stats).reduce((a,x)=>a+(x.samples||0),0),"]], [17]],
  'counts-not-grouped': ['counts without thousands commas', [["var NF_INT=new Intl.NumberFormat('en-US'),NF_1DP=new Intl.NumberFormat('en-US',{minimumFractionDigits:1,maximumFractionDigits:1}); // toLocaleString", "var NF_INT=new Intl.NumberFormat('en-US',{useGrouping:false}),NF_1DP=new Intl.NumberFormat('en-US',{minimumFractionDigits:1,maximumFractionDigits:1}); // toLocaleString"]], [1, 9, 12, 17, 18, 29, 30, 55]],
  'duration-rounded': ['the duration rounded to the nearest second', [["function fmtDur(ms){var s=Math.floor(ms/1e3)", "function fmtDur(ms){var s=Math.round(ms/1e3)"]], [4]],
  'seconds-from-1001': ['the "s" form from 1001 ms', [["if(n>=1000)return(n/1000).toFixed(1)+' s'", "if(n>1000)return(n/1000).toFixed(1)+' s'"]], [6, 7]],
  'name-sort-code-units': ['the name sort by code units, not the locale', [["return S.sortAsc?va.localeCompare(vb):vb.localeCompare(va);", "return S.sortAsc?(va<vb?-1:va>vb?1:0):(vb<va?-1:vb>va?1:0);"]], [49]],
  'rates-sorted-as-printed': ['Received KB/sec sorted by its two printed decimals', [["va=sa.receivedKBs||0;vb=sb.receivedKBs||0;", "va=+(sa.receivedKBs||0).toFixed(2);vb=+(sb.receivedKBs||0).toFixed(2);"]], [49]],
  'search-case-sensitive': ['the search case-sensitive', [["if(search&&!name.toLowerCase().includes(search))return;", "if(search&&!name.includes(document.getElementById('samplerSearch').value))return;"]], [50]],
  'children-never-hidden': ['Hide Children hides nothing', [["if(isChild&&!S.showChildren)return;", ""]], [48]],
  'csv-mean-rounded': ['the CSV\'s mean rounded', [["var s=S.samplerStats[n];rows.push([n,s.samples||0,s.errors||0,(s.errorRate||0).toFixed(2),Math.trunc(s.avgResponseTime||0)", "var s=S.samplerStats[n];rows.push([n,s.samples||0,s.errors||0,(s.errorRate||0).toFixed(2),Math.round(s.avgResponseTime||0)"]], [53]],
  'sla-warn-shown-as-pass': ['a row\'s WARN badge reads PASS', [["if(Object.values(s).includes('WARN'))return'WARN';return'PASS'}", "if(Object.values(s).includes('WARN'))return'PASS';return'PASS'}"]], [45]],
  'row-badge-without-sla': ['a row says OK when no SLA is set', [["if(!s||!Object.keys(s).length)return'';", "if(!s||!Object.keys(s).length)return'OK';"]], [45]],
  'error-heading-counts-records': ['the error counts from the records kept', [["var total=(S.cumulative&&S.cumulative.totalErrors!=null)?S.cumulative.totalErrors:errs.length;", "var total=errs.length;"]], [12, 55]],
  'max-threads-card-shows-active': ['the Max Threads card shows the active threads', [["setText('valThreads',cum.maxThreads||0);", "setText('valThreads',cum.activeThreads||0);"]], [5]],
  'colour-index-off-by-one': ['the colour of the next sampler', [["return pal[Math.max(0,idx)%pal.length]}", "return pal[(Math.max(0,idx)+1)%pal.length]}"]], [46]],
  'apdex-one-decimal': ['the Apdex badge with one decimal', [["lbl='Apdex '+a.toFixed(2)", "lbl='Apdex '+a.toFixed(1)"]], [14]],
  'trend-direction-reversed': ['the trend arrows point the other way', [["var up=diff>0,", "var up=diff<0,"]], [10]],
  // M-LID-DISPLAY-04: the arrows' colours, and the Columns menu's choice kept by a reload, each shown red on its own.
  'trend-colours-swapped': ['a trend arrow green when it moves the bad way', [["var cls=goodDir==='up'?(up?'up-good':'down-bad'):(up?'up-bad':'down-good');", "var cls=goodDir==='up'?(up?'up-bad':'down-good'):(up?'up-good':'down-bad');"]], [10]],
  'hidden-columns-not-restored': ['the hidden columns not loaded after a reload', [["if(hc)S.hiddenCols=JSON.parse(hc)", "if(false)S.hiddenCols=JSON.parse(hc)"]], [51]],
  'message-cut-at-50': ['the error message cut at 50 characters', [["escH((e.responseMessage||'').substring(0,60))", "escH((e.responseMessage||'').substring(0,50))"]], [57]],
  'column-hide-not-applied': ['a hidden column\'s cells stay shown', [["return hc[k]?' style=\"display:none\"':''", "return ''"]], [51]],
  'avg-card-not-cut': ['the Average Response Time card rounded, not cut', [["setText('valAvgRT',fmtMs(Math.trunc(cum.avgResponseTime||0)));", "setText('valAvgRT',fmtMs(cum.avgResponseTime||0));"]], [6]],
  'throughput-card-no-unit': ['the Throughput card without its unit', [["setText('valThroughput',fmtRate(cum.overallThroughput));", "setText('valThroughput',fmtRate(cum.overallThroughput).split('/')[0]);"]], [8]],
  'median-cells-show-the-mean': ['the rows\' Median cells show the mean', [["'>'+fmtCellMs(s.p50)+'</td>", "'>'+fmtCellMs(s.avgResponseTime)+'</td>"]], [43]],
  'rate-always-per-second': ['a rate under one a second stays per second', [["if(n<1){n*=60;u='min'}if(n<1){n*=60;u='hour'}", '']], [26, 38, 44]],
  'csv-throughput-one-decimal': ['the CSV\'s throughput with one decimal', [["function fmtRateCSV(n){return fmtDec(n||0,5)}", "function fmtRateCSV(n){return fmtDec(n||0,1)}"]], [53]],
  'sla-header-warn-as-pass': ['the header SLA badge reads PASS for a WARN', [["if(v==='WARN')worst='WARN'}", "if(v==='WARN')worst='PASS'}"]], [13]],
};
// The Docker gate's D20: two faults the gate's run and states always reach, planted together.
export const GATE_FAULTS = ['max-threads-card-shows-active', 'mean-cell-rounded'];
export function faultCaughtBy(fault, lines) {
  const want = new Set(PAGE_FAULTS[fault][2].map(id));
  return [...new Set(lines.filter((l) => want.has(l.checkId) && l.status === 'fail' && !l.known).map((l) => l.checkId))];
}

// --- reading the page -------------------------------------------------------------------------------
function readPage() {
  const t = (i) => { const e = document.getElementById(i); return e ? e.textContent : null; };
  const shown = (e) => !!e && getComputedStyle(e).display !== 'none';
  const cards = {};
  for (const i of ['valSamples', 'valErrorRate', 'valDuration', 'valThreads', 'valAvgRT', 'valP95', 'valThroughput', 'valTotalErrors']) cards[i] = t(i);
  const trends = {};
  for (const i of ['trendSamples', 'trendErrorRate', 'trendAvgRT', 'trendP95', 'trendThroughput', 'trendErrors']) {
    const e = document.getElementById(i); trends[i] = { text: e.textContent, cls: e.className };
  }
  const sla = document.getElementById('slaBadge'); const ap = document.getElementById('apdexBadge');
  const head = [...document.querySelectorAll('#samplerTable thead th')].map((th) => ({ text: th.textContent, cls: th.className, shown: shown(th) }));
  const rows = [...document.querySelectorAll('#samplerTableBody tr')].map((tr) => {
    const tds = [...tr.children]; const nc = tds[0];
    const nd = tr.querySelector('.no-data');
    if (nd) return { noData: nd.textContent };
    const badge = nc.querySelector('.sla-badge-mini'); const nameEl = nc.querySelector('.sampler-name-text');
    const dot = [...nc.querySelectorAll('span')].find((s) => s.style.borderRadius === '2px');
    const wrap = nc.querySelector('.sampler-name-cell');
    return { total: tr.classList.contains('total-sampler-row'), sampler: tr.dataset.sampler ?? null,
      name: nameEl ? nameEl.textContent : nc.textContent, title: nameEl ? nameEl.getAttribute('title') : null,
      indent: wrap ? wrap.style.paddingLeft : '', badge: badge ? { text: badge.textContent, cls: badge.className } : null,
      dot: dot ? getComputedStyle(dot).backgroundColor : null,
      cells: tds.slice(1).map((td) => ({ text: td.textContent, shown: shown(td), red: td.classList.contains('cell-error') })) };
  });
  const errRows = [...document.querySelectorAll('#errorTableBody tr')].map((tr) => {
    const nd = tr.querySelector('.no-data');
    return nd ? { noData: nd.textContent } : { cells: [...tr.children].map((td) => td.textContent), title: tr.querySelector('.sampler-name-text')?.getAttribute('title') ?? null };
  });
  const pills = {};
  document.querySelectorAll('#samplerFilterList .sampler-pill').forEach((p) => {
    const n = p.querySelector('.sampler-name'); const d = p.querySelector('.sampler-color-dot');
    if (n) pills[n.textContent] = d ? getComputedStyle(d).backgroundColor : null;
  });
  return { cards, cardErrorRed: document.getElementById('cardErrorRate').classList.contains('card-error'), trends,
    threadInfo: t('threadInfo'), sla: { shown: shown(sla), text: sla.textContent, cls: sla.className },
    apdex: { shown: shown(ap), text: ap.textContent, cls: ap.className, title: ap.title },
    errorTab: t('errorTabCount'), errorCount: t('errorCount'), errorHelp: t('recentErrorsHelp'), head, rows, errRows, pills,
    childrenBtn: t('btnToggleChildren'), samplersActive: document.getElementById('tab-samplers').classList.contains('active') };
}

// --- the run ------------------------------------------------------------------------------------------
export async function runL3(ctx) {
  const { root, runDir, aggFile, add, rel, jtl, statesDir, faults, outDir, scope } = ctx;
  const require = createRequire(path.join(root, 'tests', 'playwright', 'package.json'));
  const { chromium } = require('playwright');
  const { startServer } = require(path.join(root, 'tests', 'playwright', 'setup', 'test-server.js'));
  const { sendToPage, countShortTimers, settled } = require(path.join(root, 'tests', 'playwright', 'setup', 'dashboard.js'));
  const evDir = path.join(outDir, 'l3-evidence'); fs.mkdirSync(evDir, { recursive: true });
  const ev = (f) => rel(path.join(evDir, f));

  let html = null;
  const faultNotes = [];
  if (faults.length) {
    html = fs.readFileSync(path.join(root, 'src', 'main', 'resources', 'dashboard', 'index.html'), 'utf8');
    for (const f of faults) {
      const pf = PAGE_FAULTS[f]; if (!pf) throw new Error(`no planted fault named ${f}; known: ${Object.keys(PAGE_FAULTS).join(', ')}`);
      for (const [from, to] of pf[1]) {
        if (html.split(from).length !== 2) throw new Error(`planted fault ${f}: the page holds ${JSON.stringify(from.slice(0, 60))} ${html.split(from).length - 1} times, not once`);
        html = html.replace(from, () => to);
      }
      faultNotes.push(`${f}: ${pf[0]}`);
    }
  }

  const server = await startServer(0);
  const base = `http://127.0.0.1:${server.port}/`;
  const browser = await chromium.launch();
  // The page's clock times (the Errors table's Time) are the browser's: fix its zone, so the
  // expected times are UTC's. The page prints English numbers whatever the language; en-US here.
  const context = await browser.newContext({ timezoneId: 'UTC', locale: 'en-US', viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
  await context.addInitScript(countShortTimers);
  // Screenshots in the Light theme, the page's default: set it, so a stored choice cannot change it.
  await context.addInitScript(() => { try { localStorage.setItem('ld_darkMode', 'false'); } catch { /* no storage */ } });
  const pageErrors = [];
  async function open() {
    const page = await context.newPage();
    page.on('pageerror', (e) => pageErrors.push(String(e && e.message || e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push(m.text()); });
    if (html) await page.route(base, (r) => r.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
    await page.goto(base);
    await page.waitForFunction(() => window.S && S.connected && S.timestamps.length > 0, null, { timeout: 15000 });
    return page;
  }
  const tab = async (page, name) => { await page.click(`.tab-btn[data-tab="${name}"]`); await settled(page); };
  const read = (page) => page.evaluate(readPage);

  // One result line; `ok` decides pass or fail.
  const chk = (n, where, expected, actual, ok, oracle, extra = {}) => add({ checkId: id(n), where, expected, actual,
    status: ok ? 'pass' : 'fail', oracle, evidence: extra.evidence ?? null, note: extra.note ?? '' });
  const oneOf = (texts, got) => texts.includes(got);
  const exp = (texts) => (texts.length === 1 ? texts[0] : texts.length <= 3 ? `one of ${texts.join(' | ')}`
    : `${texts[0]} to ${texts[texts.length - 1]} (above 10 s LID may read up to 0.1% low)`);

  // --- the checks of one view of the page, against one oracle ---
  function checkCards(o, p, where, evidence) {
    const T = o.total; const src = o.source;
    const card = (n, key, label, texts) => chk(n, `${where}: card ${label}`, exp(texts), p.cards[key], oneOf(texts, p.cards[key]), src, { evidence });
    card(1, 'valSamples', 'Total Samples', [FMT.count(T.samples)]);
    card(2, 'valErrorRate', 'Error Rate', [FMT.pct(T.errorPct)]);
    chk(3, `${where}: card Error Rate red`, num(T.errorPct) > 0 ? 'red' : 'not red', p.cardErrorRed ? 'red' : 'not red', p.cardErrorRed === (num(T.errorPct) > 0), src, { evidence });
    card(4, 'valDuration', 'Duration', [FMT.dur(o.durationMs)]);
    card(5, 'valThreads', 'Max Threads', [FMT.count(o.maxThreads)]);
    card(6, 'valAvgRT', 'Average Response Time', [FMT.short(Math.trunc(num(T.mean)))]);
    card(7, 'valP95', 'P95', pctTexts(T.p95, FMT.short));
    card(8, 'valThroughput', 'Throughput', [FMT.rate(T.throughput)]);
    card(9, 'valTotalErrors', 'Total Errors', [FMT.count(T.errors)]);
    const wantThreads = `${o.activeThreads}/${o.maxThreads}`;
    chk(11, `${where}: header Threads`, wantThreads, p.threadInfo, p.threadInfo === wantThreads, src, { evidence });
    const tabWant = o.errorsTotal || o.records.length ? `(${FMT.count(o.errorsTotal)})` : '';
    chk(12, `${where}: Errors tab count`, tabWant, p.errorTab, p.errorTab === tabWant, src, { evidence });
    // SLA badge in the header
    const statuses = Object.values(o.rows).map((r) => slaOf(r, o.sla)).filter(Boolean);
    const worst = statuses.includes('FAIL') ? 'FAIL' : statuses.includes('WARN') ? 'WARN' : 'PASS';
    const slaOn = o.sla.p95 > 0 || o.sla.errorRate > 0;
    const slaWant = slaOn ? `SLA ${worst} (badge-${worst.toLowerCase()})` : 'hidden';
    const slaGot = p.sla.shown ? `${p.sla.text} (${p.sla.cls.replace('status-badge', '').trim()})` : 'hidden';
    chk(13, `${where}: header SLA badge`, slaWant, slaGot, slaWant === slaGot, `${src}; the rule FAIL above the threshold, WARN above 80% of it, over every row`, { evidence });
    // Apdex badge
    const a = o.apdex;
    const apWant = a == null ? 'hidden' : `Apdex ${a.toFixed(2)} (${a > 0.85 ? 'badge-pass' : a > 0.70 ? 'badge-warn' : 'badge-fail'})`;
    const apGot = p.apdex.shown ? `${p.apdex.text} (${p.apdex.cls.replace('status-badge', '').trim()})` : 'hidden';
    chk(14, `${where}: header Apdex badge`, apWant, apGot, apWant === apGot,
      o.failed ? 'the results file by the documented formula (docs/Tutorial/02-Summary-Tab.md): (satisfied + tolerating / 2) / total, every result but an empty transaction' : src, { evidence });
    if (a != null && o.apdexT != null) {
      const want = `names ${FMT.count(o.apdexT)} ms and ${FMT.count(o.apdexF)} ms`;
      const ok = p.apdex.title.includes(`${FMT.count(o.apdexT)} ms`) && p.apdex.title.includes(`${FMT.count(o.apdexF)} ms`);
      chk(15, `${where}: Apdex badge tooltip`, want, p.apdex.title, ok, 'the run\'s Apdex thresholds', { evidence });
    }
  }
  function checkErrors(o, p, where, evidence) {
    const src = o.source; const recs = o.records; const shownN = Math.min(recs.length, 50);
    if (!o.errorsTotal && !recs.length) {
      const nd = p.errRows[0]?.noData ?? null;
      chk(60, `${where}: Recent Errors table`, 'No errors', nd, nd === 'No errors' && p.errorCount === '', src, { evidence });
      return;
    }
    const want = `(${FMT.count(o.errorsTotal)}${o.errorsTotal > shownN ? `, showing ${shownN}` : ''})`;
    chk(55, `${where}: Recent Errors heading`, `${want} above ${shownN} rows`, `${p.errorCount} above ${p.errRows.length} rows`,
      p.errorCount === want && p.errRows.length === shownN, `${src}; the heading (total, showing N) of docs/FEATURES.md`, { evidence });
    chk(56, `${where}: the help at Recent Errors`, 'up to 50 results, and failed steps inside a transaction listed too', p.errorHelp,
      /\bup to 50 results\b/.test(p.errorHelp || '') && /failed steps inside a transaction/i.test(p.errorHelp || ''), 'docs/Tutorial/05-Errors-Tab.md', { evidence,
        note: o.errorsTotal < p.errRows.length ? `the heading counts ${o.errorsTotal} errors, the table under it lists ${p.errRows.length}: the records include failed transaction steps, the count does not` : '' });
    const pad = (v) => String(v).padStart(2, '0');
    const clock = (ts) => { const d = new Date(ts); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`; };
    let bad = [];
    recs.slice(0, 50).forEach((r, i) => {
      const want = [clock(r.timestamp), r.sampler || '', r.responseCode || '', (r.responseMessage || '').substring(0, 60), (r.failureMessage || '').substring(0, 60), (r.requestUrl || '').substring(0, 60)];
      const got = p.errRows[i]?.cells || [];
      if (want.some((w, k) => w !== got[k]) || p.errRows[i]?.title !== (r.sampler || '')) bad.push(`row ${i + 1}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
    });
    chk(57, `${where}: Recent Errors rows (${shownN})`, `${shownN} rows, the records in order, cut at 60`, bad.length ? bad.slice(0, 3).join('; ') : `the same ${shownN}`,
      !bad.length, 'the records the catch-up carries, by the documented cuts (Time as the clock in UTC, the messages and URL 60 characters)', { evidence });
    if (o.failed) {
      const pool = new Map();
      for (const f of o.failed) { const k = `${f.label}|${f.code}|${f.message}`; pool.set(k, (pool.get(k) || 0) + 1); }
      const used = new Map(); const orphan = [];
      recs.slice(0, 50).forEach((r) => { const k = `${r.sampler}|${r.responseCode}|${r.responseMessage}`; used.set(k, (used.get(k) || 0) + 1); if (used.get(k) > (pool.get(k) || 0)) orphan.push(k); });
      chk(58, `${where}: Recent Errors rows against results.jtl`, 'each a failed sample (label, code, message)', orphan.length ? `not in results.jtl: ${orphan.slice(0, 3).join('; ')}` : `all ${shownN} found`,
        !orphan.length, 'results.jtl: its failed rows, steps included', { evidence });
    }
  }
  // ECharts' default palette as the light theme draws it: #91cc75, #fac858, #73c0de, #fc8452 and #ea7ccc are under 3:1 on
  // white, and are drawn in the darker shades JMeter Web Insight Report draws them in (its docs and this plugin's agree);
  // #ee6666 is under 3:1 as a dot on its button in the filter bar (docs/FEATURES.md, "Palette Selection").
  const PALETTE_ECHARTS = ['#5470c6', '#488f42', '#b48a1f', '#ec6565', '#439bad', '#3ba272', '#d05d28', '#9a60b4', '#b74d9c'];
  function checkTable(o, p, where, evidence, { full = true } = {}) {
    const src = o.source; const T = o.total;
    const labels = Object.keys(o.rows);
    if (!labels.length) {
      const nd = p.rows[0]?.noData ?? null;
      chk(60, `${where}: Samplers table`, 'Waiting for data...', nd, nd === 'Waiting for data...', src, { evidence });
      return;
    }
    const heads = p.head.map((h) => h.text);
    const wantHeads = ['Sampler', ...COLS];
    if (full) {
      chk(42, `${where}: Samplers table columns`, wantHeads.join(' | '), heads.join(' | '), heads.join('|') === wantHeads.join('|'), 'docs/Tutorial/04-Samplers-Tab.md: the 14 columns', { evidence });
    }
    const body = p.rows.filter((r) => !r.noData);
    const order = body.map((r) => (r.total ? 'Σ Total' : r.sampler));
    const miss = labels.filter((l) => !order.includes(l)); const extra = order.filter((l) => l !== 'Σ Total' && !labels.includes(l));
    const twice = order.filter((l, i) => order.indexOf(l) !== i);
    chk(16, `${where}: Samplers table rows`, `Σ Total first, then ${labels.length} labels once each`,
      miss.length || extra.length || twice.length || order[0] !== 'Σ Total' ? `first ${order[0]}; missing ${miss.join(', ') || 'none'}; extra ${extra.join(', ') || 'none'}; twice ${twice.join(', ') || 'none'}` : `Σ Total and ${labels.length} labels`,
      !miss.length && !extra.length && !twice.length && order[0] === 'Σ Total', src, { evidence });
    const checkRow = (r, want, base, label) => {
      COL_KEYS.forEach((k, i) => {
        const texts = cellTexts(k, want[k]); const got = r.cells[i]?.text;
        chk(checkOf(base, i), `${where}: ${label} ${COLS[i]}`, exp(texts), got, oneOf(texts, got), src, { evidence });
      });
      const red = num(want.errorPct) > 0;
      chk(41, `${where}: ${label} Error % red`, red ? 'red' : 'not red', r.cells[2]?.red ? 'red' : 'not red', !!r.cells[2]?.red === red, src, { evidence });
      const j = jmeterRate(want.throughput); const got = r.cells[RATE]?.text;
      chk(44, `${where}: ${label} Throughput unit`, j.text, got, unitOf(got) === j.unit, "JMeter's Aggregate Report (RateRenderer, \"#.0\")", { evidence });
    };
    const totalRow = body.find((r) => r.total);
    if (totalRow) checkRow(totalRow, T, 17, 'Σ Total');
    for (const r of body.filter((x) => !x.total)) {
      const want = o.rows[r.sampler]; if (!want) continue;
      const label = `row '${r.sampler}'`;
      checkRow(r, want, 29, label);
      const s = slaOf(want, o.sla); const bwant = s ? `${s} (sla-badge-${s.toLowerCase()})` : 'no badge';
      const bgot = r.badge ? `${r.badge.text} (${r.badge.cls.replace('sla-badge-mini', '').trim()})` : 'no badge';
      chk(45, `${where}: ${label} SLA badge`, bwant, bgot, bgot === bwant,
        `${src}; docs/Tutorial/04-Samplers-Tab.md: no badge without a threshold, FAIL above it, WARN above 80% of it`, { evidence });
      if (full) {
        const idx = o.known.indexOf(r.sampler);
        const pal = idx >= 0 && idx % 20 < PALETTE_ECHARTS.length ? hexRgb(PALETTE_ECHARTS[idx % 20]) : null;
        const pill = p.pills[r.sampler] ?? null;
        const want2 = pal ? `${pal}, as its pill` : `as its pill (${pill})`;
        chk(46, `${where}: ${label} colour square`, want2, r.dot, r.dot === pill && (!pal || r.dot === pal),
          pal ? "ECharts' default palette (docs/Tutorial/06-Filter-Bar.md: ECharts' own nine colors, then eleven more), at the sampler's place in the known samplers" : "the sampler's filter pill (its place is past ECharts' 9 colours)", { evidence });
        const parent = o.children[r.sampler];
        const wantT = parent ? `${r.sampler} (child of ${parent}), indented 24px` : `${r.sampler}, not indented`;
        const gotT = `${r.title}${r.indent ? `, indented ${r.indent}` : ', not indented'}`;
        chk(47, `${where}: ${label} indent and title`, wantT, gotT, wantT === gotT, o.failed ? 'results.jtl: the row that holds the sub-result (scripts/suite/nesting.mjs)' : src, { evidence });
      }
    }
  }
  function checkTrends(prev, cur, p, where, evidence) {
    const pairs = [['trendSamples', 'totalSamples', 'up'], ['trendErrorRate', 'overallErrorRate', 'down'], ['trendAvgRT', 'avgResponseTime', 'down'],
      ['trendP95', 'p95', 'down'], ['trendThroughput', 'overallThroughput', 'up'], ['trendErrors', 'totalErrors', 'down']];
    for (const [el, f, good] of pairs) {
      const d = num(cur[f]) - num(prev[f]);
      let want;
      if (Math.abs(d) < 0.01) want = '(none)';
      else { const up = d > 0; want = `${up ? '▲' : '▼'} ${good === 'up' ? (up ? 'up-good' : 'down-bad') : (up ? 'up-bad' : 'down-good')}`; }
      const g = p.trends[el];
      const got = g.text ? `${g.text} ${g.cls.replace('card-trend', '').trim()}` : '(none)';
      chk(10, `${where}: ${el} (${f} ${prev[f]} to ${cur[f]})`, want, got, want === got, 'docs/Tutorial/02-Summary-Tab.md: against the previous update, green when it moves the good way; no arrow under a 0.01 change (inventory LID-C-034)', { evidence });
    }
  }

  // Two rates can be the same and still differ in a double's last digit: 44 bytes in 27.83 s and 40 bytes in 25.3 s
  // (seen 2026-12-26). Nobody can say which of the two comes first, so either order is right.
  const tied = (a, b) => Math.abs(a - b) <= 1e-12 * Math.max(Math.abs(a), Math.abs(b));

  // Interactions on the Samplers tab: sort, search, columns, children, CSV.
  async function checkInteractions(page, o, where, evidence, csvDir, reload) {
    const labels = Object.keys(o.rows);
    const val = (l, k) => { const r = o.rows[l]; return k === 'name' ? l.toLowerCase() : num(r[{ errorRate: 'errorPct', avg: 'mean' }[k] || k]); };
    // Sort: every column, a first click ascending and the second descending (docs/Tutorial/04-Samplers-Tab.md);
    // Sampler last and three times, so the table ends as it began (by name, ascending).
    for (const k of [...SORT_KEYS, 'name']) {
      for (let round = 0; round < (k === 'name' ? 3 : 2); round++) {
        await page.click(`#samplerTable thead th[onclick="doSort('${k}')"]`);
        const p = await read(page);
        const asc = round !== 1;
        const body = p.rows.filter((r) => !r.noData);
        const names = body.filter((r) => !r.total).map((r) => r.sampler);
        let broken = null;
        for (let i = 1; i < names.length && !broken; i++) {
          const a = val(names[i - 1], k); const b = val(names[i], k);
          const c = k === 'name' ? a.localeCompare(b) : tied(a, b) ? 0 : a - b;
          if (asc ? c > 0 : c < 0) broken = `${names[i - 1]} before ${names[i]}`;
        }
        const th = p.head.find((h, i) => i === (k === 'name' ? 0 : SORT_KEYS.indexOf(k) + 1));
        const mark = asc ? 'sorted-asc' : 'sorted-desc';
        const others = p.head.filter((h) => h !== th && /sorted-/.test(h.cls)).length;
        chk(49, `${where}: sort by ${k} ${asc ? 'ascending' : 'descending'}`, `Σ Total first, ${names.length} rows in order, header ${mark}`,
          broken || body[0]?.total !== true || !th?.cls.includes(mark) || others || names.length !== labels.length
            ? `${body[0]?.total ? 'Σ Total first' : 'Σ Total not first'}; ${broken || 'in order'}; header '${th?.cls}'; ${others} other headers marked; ${names.length} rows` : `as expected (${names.length} rows)`,
          !broken && body[0]?.total === true && th?.cls.includes(mark) && !others && names.length === labels.length,
          k === 'name' ? "the names' locale order (localeCompare of the lower-case names, docs: the browser's locale rules)" : `${o.source}: the column's values`, { evidence });
      }
    }
    // Search: terms that test case, markup, quotes, backslashes and a term nothing holds.
    const terms = new Set();
    const first = labels.find((l) => /[a-z]/i.test(l));
    if (first) terms.add(first.slice(0, Math.min(6, first.length)).toUpperCase());
    for (const l of labels) { for (const m of [/<b>/, /"[^"]+"/, /C:\\[a-z]+/i, /step/i, /[^\x00-\x7f]/]) { const x = m.exec(l); if (x) terms.add(x[0].length > 1 ? x[0] : l.slice(0, 3)); } }
    terms.add('zz-no-such-sampler-zz');
    for (const term of terms) {
      await page.fill('#samplerSearch', term);
      const p = await read(page);
      const got = p.rows.filter((r) => !r.noData && !r.total).map((r) => r.sampler).sort();
      const want = labels.filter((l) => l.toLowerCase().includes(term.toLowerCase())).sort();
      const totalFirst = p.rows[0]?.total === true;
      chk(50, `${where}: search ${JSON.stringify(term)}`, `Σ Total and ${want.length}: ${want.join(', ') || 'none'}`,
        `${totalFirst ? 'Σ Total' : 'no Σ Total'} and ${got.length}: ${got.join(', ') || 'none'}`, totalFirst && got.join('\n') === want.join('\n'),
        'docs/Tutorial/04-Samplers-Tab.md: case-insensitive, by name; the names of the oracle', { evidence });
    }
    await page.fill('#samplerSearch', '');
    // Columns menu: each column hidden in turn; then kept after a redraw.
    for (let i = 0; i < MENU_KEYS.length; i++) {
      await page.click('button[title="Toggle columns"]');
      await page.locator('#colMenu label').nth(i).locator('input').uncheck();
      const check = async (when) => {
        const p = await read(page);
        const rowsBad = p.rows.filter((r) => !r.noData && r.cells.some((c, j) => c.shown === (j === i)));
        const headBad = p.head.filter((h, j) => j > 0 && h.shown === (j - 1 === i));
        chk(51, `${where}: Columns menu hides ${COLS[i]} (${when})`, `${COLS[i]} hidden in the header and ${p.rows.length} rows, the other ${COLS.length - 1} shown`,
          rowsBad.length || headBad.length ? `${headBad.length} headers and ${rowsBad.length} rows wrong` : 'as expected', !rowsBad.length && !headBad.length,
          'docs/Tutorial/04-Samplers-Tab.md: hidden from the header and all data rows', { evidence });
      };
      await check('at once');
      await page.evaluate(() => renderSamplerTable());
      await check('after a redraw');
      await page.locator('#colMenu label').nth(i).locator('input').check();
      await page.click('button[title="Toggle columns"]');
    }
    // "State persists in localStorage": one column hidden, the page reloaded, the run sent again.
    {
      const i = 6;
      await page.click('button[title="Toggle columns"]'); await page.locator('#colMenu label').nth(i).locator('input').uncheck();
      await reload();
      const p = await read(page);
      const rowsBad = p.rows.filter((r) => !r.noData && r.cells.some((c, j) => c.shown === (j === i)));
      const headBad = p.head.filter((h, j) => j > 0 && h.shown === (j - 1 === i));
      chk(51, `${where}: Columns menu hides ${COLS[i]} (after a reload)`, `${COLS[i]} hidden in the header and ${p.rows.length} rows, the other ${COLS.length - 1} shown`,
        rowsBad.length || headBad.length ? `${headBad.length} headers and ${rowsBad.length} rows wrong` : 'as expected', !rowsBad.length && !headBad.length,
        'docs/Tutorial/04-Samplers-Tab.md: state persists in localStorage', { evidence });
      await page.click('button[title="Toggle columns"]'); await page.locator('#colMenu label').nth(i).locator('input').check();
      await page.click('button[title="Toggle columns"]');
    }
    // Hide / Show Children
    const kids = labels.filter((l) => o.children[l]);
    if (kids.length) {
      await page.click('#btnToggleChildren');
      let p = await read(page);
      const shownNow = p.rows.filter((r) => !r.noData && !r.total).map((r) => r.sampler);
      const wrongHide = kids.filter((k) => shownNow.includes(k)); const lost = labels.filter((l) => !o.children[l] && !shownNow.includes(l));
      chk(48, `${where}: Hide Children`, `the ${kids.length} steps hidden (${kids.join(', ')}), ${labels.length - kids.length} rows kept, the button 'Show Children'`,
        `${wrongHide.length} steps still shown, ${lost.length} other rows lost, the button '${p.childrenBtn}'`, !wrongHide.length && !lost.length && p.childrenBtn === 'Show Children',
        o.failed ? "results.jtl: the transaction steps (--children) under their parents" : o.source, { evidence });
      await page.click('#btnToggleChildren');
      p = await read(page);
      const back = p.rows.filter((r) => !r.noData && !r.total).map((r) => r.sampler);
      chk(48, `${where}: Show Children`, `all ${labels.length} rows, the button 'Hide Children'`, `${back.length} rows, the button '${p.childrenBtn}'`,
        back.length === labels.length && p.childrenBtn === 'Hide Children', o.source, { evidence });
    }
    // Export CSV: as it is, then with a search, a hidden column and the steps hidden: the same file.
    const download = async (name) => {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.table-toolbar button:has-text("Export CSV")')]);
      const file = path.join(csvDir, name); await dl.saveAs(file);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(file, 'utf8'), file };
    };
    const plain = await download('samplers-plain.csv');
    await page.fill('#samplerSearch', labels[0].slice(0, 2));
    await page.click('button[title="Toggle columns"]'); await page.locator('#colMenu label').nth(3).locator('input').uncheck();
    await page.click('button[title="Toggle columns"]');
    if (kids.length) await page.click('#btnToggleChildren');
    const filtered = await download('samplers-filtered.csv');
    await page.fill('#samplerSearch', '');
    await page.click('button[title="Toggle columns"]'); await page.locator('#colMenu label').nth(3).locator('input').check();
    await page.click('button[title="Toggle columns"]');
    if (kids.length) await page.click('#btnToggleChildren');
    const csvEv = rel(plain.file);
    const parsed = parseCsv(plain.text);
    const headWant = ['Sampler', ...COLS];
    const lines = parsed.slice(1).map((r) => r[0]);
    const codeOrder = [...labels].sort(); const localeOrder = [...labels].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const orderOk = lines.join('\n') === codeOrder.join('\n') || lines.join('\n') === localeOrder.join('\n');
    const nameOk = /^live-samplers_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.csv$/.test(plain.name);
    const quoted = plain.text.split('\n').every((l) => /^"([^"]|"")*"(,"([^"]|"")*")*$/.test(l));
    chk(52, `${where}: Export CSV`, `live-samplers_<UTC time>.csv, every cell quoted, ${headWant.length} headers, ${labels.length} lines sorted by name, no Σ Total`,
      `${plain.name}${quoted ? ', every cell quoted' : ', a cell not quoted'}, ${parsed[0]?.length} headers${parsed[0]?.join('|') === headWant.join('|') ? '' : ' (' + parsed[0]?.join(', ') + ')'}, ${lines.length} lines${orderOk ? ' sorted by name' : ' in another order: ' + lines.join(', ')}${lines.includes('Σ Total') ? ', with Σ Total' : ''}`,
      nameOk && quoted && parsed[0]?.join('|') === headWant.join('|') && lines.length === labels.length && orderOk && !lines.includes('Σ Total'),
      'docs/Tutorial/04-Samplers-Tab.md: every sampler, all 14 columns, no Σ Total, quoted fields', { evidence: csvEv,
        note: orderOk ? (lines.join('\n') === codeOrder.join('\n') && codeOrder.join('\n') !== localeOrder.join('\n') ? 'sorted by code units, where the table sorts by the locale' : '') : '' });
    let csvBad = [];
    for (const r of parsed.slice(1)) {
      const want = o.rows[r[0]]; if (!want) continue;
      COL_KEYS.forEach((k, i) => { const texts = csvTexts(k, want[k]); if (!texts.includes(r[i + 1])) csvBad.push(`'${r[0]}' ${headWant[i + 1]}: expected ${exp(texts)}, got ${r[i + 1]}`); });
      chk(53, `${where}: Export CSV line '${r[0]}'`, 'every cell in the CSV format', csvBad.length ? csvBad.join('; ') : `all ${COLS.length} cells`, !csvBad.length,
        `${o.source}; the CSV's formats (inventory LID-C-039: no grouping, the mean cut, throughput per second with five decimals, KB/s two decimals)`, { evidence: csvEv });
      csvBad = [];
    }
    chk(54, `${where}: Export CSV with a search, a hidden column and the steps hidden`, 'the same file', filtered.text === plain.text ? 'the same file' : 'a different file',
      filtered.text === plain.text, 'docs/Tutorial/04-Samplers-Tab.md: including rows and columns hidden in the table', { evidence: rel(filtered.file) });
  }

  // A view: a new page, the messages in order, then the reads.
  async function view(o, catchup, label, { samplersFirst = false, interactions = false, shots = false, updates = null, expect = null } = {}) {
    const page = await open();
    const where = label.startsWith('state ') ? label : `${scope}, ${label}`;   // a state is not the run
    if (samplersFirst) await tab(page, 'samplers');
    await sendToPage(page, 'catchup', wireCatchup(catchup));
    await settled(page);
    const shot = async (f) => { if (shots) { await page.screenshot({ path: path.join(evDir, f), fullPage: true }); } return shots ? ev(f) : null; };
    let p = await read(page);
    const e1 = await shot(`${label.replace(/[^a-z0-9]+/gi, '-')}-summary.png`);
    if (!samplersFirst) { checkCards(o, p, where, e1); checkErrors(o, p, where, e1); }
    if (!samplersFirst) await tab(page, 'samplers');
    p = await read(page);
    const e2 = await shot(`${label.replace(/[^a-z0-9]+/gi, '-')}-samplers.png`);
    checkTable(o, p, where, e2, { full: !samplersFirst });
    if (expect) checkHandWritten(expect, page, label);
    const reload = async () => {
      await page.reload();
      await page.waitForFunction(() => window.S && S.connected && S.timestamps.length > 0, null, { timeout: 15000 });
      await sendToPage(page, 'catchup', wireCatchup(catchup)); await settled(page); await tab(page, 'samplers');
    };
    if (interactions && Object.keys(o.rows).length) await checkInteractions(page, o, where, e2, evDir, reload);
    if (updates && updates.length) {
      let prev = catchup.cumulativeStats || {};
      await tab(page, 'summary');
      for (const [i, u] of updates.entries()) {
        await sendToPage(page, 'bucket', { cumulative: u, testRunning: catchup.testRunning !== false });
        const q = await read(page);
        checkTrends(prev, u, q, `${where}, update ${i + 1} of ${updates.length}`, e1);
        prev = u;
      }
    }
    await page.close();
  }
  function checkHandWritten(expect, page, label) {
    // The suite's formats against the texts the state writes out by hand.
    for (const [k, want] of Object.entries(expect)) {
      const [fmt, v] = k.split('(');
      const value = Number(v.replace(')', ''));
      const got = FMT[fmt] ? FMT[fmt](value) : `no format ${fmt}`;
      add({ checkId: id(59), where: `${scope}, ${label}: FMT.${k}`, expected: want, actual: got, status: got === want ? 'pass' : 'checker-error',
        oracle: 'the texts the state writes out by hand from the docs', evidence: null,
        note: got === want ? '' : "the suite's own format is wrong, so its L3 lines cannot be trusted" });
    }
  }

  try {
    // 1. The real run, if the folder has one.
    const finalFile = runDir ? path.join(runDir, 'dashboard-final.json') : null;
    if (finalFile && fs.existsSync(finalFile)) {
      let catchup = null; let agg = null;
      try { catchup = JSON.parse(fs.readFileSync(finalFile, 'utf8')); } catch { catchup = null; }
      try { agg = JSON.parse(fs.readFileSync(aggFile, 'utf8')); } catch { agg = null; }
      if (!catchup || catchup.testRunning !== false || !agg?.plan?.total || !agg?.plan?.samplers || !jtl) {
        add({ checkId: id(16), where: `${scope}: the real run`, expected: 'dashboard-final.json taken after the end, jmeter-aggregate.json, results.jtl', actual: !catchup ? 'no readable catch-up' : catchup.testRunning !== false ? 'the catch-up was taken while the run went on' : 'no JMeter calculator output',
          status: 'skip', oracle: '', evidence: null, note: 'L3 reads the real run only from a finished run\'s folder' });
      } else {
        // The catch-up's columns decoded, as the page does.
        if (catchup.samplerStats?.cols) catchup.samplerStats = Object.fromEntries(Object.entries(catchup.samplerStats.rows).map(([n, r]) => [n, Object.fromEntries(catchup.samplerStats.cols.map((c, i) => [c, r[i]]))]));
        for (const b of [...(catchup.recentBuckets || []), ...(catchup.overviewBuckets || [])]) if (b.samplers?.cols) b.samplers = Object.fromEntries(Object.entries(b.samplers.rows).map(([n, r]) => [n, Object.fromEntries(b.samplers.cols.map((c, i) => [c, r[i]]))]));
        const o = runOracle({ agg, catchup, jtl });
        // The updates a tab open during the run received, from the probe's recording.
        let updates = [];
        const sse = path.join(runDir, 'sse.ndjson');
        if (fs.existsSync(sse)) {
          updates = fs.readFileSync(sse, 'utf8').split('\n').filter((l) => l.trim()).map((l) => { try { return JSON.parse(l); } catch { return null; } })
            .filter((e) => e && e.ev === 'bucket' && e.phase === 'live' && e.cumulative).map((e) => e.cumulative);
        }
        await view(o, catchup, 'a tab opened after the run', { interactions: true, shots: true, updates });
        await view(o, catchup, 'the Samplers tab open when the catch-up arrives', { samplersFirst: true });
      }
    }
    // 2. The hand-made states.
    if (statesDir) {
      const files = fs.readdirSync(statesDir).filter((f) => f.endsWith('.json')).sort();
      for (const f of files) {
        const state = JSON.parse(fs.readFileSync(path.join(statesDir, f), 'utf8'));
        state.name = state.name || f;
        const o = stateOracle(state);
        await view(o, state.catchup, `state ${state.name}`, { interactions: !!state.interactions, updates: state.updates || null, expect: state.expect || null });
        if (state.samplersFirst) await view(o, state.catchup, `state ${state.name}, the Samplers tab open when the catch-up arrives`, { samplersFirst: true });
      }
    }
    add({ checkId: id(61), where: `${scope}: every page L3 opened`, expected: 'no error', actual: pageErrors.length ? pageErrors.slice(0, 3).join(' | ') : 'none',
      status: pageErrors.length ? 'fail' : 'pass', oracle: "the page's own errors and console.error lines (as tests/playwright/fixtures.js counts them)", evidence: null });
  } finally {
    await context.close(); await browser.close(); await server.close();
  }
  return faultNotes;
}

function parseCsv(text) {
  const out = []; let row = []; let f = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); out.push(row); row = []; f = ''; } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); out.push(row); }
  return out;
}
// made with love for performance testing
