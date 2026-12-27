// @ts-check
const { test, expect } = require('./fixtures');
const { dashboardReady, allowClipboard } = require('./setup/dashboard');
const { runCatchup } = require('./setup/run-data');
const fs = require('fs');

// docs/Tutorial/08-Live-Features.md, "When the connection is lost": the page says what the run is doing only
// while it hears from JMeter. The server gives a sign of life every 2 s; after 15 s without one, or at once
// when the browser reports the end of the connection, the status reads "Connection lost, last update
// 13:44:54, 5 minutes ago", the clock and the 1m to 30m windows stop at that last update, and Stop Test and
// Shutdown are disabled. When JMeter is back, everything goes on by itself. The last update is the last one that
// brought numbers: a sign of life brings none.
//
// The page's clock is held, so 15 s and 5 minutes take no time and are exact. The last update comes at 13:44:54,
// three minutes into the run.
const AT = new Date(2026, 9, 15, 13, 44, 54).getTime();
const run = (options = {}) => runCatchup({ now: AT, running: true, endedAgoMs: 0, ...options });

const post = (page, path, body = {}) => page.request.post(path, { data: body });
/** Sends a message and resolves once the page has handled it. (sendToPage waits on a timer of the page, which is held here.) */
const hear = (page, type = 'heartbeat', body = { type: 'heartbeat' }) => page.evaluate(async ([t, b]) => {
  const handled = new Promise((done) => eventSource.addEventListener(t, done, { once: true }));
  await fetch(`/test/send-${t}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  await handled;
}, [type, body]);

/** Opens a run and stops the page's clock at 13:44:54, the moment of the last update (one with nothing new in it). */
async function openRun(page, catchup = run()) {
  await page.clock.install({ time: AT - 60_000 });
  await post(page, '/test/next-connect-catchup', catchup);
  await page.goto('/');
  await dashboardReady(page);
  await post(page, '/test/freeze', { on: true });
  await page.clock.pauseAt(AT);
  await hear(page, 'bucket', { testRunning: catchup.testRunning });
}

const status = (page) => page.locator('#testStatus');
const badge = (page) => page.locator('#liveLabel');
const elapsed = (page) => page.locator('#elapsed');
const stopTest = (page) => page.locator('#btnStop');
const shutdown = (page) => page.locator('#btnStopNow');

async function expectRunning(page) {
  await expect(status(page)).toHaveText('Running');
  await expect(badge(page)).toHaveText('LIVE');
  await expect(stopTest(page)).toBeEnabled();
  await expect(shutdown(page)).toBeEnabled();
}
async function expectLost(page, text) {
  await expect(status(page)).toHaveText(text);
  await expect(badge(page)).toHaveText('DISCONNECTED');
  await expect(elapsed(page), 'the clock stands at the last update').toHaveText('00:03:00');
  await expect(stopTest(page)).toBeDisabled();
  await expect(shutdown(page)).toBeDisabled();
}
/** The times of the points that the Timeline draws at 1m, one point an update. */
async function drawnAt1m(page) {
  await page.click('.tab-btn[data-tab="timeline"]');
  await page.clock.runFor(1_000);
  await page.locator('#windowToggle button', { hasText: /^1m$/ }).click();
  await page.locator('#granularityToggle button', { hasText: /^2s$/ }).click();
  await page.clock.runFor(1_000);
  return page.evaluate(() => S.charts.responseTimeChart.getOption().series.find((s) => s.name === 'GET /search').data.map((p) => p[0]));
}
/** The catch-up's slots of the minute before 13:44:54. */
const lastMinute = (catchup) => catchup.recentBuckets.map((b) => b.timestamp).filter((t) => t >= AT - 60_000);
/** JMeter is killed: its connection ends, and no new one can be made. */
async function kill(page) {
  await page.route('**/api/events', (route) => route.abort());
  await post(page, '/test/end-clients');
}

test.describe('The connection to JMeter is lost', () => {
  test.afterEach(async ({ page }) => { await post(page, '/test/freeze', { on: false }); });

  test('silence: Running for 14.9 s, "Connection lost" from 15 s on @smoke', async ({ page }) => {
    await openRun(page);
    await expect(elapsed(page)).toHaveText('00:03:00');
    await page.clock.runFor(14_900);
    await expectRunning(page);
    await expect(elapsed(page)).toHaveText('00:03:14');
    await page.clock.runFor(1_100); // the page looks once a second
    await expectLost(page, /^Connection lost, last update 13:44:54, 1[56] seconds ago$/);
  });

  test('"Connection lost" is in the failing red of each colour mode, and reads at 4.5:1 or more', async ({ page }) => {
    await openRun(page);
    await page.clock.runFor(16_000);
    // The colours of a FAIL badge's text, by the page's stylesheet; the ratio is WCAG's, worked out here.
    const luminance = (c) => { const [r, g, b] = c.match(/\d+/g).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const look = () => page.evaluate(() => ({ text: getComputedStyle(document.getElementById('testStatus')).color, ground: getComputedStyle(document.querySelector('.report-header')).backgroundColor }));
    for (const [button, want] of [[null, 'rgb(153, 27, 27)'], ['Toggle colorblind mode', 'rgb(154, 52, 18)'], ['Toggle dark mode', 'rgb(253, 186, 116)'], ['Toggle colorblind mode', 'rgb(252, 165, 165)']]) {
      if (button) await page.click(`button[title="${button}"]`);
      const { text, ground } = await look(), [a, b] = [luminance(text), luminance(ground)];
      expect(text, String(button)).toBe(want);
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('a sign of life every 14 s is enough, for as long as the run takes', async ({ page }) => {
    await openRun(page);
    for (let i = 0; i < 5; i++) {
      await page.clock.runFor(14_000);
      await hear(page);
      await expectRunning(page);
    }
    await expect(elapsed(page)).toHaveText('00:04:10');
  });

  test('five minutes later it says so, and goes on by itself when JMeter answers again', async ({ page }) => {
    await openRun(page);
    await page.clock.runFor(5 * 60_000 + 500);
    await expectLost(page, 'Connection lost, last update 13:44:54, 5 minutes ago');
    await post(page, '/test/next-connect-catchup', run());
    await post(page, '/test/freeze', { on: false });
    await expectRunning(page);
    await expect(elapsed(page), 'the clock jumps to now').toHaveText('00:08:00');
  });

  test('a killed JMeter is lost at once, and back within 3 s of its return', async ({ page }) => {
    await openRun(page);
    await kill(page);
    await expectLost(page, 'Connection lost, last update 13:44:54, 0 seconds ago');
    await page.clock.runFor(60_000);
    await expectLost(page, 'Connection lost, last update 13:44:54, 1 minute ago');
    await page.clock.fastForward(2 * 3_600_000); // not second by second: a try every 3 s would make 2,400
    await expectLost(page, 'Connection lost, last update 13:44:54, 2 hours ago');
    await page.unroute('**/api/events');
    await post(page, '/test/next-connect-catchup', run());
    await post(page, '/test/freeze', { on: false });
    await page.clock.runFor(3_000);
    await expectRunning(page);
  });

  // The server gives a sign of life every 2 s and an update every live.dashboard.update.interval: the time is that of
  // the numbers on the page, or a reader takes them for newer than they are.
  test('an update every 30 s: lost 26 s after it, the page names the update and not the last sign of life', async ({ page }) => {
    const catchup = run();
    await openRun(page, catchup);
    for (let i = 0; i < 13; i++) { await page.clock.runFor(2_000); await hear(page); }
    await expectRunning(page);
    await expect(elapsed(page)).toHaveText('00:03:26');
    await kill(page);
    await expectLost(page, 'Connection lost, last update 13:44:54, 26 seconds ago');
    expect(await drawnAt1m(page), 'the last minute before 13:44:54').toEqual(lastMinute(catchup));
  });

  test('on a paused page it is the update it shows; after Resume Updates the last one that came', async ({ page }) => {
    await openRun(page);
    await page.click('#btnPause');
    await page.clock.runFor(10_000);
    await hear(page, 'bucket', { testRunning: true });
    await page.clock.runFor(1_000);
    await kill(page);
    await expectLost(page, 'Connection lost, last update 13:44:54, 11 seconds ago');
    await page.click('#btnPause');
    await expect(status(page)).toHaveText('Connection lost, last update 13:45:04, 1 second ago');
    await page.clock.runFor(1_000);
    await expect(elapsed(page)).toHaveText('00:03:10');
  });

  test('a JMeter that stood still for 20 s goes on in the same connection, with the samplers as chosen', async ({ page }) => {
    await openRun(page);
    await page.locator('.sampler-pill', { hasText: 'POST /token' }).click();
    await page.evaluate(() => { window.__first = eventSource; });
    await page.clock.runFor(20_000);
    await expectLost(page, /^Connection lost, last update 13:44:54, (19|20) seconds ago$/);
    await hear(page);
    await expectRunning(page);
    await expect(elapsed(page)).toHaveText('00:03:20');
    expect(await page.evaluate(() => eventSource === window.__first), 'the same connection').toBe(true);
    await expect(page.locator('.sampler-pill', { hasText: 'POST /token' })).not.toHaveClass(/checked/);
  });

  // The browser never reports a line that went quiet without closing (a network cable, a VPN, a laptop that slept).
  test('after 30 s of silence the page takes a new connection, and again every 30 s', async ({ page }) => {
    await openRun(page);
    const renewed = () => page.evaluate(() => { const was = window.__last; window.__last = eventSource; return was !== eventSource; });
    await renewed();
    await page.clock.runFor(29_000);
    expect(await renewed(), 'not within 29 s').toBe(false);
    await page.clock.runFor(2_500);
    expect(await renewed(), 'after 30 s').toBe(true);
    await page.clock.runFor(27_000);
    expect(await renewed(), 'not again within 27 s').toBe(false);
    await page.clock.runFor(4_500);
    expect(await renewed(), 'after 30 s more').toBe(true);
  });

  test.describe('the page gave up a silent connection, and the new one brings the same run', () => {
    const SAME = { serverInstanceId: 'run-1' };
    /** The run half a minute on: more samples, and slots that the page has not seen. */
    const later = (more = {}) => {
      const c = { ...run({ now: AT + 30_000, minutes: 3.5 }), ...SAME, ...more };
      return { ...c, cumulativeStats: { ...c.cumulativeStats, totalSamples: 4000 } };
    };
    const lastSlot = (c) => c.recentBuckets[c.recentBuckets.length - 1].timestamp;
    const lastDrawn = (page) => page.evaluate(() => S.charts.summaryRTChart.getOption().series.find((s) => s.name === 'GET /search').data.at(-1)[0]);
    /** JMeter stands still for more than 30 s, so the page takes a new connection; then it answers with `catchup`. */
    async function standStill(page, catchup) {
      await page.evaluate(() => { window.__first = eventSource; });
      await page.clock.runFor(31_500);
      expect(await page.evaluate(() => eventSource !== window.__first), 'a new connection').toBe(true);
      await post(page, '/test/next-connect-catchup', catchup);
      await post(page, '/test/freeze', { on: false });
      await expect(badge(page)).not.toHaveText('DISCONNECTED');
    }
    const pill = (page, name) => page.locator(`.sampler-pill:has(.sampler-name[title="${name}"])`);
    const samples = (page) => page.locator('#valSamples');

    test('the samplers, Σ Total, the zoom, an opened row and a pressed Stop Test stay, and the numbers are new', async ({ page }) => {
      await openRun(page, { ...run(), ...SAME });
      page.on('dialog', (d) => d.accept());
      await pill(page, 'POST /token').locator('.sampler-name').click();
      await pill(page, 'Σ Total').locator('.sampler-name').click();
      await page.clock.runFor(500);
      await page.click('.tab-btn[data-tab="samplers"]');
      await page.locator('#samplerTableBody tr[data-sampler="GET /search"]').click();
      await page.clock.runFor(500);
      const small = (p) => p.evaluate(() => Object.values(S.detailCharts).map((c) => { const z = c.getOption().dataZoom[0]; return [Math.round(z.start), Math.round(z.end)]; }));
      await page.evaluate(() => Object.values(S.detailCharts)[0].dispatchAction({ type: 'dataZoom', start: 20, end: 50 }));
      expect(await small(page)).toEqual([[20, 50], [20, 50], [20, 50]]);
      await page.click('.tab-btn[data-tab="summary"]');
      await page.clock.runFor(500);
      await page.evaluate(() => S.charts.summaryRTChart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
      await expect(badge(page)).toHaveText('EXPLORING');
      await stopTest(page).click();
      await expect(status(page)).toHaveText('Stopping');

      await standStill(page, later());
      await expect(samples(page)).toHaveText('4,000');
      await page.clock.runFor(500);
      await expect(status(page)).toHaveText('Stopping');
      await expect(stopTest(page)).toBeDisabled();
      await expect(pill(page, 'POST /token')).not.toHaveClass(/checked/);
      await expect(pill(page, 'GET /search')).toHaveClass(/checked/);
      await expect(pill(page, 'Σ Total')).toHaveClass(/checked/);
      await expect(badge(page)).toHaveText('EXPLORING');
      expect(await page.evaluate(() => { const z = S.charts.summaryRTChart.getOption().dataZoom[0]; return [z.start, z.end]; }), 'the zoom').toEqual([30, 60]);
      await page.click('.tab-btn[data-tab="samplers"]');
      await expect(page.locator('#samplerTableBody tr.detail-row')).toHaveCount(1);
      expect(await small(page), "the row's own zoom").toEqual([[20, 50], [20, 50], [20, 50]]);
      // And back to live, the charts have what came meanwhile.
      await page.click('.tab-btn[data-tab="summary"]');
      await page.click('#returnLiveBtn');
      await page.clock.runFor(500);
      await expect(badge(page)).toHaveText('LIVE');
      expect(await lastDrawn(page)).toBe(lastSlot(later()));
    });

    test('a paused page stays as it is, and Resume Updates shows everything since', async ({ page }) => {
      const first = { ...run(), ...SAME };
      await openRun(page, first);
      await pill(page, 'POST /token').locator('.sampler-name').click();
      await page.clock.runFor(500);
      await page.click('#btnPause');
      await standStill(page, later());
      const next = AT + 32_000;
      await hear(page, 'bucket', { timestamp: next, testRunning: true, overall: { samples: 1 }, samplers: { 'GET /search': { samples: 1, p95: 100 } } });
      await page.clock.runFor(500);
      await expect(status(page)).toHaveText('Running');
      await expect(page.locator('#btnPause')).toHaveText('Resume Updates');
      await expect(samples(page), 'the numbers stand still').toHaveText('3,276');
      expect(await lastDrawn(page), 'and so do the charts').toBe(lastSlot(first));

      await page.click('#btnPause');
      await page.clock.runFor(500);
      await expect(samples(page)).toHaveText('4,000');
      expect(await lastDrawn(page), 'the catch-up and the update after it').toBe(next);
      await expect(pill(page, 'POST /token')).not.toHaveClass(/checked/);
    });

    // A pause longer than the retention drops the oldest updates; the minutes they carried are kept for the charts.
    test('a pause that outlasts the retention after it loses no minute of the overview', async ({ page }) => {
      const minute = (t) => ({ timestamp: t, overall: { samples: 1 }, samplers: {} });
      await openRun(page, { ...run(), ...SAME });
      await page.click('#btnPause');
      const old = AT - 7_200_000;
      await standStill(page, later({ maxRetentionMs: 20_000, overviewBuckets: [minute(old)] }));
      await page.evaluate(() => { S.maxRetentionMs = 20_000; }); // the page's own is the first catch-up's hour
      for (let i = 1; i <= 25; i++) await hear(page, 'bucket', { timestamp: AT + 30_000 + 2000 * i, testRunning: true, overall: { samples: 1 }, samplers: {}, ...(i === 1 ? { overview: [minute(old + 60_000)] } : {}) });
      expect(await page.evaluate(() => S.pauseBuffer.length), 'the oldest were dropped').toBe(20);
      await page.click('#btnPause');
      expect(await page.evaluate(() => S.overview.map((b) => b.timestamp))).toEqual([old, old + 60_000]);
    });

    for (const paused of [false, true]) {
      test(`the run ended in the silence${paused ? ', on a paused page' : ''}: Ended, with its last numbers`, async ({ page }) => {
        await openRun(page, { ...run(), ...SAME });
        if (paused) await page.click('#btnPause');
        const ended = later({ testRunning: false, testEndTime: AT + 28_000 });
        await standStill(page, ended);
        await expect(status(page)).toHaveText('Ended');
        await expect(badge(page)).toHaveText('ENDED');
        await expect(stopTest(page)).toBeDisabled();
        if (paused) { await expect(samples(page)).toHaveText('3,276'); await page.click('#btnPause'); }
        await page.clock.runFor(500);
        await expect(status(page)).toHaveText('Ended');
        await expect(elapsed(page)).toHaveText('00:03:28');
        await expect(samples(page)).toHaveText('4,000');
        expect(await lastDrawn(page)).toBe(lastSlot(ended));
      });
    }

    test('a run that ends after it, on a page still paused, stays Ended after Resume Updates', async ({ page }) => {
      await openRun(page, { ...run(), ...SAME });
      await page.click('#btnPause');
      await standStill(page, later());
      await hear(page, 'event', { type: 'event', event: 'testEnded', data: { endTime: AT + 40_000 } });
      await expect(status(page)).toHaveText('Ended');
      await page.click('#btnPause');
      await page.clock.runFor(500);
      await expect(status(page)).toHaveText('Ended');
      await expect(elapsed(page)).toHaveText('00:03:40');
      await expect(samples(page)).toHaveText('4,000');
    });

    test('another run on the new connection starts afresh, and the page says so', async ({ page }) => {
      await openRun(page, { ...run(), ...SAME });
      await pill(page, 'POST /token').locator('.sampler-name').click();
      await page.clock.runFor(500);
      await standStill(page, later({ serverInstanceId: 'run-2' }));
      await expect(page.locator('#differentRunNotice')).toBeVisible();
      await expect(pill(page, 'POST /token')).toHaveClass(/checked/);
    });
  });

  // The clock of a computer can be set while a run goes on (a time server, the tester): only the time that passed counts.
  test('a clock set back by an hour changes neither the 15 s nor the 30 s', async ({ page }) => {
    await openRun(page);
    await page.evaluate(() => { window.__first = eventSource; });
    await page.clock.runFor(5_000);
    await page.clock.setSystemTime(AT - 3_600_000);
    await page.clock.runFor(9_500);
    await expect(badge(page)).toHaveText('LIVE');
    await page.clock.runFor(1_500);
    await expect(status(page)).toHaveText(/^Connection lost, last update 13:44:54, 1[56] seconds ago$/);
    await page.clock.runFor(15_500);
    expect(await page.evaluate(() => eventSource !== window.__first), 'a new connection after 30 s').toBe(true);
  });

  test('a connection that has opened is left alone while its catch-up is on the way, for 2 minutes', async ({ page }) => {
    await openRun(page);
    await post(page, '/test/freeze', { on: 'before-catchup' });
    await page.clock.runFor(31_500);
    await expect.poll(() => page.evaluate(() => eventSource.readyState), 'the new connection opened').toBe(1);
    await page.evaluate(() => { window.__second = eventSource; });
    await page.clock.runFor(115_000);
    expect(await page.evaluate(() => eventSource === window.__second), 'the same connection after 1:55').toBe(true);
    await expect(status(page)).toHaveText('Connection lost, last update 13:44:54, 2 minutes ago');
    // One that died in between never brings it, and the browser does not say so: the next try.
    await page.clock.runFor(8_000);
    expect(await page.evaluate(() => eventSource !== window.__second), 'a new one after 2 minutes').toBe(true);
    await post(page, '/test/next-connect-catchup', run());
    await post(page, '/test/freeze', { on: false });
    await expectRunning(page);
  });

  test('the 1m window ends at the last update: its points stay', async ({ page }) => {
    const catchup = run();
    await openRun(page, catchup);
    await kill(page);
    await page.clock.runFor(5 * 60_000);
    expect(lastMinute(catchup).length).toBeGreaterThan(20);
    expect(await drawnAt1m(page), 'the last minute before 13:44:54').toEqual(lastMinute(catchup));
  });

  test('paused, or zoomed in: lost is said there too, and the way back is the one before', async ({ page }) => {
    await openRun(page);
    await page.click('#btnPause');
    await page.clock.runFor(16_000);
    await expectLost(page, /^Connection lost, last update 13:44:54, 1[56] seconds ago$/);
    await hear(page);
    await expectRunning(page);
    await page.click('#btnPause');

    await page.evaluate(() => S.charts.summaryRTChart.dispatchAction({ type: 'dataZoom', start: 30, end: 60 }));
    await expect(badge(page)).toHaveText('EXPLORING');
    await page.clock.runFor(16_000);
    await expect(badge(page)).toHaveText('DISCONNECTED');
    await expect(status(page), 'the sign of life at 13:45:10 brought no numbers').toHaveText(/^Connection lost, last update 13:44:54, 3[12] seconds ago$/);
    await hear(page);
    await expect(badge(page)).toHaveText('EXPLORING');
    await expect(status(page)).toHaveText('Running');
  });

  test('a press of Stop Test or Shutdown stays pressed through a short silence', async ({ page }) => {
    await openRun(page);
    page.on('dialog', (d) => d.accept());
    await stopTest(page).click();
    await expect(status(page)).toHaveText('Stopping');
    await shutdown(page).click();
    await expect(shutdown(page)).toBeDisabled();
    await page.clock.runFor(16_000);
    await expectLost(page, /^Connection lost, last update 13:44:54, 1[56] seconds ago$/);
    await hear(page);
    await expect(status(page)).toHaveText('Stopping');
    await expect(stopTest(page)).toBeDisabled();
    await expect(shutdown(page)).toBeDisabled();
  });

  test('an ended run stays Ended; the badge and Shutdown show that JMeter is gone', async ({ page }) => {
    await openRun(page, run({ running: false }));
    await expect(status(page)).toHaveText('Ended');
    await expect(badge(page)).toHaveText('ENDED');
    await expect(shutdown(page)).toBeEnabled();
    const took = await elapsed(page).textContent();
    await kill(page);
    await page.clock.runFor(5 * 60_000);
    await expect(status(page)).toHaveText('Ended');
    await expect(badge(page)).toHaveText('DISCONNECTED');
    await expect(shutdown(page)).toBeDisabled();
    await expect(elapsed(page)).toHaveText(/** @type {string} */ (took));
  });

  test('CLOSED stays CLOSED, and its page does not go looking for the next run', async ({ page }) => {
    await openRun(page);
    await hear(page, 'event', { type: 'event', event: 'serverClosing', data: { reason: 'newTestStarting' } });
    await page.clock.runFor(5 * 60_000);
    await expect(badge(page)).toHaveText('CLOSED');
    expect(await page.evaluate(() => eventSource.readyState)).toBe(2);
    await expect(shutdown(page)).toBeDisabled();
  });
});

// docs/Tutorial/09-Export-Snapshot.md: the exported file and the copied summary always say what state the run
// was in, and since when updates were paused, so whoever gets them knows whether "SLA PASS" is final.
test.describe('Status when saved', () => {
  test.afterEach(async ({ page }) => { await post(page, '/test/freeze', { on: false }); });

  const PAUSED = ', updates paused since 13:44:54, not the final numbers';
  /** Pause Updates at 13:44:54; ten seconds later the page still shows the numbers of then. */
  const pause = async (page) => { await page.click('#btnPause'); await page.clock.runFor(10_000); };
  /** The end of the run, and after it, as the server sends them, the last numbers. */
  const endOfRun = async (page) => {
    await hear(page, 'event', { type: 'event', event: 'testEnded', data: { endTime: AT + 9_000 } });
    await hear(page, 'bucket', { timestamp: AT + 8_000, testRunning: false, overall: { samples: 1 }, samplers: {}, cumulative: { ...run().cumulativeStats, totalSamples: 4000 } });
    await expect(status(page)).toHaveText('Ended');
  };
  const STATES = [
    ['Running', run(), async () => {}],
    ['Stopping', run(), async (page) => { page.on('dialog', (d) => d.accept()); await stopTest(page).click(); await expect(status(page)).toHaveText('Stopping'); }],
    ['Ended', run({ running: false }), async () => {}],
    ['Connection lost', run(), async (page) => { await kill(page); await expect(badge(page)).toHaveText('DISCONNECTED'); }],
    [`Running${PAUSED}`, run(), pause],
    [`Ended${PAUSED}`, run(), async (page) => { await pause(page); await endOfRun(page); }],
    [`Connection lost${PAUSED}`, run(), async (page) => { await pause(page); await kill(page); await expect(badge(page)).toHaveText('DISCONNECTED'); }],
  ];
  /** The clipboard's text and its table's rows. */
  const copied = (page) => page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const doc = new DOMParser().parseFromString(await (await item.getType('text/html')).text(), 'text/html');
    return { text: (await (await item.getType('text/plain')).text()).replace(/\r\n/g, '\n').split('\n'),
      rows: [...doc.querySelectorAll('tbody tr')].map((r) => [...r.children].map((td) => td.textContent)) };
  });

  for (const [state, catchup, reach] of /** @type {[string, any, (p: import('@playwright/test').Page) => Promise<void>][]} */ (STATES)) {
    test(`${state}: in the snapshot and in both copied summaries`, async ({ page, context }, testInfo) => {
      await allowClipboard(context);
      await openRun(page, catchup);
      await reach(page);

      await page.click('button:has-text("Copy Summary")');
      await expect(page.locator('button:has-text("Copied!")')).toBeVisible();
      const live = await copied(page);
      expect(live.text[0]).toBe(`Status when saved: ${state}`);
      expect(live.rows[0]).toEqual(['Status when saved', state]);
      expect(live.rows.length, 'the eight cards follow').toBe(9);

      const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Export Snapshot")')]);
      const file = testInfo.outputPath('snapshot.html');
      await download.saveAs(file);
      const snapshot = await context.newPage();
      await snapshot.goto('file://' + file);
      await expect(snapshot.locator('.report-subtitle')).toHaveText(new RegExp(`^Snapshot: [^|]+ \\| Status when saved: ${state} \\| Duration: 00:05:02 \\| Samples: 3,276$`));
      await snapshot.evaluate(() => navigator.clipboard.writeText('')); // so the summary read is the snapshot's own
      await snapshot.click('.tab-btn[data-tab="samplers"]');
      await snapshot.click('button:has-text("Copy Summary")');
      await expect.poll(() => snapshot.evaluate(() => navigator.clipboard.readText())).toContain(`Status when saved: ${state}`);
      expect((await copied(snapshot)).rows, 'the snapshot copies what the page copied').toEqual(live.rows);
      await snapshot.close();
      fs.unlinkSync(file);
    });
  }

  /** What Copy Summary writes beside "Status when saved", and beside "Total Samples". */
  const summary = async (page) => {
    await page.click('button:has-text("Copy Summary")');
    await expect(page.locator('button:has-text("Copied!")')).toBeVisible();
    await page.clock.runFor(2_000); // until the button reads "Copy Summary" again
    return (await copied(page)).rows.slice(0, 2).map((r) => r[1]);
  };
  test('Resume Updates brings the last numbers, and the state alone', async ({ page, context }) => {
    await allowClipboard(context);
    await openRun(page);
    await pause(page);
    await endOfRun(page);
    expect(await summary(page)).toEqual([`Ended${PAUSED}`, '3,276']);
    await page.click('#btnPause');
    expect(await summary(page)).toEqual(['Ended', '4,000']);
    await page.click('#btnPause');
    expect(await summary(page), 'paused again, after the end: nothing is held back').toEqual(['Ended', '4,000']);
  });

  test('a connection cut and back during the pause: paused since the numbers it brought', async ({ page, context }) => {
    await allowClipboard(context);
    await openRun(page);
    await pause(page);
    await kill(page);
    await expect(badge(page)).toHaveText('DISCONNECTED');
    await page.unroute('**/api/events');
    const back = run();
    await post(page, '/test/next-connect-catchup', { ...back, cumulativeStats: { ...back.cumulativeStats, totalSamples: 3500 } });
    await post(page, '/test/freeze', { on: false });
    await page.clock.runFor(3_000);
    await expectRunning(page);
    expect(await summary(page)).toEqual(['Running, updates paused since 13:45:07, not the final numbers', '3,500']);
  });
});
