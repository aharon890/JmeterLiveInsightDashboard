/**
 * Point at a moment on one Timeline chart and the others show theirs of the same moment (F-749), and after a zoom with
 * the mouse at rest the box is asked for again (F-723). docs/Tutorial/03-Timeline-Tab.md: "All 5 Timeline charts follow".
 *
 * ECharts opens no hover box outside a browser. What is read here is what decides it: the time each chart is pointed at,
 * and the place its box is asked for. The text in the box is tests/playwright/chart-hover.spec.js.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, openSnapshot, openTab, zoomOf, pointedAt, pointAt, TIMELINE } = require('./chart-page');
const { runCatchup, slot } = require('../playwright/setup/run-data');

const NAMES = ['Log in', 'Browse', 'Pay'];
const full = (catchup) => { catchup.recentBuckets.forEach((b) => Object.values(b.samplers).forEach((s) => { s.receivedBytesPerSec = 1000; })); return catchup; };
/** Users who log in once and then work: "Log in", the first in the list, has a sample in the first slot only. */
function logInOnce(options) {
    const catchup = full(runCatchup({ names: NAMES, minutes: 2, ...options }));
    catchup.recentBuckets.slice(1).forEach((b) => { delete b.samplers['Log in']; });
    return catchup;
}
async function timeline(options) {
    const page = openPage(logInOnce(options));
    await openTab(page, 'timeline');
    return page;
}
/** What a chart is asked for from here on. */
function askedOf(page, ids) {
    const asked = [];
    ids.forEach((id) => ['datazoom', 'hidetip', 'showtip'].forEach((what) => page.chart(id).on(what, (e) => {
        const axis = e.dataByCoordSys && e.dataByCoordSys[0].dataByAxis[0];
        asked.push({ id, what, x: e.x, y: e.y, at: axis ? axis.value : null, lines: axis ? axis.seriesDataIndices.length : 0 });
    })));
    /* The box is asked for as a movement of the mouse asks it; what ECharts makes of that needs a browser (chart-hover.spec.js). */
    ids.forEach((id) => { page.chart(id).getZr().handler.dispatch = (what, e) => asked.push({ id, what, x: e.zrX, y: e.zrY }); });
    asked.of = (id, what) => asked.filter((a) => a.id === id && a.what === what);
    return asked;
}

test('F-749: every chart follows at every point, where the first request has no sample too', async () => {
    const page = await timeline(), silent = [];
    page.S.timestamps.forEach((t, i) => {
        pointAt(page.chart('responseTimeChart'), t);
        assert.strictEqual(pointedAt(page.chart('responseTimeChart')), t, 'the chart pointed at');
        for (const id of TIMELINE.slice(1)) if (pointedAt(page.chart(id)) !== t) silent.push(id + ' at point ' + i);
    });
    assert.strictEqual(silent.length, 0, silent.length + ' of ' + 4 * page.S.timestamps.length + ' did not follow, the first: ' + silent[0]);
});

test('F-749: the box of a chart that follows opens at its own time, with the lines that have a value there, whichever chart is pointed at', async () => {
    const page = await timeline();
    for (const gran of [1, 5]) {
        page.document.querySelector('[data-gran="' + gran + '"]').click();
        await page.settled();
        const at = page.chart('throughputChart').getOption().series[1].data[7][0];
        for (const from of TIMELINE) {
            const asked = askedOf(page, TIMELINE);
            pointAt(page.chart(from), at);
            for (const id of TIMELINE.filter((x) => x !== from)) {
                const box = asked.of(id, 'showtip').pop();
                assert.ok(box, id + ' opened no box');
                assert.strictEqual(box.at, at, id);
                assert.ok(Math.abs(box.x - page.chart(id).convertToPixel({ xAxisIndex: 0 }, at)) < 1, id + ': the box is beside its line');
                assert.ok(box.lines >= 2, id + ' names ' + box.lines + ' lines');
            }
        }
    }
});

test('F-749: the mouse off the plot takes the pointer of the others away, and a zoom and a legend name still reach them', async () => {
    const page = await timeline();
    pointAt(page.chart('responseTimeChart'), page.S.timestamps[20]);
    page.chart('responseTimeChart').dispatchAction({ type: 'updateAxisPointer', currTrigger: 'leave' });
    TIMELINE.forEach((id) => assert.strictEqual(pointedAt(page.chart(id)), null, id));
    page.chart('bytesChart').dispatchAction({ type: 'dataZoom', start: 30, end: 60 });
    TIMELINE.forEach((id) => assert.deepStrictEqual(zoomOf(page.chart(id)).share, [30, 60], id));
    page.chart('responseTimeChart').dispatchAction({ type: 'legendToggleSelect', name: 'Pay' });
    assert.ok(!page.chart('throughputChart').getModel().getComponent('legend', 0).isSelected('Pay'));
});

test('F-749: the small charts of two open rows follow each other', async () => {
    const page = await timeline();
    await openTab(page, 'samplers');
    for (const name of ['Log in', 'Pay']) { page.document.querySelector('#samplerTableBody tr[data-sampler="' + name + '"]').click(); await page.settled(); }
    const charts = Object.values(page.S.detailCharts), at = page.S.timestamps[25];
    assert.strictEqual(charts.length, 6);
    pointAt(charts[1], at);
    charts.forEach((c, i) => assert.strictEqual(pointedAt(c), at, 'chart ' + i));
});

for (const where of ['the page', 'a snapshot']) {
    test('F-723: on ' + where + ' a zoom with the mouse at rest closes the old box, then asks once for the one under the mouse', async () => {
        const live = await timeline(), page = where === 'the page' ? live : await openSnapshot(live);
        await openTab(page, 'timeline');
        const linked = where === 'the page', chart = page.chart('responseTimeChart'), asked = askedOf(page, ['responseTimeChart', 'throughputChart']);
        chart.getZr().trigger('mousemove', { offsetX: 400, offsetY: 150 });
        chart.dispatchAction({ type: 'dataZoom', start: 20, end: 60 });
        chart.dispatchAction({ type: 'dataZoom', start: 30, end: 50 });
        assert.ok(asked.of('responseTimeChart', 'hidetip').length >= 2, 'a box was left to open again');
        assert.ok(!linked || asked.of('throughputChart', 'hidetip').length >= 2, 'the linked chart\'s box was left to open again');
        await page.settled();
        assert.deepStrictEqual(asked.of('responseTimeChart', 'mousemove').map((a) => [a.x, a.y]), [[400, 150]]);
        assert.strictEqual(asked[asked.length - 1].what, 'mousemove', 'asked before the other chart had followed');
    });

    test('F-723: on ' + where + ' a drag is left alone while the button is held, and the box is asked for when it is let go', async () => {
        const live = await timeline(), page = where === 'the page' ? live : await openSnapshot(live);
        await openTab(page, 'timeline');
        const chart = page.chart('responseTimeChart'), asked = askedOf(page, ['responseTimeChart', 'throughputChart']);
        const press = { offsetX: 400, offsetY: 150, event: { zrX: 400, zrY: 150 } };
        chart.getZr().trigger('mousemove', { offsetX: 400, offsetY: 150 });
        chart.getZr().trigger('mousedown', press);
        chart.dispatchAction({ type: 'dataZoom', start: 20, end: 60 });
        await page.settled();
        assert.strictEqual(asked.of('responseTimeChart', 'mousemove').length, 0, 'a movement made up in the middle of a drag');
        chart.getZr().trigger('mouseup', press);
        await page.settled();
        assert.deepStrictEqual(asked.of('responseTimeChart', 'mousemove').map((a) => [a.x, a.y]), [[400, 150]]);
    });
}

test('F-723: with the mouse on no chart a zoom opens no box, and a live update opens none either', async () => {
    const page = await timeline({ running: true, endedAgoMs: 0 }), asked = askedOf(page, TIMELINE);
    page.chart('responseTimeChart').getZr().trigger('mousemove', { offsetX: 400, offsetY: 150 });
    page.chart('responseTimeChart').getZr().trigger('globalout', {});
    page.chart('throughputChart').dispatchAction({ type: 'dataZoom', start: 20, end: 60 });
    page.returnToLive();
    page.receive(slot(page.S.timestamps[page.S.timestamps.length - 1] + 2000, { names: NAMES }));
    await page.settled();
    assert.strictEqual(asked.filter((a) => a.what === 'showtip' || a.what === 'mousemove').length, 0);
});

// made with love for performance testing
