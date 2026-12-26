// @ts-check
/*
 * The words of the page are the words of JMeter's Aggregate Report, in every place a tester reads them: the
 * Samplers table, its Columns menu and its CSV, the Metric buttons, the Summary cards and the copied summary, the
 * Recent Errors table and its CSV, and the same places in the exported snapshot.
 *
 * WORDS is copied from JMeter 5.6.3's messages.properties (aggregate_report_count, _error%, _median, _xx_pct1_line,
 * _min, _max, _rate, _bandwidth, _sent_bytes_per_sec, average, delete), never from the page.
 */
const { test, expect } = require('./fixtures');
const { openDashboard, dashboardReady, allowClipboard } = require('./setup/dashboard');
const fs = require('fs');
const path = require('path');

const WORDS = ['# Samples', 'Errors', 'Error %', 'Average', 'Median', '90% Line', '95% Line', '99% Line', 'Min', 'Max',
  'Throughput', 'Received KB/sec', 'Sent KB/sec'];
const TIMES = new Set(['Average', 'Median', '90% Line', '95% Line', '99% Line', 'Min', 'Max']);
const HEADS = ['Sampler', ...WORDS.map((w) => (TIMES.has(w) ? `${w} (ms)` : w))];
const ERROR_HEADS = ['Time', 'Sampler', 'Response Code', 'Response Message', 'URL'];
const METRICS = ['Average', 'P50', 'P90', 'P95', 'P99', 'Max']; // the chart's choice keeps the short percentile names
const CARDS = ['Total Samples', 'Error Rate', 'Duration', 'Max Threads', 'Average Response Time', 'P95', 'Throughput', 'Total Errors'];

const texts = (p, sel) => p.locator(sel).allTextContents().then((all) => all.map((t) => t.trim()));
async function open(page, where, testInfo) {
  await openDashboard(page);
  if (where === 'the page') return page;
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Export Snapshot")')]);
  const file = path.join(__dirname, 'tmp', `names-w${testInfo.workerIndex}.html`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await download.saveAs(file);
  const view = await page.context().newPage();
  await view.goto('file://' + file);
  return view;
}
async function csvHead(view, tab) {
  const [download] = await Promise.all([view.waitForEvent('download'), view.click(`#tab-${tab} button:has-text("Export CSV")`)]);
  return fs.readFileSync(await download.path(), 'utf8').split('\n')[0].slice(1, -1).split('","');
}

for (const where of ['the page', 'the exported snapshot']) {
  test.describe(`The words of ${where}`, () => {
    test('the Samplers table and its CSV', async ({ page }, testInfo) => {
      const view = await open(page, where, testInfo);
      await view.click('.tab-btn[data-tab="samplers"]');
      expect(await texts(view, '#samplerTable thead th')).toEqual(HEADS);
      expect(await csvHead(view, 'samplers')).toEqual(HEADS);
    });

    test('the Recent Errors table and its CSV', async ({ page }, testInfo) => {
      const view = await open(page, where, testInfo);
      await view.click('.tab-btn[data-tab="errors"]');
      expect(await texts(view, '#tab-errors .stats-table thead th')).toEqual(ERROR_HEADS);
      expect(await csvHead(view, 'errors')).toEqual(ERROR_HEADS);
    });

    test('the Metric buttons, the cards and the copied summary', async ({ page, context }, testInfo) => {
      await allowClipboard(context);
      const view = await open(page, where, testInfo);
      expect(await texts(view, '#metricToggle button')).toEqual(METRICS);
      expect(await texts(view, '.summary-card .card-label')).toEqual(CARDS);
      await view.evaluate(() => { // read what is handed to the clipboard: a file:// page may not read it back
        window.__copied = null;
        navigator.clipboard.write = async ([item]) => { window.__copied = await (await item.getType('text/plain')).text(); };
      });
      if (where !== 'the page') await view.click('.tab-btn[data-tab="samplers"]'); // the snapshot's button is there
      await view.click('button:visible:has-text("Copy Summary")');
      await expect.poll(() => view.evaluate(() => window.__copied)).not.toBeNull();
      expect((await view.evaluate(() => window.__copied)).split('\n').map((l) => l.split(': ')[0])).toEqual(['Status when saved', ...CARDS]);
    });
  });
}

test('the Columns menu names each column as its header does, without the unit', async ({ page }) => {
  await openDashboard(page);
  await page.click('.tab-btn[data-tab="samplers"]');
  await page.click('button:has-text("Columns")');
  expect(await texts(page, '#colMenu label')).toEqual(WORDS);
});

test('the button that deletes a preset says Delete', async ({ page }) => {
  await openDashboard(page);
  await expect(page.locator('button[onclick="deletePreset()"]')).toHaveText('Delete');
});

// Written by the page of 1.7.0, whose columns were called Mean, P90 and Recv KB/s: the choice is kept by the
// column's key, so it must hide the same columns under their new names.
test('a column choice saved before the names changed still hides the same columns', async ({ page }) => {
  await openDashboard(page);
  await page.evaluate(() => {
    localStorage.setItem('ld_hiddenCols', '{"avg":true,"p90":true,"receivedKBs":true}');
    localStorage.setItem('ld_presets', JSON.stringify({ 'Only the cart': {
      'GET /api/products': false, 'POST /api/cart': true, 'GET /api/checkout': false } }));
  });
  await page.reload();
  await dashboardReady(page);
  await page.click('.tab-btn[data-tab="samplers"]');
  const hidden = await page.evaluate(() => [...document.querySelectorAll('#samplerTable thead th')]
    .filter((t) => getComputedStyle(t).display === 'none').map((t) => t.textContent.trim()));
  expect(hidden).toEqual(['Average (ms)', '90% Line (ms)', 'Received KB/sec']);
  await page.click('button:has-text("Columns")');
  const off = await page.evaluate(() => [...document.querySelectorAll('#colMenu label')]
    .filter((l) => !l.querySelector('input').checked).map((l) => l.textContent.trim()));
  expect(off).toEqual(['Average', '90% Line', 'Received KB/sec']);
  await page.selectOption('#presetSelect', 'Only the cart');
  await expect(page.locator('#samplerFilterList .sampler-pill.checked')).toHaveCount(1);
});
