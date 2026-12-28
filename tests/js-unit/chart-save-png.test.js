/**
 * Save PNG saves the chart it stands on, alone, at twice its size (F-222), from a button the keyboard reaches (F-261).
 * docs/Tutorial/09-Export-Snapshot.md: "The individual chart, including legend and axis labels".
 * The picture itself, its size and its colours, is tests/playwright/summary.spec.js: Node draws no PNG.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, openSnapshot, openTab, SUMMARY, TIMELINE } = require('./chart-page');
const { runCatchup } = require('../playwright/setup/run-data');

for (const where of ['the page', 'a snapshot']) {
    test('F-222: on ' + where + ' the button of each chart saves that chart alone, at twice its size', async () => {
        const live = openPage(runCatchup()), page = where === 'the page' ? live : await openSnapshot(live);
        for (const [tab, ids] of [['summary', SUMMARY], ['timeline', TIMELINE]]) {
            await openTab(page, tab);
            for (const id of ids) {
                const card = page.document.getElementById(id).closest('.chart-section');
                const button = card.querySelectorAll('button').find((b) => b.textContent === 'Save PNG');
                assert.ok(button, id + ' has no Save PNG button on its card');
                const chart = page.chart(id), drawn = chart.getDataURL, asked = [];
                chart.getDataURL = (how) => { asked.push(how); return 'data:' + id; };
                chart.getConnectedDataURL = () => assert.fail('all linked charts into one picture');
                page.document.downloads.length = 0;
                button.click();
                chart.getDataURL = drawn;
                assert.deepStrictEqual(asked.map((a) => [a.type, a.pixelRatio]), [['png', 2]]);
                assert.deepStrictEqual(page.document.downloads, [{ name: 'echarts.png', href: 'data:' + id }]);
                assert.ok(!chart.getModel().getComponent('toolbox'), id + ' has a second Save PNG inside the chart');
            }
        }
    });
}

// made with love for performance testing
