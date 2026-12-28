/**
 * Every label of "Errors by Sampler" is drawn whole, on the page and in a snapshot (F-282). The value axis had 20 px for
 * its numbers, so from 100 errors on they lost their first digit: 0 30 60 90 20 50.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, openSnapshot, openTab } = require('./chart-page');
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
}

// made with love for performance testing
