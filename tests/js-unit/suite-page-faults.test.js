/**
 * The planted page faults of the LID suite (PAGE_FAULTS in scripts/suite/l3-display.mjs, l3-charts.mjs and
 * l4-snapshot.mjs): each replaces a text of the page, and stops with an error when the page doesn't hold that text
 * exactly once. Most are planted by hand only, so a page change that moves such a text would go unseen for weeks.
 * The lists are only read here: no fault is run, and no browser or JMeter starts.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { PAGE_HTML } = require('./harness');

const SUITES = ['l3-display.mjs', 'l3-charts.mjs', 'l4-snapshot.mjs'];

test('every planted page fault of the LID suite finds its text in the page exactly once', async () => {
    const page = fs.readFileSync(PAGE_HTML, 'utf8').replace(/\r\n/g, '\n'); // a Windows checkout may hold CRLF
    const notOnce = [];
    for (const suite of SUITES) {
        const { PAGE_FAULTS } = await import('../../scripts/suite/' + suite);
        const faults = Object.entries(PAGE_FAULTS);
        assert.ok(faults.length > 0, suite + ' lists no page fault');
        for (const [name, [, changes]] of faults) {
            let html = page;
            for (const [from, to] of changes) { // one after the other, as the suite plants them
                const times = html.split(from).length - 1;
                if (times !== 1) notOnce.push(suite + ', ' + name + ': ' + times + ' times: ' + from.slice(0, 80));
                html = html.replace(from, () => to);
            }
        }
    }
    assert.deepStrictEqual(notOnce, []);
});

// made with love for performance testing
