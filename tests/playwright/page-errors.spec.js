// @ts-check
const { test, expect } = require('./fixtures');
const net = require('net');

/**
 * The page-error check in fixtures.js. A test fails when the dashboard throws, or reports a chart
 * redraw that failed, even if every assertion in it passed: before the check, a broken Throughput
 * chart passed every test that only looked for its element. Only those two count. The browser's
 * own "Failed to load resource" lines are what a server-gone test expects, so they never fail one.
 *
 * test.fail(): the first three must fail, and they fail only through the check. So must the two on an
 * exported snapshot opened in a browser context of its own, as the snapshot specs open theirs: that
 * view is a second copy of the page's code, and it was not watched before (M-LID-DISPLAY-03).
 */
test.describe('Page errors', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#liveLabel');
    await page.waitForFunction(() => window.S && S.testRunning && Object.keys(S.samplerStats).length > 0);
  });

  test.fail('an uncaught exception in the page fails the test', async ({ page }) => {
    await Promise.all([
      page.waitForEvent('pageerror'),
      page.evaluate(() => { setTimeout(() => { throw new Error('thrown by the page'); }); }),
    ]);
  });

  test.fail('a chart redraw that fails fails the test, though the page carries on', async ({ page }) => {
    await Promise.all([
      page.waitForEvent('console', (m) => m.type() === 'error'),
      page.evaluate(() => {
        // @ts-ignore -- the page's own global: scheduleChartRefresh calls it by name
        window.refreshAfterBucket = () => { throw new Error('a chart failed to draw'); };
        scheduleChartRefresh();
      }),
    ]);
    await expect(page.locator('#liveLabel')).toBeVisible();
  });

  test.fail('a redraw that fails after the test has ended still fails it', async ({ page }) => {
    // None redraws the charts 150 ms after the click, by when this test is over
    await page.evaluate(() => {
      // @ts-ignore -- the page's own global: debouncedRefresh calls it by name
      window.refreshChartsForce = () => { throw new Error('the charts failed to redraw'); };
    });
    await page.click('button:has-text("None")');
  });

  // The snapshot of the page above, saved, then opened from disk in a new browser context.
  async function snapshotInItsOwnContext(page, browser, testInfo) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Export Snapshot")')]);
    const file = testInfo.outputPath('snapshot.html');
    await download.saveAs(file);
    const ctx = await browser.newContext();
    const view = await ctx.newPage();
    await view.goto('file://' + file);
    await view.waitForSelector('#summaryCards .summary-card');
    return { ctx, view };
  }

  test.fail('an uncaught exception in an exported snapshot opened in a context of its own fails the test', async ({ page, browser }, testInfo) => {
    const { ctx, view } = await snapshotInItsOwnContext(page, browser, testInfo);
    await Promise.all([
      view.waitForEvent('pageerror'),
      view.evaluate(() => { setTimeout(() => { throw new Error('thrown by the snapshot'); }); }),
    ]);
    await ctx.close(); // closed before the test ends: what it raised still counts
  });

  test.fail("a snapshot chart that logs an error after the test's last step still fails it", async ({ page, browser }, testInfo) => {
    const { view } = await snapshotInItsOwnContext(page, browser, testInfo);
    // the Timeline tab draws its charts 50 ms after the click, by when this test is over
    await view.evaluate(() => {
      // @ts-ignore -- the snapshot's own global: initTab calls it by name
      window.renderChart = () => { console.error('a snapshot chart failed to draw'); };
    });
    await view.click('.tab-btn[data-tab="timeline"]');
  });

  test('an exported snapshot opened in a context of its own that raises nothing passes', async ({ page, browser }, testInfo) => {
    const { ctx, view } = await snapshotInItsOwnContext(page, browser, testInfo);
    await view.click('.tab-btn[data-tab="timeline"]');
    await expect(view.locator('#throughputChart canvas')).toBeVisible();
    await ctx.close();
  });

  test("the browser's own failed loads do not fail the test", async ({ page, browserName }) => {
    // a port just freed: refused, as when the dashboard's server is gone
    const port = await new Promise((done) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => done(p)); });
    });
    const logged = page.waitForEvent('console', (m) => m.type() === 'error');
    await page.evaluate((p) => { new Image().src = `http://127.0.0.1:${p}/gone.png`; }, port);
    const text = (await logged).text(); // each browser names the refusal in its own words; the start is what fixtures.js goes by
    if (browserName === 'chromium') expect(text).toBe('Failed to load resource: net::ERR_CONNECTION_REFUSED');
    else expect(text).toMatch(/^Failed to load resource: .*connect/i);
  });
});
