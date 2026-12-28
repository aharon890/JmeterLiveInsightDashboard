/**
 * What the tester chose on a chart stays: the time it is zoomed to (F-285) and a line or slice switched off in its legend
 * (F-264), through the next update, a tab, every control of the filter bar, the run's end, and in an exported snapshot
 * (docs/FEATURES.md, "Explore Mode" and "Legend toggle"). Return to Live and another run start over.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, openSnapshot, openTab, zoomOf, hiddenOn, SUMMARY, TIMELINE } = require('./chart-page');
const { runCatchup, slot } = require('../playwright/setup/run-data');

const LIVE = { running: true, endedAgoMs: 0 };
const ERRORS = { byCode: { '500/Internal Server Error': 7, '503/Service Unavailable': 3 }, bySampler: { 'GET /search': 10 } };
/** One more update of the run on the page. */
const update = (page) => page.receive({ ...slot(page.S.timestamps[page.S.timestamps.length - 1] + 2000), errorSummary: ERRORS });
const press = (selector) => (page) => page.document.querySelector(selector).click();
/** Everything that draws the page's charts again: what it is, and what the tester does. */
const REDRAWS = [
    ['another tab and back', async (page) => { const at = page.document.querySelector('.tab-btn.active').dataset.tab; await openTab(page, 'samplers'); await openTab(page, at); }],
    ['Metric', press('[data-metric="p99"]')], ['Granularity', press('[data-gran="3"]')], ['Window', press('[data-window="300"]')],
    ['a sampler', press('#samplerFilterList .sampler-pill:nth-child(4)')], ['Palette', press('[data-palette="okabe-ito"]')], ['Line', press('[data-thickness="3"]')],
    ['Clock / Elapsed', press('#timeDisplayBtn')], ['the dark theme', press('button[title="Toggle dark mode"]')], ['the colorblind mode', press('button[title="Toggle colorblind mode"]')],
    ['the last update', update],
    ["the run's end", (page) => page.handleEvent({ event: 'testEnded', data: { endTime: page.S.timestamps[page.S.timestamps.length - 1] + 900 } })]
];
/** The charts that are not zoomed to `want` (each end within a second), and what they show. */
const elsewhere = (page, ids, want) => ids.map((id) => [id, zoomOf(page.chart(id)).values])
    .filter(([, v]) => Math.abs(v[0] - want[0]) > 1000 || Math.abs(v[1] - want[1]) > 1000)
    .map(([id, v]) => id + ' shows ' + v.map((t) => ((t - page.S.timestamps[0]) / 1000).toFixed(1)).join('..') + ' s');

for (const [tab, ids] of [['summary', SUMMARY], ['timeline', TIMELINE]]) {
    test('F-285: a zoom on the ' + tab + ' tab stays where it is through everything that draws the charts again', async () => {
        const page = openPage(runCatchup(LIVE));
        await openTab(page, tab);
        page.chart(ids[0]).dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
        const want = zoomOf(page.chart(ids[0])).values, lost = [];
        for (const [what, redraw] of REDRAWS) {
            await redraw(page);
            await page.settled();
            if (what === 'Granularity') want[0] -= want[0] % 6000; // from here on points of 6 s, drawn from the start of the one it begins in
            elsewhere(page, ids, want).forEach((x) => lost.push('after ' + what + ': ' + x));
            if (what !== "the run's end") assert.strictEqual(page.document.getElementById('liveLabel').textContent, 'EXPLORING', what);
        }
        assert.strictEqual(lost.length, 0, lost.length + ' times the zoom moved, the first: ' + lost[0]);
    });
}

test('F-285: a tab opened after the zoom shows the same part of the run', async () => {
    const page = openPage(runCatchup(LIVE));
    page.chart('summaryRTChart').dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
    await openTab(page, 'timeline');
    assert.deepStrictEqual(elsewhere(page, TIMELINE, zoomOf(page.chart('summaryRTChart')).values), []);
});

test('F-285: Return to Live shows the whole run again, after the run\'s end too; another run starts whole and live', async () => {
    for (const ended of [false, true]) {
        const page = openPage(runCatchup(LIVE));
        page.chart('summaryRTChart').dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
        if (ended) page.handleEvent({ event: 'testEnded', data: { endTime: Date.now() } });
        page.returnToLive();
        assert.deepStrictEqual(zoomOf(page.chart('summaryRTChart')).share, [0, 100], ended ? 'after the end' : 'while it runs');
        await openTab(page, 'timeline');
        TIMELINE.forEach((id) => assert.deepStrictEqual(zoomOf(page.chart(id)).share, [0, 100], id));
    }
    const page = openPage(runCatchup(LIVE));
    page.chart('summaryRTChart').dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
    page.chart('summaryRTChart').dispatchAction({ type: 'legendToggleSelect', name: 'GET /search' });
    page.catchUp(runCatchup({ ...LIVE, minutes: 2 }));
    assert.deepStrictEqual(zoomOf(page.chart('summaryRTChart')).share, [0, 100]);
    assert.deepStrictEqual(hiddenOn(page.chart('summaryRTChart')), []);
    assert.strictEqual(page.document.getElementById('liveLabel').textContent, 'LIVE');
    assert.ok(!page.document.getElementById('returnLiveBtn').classList.contains('visible'));
});

/** Three ways a zoomed chart, or one linked to it, has no line to draw. */
const names = (chart) => chart.getModel().getComponent('legend', 0).getData().map((m) => m.get('name')).filter(Boolean);
const NO_LINE = [
    ['the Samplers of the filter bar at None', 'timeline', 'throughputChart', (page) => { page.selectAllSamplers(false); return page.settled(); }, () => { }],
    ['every line of Connect Time & Latency switched off', 'timeline', 'responseTimeChart', (page) => { const c = page.chart('connectLatencyChart'); names(c).forEach((name) => c.dispatchAction({ type: 'legendToggleSelect', name })); }, () => { }],
    ['every line of the zoomed chart switched off, and one on again', 'summary', 'summaryRTChart', (page) => { const c = page.chart('summaryRTChart'); names(c).forEach((name) => c.dispatchAction({ type: 'legendToggleSelect', name })); },
        (page) => page.chart('summaryRTChart').dispatchAction({ type: 'legendToggleSelect', name: 'GET /search' })]
];
for (const [what, tab, id, before, after] of NO_LINE) {
    test('F-285: a zoom stays with ' + what, async () => {
        const page = openPage(runCatchup(LIVE)), first = page.S.timestamps[0], last = page.S.timestamps[page.S.timestamps.length - 1];
        await openTab(page, tab);
        await before(page);
        page.chart(id).dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
        after(page);
        const want = [first + .3 * (last - first), first + .6 * (last - first)], all = tab === 'summary' ? SUMMARY : TIMELINE;
        assert.deepStrictEqual(elsewhere(page, all, want), []);
        press('[data-metric="p99"]')(page);
        await page.settled();
        assert.deepStrictEqual(elsewhere(page, all, want), [], 'after Metric');
        assert.strictEqual(page.document.getElementById('liveLabel').textContent, 'EXPLORING');
    });
}

test('F-285: a zoom narrower than two points of a longer Granularity still shows a line, and is itself again at 2s', async () => {
    const page = openPage(runCatchup(LIVE));
    const chart = page.chart('summaryRTChart'), first = page.S.timestamps[0];
    chart.dispatchAction({ type: 'dataZoom', startValue: first + 61000, endValue: first + 69000 });
    const drawn = () => chart.getModel().getSeriesByIndex(0).getData().count();
    press('[data-gran="15"]')(page);
    await page.settled();
    assert.ok(drawn() >= 2, 'points in view at 30s: ' + drawn());
    press('[data-gran="1"]')(page);
    await page.settled();
    assert.deepStrictEqual(elsewhere(page, SUMMARY, [first + 61000, first + 69000]), []);
});

/** The page with a run that began 40 s into a minute, zoomed to this part of it, in s from its first update. */
async function zoomedRun(from, to) {
    const page = openPage(runCatchup({ ...LIVE, minutes: 8, now: Math.floor(Date.now() / 60000) * 60000 + 38000 })), first = page.S.timestamps[0];
    assert.strictEqual(first % 60000, 40000);
    await granularity(page, 1); // Auto draws points of 6 s
    page.chart('summaryRTChart').dispatchAction({ type: 'dataZoom', startValue: first + from * 1000, endValue: first + to * 1000 });
    return page;
}
const seconds = (page, id) => zoomOf(page.chart(id)).values.map((t) => Math.round((t - page.S.timestamps[0]) / 1000));
async function granularity(page, updates) { press('[data-gran="' + updates + '"]')(page); await page.settled(); }

test('F-285: at a longer Granularity a zoom begins with the whole period it begins in, and is itself again at 2s', async () => {
    for (const [from, to, updates, points] of [[0, 180, 30, [-40, 20, 80, 140]], [25, 135, 30, [20, 80]], [0, 60, 15, [-10, 20, 50]], [20, 140, 30, [20, 80, 140]]]) {
        const page = await zoomedRun(from, to), first = page.S.timestamps[0];
        await granularity(page, updates);
        const line = page.chart('summaryRTChart').getModel().getSeriesByIndex(0).getData();
        assert.deepStrictEqual(Array.from({ length: line.count() }, (_, i) => (line.get('x', i) - first) / 1000), points, from + '..' + to + ' s with a point every ' + updates * 2 + ' s');
        await granularity(page, 1);
        assert.deepStrictEqual(seconds(page, 'summaryRTChart'), [from, to]);
    }
});

test('F-285: a zoom inside the last period of a longer Granularity shows its last two points, and the keys 0 and - work there', async () => {
    // Points every 60 s stand at -40, 20 ... 380, 440, and every 30 s at 440 and 470; the last update is at 478
    for (const [from, to, updates, shown] of [[445, 475, 30, [380, 440]], [440, 478, 30, [380, 440]], [472, 476, 15, [440, 470]], [478 - 4, 478, 1, [474, 478]]]) {
        const page = await zoomedRun(from, to), id = 'summaryRTChart', what = from + '..' + to + ' s with a point every ' + updates * 2 + ' s';
        await granularity(page, updates);
        assert.deepStrictEqual(seconds(page, id), shown, what);
        assert.strictEqual(page.document.getElementById('liveLabel').textContent, 'EXPLORING');
        await granularity(page, 1);
        assert.deepStrictEqual(seconds(page, id), [from, to], what + ', back at 2s');
        await granularity(page, updates);
        const el = page.document.getElementById(id), [start] = seconds(page, id);
        el.focus();
        el.press('-');
        assert.ok(seconds(page, id)[0] < start, what + ': - shows more');
        el.press('0');
        await granularity(page, 1);
        assert.deepStrictEqual(zoomOf(page.chart(id)).share, [0, 100], what + ': 0 ends the zoom');
    }
});

test('F-285: 0 and - end a zoom that a longer Granularity can only show as the whole run', async () => {
    for (const key of ['0', '-']) {
        const page = openPage(runCatchup({ ...LIVE, minutes: 1 })), chart = page.chart('summaryRTChart'), first = page.S.timestamps[0], last = page.S.timestamps.length * 2000;
        chart.dispatchAction({ type: 'dataZoom', startValue: first + 20_000, endValue: first + last - 10_000 });
        await granularity(page, 30);
        assert.deepStrictEqual(zoomOf(chart).share, [0, 100]);
        page.document.getElementById('summaryRTChart').focus();
        page.document.getElementById('summaryRTChart').press(key);
        await granularity(page, 1);
        assert.deepStrictEqual(zoomOf(chart).share, [0, 100], key);
    }
});

test('F-285: turned on the Summary and on the Timeline in turn, at a long Granularity, the part keeps its width', async () => {
    const page = await zoomedRun(130, 310), drag = (id, by) => { const [from, to] = zoomOf(page.chart(id)).values; page.chart(id).dispatchAction({ type: 'dataZoom', startValue: from + by, endValue: to + by }); };
    const wheel = (id, by) => { const [from, to] = zoomOf(page.chart(id)).share, more = (to - from) * (by - 1) / 2; page.chart(id).dispatchAction({ type: 'dataZoom', start: from - more, end: to + more }); };
    await granularity(page, 30);
    for (let i = 0; i < 8; i++) {
        const [tab, id] = i % 2 ? ['timeline', 'throughputChart'] : ['summary', 'summaryRTChart'];
        await openTab(page, tab);
        drag(id, i % 4 < 2 ? 10_000 : -10_000);
        assert.deepStrictEqual(elsewhere(page, i % 2 ? TIMELINE : SUMMARY, zoomOf(page.chart(id)).values), []);
    }
    await granularity(page, 1);
    assert.deepStrictEqual(seconds(page, 'throughputChart'), [130, 310]);
    await granularity(page, 30);
    for (let i = 0; i < 8; i++) { await openTab(page, i % 2 ? 'timeline' : 'summary'); wheel(i % 2 ? 'throughputChart' : 'summaryRTChart', i % 2 ? .8 : 1.25); }
    await granularity(page, 1);
    const [from, to] = seconds(page, 'throughputChart');
    assert.ok(Math.abs(to - from - 180) <= 1 && Math.abs(from - 130) < 30, 'zoomed out and in four times: ' + from + '..' + to + ' s');
});

test('F-285: with one end of the zoom moved the other stays, and zoomed out to the first update it begins there', async () => {
    const page = await zoomedRun(130, 310), chart = page.chart('summaryRTChart'), first = page.S.timestamps[0];
    await granularity(page, 30);
    chart.dispatchAction({ type: 'dataZoom', startValue: zoomOf(chart).values[0], endValue: first + 400_000 });
    await granularity(page, 1);
    assert.deepStrictEqual(seconds(page, 'summaryRTChart'), [130, 400]);
    await granularity(page, 30);
    chart.dispatchAction({ type: 'dataZoom', start: 0, end: 90 });
    await granularity(page, 1);
    assert.strictEqual(zoomOf(chart).share[0], 0);
});

test('F-285: a zoom made after the whole run was shown again owes nothing to the one before', async () => {
    const page = await zoomedRun(130, 310), first = page.S.timestamps[0];
    await granularity(page, 30);
    await openTab(page, 'timeline');
    page.chart('responseTimeChart').dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
    page.chart('throughputChart').dispatchAction({ type: 'dataZoom', startValue: first + 200_000, endValue: first + 400_000 });
    await granularity(page, 1);
    assert.deepStrictEqual(seconds(page, 'throughputChart'), [200, 400]);
});

test('F-285: a Window that begins inside the zoomed part shows the rest of it, and Full the whole part', async () => {
    const page = await zoomedRun(300, 470);
    page.handleEvent({ event: 'testEnded', data: { endTime: page.S.timestamps[0] + 480_000 } }); // the Window ends here, and not at the clock's time
    await granularity(page, 1);
    press('[data-window="60"]')(page);
    await page.settled();
    assert.deepStrictEqual(seconds(page, 'summaryRTChart'), [420, 470]);
    press('[data-window="0"]')(page);
    await page.settled();
    assert.deepStrictEqual(seconds(page, 'summaryRTChart'), [300, 470]);
});

test('F-285: a Window that begins after the zoomed part is drawn whole, and Full shows the part again', async () => {
    const page = openPage(runCatchup(LIVE));
    const first = page.S.timestamps[0];
    page.chart('summaryRTChart').dispatchAction({ type: 'dataZoom', startValue: first + 10000, endValue: first + 40000 });
    press('[data-window="60"]')(page);
    await page.settled();
    assert.deepStrictEqual(zoomOf(page.chart('summaryRTChart')).share, [0, 100]);
    press('[data-window="0"]')(page);
    await page.settled();
    assert.deepStrictEqual(elsewhere(page, SUMMARY, [first + 10000, first + 40000]), []);
});

test('F-264: a line switched off in a legend stays off through everything that draws the charts again, until it is switched on', async () => {
    for (const [tab, ids] of [['summary', SUMMARY], ['timeline', ['responseTimeChart', 'throughputChart', 'errorRateChart']]]) {
        const page = openPage(runCatchup(LIVE)), back = [];
        await openTab(page, tab);
        page.chart(ids[0]).dispatchAction({ type: 'legendToggleSelect', name: 'GET /search' });
        for (const [what, redraw] of [['the next update', update], ...REDRAWS]) {
            await redraw(page);
            await page.settled();
            for (const id of ids) if (!hiddenOn(page.chart(id)).includes('GET /search')) back.push('after ' + what + ' on ' + id);
        }
        assert.strictEqual(back.length, 0, 'the line was back ' + back.length + ' times, the first: ' + back[0]);
        page.chart(ids[0]).dispatchAction({ type: 'legendToggleSelect', name: 'GET /search' });
        await update(page);
        page.handleEvent({ event: 'testEnded', data: { endTime: Date.now() } });
        await page.settled();
        ids.forEach((id) => assert.deepStrictEqual(hiddenOn(page.chart(id)), [], id));
    }
});

test('F-264: a slice of the error pie stays off, while the charts are zoomed too, and a long legend stays where it was scrolled', async () => {
    const page = openPage({ ...runCatchup(LIVE), errorSummary: ERRORS });
    page.chart('summaryRTChart').dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
    await openTab(page, 'errors');
    page.chart('errorPieChart').dispatchAction({ type: 'legendToggleSelect', name: '503/Service Unavailable' });
    page.chart('errorPieChart').dispatchAction({ type: 'legendScroll', scrollDataIndex: 1, legendIndex: 0 });
    for (let i = 0; i < 3; i++) { update(page); await page.settled(); }
    assert.deepStrictEqual(hiddenOn(page.chart('errorPieChart')), ['503/Service Unavailable']);
    assert.strictEqual(page.chart('errorPieChart').getModel().getComponent('legend', 0).option.scrollDataIndex, 1);
});

test('F-285: in the snapshot too a zoom made with every line switched off stays', async () => {
    const snap = await openSnapshot(openPage(runCatchup({ minutes: 5 }))), chart = snap.chart('summaryRTChart');
    names(chart).forEach((name) => chart.dispatchAction({ type: 'legendToggleSelect', name }));
    chart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
    snap.document.querySelector('button[onclick="setMetric(\'p99\')"]').click();
    await snap.settled();
    assert.deepStrictEqual(zoomOf(snap.chart('summaryRTChart')).share.map(Math.round), [30, 60]);
});

test('F-285, F-264: the snapshot keeps a zoom and a switched-off line through each of its controls, each chart its own', async () => {
    const snap = await openSnapshot(openPage(runCatchup({ minutes: 5 })));
    await openTab(snap, 'timeline');
    snap.chart('responseTimeChart').dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
    snap.chart('responseTimeChart').dispatchAction({ type: 'legendToggleSelect', name: 'GET /search' });
    const want = zoomOf(snap.chart('responseTimeChart')).values;
    for (const control of ['button[onclick="setMetric(\'p99\')"]', 'button[onclick="setLine(3)"]', 'button[onclick="setPalette(\'okabe-ito\')"]', '#samplerFilters .sampler-pill:nth-child(2)',
        'button[onclick="toggleTime()"]', 'button[onclick="toggleDark()"]', 'button[onclick="toggleCb()"]']) {
        snap.document.querySelector(control).click();
        await snap.settled();
        assert.deepStrictEqual(zoomOf(snap.chart('responseTimeChart')).values, want, control);
        assert.deepStrictEqual(hiddenOn(snap.chart('responseTimeChart')), ['GET /search'], control);
        assert.deepStrictEqual(zoomOf(snap.chart('throughputChart')).share, [0, 100], control);
    }
});

// made with love for performance testing
