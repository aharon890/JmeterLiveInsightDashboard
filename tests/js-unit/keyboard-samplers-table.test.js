/**
 * The Samplers table with the keyboard and for a screen reader (F-240): a button in each header sorts, and the table says
 * by which column; a button in each row opens its small charts. All rows are one stop for the Tab key, the arrow keys move
 * between them, and an update, which builds the rows anew every few seconds, leaves the keyboard where it is.
 * And the Columns menu opens on the side where a narrow window has room for it (F-252).
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, openSnapshot, openTab } = require('./chart-page');
const { runCatchup, slot } = require('../playwright/setup/run-data');

const COLUMNS = ['name', 'samples', 'errors', 'errorRate', 'avg', 'p50', 'p90', 'p95', 'p99', 'min', 'max', 'throughput', 'receivedKBs', 'sentKBs'];
const heads = (page) => page.document.querySelectorAll('#samplerTable thead th');
/** The columns that say they are sorted, as [column, how it says so, how it is marked]. */
const sorted = (page) => heads(page).map((th, i) => [COLUMNS[i], th.getAttribute('aria-sort'), ['sorted-asc', 'sorted-desc'].filter((c) => th.classList.contains(c)).join()]).filter(([, said, marked]) => said || marked);
const names = (page) => page.document.querySelectorAll('#samplerTableBody tr:not(.total-sampler-row):not(.detail-row) .sampler-name-text').map((e) => e.textContent);

for (const where of ['the page', 'a snapshot']) {
    test('F-240: on ' + where + ' Enter on a header sorts by it, and the table says which column and which way', async () => {
        const live = openPage(runCatchup()), page = where === 'the page' ? live : await openSnapshot(live);
        await openTab(page, 'samplers');
        assert.deepStrictEqual(sorted(page), [['name', 'ascending', 'sorted-asc']]);
        assert.strictEqual(heads(page).length, COLUMNS.length);
        for (const i of COLUMNS.keys()) {
            const button = heads(page)[i].querySelector('button');
            assert.ok(button && button.tabIndex === 0, 'the header ' + heads(page)[i].textContent + ' has no button');
            const ways = [];
            for (const turn of [1, 2]) {
                button.focus();
                page.document.shown = null;
                button.dispatchEvent({ type: 'focusin' });   // the window came back to the front
                button.dispatchEvent({ type: 'keyup', key: 'Tab', ctrlKey: true });   // and by Ctrl+Tab from another tab
                assert.strictEqual(page.document.shown, null, 'the page moved without a key of its own');
                button.dispatchEvent({ type: 'keyup', key: 'Tab' });
                assert.ok(page.document.shown === button, 'the header was not brought into view whole');
                button.press('Enter');
                const now = sorted(page);
                assert.deepStrictEqual([now.length, now[0][0], now[0][2]], [1, COLUMNS[i], now[0][1] === 'ascending' ? 'sorted-asc' : 'sorted-desc'], 'turn ' + turn);
                if (COLUMNS[i] === 'samples') assert.deepStrictEqual(names(page), now[0][1] === 'ascending' ? ['POST /checkout', 'POST /token', 'GET /search'] : ['GET /search', 'POST /token', 'POST /checkout']);
                ways.push(now[0][1]);
            }
            assert.deepStrictEqual(ways.sort(), ['ascending', 'descending'], COLUMNS[i]);
        }
    });
}

test('F-240: Enter on a row\'s name opens its small charts and closes them, and says so', async () => {
    const page = openPage(runCatchup());
    await openTab(page, 'samplers');
    const button = page.document.querySelector('tr[data-sampler="POST /checkout"] button');
    assert.ok(button, 'the row has no button');
    assert.strictEqual(button.textContent, 'POST /checkout');
    for (const open of [true, false, true]) {
        button.press('Enter');
        await page.settled();
        assert.strictEqual(button.getAttribute('aria-expanded'), String(open));
        assert.strictEqual(page.document.querySelectorAll('.detail-row').length, open ? 1 : 0);
        assert.strictEqual(Object.keys(page.S.detailCharts).length, open ? 3 : 0);
    }
    page.renderSamplerTable();
    assert.strictEqual(page.document.querySelector('tr[data-sampler="POST /checkout"] button').getAttribute('aria-expanded'), 'true', 'built anew');
});

test('F-240: 300 rows are one stop for the Tab key, the arrow keys move between them, and an update leaves the keyboard on its row', async () => {
    const page = openPage(runCatchup({ names: Array.from({ length: 300 }, (_, i) => 'GET /' + String(i).padStart(3, '0')), running: true, endedAgoMs: 0 }));
    await openTab(page, 'samplers');
    const body = page.document.getElementById('samplerTableBody'), stops = () => body.querySelectorAll('button').filter((b) => b.tabIndex >= 0);
    const at = () => { const row = page.document.activeElement.closest('tr'); return row && row.dataset.sampler; };
    const update = async () => { page.receive({ ...slot(page.S.timestamps[page.S.timestamps.length - 1] + 2000), samplerStats: page.S.samplerStats }); await page.settled(); };
    assert.strictEqual(stops().length, 1, 'stops of the Tab key');
    stops()[0].focus();
    for (let i = 0; i < 5; i++) page.document.activeElement.press('ArrowDown');
    assert.strictEqual(at(), 'GET /005');
    const before = page.document.activeElement;
    await update();
    assert.notStrictEqual(page.document.activeElement, before, 'the rows are built anew');
    assert.strictEqual(at(), 'GET /005', 'after an update the keyboard is on');
    page.document.activeElement.press('Enter');
    await page.settled();
    page.document.activeElement.press('ArrowDown'); // over the open row's charts, to the next name
    assert.strictEqual(at(), 'GET /006');
    page.document.activeElement.press('End');
    assert.strictEqual(at(), 'GET /299');
    // Elsewhere on the page the keyboard is left alone, and the stop stays where it was.
    page.document.getElementById('samplerSearch').focus();
    await update();
    assert.strictEqual(page.document.activeElement.id, 'samplerSearch');
    assert.deepStrictEqual(stops().map((b) => b.closest('tr').dataset.sampler), ['GET /299']);
    page.document.getElementById('samplerSearch').value = '00'; // hides that row: the first one shown is the stop
    page.renderSamplerTable();
    assert.deepStrictEqual(stops().map((b) => b.closest('tr').dataset.sampler), ['GET /000']);
});

test('F-252: the Columns menu opens to the left of its button, and to the right where a narrow window has no room there', async () => {
    const page = openPage(runCatchup()), menu = page.document.getElementById('colMenu'), button = menu.parentNode.querySelector('button');
    await openTab(page, 'samplers');
    // The menu is 176 px wide. The button: first in the toolbar's second row at 320 px, at the end of one row at 360 px and wider
    for (const [window, left, inside] of [[320, 25, 'right'], [360, 236, 'left'], [1280, 460, 'left']]) {
        menu.parentNode.getBoundingClientRect = () => ({ left, right: left + 91, width: 91 });
        Object.defineProperty(menu, 'offsetWidth', { value: 176, configurable: true });
        button.click();
        const from = menu.style.left === '0' ? left : left + 91 - 176;
        assert.ok(from >= 0 && from + 176 <= window, 'at ' + window + ' px it spans ' + from + ' to ' + (from + 176) + ' px');
        assert.strictEqual(menu.style.left === '0' ? 'right' : 'left', inside);
        button.click();
        assert.strictEqual(menu.style.display, 'none');
    }
});

// made with love for performance testing
