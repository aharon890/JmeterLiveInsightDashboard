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

test('with JMeter gone, "last update", the clock and the 1m window go by the last numbers, not by the last sign of life', () => {
    // An update every 30 s: the numbers are those of 10:11:30, and signs of life came until 10:11:56.
    const page = pageWith({ numbersAt: at(10, 11, 30), numbersTick: 30_000, heardAt: at(10, 11, 56), heardTick: 56_000 });
    const clock = (h, m, s, tick) => { page.Date = class extends Date { static now() { return at(h, m, s); } }; page.performance = { now: () => tick }; };
    clock(10, 11, 56, 56_000);
    assert.strictEqual(page.statusText(), 'Running');
    assert.strictEqual(page.knownUntil(), at(10, 11, 56), 'while JMeter is heard the clock goes on');

    page.S.lost = true;
    assert.strictEqual(page.statusText(), 'Connection lost, last update 10:11:30, 26 seconds ago');
    assert.strictEqual(page.knownUntil(), at(10, 11, 30));
    Object.assign(page.S, { windowSeconds: 60, timestamps: [at(10, 10, 28), at(10, 10, 30), at(10, 10, 32), at(10, 11, 28)] });
    assert.strictEqual(page.getWindowStart(), 1, 'the minute before 10:11:30');
    clock(10, 16, 56, 356_000);
    assert.strictEqual(page.statusText(), 'Connection lost, last update 10:11:30, 5 minutes ago');

    page.S.testRunning = false;
    assert.strictEqual(page.statusText(), 'Ended', 'an ended run stays Ended');
});

test('Pause pressed after JMeter was lost: a saved file names the time its numbers reach, not the moment of the press', () => {
    const page = pageWith({ paused: true, lost: true, numbersAt: at(10, 11, 30) });
    page.Date = class extends Date { static now() { return at(10, 20, 0); } };
    page.numbersStandStill();
    assert.strictEqual(page.savedState(), 'Connection lost, updates paused since 10:11:30, not the final numbers');

    page.S.lost = false;
    page.numbersStandStill();
    assert.strictEqual(page.savedState(), 'Running, updates paused since 10:20:00, not the final numbers');
});

// made with love for performance testing
