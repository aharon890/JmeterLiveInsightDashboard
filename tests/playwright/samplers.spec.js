// @ts-check
const { test, expect } = require('./fixtures');
const { openDashboard, sendToPage } = require('./setup/dashboard');
const fs = require('fs');
const path = require('path');
const { runCatchup, loadRun } = require('./setup/run-data');

test.describe('Samplers Tab', () => {
  test.beforeEach(async ({ page }) => {
    await openDashboard(page);
    await page.click('.tab-btn[data-tab="samplers"]');
  });

  test('table renders sampler rows @smoke', async ({ page }) => {
    const rows = page.locator('#samplerTableBody tr');
    // Total row + 3 samplers
    await expect(rows).toHaveCount(4);
  });

  test('sigma total row present @smoke', async ({ page }) => {
    await expect(page.locator('.total-sampler-row')).toBeVisible();
    await expect(page.locator('.total-sampler-row')).toContainText('\u03A3 Total');
  });

  // docs/Tutorial/04-Samplers-Tab.md "Search / Filter": the box filters rows by sampler name, case-insensitive, and
  // clearing it restores every row. The test this replaces checked for text that was there before the search, so it
  // passed on a page whose search did nothing (docs/TODO.md; repaired and shown red on that page by
  // M-LID-SELFTEST-02).
  test('search filters rows', async ({ page }) => {
    const names = () => page.locator('#samplerTableBody tr.expandable .sampler-name-text').allTextContents();
    const all = ['GET /api/checkout', 'GET /api/products', 'POST /api/cart'];
    expect(await names()).toEqual(all);
    await page.fill('#samplerSearch', 'Cart');
    await expect.poll(names, 'case-insensitive: only the cart row').toEqual(['POST /api/cart']);
    await expect(page.locator('.total-sampler-row'), 'Σ Total stays').toHaveCount(1);
    await page.fill('#samplerSearch', 'get /api/');
    await expect.poll(names).toEqual(['GET /api/checkout', 'GET /api/products']);
    await page.fill('#samplerSearch', 'no such sampler');
    await expect.poll(names).toEqual([]);
    await page.fill('#samplerSearch', '');
    await expect.poll(names, 'cleared: every row again').toEqual(all);
  });

  test('a header click sorts the rows, and the sorted column shows its direction', async ({ page }) => {
    const sampler = page.locator('#samplerTable thead th', { hasText: 'Sampler' });
    const samples = page.locator('#samplerTable thead th', { hasText: /^# Samples$/ });
    const counts = async () => (await page.locator('#samplerTableBody tr.expandable td:nth-child(2)').allTextContents())
      .map((t) => Number(t.replace(/,/g, '')));
    await expect(sampler, 'by name, ascending, on load').toHaveClass(/sorted-asc/);

    await samples.click();
    await expect(samples).toHaveClass(/sorted-asc/);
    await expect(sampler).not.toHaveClass(/sorted-/);
    const asc = await counts();
    expect(asc).toEqual([...asc].sort((a, b) => a - b));

    await samples.click();
    await expect(samples).toHaveClass(/sorted-desc/);
    expect(await counts()).toEqual([...asc].reverse());
  });

  // Each row's badge is its own sampler's SLA status, and stays with the row when the table is sorted or searched.
  // The test this replaces counted the badges on data with no SLA results, where every row said OK (docs/TODO.md;
  // repaired and shown red by M-LID-SELFTEST-02). The statuses arrive while the tab is closed; the test below has it open.
  test('SLA badges display per row', async ({ page }) => {
    const catchup = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'catchup-basic.json'), 'utf8'));
    catchup.slaStatus = { 'GET /api/products': { p95: 'PASS', errorRate: 'PASS' }, 'POST /api/cart': { p95: 'FAIL', errorRate: 'PASS' },
      'GET /api/checkout': { p95: 'PASS', errorRate: 'WARN' } };
    await page.click('.tab-btn[data-tab="summary"]');
    await page.evaluate(async (c) => {
      await fetch('/test/send-catchup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) });
    }, catchup);
    await page.waitForFunction(() => S.slaStatus['POST /api/cart'] && S.slaStatus['POST /api/cart'].p95 === 'FAIL');
    await page.click('.tab-btn[data-tab="samplers"]');
    const badgeOf = async () => Object.fromEntries(await page.locator('#samplerTableBody tr.expandable').evaluateAll((rows) =>
      rows.map((r) => [r.dataset.sampler, r.querySelector('.sla-badge-mini').textContent])));
    const expected = { 'GET /api/products': 'PASS', 'POST /api/cart': 'FAIL', 'GET /api/checkout': 'WARN' };
    expect(await badgeOf()).toEqual(expected);
    await page.locator('#samplerTable thead th', { hasText: /^# Samples$/ }).click();
    expect(await badgeOf(), 'sorted: each badge with its own row').toEqual(expected);
    await page.fill('#samplerSearch', 'checkout');
    await expect.poll(badgeOf, 'searched: the one row keeps its badge').toEqual({ 'GET /api/checkout': 'WARN' });
  });

  // With the tab open, each message was drawn before its statuses were taken: after a reconnect no row had a badge,
  // and from then on each row showed the status of the update before, the last one of the run included (F-110).
  test('with the tab open, each row shows the SLA status that came with its numbers', async ({ page }) => {
    const statuses = (products, cart, checkout) => ({ 'GET /api/products': { p95: products }, 'POST /api/cart': { p95: cart },
      'GET /api/checkout': { p95: checkout } });
    const badges = () => page.locator('#samplerTableBody tr.expandable').evaluateAll((rows) =>
      Object.fromEntries(rows.map((r) => [r.dataset.sampler, r.querySelector('.sla-badge-mini')?.textContent ?? 'no badge'])));
    const shown = (products, cart, checkout) => ({ 'GET /api/products': products, 'POST /api/cart': cart, 'GET /api/checkout': checkout });
    const catchup = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'catchup-basic.json'), 'utf8'));
    await sendToPage(page, 'catchup', { ...catchup, slaStatus: statuses('PASS', 'FAIL', 'WARN') });
    expect(await badges(), 'a catch-up').toEqual(shown('PASS', 'FAIL', 'WARN'));

    const update = (slaStatus) => sendToPage(page, 'bucket', { type: 'bucket', testRunning: true, samplerStats: catchup.samplerStats, slaStatus });
    await update(statuses('FAIL', 'PASS', 'WARN'));
    expect(await badges(), 'an update').toEqual(shown('FAIL', 'PASS', 'WARN'));
    await update(statuses('WARN', 'PASS', 'FAIL'));
    await sendToPage(page, 'event', { event: 'testEnded', data: { endTime: Date.now() } });
    expect(await badges(), 'the run ended').toEqual(shown('WARN', 'PASS', 'FAIL'));
  });

  test('color dots visible per row', async ({ page }) => {
    const dots = page.locator('#samplerTableBody .sampler-name-cell span[style*="border-radius"]');
    const count = await dots.count();
    expect(count).toBeGreaterThanOrEqual(3);
  });

  test('row click expands detail charts', async ({ page }) => {
    const firstRow = page.locator('#samplerTableBody tr.expandable').first();
    await firstRow.click();
    const detailRow = page.locator('.detail-row');
    await expect(detailRow).toBeVisible();
    const charts = detailRow.locator('.detail-chart canvas');
    await expect.poll(() => charts.count()).toBeGreaterThanOrEqual(3);
  });

  test('CSV export button present', async ({ page }) => {
    await expect(page.locator('#tab-samplers button:has-text("Export CSV")')).toBeVisible();
  });

  test('column visibility gear button present', async ({ page }) => {
    await expect(page.locator('button:has-text("Columns")')).toBeVisible();
  });

  test('hide children button present', async ({ page }) => {
    await expect(page.locator('#btnToggleChildren')).toBeVisible();
  });
});

// Cells follow JMeter's Aggregate Report: whole milliseconds under the "(ms)" headers and
// KB/s to two decimals. The short card format printed 1077 ms as "1.1 s" in a column headed
// (ms), and one decimal turned 0.08 and 0.09 KB/s into the same "0.1".
test.describe('Samplers table precision', () => {
  test('"(ms)" columns print whole milliseconds and KB/s keeps two decimals', async ({ page }) => {
    await loadRun(page, runCatchup());
    await page.click('.tab-btn[data-tab="samplers"]');
    const table = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('#samplerTable thead th')].map(t => t.textContent.trim());
      const rows = {};
      document.querySelectorAll('#samplerTableBody > tr').forEach(r => {
        rows[r.dataset.sampler || 'TOTAL'] = Object.fromEntries(heads.map((h, i) => [h, r.children[i].textContent.trim()]));
      });
      return rows;
    });
    expect(table['POST /checkout']).toMatchObject({ 'Average (ms)': '618', '95% Line (ms)': '1,077', '99% Line (ms)': '1,256',
      'Max (ms)': '1,350', 'Received KB/sec': '0.08', 'Sent KB/sec': '0.77' });
    expect(table['GET /search']).toMatchObject({ 'Max (ms)': '1,048', 'Received KB/sec': '0.09' });
    expect(table['POST /token']).toMatchObject({ 'Sent KB/sec': '0.38' });
    expect(table['TOTAL']).toMatchObject({ '99% Line (ms)': '1,030', 'Max (ms)': '1,350', 'Received KB/sec': '0.54', 'Sent KB/sec': '2.01' });
  });

  test('the CSV export keeps two decimals of KB/s too', async ({ page }) => {
    await loadRun(page, runCatchup());
    await page.click('.tab-btn[data-tab="samplers"]');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#tab-samplers button:has-text("Export CSV")'),
    ]);
    const csv = fs.readFileSync(await download.path(), 'utf8').split('\n');
    const checkout = csv.find(l => l.startsWith('"POST /checkout"'));
    expect(checkout).toContain('"0.08","0.77"');
  });
});

// The table as JMeter's Aggregate Report has it: a Median after the mean, and throughput per second, per minute below
// one a second, per hour below one a minute. Always per second, a sampler that ran 57 times an hour read "0.0/s", as
// if it never ran. The texts are JMeter's own for these rates (tests/js-unit/data/jmeter-rates.json has them and 300
// more); the medians are the run's.
test.describe("Median and throughput as JMeter's Aggregate Report has them", () => {
  const RATES = { 'GET /search': 0.01593499, 'POST /checkout': 13.5947, 'POST /token': 0.7713074 };
  const run = () => {
    const r = runCatchup();
    for (const [n, v] of Object.entries(RATES)) {
      r.samplerStats[n].throughput = v;
      r.recentBuckets.forEach((b) => { b.samplers[n].throughput = v; });
    }
    r.cumulativeStats.overallThroughput = 50;
    return r;
  };
  const table = (p) => p.evaluate(() => {
    const heads = [...document.querySelectorAll('#samplerTable thead th')].map((t) => t.textContent.trim());
    const at = (r, h) => r.children[heads.indexOf(h)]?.textContent.trim();
    return { heads, rows: [...document.querySelectorAll('#samplerTableBody > tr')].map((r) =>
      [r.querySelector('.sampler-name-text').textContent, at(r, 'Median (ms)'), at(r, 'Throughput')]) };
  });
  const csv = async (p) => {
    const [download] = await Promise.all([p.waitForEvent('download'), p.click('#tab-samplers button:has-text("Export CSV")')]);
    return fs.readFileSync(await download.path(), 'utf8').split('\n').map((l) => l.slice(1, -1).split('","'));
  };
  /** The words of a chart's tooltip in the middle of the run. */
  const tooltip = (p, id) => p.evaluate(async (i) => {
    const c = echarts.getInstanceByDom(document.getElementById(i));
    c.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: c.getOption().series[0].data.length >> 1 });
    await new Promise((done) => setTimeout(done, 100));
    return [...c.getDom().querySelectorAll('div')].find((d) => d.style.zIndex === '9999999').innerText.replace(/\s+/g, ' ');
  }, id);
  async function open(page, where, testInfo) {
    await loadRun(page, run());
    if (where === 'the page') return page;
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Export Snapshot")')]);
    const file = path.join(__dirname, 'tmp', `aggregate-w${testInfo.workerIndex}.html`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await download.saveAs(file);
    const view = await page.context().newPage();
    await view.goto('file://' + file);
    return view;
  }

  for (const where of ['the page', 'the exported snapshot']) {
    test(`the table of ${where}, sorted by either`, async ({ page }, testInfo) => {
      const view = await open(page, where, testInfo);
      await view.click('.tab-btn[data-tab="samplers"]');
      const t = await table(view);
      expect(t.heads).toEqual(['Sampler', '# Samples', 'Errors', 'Error %', 'Average (ms)', 'Median (ms)', '90% Line (ms)', '95% Line (ms)',
        '99% Line (ms)', 'Min (ms)', 'Max (ms)', 'Throughput', 'Received KB/sec', 'Sent KB/sec']);
      expect(t.rows).toEqual([['\u03A3 Total', '258', '50.0/sec'], ['GET /search', '398', '57.4/hour'],
        ['POST /checkout', '592', '13.6/sec'], ['POST /token', '352', '46.3/min']]);
      // By the rate, not by the text: 57.4/hour is the slowest. Which way the first click goes differs between the two.
      const sorted = async (header) => {
        await view.locator('#samplerTable thead th', { hasText: header }).click();
        const names = (await table(view)).rows.slice(1).map((r) => r[0]);
        return names[0] === 'POST /checkout' ? names.reverse() : names;
      };
      expect(await sorted('Throughput')).toEqual(['GET /search', 'POST /token', 'POST /checkout']);
      expect(await sorted('Median (ms)')).toEqual(['POST /token', 'GET /search', 'POST /checkout']);
    });

    test(`the CSV of ${where}: the median, and throughput per second as the Aggregate Report saves it`, async ({ page }, testInfo) => {
      const view = await open(page, where, testInfo);
      await view.click('.tab-btn[data-tab="samplers"]');
      const [heads, ...rows] = await csv(view);
      expect(heads.slice(4, 7)).toEqual(['Average (ms)', 'Median (ms)', '90% Line (ms)']);
      expect(rows.map((r) => [r[0], r[heads.indexOf('Median (ms)')], r[heads.indexOf('Throughput')]])).toEqual([
        ['GET /search', '398', '.01593'], ['POST /checkout', '592', '13.59470'], ['POST /token', '352', '.77131']]);
    });

    test(`the Throughput card and chart of ${where}`, async ({ page }, testInfo) => {
      const view = await open(page, where, testInfo);
      await expect(view.locator('.summary-card:has(.card-label:text-is("Throughput")) .card-value')).toHaveText('50.0/sec');
      await view.click('.tab-btn[data-tab="timeline"]');
      await expect(view.locator('#throughputChart canvas').first()).toBeVisible();
      const tip = await tooltip(view, 'throughputChart');
      expect(tip).toContain('GET /search 57.4/hour');
      expect(tip).toContain('POST /checkout 13.6/sec');
      expect(tip).toContain('POST /token 46.3/min');
      expect(tip).toMatch(/Active Threads 10$/);
    });
  }

  test("a sampler's own small Throughput chart", async ({ page }) => {
    await loadRun(page, run());
    await page.click('.tab-btn[data-tab="samplers"]');
    await page.click('#samplerTableBody tr[data-sampler="POST /token"]');
    const chart = page.locator('.detail-chart[id^="detail-tp-"]');
    await expect(chart.locator('canvas').first()).toBeVisible();
    const id = await chart.getAttribute('id');
    expect(await tooltip(page, id)).toContain('46.3/min');
  });

  test('the Columns menu hides and shows the Median', async ({ page }) => {
    await loadRun(page, run());
    await page.click('.tab-btn[data-tab="samplers"]');
    const shown = () => page.evaluate(() => {
      const col = [...document.querySelectorAll('#samplerTable thead th')].findIndex((t) => t.textContent.trim() === 'Median (ms)');
      return [...document.querySelectorAll('#samplerTable tr')].map((r) => getComputedStyle(r.children[col]).display !== 'none');
    });
    await page.click('button:has-text("Columns")');
    await page.locator('#colMenu label:has-text("Median") input').uncheck();
    expect(await shown()).toEqual([false, false, false, false, false]);
    await page.locator('#colMenu label:has-text("Median") input').check();
    expect(await shown()).toEqual([true, true, true, true, true]);
  });
});

// A mean prints as JMeter's Aggregate Report prints it, truncated to whole milliseconds
// ((long) mean; the Summariser's "Avg:" too). Rounded, about half of all rows read 1 ms
// above JMeter's: 618.9 showed "619" and the run's 314.95 showed "315".
test.describe('Average truncates as the Aggregate Report does', () => {
  // Average cells by row; the snapshot's rows carry no data-sampler, so match the name cell
  const means = (p) => p.evaluate(() => {
    const heads = [...document.querySelectorAll('#samplerTable thead th')].map(t => t.textContent.trim());
    const col = heads.indexOf('Average (ms)');
    const rows = {};
    document.querySelectorAll('#samplerTableBody > tr').forEach(r => {
      if (r.children.length !== heads.length) return;
      const name = r.classList.contains('total-sampler-row') ? 'TOTAL' : r.children[0].textContent;
      if (name === 'TOTAL' || name.includes('POST /checkout')) rows[name === 'TOTAL' ? name : 'POST /checkout'] = r.children[col].textContent.trim();
    });
    return rows;
  });
  const avgCard = (p) => p.locator('.summary-card:has(.card-label:text-is("Average Response Time")) .card-value');
  const csvLine = async (p, sampler) => {
    const [download] = await Promise.all([
      p.waitForEvent('download'),
      p.click('#tab-samplers button:has-text("Export CSV")'),
    ]);
    return fs.readFileSync(await download.path(), 'utf8').split('\n').find(l => l.startsWith(`"${sampler}"`));
  };
  const run = () => {
    const r = runCatchup();
    r.samplerStats['POST /checkout'].avgResponseTime = 618.9;   // the run's mean is 314.95
    return r;
  };

  test('in the live table, the card and the CSV', async ({ page }) => {
    await loadRun(page, run());
    await expect(avgCard(page)).toHaveText('314 ms');
    await page.click('.tab-btn[data-tab="samplers"]');
    expect(await means(page)).toEqual({ 'POST /checkout': '618', TOTAL: '314' });
    expect(await csvLine(page, 'POST /checkout')).toContain('"9.19","618","592","875"');
  });

  test('and in the exported snapshot', async ({ page }, testInfo) => {
    await loadRun(page, run());
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('button:has-text("Export Snapshot")'),
    ]);
    const file = path.join(__dirname, 'tmp', `mean-w${testInfo.workerIndex}.html`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await download.saveAs(file);
    const view = await page.context().newPage();
    await view.goto('file://' + file);
    await expect(avgCard(view)).toHaveText('314 ms');
    await view.click('.tab-btn[data-tab="samplers"]');
    expect(await means(view)).toEqual({ 'POST /checkout': '618', TOTAL: '314' });
    expect(await csvLine(view, 'POST /checkout')).toContain('"9.19","618","592","875"');
  });
});

// The statistics and the list of samplers are read one after the other while samples come in, so a new sampler can be in
// the statistics of one update and in the list of the next. Its row is shown at once, with the first colour until it has
// its own; the colour once stopped the whole update with an error.
test.describe('A sampler that is in the statistics before it is in the list', () => {
  const row = (page, name) => page.locator('#samplerTableBody tr:not(.total-sampler-row)', { hasText: name });
  const colour = (page, name) => row(page, name).locator('.sampler-name-cell > span[style*="background"]').evaluate((e) => getComputedStyle(e).backgroundColor);
  const early = () => { const run = runCatchup({ minutes: 1 }), all = run.knownSamplers; run.knownSamplers = all.slice(0, -1); return { run, late: all[all.length - 1] }; };

  test('has its row, and the rest of the update arrives', async ({ page }) => {
    const { run, late } = early();
    await loadRun(page, run);
    await page.click('.tab-btn[data-tab="samplers"]');
    await expect(row(page, late)).toBeVisible();
    expect(await colour(page, late)).toBe(await colour(page, run.knownSamplers[0]));
    await expect(page.locator('#samplerTableBody tr:not(.total-sampler-row)')).toHaveCount(run.knownSamplers.length + 1);
  });

  test('and in the exported snapshot', async ({ page }, testInfo) => {
    const { run, late } = early();
    await loadRun(page, run);
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Export Snapshot")')]);
    const file = testInfo.outputPath('early.html');
    await download.saveAs(file);
    const view = await page.context().newPage();
    await view.goto('file://' + file);
    await view.click('.tab-btn[data-tab="samplers"]');
    await expect(row(view, late)).toBeVisible();
    expect(await colour(view, late)).toBe(await colour(view, run.knownSamplers[0]));
  });
});
