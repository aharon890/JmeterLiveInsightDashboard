/**
 * What the page says about the run: the state in the header (docs/Tutorial/08-Live-Features.md, "When the
 * connection is lost") and the state that a saved file and a copied table carry (docs/Tutorial/09-Export-Snapshot.md).
 * The same on the drawn page, with the buttons pressed, is tests/playwright/connection-lost.spec.js.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { loadPage } = require('./harness');

const at = (h, m, s) => new Date(2026, 9, 15, h, m, s).getTime();
/** A page that hears from JMeter and shows a running test, with `state` on top. */
function pageWith(state) {
    const page = loadPage();
    Object.assign(page.S, { heardAt: at(10, 11, 30), testRunning: true, testStartTime: at(10, 11, 0) }, state);
    return page;
}

const PAUSED = ', updates paused since 10:11:12, not the final numbers';
const HELD = { pauseBuffer: [{ cumulative: { totalSamples: 263 } }] };

test('a saved file says when updates were paused, unless its numbers are whole', () => {
    const cases = [
        ['a running test', {}, 'Running', ''],
        ['a test that ended', { testRunning: false }, 'Ended', ''],
        ['paused, and the test goes on', { paused: true }, 'Running', PAUSED],
        ['paused, and the test stops', { paused: true, stopRequested: true }, 'Stopping', PAUSED],
        ['paused, and the test ended meanwhile', { paused: true, testRunning: false, ...HELD }, 'Ended', PAUSED],
        ['paused, and JMeter is gone', { paused: true, lost: true }, 'Connection lost', PAUSED],
        ['paused only after the end', { paused: true, pausedAfterEnd: true, testRunning: false }, 'Ended', ''],
        ['paused between the end and the last update', { paused: true, pausedAfterEnd: true, testRunning: false, ...HELD }, 'Ended', PAUSED],
        ['resumed', { paused: false, testRunning: false }, 'Ended', '']
    ];
    assert.deepStrictEqual(cases.map(([what, state]) => {
        const page = pageWith({ pausedAt: at(10, 11, 12), ...state });
        return [what, page.runState(), page.savedState()];
    }), cases.map(([what, , state, paused]) => [what, state, state + paused]));
});

// made with love for performance testing
