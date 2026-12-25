// @ts-check
/**
 * Per-worker test-server isolation.
 *
 * The suite used to run with `workers: 1`. The reason was real: the mock
 * server's /test/send-* endpoints broadcast to EVERY connected SSE client, so
 * with a single shared server the specs fed each other data — a 'testEnded'
 * from idle-timeout.spec flipped another spec's badge to ENDED, and a live
 * bucket flipped it back. That produced ~8 failures in a shifting,
 * order-dependent set.
 *
 * Rather than route sends to one client, each worker now gets its OWN server on
 * its own OS-assigned port, and baseURL is pointed at it. Specs are unchanged:
 * they all navigate to '/' and drive the server via
 * page.evaluate(() => fetch('/test/send-bucket', ...)) — a page-relative URL, so
 * every request automatically lands on that page's own origin. Cross-talk is
 * impossible because the servers share no state.
 *
 * Every test also fails when the page throws, or logs an error of its own (see pageErrors), and so
 * does a view the test opened in a browser context of its own (an exported snapshot, see browser).
 *
 * Import { test, expect } from here instead of '@playwright/test'.
 */
const base = require('@playwright/test');
const { startServer } = require('./setup/test-server');
const { countShortTimers, clipboardOfItsOwn } = require('./setup/dashboard');

// Added to every context a test can open a page in, before any page loads.
async function prepare(context) {
  await context.addInitScript(countShortTimers);
  if (process.platform === 'darwin' && context.browser().browserType().name() === 'webkit') await context.addInitScript(clipboardOfItsOwn);
}

// The views a spec opens in a browser context of its own (browser.newContext(): the exported snapshots
// of snapshot-export, snapshot-offline, snapshot-injection and sampler-name-injection, opened from disk) are
// watched like the test's own context: their page errors are kept here, per worker, with the context they
// came from, and pageErrors fails the test that was running when they were raised. One raised in a
// beforeAll (snapshot-export builds its snapshot there) fails the first test after it. Before this,
// docs/TESTING.md said these views weren't watched, and the snapshot is a second copy of the page's code.
const viewErrors = [];
const viewContexts = new Set();
const ownContexts = new WeakSet(); // each test's own context: pageErrors watches it with its own listeners
function watchViews(context) {
  viewContexts.add(context);
  context.on('close', () => viewContexts.delete(context));
  const keep = (text) => { if (!ownContexts.has(context)) viewErrors.push(text); };
  context.on('weberror', (e) => keep(`uncaught: ${e.error().message}`));
  context.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) keep(`console.error: ${m.text()}`);
  });
}

// Firefox's own line when a page is left (opened again, reloaded, closed) with its event stream open. The other engines
// write nothing then. pageErrors lets one pass for each time a page was left: a stream lost otherwise is an error.
const STREAM_CUT = /^\[JavaScript Error: "The connection to \S+ was interrupted while the page was loading\."/;

const test = base.test.extend({
  // Every context made through the worker's browser is watched (watchViews above); the test's own
  // context, if Playwright makes it here too, is left to pageErrors' own listeners, so nothing counts twice.
  browser: [async ({ browser }, use) => {
    const newContext = browser.newContext;
    browser.newContext = async function (...args) {
      const context = await newContext.apply(this, args);
      await prepare(context);
      watchViews(context);
      return context;
    };
    await use(browser);
    browser.newContext = newContext;
  }, { scope: 'worker' }],

  // Worker-scoped: one server per worker process, reused by every test in it,
  // torn down when the worker exits.
  testServer: [async ({}, use) => {
    const server = await startServer(0);
    await use(server);
    await server.close();
  }, { scope: 'worker' }],

  // Override Playwright's built-in baseURL so page.goto('/') and every
  // page-relative fetch resolve to this worker's server.
  baseURL: async ({ testServer }, use) => {
    await use(`http://127.0.0.1:${testServer.port}`);
  },

  // Fails the test when a page in its context throws, or logs an error of its own: the
  // dashboard catches a failed chart redraw and logs 'refreshCharts:', so a broken chart
  // left the page running and passed every test that only looked for its element. The
  // browser's own "Failed to load resource" lines don't count: a server-gone test expects
  // them. Warnings never count. Pinned by page-errors.spec.js.
  //
  // Before checking, it lets each page finish the work its last click put off (see settled() in
  // setup/dashboard.js): a test that ended right after a tab click never saw that tab's charts
  // drawn, so an error drawing them could not fail it.
  pageErrors: [async ({ context }, use) => {
    const errors = [];
    ownContexts.add(context);
    await prepare(context);
    const cut = []; let left = 0;
    context.on('page', (page) => {
      let at = '';
      page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) { if (at.startsWith('http')) left++; at = frame.url(); } });
      page.on('close', () => { if (at.startsWith('http')) left++; });
    });
    context.on('weberror', (e) => errors.push(`uncaught: ${e.error().message}`));
    context.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) (STREAM_CUT.test(m.text()) ? cut : errors).push(`console.error: ${m.text()}`);
    });
    await use(errors);
    const views = [...viewContexts].filter((c) => !ownContexts.has(c)).flatMap((c) => c.pages());
    for (const page of [...context.pages(), ...views]) {
      if (!page.url()) continue; // no address: the page an installed Edge adds for its own list of downloads, which never answers
      // no count (not the dashboard, or page.clock runs its timers): nothing to wait for
      await page.waitForFunction(() => !(window.__pendingShortTimers && window.__pendingShortTimers()), null, { timeout: 5_000 })
        .catch((e) => { if (!page.isClosed()) errors.push(`still busy when the test ended: ${e.message.split('\n')[0]}`); });
    }
    errors.push(...cut.slice(left));
    // the views' errors: every one not raised in this test's own context, then the list is empty again
    for (const text of viewErrors.splice(0)) errors.push(`in a view of its own context: ${text}`);
    base.expect(errors, 'errors in the page').toEqual([]);
  }, { auto: true }],
});

module.exports = { test, expect: base.expect };
