/**
 * The filter bar's samplers with the keyboard and for a screen reader (F-236): each is a check box with the sampler's
 * name, its colour dot a button that opens the picker, a colour in it a button. The whole list is one stop for the Tab
 * key, whatever the plan's size, and the arrow keys move inside it. The page and an exported snapshot alike.
 * What a browser makes of it (Tab itself, a visible focus) is tests/playwright/keyboard.spec.js.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, openSnapshot, openTab } = require('./chart-page');
const { runCatchup } = require('../playwright/setup/run-data');

const NAMES = ['GET /search', 'POST /checkout?a="1"&b=<i>', "it's \\ odd"];
for (const where of ['the page', 'a snapshot']) {
    const onThePage = where === 'the page';
    /** The page, its list, and what a tester can stand on in it. */
    async function open(names = NAMES) {
        const live = openPage(runCatchup({ names })), page = onThePage ? live : await openSnapshot(live);
        const list = page.document.querySelector('.filter-sampler-list');
        return { page, list, pill: (name) => list.querySelectorAll('.sampler-pill').find((p) => p.dataset.samplerName === name.toLowerCase()),
            stops: () => list.querySelectorAll('input,button,[tabindex]').filter((e) => e.tabIndex >= 0), at: () => page.document.activeElement };
    }
    const lines = (page) => page.chart('summaryRTChart').getOption().series.map((s) => s.name);

    test('F-236: on ' + where + ' Space on a sampler\'s check box hides its line and shows it again, as a click on the pill does', async () => {
        const { page, pill } = await open();
        for (const name of NAMES) {
            const box = pill(name).querySelector('input[type="checkbox"]');
            assert.ok(box, name + ' has no check box');
            assert.strictEqual(box.getAttribute('aria-label'), name);
            for (const press of [() => box.press(' '), () => pill(name).querySelector('.sampler-name').click()]) {
                press();
                await page.settled();
                assert.deepStrictEqual([box.checked, pill(name).classList.contains('checked'), lines(page).includes(name)], [false, false, false], name);
                box.press(' ');
                await page.settled();
                assert.deepStrictEqual([box.checked, pill(name).classList.contains('checked'), lines(page).includes(name)], [true, true, true], name);
            }
        }
    });

    test('F-236: on ' + where + ' None and All reach the check boxes too', async () => {
        const { page, list } = await open();
        for (const [button, on] of [['None', false], ['All', true]]) {
            page.document.querySelectorAll('.filter-link-btn').find((b) => b.textContent === button).click();
            await page.settled();
            const boxes = list.querySelectorAll('input[type="checkbox"]');
            assert.ok(boxes.length >= NAMES.length, 'check boxes: ' + boxes.length);
            assert.ok(boxes.every((b) => b.checked === on && b.parentElement.classList.contains('checked') === on), button);
        }
    });

    test('F-236: on ' + where + ' 300 samplers are one stop for the Tab key, and the arrow keys, Home and End reach every one', async () => {
        const { list, stops, at } = await open(Array.from({ length: 300 }, (_, i) => 'GET /' + i));
        assert.strictEqual(stops().length, 1, 'stops of the Tab key');
        const seen = new Set();
        stops()[0].focus();
        for (let i = 0; i < 700 && !seen.has(at()); i++) { seen.add(at()); assert.deepStrictEqual(stops(), [at()]); at().press('ArrowRight'); }
        list.querySelectorAll('.sampler-pill').forEach((p) => assert.ok(seen.has(p.querySelector('input')), p.dataset.samplerName));
        assert.strictEqual(seen.size, 600 + (onThePage ? 1 : 0), 'a check box and a colour each, and \u03A3 Total on the page');
        at().press('Home');
        assert.strictEqual(at(), list.querySelector('input'));
        assert.ok(at().press('ArrowDown', { ctrlKey: true }), 'a key with Ctrl is the browser\'s');
        at().press('End');
        assert.strictEqual(at(), list.querySelectorAll('button').pop());
    });

    test('F-236: on ' + where + ' Enter on a colour dot opens its picker, the arrows choose, Enter picks, Escape closes', async () => {
        const { page, pill, at } = await open();
        const dot = pill(NAMES[1]).querySelector('button'), picker = () => page.document.querySelector('.color-picker-popup.open');
        assert.strictEqual(dot.getAttribute('aria-label'), 'Color of ' + NAMES[1]);
        const color = () => page.chart('summaryRTChart').getOption().series.find((s) => s.name === NAMES[1]).itemStyle.color;
        const before = color();
        dot.focus();
        dot.press('Enter');
        assert.ok(picker() && picker().contains(at()), 'the keyboard is not in the picker');
        assert.strictEqual(at().getAttribute('aria-pressed'), 'true', 'it starts on the color the sampler has');
        assert.strictEqual(picker().querySelectorAll('[tabindex="0"]').length, 1);
        at().press('Escape');
        assert.deepStrictEqual([picker(), at()], [null, dot]);
        dot.press('Enter');
        const from = picker().querySelectorAll('.color-swatch').indexOf(at());
        at().press('ArrowDown'); // the row below, 8 on
        const chosen = at();
        assert.strictEqual(picker().querySelectorAll('.color-swatch').indexOf(chosen), from + 8);
        chosen.press('Enter');
        await page.settled();
        assert.deepStrictEqual([picker(), at()], [null, dot]);
        assert.notStrictEqual(color(), before);
        assert.strictEqual(pill(NAMES[1]).querySelector('input').checked, true, 'a colour is no click on the pill');
        // Out of it with Tab, and it closes.
        dot.press('Enter');
        page.document.querySelector('.tab-btn').focus();
        assert.strictEqual(picker(), null);
    });
}

test('F-236: a sampler that arrives builds the list anew under the keyboard, which stays where it was', async () => {
    const page = openPage(runCatchup({ names: NAMES, running: true, endedAgoMs: 0 })), list = page.document.querySelector('.filter-sampler-list');
    list.querySelectorAll('button')[1].focus();
    page.receive({ timestamp: page.S.timestamps[page.S.timestamps.length - 1] + 2000, overall: { samples: 1 }, samplers: {}, knownSamplers: [...NAMES, 'one more'] });
    await page.settled();
    assert.strictEqual(list.querySelectorAll('.sampler-pill').length, 5);
    assert.strictEqual(page.document.activeElement, list.querySelectorAll('button')[1]);
    assert.deepStrictEqual(list.querySelectorAll('[tabindex="0"]'), [page.document.activeElement]);
});

test('F-236: another run with fewer samplers: the first of them is the stop where the old one is gone', async () => {
    const page = openPage(runCatchup({ names: NAMES })), list = page.document.querySelector('.filter-sampler-list');
    list.querySelectorAll('button').pop().focus();
    page.catchUp({ ...runCatchup({ names: ['one'] }), serverInstanceId: 'another' });
    await page.settled();
    assert.strictEqual(list.querySelectorAll('.sampler-pill').length, 2);
    assert.deepStrictEqual(list.querySelectorAll('[tabindex="0"]'), [list.querySelector('input')]);
    assert.strictEqual(page.document.activeElement, list.querySelector('input'));
});

test('F-236: a snapshot of a page without a sampler opens', async () => {
    const snap = await openSnapshot(openPage());
    await openTab(snap, 'samplers');
    assert.strictEqual(snap.document.querySelectorAll('.sampler-pill').length, 0);
});

// made with love for performance testing
