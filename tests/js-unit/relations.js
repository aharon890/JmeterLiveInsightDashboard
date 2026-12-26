/**
 * The laws the page's functions must obey, whatever their code does. Each law is a function
 * of a loaded page (harness.js) that runs the page's own function over the data sets in
 * generate.js and returns { checked, failures }: the tests assert no failure and that the
 * law compared something (a law that compared nothing has proven nothing); the planted-fault
 * test asserts that a planted change of the page breaks the laws it names.
 *
 * The laws were written from what the page promises, before any of them ran (the master test
 * plan's mission M-LID-SELFTEST-01, 2026-12-20): docs/FEATURES.md "Granularity Control" and
 * "Time Window", the Tutorial's format tables (02-Summary-Tab, 03-Timeline-Tab "Smart Y-Axis
 * Formatting", 06-Filter-Bar), Columnar.java's javadoc, and JMeter's own rules: a point is the
 * period t - t % G (TimeStampKeysSelector), a rate is count x 1000 / granularity
 * (TimeRateAggregator), a mean over periods is weighted by the sample count, and the
 * Aggregate Report cuts a mean to whole milliseconds. G1-G13 group, F1-F14 format, D1-D6
 * decode; each function below says its law in one line. F16 (a rate as text) is held to JMeter's
 * own words for a list of rates, data/jmeter-rates.json, which JMeterRateTextsTest.java makes again
 * with the classes of JMeter's Aggregate Report.
 */
'use strict';

const gen = require('./generate');

const MINUTE = gen.MINUTE;
const BUTTONS = [1, 3, 5, 15, 30];
const RATE = { throughput: 1, receivedBytesPerSec: 1 };
const WEIGHTED = ['avgResponseTime', 'errorRate', 'p95'];
const TOTAL = '\u03A3 Total';

/** A count of what a law compared and the first failures, with the case named. */
function tally() {
    const t = { checked: 0, failures: [], failed: 0 };
    t.check = (ok, message) => {
        t.checked++;
        if (!ok) {
            t.failed++;
            if (t.failures.length < 5000) t.failures.push(typeof message === 'function' ? message() : message);
        }
        return ok;
    };
    return t;
}

const near = (a, b, rel) => Math.abs(a - b) <= (rel || 1e-9) * Math.max(1, Math.abs(a), Math.abs(b));
const show = (v) => (typeof v === 'number' ? String(v) : JSON.stringify(v));

// ---------------------------------------------------------------- the data sets for grouping

let cachedRuns = null;
/** DS-A, DS-B and DS-C, each run with a label the failures name. */
function groupingRuns() {
    if (cachedRuns) return cachedRuns;
    const runs = [];
    gen.seeds().forEach((seed) => { const r = gen.generatedRun(seed); r.label = 'seed ' + seed; runs.push(r); });
    gen.edgeRuns().forEach((r) => { r.label = 'edge run "' + r.seed + '"'; runs.push(r); });
    const probe = require('./harness').loadPage();
    gen.realCatchups().forEach((c) => {
        const r = gen.runsFromCatchup(probe.decodeColumnar(JSON.parse(c.text)));
        r.label = 'real catch-up ' + c.name;
        runs.push(r);
    });
    cachedRuns = runs;
    return runs;
}

/** The periods of a list of slot times: k -> the indexes of the slots in [k, k + G). */
function periods(times, G) {
    const m = new Map();
    times.forEach((t, i) => { const k = t - (t % G); if (!m.has(k)) m.set(k, []); m.get(k).push(i); });
    return m;
}

/** Put a run into the page's state as appendBucket and handleCatchup leave it. */
function setState(page, run, g, o) {
    const S = page.S;
    const ts = (o && o.timestamps) || run.times;
    S.timestamps = ts.slice();
    S.ovHead = (o && o.ovHead) || 0;
    S.updateIntervalMs = run.iv;
    S.overviewInterval = run.overviewInterval || MINUTE;
    S.granularity = g;
    S.windowSeconds = (o && o.windowSeconds) || 0;
    const ended = o && o.ended !== undefined ? o.ended : run.ended;
    S.testEndTime = ended ? ts[ts.length - 1] + Math.floor(run.iv / 2) : 0;
    S.testStartTime = ts[0];
}

/** The page's points for one line and metric, the way its charts ask for them. */
function group(page, run, name, metric, g, o) {
    const opts = o || {};
    setState(page, run, g, opts);
    const line = run.lines[name];
    const from = opts.from || 0;
    const times = (opts.timestamps || run.times).slice(from);
    const values = (opts.values || line.values[metric]).slice(from);
    const weights = RATE[metric] ? null : (opts.weights || line.samples).slice(from);
    return Array.from(page.downsample(times, values, metric, weights, opts.ov), (p) => [p[0], p[1]]);
}

/** The server's minute value for a line, as minuteOf gives it: a real run's, or a generated one. */
function minuteValues(run, name, metric, closedBefore, salt) {
    if (run.minutes) {
        return (k) => {
            const b = run.minutes.get(k);
            if (!b || k + MINUTE > closedBefore) return undefined;
            const r = name === TOTAL ? b.overall : (b.samplers || {})[name];
            return r && r[metric] != null ? r[metric] : null;
        };
    }
    return gen.minuteTier(run, name, metric, closedBefore, (typeof run.seed === 'number' ? run.seed : 7) + salt);
}

function lastEnd(run, ts) { const t = ts || run.times; return t[t.length - 1] + run.iv; }

/** Every line, metric and button of every run; `fn(run, name, g, G)`. */
function eachLine(fn, filter) {
    for (const run of groupingRuns()) {
        if (filter && !filter(run)) continue;
        for (const name of Object.keys(run.lines)) for (const g of BUTTONS) fn(run, name, g, g * run.iv);
    }
}

// ---------------------------------------------------------------- the grouping laws

/** G1 Partition: one point per period that holds a slot, at the period's start, in order. */
function G1(page) {
    const t = tally();
    eachLine((run, name, g, G) => {
        if (g === 1) return;
        for (const metric of ['avgResponseTime', 'throughput']) {
            const pts = group(page, run, name, metric, g);
            const ks = [...periods(run.times, G).keys()];
            t.check(pts.length === ks.length, () => run.label + ', ' + name + ', ' + metric + ' at ' + G / 1000 + ' s: '
                + pts.length + ' points for ' + ks.length + ' periods');
            pts.forEach((p, j) => t.check(p[0] === ks[j] && p[0] % G === 0, () => run.label + ', ' + name + ' at '
                + G / 1000 + ' s: point ' + j + ' at ' + p[0] + ', the period starts at ' + ks[j]));
        }
    });
    return t;
}

/** The sum of a period's values, a missing value counting as no samples. */
function periodSum(values, idx) {
    let sum = 0, any = false;
    idx.forEach((i) => { if (values[i] != null) { sum += values[i]; any = true; } });
    return { sum, any };
}

/** G2 Count kept: a rate point times its period is its slots' samples; so is the run's total. */
function G2(page) {
    const t = tally();
    eachLine((run, name, g, G) => {
        for (const metric of Object.keys(RATE)) {
            const values = run.lines[name].values[metric];
            const pts = group(page, run, name, metric, g);
            const per = periods(run.times, G);
            const end = lastEnd(run);
            let gotTotal = 0, wantTotal = 0;
            pts.forEach((p) => {
                const idx = per.get(p[0]);
                if (!idx) return;
                if (!run.ended && p[0] + G > end) return; // still filling: G8
                const s = periodSum(values, idx);
                if (!s.any) { t.check(p[1] === null, () => run.label + ', ' + name + ' ' + metric + ' at ' + G / 1000 + ' s, period ' + p[0] + ': no value, drew ' + show(p[1])); return; }
                const got = p[1] * (G / run.iv);
                gotTotal += got; wantTotal += s.sum;
                t.check(near(got, s.sum), () => run.label + ', ' + name + ' ' + metric + ' at ' + G / 1000 + ' s, period ' + p[0]
                    + ': the point holds ' + got + ' slot-samples, its slots ' + s.sum + ' (point ' + p[1] + ')');
            });
            if (run.ended) {
                t.check(near(gotTotal, values.reduce((a, v) => a + (v || 0), 0), 1e-8), () => run.label + ', ' + name + ' '
                    + metric + ' at ' + G / 1000 + ' s: the points hold ' + gotTotal + ', the slots ' + wantTotal);
            }
        }
    });
    return t;
}

/** G3 Maximum kept. */
function G3(page) {
    const t = tally();
    eachLine((run, name, g, G) => {
        const values = run.lines[name].values.maxResponseTime;
        const pts = group(page, run, name, 'maxResponseTime', g);
        const per = periods(run.times, G);
        let best = null;
        pts.forEach((p) => {
            const idx = per.get(p[0]) || [];
            let mx = null;
            idx.forEach((i) => { if (values[i] != null && (mx === null || values[i] > mx)) mx = values[i]; });
            t.check(p[1] === mx, () => run.label + ', ' + name + ' Max at ' + G / 1000 + ' s, period ' + p[0] + ': drew '
                + show(p[1]) + ', the largest slot is ' + show(mx));
            if (p[1] != null && (best === null || p[1] > best)) best = p[1];
        });
        const all = values.filter((v) => v != null);
        t.check(best === (all.length ? Math.max(...all) : null), () => run.label + ', ' + name + ' at ' + G / 1000
            + ' s: the largest point ' + show(best) + ', the largest slot ' + (all.length ? Math.max(...all) : null));
    });
    return t;
}

/** The weighted-mean law for one point; returns the point's weight. */
function weightedLaw(t, where, p, values, weights, idx) {
    let W = 0, SV = 0, lo = Infinity, hi = -Infinity, n = 0;
    idx.forEach((i) => {
        if (values[i] == null) return;
        n++;
        const w = weights[i] || 0;
        W += w; SV += values[i] * w;
        lo = Math.min(lo, values[i]); hi = Math.max(hi, values[i]);
    });
    if (n === 0) { t.check(p[1] === null, () => where + ': no value, drew ' + show(p[1])); return { W: 0, SV: 0 }; }
    t.check(p[1] != null && p[1] >= lo - 1e-9 * Math.abs(lo) && p[1] <= hi + 1e-9 * Math.abs(hi),
        () => where + ': ' + show(p[1]) + ' is outside its slots [' + lo + ', ' + hi + ']');
    if (W > 0) t.check(near(p[1] * W, SV), () => where + ': point x samples = ' + p[1] * W + ', the slots\' sum ' + SV);
    return { W, SV };
}

/** G4 Weighted mean kept (means, error %; percentiles below 1 m). */
function G4(page) {
    const t = tally();
    eachLine((run, name, g, G) => {
        for (const metric of WEIGHTED) {
            if (g === 1) continue;
            const line = run.lines[name];
            const pts = group(page, run, name, metric, g);
            const per = periods(run.times, G);
            let W = 0, SV = 0;
            pts.forEach((p) => {
                const r = weightedLaw(t, run.label + ', ' + name + ' ' + metric + ' at ' + G / 1000 + ' s, period ' + p[0],
                    p, line.values[metric], line.samples, per.get(p[0]) || []);
                W += r.W; SV += r.SV;
            });
            let w0 = 0, s0 = 0;
            line.values[metric].forEach((v, i) => { if (v != null) { w0 += line.samples[i] || 0; s0 += v * (line.samples[i] || 0); } });
            t.check(near(W, w0) && near(SV, s0, 1e-8), () => run.label + ', ' + name + ' ' + metric + ' at ' + G / 1000
                + ' s: the points hold ' + W + ' samples and ' + SV + ', the slots ' + w0 + ' and ' + s0);
        }
    });
    return t;
}

/** G5 Percentiles: at 1 m a closed minute is the server's exact value; else the weighted mean. */
function G5(page) {
    const t = tally();
    eachLine((run, name, g, G) => {
        if (g === 1) return;
        const line = run.lines[name];
        const closedBefore = run.ended ? Infinity : lastEnd(run) - (lastEnd(run) % MINUTE);
        const ov = minuteValues(run, name, 'p95', closedBefore, g);
        const pts = group(page, run, name, 'p95', g, { ov });
        const per = periods(run.times, G);
        pts.forEach((p) => {
            const exact = G === MINUTE ? ov(p[0]) : undefined;
            const where = run.label + ', ' + name + ' P95 at ' + G / 1000 + ' s, period ' + p[0];
            if (exact !== undefined) t.check(p[1] === exact, () => where + ': drew ' + show(p[1]) + ', the server\'s minute is ' + show(exact));
            else weightedLaw(t, where, p, line.values.p95, line.samples, per.get(p[0]) || []);
        });
    });
    return t;
}

/** G6 At one update a point, the raw data. */
function G6(page) {
    const t = tally();
    eachLine((run, name, g) => {
        if (g !== 1) return;
        for (const metric of ['avgResponseTime', 'maxResponseTime', 'throughput', 'p95']) {
            const values = run.lines[name].values[metric];
            const pts = group(page, run, name, metric, 1);
            t.check(pts.length === run.times.length && pts.every((p, i) => p[0] === run.times[i] && p[1] === values[i]),
                () => run.label + ', ' + name + ' ' + metric + ' at one update: the points are not the slots');
        }
    });
    return t;
}

/** G7 A closed period never changes: as slots arrive, and as the window starts later. */
function G7(page) {
    const t = tally();
    for (const run of groupingRuns()) {
        if (run.times.length < 3) continue;
        const n = run.times.length;
        for (const name of Object.keys(run.lines)) {
            for (const g of BUTTONS.slice(1)) {
                const G = g * run.iv;
                for (const metric of ['avgResponseTime', 'maxResponseTime', 'throughput', 'errorRate']) {
                    const line = run.lines[name];
                    // (a) live: the run so far, then more slots
                    const full = group(page, run, name, metric, g, { ended: false });
                    const at = new Map(full.map((p) => [p[0], p[1]]));
                    for (const p of [1, Math.floor(n / 3), Math.floor(n / 2), n - 1]) {
                        if (p < 1 || p >= n) continue;
                        const ts = run.times.slice(0, p);
                        const part = group(page, run, name, metric, g, { ended: false, timestamps: ts,
                            values: line.values[metric].slice(0, p), weights: line.samples.slice(0, p) });
                        const end = lastEnd(run, ts);
                        part.forEach((q) => {
                            if (q[0] + G > end) return;
                            t.check(at.has(q[0]) && same(at.get(q[0]), q[1]), () => run.label + ', ' + name + ' ' + metric + ' at '
                                + G / 1000 + ' s: the closed period ' + q[0] + ' drew ' + show(q[1]) + ' after ' + p + ' slots and '
                                + show(at.get(q[0])) + ' after ' + n);
                        });
                    }
                    // (b) the window starting on a later period
                    const whole = group(page, run, name, metric, g, { ended: true });
                    const byK = new Map(whole.map((p) => [p[0], p[1]]));
                    const starts = [...periods(run.times, G).values()].map((idx) => idx[0]).filter((i) => i > 0);
                    for (const a of [starts[0], starts[Math.floor(starts.length / 2)], starts[starts.length - 1]]) {
                        if (a === undefined) continue;
                        const later = group(page, run, name, metric, g, { ended: true, from: a });
                        later.forEach((q) => t.check(byK.has(q[0]) && same(byK.get(q[0]), q[1]), () => run.label + ', ' + name + ' '
                            + metric + ' at ' + G / 1000 + ' s: the period ' + q[0] + ' drew ' + show(q[1]) + ' with the window from slot '
                            + a + ' and ' + show(byK.get(q[0])) + ' from the first'));
                    }
                }
            }
        }
    }
    return t;
}
function same(a, b) { return a === b || (a != null && b != null && near(a, b, 1e-12)); }

/** G8 The newest period while live: a rate over the seconds covered so far. */
function G8(page) {
    const t = tally();
    eachLine((run, name, g, G) => {
        if (g === 1) return;
        for (const metric of Object.keys(RATE)) {
            const values = run.lines[name].values[metric];
            const pts = group(page, run, name, metric, g, { ended: false });
            const per = periods(run.times, G);
            const end = lastEnd(run);
            pts.forEach((p) => {
                if (p[0] + G <= end) return;
                const idx = per.get(p[0]) || [];
                const s = periodSum(values, idx);
                if (!s.any) return;
                t.check(near(p[1] * idx.length, s.sum), () => run.label + ', ' + name + ' ' + metric + ' at ' + G / 1000
                    + ' s, the open period ' + p[0] + ': drew ' + p[1] + ', its ' + idx.length + ' slots so far give ' + s.sum / idx.length);
            });
        }
    }, (run) => run.times.length > 0);
    return t;
}

/** G9 Auto: raw data below 150 points; monotone; only the five steps; each reached in order. */
function G9(page) {
    const t = tally();
    const S = page.S;
    S.granularity = 0; S.windowSeconds = 0; S.updateIntervalMs = 2000; S.ovHead = 0;
    let prev = 0;
    const seen = [];
    const step = [];
    S.timestamps = [];
    t.check(page.getGranularity() === 1, () => 'Auto with no point gave ' + page.getGranularity() + ', not the raw data');
    for (let n = 1; n <= 3200; n++) {
        S.timestamps = new Array(n).fill(0).map((_, i) => 1797781200000 + i * 2000);
        const g = page.getGranularity();
        t.check(BUTTONS.indexOf(g) >= 0, () => 'Auto at ' + n + ' points gave ' + g + ' updates a point, not a button');
        t.check(g >= prev, () => 'Auto at ' + n + ' points gave ' + g + ', at ' + (n - 1) + ' it gave ' + prev);
        t.check((n < 150) === (g === 1), () => 'Auto at ' + n + ' points gave ' + g + ': the raw data is below 150 points');
        if (seen[seen.length - 1] !== g) seen.push(g);
        prev = g;
        step[n] = g;
    }
    t.check(seen.join(',') === BUTTONS.join(','), () => 'Auto went through ' + seen.join(', ') + ' updates a point, not 1, 3, 5, 15, 30');
    // Pinned, not from the docs: the page's later thresholds. A change here must be deliberate.
    const pinned = { 149: 1, 150: 3, 299: 3, 300: 5, 599: 5, 600: 15, 1499: 15, 1500: 30 };
    for (const n of Object.keys(pinned)) {
        S.timestamps = new Array(+n).fill(0).map((_, i) => 1797781200000 + i * 2000);
        const g = page.getGranularity();
        t.check(g === pinned[n], () => 'Auto at ' + n + ' points gave ' + g + ', the page has had ' + pinned[n]);
    }
    // The count is the window's, not the run's.
    S.timestamps = new Array(1000).fill(0).map((_, i) => 1797781200000 + i * 2000);
    S.testEndTime = S.timestamps[999] + 1000; S.windowSeconds = 60;
    t.check(page.getGranularity() === 1, () => 'Auto with a 60 s window of 30 points gave ' + page.getGranularity());
    S.windowSeconds = 0;
    // On the data sets: Auto depends on the number of points alone, the real catch-ups' included.
    for (const run of groupingRuns()) {
        setState(page, run, 0);
        const g = page.getGranularity();
        t.check(g === step[run.times.length], () => run.label + ': Auto over its ' + run.times.length + ' points gave ' + g
            + ', the sweep gives ' + step[run.times.length]);
    }
    return t;
}

/** G10 The window starts on a period, never later than its plain start. */
function G10(page) {
    const t = tally();
    for (const run of groupingRuns()) {
        for (const g of BUTTONS) {
            const G = g * run.iv;
            for (const w of [10, 60, 300, 900, 1800]) {
                setState(page, run, g, { ended: true, windowSeconds: w });
                const ws = page.getWindowStart();
                const gws = page.groupedWindowStart();
                const ts = run.times;
                if (g === 1 || ws <= 0 || ws >= ts.length) {
                    t.check(gws === ws, () => run.label + ' at ' + G / 1000 + ' s, window ' + w + ' s: started at ' + gws + ', not ' + ws);
                    continue;
                }
                const k = ts[ws] - (ts[ws] % G);
                t.check(gws <= ws && ts[gws] >= k && (gws === 0 || ts[gws - 1] < k), () => run.label + ' at ' + G / 1000
                    + ' s, window ' + w + ' s: the window starts at slot ' + gws + ' (' + ts[gws] + '), its period at ' + k);
            }
        }
    }
    return t;
}

/** G11 Each button is its updates times the interval, labelled as the docs show. */
function G11(page) {
    const t = tally();
    const want = { 2000: ['2s', '6s', '10s', '30s', '1m'], 5000: ['5s', '15s', '25s', '1m15s', '2m30s'] };
    for (const iv of Object.keys(want)) {
        page.S.updateIntervalMs = +iv;
        BUTTONS.forEach((g, j) => {
            t.check(page.bucketSpan(g) === g * iv, () => g + ' updates at ' + iv + ' ms span ' + page.bucketSpan(g));
            const label = page.fmtSpan(page.bucketSpan(g));
            t.check(label === want[iv][j], () => 'the ' + g + '-update button at ' + iv + ' ms reads ' + label + ', the docs ' + want[iv][j]);
        });
    }
    return t;
}

/** A run with a minute head: the part older than the live window, as syncOverviewHead builds it. */
function withHead(run, h, seed) {
    const r = gen.rng(seed);
    const first = run.times[0];
    const head = [];
    for (let j = h; j >= 1; j--) head.push(first - (first % MINUTE) - j * MINUTE);
    const lines = {};
    for (const name of Object.keys(run.lines)) {
        const l = run.lines[name];
        const values = {};
        for (const m of Object.keys(l.values)) values[m] = head.map(() => (r.chance(0.2) ? null : 1 + r() * 900)).concat(l.values[m]);
        lines[name] = { samples: head.map(() => r.int(0, 3000)).concat(l.samples), values };
    }
    return { seed: run.seed, label: run.label + ' with ' + h + ' older minutes', iv: run.iv, ended: true, head: head.length,
        times: head.concat(run.times), liveTimes: run.times, lines };
}

/** G12 Older minutes are drawn as they are; G13 the seam minute is drawn whole, or not at all. */
function G12G13(page, which) {
    const t = tally();
    for (const base of groupingRuns()) {
        if (base.minutes || base.times.length < 2) continue;
        const h = 1 + ((typeof base.seed === 'number' ? base.seed : 3) % 4);
        const run = withHead(base, h, typeof base.seed === 'number' ? base.seed + 1 : 11);
        const firstLive = run.liveTimes[0];
        const m = firstLive - (firstLive % MINUTE);
        for (const name of Object.keys(run.lines)) {
            for (const g of BUTTONS) {
                const G = g * run.iv;
                for (const metric of ['avgResponseTime', 'maxResponseTime', 'throughput']) {
                    for (const closed of [true, false]) {
                        const seamValue = 4242.25;
                        const ov = (k) => (k === m ? (closed ? seamValue : undefined) : 1);
                        const pts = group(page, run, name, metric, g, { ov, ovHead: run.head });
                        const where = run.label + ', ' + name + ' ' + metric + ' at ' + G / 1000 + ' s, seam minute ' + (closed ? 'closed' : 'open');
                        const values = run.lines[name].values[metric];
                        if (which === 'G12') {
                            for (let j = 0; j < run.head; j++) {
                                t.check(pts[j] && pts[j][0] === run.times[j] && pts[j][1] === values[j], () => where + ': older minute '
                                    + j + ' drawn as ' + JSON.stringify(pts[j]) + ', it is [' + run.times[j] + ',' + values[j] + ']');
                            }
                            continue;
                        }
                        // G13 is a law of grouping: at one update a point the page draws the raw data (G6),
                        // the seam minute's remaining slots included.
                        if (g === 1) continue;
                        const rest = pts.slice(run.head);
                        const seam = firstLive % MINUTE !== 0 && closed;
                        const liveFrom = seam ? m + MINUTE : firstLive;
                        if (seam) {
                            t.check(rest[0] && rest[0][0] === m && rest[0][1] === seamValue, () => where + ': the first live point is '
                                + JSON.stringify(rest[0]) + ', the minute is [' + m + ',' + seamValue + ']');
                        } else if (firstLive % MINUTE !== 0) {
                            t.check(!rest.some((p) => p[0] === m), () => where + ': drew a point at the unclosed minute ' + m);
                        }
                        const after = seam ? rest.slice(1) : rest;
                        t.check(after.every((p) => p[0] >= liveFrom), () => where + ': a live point lies before ' + liveFrom);
                        if (metric === 'maxResponseTime' && liveFrom % G === 0) {
                            const per = periods(run.times.filter((x) => x >= liveFrom), G);
                            after.forEach((p) => {
                                const idx = (per.get(p[0]) || []).map((i) => i + run.times.findIndex((x) => x >= liveFrom));
                                let mx = null;
                                idx.forEach((i) => { if (values[i] != null && (mx === null || values[i] > mx)) mx = values[i]; });
                                t.check(p[1] === mx, () => where + ', period ' + p[0] + ': Max ' + show(p[1]) + ', its slots ' + show(mx));
                            });
                        }
                        if (seam) {
                            // A window that starts after the seam minute draws no point for it.
                            const ws = run.times.findIndex((x) => x >= m + MINUTE);
                            if (ws > 0) {
                                const later = group(page, run, name, metric, g, { ov, ovHead: run.head, from: ws });
                                t.check(!later.some((p) => p[0] === m), () => where + ': a window from ' + run.times[ws] + ' still drew the minute ' + m);
                            }
                        }
                    }
                }
            }
        }
    }
    return t;
}

// ---------------------------------------------------------------- the formats

const GROUPED_INT = /^\d{1,3}(,\d{3})*$/;
const num = (s) => Number(s.replace(/,/g, ''));

function formatNumbers() { return gen.numbers(gen.rng(1220), 3000); }

/** F1 fmtN */
function F1(page) {
    const t = tally();
    for (const n of formatNumbers()) {
        const s = page.fmtN(n);
        if (Number.isInteger(n)) t.check(GROUPED_INT.test(s) && num(s) === n, () => 'fmtN(' + n + ') = "' + s + '"');
        else t.check(/^\d{1,3}(,\d{3})*\.\d$/.test(s) && Math.abs(num(s) - n) <= 0.05 + 1e-9, () => 'fmtN(' + n + ') = "' + s + '"');
    }
    for (const n of [null, undefined, NaN]) t.check(page.fmtN(n) === '0', () => 'fmtN(' + n + ') = "' + page.fmtN(n) + '"');
    return t;
}

/** The ms/s/min rule, shared by F2 (cards, tooltips) and F3 (axis labels). */
function msLaw(t, fname, fn, units) {
    const back = [];
    for (const n of formatNumbers().sort((a, b) => a - b)) {
        const s = fn(n);
        const re = n >= 60000 ? new RegExp('^(\\d+\\.\\d)' + units[2] + '$') : n >= 1000 ? new RegExp('^(\\d+\\.\\d)' + units[1] + '$')
            : new RegExp('^(\\d+)' + units[0] + '$');
        const m = re.exec(s);
        const scale = n >= 60000 ? 60000 : n >= 1000 ? 1000 : 1;
        const half = n >= 60000 ? 3000 : n >= 1000 ? 50 : 0.5;
        const v = m ? Number(m[1]) * scale : NaN;
        t.check(m && Math.abs(v - n) <= half + 1e-6, () => fname + '(' + n + ') = "' + s + '"');
        back.push([n, v, s]);
    }
    for (let i = 1; i < back.length; i++) {
        t.check(!(back[i][1] < back[i - 1][1]), () => fname + ': ' + back[i][0] + ' reads "' + back[i][2] + '", smaller than '
            + back[i - 1][0] + ' "' + back[i - 1][2] + '"');
    }
}

function F2(page) {
    const t = tally();
    msLaw(t, 'fmtMs', page.fmtMs, [' ms', ' s', ' min']);
    for (const n of [null, undefined, NaN]) t.check(page.fmtMs(n) === '0 ms', () => 'fmtMs(' + n + ') = "' + page.fmtMs(n) + '"');
    return t;
}

function F3(page) {
    const t = tally();
    msLaw(t, 'fmtMsAxis', page.fmtMsAxis, ['ms', 's', 'm']);
    // No value is a zero label, never "NaN", "null" or "undefined" text.
    for (const n of [null, undefined, NaN]) t.check(/^0(ms)?$/.test(page.fmtMsAxis(n)), () => 'fmtMsAxis(' + n + ') = "' + page.fmtMsAxis(n) + '"');
    return t;
}

/** F4 fmtCellMs: whole milliseconds, cut. */
function F4(page) {
    const t = tally();
    for (const n of formatNumbers()) {
        const s = page.fmtCellMs(n);
        t.check(GROUPED_INT.test(s) && num(s) <= n && n < num(s) + 1, () => 'fmtCellMs(' + n + ') = "' + s + '"');
    }
    t.check(page.fmtCellMs(null) === '0', () => 'fmtCellMs(null) = "' + page.fmtCellMs(null) + '"');
    return t;
}

/** F5 fmtKB and F6 fmtPct: two decimals. */
function F5(page) {
    const t = tally();
    for (const n of formatNumbers()) {
        const s = page.fmtKB(n);
        t.check(/^\d{1,3}(,\d{3})*\.\d\d$/.test(s) && Math.abs(num(s) - n) <= 0.005 + 1e-9, () => 'fmtKB(' + n + ') = "' + s + '"');
    }
    return t;
}
function F6(page) {
    const t = tally();
    for (const n of formatNumbers().filter((x) => x <= 100).concat([0, 0.004, 0.005, 0.006, 4.05, 33.333, 99.995, 100])) {
        const s = page.fmtPct(n);
        t.check(/^\d+\.\d\d%$/.test(s) && Math.abs(Number(s.slice(0, -1)) - n) <= 0.005 + 1e-9, () => 'fmtPct(' + n + ') = "' + s + '"');
    }
    return t;
}

/** F7 fmtDur: HH:MM:SS, the whole seconds cut. */
function F7(page) {
    const t = tally();
    for (const n of formatNumbers().concat([999, 1000, 1999, 59999, 3599999, 359999999, 360000000])) {
        const s = page.fmtDur(n);
        const m = /^(\d{2,}):(\d{2}):(\d{2})$/.exec(s);
        t.check(m && +m[2] < 60 && +m[3] < 60 && (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) === Math.floor(n / 1000),
            () => 'fmtDur(' + n + ') = "' + s + '"');
    }
    return t;
}

/** F8 fmtTime: Elapsed and Clock. */
function F8(page) {
    const t = tally();
    const start = 1797781234567;
    page.S.testStartTime = start;
    page.S.timeDisplay = 'elapsed';
    for (const d of formatNumbers().filter((x) => x < 4e8).concat([-1, -5000])) {
        const s = page.fmtTime(start + d);
        const m = /^\+(\d{2,}):(\d{2}):(\d{2})$/.exec(s);
        t.check(m && (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) === Math.floor(Math.max(0, d) / 1000), () => 'fmtTime(start + ' + d + ') in Elapsed = "' + s + '"');
    }
    page.S.timeDisplay = 'clock';
    for (const d of formatNumbers().filter((x) => x < 4e8)) {
        const ts = start + Math.round(d);
        const s = page.fmtTime(ts);
        const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(s);
        const local = ts - new Date(ts).getTimezoneOffset() * 60000;
        const want = Math.floor((((local % 86400000) + 86400000) % 86400000) / 1000);
        t.check(m && (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) === want, () => 'fmtTime(' + ts + ') in Clock = "' + s + '"');
    }
    return t;
}

/**
 * F15 fmtMiniTime, the small charts' time axis: "Ns" under 2 minutes, "M:SS" under 2 hours, each
 * within half a second of the time since the start, then fmtTime. Its inputs are the ticks a time
 * axis draws, whole seconds, against a start that has any milliseconds.
 */
function F15(page) {
    const t = tally();
    const r = gen.rng(1215);
    const starts = [1797781200000, 1797781200001, 1797781200300, 1797781200500, 1797781200501, 1797781200999];
    for (let i = 0; i < 20; i++) starts.push(1797781200000 + r.int(0, 86399999));
    page.S.timeDisplay = 'elapsed';
    for (const start of starts) {
        page.S.testStartTime = start;
        const first = Math.ceil(start / 1000) * 1000;
        const ticks = [start - 5000, start];
        for (let s = 0; s <= 7300; s++) ticks.push(first + s * 1000);
        for (const ts of ticks) {
            const e = Math.max(0, (ts - start) / 1000);
            const s = page.fmtMiniTime(ts);
            const where = () => 'fmtMiniTime(' + ts + ') ' + e.toFixed(3) + ' s after a start at ' + start + ' = "' + s + '"';
            if (e < 120) {
                const m = /^(\d+)s$/.exec(s);
                t.check(m && Math.abs(+m[1] - e) <= 0.5 + 1e-9, where);
            } else if (e < 7200) {
                const m = /^(\d+):([0-5]\d)$/.exec(s);
                t.check(m && Math.abs(+m[1] * 60 + +m[2] - e) <= 0.5 + 1e-9, () => where() + (/:6\d$/.test(s) ? ' (seconds past 59)' : ''));
            } else {
                t.check(s === page.fmtTime(ts), () => where() + ', the main charts read "' + page.fmtTime(ts) + '"');
            }
        }
    }
    page.S.testStartTime = 0;
    t.check(page.fmtMiniTime(1797781234000) === page.fmtTime(1797781234000), () => 'fmtMiniTime with no start time = "' + page.fmtMiniTime(1797781234000) + '"');
    return t;
}

/**
 * F16 fmtRate as the Aggregate Report's Throughput column, fmtRateCSV as its saved table. Of the rates tried one is
 * not in the list: 0.000005 a second, one sample in 55 hours, which Java saves as .00000 though it is above the half.
 */
function F16(page) {
    const t = tally();
    for (const [n, cell, saved] of require('./data/jmeter-rates.json')) {
        t.check(page.fmtRate(n) === cell, () => 'fmtRate(' + n + ') = "' + page.fmtRate(n) + '", JMeter "' + cell + '"');
        t.check(page.fmtRateCSV(n) === saved, () => 'fmtRateCSV(' + n + ') = "' + page.fmtRateCSV(n) + '", JMeter "' + saved + '"');
    }
    for (const n of [null, undefined, NaN]) t.check(page.fmtRate(n) === '.0/hour', () => 'fmtRate(' + n + ') = "' + page.fmtRate(n) + '"');
    return t;
}

/** F9 fmtSpan, over every button at every interval the setting can give. */
function F9(page) {
    const t = tally();
    const r = gen.rng(9);
    const intervals = [];
    for (let s = 1; s <= 999; s += r.int(1, 40)) intervals.push(s * 1000);
    for (let i = 0; i < 200; i++) intervals.push(r.int(1000, 120000)); // 1000 or more: the old milliseconds
    for (const iv of intervals) {
        for (const g of BUTTONS) {
            const ms = g * iv;
            const s = page.fmtSpan(ms);
            let v = NaN, ok = false;
            const a = /^(\d+(?:\.\d)?)s$/.exec(s), b = /^(\d+)m(?:(\d+)s)?$/.exec(s);
            if (ms < 60000 && a) { v = Number(a[1]) * 1000; ok = Math.abs(v - ms) <= 50 + 1e-9 && v < 60000; }
            if (ms >= 60000 && b) { v = (+b[1]) * 60000 + (b[2] ? +b[2] * 1000 : 0); ok = Math.abs(v - ms) <= 500 + 1e-9 && (!b[2] || +b[2] < 60); }
            t.check(ok, () => 'fmtSpan(' + ms + ') = "' + s + '" (' + g + ' updates of ' + iv + ' ms)');
        }
    }
    return t;
}

/** F10 fmtIdle */
function F10(page) {
    const t = tally();
    const r = gen.rng(10);
    const list = [1, 2, 59, 60, 61, 90, 120, 600, 3599, 3600, 3660, 7200, 86400];
    for (let i = 0; i < 500; i++) list.push(r.int(1, 200000));
    for (const s of list) {
        const text = page.fmtIdle(s);
        const m = /^(\d+) (hour|minute|second)(s?)$/.exec(text);
        const unit = s % 3600 === 0 ? 'hour' : s % 60 === 0 ? 'minute' : 'second';
        const size = { hour: 3600, minute: 60, second: 1 }[unit];
        t.check(m && m[2] === unit && (+m[1]) * size === s && (m[3] === '') === (+m[1] === 1), () => 'fmtIdle(' + s + ') = "' + text + '"');
    }
    return t;
}

function names(count, seed) {
    const r = gen.rng(seed);
    const out = gen.SPECIAL_NAMES.concat(['cols', 'rows', '</script><script>alert(1)</script>', '<!--', 'a\u2028b\u2029c',
        'x'.repeat(26) + '🚀🚀', 'y'.repeat(29) + '🚀', 'z'.repeat(27) + '🚀tail', 'é'.repeat(40)]);
    for (let i = 0; i < count; i++) out.push(gen.randomName(r) + (r.chance(0.3) ? gen.randomName(r) : ''));
    return out;
}

/** F11 escH */
function F11(page) {
    const t = tally();
    for (const s of names(2000, 11)) {
        const e = page.escH(s);
        const back = e.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        t.check(back === s && !/[<>"]/.test(e) && !/&(?!(amp|lt|gt|quot);)/.test(e), () => 'escH(' + JSON.stringify(s) + ') = ' + JSON.stringify(e));
    }
    return t;
}

/** F12 jsonForScript */
function F12(page) {
    const t = tally();
    const r = gen.rng(12);
    const ns = names(600, 12);
    for (let i = 0; i < 400; i++) {
        const o = { testName: r.pick(ns), recentErrors: [{ responseMessage: r.pick(ns), requestUrl: '/x?q=' + r.pick(ns) }], samplerStats: {} };
        o.samplerStats[r.pick(ns)] = { samples: r.int(0, 9), p95: r() * 1000 };
        const out = page.jsonForScript(o);
        t.check(JSON.stringify(JSON.parse(out)) === JSON.stringify(o) && out.indexOf('<') < 0 && !/[\u2028\u2029]/.test(out),
            () => 'jsonForScript of ' + JSON.stringify(o).slice(0, 120) + ' = ' + out.slice(0, 160));
    }
    return t;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** F13 truncLegend: at most 30 characters; F13b never half a character. */
function F13(page, which) {
    const t = tally();
    for (const s of names(2000, 13)) {
        const out = page.truncLegend(s);
        if (which === 'F13b') {
            if (LONE_SURROGATE.test(s)) continue;
            t.check(!LONE_SURROGATE.test(out), () => 'truncLegend(' + JSON.stringify(s) + ') = ' + JSON.stringify(out) + ' cuts a character in two');
            continue;
        }
        if (s.length <= 30) t.check(out === s, () => 'truncLegend(' + JSON.stringify(s) + ') = ' + JSON.stringify(out));
        else t.check(out.length === 30 && out.endsWith('...') && s.startsWith(out.slice(0, -3)), () => 'truncLegend(' + JSON.stringify(s) + ') = ' + JSON.stringify(out));
    }
    return t;
}

/** F14 A German reader sees the same text. */
function F14(page, german) {
    const t = tally();
    const de = german || require('./harness').loadPage({ locale: 'de-DE' });
    t.check(vmText(de, '(1234.5).toLocaleString()') === '1.234,5', () => 'the German reader is not German: '
        + vmText(de, '(1234.5).toLocaleString()') + ' (the harness\'s locale did not take, so this law proves nothing)');
    for (const n of formatNumbers()) {
        for (const f of ['fmtN', 'fmtMs', 'fmtMsAxis', 'fmtCellMs', 'fmtKB', 'fmtRate', 'fmtRateCSV', 'fmtPct', 'fmtDur']) {
            t.check(page[f](n) === de[f](n), () => f + '(' + n + ') reads "' + page[f](n) + '" in English and "' + de[f](n) + '" in German');
        }
    }
    return t;
}
function vmText(page, expr) { return require('vm').runInContext(expr, page); }

// ---------------------------------------------------------------- the column decoder

const FIELDS = ['samples', 'errors', 'avgResponseTime', 'minResponseTime', 'maxResponseTime', 'p50', 'p90', 'p95', 'p99',
    'throughput', 'receivedBytesPerSec', 'sentBytesPerSec', 'errorRate', 'avgConnectTime', 'avgLatency', 'receivedKBs', 'sentKBs', 'apdex'];

/** A per-sampler map as entries [name, row], each row a subset of the fields (generated). */
function samplerEntries(r, count) {
    const seen = new Set();
    const entries = [];
    const ns = names(count * 2, r.int(1, 1e6));
    const fieldSet = FIELDS.filter(() => r.chance(0.7));
    if (!fieldSet.length) fieldSet.push('samples');
    for (const n of ns) {
        if (entries.length >= count) break;
        if (seen.has(n)) continue;
        seen.add(n);
        const row = {};
        for (const f of fieldSet) if (r.chance(0.9)) row[f] = r.chance(0.1) ? null : r.chance(0.4) ? r.int(0, 1e6) : r() * 1e4;
        entries.push([n, row]);
    }
    return entries;
}

/** Columnar.encode, as its javadoc states it, written as JSON text (a JS object cannot hold every name). */
function encodeText(entries, colOrder) {
    const cols = [];
    entries.forEach(([, row]) => Object.keys(row).forEach((k) => { if (cols.indexOf(k) < 0) cols.push(k); }));
    const order = colOrder ? colOrder(cols) : cols;
    return '{"cols":' + JSON.stringify(order) + ',"rows":{' + entries.map(([n, row]) => JSON.stringify(n) + ':'
        + JSON.stringify(order.map((c) => (row[c] === undefined ? null : row[c])))).join(',') + '}}';
}

function own(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

function sameRows(t, where, decoded, entries) {
    const keys = Object.keys(decoded);
    t.check(keys.length === entries.length, () => where + ': ' + keys.length + ' names out of ' + entries.length + ' in; lost: '
        + JSON.stringify(entries.map((e) => e[0]).filter((n) => !own(decoded, n))));
    const cols = [];
    entries.forEach(([, row]) => Object.keys(row).forEach((k) => { if (cols.indexOf(k) < 0) cols.push(k); }));
    for (const [n, row] of entries) {
        if (!t.check(own(decoded, n), () => where + ': the sampler ' + JSON.stringify(n) + ' is gone')) continue;
        const x = decoded[n];
        t.check(cols.every((c) => x[c] === (row[c] === undefined ? null : row[c])) && Object.keys(x).length === cols.length,
            () => where + ': the sampler ' + JSON.stringify(n) + ' decoded to ' + JSON.stringify(x) + ', sent ' + JSON.stringify(row));
    }
}

/** D1 Round trip and D2 no name lost (one law each, over the same maps). */
function D1(page, which) {
    const t = tally();
    const r = gen.rng(101);
    for (let i = 0; i < 300; i++) {
        const entries = samplerEntries(r, r.pick([0, 1, 2, 5, 20, 60]));
        const decoded = page.rowsToObjects(JSON.parse(encodeText(entries)));
        if (which === 'D2') {
            const keys = Object.keys(decoded);
            t.check(keys.length === entries.length && entries.every(([n]) => own(decoded, n)), () => 'map ' + i + ': '
                + keys.length + ' names out of ' + entries.length + '; lost ' + JSON.stringify(entries.map((e) => e[0]).filter((n) => !own(decoded, n)))
                + (keys.length > entries.length ? '; extra ' + JSON.stringify(keys.filter((k) => !entries.some((e) => e[0] === k))) : ''));
        } else {
            sameRows(t, 'map ' + i, decoded, entries.filter(([n]) => n !== '__proto__'));
        }
    }
    return t;
}

/** D3 The order of the columns does not matter. */
function D3(page) {
    const t = tally();
    const r = gen.rng(103);
    for (let i = 0; i < 200; i++) {
        const entries = samplerEntries(r, r.int(1, 30)).filter(([n]) => n !== '__proto__');
        const a = page.rowsToObjects(JSON.parse(encodeText(entries)));
        const b = page.rowsToObjects(JSON.parse(encodeText(entries, (cols) => cols.slice().sort(() => r() - 0.5))));
        t.check(Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((n) => own(b, n)
            && Object.keys(a[n]).length === Object.keys(b[n]).length && Object.keys(a[n]).every((c) => a[n][c] === b[n][c])),
        () => 'map ' + i + ': another column order decoded differently');
    }
    return t;
}

/** D4 The object form passes through as the same object. */
function D4(page) {
    const t = tally();
    const r = gen.rng(104);
    for (let i = 0; i < 200; i++) {
        const obj = {};
        samplerEntries(r, r.int(0, 10)).forEach(([n, row]) => { if (n !== '__proto__' && n !== 'cols') obj[n] = row; });
        t.check(page.rowsToObjects(obj) === obj, () => 'map ' + i + ' in object form was rebuilt');
    }
    for (const v of [null, undefined]) t.check(page.rowsToObjects(v) === v, () => 'rowsToObjects(' + v + ') changed it');
    return t;
}

/** D5 Every per-sampler map of a message is decoded; nothing else changes. */
function D5(page) {
    const t = tally();
    const r = gen.rng(105);
    for (let i = 0; i < 120; i++) {
        const simple = () => samplerEntries(r, r.int(0, 8)).filter(([n]) => !/^(__proto__|cols|rows)$/.test(n));
        const maps = {};
        const slot = (key, j) => { maps[key + j] = simple(); return '{"timestamp":' + (1797781200000 + j * 2000) + ',"overall":{"samples":' + j
            + ',"p95":' + (j * 1.5) + '},"samplers":' + encodeText(maps[key + j]) + '}'; };
        maps.samplers = simple(); maps.samplerStats = simple();
        const n1 = r.int(0, 4), n2 = r.int(0, 3), n3 = r.int(0, 3);
        const text = '{"type":"' + r.pick(['catchup', 'bucket']) + '","testName":"t","interval":2000,"cumulativeStats":{"totalSamples":' + i
            + '},"knownSamplers":["a","b"],"samplers":' + encodeText(maps.samplers) + ',"samplerStats":' + encodeText(maps.samplerStats)
            + ',"recentBuckets":[' + range(n1).map((j) => slot('recent', j)).join(',') + ']'
            + ',"overviewBuckets":[' + range(n2).map((j) => slot('ovb', j)).join(',') + ']'
            + ',"overview":[' + range(n3).map((j) => slot('ov', j)).join(',') + ']}';
        const d = page.decodeColumnar(JSON.parse(text));
        const ref = JSON.parse(text);
        sameRows(t, 'message ' + i + ' samplers', d.samplers, maps.samplers);
        sameRows(t, 'message ' + i + ' samplerStats', d.samplerStats, maps.samplerStats);
        [['recentBuckets', 'recent', n1], ['overviewBuckets', 'ovb', n2], ['overview', 'ov', n3]].forEach(([list, key, n]) => {
            for (let j = 0; j < n; j++) {
                sameRows(t, 'message ' + i + ' ' + list + '[' + j + ']', d[list][j].samplers, maps[key + j]);
                t.check(JSON.stringify(d[list][j].overall) === JSON.stringify(ref[list][j].overall) && d[list][j].timestamp === ref[list][j].timestamp,
                    () => 'message ' + i + ' ' + list + '[' + j + ']: a field beside samplers changed');
            }
        });
        for (const k of ['type', 'testName', 'interval', 'cumulativeStats', 'knownSamplers']) {
            t.check(JSON.stringify(d[k]) === JSON.stringify(ref[k]), () => 'message ' + i + ': ' + k + ' changed');
        }
    }
    return t;
}
function range(n) { const a = []; for (let i = 0; i < n; i++) a.push(i); return a; }

/** D6 The real wire: every row as long as its columns, every decoded object exactly the columns. */
function D6(page) {
    const t = tally();
    for (const c of gen.realCatchups()) {
        const raw = JSON.parse(c.text);
        const maps = [['samplers', raw.samplers], ['samplerStats', raw.samplerStats]];
        (raw.recentBuckets || []).forEach((b, j) => maps.push(['recentBuckets[' + j + ']', b.samplers]));
        (raw.overviewBuckets || []).forEach((b, j) => maps.push(['overviewBuckets[' + j + ']', b.samplers]));
        const d = page.decodeColumnar(JSON.parse(c.text));
        const decoded = { samplers: d.samplers, samplerStats: d.samplerStats };
        (d.recentBuckets || []).forEach((b, j) => { decoded['recentBuckets[' + j + ']'] = b.samplers; });
        (d.overviewBuckets || []).forEach((b, j) => { decoded['overviewBuckets[' + j + ']'] = b.samplers; });
        for (const [where, m] of maps) {
            if (!m) continue;
            if (!t.check(Array.isArray(m.cols) && m.rows && typeof m.rows === 'object', () => c.name + ' ' + where + ' is not columnar')) continue;
            const names = Object.keys(m.rows);
            const out = decoded[where];
            t.check(Object.keys(out).length === names.length, () => c.name + ' ' + where + ': ' + Object.keys(out).length + ' names out of ' + names.length);
            for (const n of names) {
                t.check(m.rows[n].length === m.cols.length, () => c.name + ' ' + where + ' ' + n + ': ' + m.rows[n].length + ' values for ' + m.cols.length + ' columns');
                t.check(own(out, n) && Object.keys(out[n]).length === m.cols.length && m.cols.every((col, i) => out[n][col] === m.rows[n][i]),
                    () => c.name + ' ' + where + ' ' + n + ' decoded to ' + JSON.stringify(out[n]));
            }
        }
    }
    return t;
}

const LAWS = {
    G1, G2, G3, G4, G5, G6, G7, G8, G9, G10, G11,
    G12: (p) => G12G13(p, 'G12'), G13: (p) => G12G13(p, 'G13'),
    F1, F2, F3, F4, F5, F6, F7, F8, F9, F10, F11, F12, F13: (p) => F13(p, 'F13'), F13b: (p) => F13(p, 'F13b'), F14, F15, F16,
    D1: (p) => D1(p, 'D1'), D2: (p) => D1(p, 'D2'), D3, D4, D5, D6
};

module.exports = { LAWS, groupingRuns, group, periods };

// made with love for performance testing
