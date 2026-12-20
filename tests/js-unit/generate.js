/**
 * Data for the laws in relations.js: generated runs (data set A), hand-made edge runs (data
 * set B) and the two real catch-ups in data/ (data set C).
 *
 * Generated runs come from a seeded generator, so a failure names its seed and replays.
 * The gate runs a fixed list of seeds; JS_UNIT_SEED=<n> and JS_UNIT_RUNS=<n> explore others.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const MINUTE = 60000;

/** mulberry32: small, seeded, and the same on every machine. */
function rng(seed) {
    let s = seed >>> 0;
    const next = () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    next.int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
    next.pick = (list) => list[Math.floor(next() * list.length)];
    next.chance = (p) => next() < p;
    return next;
}

/** The seeds the gate runs, and how many runs each relation gets. */
function seeds() {
    const one = process.env.JS_UNIT_SEED;
    const runs = parseInt(process.env.JS_UNIT_RUNS || '', 10);
    const base = one !== undefined && one !== '' ? parseInt(one, 10) : 20261220;
    const n = runs > 0 ? runs : 150;
    const list = [];
    for (let i = 0; i < n; i++) list.push(base + i * 7919);
    return list;
}

const INTERVALS = [1000, 2000, 2000, 2000, 3000, 4000, 5000];

/**
 * A run: the slots as the page stores them, one line per sampler plus the Σ Total line.
 *   { seed, iv, times, ended, lines: { name: { samples[], values: { metric: [] } } } }
 * A sampler absent from a slot has null values and 0 samples there, as the page pushes them
 * (appendBucket). Rates are samples over the nominal slot width, as the server divides.
 */
function generatedRun(seed, opts) {
    const r = rng(seed);
    const o = opts || {};
    const iv = o.iv || r.pick(INTERVALS);
    const n = o.slots || r.pick([1, 2, 3, r.int(4, 40), r.int(40, 160), r.int(160, 400)]);
    const start = (1797781200000 + r.int(0, 600) * 1000);
    const t0 = start - (start % iv);
    const times = [];
    for (let i = 0; i < n; i++) times.push(t0 + i * iv);
    const samplerCount = r.int(1, 5);
    const lines = {};
    const pauseAt = r.chance(0.3) ? r.int(0, n - 1) : -1;
    const pauseLen = r.int(1, 20);
    for (let s = 0; s < samplerCount; s++) {
        const presence = r.pick([1, 1, 0.8, 0.4, 0.1]);
        const scale = r.pick([1, 10, 100, 1000, 30000, 120000]);
        const samples = [], vals = {};
        for (const m of ['avgResponseTime', 'maxResponseTime', 'p95', 'throughput', 'errorRate', 'receivedBytesPerSec']) vals[m] = [];
        for (let i = 0; i < n; i++) {
            const paused = pauseAt >= 0 && i >= pauseAt && i < pauseAt + pauseLen;
            const present = !paused && r.chance(presence);
            const count = present ? r.int(1, 60) : 0;
            samples.push(count);
            if (!present) {
                for (const m of Object.keys(vals)) vals[m].push(null);
                continue;
            }
            const mean = Math.max(1, r() * scale);
            const errors = r.chance(0.3) ? r.int(0, count) : 0;
            vals.avgResponseTime.push(mean);
            vals.maxResponseTime.push(mean * (1 + r() * 3));
            vals.p95.push(mean * (1 + r()));
            vals.throughput.push(count / (iv / 1000));
            vals.errorRate.push(errors / count * 100);
            vals.receivedBytesPerSec.push(count * r.int(100, 5000) / (iv / 1000));
        }
        lines['sampler ' + s] = { samples, values: vals };
    }
    lines['\u03A3 Total'] = totalLine(lines, n);
    const ended = o.ended === undefined ? r.chance(0.7) : o.ended;
    return { seed, iv, times, ended, lines };
}

/** The Σ Total line made from the samplers, as the server's overall map is. */
function totalLine(lines, n) {
    const names = Object.keys(lines);
    const samples = [], values = { avgResponseTime: [], maxResponseTime: [], p95: [], throughput: [], errorRate: [], receivedBytesPerSec: [] };
    for (let i = 0; i < n; i++) {
        let c = 0, sm = 0, sp = 0, se = 0, mx = null, tp = 0, rb = 0;
        for (const name of names) {
            const l = lines[name], w = l.samples[i];
            if (!w) continue;
            c += w;
            sm += l.values.avgResponseTime[i] * w;
            sp += l.values.p95[i] * w;
            se += l.values.errorRate[i] * w;
            mx = mx === null ? l.values.maxResponseTime[i] : Math.max(mx, l.values.maxResponseTime[i]);
            tp += l.values.throughput[i];
            rb += l.values.receivedBytesPerSec[i];
        }
        samples.push(c);
        values.avgResponseTime.push(c ? sm / c : null);
        values.p95.push(c ? sp / c : null);
        values.errorRate.push(c ? se / c : 0);
        values.maxResponseTime.push(mx);
        values.throughput.push(tp);
        values.receivedBytesPerSec.push(rb);
    }
    return { samples, values };
}

/**
 * The server's closed minutes for a run, as minuteOf hands them to downsample: an exact
 * percentile per closed minute (a number the slots cannot give, so the test can tell it
 * from an average), undefined for a minute not yet closed. `closedBefore` is the end of the
 * last closed minute.
 */
function minuteTier(run, line, metric, closedBefore, seed) {
    const r = rng(seed);
    const exact = new Map();
    for (const t of run.times) {
        const k = t - (t % MINUTE);
        if (k + MINUTE <= closedBefore && !exact.has(k)) exact.set(k, 1000 + Math.round(r() * 1e6) / 100);
    }
    return (k) => (exact.has(k) ? exact.get(k) : undefined);
}

/** Data set B: hand-made runs at the edges. Each has a name the failure message gives. */
function edgeRuns() {
    const runs = [];
    const mk = (name, iv, times, samples, values, ended) => {
        const line = { samples, values: {} };
        for (const m of ['avgResponseTime', 'maxResponseTime', 'p95', 'throughput', 'errorRate', 'receivedBytesPerSec']) {
            line.values[m] = values.map((v, i) => (v === null ? null
                : m === 'throughput' ? samples[i] / (iv / 1000)
                : m === 'receivedBytesPerSec' ? samples[i] * 1000 / (iv / 1000)
                : m === 'errorRate' ? (samples[i] ? 10 : 0)
                : m === 'maxResponseTime' ? v * 2 : v));
        }
        runs.push({ seed: name, iv, times, ended, lines: { only: line } });
    };
    const T = 1797781200000; // a whole minute
    mk('one slot', 2000, [T + 4000], [3], [120], true);
    mk('one slot, live', 2000, [T + 4000], [3], [120], false);
    mk('a period holding one slot (starts one slot before a 6 s boundary)', 2000,
        [T + 4000, T + 6000, T + 8000, T + 10000], [1, 2, 3, 4], [100, 200, 300, 400], true);
    mk('starts on a minute', 2000, range(T, 2000, 45), fill(45, 5), fill(45, 250), true);
    mk('starts one slot after a minute', 2000, range(T + 2000, 2000, 45), fill(45, 5), fill(45, 250), true);
    mk('ends one slot into a minute', 2000, range(T + 30000, 2000, 16), fill(16, 2), fill(16, 900), true);
    mk('every value null (a pause), rates 0', 2000, range(T, 2000, 20), fill(20, 0), fill(20, null), true);
    mk('samples 0 with values present', 2000, range(T, 2000, 12), fill(12, 0), [5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27], true);
    mk('one huge value', 2000, range(T, 2000, 30), fill(30, 1), fill(30, 10).map((v, i) => (i === 17 ? 3600000 : v)), true);
    mk('5 s interval, 2m30s periods', 5000, range(T + 5000, 5000, 70), fill(70, 4), fill(70, 1500), true);
    mk('1 s interval, sparse', 1000, range(T + 1000, 1000, 95), range(0, 1, 95).map((i) => (i % 7 === 0 ? 1 : 0)),
        range(0, 1, 95).map((i) => (i % 7 === 0 ? 40 + i : null)), true);
    return runs;
}

function range(from, step, n) { const a = []; for (let i = 0; i < n; i++) a.push(from + i * step); return a; }
function fill(n, v) { const a = []; for (let i = 0; i < n; i++) a.push(v); return a; }

/** Data set C: real catch-ups, as the server sent them (columnar), from real JMeter runs. */
function realCatchups() {
    const dir = path.join(__dirname, 'data');
    return fs.readdirSync(dir).filter((f) => /^catchup-.*\.json$/.test(f)).sort().map((f) => ({
        name: f,
        text: fs.readFileSync(path.join(dir, f), 'utf8')
    }));
}

/**
 * A real catch-up (decoded by the page) as runs the grouping laws take: the live slots of
 * each line, and the server's closed minutes for G5.
 */
function runsFromCatchup(d) {
    const iv = d.interval;
    const slots = d.recentBuckets;
    const times = slots.map((b) => b.timestamp);
    const names = new Set();
    slots.forEach((b) => Object.keys(b.samplers || {}).forEach((n) => names.add(n)));
    const metrics = ['avgResponseTime', 'maxResponseTime', 'p95', 'throughput', 'errorRate', 'receivedBytesPerSec'];
    const lines = {};
    const lineOf = (pick) => {
        const values = {};
        metrics.forEach((m) => { values[m] = slots.map((b) => { const r = pick(b); return r && r[m] != null ? r[m] : null; }); });
        return { samples: slots.map((b) => { const r = pick(b); return r ? (r.samples || 0) : 0; }), values };
    };
    names.forEach((n) => { lines[n] = lineOf((b) => (b.samplers || {})[n]); });
    lines['\u03A3 Total'] = lineOf((b) => b.overall);
    const minutes = new Map();
    (d.overviewBuckets || []).forEach((m) => minutes.set(m.timestamp, m));
    return { seed: 'real ' + (d.testName || ''), iv, times, ended: !d.testRunning, lines, minutes, overviewInterval: d.overviewInterval || MINUTE };
}

// ---------------------------------------------------------------- names and values

/** Sampler names a JMeter label can be: anything. */
const SPECIAL_NAMES = ['GET /api/v2/items', 'Σ Total lookalike', '日本語のサンプラー', 'emoji 🚀 launch',
    '<b>markup</b>', 'say "quoted"', "it's", 'back\\slash', 'a,comma', '123', '007', '', ' ',
    'constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__', 'prototype', 'length'];

/** Whole characters (code points), so an emoji is one pick, not half of one. */
const ALPHABET = [...'abcdefghijklmnopqrstuvwxyz ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/-_.:&<>"\'é中🚀\u2028'];

function randomName(r) {
    if (r.chance(0.3)) return r.pick(SPECIAL_NAMES);
    let s = '';
    const len = r.int(1, 45);
    for (let i = 0; i < len; i++) s += r.pick(ALPHABET);
    return s;
}

/** Numbers at and around every format's edges, then random ones of every size. */
function numbers(r, count) {
    const edges = [0, 0.04, 0.05, 0.4, 0.5, 0.6, 0.94, 0.95, 0.99, 1, 1.004, 1.005, 1.006, 9.95, 99.95, 999, 999.4,
        999.5, 999.6, 999.99, 1000, 1000.01, 1049, 1050, 1949.99, 9999, 12345, 59899, 59949, 59950, 59999, 60000,
        60001, 89999, 3599999, 3600000, 86399999, 1e9, 123456789.987];
    const out = edges.slice();
    for (let i = 0; i < count; i++) {
        const scale = r.pick([1, 10, 1000, 60000, 1e6, 1e9]);
        out.push(r.chance(0.3) ? Math.round(r() * scale) : r() * scale);
    }
    return out;
}

module.exports = { rng, seeds, generatedRun, minuteTier, edgeRuns, realCatchups, runsFromCatchup, randomName, numbers, SPECIAL_NAMES, MINUTE };

// made with love for performance testing
