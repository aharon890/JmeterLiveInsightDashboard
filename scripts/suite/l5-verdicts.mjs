// The LID suite, family L5: the verdicts. lid-suite.mjs imports it (--families L5).
//
// SLA. LID judges every sampler row, on its cumulative P95 and its cumulative error %, against the
// two thresholds the run set (live.dashboard.sla.default.p95 and .errorRate, off when 0 or below).
// The written rule (docs/FEATURES.md "SLA Evaluation", docs/Tutorial/04-Samplers-Tab.md):
//   FAIL   the value exceeds the threshold
//   WARN   above 80 % of the threshold, up to the threshold (exactly the threshold is WARN)
//   PASS   otherwise; exactly 80 % is PASS (the docs say "under 80 %" and "between 80 % and 100 %",
//          which leaves exactly 80 % open; LID's code and the map's reading give PASS there)
// The suite works the rule out in exact fractions, from the thresholds as they were typed and from
// JMeter's numbers over the results file, so no rounding of its own sits on an edge. Checked:
//   - the thresholds the run set reach the dashboard (slaConfig);
//   - each final verdict of each row, P95 and error %, against JMeter's P95 and error % of the row
//     (jmeter-aggregate.json, the Aggregate Report's file view);
//   - the rows judged: every label of the results file, transaction steps too, with a verdict for
//     each metric that has a threshold and none for the other; no verdict at all with neither;
//   - every verdict of every update while the run went on: LID counts a sampler's samples in the
//     order they reach it, which for a sampler of one thread is the order of the results file, so
//     what it had counted is a prefix of that sampler's rows, at least the ones whose slot had
//     closed and at most the ones that had ended by the moment the update was built (the bounds of
//     L2). The verdict must be the rule's over one of those prefixes; where the bounds agree, that
//     is one verdict;
//   - that the run reached PASS, WARN and FAIL and both edges (a value exactly at 80 % and one
//     exactly at the threshold) for each metric with a threshold: a run that does not cannot show
//     the rule, so the lines say so (skip, or a checker error with --l5-require).
// Apdex. LID's badge is documented to read what JMeter's HTML report reads as its Apdex Total
// (docs/FEATURES.md "Apdex Score"). Checked: the final score against the report built from the same
// results file (jmeter -g; content/js/dashboard.js), to the report's printed 3 decimals and exactly;
// the T and F the dashboard used against the report's; the score by the documented formula over the
// results file (every row, steps included, an empty transaction left out); that formula against the
// report itself (the docs' claim that the two are one rule); every update's score between its two
// bounds.
import fs from 'node:fs';
import path from 'node:path';

const id = (n) => `LID-L5-${String(n).padStart(3, '0')}`;
export const L5_DEF = {
  [id(1)]: 'the SLA thresholds the run set reach the dashboard (slaConfig)',
  [id(2)]: "final P95 verdict of each row = the written rule over JMeter's P95 of the row",
  [id(3)]: "final error-rate verdict of each row = the written rule over JMeter's error % of the row",
  [id(4)]: 'the final verdicts cover every row of the results file, with one verdict a metric that has a threshold',
  [id(5)]: "each update's P95 verdict of each row = the rule over what LID had counted (between the update's bounds)",
  [id(6)]: "each update's error-rate verdict of each row = the rule over what LID had counted (between the update's bounds)",
  [id(7)]: 'the run reached PASS, WARN and FAIL for each metric with a threshold',
  [id(8)]: 'the run holds both edges (exactly 80 % of the threshold, exactly the threshold) for each metric with a threshold',
  [id(9)]: "final Apdex = JMeter's HTML report's Apdex Total, to the report's printed 3 decimals",
  [id(10)]: "final Apdex = JMeter's HTML report's Apdex Total, exactly",
  [id(11)]: "the Apdex T and F the dashboard used = the report's",
  [id(12)]: 'final Apdex = the documented formula over the results file (every row, steps included, empty transactions left out)',
  [id(13)]: "the documented Apdex formula over the results file = JMeter's report (the docs' claim)",
  [id(14)]: "each update's Apdex lies between its two bounds",
};
const ORACLE = {
  rule: 'the written rule (docs/FEATURES.md SLA Evaluation: FAIL above the threshold, WARN above 80 % of it, PASS otherwise), in exact fractions',
  agg: "the rule over JMeter's calculator (SamplingStatCalculator, file view) over results.jtl, scripts/perf/jmeter-aggregate.groovy",
  live: 'the rule over the prefixes of the row in results.jtl between the update\'s bounds (at least the samples of the closed slots, at most the samples ended by its build time)',
  report: "JMeter's HTML report of results.jtl (jmeter -g), content/js/dashboard.js, APDEX table, overall",
  formula: 'docs/FEATURES.md Apdex Score over results.jtl: (satisfied + tolerating / 2) / total, every row, an empty transaction left out',
};

// --- the rule, in exact fractions ------------------------------------------------------------
// A decimal text (or a number) as a fraction [numerator, denominator] of BigInts, denominator > 0.
export function frac(v) {
  const m = /^\s*([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?\s*$/.exec(String(v));
  if (!m || (m[2] === '' && (m[3] || '') === '')) return null;
  const digits = (m[2] || '0') + (m[3] || '');
  let num = BigInt(digits) * (m[1] === '-' ? -1n : 1n);
  let den = 10n ** BigInt((m[3] || '').length);
  const e = Number(m[4] || 0);
  if (e > 0) num *= 10n ** BigInt(e); else if (e < 0) den *= 10n ** BigInt(-e);
  return [num, den];
}
const cmp = (a, b) => { const d = a[0] * b[1] - b[0] * a[1]; return d > 0n ? 1 : d < 0n ? -1 : 0; };
const on = (t) => t && t[0] > 0n;   // a threshold of 0 or below is off (LiveAggregator.buildSlaStatus)
// FAIL above the threshold, WARN above 80 % of it, PASS otherwise. Returns the verdict and the edge.
export function rule(value, t) {
  const t80 = [t[0] * 8n, t[1] * 10n];
  const c = cmp(value, t); const c80 = cmp(value, t80);
  return { verdict: c > 0 ? 'FAIL' : c80 > 0 ? 'WARN' : 'PASS', edge: c === 0 ? 'exactly the threshold' : c80 === 0 ? 'exactly 80 % of the threshold' : null };
}
// The value of a metric over a set of rows, as a fraction: JMeter's P95, or errors x 100 / samples.
const errFrac = (e, n) => [BigInt(e) * 100n, BigInt(n)];
// Where IEEE doubles put a value exactly at 80 % of a threshold above 0.8 x threshold, LID's own
// comparison (errorRate > threshold * 0.8, LiveAggregator.buildSlaStatus) reads WARN where the
// rule's exact 80 % is PASS. A line that shows exactly that is marked known (KNOWN_FLOAT).
export const KNOWN_FLOAT = 'C-0094';
function floatWarnAt80(text, value) {
  const t = Number(text); return Number.isFinite(t) && value > t * 0.8;
}
const fracNum = (f) => Number(f[0]) / Number(f[1]);
// Above 10 s LID's percentiles read up to 0.1 % low (ExactHistogram; docs/TODO.md), so a P95 just
// over an edge above 10 s can read one verdict lower than the rule over JMeter's P95. A line that
// shows exactly that is marked known (KNOWN_HISTOGRAM).
export const KNOWN_HISTOGRAM = 'C-0095';
const LOWER = { FAIL: 'WARN', WARN: 'PASS' };
function histogramSlip(metric, value, t, got) {
  if (metric !== 'p95' || !value) return false;
  const v = fracNum(value); const r = rule(value, t).verdict;
  if (v <= 10000 || LOWER[r] !== got) return false;
  const edge = r === 'FAIL' ? fracNum(t) : 0.8 * fracNum(t);
  return v * 0.999 <= edge;
}

// --- JMeter's HTML report: the APDEX table's overall row -----------------------------------
export function reportApdex(reportDir) {
  const f = path.join(reportDir, 'content', 'js', 'dashboard.js');
  if (!fs.existsSync(f)) return null;
  const js = fs.readFileSync(f, 'utf8');
  const start = js.indexOf('createTable($("#apdexTable"), ');
  if (start < 0) return null;
  const from = start + 'createTable($("#apdexTable"), '.length;
  const end = js.indexOf(', function(index, item)', from);
  try {
    const o = JSON.parse(js.slice(from, end));
    const d = o.overall?.data;
    return d ? { apdex: d[0], T: d[1], F: d[2], items: o.items?.length ?? null, file: f } : null;
  } catch { return null; }
}
// The report prints Apdex with item.toFixed(3) (dashboard.js); the same in JavaScript here.
const printed = (x) => (typeof x === 'number' ? x.toFixed(3) : null);

const EMPTY_TX = 'Number of samples in transaction : 0';
function apdexScore(r, T, F) { return r.success && r.elapsed <= T ? 1 : r.success && r.elapsed <= F ? 0.5 : 0; }

// --- the checks ------------------------------------------------------------------------------
// ctx: { rows, events, agg, add, rel, sseFile, outDir, sla: { p95, errorRate } (texts or null),
//        reportDir, dashFinal, percentPoint, PCT, interval, clockMs (lid-suite.mjs CLOCK_MS), mutant, require,
//        apdexT, apdexF }
export function runL5(ctx) {
  const { rows, add, rel, sla, percentPoint, PCT, interval } = ctx;
  const evSse = ctx.sseFile ? rel(ctx.sseFile) : null;
  const thr = { p95: sla.p95 != null ? frac(sla.p95) : null, errorRate: sla.errorRate != null ? frac(sla.errorRate) : null };
  for (const k of ['p95', 'errorRate']) if (sla[k] != null && !thr[k]) throw new Error(`the ${k} threshold ${sla[k]} is not a number`);
  const metrics = ['p95', 'errorRate'].filter((k) => on(thr[k]));
  const stamp = (t) => (typeof t === 'number' ? new Date(t).toISOString().replace('.000Z', 'Z') : String(t));
  const events = (ctx.events || []).map((e) => ({ ...e }));
  const liveBuckets = events.filter((e) => e.ev === 'bucket' && e.phase === 'live');
  const catchups = events.filter((e) => e.ev === 'catchup');
  let dashFinal = null;
  if (ctx.dashFinal && fs.existsSync(ctx.dashFinal)) try { dashFinal = JSON.parse(fs.readFileSync(ctx.dashFinal, 'utf8')); } catch { dashFinal = null; }

  // The mutant: a copy of what the dashboard sent, with one final verdict, one live verdict, the
  // final Apdex and the thresholds changed, and one row's verdicts left out of the final tab's
  // catch-up. Every one of them must turn a line red.
  if (ctx.mutant) {
    const flip = (s) => ({ PASS: 'WARN', WARN: 'FAIL', FAIL: 'PASS' }[s] || 'FAIL');
    const fin = [...liveBuckets].reverse().find((e) => e.testRunning === false && e.slaStatus);
    const mutate = (st) => { const k = st && Object.keys(st)[0]; if (k) { const m = Object.keys(st[k])[0]; st[k] = { ...st[k], [m]: flip(st[k][m]) }; } };
    if (fin) { fin.slaStatus = JSON.parse(JSON.stringify(fin.slaStatus)); mutate(fin.slaStatus); }
    const mid = liveBuckets.filter((e) => e.testRunning !== false && e.slaStatus && Object.keys(e.slaStatus).length)[0];
    if (mid) { mid.slaStatus = JSON.parse(JSON.stringify(mid.slaStatus)); mutate(mid.slaStatus); }
    const finA = [...liveBuckets].reverse().find((e) => e.testRunning === false && e.cumulative?.apdex != null);
    if (finA) finA.cumulative = { ...finA.cumulative, apdex: finA.cumulative.apdex + 0.001 };
    if (dashFinal) {
      dashFinal = JSON.parse(JSON.stringify(dashFinal)); mutate(dashFinal.slaStatus);
      if (dashFinal.cumulativeStats?.apdex != null) dashFinal.cumulativeStats.apdex += 0.001;
      const rows0 = Object.keys(dashFinal.slaStatus || {}); if (rows0.length > 1) delete dashFinal.slaStatus[rows0[rows0.length - 1]];
      if (dashFinal.slaConfig) dashFinal.slaConfig = Object.fromEntries(Object.entries(dashFinal.slaConfig).map(([k, v]) => [k, v + 1]));
    }
  }

  // The rows in the order of the results file, by label; a step's moment is its parent's.
  const byLabel = new Map();
  rows.forEach((r, i) => { r.i = i; if (!byLabel.has(r.label)) byLabel.set(r.label, []); byLabel.get(r.label).push(r); });
  const labels = [...byLabel.keys()].sort();
  const valueOf = (metric, rs) => {
    if (!rs.length) return null;
    if (metric === 'errorRate') return errFrac(rs.filter((r) => !r.success).length, rs.length);
    return frac(String(percentPoint(rs.map((r) => r.elapsed).sort((a, b) => a - b), PCT.p95)));
  };
  const metricName = { p95: 'P95', errorRate: 'error rate' };

  // --- L5-001: the thresholds reach the dashboard --------------------------------------------
  const cfgSources = [];
  for (const c of catchups) if ('slaConfig' in c) cfgSources.push([`${c.phase === 'late' ? 'catch-up after the end' : 'first catch-up'} (stream)`, c.slaConfig || {}, evSse]);
  if (dashFinal) cfgSources.push(['dashboard-final.json', dashFinal.slaConfig || {}, rel(ctx.dashFinal)]);
  const wantCfg = Object.fromEntries(metrics.map((k) => [k, fracNum(thr[k])]));
  for (const [src, cfg, ev] of cfgSources) {
    const same = Object.keys(wantCfg).length === Object.keys(cfg).length && Object.entries(wantCfg).every(([k, v]) => cfg[k] === v);
    add({ checkId: id(1), where: `${src}: slaConfig`, expected: metrics.length ? JSON.stringify(wantCfg) : '{} (both thresholds off)', actual: JSON.stringify(cfg),
      status: same ? 'pass' : 'fail', oracle: 'the thresholds the run was started with (-J or the element)', evidence: ev });
  }
  if (!cfgSources.length) add({ checkId: id(1), where: 'the catch-ups', expected: 'a catch-up with slaConfig', actual: 'none recorded', status: 'skip', oracle: '',
    note: 'record the run with the probe of this suite (scripts/perf/sse-probe.mjs keeps slaConfig since L5)' });

  // --- L5-002 to 004: the final verdicts -----------------------------------------------------
  const finalUpdate = [...liveBuckets].reverse().find((e) => e.testRunning === false && e.slaStatus);
  const late = catchups.find((e) => e.phase === 'late' && e.slaStatus);
  const finalSources = [];
  if (finalUpdate) finalSources.push(['final update', finalUpdate.slaStatus, evSse]);
  if (late) finalSources.push(['catch-up after the end', late.slaStatus, evSse]);
  if (dashFinal?.slaStatus) finalSources.push(['dashboard-final.json', dashFinal.slaStatus, rel(ctx.dashFinal)]);
  const aggRows = ctx.agg?.file?.samplers || null;
  const reached = { p95: new Set(), errorRate: new Set() }; const edges = { p95: new Set(), errorRate: new Set() };
  const finalWant = {};   // label -> metric -> {verdict, edge, value}
  for (const label of labels) {
    finalWant[label] = {};
    for (const m of metrics) {
      let value; let src;
      const a = aggRows?.[label];
      if (a && m === 'p95' && typeof a.p95 === 'number') { value = frac(String(a.p95)); src = 'agg'; }
      else if (a && m === 'errorRate' && Number.isInteger(a.errors) && a.samples > 0) { value = errFrac(a.errors, a.samples); src = 'agg'; }
      else { value = valueOf(m, byLabel.get(label)); src = 'jtl'; }
      const r = rule(value, thr[m]);
      finalWant[label][m] = { ...r, value, src };
      reached[m].add(r.verdict); if (r.edge) edges[m].add(r.edge);
    }
  }
  if (!finalSources.length) {
    add({ checkId: id(2), where: 'the final verdicts', expected: 'a final update or catch-up with slaStatus', actual: 'none recorded', status: metrics.length ? 'fail' : 'skip',
      oracle: ORACLE.agg, evidence: evSse, note: metrics.length ? '' : 'no threshold, and no recording of the statuses' });
  }
  for (const [src, st, ev] of finalSources) {
    const got = st || {};
    const extra = Object.keys(got).filter((x) => !byLabel.has(x)); const missing = metrics.length ? labels.filter((x) => !got[x]) : [];
    const wrongKeys = Object.entries(got).filter(([, v]) => JSON.stringify(Object.keys(v || {}).sort()) !== JSON.stringify([...metrics].sort())).map(([k]) => k);
    add({ checkId: id(4), where: `${src}: the rows judged`, expected: metrics.length ? `${labels.length} rows, each with ${metrics.join(' and ')}` : 'no verdict (both thresholds off)',
      actual: metrics.length || Object.keys(got).length ? (missing.length || extra.length || wrongKeys.length
        ? `missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'}; other metrics: ${wrongKeys.join(', ') || 'none'}` : `${Object.keys(got).length} rows, each with ${metrics.join(' and ')}`) : 'no verdict',
      status: missing.length || extra.length || wrongKeys.length ? 'fail' : 'pass', oracle: ORACLE.rule, evidence: ev });
    for (const label of labels) {
      for (const m of metrics) {
        const w = finalWant[label][m]; const g = got[label]?.[m] ?? null;
        const known = g === 'WARN' && w.verdict === 'PASS' && w.edge === 'exactly 80 % of the threshold' && floatWarnAt80(sla[m], fracNum(w.value)) ? KNOWN_FLOAT
          : g !== w.verdict && histogramSlip(m, w.value, thr[m], g) ? KNOWN_HISTOGRAM : null;
        add({ checkId: m === 'p95' ? id(2) : id(3), where: `${src}: row '${label}' ${metricName[m]} ${fmtValue(m, w.value)} against ${sla[m]}${w.edge ? ' (' + w.edge + ')' : ''}`,
          expected: w.verdict, actual: g, status: g === w.verdict ? 'pass' : 'fail', oracle: w.src === 'agg' ? ORACLE.agg : ORACLE.rule, evidence: ev, known });
      }
    }
  }

  // --- L5-005, 006: every verdict while the run went on --------------------------------------
  const top = rows.filter((r) => r.top);
  const slotOf = (r) => Math.floor(r.at / interval);
  let liveChecked = 0;
  for (const e of liveBuckets) {
    if (e.testRunning === false || !e.slaStatus || e.ts == null || !e.cumulative || !(e.cumulative.totalSamples > 0)) continue;
    const kClosed = Math.floor(e.ts / interval);
    const A = top.filter((r) => slotOf(r) <= kClosed);
    const now = (A.length ? Math.min(...A.map((r) => r.ts)) : Infinity) + e.cumulative.elapsedTime + (ctx.clockMs || 0);
    const where0 = `update received ${stamp(e.t)} (slots closed through ${stamp(e.ts)})`;
    for (const label of labels) {
      const rs = byLabel.get(label);
      // The fewest rows LID can have counted: every row up to the last one whose slot had closed;
      // the most: the rows before the first one that had not ended by the build time.
      let kMin = 0; rs.forEach((r, j) => { if (slotOf(r) <= kClosed) kMin = j + 1; });
      let kMax = rs.findIndex((r) => r.at > now); if (kMax < 0) kMax = rs.length;
      const lo = Math.min(kMin, kMax); const hi = Math.max(kMin, kMax);
      for (const m of metrics) {
        const allowed = new Map();   // verdict -> example prefix length
        for (let k = lo; k <= hi; k++) {
          const v = k === 0 ? null : rule(valueOf(m, rs.slice(0, k)), thr[m]).verdict;
          if (!allowed.has(v)) allowed.set(v, k);
        }
        const g = e.slaStatus[label]?.[m] ?? null;
        const exp = [...allowed.keys()].map((v) => v ?? 'no verdict yet').join(' or ');
        let known = null;
        if (!allowed.has(g) && g === 'WARN' && allowed.has('PASS')) {
          // exactly 80 % at one of the prefixes, read as WARN by doubles: the known difference
          for (let k = Math.max(lo, 1); k <= hi; k++) {
            const val = valueOf(m, rs.slice(0, k)); const r = rule(val, thr[m]);
            if (r.edge === 'exactly 80 % of the threshold' && floatWarnAt80(sla[m], fracNum(val))) { known = KNOWN_FLOAT; break; }
          }
        }
        if (!allowed.has(g) && !known && g) {
          for (let k = Math.max(lo, 1); k <= hi; k++) if (histogramSlip(m, valueOf(m, rs.slice(0, k)), thr[m], g)) { known = KNOWN_HISTOGRAM; break; }
        }
        add({ checkId: m === 'p95' ? id(5) : id(6), where: `${where0}: row '${label}' ${metricName[m]} (counted ${lo === hi ? lo : lo + ' to ' + hi} of its rows)`,
          expected: exp, actual: g ?? 'no verdict yet', status: allowed.has(g) ? 'pass' : 'fail', oracle: ORACLE.live, evidence: evSse, known,
          note: kMin > kMax ? 'the bounds crossed (a late sample); every prefix between them was allowed' : '' });
        liveChecked++;
      }
    }
  }
  if (metrics.length && !liveChecked) {
    for (const m of metrics) add({ checkId: m === 'p95' ? id(5) : id(6), where: 'every update while the run went on', expected: 'updates with slaStatus', actual: 'none recorded',
      status: 'skip', oracle: ORACLE.live, evidence: evSse, note: 'record with SSE_PROBE_FULL_SLOTS=1 and this suite\'s probe; or the run ended before its first update' });
  }

  // --- L5-007, 008: what the run reached -----------------------------------------------------
  for (const m of metrics) {
    const all = ['PASS', 'WARN', 'FAIL'].every((v) => reached[m].has(v));
    add({ checkId: id(7), where: `the run's final ${metricName[m]} verdicts by the rule`, expected: 'PASS, WARN and FAIL', actual: [...reached[m]].sort().join(', '),
      status: all ? 'pass' : ctx.require ? 'checker-error' : 'skip', oracle: ORACLE.rule, note: all ? '' : 'this run does not reach every verdict, so it cannot show all of the rule' });
    const both = edges[m].size === 2;
    add({ checkId: id(8), where: `the run's final ${metricName[m]} values against ${sla[m]}`, expected: 'exactly 80 % of the threshold and exactly the threshold',
      actual: edges[m].size ? [...edges[m]].sort().join('; ') : 'neither edge', status: both ? 'pass' : ctx.require ? 'checker-error' : 'skip', oracle: ORACLE.rule,
      note: both ? '' : 'this run does not hold both edges' });
  }

  // --- L5-009 to 014: Apdex ------------------------------------------------------------------
  const rep = ctx.reportDir ? reportApdex(ctx.reportDir) : null;
  const finA = [...liveBuckets].reverse().find((e) => e.testRunning === false && e.cumulative);
  const aSources = [];
  if (finA?.cumulative) aSources.push(['final update', finA.cumulative, evSse]);
  const lateA = catchups.find((e) => e.phase === 'late' && e.cumulative);
  if (lateA) aSources.push(['catch-up after the end', lateA.cumulative, evSse]);
  if (dashFinal?.cumulativeStats) aSources.push(['dashboard-final.json', dashFinal.cumulativeStats, rel(ctx.dashFinal)]);
  const T = rep?.T ?? ctx.apdexT ?? aSources[0]?.[1]?.apdexThreshold ?? 500;
  const F = rep?.F ?? ctx.apdexF ?? aSources[0]?.[1]?.apdexToleratedThreshold ?? 1500;
  const scored = rows.filter((r) => !(r.message || '').startsWith(EMPTY_TX));
  const formula = scored.length ? scored.reduce((s, r) => s + apdexScore(r, T, F), 0) / scored.length : null;
  const repEv = rep ? rel(rep.file) : null;
  if (!rep) {
    for (const n of [9, 10, 11, 13]) add({ checkId: id(n), where: 'the Apdex Total', expected: "JMeter's HTML report", actual: 'no report', status: 'skip', oracle: ORACLE.report,
      note: 'make it with jmeter -g results.jtl -o jmeter-report (scripts/suite/run-local.sh does), with the run\'s Apdex properties' });
  } else {
    add({ checkId: id(13), where: `results.jtl, ${scored.length} rows scored (${rows.length - scored.length} empty transactions left out), T ${T} ms, F ${F} ms`,
      expected: rep.apdex, actual: formula, status: formula !== null && Math.abs(formula - rep.apdex) <= 1e-12 ? 'pass' : 'fail', oracle: ORACLE.report, evidence: repEv,
      note: 'if this fails, the documented rule and JMeter\'s report count different rows' });
  }
  for (const [src, cum, ev] of aSources) {
    const a = cum.apdex;
    if (rep) {
      add({ checkId: id(9), where: `${src}: cumulative apdex`, expected: printed(rep.apdex), actual: printed(a), status: printed(a) === printed(rep.apdex) ? 'pass' : 'fail', oracle: ORACLE.report, evidence: ev });
      add({ checkId: id(10), where: `${src}: cumulative apdex`, expected: rep.apdex, actual: a ?? null, status: typeof a === 'number' && Math.abs(a - rep.apdex) <= 1e-12 ? 'pass' : 'fail', oracle: ORACLE.report, evidence: ev });
      add({ checkId: id(11), where: `${src}: apdexThreshold and apdexToleratedThreshold`, expected: `${rep.T} and ${rep.F}`, actual: `${cum.apdexThreshold} and ${cum.apdexToleratedThreshold}`,
        status: cum.apdexThreshold === rep.T && cum.apdexToleratedThreshold === rep.F ? 'pass' : 'fail', oracle: ORACLE.report, evidence: ev });
    }
    add({ checkId: id(12), where: `${src}: cumulative apdex (T ${T} ms, F ${F} ms)`, expected: formula, actual: a ?? null,
      status: (formula === null && a == null) || (typeof a === 'number' && formula !== null && Math.abs(a - formula) <= 1e-12) ? 'pass' : 'fail', oracle: ORACLE.formula, evidence: ev });
  }
  // Every update's Apdex between two bounds: LID had scored at least the rows whose slot had closed
  // (A) and at most those ended by the build time (B); over any set between them the score lies
  // between the one with only the lowest-scored extra rows added and the one with only the highest.
  const scoredRows = scored;
  let apdexLive = 0;
  for (const e of liveBuckets) {
    if (e.testRunning === false || e.ts == null || !e.cumulative || !(e.cumulative.totalSamples > 0)) continue;
    const kClosed = Math.floor(e.ts / interval);
    const A0 = top.filter((r) => slotOf(r) <= kClosed);
    const now = (A0.length ? Math.min(...A0.map((r) => r.ts)) : Infinity) + e.cumulative.elapsedTime + (ctx.clockMs || 0);
    const inA = scoredRows.filter((r) => slotOf(r) <= kClosed); const inB = scoredRows.filter((r) => r.at <= now);
    const setA = new Set(inA); const extra = inB.filter((r) => !setA.has(r)).map((r) => apdexScore(r, T, F)).sort((x, y) => x - y);
    const sA = inA.reduce((s, r) => s + apdexScore(r, T, F), 0); const nA = inA.length;
    let lo = Infinity; let hi = -Infinity; let canBeNone = nA === 0;
    let s = sA; for (let j = 0; j <= extra.length; j++) { if (j) s += extra[j - 1]; const n = nA + j; if (n) { lo = Math.min(lo, s / n); hi = Math.max(hi, s / n); } }
    s = sA; for (let j = 0; j <= extra.length; j++) { if (j) s += extra[extra.length - j]; const n = nA + j; if (n) { lo = Math.min(lo, s / n); hi = Math.max(hi, s / n); } }
    const a = e.cumulative.apdex;
    const ok = typeof a === 'number' ? a >= lo - 1e-12 && a <= hi + 1e-12 : canBeNone;
    add({ checkId: id(14), where: `update received ${stamp(e.t)} (slots closed through ${stamp(e.ts)}): cumulative apdex`,
      expected: Number.isFinite(lo) ? `between ${lo} and ${hi}${canBeNone ? ', or none yet' : ''}` : 'none yet', actual: a ?? 'none', status: ok ? 'pass' : 'fail', oracle: ORACLE.formula + '; the bounds of L2', evidence: evSse });
    apdexLive++;
  }
  return { metrics, liveChecked, apdexLive, report: rep };
}
function fmtValue(m, f) { const v = fracNum(f); return m === 'errorRate' ? `${+v.toFixed(6)} %` : `${+v.toFixed(3)} ms`; }
// made with love for performance testing
