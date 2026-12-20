/**
 * Load the dashboard page's own script in Node, with no browser and no build step.
 *
 * Why this exists: index.html is the whole front end, and its pure half (the grouping of
 * chart points, the number formats, the column decoder) was reached only through Playwright,
 * one browser page per case. A law such as "grouping keeps the sample count" needs thousands
 * of generated runs to mean anything, and a browser makes that minutes; here it is a second.
 * Modelled on WIR's test-plans/js-unit/harness.js.
 *
 * What is loaded is the page as the browser reads it: the one inline <script> of
 * src/main/resources/dashboard/index.html, cut where the HTML tokenizer cuts it (the first
 * `</script` followed by a space, `/` or `>`; the page's comments mention `</script` followed
 * by a backtick, which does not end the element). Nothing is copied out of the page, so a
 * change to a function is a change to what these tests run.
 *
 * The DOM is honest about what it is. The script registers listeners while it loads
 * (DOMContentLoaded, five filter-bar toggles, a resize handler, ECharts' group link), and
 * those calls are swallowed and recorded; none of them is ever fired. Once the script has
 * loaded, every DOM, window and ECharts call throws, naming what was reached: a test that
 * drifts into drawing belongs in tests/playwright, and a silent stub would let it pass on a
 * path whose effects vanished.
 *
 * What this is NOT: a replacement for the browser suite. Anything drawn, clicked or measured
 * still needs Playwright. This covers the functions that never needed a browser.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/*
 * The working tree's page, or LID_PAGE=<path to an index.html>: another copy of it, such as
 * the page inside a built jar, or a planted copy that must turn the tier red. Said on every
 * run, so a result is never read as the working tree's when it was not.
 */
const PAGE_HTML = process.env.LID_PAGE
    ? path.resolve(process.env.LID_PAGE)
    : path.resolve(__dirname, '../../src/main/resources/dashboard/index.html');
if (process.env.LID_PAGE) process.stderr.write('tests/js-unit: testing the page at ' + PAGE_HTML + ' (LID_PAGE), not the working tree\'s\n');

/** The end of a script element, as the HTML tokenizer finds it. */
const SCRIPT_END = /<\/script[\t\n\f\r />]/i;

/**
 * The page's inline script, as the browser runs it. Refuses a page with no inline script or
 * with more than one: the harness would then be testing a part of the page, and should say so.
 */
function pageScript(html) {
    const source = html === undefined ? fs.readFileSync(PAGE_HTML, 'utf8') : html;
    const blocks = [];
    for (let at = source.indexOf('<script>'); at >= 0; ) {
        const rest = source.slice(at + '<script>'.length);
        const end = SCRIPT_END.exec(rest);
        if (!end) throw new Error('an inline <script> in the page has no end tag');
        blocks.push(rest.slice(0, end.index));
        at = source.indexOf('<script>', at + '<script>'.length + end.index);
    }
    if (blocks.length !== 1) {
        throw new Error('expected one inline <script> in index.html, found ' + blocks.length
            + ': the harness loads the whole page script and nothing else');
    }
    return blocks[0];
}

/** What the script may do while it loads, and nothing more (see the header). */
const LOAD_TIME_CONTACT = [
    'echarts.connect',
    'window.addEventListener',
    'document.getElementById',
    'document.addEventListener',
    'element.addEventListener'
];

function refusing(kind, contact, loading) {
    return new Proxy({}, {
        get(target, name) {
            if (typeof name === 'symbol') return undefined;
            return function () {
                const what = kind + '.' + name;
                if (!loading.now) {
                    throw new Error('the page reached ' + what + '() under the Node harness. '
                        + 'Anything that touches the DOM or draws belongs in tests/playwright; '
                        + 'only the page\'s pure functions are tested here.');
                }
                contact.push(what);
                /* getElementById at load time hands back an element that takes listeners. */
                return kind === 'document' && name === 'getElementById' ? refusing('element', contact, loading) : undefined;
            };
        }
    });
}

/**
 * The German reader's Intl: a formatter asked for no locale gets de-DE, as a browser set to
 * German would give it. The page names its locale ('en-US') on every formatter, so its text
 * must not change; a formatter that took the reader's locale would print "1.234,5".
 */
function readerLocale(sandbox, locale) {
    vm.runInContext('(function (reader) {'
        + ' var Own = Intl.NumberFormat;'
        + ' Intl.NumberFormat = function (locales, opts) { return new Own(locales === undefined ? reader : locales, opts); };'
        + ' Intl.NumberFormat.prototype = Own.prototype;'
        + ' var num = Number.prototype.toLocaleString;'
        + ' Number.prototype.toLocaleString = function (locales, opts) { return num.call(this, locales === undefined ? reader : locales, opts); };'
        + ' var date = Date.prototype.toLocaleString;'
        + ' Date.prototype.toLocaleString = function (locales, opts) { return date.call(this, locales === undefined ? reader : locales, opts); };'
        + ' })(' + JSON.stringify(locale) + ');', sandbox);
}

/**
 * Run the page's script in a fresh context and hand back that context: its top-level
 * functions and its state object `S`, as the page's own code sees them. A fresh context per
 * call, so no test leaves state behind for the next.
 *
 * options.script  the script to run instead of the page's (a planted copy, planted-faults.js)
 * options.locale  the reader's default locale (F14), e.g. 'de-DE'
 */
function loadPage(options) {
    const opts = options || {};
    const contact = [];
    const loading = { now: true };
    const sandbox = {
        console,
        document: refusing('document', contact, loading),
        window: refusing('window', contact, loading),
        echarts: refusing('echarts', contact, loading),
        navigator: { userAgent: 'node' },
        setTimeout,
        clearTimeout,
        localStorage: null
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    if (opts.locale) readerLocale(sandbox, opts.locale);
    vm.runInContext(opts.script === undefined ? pageScript() : opts.script, sandbox, { filename: PAGE_HTML });
    loading.now = false;
    for (const what of contact) {
        if (LOAD_TIME_CONTACT.indexOf(what) < 0) {
            throw new Error('the page called ' + what + '() while loading; the harness does not know it. '
                + 'Add it to LOAD_TIME_CONTACT only if it is a registration that is never fired here.');
        }
    }
    for (const name of ['S', 'downsample', 'decodeColumnar', 'fmtN', 'fmtMs']) {
        if (sandbox[name] === undefined) throw new Error('the page script defines no ' + name + ': the harness is stale');
    }
    sandbox.loadTimeContact = contact.slice();
    return sandbox;
}

module.exports = { loadPage, pageScript, PAGE_HTML, LOAD_TIME_CONTACT };

// made with love for performance testing
