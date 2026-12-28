// @ts-check
const { test, expect } = require('./fixtures');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { AxeBuilder } = require('@axe-core/playwright');
const { openDashboard, sendToPage, settled } = require('./setup/dashboard');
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

// Export CSV of the errors (docs/Tutorial/05-Errors-Tab.md "CSV Export"): live-errors_<timestamp>.csv, the six
// columns Time, Sampler, Response Code, Response Message, Failure Message and URL, every record the page holds (the server keeps up to 100; the
// table shows 50), quoted, in UTF-8. Written out here from the records themselves: the time as ISO 8601 in UTC,
// the order the server sent (newest first), the message whole (the table cuts it at 60), a missing field empty,
// an inner quote doubled, a comma and a line break kept inside the quotes.
test.describe('Errors CSV', () => {
  const q = (v) => '"' + String(v).replace(/"/g, '""') + '"';
  const line = (e) => [new Date(e.timestamp).toISOString(), e.sampler || '', e.responseCode || '', e.responseMessage || '', e.failureMessage || '', e.requestUrl || '']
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
    expect(f.text).toBe(['"Time","Sampler","Response Code","Response Message","Failure Message","URL"', ...records.map(line)].join('\n'));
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
      { sampler: 'POST /order', responseCode: '200', responseMessage: 'OK', failureMessage: 'Test failed: text expected to contain /"paid", or/' },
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

// What the page says about its own Errors tab: the help at "Recent Errors", and the names in the chart
// "Errors by Response Code", which are JMeter's texts for the types of error and can be whole sentences.
// Both are in the exported snapshot too, whose table shows more rows than the page's.
test.describe('Errors Tab: the help at Recent Errors and the names of the error types', () => {
  const LONG = 'Test failed: text expected to contain /the order <b id="made-by-a-type">number</b> & the total of the basket, in the currency of the shop/';
  const TYPES = { '503/Service Unavailable': 4, [LONG]: 3, 'No response code': 1 };
  // The commonest errors of a load test, as JMeter names them, and what the labels and the legend call them
  const refused = 'Connect to shop.test:443 [shop.test/10.0.0.7] failed: Connection refused';
  const noAnswer = (exception, message) => `Non HTTP response code: ${exception}/Non HTTP response message: ${message}`;
  const COMMON = [
    [noAnswer('java.net.SocketTimeoutException', 'Read timed out'), 'SocketTimeout/Read timed out'],
    [noAnswer('java.net.SocketTimeoutException', 'connect timed out'), 'SocketTimeou...ect timed out'],
    [noAnswer('java.net.ConnectException', 'Connection refused'), 'Connect/Connection refused'],
    [noAnswer('org.apache.http.conn.HttpHostConnectException', refused), 'HttpHostConn...ction refused'],
    [noAnswer('java.net.UnknownHostException', 'shop.test'), 'UnknownHost/shop.test'],
    ['Test failed: text expected to contain /PAID/', 'text expecte...ontain /PAID/'],
    ['Test failed: text expected to contain /SHIPPED/', 'text expecte...ain /SHIPPED/'],
    ["Value in json path '$.id' expected to be '7', but found 'null'", "'$.id' expec... found 'null'"],
    ["Value in json path '$.total' expected to be '7', but found 'null'", "'$.total' ex... found 'null'"],
    ['Test failed: code expected to equal /200/', 'code expected to equal /200/'],
    // cut by the server: its end is no end, so the label keeps the beginning
    [`Value in json path '$.items' expected to be '[]', but found '${'[{"sku":"A-0-0"},'.repeat(20)}`.substring(0, 197) + '...', "'$.items' expected to be ..."],
    ['first line\nsecond line', 'first line second line'],
    ['500/Internal Server Error', '500/Internal Server Error'],
    ['\u{1F600}'.repeat(40), '\u{1F600}'.repeat(12) + '...' + '\u{1F600}'.repeat(13)], // whole characters
    ['Non HTTP response code: ', 'Non HTTP response code: '],
  ];

  function catchup(types = TYPES) {
    const c = runCatchup({ running: true, endedAgoMs: 0 });
    c.recentErrors = Array.from({ length: 100 }, (_, i) => ({ timestamp: Date.UTC(2026, 11, 21, 9, 30, 0) - i * 1000, sampler: `GET /item/${i}`,
      responseCode: '503', responseMessage: 'Service Unavailable', requestUrl: '' }));
    c.errorSummary = { byCode: types, bySampler: { 'GET /item/9': 8 } };
    c.cumulativeStats.totalErrors = 8;
    return c;
  }
  async function openPage(page, testInfo, types) {
    await openDashboard(page);
    await sendToPage(page, 'catchup', catchup(types));
    await page.click('.tab-btn[data-tab="errors"]');
    await settled(page);
  }
  /** The exported snapshot of this page, opened from disk on its Errors tab. */
  async function openSnapshot(page, testInfo, types) {
    await openPage(page, testInfo, types);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Export Snapshot")')]);
    const file = testInfo.outputPath('snapshot.html');
    await download.saveAs(file);
    await page.goto(pathToFileURL(file).href);
    await page.click('.tab-btn[data-tab="errors"]');
    await settled(page);
  }
  const VIEWS = [
    { name: 'the page', open: openPage, rows: 50 },
    { name: 'the exported snapshot', open: openSnapshot, rows: 100 },
  ];
  /** The pie as it is drawn: its slices, and each one's tooltip, legend entry and label. */
  const pieOf = (page) => page.evaluate(() => {
    const el = document.getElementById('errorPieChart'); const chart = echarts.getInstanceByDom(el); const o = chart.getOption();
    const data = o.series[0].data;
    const tips = data.map((d, i) => {
      chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: i });
      const tip = [...el.querySelectorAll('div')].find((e) => /z-index:\s*9999999/.test(e.getAttribute('style') || ''));
      return { text: tip.textContent, inside: tip.offsetWidth <= el.clientWidth, elements: tip.querySelectorAll('*').length };
    });
    return { slices: Object.fromEntries(data.map((d) => [d.name, d.value])), tips,
      legend: data.map((d) => o.legend[0].formatter ? o.legend[0].formatter(d.name) : d.name),
      labels: data.map((d) => typeof o.series[0].label.formatter === 'function' ? o.series[0].label.formatter({ name: d.name }) : d.name) };
  });
  const helpOf = (page) => page.getByRole('button', { name: 'About this table' });
  const textFor = (rows) => `The table shows up to ${rows} results. Failed steps inside a transaction are listed too, so it can have more rows than Total Errors.`;

  for (const view of VIEWS) {
    test(`${view.name}: the help names the rows the table shows; pointer, keyboard, screen reader`, async ({ page }, testInfo) => {
      await view.open(page, testInfo);
      await expect(page.locator('#errorTableBody tr'), 'the most rows the table shows').toHaveCount(view.rows);
      const help = helpOf(page); const tip = page.getByRole('tooltip');
      await expect(help).toHaveAccessibleDescription(textFor(view.rows));
      await expect(tip).toBeHidden();

      await help.hover();
      await expect(tip).toHaveText(textFor(view.rows));
      await page.locator('#tab-errors button:has-text("Export CSV")').click({ trial: true }); // the open help does not cover it
      await help.hover();
      const glyph = await help.boundingBox(); const text = await tip.boundingBox();
      for (let y = glyph.y + glyph.height / 2; y < text.y + 4; y += 2) { // straight down, slowly
        await page.mouse.move(glyph.x + glyph.width / 2, y);
        expect(await tip.isVisible(), `open with the pointer at ${y}`).toBe(true);
      }
      await tip.hover();
      await expect(tip, 'it stays while the pointer is on it').toBeVisible();
      await page.mouse.move(5, 5);
      await expect(tip).toBeHidden();

      // Tab stops: the help comes right before the table's own Export CSV
      await page.locator('#tab-errors button:has-text("Export CSV")').focus();
      await page.keyboard.press('Shift+Tab');
      await expect(help).toBeFocused();
      await expect(tip).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(tip).toBeHidden();
    });

    for (const theme of ['light', 'dark']) {
      test(`${view.name}: the open help is readable in the ${theme} theme and inside a phone's window, after a tap`, async ({ browser, baseURL }, testInfo) => {
        const context = await browser.newContext({ baseURL, hasTouch: true, acceptDownloads: true });
        await context.addInitScript((dark) => { try { localStorage.setItem('ld_darkMode', dark); } catch (e) { /* a file page may have none */ } }, String(theme === 'dark'));
        const page = await context.newPage();
        await view.open(page, testInfo);
        await page.setViewportSize({ width: 390, height: 844 });
        expect(await page.evaluate(() => document.body.classList.contains('dark-mode'))).toBe(theme === 'dark');
        await helpOf(page).tap();
        const tip = page.getByRole('tooltip');
        await expect(tip).toBeVisible();
        const box = await tip.boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(390);
        const axe = await new AxeBuilder({ page }).include('.help-tip').analyze();
        expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
        expect(axe.passes.map((p) => p.id), 'the contrast was judged').toContain('color-contrast');
        await page.locator('#errorTableBody').tap();
        await expect(tip, 'a tap elsewhere closes it').toBeHidden();
        await context.close();
      });
    }

    test(`${view.name}: the chart names every type, a long one cut in the legend and whole, as text, in the tooltip`, async ({ page }, testInfo) => {
      await view.open(page, testInfo);
      const seen = await pieOf(page);
      expect(seen.slices).toEqual(TYPES);
      expect(seen.legend).toEqual(['503/Service Unavailable', 'text expecte... of the shop/', 'No response code']);
      expect(seen.labels).toEqual(seen.legend);
      expect(seen.tips.map((t) => t.text)).toEqual(['503/Service Unavailable: 4 (50%)', `${LONG}: 3 (37.5%)`, 'No response code: 1 (12.5%)']);
      expect(seen.tips.map((t) => t.inside), 'no tooltip is wider than the chart').toEqual([true, true, true]);
      expect(await page.locator('#made-by-a-type').count(), 'markup in a message is text').toBe(0);
    });

    test(`${view.name}: the labels and the legend tell the commonest errors apart`, async ({ page }, testInfo) => {
      await view.open(page, testInfo, Object.fromEntries(COMMON.map(([type], i) => [type, i + 1])));
      const seen = await pieOf(page);
      expect(Object.keys(seen.slices), 'a slice keeps JMeter\'s name').toEqual(COMMON.map(([type]) => type));
      expect(seen.legend).toEqual(COMMON.map(([, label]) => label));
      expect(seen.labels).toEqual(seen.legend);
      expect(new Set(seen.legend).size, 'no two are the same').toBe(COMMON.length);
      expect(Math.max(...seen.legend.map((l) => [...l].length)), 'longer ones ECharts cuts itself, at the end').toBeLessThanOrEqual(28);
    });

    test(`${view.name}: the tooltip shows a type's name as it is, whatever characters it has`, async ({ page }, testInfo) => {
      const names = ['regexp "^[0-9]+$", found "x1"', 'price $& up', 'was $<b>12</b>', "cost $' and $` and $1", 'plain {b} {c}'];
      await view.open(page, testInfo, Object.fromEntries(names.map((name) => [name, 1])));
      const { tips } = await pieOf(page);
      expect(tips.map((t) => t.text)).toEqual(names.map((name) => `${name}: 1 (20%)`));
      expect(tips.map((t) => t.elements), 'text only').toEqual(names.map(() => 0));
    });
  }
});
