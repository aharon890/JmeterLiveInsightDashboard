// The LID suite, family L6: the errors. lid-suite.mjs imports it (--families L6).
//
// What LID sends (LiveAggregator.addSample, buildErrorSummary; inventory LID-C-024, C-025): every
// failed result, sub-results included, adds one count under its response code (an empty code is
// left out) and one under its sampler name, and one record {timestamp, sampler, responseCode,
// responseMessage, requestUrl}, newest first; past live.dashboard.error.samples.max (100) the
// oldest record is dropped. A record's timestamp is the moment the result reached the dashboard.
// Total Errors (LID-C-009) counts top-level results only. The oracle is the run's results file: its
// failed rows, every row (a transaction's steps too), in the order JMeter wrote them. Checked:
//   - the final counts by response code and by sampler, against the failed rows, and each
//     sampler's count against JMeter's Aggregate Report row (file view) and its HTML report's row;
//   - the charts' sums against Total Errors: they differ by the failed transaction steps (by
//     sampler) and, by code, also by the failures that carry no response code. The lines write the
//     numbers down beside JMeter's own two totals (Decision 11, question 3);
//   - the counts by response code against JMeter's HTML report's Errors table, grouped by code
//     (the report's "Type of error" up to its first '/', an assertion's failure message as its own);
//   - the records: as many as the failed rows, up to the limit (--error-limit, as the run was
//     started with; default 100); the newest of them, newest first, each with the row's sampler,
//     code, message and URL (the results file writes "null" where a sample has no URL; LID sends
//     ""). With one thread LID receives the rows in the order of the results file, so the list is
//     the newest rows exactly; with several, as a set, cut by arrival time;
//   - each record's time: no earlier than its sample's end (a step: its transaction's end) and no
//     later than the first update that carried it (the documented rule: when the result arrived),
//     and against the sample's own time in the results file (timeStamp), which Decision 11's
//     question 3 takes as the working answer for an error's Time;
//   - every update while the run went on: its counts by code and by sampler between the update's
//     two bounds (the bounds of L2: at least the failed rows whose slot had closed, at most those
//     ended by the moment it was built), and its records the newest of what it can have counted;
//   - that the run held what the family needs (an HTTP error status, a failed assertion, a non-HTTP
//     failure, a failure with no response code, a failed transaction step, more failed rows than
//     the limit): skip, or a checker error with --l6-require.
import fs from 'node:fs';
import path from 'node:path';

const id = (n) => `LID-L6-${String(n).padStart(3, '0')}`;
export const L6_DEF = {
  [id(1)]: 'final Errors by Response Code: the codes = the response codes of the failed rows of the results file (an empty code left out)',
  [id(2)]: "final Errors by Response Code: each code's count = the failed rows with that code, every row",
  [id(3)]: 'final Errors by Sampler: the samplers = the labels with failed rows',
  [id(4)]: "final Errors by Sampler: each sampler's count = the failed rows of that label",
  [id(5)]: "final Errors by Sampler: each sampler's count = JMeter's Aggregate Report row's errors (file view)",
  [id(6)]: "final Errors by Sampler: each sampler's count = JMeter's HTML report's error count of the row",
  [id(7)]: "the charts' sum against Total Errors: Errors by Sampler = Total Errors + the failed transaction steps",
  [id(8)]: 'Errors by Response Code = Errors by Sampler less the failures with no response code',
  [id(9)]: "final Errors by Response Code = JMeter's HTML report's Errors table, grouped by response code",
  [id(10)]: 'the records kept = the failed rows, up to the limit',
  [id(11)]: "the records = the newest failed rows, newest first, with each row's sampler, code, message and URL",
  [id(12)]: "the records' times never increase down the list",
  [id(13)]: "each record's time is when its result reached the dashboard: no earlier than the sample's end, no later than the first update that carried it",
  [id(14)]: "each record's time = the sample's own time in the results file (Decision 11, question 3)",
  [id(15)]: "each update's counts by response code lie between its two bounds",
  [id(16)]: "each update's counts by sampler lie between its two bounds",
  [id(17)]: "each update's records are the newest of the failed rows between its two bounds, up to the limit",
  [id(18)]: 'the run holds every kind of error the family needs to show its rules',
};
// A failed check on a difference that waits for a decision names its candidate (lid-suite.mjs
// writes it into the line's `known` field; it still counts as failed).
export const KNOWN_BY_CODE = 'C-0111';
export const KNOWN_TIME = 'C-0112';
const ORACLE = {
  jtl: 'results.jtl: its failed rows (success false), every row, a transaction\'s steps included; LID\'s documented rule (inventory LID-C-024, C-025)',
  agg: "JMeter's calculator (SamplingStatCalculator, file view) over results.jtl, scripts/perf/jmeter-aggregate.groovy",
  report: "JMeter's HTML report of results.jtl (jmeter -g): statistics.json and content/js/dashboard.js, Errors table",
  bounds: 'results.jtl up to the moment: at least the failed rows of the closed slots, at most those ended by the update\'s build time',
  time: 'the documented rule (inventory LID-C-024: the moment the result arrived): no earlier than the row\'s end (a step: its transaction\'s), no later than the update that first carried the record',
  own: "the results file's timeStamp of the row (Decision 11 question 3's working answer: an error's Time is the sample's own time)",
};

// --- JMeter's HTML report ------------------------------------------------------------------
export function reportErrors(reportDir) {
  if (!reportDir) return null;
  const st = path.join(reportDir, 'statistics.json'); const js = path.join(reportDir, 'content', 'js', 'dashboard.js');
  if (!fs.existsSync(st) || !fs.existsSync(js)) return null;
  let stats; try { stats = JSON.parse(fs.readFileSync(st, 'utf8')); } catch { return null; }
  const text = fs.readFileSync(js, 'utf8'); const key = 'createTable($("#errorsTable"), ';
  const at = text.indexOf(key); let types = [];
  if (at >= 0) {
    const from = at + key.length; const end = text.indexOf(', function(index, item)', from);
    try { types = (JSON.parse(text.slice(from, end)).items || []).map((x) => ({ type: x.data[0], count: x.data[1] })); } catch { types = null; }
  }
  return { stats, types, statsFile: st, jsFile: js };
}

const isSuccessCode = (c) => /^[23]\d\d$/.test(c);   // JMeter's MetricUtils.isSuccessCode
const noUrl = (u) => (u == null || u === '' || u === 'null' ? '' : u);
const fields = (x) => [x.sampler, x.responseCode ?? '', x.responseMessage ?? '', noUrl(x.requestUrl)];
const rowFields = (r) => [r.label, r.code ?? '', r.message ?? '', noUrl(r.url)];
const sameFields = (rec, r) => JSON.stringify(fields(rec)) === JSON.stringify(rowFields(r));
const show = (a) => `${a[0]} | ${a[1] || '(no code)'} | ${a[2]}${a[3] ? ' | ' + a[3] : ''}`;
const countBy = (rs, f) => { const m = new Map(); for (const r of rs) { const k = f(r); if (k === null) continue; m.set(k, (m.get(k) || 0) + 1); } return m; };

// --- the checks ------------------------------------------------------------------------------
// ctx: { rows, events, agg, add, rel, sseFile, interval, clockMs, limit, reportDir, dashFinal,
//        child (the steps' regex or null), mutant, require }
export function runL6(ctx) {
  const { rows, add, rel, interval } = ctx;
  const clock = ctx.clockMs || 0;
  const limit = ctx.limit ?? 100;
  const evSse = ctx.sseFile ? rel(ctx.sseFile) : null;
  const stamp = (t) => (typeof t === 'number' ? new Date(t).toISOString() : String(t));
  const events = (ctx.events || []).map((e) => ({ ...e }));
  const liveBuckets = events.filter((e) => e.ev === 'bucket' && e.phase === 'live');
  let dashFinal = null;
  if (ctx.dashFinal && fs.existsSync(ctx.dashFinal)) try { dashFinal = JSON.parse(fs.readFileSync(ctx.dashFinal, 'utf8')); } catch { dashFinal = null; }

  // The mutant: what the dashboard sent, with one final count by code and one live count by sampler
  // raised, the oldest final record dropped and the two newest swapped, and the newest record's time
  // moved a minute back, before its sample ended. Each must turn a line red.
  if (ctx.mutant) {
    const fin = [...liveBuckets].reverse().find((e) => e.testRunning === false && e.errorSummary);
    const bump = (m) => { const k = m && Object.keys(m)[0]; if (k) m[k] += 1; };
    const recs = (list) => { const l = [...list]; if (l.length > 2) { l.pop(); [l[0], l[1]] = [l[1], { ...l[0] }]; } if (l.length) l[0] = { ...l[0], timestamp: l[0].timestamp - 60000 }; return l; };
    if (fin) { fin.errorSummary = JSON.parse(JSON.stringify(fin.errorSummary)); bump(fin.errorSummary.byCode); if (fin.recentErrorList) fin.recentErrorList = recs(fin.recentErrorList); }
    const mid = liveBuckets.find((e) => e.testRunning !== false && e.errorSummary && Object.keys(e.errorSummary.bySampler || {}).length);
    if (mid) { mid.errorSummary = JSON.parse(JSON.stringify(mid.errorSummary)); bump(mid.errorSummary.bySampler); }
    if (dashFinal) {
      dashFinal = JSON.parse(JSON.stringify(dashFinal)); bump(dashFinal.errorSummary?.byCode);
      if (dashFinal.recentErrors) dashFinal.recentErrors = recs(dashFinal.recentErrors);
    }
  }

  const failed = rows.filter((r) => !r.success);
  const failedTop = failed.filter((r) => r.top);
  const failedSteps = failed.filter((r) => !r.top);
  const noCode = failed.filter((r) => !r.code);
  const threads = new Set(failed.map((r) => r.thread)).size;
  const oneThread = new Set(rows.map((r) => r.thread)).size <= 1;
  const wantCode = countBy(failed, (r) => (r.code ? r.code : null));
  const wantSampler = countBy(failed, (r) => r.label);
  const report = reportErrors(ctx.reportDir);

  // --- L6-001 to 009: the final counts -------------------------------------------------------
  const finalUpdate = [...liveBuckets].reverse().find((e) => e.testRunning === false && e.errorSummary);
  const late = events.find((e) => e.ev === 'catchup' && e.phase === 'late' && e.errorSummary);
  const sources = [];   // [name, errorSummary, records or null, totalErrors, samplerStats, evidence]
  if (finalUpdate) sources.push(['final update', finalUpdate.errorSummary, finalUpdate.recentErrorList ?? null, finalUpdate.cumulative?.totalErrors, finalUpdate.samplerStats, evSse]);
  if (late) sources.push(['catch-up after the end', late.errorSummary, late.recentErrorList ?? null, late.cumulative?.totalErrors, late.samplerStats, evSse]);
  if (dashFinal?.errorSummary) sources.push(['dashboard-final.json', dashFinal.errorSummary, dashFinal.recentErrors ?? null, dashFinal.cumulativeStats?.totalErrors, null, rel(ctx.dashFinal)]);
  if (!sources.length) {
    add({ checkId: id(1), where: 'the final counts', expected: 'a final update or catch-up with errorSummary', actual: 'none recorded', status: 'checker-error', oracle: ORACLE.jtl, evidence: evSse,
      note: 'record the run with SSE_PROBE_FULL_SLOTS=1 and this suite\'s probe' });
  }
  const sumOf = (m) => Object.values(m || {}).reduce((s, v) => s + v, 0);
  const aggRows = ctx.agg?.file?.samplers || null;
  for (const [src, es, , totalErrors, , ev] of sources) {
    const byCode = es.byCode || {}; const bySampler = es.bySampler || {};
    const name = (k) => (k === '' ? '(an empty code)' : k);
    const list = (ks) => (ks.length ? ks.sort().map(name).join(', ') : 'none');
    const setLine = (n, what, want, got) => {
      const miss = [...want.keys()].filter((k) => !(k in got)); const extra = Object.keys(got).filter((k) => !want.has(k));
      add({ checkId: id(n), where: `${src}: ${what}`, expected: list([...want.keys()]), actual: list(Object.keys(got)),
        status: miss.length || extra.length ? 'fail' : 'pass', oracle: ORACLE.jtl, evidence: ev,
        note: miss.length || extra.length ? `missing: ${list(miss)}; extra: ${list(extra)}` : '' });
    };
    setLine(1, 'Errors by Response Code: the codes', wantCode, byCode);
    for (const [code, n] of [...wantCode].sort()) {
      add({ checkId: id(2), where: `${src}: Errors by Response Code '${code}'`, expected: n, actual: byCode[code] ?? null, status: byCode[code] === n ? 'pass' : 'fail', oracle: ORACLE.jtl, evidence: ev });
    }
    setLine(3, 'Errors by Sampler: the samplers', wantSampler, bySampler);
    for (const [label, n] of [...wantSampler].sort()) {
      add({ checkId: id(4), where: `${src}: Errors by Sampler '${label}'`, expected: n, actual: bySampler[label] ?? null, status: bySampler[label] === n ? 'pass' : 'fail', oracle: ORACLE.jtl, evidence: ev });
      if (aggRows) {
        const a = aggRows[label]?.errors;
        add({ checkId: id(5), where: `${src}: Errors by Sampler '${label}'`, expected: a ?? null, actual: bySampler[label] ?? null, status: a != null && bySampler[label] === a ? 'pass' : 'fail', oracle: ORACLE.agg, evidence: ev });
      }
      if (report) {
        const r = report.stats[label]?.errorCount;
        add({ checkId: id(6), where: `${src}: Errors by Sampler '${label}'`, expected: r ?? null, actual: bySampler[label] ?? null, status: r != null && bySampler[label] === r ? 'pass' : 'fail', oracle: ORACLE.report, evidence: ev });
      }
    }
    // The two sums, written down beside the counts they are read against.
    const sumS = sumOf(bySampler); const sumC = sumOf(byCode);
    const reportTotal = report?.stats?.Total?.errorCount;
    const told = `Total Errors ${totalErrors} (the Aggregate Report's live TOTAL: top-level results); Errors by Sampler adds up to ${sumS}, Errors by Response Code to ${sumC}; `
      + `the results file has ${failed.length} failed rows: ${failedTop.length} top-level, ${failedSteps.length} transaction steps, ${noCode.length} without a response code`
      + (reportTotal != null ? `; JMeter's HTML report counts ${reportTotal} errors (every sampler row, transaction controllers left out)` : '');
    add({ checkId: id(7), where: `${src}: the sum of Errors by Sampler against Total Errors`, expected: `${failedTop.length} + ${failedSteps.length} failed steps = ${failedTop.length + failedSteps.length}`,
      actual: `${totalErrors} + ${sumS - totalErrors} = ${sumS}`, status: totalErrors === failedTop.length && sumS - totalErrors === failedSteps.length ? 'pass' : 'fail', oracle: ORACLE.jtl, evidence: ev, note: told });
    add({ checkId: id(8), where: `${src}: the sum of Errors by Response Code against Errors by Sampler`, expected: `${failed.length} - ${noCode.length} without a code = ${failed.length - noCode.length}`,
      actual: `${sumS} - ${sumS - sumC} = ${sumC}`, status: sumC === failed.length - noCode.length && sumS === failed.length ? 'pass' : 'fail', oracle: ORACLE.jtl, evidence: ev });
    if (report?.types) {
      // JMeter's ErrorsSummaryConsumer: the type is "code/message", or the assertion's failure
      // message when the code is a success code or empty and a failure message was saved.
      const groups = new Map();
      for (const t of report.types) {
        const k = t.type.indexOf('/'); const code = k >= 0 ? t.type.slice(0, k) : t.type;
        const g = isSuccessCode(code) || (k > 0 && /^\d{3}$/.test(code)) || code.startsWith('Non HTTP') ? code : `(${t.type})`;
        groups.set(g, (groups.get(g) || 0) + t.count);
      }
      const keys = [...new Set([...groups.keys(), ...Object.keys(byCode)])].sort();
      for (const k of keys) {
        const want = groups.get(k) ?? 0; const got = byCode[k] ?? 0;
        const why = [];
        if (want !== got) {
          if (k.startsWith('(/')) why.push('the report types a failure with no response code by its message; LID leaves it out of the chart');
          else if (k.startsWith('(')) why.push('the report types a failed assertion by its failure message; LID counts it under its response code');
          if (!k.startsWith('(') && isSuccessCode(k)) why.push('LID counts a failed assertion under its success code; the report types it by its failure message');
          const tx = failed.filter((r) => !r.top && r.code === k).length;
          if (tx && !k.startsWith('(')) why.push(`${tx} failed transaction step(s) with this code: LID counts each under the step and again under its transaction, which carries the step's code; the report counts the step and leaves transactions out`);
        }
        add({ checkId: id(9), where: `${src}: Errors by Response Code against the report's Errors table: ${k.startsWith('(') ? 'type ' + k : 'code ' + k}`, expected: want, actual: got,
          status: want === got ? 'pass' : 'fail', oracle: ORACLE.report, evidence: rel(report.jsFile), known: want === got ? null : KNOWN_BY_CODE, note: why.join('; ') });
      }
    }
  }
  if (!report) add({ checkId: id(6), where: 'the final counts', expected: "JMeter's HTML report", actual: 'no report', status: 'skip', oracle: ORACLE.report,
    note: 'make it with jmeter -g results.jtl -o jmeter-report (scripts/suite/run-local.sh does)' });

  // --- L6-010 to 014: the records ------------------------------------------------------------
  // The rows LID can have recorded, in the order it received them: one thread, the order of the
  // results file; several, by the moment each reached it (a step's is its transaction's end).
  const order = oneThread ? failed : [...failed].sort((a, b) => a.at - b.at || a.i - b.i);
  // The first update that carried each record (its time and fields), for the upper bound of L6-013.
  const firstSeen = new Map();
  for (const e of liveBuckets) for (const rec of e.recentErrorList || []) {
    const k = JSON.stringify([rec.timestamp, ...fields(rec)]); if (!firstSeen.has(k)) firstSeen.set(k, e.t);
  }
  for (const [src, , recs, , , ev] of sources) {
    if (!recs) {
      add({ checkId: id(10), where: `${src}: the records`, expected: 'the records', actual: 'not recorded', status: 'skip', oracle: ORACLE.jtl, evidence: ev,
        note: 'record with SSE_PROBE_FULL_SLOTS=1 and this suite\'s probe (it keeps recentErrorList since L6)' });
      continue;
    }
    const wantN = Math.min(failed.length, limit);
    add({ checkId: id(10), where: `${src}: the records (limit ${limit})`, expected: `${wantN} (${failed.length} failed rows)`, actual: recs.length, status: recs.length === wantN ? 'pass' : 'fail', oracle: ORACLE.jtl, evidence: ev });
    // The rows the records stand for: newest first.
    const newest = [...order].reverse().slice(0, wantN);
    let match = [];   // record index -> row
    if (oneThread) {
      const bad = [];
      recs.forEach((rec, j) => { const r = newest[j]; match[j] = r && sameFields(rec, r) ? r : null; if (!match[j]) bad.push(`#${j + 1}: ${show(fields(rec))}, the row: ${r ? show(rowFields(r)) : 'none'}`); });
      add({ checkId: id(11), where: `${src}: the ${recs.length} records, one thread`, expected: `the newest ${wantN} failed rows, newest first`, actual: bad.length ? bad.slice(0, 3).join('; ') : `the same ${recs.length}, in order`,
        status: bad.length || recs.length !== wantN ? 'fail' : 'pass', oracle: ORACLE.jtl, evidence: ev });
    } else {
      // Several threads: the records as a set. Each is a failed row; every row that reached LID
      // after the cut (the oldest kept row's moment, less the two clocks' allowance) is among them.
      // A record is paired with the row of its fields that reached LID last before the record's time
      // (several rows can share sampler, code, message and URL).
      const pool = [...order]; const bad = [];
      recs.forEach((rec, j) => {
        let best = -1;
        for (let k = 0; k < pool.length; k++) {
          if (!sameFields(rec, pool[k])) continue;
          if (best < 0) best = k;
          else if (pool[k].at <= rec.timestamp + clock && (pool[best].at > rec.timestamp + clock || pool[k].at >= pool[best].at)) best = k;
        }
        if (best < 0) { match[j] = null; bad.push(`not a failed row: ${show(fields(rec))}`); } else { match[j] = pool[best]; pool.splice(best, 1); }
      });
      const kept = match.filter(Boolean);
      const cut = kept.length ? Math.min(...kept.map((r) => r.at)) : Infinity;
      const left = recs.length >= limit ? pool.filter((r) => r.at > cut + clock) : pool;
      for (const r of left.slice(0, 3)) bad.push(`missing: ${show(rowFields(r))}`);
      add({ checkId: id(11), where: `${src}: the ${recs.length} records, ${threads} threads (as a set)`, expected: `the newest ${wantN} failed rows`,
        actual: bad.length ? bad.slice(0, 3).join('; ') : `the same ${recs.length}`, status: bad.length || left.length ? 'fail' : 'pass', oracle: ORACLE.jtl, evidence: ev });
    }
    const up = recs.findIndex((rec, j) => j > 0 && rec.timestamp > recs[j - 1].timestamp);
    add({ checkId: id(12), where: `${src}: the ${recs.length} records' times`, expected: 'newest first: none later than the one above it', actual: up < 0 ? 'in order' : `#${up + 1} (${stamp(recs[up].timestamp)}) is later than #${up} (${stamp(recs[up - 1].timestamp)})`,
      status: up < 0 ? 'pass' : 'fail', oracle: 'LiveAggregator.addSample: each record goes first in the list', evidence: ev });
    recs.forEach((rec, j) => {
      const r = match[j]; if (!r) return;
      const seen = firstSeen.get(JSON.stringify([rec.timestamp, ...fields(rec)]));
      const lo = r.at - clock; const hi = seen != null ? seen + clock : null;
      const ok = rec.timestamp >= lo && (hi == null || rec.timestamp <= hi);
      add({ checkId: id(13), where: `${src}: record #${j + 1} '${r.label}' (${r.code || 'no code'})`, expected: `between ${stamp(r.at)}${r.top ? ' (the sample\'s end)' : ' (its transaction\'s end)'} and ${hi != null ? stamp(seen) + ' (the first update that carried it)' : 'the run\'s end'}`,
        actual: stamp(rec.timestamp), status: ok ? 'pass' : 'fail', oracle: ORACLE.time, evidence: ev });
      add({ checkId: id(14), where: `${src}: record #${j + 1} '${r.label}' (${r.code || 'no code'})`, expected: stamp(r.ts), actual: stamp(rec.timestamp), status: rec.timestamp === r.ts ? 'pass' : 'fail',
        oracle: ORACLE.own, evidence: ev, known: rec.timestamp === r.ts ? null : KNOWN_TIME,
        note: rec.timestamp === r.ts ? '' : `${rec.timestamp - r.ts} ms after the sample's own time: ${r.elapsed} ms of the sample${r.top ? '' : ' and the rest of its transaction'}, then the moment it reached the dashboard` });
    });
  }

  // --- L6-015 to 017: every update while the run went on ------------------------------------
  const top = rows.filter((r) => r.top);
  const slotOf = (r) => Math.floor(r.at / interval);
  const lateN = [...liveBuckets].reverse().find((e) => e.testRunning === false)?.cumulative?.lateSamples || 0;
  let liveChecked = 0;
  for (const e of liveBuckets) {
    if (e.testRunning === false || !e.errorSummary || e.ts == null || !e.cumulative || !(e.cumulative.totalSamples > 0)) continue;
    const kClosed = Math.floor(e.ts / interval);
    const A0 = top.filter((r) => slotOf(r) <= kClosed);
    const now = (A0.length ? Math.min(...A0.map((r) => r.ts)) : Infinity) + e.cumulative.elapsedTime + clock;
    const A = failed.filter((r) => slotOf(r) <= kClosed); const B = failed.filter((r) => r.at <= now);
    const where0 = `update received ${stamp(e.t)} (slots closed through ${stamp(e.ts)})`;
    const bound = (n, what, f, got) => {
      const a = countBy(A, f); const b = countBy(B, f);
      for (const k of [...new Set([...b.keys(), ...Object.keys(got || {})])].sort()) {
        const lo = Math.max(0, (a.get(k) || 0) - lateN); const hi = b.get(k) || 0; const g = got?.[k] ?? 0;
        add({ checkId: id(n), where: `${where0}: ${what} '${k}'`, expected: `between ${lo} and ${hi}`, actual: g, status: g >= lo && g <= hi ? 'pass' : 'fail', oracle: ORACLE.bounds, evidence: evSse });
      }
    };
    bound(15, 'Errors by Response Code', (r) => (r.code ? r.code : null), e.errorSummary.byCode);
    bound(16, 'Errors by Sampler', (r) => r.label, e.errorSummary.bySampler);
    liveChecked++;
    const recs = e.recentErrorList;
    if (!recs) continue;
    if (oneThread) {
      const kLo = Math.max(0, A.length - lateN); const kHi = B.length; let hit = -1;
      for (let k = Math.min(kLo, kHi); k <= Math.max(kLo, kHi) && hit < 0; k++) {
        const want = failed.slice(0, k).reverse().slice(0, limit);
        if (want.length === recs.length && recs.every((rec, j) => sameFields(rec, want[j]))) hit = k;
      }
      add({ checkId: id(17), where: `${where0}: its ${recs.length} records`, expected: `the newest of the first ${kLo === kHi ? kLo : kLo + ' to ' + kHi} failed rows, up to ${limit}`,
        actual: hit >= 0 ? `the newest of the first ${hit}` : recs.slice(0, 2).map((x) => show(fields(x))).join('; ') || 'none', status: hit >= 0 ? 'pass' : 'fail', oracle: ORACLE.bounds, evidence: evSse });
    } else {
      const lo = Math.min(Math.max(0, A.length - lateN), limit); const hi = Math.min(B.length, limit);
      const pool = [...B]; const stray = [];
      for (const rec of recs) { const k = pool.findIndex((r) => sameFields(rec, r)); if (k < 0) stray.push(show(fields(rec))); else pool.splice(k, 1); }
      add({ checkId: id(17), where: `${where0}: its ${recs.length} records, ${threads} threads (as a set)`, expected: `between ${lo} and ${hi} records, each a failed row ended by then`,
        actual: stray.length ? `not among them: ${stray.slice(0, 2).join('; ')}` : `${recs.length}, each one of them`, status: !stray.length && recs.length >= lo && recs.length <= hi ? 'pass' : 'fail', oracle: ORACLE.bounds, evidence: evSse });
    }
  }
  if (!liveChecked) {
    for (const n of [15, 16, 17]) add({ checkId: id(n), where: 'every update while the run went on', expected: 'updates with errorSummary', actual: 'none recorded', status: 'skip', oracle: ORACLE.bounds, evidence: evSse,
      note: failed.length ? 'record with SSE_PROBE_FULL_SLOTS=1 and this suite\'s probe; or the run ended before its first update' : 'the run had no failed row' });
  }

  // --- L6-018: what the run held -------------------------------------------------------------
  const kinds = [
    ['an HTTP error status', failed.some((r) => /^[45]\d\d$/.test(r.code))],
    ['a failed assertion on a success code', failed.some((r) => isSuccessCode(r.code) && r.failureMessage)],
    ['a non-HTTP failure', failed.some((r) => (r.code || '').startsWith('Non HTTP'))],
    ['a failure with no response code', noCode.length > 0],
    ['a failed transaction step', failedSteps.length > 0],
    [`more failed rows than the limit (${limit})`, failed.length > limit],
  ];
  const lacking = kinds.filter(([, ok]) => !ok).map(([k]) => k);
  add({ checkId: id(18), where: `the run's ${failed.length} failed rows`, expected: kinds.map(([k]) => k).join('; '), actual: lacking.length ? `lacks: ${lacking.join('; ')}` : 'every kind',
    status: lacking.length ? (ctx.require ? 'checker-error' : 'skip') : 'pass', oracle: ORACLE.jtl, note: lacking.length ? 'this run cannot show every rule of the family' : '' });
  return { failed: failed.length, liveChecked, report: !!report };
}
// made with love for performance testing
