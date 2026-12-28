/**
 * An open row's mini-charts show what the filter bar says, at once: on an ended run, and while they are zoomed (F-345).
 * docs/Tutorial/03-Timeline-Tab.md: Metric and Granularity affect the "per-sampler detail charts in the Samplers tab".
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, openTab, zoomOf } = require('./chart-page');
const { runCatchup, slot } = require('../playwright/setup/run-data');

const NAME = 'POST /checkout';
const press = async (page, selector) => { page.document.querySelector(selector).click(); await page.settled(); };
/** What a chart draws for the sampler: its points and its colour. */
function drawn(chart, name) {
    const line = chart.getOption().series.find((s) => name === undefined || s.name === name);
    return { points: line.data, color: line.itemStyle.color };
}
const minis = (page, name) => ['rt', 'tp', 'er'].map((kind) => page.chart('detail-' + kind + '-' + page.detailKey(name)));
async function withOpenRow(catchup, name = NAME) {
    const page = openPage(catchup);
    await openTab(page, 'samplers');
    await press(page, `#samplerTableBody tr[data-sampler="${name}"]`);
    return page;
}
/** The three charts, against the Timeline's own charts for the same sampler. */
async function sameAsTheTimeline(page, name, when) {
    const small = minis(page, name).map((c) => drawn(c));
    await openTab(page, 'timeline');
    ['responseTimeChart', 'throughputChart', 'errorRateChart'].forEach((id, i) => assert.deepStrictEqual(small[i], drawn(page.chart(id), name), id + ', ' + when));
    await openTab(page, 'samplers');
}

test('F-345: after the run, Metric, Granularity and Palette reach an open row\'s mini-charts at once', async () => {
    const page = await withOpenRow(runCatchup());
    const before = drawn(minis(page, NAME)[0]);
    await press(page, '[data-metric="avgResponseTime"]');
    await press(page, '[data-gran="5"]');
    await press(page, '[data-palette="high-contrast"]');
    const after = drawn(minis(page, NAME)[0]);
    assert.ok(after.points.length < before.points.length && after.color !== before.color, 'still ' + after.points.length + ' points in ' + after.color);
    await sameAsTheTimeline(page, NAME, 'after Mean, 10s and High Contrast');
});

test('F-345: a colour picked for the sampler reaches its mini-charts, while the run goes on too', async () => {
    for (const running of [false, true]) {
        const page = await withOpenRow(runCatchup({ running, endedAgoMs: running ? 0 : 600000 }));
        page.S.customColors[NAME] = '#aa3377';
        page.debouncedRefresh();
        await page.settled();
        minis(page, NAME).forEach((c) => assert.strictEqual(drawn(c).color, page.getColor(NAME, 0), running ? 'running' : 'ended'));
        await sameAsTheTimeline(page, NAME, 'with its own colour');
    }
});

test('F-345: zoomed mini-charts take the choice where they are zoomed to, and hold still through updates', async () => {
    const page = await withOpenRow(runCatchup({ running: true, endedAgoMs: 0 }));
    await press(page, '#samplerTableBody tr[data-sampler="GET /search"]');
    const charts = [...minis(page, NAME), ...minis(page, 'GET /search')];
    const update = async () => { page.receive({ ...slot(page.S.timestamps[page.S.timestamps.length - 1] + 2000), samplerStats: runCatchup().samplerStats }); await page.settled(); };
    charts[4].dispatchAction({ type: 'dataZoom', start: 30, end: 60 }); // zooms them all
    const at = zoomOf(charts[0]).values;
    await press(page, '[data-metric="maxResponseTime"]');
    charts.forEach((c) => assert.deepStrictEqual(zoomOf(c).values, at));
    assert.strictEqual(drawn(charts[0]).points[0][1], 550, 'Max of ' + NAME);
    const points = drawn(charts[0]).points.length;
    await update();
    assert.strictEqual(drawn(charts[0]).points.length, points, 'an update while zoomed');
    // A row opened now joins at the same part, and zoomed out again they all go on.
    await press(page, '#samplerTableBody tr[data-sampler="POST /token"]');
    assert.deepStrictEqual(zoomOf(minis(page, 'POST /token')[1]).values, at);
    charts[2].dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
    await update();
    assert.strictEqual(drawn(charts[0]).points.length, page.S.timestamps.length);
});

test('F-345: with the last row closed its zoom is over: the next one opens whole', async () => {
    const page = await withOpenRow(runCatchup());
    minis(page, NAME)[0].dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
    await press(page, `#samplerTableBody tr[data-sampler="${NAME}"]`);
    await press(page, '#samplerTableBody tr[data-sampler="POST /token"]');
    assert.deepStrictEqual(zoomOf(minis(page, 'POST /token')[0]).share, [0, 100]);
});

// made with love for performance testing
