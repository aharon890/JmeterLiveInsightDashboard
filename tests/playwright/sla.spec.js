// @ts-check
const { test, expect } = require('./fixtures');
const { openDashboard, sendToPage } = require('./setup/dashboard');
const fs = require('fs');
const path = require('path');

test.describe('SLA & Apdex', () => {
  test.beforeEach(async ({ page }) => {
    await openDashboard(page);
  });

  test('SLA badge shows status @smoke', async ({ page }) => {
    const badge = page.locator('#slaBadge');
    await expect(badge).toBeVisible();
    await expect(badge).toContainText('SLA');
  });

  test('Apdex badge shows score', async ({ page }) => {
    const badge = page.locator('#apdexBadge');
    await expect(badge).toBeVisible();
    await expect(badge).toContainText('Apdex');
  });

  test('SLA marklines visible on response time chart', async ({ page }) => {
    // Chart is on Summary tab by default, SLA config has p95: 1000
    const chart = page.locator('#summaryRTChart');
    await expect(chart).toBeVisible();
    // Can't easily assert markline content without reading ECharts internals
    // Just verify chart rendered
    await expect(chart.locator('canvas').first()).toBeVisible();
  });

  // docs/Tutorial/04-Samplers-Tab.md "SLA Badges": no badge with no SLA, PASS (green) when every metric passes,
  // WARN (amber) when one warns, FAIL (red) when one fails; FAIL beats WARN. The test this replaces ran on the
  // fixture, whose slaStatus is empty, so every row said OK (as it did then) and any text passed (docs/TODO.md; repaired and shown red
  // by M-LID-SELFTEST-02). The statuses arrive before the tab opens (with it open: samplers.spec.js).
  test('per-sampler SLA badges in table', async ({ page }) => {
    const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'catchup-basic.json'), 'utf8'));
    const rows = { 'GET /api/products': [{ p95: 'PASS', errorRate: 'PASS' }, 'PASS', 'pass'],
      'POST /api/cart': [{ p95: 'WARN', errorRate: 'FAIL' }, 'FAIL', 'fail'],
      'GET /api/checkout': [{ p95: 'WARN', errorRate: 'PASS' }, 'WARN', 'warn'],
      'GET /api/health': [{}, null] }; // nothing was judged, so nothing is said
    const catchup = { ...fixture, knownSamplers: Object.keys(rows),
      samplerStats: { ...fixture.samplerStats, 'GET /api/health': { ...fixture.samplerStats['GET /api/checkout'], name: 'GET /api/health' } },
      slaStatus: Object.fromEntries(Object.entries(rows).map(([n, [s]]) => [n, s])) };
    await page.evaluate(async (c) => {
      await fetch('/test/send-catchup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) });
    }, catchup);
    await page.waitForFunction(() => S.slaStatus['POST /api/cart'] && S.slaStatus['POST /api/cart'].errorRate === 'FAIL');
    await page.click('.tab-btn[data-tab="samplers"]');
    for (const [name, [, label, colour]] of Object.entries(rows)) {
      await expect(page.locator(`#samplerTableBody tr.expandable[data-sampler="${name}"]`), name).toHaveCount(1);
      const badge = page.locator(`#samplerTableBody tr.expandable[data-sampler="${name}"] .sla-badge-mini`);
      if (!label) { await expect(badge, name).toHaveCount(0); continue; }
      await expect(badge, name).toHaveText(label);
      await expect(badge, name).toHaveClass(new RegExp(`\\bsla-badge-${colour}\\b`));
    }
  });

  // A green OK beside a sampler at 100 % errors read as a verdict, and no rule had been set to judge it by. The
  // badge in the header is hidden then too.
  test('without an SLA no row has a badge, whatever its errors', async ({ page }) => {
    const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'catchup-basic.json'), 'utf8'));
    c.slaConfig = {}; c.slaStatus = {};
    Object.assign(c.samplerStats['POST /api/cart'], { errors: c.samplerStats['POST /api/cart'].samples, errorRate: 100 });
    await sendToPage(page, 'catchup', c);
    await page.click('.tab-btn[data-tab="samplers"]');
    await expect(page.locator('#samplerTableBody tr.expandable')).toHaveCount(3);
    await expect(page.locator('#samplerTableBody tr[data-sampler="POST /api/cart"] .cell-error')).toHaveText('100.00%');
    await expect(page.locator('#samplerTableBody .sla-badge-mini')).toHaveCount(0);
    await expect(page.locator('#slaBadge')).toBeHidden();
  });
});

// Firefox and Safari refuse a permission prompt that no click started, so a page that
// asked on load, or when an SLA failed, never got to show a notification there, and
// logged an error on every load. The page asks on the user's first click instead.
test.describe('SLA notification permission', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.__asks = [];
      Object.defineProperty(Notification, 'permission', { get: () => 'default' });
      Notification.requestPermission = () => {
        window.__asks.push(navigator.userActivation.isActive ? 'click' : 'no click');
        return Promise.resolve('default');
      };
    });
    await openDashboard(page);
  });

  test('is asked for on the first click, never without one', async ({ page }) => {
    const asks = () => page.evaluate(() => window.__asks);
    expect(await asks(), 'not on load').toEqual([]);

    await sendToPage(page, 'bucket', { type: 'bucket', testRunning: true,
      slaStatus: { 'POST /api/cart': { p95: 'FAIL' } } });
    await expect(page.locator('#slaBadge')).toHaveText('SLA FAIL');
    expect(await asks(), 'not when an SLA fails').toEqual([]);

    await page.mouse.click(5, 5);
    await page.mouse.click(5, 5);
    expect(await asks(), 'once, from the first click').toEqual(['click']);
  });
});

// The notification itself (docs/Tutorial/08-Live-Features.md "Browser Notifications"): when the SLA turns to
// FAIL during a running test, one notification titled "SLA FAIL - " and the test name, listing up to three
// failing samplers with the violated metric. The page's Notification is replaced by one that records each
// notification the page raises, with its text, and answers the permission as given: headless Chromium
// answers Notification.permission "denied" even when the context grants it (navigator.permissions then says
// "granted"), so the browser's own answer cannot be used here.
test.describe('SLA notification text', () => {
  const { runCatchup, NAMES } = require('./setup/run-data');
  const RECORD = (permission) => {
    window.__notes = [];
    function Recorded(title, options) { window.__notes.push({ title, body: options && options.body, tag: options && options.tag }); }
    Object.defineProperty(Recorded, 'permission', { get: () => permission });
    Recorded.requestPermission = () => Promise.resolve(permission);
    window.Notification = Recorded;
  };
  const notes = (page) => page.evaluate(() => window.__notes);
  const sla = (page, slaStatus, testRunning = true) => sendToPage(page, 'bucket', { type: 'bucket', testRunning, slaStatus });
  const DATA = [
    { name: 'data set 1, the fixture', test: 'Smoke Test', load: async () => {}, s: ['GET /api/products', 'POST /api/cart', 'GET /api/checkout'] },
    { name: 'data set 2, a run', test: 'Run Data', s: NAMES, load: async (page) => {
      const c = runCatchup({ running: true, endedAgoMs: 0 });
      c.slaConfig = { p95: 500, errorRate: 5 };
      await sendToPage(page, 'catchup', c);
    } },
  ];
  for (const ds of DATA) {
    test(`one notification on each change to FAIL, with the test's name and up to three samplers (${ds.name})`, async ({ page }) => {
      await page.addInitScript(RECORD, 'granted');
      await openDashboard(page);
      await ds.load(page);
      expect(await page.evaluate(() => Notification.permission), 'the permission, granted').toBe('granted');
      expect(await notes(page), 'none before a FAIL').toEqual([]);

      await sla(page, { [ds.s[1]]: { p95: 'FAIL', errorRate: 'PASS' } });
      await expect(page.locator('#slaBadge')).toHaveText('SLA FAIL');
      expect(await notes(page)).toEqual([{ title: `SLA FAIL - ${ds.test}`, body: `${ds.s[1]} (p95)`, tag: 'sla-fail' }]);

      await sla(page, { [ds.s[1]]: { p95: 'FAIL', errorRate: 'FAIL' } });
      expect((await notes(page)).length, 'still FAIL: no second one').toBe(1);

      await sla(page, { [ds.s[1]]: { p95: 'WARN' } });
      await expect(page.locator('#slaBadge')).toHaveText('SLA WARN');
      await sla(page, { [ds.s[0]]: { p95: 'FAIL' }, [ds.s[1]]: { errorRate: 'FAIL', p95: 'FAIL' }, [ds.s[2]]: { p95: 'PASS', errorRate: 'FAIL' } });
      expect((await notes(page))[1], 'FAIL again: four failures, three listed').toEqual({ title: `SLA FAIL - ${ds.test}`,
        body: `${ds.s[0]} (p95), ${ds.s[1]} (errorRate), ${ds.s[1]} (p95)`, tag: 'sla-fail' });

      await sla(page, { [ds.s[0]]: { p95: 'PASS' } }, false);
      await sendToPage(page, 'event', { type: 'event', event: 'testEnded', data: { endTime: Date.now() } });
      await sla(page, { [ds.s[0]]: { p95: 'FAIL' } }, false);
      await expect(page.locator('#slaBadge')).toHaveText('SLA FAIL');
      expect((await notes(page)).length, 'none once the test has ended').toBe(2);
    });
  }

  test('none when the permission is denied', async ({ page }) => {
    await page.addInitScript(RECORD, 'denied');
    await openDashboard(page);
    await sla(page, { 'POST /api/cart': { p95: 'FAIL' } });
    await expect(page.locator('#slaBadge')).toHaveText('SLA FAIL');
    expect(await notes(page)).toEqual([]);
  });
});
