/**
 * Every label of "Errors by Sampler" is drawn whole, on the page and in a snapshot (F-282). The value axis had 20 px for
 * its numbers, so from 100 errors on they lost their first digit: 0 30 60 90 20 50. And a long name at the left began
 * outside the picture. The times under a line chart do not run into each other either (F-252). Text is as wide here as ECharts reckons it outside a browser, a few px from a browser's.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, openSnapshot, openTab, TIMELINE } = require('./chart-page');
const { runCatchup } = require('../playwright/setup/run-data');

/** The texts of the bar chart, each with its box in the chart. */
function labels(chart) {
    return chart.getZr().storage.getDisplayList(true).filter((e) => e.type === 'tspan' && e.style.text).map((e) => {
        const box = e.getBoundingRect().clone();
        const at = e.getComputedTransform();
        if (at) box.applyTransform(at);
        return { text: e.style.text, left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height };
    });
}

for (const where of ['the page', 'a snapshot']) {
    test('F-282: on ' + where + ' the numbers of the value axis are whole, however many errors, and count whole errors', async () => {
        for (const [errors, ticks] of [[143, 6], [1234567, 6], [2, 3]]) {
            const live = openPage({ ...runCatchup(), errorSummary: { byCode: { 500: errors }, bySampler: { Pay: errors, 'GET /search': 1 } } });
            const page = where === 'the page' ? live : await openSnapshot(live);
            await openTab(page, 'errors');
            const chart = page.chart('errorBarChart'), all = labels(chart), numbers = all.filter((l) => /^[\d,.]+$/.test(l.text));
            assert.ok(numbers.length >= ticks, errors + ' errors: ' + numbers.map((l) => l.text).join(' '));
            assert.ok(numbers.every((l) => !l.text.includes('.')), 'a part of an error: ' + numbers.map((l) => l.text).join(' '));
            const cut = all.filter((l) => l.left < 0 || l.top < 0 || l.right > chart.getWidth() || l.bottom > chart.getHeight());
            assert.strictEqual(cut.length, 0, errors + ' errors: cut at the edge: ' + cut.map((l) => l.text + ' from ' + Math.round(l.left) + ' px').join(', '));
            const plot = chart.getModel().getComponent('grid', 0).coordinateSystem.getRect();
            assert.ok(plot.height > 150, 'the names leave the bars ' + Math.round(plot.height) + ' px');
        }
    });

    test('F-282: on ' + where + ' a long name under a bar begins inside the chart, on a phone and on a wide screen, and the hover box has it whole', async () => {
        const LONG = ['POST /api/v2/checkout/payment-confirm', 'GET /api/v2/catalog/recommendations/for-you', 'GET /b', 'PUT /api/profile/address'];
        const outside = (chart) => labels(chart).filter((l) => l.left < 0 || l.right > chart.getWidth() || l.bottom > chart.getHeight()).map((l) => l.text + ' from ' + Math.round(l.left) + ' px');
        const seen = [];
        for (const width of [290, 360, 900]) {
            for (const samplers of [6, 15]) {
                const names = Array.from({ length: samplers }, (_, i) => (LONG[i] || 'DELETE /api/v2/basket/items/' + i)), bySampler = {};
                names.forEach((name, i) => { bySampler[name] = 90 - i; });
                const live = openPage({ ...runCatchup(), errorSummary: { byCode: { 500: 90 }, bySampler } }, { width }), page = where === 'the page' ? live : await openSnapshot(live, { width });
                await openTab(page, 'errors');
                const chart = page.chart('errorBarChart'), drawn = labels(chart).find((l) => l.text.startsWith('POST')), at = width + ' px, ' + samplers + ' samplers';
                outside(chart).forEach((l) => seen.push(at + ': ' + l));
                assert.ok(width < 360 ? drawn.text.length >= 15 : drawn.text === 'POST /api/v2/checkout/...', at + ': ' + drawn.text);
                assert.strictEqual(chart.getModel().getComponent('xAxis', 0).axis.scale.getLabel({ value: 0 }), names[0], 'the hover box\'s first line');
                if (width === 900) { // a window made narrower: the chart is laid out again and not drawn anew
                    chart.resize({ width: 290, height: 280 });
                    outside(chart).forEach((l) => seen.push(at + ', then 290 px: ' + l));
                }
            }
        }
        assert.deepStrictEqual(seen, [], 'names that begin outside the chart');
    });

    test('F-252: on ' + where + ' the times under a chart do not run into each other, however narrow it is', async () => {
        const over = [];
        for (const width of [290, 360, 900]) {
            for (const minutes of [3, 5]) {
                const live = openPage(runCatchup({ minutes }), { width }), page = where === 'the page' ? live : await openSnapshot(live, { width });
                await openTab(page, 'timeline');
                for (const id of TIMELINE) {
                    const times = labels(page.chart(id)).filter((l) => /^\d\d:\d\d:\d\d$/.test(l.text)), top = Math.min(...times.map((l) => l.top));
                    const row = times.filter((l) => l.top - top < 4).sort((a, b) => a.left - b.left); // the axis; the slider's own two are lower
                    assert.ok(row.length >= (width === 900 ? 5 : 2), id + ' at ' + width + ' px has ' + row.length + ' times');
                    const n = row.slice(1).filter((l, i) => l.left < row[i].right - .5).length;
                    if (n) over.push(id + ' at ' + width + ' px, ' + minutes + ' minutes: ' + n + ' of ' + (row.length - 1));
                }
            }
        }
        assert.deepStrictEqual(over, [], 'times that overlap the one before');
    });
}

test('F-282: with no error yet the plot of "Errors by Sampler" begins at the left edge, on the page and in a snapshot', async () => {
    for (const width of [290, 600]) {
        const live = openPage(runCatchup(), { width });
        for (const page of [live, await openSnapshot(live, { width })]) {
            await openTab(page, 'errors');
            assert.strictEqual(page.chart('errorBarChart').getModel().getComponent('grid', 0).get('left'), 10, width + ' px, ' + (page === live ? 'the page' : 'a snapshot'));
        }
    }
});

// made with love for performance testing
