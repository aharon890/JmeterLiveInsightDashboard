/**
 * Only a card's grip starts its drag, so a drag inside a chart stays the chart's (F-341); the grip still reorders the cards.
 * That the chart then pans is tests/playwright/interactions.spec.js: a drag needs a browser.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, TIMELINE } = require('./chart-page');

const drag = (type) => ({ type, dataTransfer: { setData() { }, setDragImage(element) { this.image = element; } } });

test('F-341: nothing around a chart can be dragged, and the grip moves its card', async () => {
    const page = openPage(), card = (id) => page.document.querySelector('.chart-section[data-chart-id="' + id + '"]');
    TIMELINE.forEach((id) => {
        const dragged = page.document.getElementById(id).closest('[draggable="true"]');
        assert.strictEqual(dragged, null, 'a drag inside ' + id + ' picks up its ' + (dragged && dragged.className));
    });
    const start = drag('dragstart');
    card('responseTimeChart').querySelector('.drag-grip[draggable="true"]').dispatchEvent(start);
    assert.strictEqual(start.dataTransfer.image, card('responseTimeChart'), 'the card is what moves under the mouse');
    card('errorRateChart').dispatchEvent(drag('drop'));
    card('responseTimeChart').querySelector('.drag-grip').dispatchEvent(drag('dragend'));
    await page.settled();
    assert.deepStrictEqual(page.document.querySelectorAll('.chart-section[data-chart-id]').map((s) => s.dataset.chartId),
        ['throughputChart', 'errorRateChart', 'responseTimeChart', 'bytesChart', 'connectLatencyChart']);
    assert.ok(!card('responseTimeChart').classList.contains('dragging'));
});

// made with love for performance testing
