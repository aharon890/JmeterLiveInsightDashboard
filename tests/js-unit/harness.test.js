/**
 * The harness itself: it loads the whole page script, as the browser cuts it, and refuses the
 * DOM once the script has loaded.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { loadPage, pageScript, PAGE_HTML, LOAD_TIME_CONTACT } = require('./harness');

test('the page script is the one inline <script>, cut where the HTML tokenizer cuts it', () => {
    const script = pageScript();
    const html = fs.readFileSync(PAGE_HTML, 'utf8');
    assert.ok(script.length > 50000, 'the script is only ' + script.length + ' characters');
    assert.ok(/function downsample\(/.test(script) && /function exportSnapshot\(/.test(script), 'the script misses functions the page has');
    assert.strictEqual(html.indexOf(script), html.indexOf('<script>') + '<script>'.length);
    assert.ok(/^\s*<\/script>\s*<\/body>/.test(html.slice(html.indexOf(script) + script.length)), 'the script does not end at the page\'s end');
    // A `</script` followed by a backtick, as the page's comments write it, does not end the element.
    assert.strictEqual(pageScript('<p><script>a=1;// `</script` here\nb=2;</script ></p>'), 'a=1;// `</script` here\nb=2;');
    assert.throws(() => pageScript('<script>a</script><script>b</script>'), /expected one inline <script>/);
});

test('while loading, the page only registers listeners; afterwards the DOM refuses every call by name', () => {
    const page = loadPage();
    assert.ok(page.loadTimeContact.length > 0);
    for (const what of page.loadTimeContact) assert.ok(LOAD_TIME_CONTACT.indexOf(what) >= 0, what);
    assert.throws(() => page.document.getElementById('summaryCards'), /tests\/playwright/);
    assert.throws(() => page.labelGranularity(), /reached document\.querySelectorAll/);
});

test('each load is a fresh page: state set in one is not in the next', () => {
    const a = loadPage();
    a.S.granularity = 15;
    assert.strictEqual(loadPage().S.granularity, 0);
});

// made with love for performance testing
