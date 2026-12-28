/**
 * The dashboard with its charts, without a browser: the page as it is served (its HTML in small-dom.js, its own script) over
 * the ECharts it ships, which lays a chart out in Node too (its server-side SVG mode). For what the page decides about
 * a chart: its zoom, its lines, what it hands the other charts, what a key does; and the same in an exported snapshot,
 * which openSnapshot() takes from the page's own Export Snapshot and runs. Modelled on WIR's test-plans/js-unit/chart-page.js.
 *
 * ECharts makes no hover box outside a browser: that it is asked for is read from its events, its text is Playwright's.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { after } = require('node:test');
const { pageScript, PAGE_HTML } = require('./harness');
const { makeDocument } = require('./small-dom');
const echarts = require(path.resolve(__dirname, '../../src/main/resources/dashboard/echarts.min.js'));

const open = [];
after(() => open.forEach((c) => { if (!c.isDisposed()) c.dispose(); })); // an open chart keeps Node running

/** A page of this HTML running this script. `width`: how wide every chart is. */
function run(html, script, options) {
    const { width = 900, saved = {} } = options || {};
    const listeners = {}, byElement = new Map(), store = new Map(Object.entries(saved)), timers = new Set();
    const document = makeDocument({
        sizes: (e) => [width, parseInt(e.style.height, 10) || (e.classList.contains('detail-chart') ? 180 : 350)],
        runInline: (element, code, event) => vm.runInContext('(function(event){' + code + '\n})', page).call(element, event)
    });
    document.write(html);
    const page = {
        console, document, navigator: { userAgent: 'node' }, performance, Blob: class { constructor(parts) { this.text = parts.join(''); } },
        setTimeout: (fn, ms, ...args) => { const id = setTimeout(() => { timers.delete(id); fn(...args); }, ms); timers.add(id); return id; },
        clearTimeout: (id) => { timers.delete(id); clearTimeout(id); }, setInterval: () => 0, clearInterval() { },
        CSS: { escape: (s) => String(s).replace(/["\\]/g, '\\$&') },
        URL: { createObjectURL: (blob) => { page.saved.push(blob.text); return 'blob:'; }, revokeObjectURL() { } }, saved: [],
        localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
        EventSource: class { addEventListener() { } close() { } }, fetch: () => Promise.resolve({ ok: true, text: () => Promise.resolve('/* ECharts */') }),
        getComputedStyle: (e) => ({ ...e.style, getPropertyValue: () => '' }), alert: (text) => { throw new Error('the page says: ' + text); },
        addEventListener: (type, fn) => { (listeners[type] || (listeners[type] = [])).push(fn); }, removeEventListener() { }
    };
    page.window = page.globalThis = page;
    page.echarts = Object.assign(Object.create(echarts), {
        init(element) {
            const box = () => ({ width: element.clientWidth || width, height: element.clientHeight || 350 });
            const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, ...box() });
            chart.getDom = () => element;
            const resize = chart.resize, dispose = chart.dispose;
            chart.resize = function (size) { return resize.call(chart, size || box()); };
            chart.dispose = function () { byElement.delete(element); return dispose.apply(chart, arguments); };
            byElement.set(element, chart);
            open.push(chart);
            return chart;
        },
        getInstanceByDom: (element) => byElement.get(element)
    });
    vm.createContext(page);
    vm.runInContext(script, page, { filename: PAGE_HTML });
    /** The chart drawn in the element of this id. */
    page.chart = (id) => byElement.get(document.getElementById(id));
    /** Until the page has run every timer it set: what a click or an update puts off is done. */
    page.settled = async () => { while (timers.size) await new Promise((done) => setTimeout(done, 5)); };
    page.fire = (type) => (listeners[type] || []).forEach((fn) => fn({ type }));
    return page;
}

/** The live dashboard, open, with this catch-up in it (see tests/playwright/setup/run-data.js). */
function openPage(catchup, options) {
    const page = run(fs.readFileSync(PAGE_HTML, 'utf8'), pageScript(), options);
    page.document.dispatchEvent({ type: 'DOMContentLoaded' });
    page.S.connected = true;
    page.heard();
    page.receive = (message) => page.handleBucket(page.decodeColumnar({ heardAt: Date.now(), heardTick: performance.now(), testRunning: true, ...JSON.parse(JSON.stringify(message)) }));
    page.catchUp = (message) => page.handleCatchup({ heardAt: Date.now(), heardTick: performance.now(), ...JSON.parse(JSON.stringify(message)) });
    if (catchup) page.catchUp(catchup);
    return page;
}

/** The file that Export Snapshot saves of this page, opened. */
async function openSnapshot(page, options) {
    page.saved.length = 0;
    await page.exportSnapshot();
    const html = page.saved[0];
    const scripts = html.split(/<script>/).slice(1).map((s) => s.slice(0, s.search(/<\/script>/)));
    return run(html, scripts[scripts.length - 1], options);
}

/** The tab a reader opens, on the page or in a snapshot, once its charts are drawn. */
async function openTab(page, tab) {
    page.document.querySelector('.tab-btn[data-tab="' + tab + '"]').click();
    await page.settled();
}

const SUMMARY = ['summaryRTChart'];
const TIMELINE = ['responseTimeChart', 'throughputChart', 'errorRateChart', 'bytesChart', 'connectLatencyChart'];

/** Where a chart is zoomed to: in time, and its share of the axis in %. */
function zoomOf(chart) {
    const zoom = chart.getModel().getComponent('dataZoom', 0);
    return { values: Array.from(zoom.getValueRange()), share: Array.from(zoom.getPercentRange()) };
}
/** The names a chart's legend has switched off. */
function hiddenOn(chart) {
    const legend = chart.getModel().getComponent('legend', 0);
    return legend.getData().map((m) => m.get('name')).filter((name) => name && !legend.isSelected(name));
}
/** The time a chart is pointed at, as its axis pointer has it; null when it is pointed at nowhere. */
function pointedAt(chart) {
    const info = Object.values(chart.getModel().getComponent('axisPointer').coordSysAxesInfo.axesInfo).find((a) => a.axis.dim === 'x');
    const pointer = info && info.axisPointerModel.option;
    return pointer && pointer.status === 'show' ? pointer.value : null;
}
/** Point at a chart as the mouse does, at a time. */
function pointAt(chart, time) {
    const plot = chart.getModel().getComponent('grid', 0).coordinateSystem.getRect();
    chart.dispatchAction({ type: 'updateAxisPointer', x: chart.convertToPixel({ xAxisIndex: 0 }, time), y: plot.y + plot.height / 2 });
}

module.exports = { openPage, openSnapshot, openTab, zoomOf, hiddenOn, pointedAt, pointAt, SUMMARY, TIMELINE };

// made with love for performance testing
