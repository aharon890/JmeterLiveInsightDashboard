/**
 * The charts with the keyboard and for a screen reader (F-261): each is one stop of the Tab key with a name and its keys
 * told; Left and Right go over its values, + and - zoom it, Up and Down go over its legend. The keys do what the mouse
 * does through the same actions, so the zoom, the lines and the linked charts follow (charts-keep-the-choice,
 * charts-linked-by-time). The page and an exported snapshot alike.
 *
 * ECharts opens no hover box outside a browser: read here is where it is asked for. What it says, and what is read out
 * of it, is tests/playwright/keyboard.spec.js.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { openPage, openSnapshot, openTab, zoomOf, hiddenOn, SUMMARY, TIMELINE } = require('./chart-page');
const { runCatchup, slot } = require('../playwright/setup/run-data');

const HEADINGS = { summaryRTChart: 'Response Time Over Time', responseTimeChart: 'Response Time Over Time', throughputChart: 'Throughput Over Time', errorRateChart: 'Error Rate Over Time',
    bytesChart: 'Bytes Throughput Over Time', connectLatencyChart: 'Connect Time & Latency Over Time', errorPieChart: 'Errors by Response Code', errorBarChart: 'Errors by Sampler' };
const errors = { errorSummary: { byCode: { 500: 30, 404: 20, 'Non HTTP response code: java.net.SocketException': 5 }, bySampler: { 'POST /checkout': 42, 'GET /search': 13 } } };

for (const where of ['the page', 'a snapshot']) {
    const open = async (tab, run) => {
        const live = openPage({ ...runCatchup(), ...errors, ...run }), page = where === 'the page' ? live : await openSnapshot(live);
        await openTab(page, tab);
        return page;
    };
    /** The chart's element with the keyboard on it, and where its hover box was last asked for: a time, a bar, a slice. */
    function on(page, id) {
        const chart = page.chart(id), el = page.document.getElementById(id), asked = [];
        chart.on('showtip', (e) => asked.push(e.x == null ? e.dataIndex : chart.convertFromPixel({ xAxisIndex: 0 }, e.x)));
        el.focus();
        return { el, chart, asked, press: (...keys) => { keys.forEach((k) => assert.strictEqual(el.press(k), false, k + ' is still the browser\'s')); return asked[asked.length - 1]; } };
    }

    test('F-261: on ' + where + ' every chart is a stop of the Tab key with the card\'s name, and its keys are told', async () => {
        for (const [tab, ids] of [['summary', SUMMARY], ['timeline', TIMELINE], ['errors', ['errorPieChart', 'errorBarChart']]]) {
            const page = await open(tab);
            for (const id of ids) {
                const el = page.document.getElementById(id);
                assert.strictEqual(el.tabIndex, 0, id + ' is no stop of the Tab key');
                assert.deepStrictEqual([el.getAttribute('role'), el.getAttribute('aria-roledescription'), el.getAttribute('aria-label')], ['application', 'chart', HEADINGS[id]]);
                const keys = page.document.getElementById(el.getAttribute('aria-describedby')).textContent;
                assert.match(keys, tab === 'errors' ? /^Left and right.*legend.*Escape/ : /^Left and right.*a line.*zoom.*Escape/, id);
                assert.strictEqual(el.dataset.keys, keys, id + ': and to see');
            }
        }
    });

    test('F-261: on ' + where + ' a card\'s buttons say which chart they are for, and Exit Fullscreen too', async () => {
        for (const [tab, ids] of [['summary', SUMMARY], ['timeline', TIMELINE]]) {
            const page = await open(tab);
            for (const id of ids) {
                const [save, full] = page.document.getElementById(id).closest('.chart-section').querySelectorAll('.chart-header-btn'), name = (b) => b.getAttribute('aria-label');
                assert.deepStrictEqual([name(save), name(full)], ['Save PNG: ' + HEADINGS[id], 'Fullscreen: ' + HEADINGS[id]]);
                full.click();
                assert.deepStrictEqual([full.textContent, name(full)], ['Exit Fullscreen', 'Exit Fullscreen: ' + HEADINGS[id]]);
                full.click();
                assert.strictEqual(name(full), 'Fullscreen: ' + HEADINGS[id]);
            }
        }
    });

    test('F-261: on ' + where + ' Left, Right, Home and End go over every value of a line, a bar and a slice', async () => {
        for (const [tab, id] of [['summary', 'summaryRTChart'], ['timeline', 'connectLatencyChart'], ['errors', 'errorBarChart'], ['errors', 'errorPieChart']]) {
            const page = await open(tab), { chart, asked, press } = on(page, id);
            const data = chart.getOption().series[0].data, places = data.map((d, i) => (Array.isArray(d) ? d[0] : i)), same = (got, want) => assert.ok(Math.abs(got - want) < 500, id + ': ' + got + ' !== ' + want);
            assert.ok(places.length >= 2, id);
            same(press('ArrowRight'), places[0]);
            for (const at of places.slice(1)) same(press('ArrowRight'), at);
            same(press('ArrowRight'), places[places.length - 1]);
            same(press('ArrowLeft'), places[places.length - 2]);
            same(press('Home'), places[0]);
            same(press('ArrowLeft'), places[0]);
            same(press('End'), places[places.length - 1]);
            assert.strictEqual(asked.length, places.length + 5);
        }
    });

    test('F-261: on ' + where + ' + and - zoom around the value, Shift moves the part shown, 0 shows the whole run, and it is said', async () => {
        const page = await open('timeline'), { chart, press } = on(page, 'responseTimeChart'), said = () => page.document.getElementById('chartSays').textContent;
        const whole = zoomOf(chart).values, at = chart.getOption().series[0].data[30][0]; // a third of the run
        for (let i = 0; i <= 30; i++) press('ArrowRight');
        press('+', '+', '+');
        let { values, share } = zoomOf(chart);
        assert.ok(Math.abs(share[1] - share[0] - 34.3) < .01, 'zoomed to ' + share);
        assert.ok(Math.abs((at - values[0]) / (values[1] - values[0]) - 1 / 3) < .02, 'the value stays where it is on the chart');
        assert.match(said(), /^\d+:\d\d(:\d\d)?\S* to \d+:\d\d/);
        press('ArrowRight');
        const before = share;
        assert.strictEqual(chart.getDom().press('ArrowRight', { shiftKey: true }), false);
        share = zoomOf(chart).share;
        assert.ok(Math.abs(share[0] - before[0] - 34.3 / 4) < .01, 'moved from ' + before + ' to ' + share);
        const texts = new Set([said()]);
        for (let i = 0; i < 20; i++) chart.getDom().press('ArrowLeft', { shiftKey: true });
        assert.strictEqual(zoomOf(chart).share[0], 0);
        texts.add(said());
        assert.strictEqual(texts.size, 2);
        if (where === 'the page') {
            assert.strictEqual(page.S.liveMode, false, 'Explore mode, as with the mouse');
            TIMELINE.forEach((id) => assert.deepStrictEqual(zoomOf(page.chart(id)).share, zoomOf(chart).share, id));
        }
        for (let i = 0; i < 40; i++) press('+');
        const seen = chart.getModel().getSeries()[0].getData().count();
        assert.ok(seen >= 2 && seen <= 5, seen + ' points left');
        press('0');
        assert.deepStrictEqual(zoomOf(chart).share, [0, 100]);
        assert.deepStrictEqual(zoomOf(chart).values, whole);
    });

    test('F-261: on ' + where + ' Up and Down go over the legend, Enter and Space hide that line and show it again', async () => {
        for (const [tab, id, names] of [['summary', 'summaryRTChart', ['GET /search', 'POST /checkout', 'POST /token']], ['errors', 'errorPieChart', null]]) {
            const page = await open(tab), { el, chart, press } = on(page, id), legend = chart.getModel().getComponent('legend', 0).getData().map((e) => e.get('name')), said = () => page.document.getElementById('chartSays').textContent;
            if (names) assert.deepStrictEqual(Array.from(legend), names);
            assert.ok(legend.length >= 3);
            assert.strictEqual(el.press('Enter'), true, 'no entry chosen yet: Enter is the browser\'s');
            press('ArrowDown', 'ArrowDown');
            assert.strictEqual(said(), legend[1] + ': shown, Enter hides it');
            assert.strictEqual(el.dataset.keys, said());
            press('Enter');
            assert.deepStrictEqual(Array.from(hiddenOn(chart)), [legend[1]]);
            assert.strictEqual(said(), legend[1] + ': hidden, Enter shows it');
            press(' ', 'ArrowDown', 'ArrowDown', 'ArrowDown');
            assert.deepStrictEqual([Array.from(hiddenOn(chart)), said()], [[], legend[legend.length - 1] + ': shown, Enter hides it']);
        }
    });

    test('F-261: on ' + where + ' the keys go over the slices in view once one is hidden', async () => {
        const page = await open('errors'), { chart, asked, press } = on(page, 'errorPieChart');
        press('ArrowDown', 'Enter');
        assert.deepStrictEqual(Array.from(hiddenOn(chart)), [chart.getOption().series[0].data[0].name]);
        press('ArrowRight', 'ArrowRight', 'ArrowRight', 'Home', 'End');
        assert.deepStrictEqual(asked, [1, 2, 2, 1, 2], 'the box was asked for these slices of the three');
    });

    test('F-261: on ' + where + ' what is in the box is read out while it still fades in', async () => {
        const page = await open('summary'), { el, press } = on(page, 'summaryRTChart'), box = page.document.createElement('div');
        // As ECharts writes it. A browser's innerText is empty while a box is hidden, and one that was closed is hidden for the first moments
        box.innerHTML = '<div><div>10:00:04</div><div><div><span style="background-color:#333"></span><span>GET /search</span><span>12 ms</span><div style="clear:both"></div></div></div></div>';
        box.className = 'chart-tip';
        box.innerText = '';
        el.appendChild(box);
        press('ArrowRight');
        assert.strictEqual(page.document.getElementById('chartSays').textContent, '10:00:04, GET /search, 12 ms');
    });

    test('F-261: on ' + where + ' Enter is the browser\'s once the chart names no entry of its legend any more', async () => {
        const page = await open('summary'), { el, chart, press } = on(page, 'summaryRTChart');
        const leave = async () => { page.document.querySelector('.tab-btn').focus(); await page.settled(); el.focus(); };
        for (const [what, how] of [['the keyboard left and came back', leave], ['Right', () => press('ArrowRight')], ['+', () => press('+')], ['Escape', () => press('Escape')]]) {
            press('ArrowDown');
            await how();
            assert.doesNotMatch(el.dataset.keys || '', /Enter hides it/, what);
            assert.deepStrictEqual([el.press('Enter'), el.press(' '), Array.from(hiddenOn(chart))], [true, true, []], 'after ' + what);
        }
    });

    test('F-261: on ' + where + ' the keys of a chart that was clicked, and those with Ctrl, stay the browser\'s', async () => {
        const page = await open('summary'), el = page.document.getElementById('summaryRTChart');
        el.dispatchEvent({ type: 'pointerdown' });
        el.focus();
        for (const key of ['ArrowDown', 'End', '+', 'Escape']) assert.strictEqual(el.press(key), true, key + ' after a click');
        page.document.querySelector('.tab-btn').focus();
        await page.settled();
        el.focus();
        for (const key of ['ArrowRight', '+', '0']) assert.strictEqual(el.press(key, { ctrlKey: true }), true, 'Ctrl ' + key);
        assert.strictEqual(el.press('Tab'), true);
        assert.strictEqual(el.press('ArrowRight'), false);
    });

    test('F-261: on ' + where + ' the box closes with Escape and when the keyboard leaves', async () => {
        const page = await open('summary'), { el, chart, press } = on(page, 'summaryRTChart'), closed = [];
        chart.on('hidetip', () => closed.push(1));
        press('ArrowRight');
        assert.strictEqual(closed.length, 0);
        press('Escape');
        assert.ok(closed.length, 'Escape closes it');
        assert.match(el.dataset.keys, /^Left and right/);
        closed.length = 0;
        press('ArrowRight');
        assert.strictEqual(el.hasAttribute('data-keys'), false, 'nothing lies over the value');
        page.document.querySelector('.tab-btn').focus();
        await page.settled();
        assert.ok(closed.length, 'the keyboard left, and it stayed open');
        assert.match(el.dataset.keys, /^Left and right/);
    });
}

test('F-261: Enter hides the entry that was named, also when an update put others before it', async () => {
    const page = openPage({ ...runCatchup({ running: true, endedAgoMs: 0 }), errorSummary: { byCode: { a500: 5, b404: 4, c503: 3 }, bySampler: { 'GET /search': 12 } } });
    const update = async (what) => { page.receive({ ...slot(page.S.timestamps[page.S.timestamps.length - 1] + 2000), ...what }); await page.settled(); };
    const check = async (id, keys, name, what) => {
        const el = page.document.getElementById(id), said = () => page.document.getElementById('chartSays').textContent;
        el.focus();
        keys.forEach((key) => el.press(key));
        assert.strictEqual(said(), name + ': shown, Enter hides it');
        const before = names(page.chart(id)).indexOf(name);
        await update(what);
        assert.ok(names(page.chart(id)).indexOf(name) > before, 'the update moved it');
        el.press('Enter');
        assert.deepStrictEqual([Array.from(hiddenOn(page.chart(id))), said()], [[name], name + ': hidden, Enter shows it']);
        el.press('ArrowUp');
        assert.strictEqual(said(), names(page.chart(id)).slice(names(page.chart(id)).indexOf(name) - 1)[0] + ': shown, Enter hides it', 'the one above it now');
    };
    const names = (chart) => Array.from(chart.getModel().getComponent('legend', 0).getData().map((e) => e.get('name'))).filter(Boolean);
    await openTab(page, 'errors');
    await check('errorPieChart', ['ArrowDown', 'ArrowDown'], 'b404', { errorSummary: { byCode: { c503: 9, z999: 7, a500: 6, b404: 4 }, bySampler: { 'GET /search': 26 } } });
    // The total of all samplers is the last entry, and a sampler that runs for the first time comes before it
    page.S.samplerVisibility[page.TOTAL_NAME] = true;
    await openTab(page, 'summary');
    await check('summaryRTChart', ['ArrowUp'], page.TOTAL_NAME, { knownSamplers: ['GET /search', 'POST /checkout', 'POST /token', 'GET /a-new-one'] });
});

test('F-261: an update leaves the box at its value, and a chart the keyboard is not on is asked for none', async () => {
    const page = openPage(runCatchup({ running: true, endedAgoMs: 0 }));
    await openTab(page, 'timeline');
    const chart = page.chart('throughputChart'), el = page.document.getElementById('throughputChart'), asked = [];
    chart.on('showtip', (e) => asked.push(chart.convertFromPixel({ xAxisIndex: 0 }, e.x)));
    const update = async () => { page.receive(slot(page.S.timestamps[page.S.timestamps.length - 1] + 20_000)); await page.settled(); };
    await update();
    assert.deepStrictEqual(asked, []);
    el.focus();
    for (let i = 0; i < 5; i++) el.press('ArrowRight');
    const at = page.S.timestamps[4];
    asked.length = 0;
    await update();
    assert.strictEqual(asked.length, 1);
    assert.ok(Math.abs(asked[0] - at) < 500, 'the box went to ' + (asked[0] - at) + ' ms beside its value');
    el.press('Escape');
    asked.length = 0;
    await update();
    assert.deepStrictEqual(asked, []);
});

test('F-261: a chart made anew in the moment after it was drawn leaves no error, and the keyboard goes on', async () => {
    const page = openPage(runCatchup()), el = page.document.getElementById('summaryRTChart'), late = [], setTimeout = page.setTimeout;
    page.setTimeout = (fn, ms) => setTimeout(() => { try { fn(); } catch (e) { late.push(e.message); } }, ms);
    el.focus();
    el.press('ArrowRight');
    page.refreshChartsForce();
    page.toggleDarkMode();
    await page.settled();
    assert.deepStrictEqual(late, []);
    assert.strictEqual(el.press('ArrowRight'), false);
});

test('F-261: the small charts of a row are named after their sampler, zoom together, and keep the keyboard through an update', async () => {
    const page = openPage(runCatchup({ running: true, endedAgoMs: 0 }));
    await openTab(page, 'samplers');
    for (const name of ['POST /checkout', 'GET /search']) page.document.querySelector('tr[data-sampler="' + name + '"]').click();
    await page.settled();
    const charts = page.document.querySelectorAll('.detail-chart');
    assert.deepStrictEqual(charts.map((c) => c.getAttribute('aria-label')).sort(), ['GET /search, Error Rate', 'GET /search, Response Time', 'GET /search, Throughput',
        'POST /checkout, Error Rate', 'POST /checkout, Response Time', 'POST /checkout, Throughput']);
    assert.ok(charts.every((c) => c.tabIndex === 0 && c.getAttribute('aria-describedby') === 'keysOfSmall'));
    const chart = charts[1];
    chart.focus();
    chart.press('ArrowRight');
    const update = async () => { page.receive({ ...slot(page.S.timestamps[page.S.timestamps.length - 1] + 2000), samplerStats: page.S.samplerStats }); await page.settled(); };
    await update();
    assert.strictEqual(page.document.activeElement, chart, 'an update took the keyboard away');
    assert.strictEqual(chart.hasAttribute('data-keys'), false, 'and closed the box');
    assert.strictEqual(chart.press('ArrowDown'), true, 'a small chart has no legend: the page scrolls');
    chart.press('+');
    const share = zoomOf(page.chart(chart.id)).share;
    assert.ok(share[1] - share[0] < 71);
    charts.forEach((c) => assert.deepStrictEqual(zoomOf(page.chart(c.id)).share, share, c.id));
});

// made with love for performance testing
