// @ts-check
const { test, expect } = require('./fixtures');
const fs = require('fs');
const { openDashboard, sendToPage } = require('./setup/dashboard');
const { runCatchup } = require('./setup/run-data');

test.describe('Errors Tab', () => {
  test.beforeEach(async ({ page }) => {
    await openDashboard(page);
    await page.click('.tab-btn[data-tab="errors"]');
  });

  test('error breakdown pie chart container visible @smoke', async ({ page }) => {
    const chart = page.locator('#errorPieChart');
    await expect(chart).toBeVisible();
  });

  test('error breakdown bar chart container visible', async ({ page }) => {
    const chart = page.locator('#errorBarChart');
    await expect(chart).toBeVisible();
  });

  test('error table shows records @smoke', async ({ page }) => {
    const rows = page.locator('#errorTableBody tr');
    const count = await rows.count();
    expect(count).toBeGreaterThanOrEqual(1);
  });

  test('error code badges visible', async ({ page }) => {
    const badges = page.locator('.error-code-badge');
    const count = await badges.count();
    expect(count).toBeGreaterThanOrEqual(1);
  });

  test('error count displayed in tab label', async ({ page }) => {
    const tabCount = page.locator('#errorTabCount');
    await expect(tabCount).toContainText('(');
  });

  test('CSV export button on error table', async ({ page }) => {
    const buttons = page.locator('button:has-text("Export CSV")');
    const count = await buttons.count();
    expect(count).toBeGreaterThanOrEqual(1);
  });
});

// Export CSV of the errors (docs/Tutorial/05-Errors-Tab.md "CSV Export"): live-errors_<timestamp>.csv, the five
// columns Time, Sampler, Code, Message and URL, every record the page holds (the server keeps up to 100; the
// table shows 50), quoted, in UTF-8. Written out here from the records themselves: the time as ISO 8601 in UTC,
// the order the server sent (newest first), the message whole (the table cuts it at 60), a missing field empty,
// an inner quote doubled, a comma and a line break kept inside the quotes.
test.describe('Errors CSV', () => {
  const q = (v) => '"' + String(v).replace(/"/g, '""') + '"';
  const line = (e) => [new Date(e.timestamp).toISOString(), e.sampler || '', e.responseCode || '', e.responseMessage || '', e.requestUrl || '']
    .map(q).join(',');
  async function exportErrors(page) {
    await page.click('.tab-btn[data-tab="errors"]');
    const before = new Date().toISOString().slice(0, 19);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#tab-errors button:has-text("Export CSV")')]);
    const after = new Date().toISOString().slice(0, 19);
    return { name: download.suggestedFilename(), text: fs.readFileSync(await download.path(), 'utf8'), before, after };
  }
  function expectFile(f, records) {
    const m = /^live-errors_(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)\.csv$/.exec(f.name);
    expect(m, `the file name ${f.name}`).not.toBeNull();
    const stamp = `${m[1]}:${m[2]}:${m[3]}`;
    expect(stamp >= f.before && stamp <= f.after, `its time ${stamp}, UTC, between ${f.before} and ${f.after}`).toBe(true);
    expect(f.text).toBe(['"Time","Sampler","Code","Message","URL"', ...records.map(line)].join('\n'));
  }

  test('the fixture\'s records (data set 1)', async ({ page }) => {
    await openDashboard(page);
    const records = require('./fixtures/catchup-basic.json').recentErrors;
    expect(records.length).toBeGreaterThanOrEqual(2);
    expectFile(await exportErrors(page), records);
  });

  test('100 records with every edge, all exported (data set 2)', async ({ page }) => {
    await openDashboard(page);
    const t0 = Date.UTC(2026, 11, 21, 9, 30, 0, 123);
    const odd = [
      { sampler: 'POST /a,b', responseCode: '500', responseMessage: 'He said "no", then left', requestUrl: 'http://x.test/a?b=1,2' },
      { sampler: 'GET "quoted"', responseCode: '', responseMessage: 'two\nlines', requestUrl: '' },
      { sampler: 'GET /long', responseCode: '503', responseMessage: 'x'.repeat(59) + 'END-OF-SIXTY and on past the table\'s cut' },
      { sampler: 'Ünïcode — ok', responseCode: 'Non HTTP response code: java.net.SocketTimeoutException',
        responseMessage: 'Non HTTP response message: Read timed out' },
      { sampler: 'JSR223 Sampler', responseMessage: '=1+1' },
    ];
    const records = [];
    for (let i = 0; i < 100; i++) {
      const base = odd[i] || { sampler: `GET /item/${i}`, responseCode: String(400 + (i % 5)), responseMessage: `Error ${i}`, requestUrl: `http://x.test/item/${i}` };
      records.push({ timestamp: t0 - i * 1500, ...base }); // newest first, as the server sends them
    }
    const c = runCatchup({ running: true, endedAgoMs: 0 });
    c.recentErrors = records;
    c.errorSummary = { byCode: { 500: 100 }, bySampler: { 'GET /item/9': 100 } };
    c.cumulativeStats.totalErrors = 250;
    await sendToPage(page, 'catchup', c);
    await expect(page.locator('#errorTableBody tr'), 'the table shows 50').toHaveCount(50);
    expectFile(await exportErrors(page), records);
  });
});
