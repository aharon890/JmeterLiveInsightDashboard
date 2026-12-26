// @ts-check
/**
 * Family L13 of the test system (mission M-LID-EXPLORING-01, 2026-12-23): what the two exploring sessions on a real
 * 5-minute run found right and no check held. Each test is one check, named by its id; each was shown failing on a
 * planted fault of the page before it was kept (tmp/master-test-plan/evidence/M-LID-EXPLORING-01/l13/ in the workbook).
 *
 *   LID-L13-001  what is left after a preset is deleted: the others, in the list and in localStorage, after a reload too;
 *                Delete with "--" selected deletes nothing (docs/FEATURES.md "Filter Presets")
 *   LID-L13-002  the Samplers search takes the term as text: brackets, parentheses and dots match themselves, ".*"
 *                matches no name; the Σ Total row stays first with the run's own numbers (FEATURES.md lines 137, 142-144)
 *   LID-L13-003  the Recent Errors Time column is the browser's clock, 13 hours ahead of UTC and 12 behind as at UTC,
 *                worked out here from the record's time; the Errors CSV keeps UTC in each (Tutorial 06, Tutorial 09)
 *   LID-L13-004  the Samplers CSV keeps samplers named "Σ Total", "TOTAL" and "" as rows of their own, with their own
 *                numbers, and leaves only the run's own Σ Total row out (FEATURES.md "CSV Export")
 */
const fs = require('fs');
const { test, expect } = require('./fixtures');
const { openDashboard } = require('./setup/dashboard');
const { runCatchup, loadRun } = require('./setup/run-data');

const presetState = (page) => page.evaluate(() => ({
  options: [...document.querySelectorAll('#presetSelect option')].map((o) => o.textContent),
  stored: Object.keys(JSON.parse(localStorage.getItem('ld_presets') || '{}')),
  selected: document.getElementById('presetSelect').value,
}));

test.describe('L13: found right by exploring', () => {
  test('LID-L13-001 a deleted preset leaves the others, in the list and in storage, after a reload too', async ({ page }) => {
    await openDashboard(page);
    const names = ['Checkout only', 'Everything but the token', 'Search'];
    let next = 0;
    page.on('dialog', (d) => d.accept(names[next++]));
    for (let i = 0; i < names.length; i++) await page.click('#filterBar button:has-text("Save")');
    expect(await presetState(page), 'three saved').toEqual({ options: ['--', ...names], stored: names, selected: '' });

    await page.selectOption('#presetSelect', '');
    await page.click('#filterBar button:has-text("Delete")');
    expect(await presetState(page), 'Delete with "--" selected deletes nothing').toEqual({ options: ['--', ...names], stored: names, selected: '' });

    await page.selectOption('#presetSelect', names[1]);
    await page.click('#filterBar button:has-text("Delete")');
    const left = [names[0], names[2]];
    expect(await presetState(page), 'the selected one is gone, the other two stay').toEqual({ options: ['--', ...left], stored: left, selected: '' });

    await page.reload();
    await page.waitForFunction(() => window.S && S.connected && S.timestamps.length > 0);
    expect(await presetState(page), 'after a reload').toEqual({ options: ['--', ...left], stored: left, selected: '' });
  });

  test('LID-L13-002 the Samplers search takes the term as text, and the Σ Total row keeps the run\'s numbers', async ({ page }) => {
    const names = ['JSR223 [beta] (v2)', 'GET a.b', 'GET axb', 'GET /cart', 'POST /pay'];
    const run = runCatchup({ names, minutes: 1 });
    await loadRun(page, run);
    await page.click('.tab-btn[data-tab="samplers"]');
    const rows = () => page.evaluate(() => [...document.querySelectorAll('#samplerTable tbody tr')].filter((tr) => tr.offsetParent !== null)
      .map((tr) => (tr.classList.contains('total-sampler-row') ? 'Σ Total ' + tr.children[1].textContent.trim()
        : tr.querySelector('.sampler-name-text').textContent)));
    const total = 'Σ Total ' + run.cumulativeStats.totalSamples.toLocaleString('en-US');
    for (const [term, want] of [['[beta]', ['JSR223 [beta] (v2)']], ['(v2)', ['JSR223 [beta] (v2)']], ['a.b', ['GET a.b']],
      ['.*', []], ['CART', ['GET /cart']], ['[', ['JSR223 [beta] (v2)']]]) {
      await page.fill('#samplerSearch', term);
      await expect.poll(rows, `search ${JSON.stringify(term)}`).toEqual([total, ...want]);
    }
  });

  test('LID-L13-003 the Recent Errors Time is the browser\'s own clock; the Errors CSV keeps UTC', async ({ browser, baseURL }) => {
    const at = Date.UTC(2026, 11, 23, 8, 4, 33, 189);
    const run = { ...runCatchup({ minutes: 1 }),
      recentErrors: [{ timestamp: at, sampler: 'POST /checkout', responseCode: '500', responseMessage: 'Internal Server Error', requestUrl: 'http://127.0.0.1/checkout' }],
      errorSummary: { byCode: { 500: 1 }, bySampler: { 'POST /checkout': 1 } } };
    // The zones' offsets in December, worked out here, not by the page: Etc/GMT-13 is UTC+13:00, Etc/GMT+12 UTC-12:00.
    const clock = (offsetMin) => new Date(at + offsetMin * 60_000).toISOString().slice(11, 19);
    for (const [zone, offsetMin] of [['UTC', 0], ['Etc/GMT-13', 13 * 60], ['Etc/GMT+12', -12 * 60]]) {
      const context = await browser.newContext({ baseURL, timezoneId: zone, locale: 'en-US', acceptDownloads: true });
      const page = await context.newPage();
      await loadRun(page, run);
      await page.click('.tab-btn[data-tab="errors"]');
      await expect.poll(() => page.locator('#errorTableBody tr td').first().textContent(), `the Time cell at ${zone}`).toBe(clock(offsetMin));
      const [download] = await Promise.all([page.waitForEvent('download'), page.click('#tab-errors button:has-text("Export CSV")')]);
      const csvTime = fs.readFileSync(await download.path(), 'utf8').split('\n')[1].split(',')[0];
      expect(csvTime, `the CSV's Time at ${zone}`).toBe('"2026-12-23T08:04:33.189Z"');
      await context.close();
    }
  });

  test('LID-L13-004 the Samplers CSV keeps samplers named "Σ Total", "TOTAL" and "" and leaves out only the run\'s row', async ({ page }) => {
    const names = ['GET /home', 'Σ Total', 'TOTAL', ''];
    const run = runCatchup({ names, minutes: 1 });
    await loadRun(page, run);
    await page.click('.tab-btn[data-tab="samplers"]');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#tab-samplers button:has-text("Export CSV")')]);
    const lines = fs.readFileSync(await download.path(), 'utf8').split('\n');
    const firstTwo = (l) => { const m = /^"((?:[^"]|"")*)","(\d+)"/.exec(l); return m ? [m[1].replace(/""/g, '"'), Number(m[2])] : [l, null]; };
    const got = lines.slice(1).map(firstTwo);
    const want = [...names].sort().map((n) => [n, run.samplerStats[n].samples]);
    expect(got, 'one line a sampler, by name, each with its own Samples').toEqual(want);
    expect(got.map((g) => g[1]), 'the run\'s own total is not a line').not.toContain(run.cumulativeStats.totalSamples);
  });
});
