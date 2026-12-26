// @ts-check
const { test, expect } = require('./fixtures');
const { openDashboard } = require('./setup/dashboard');

test.describe('Filter Controls', () => {
  test.beforeEach(async ({ page }) => {
    await openDashboard(page);
  });

  test('3 color palettes available', async ({ page }) => {
    const btns = page.locator('#paletteToggle .filter-toggle-btn');
    await expect(btns).toHaveCount(3);
  });

  test('palette toggle switches active', async ({ page }) => {
    const okabe = page.locator('#paletteToggle .filter-toggle-btn[data-palette="okabe-ito"]');
    await okabe.click();
    await expect(okabe).toHaveClass(/active/);
  });

  test('line thickness toggle works', async ({ page }) => {
    const thin = page.locator('#lineToggle .filter-toggle-btn[data-thickness="1"]');
    await thin.click();
    await expect(thin).toHaveClass(/active/);
  });

  test('metric toggle switches', async ({ page }) => {
    const p99 = page.locator('#metricToggle .filter-toggle-btn[data-metric="p99"]');
    await p99.click();
    await expect(p99).toHaveClass(/active/);
  });

  test('window size toggle works', async ({ page }) => {
    const full = page.locator('#windowToggle .filter-toggle-btn[data-window="0"]');
    await full.click();
    await expect(full).toHaveClass(/active/);
  });

  // docs/Tutorial/06-Filter-Bar.md: the Σ Total pill first and off by default, then one pill a sampler (in the order
  // of the catch-up's knownSamplers), each checked unless a hide pattern matches it. The test this replaces expected
  // 3 or more pills where there are 4, so it passed with a pill missing (docs/TODO.md; repaired and shown red by
  // M-LID-SELFTEST-02).
  test('sampler filter pills rendered @smoke', async ({ page }) => {
    const pills = page.locator('.filter-sampler-list .sampler-pill');
    await expect(pills.locator('.sampler-name')).toHaveText(['\u03A3 Total', 'GET /api/products', 'POST /api/cart', 'GET /api/checkout']);
    expect(await pills.evaluateAll((ps) => ps.map((p) => p.classList.contains('checked'))), 'checked').toEqual([false, true, true, true]);
  });

  test('Select All checks all samplers', async ({ page }) => {
    await page.click('button:has-text("None")');
    await page.click('button:has-text("All")');
    const checked = page.locator('.filter-sampler-list .checked');
    await expect.poll(() => checked.count()).toBeGreaterThanOrEqual(3);
  });

  test('None unchecks all samplers', async ({ page }) => {
    await page.click('button:has-text("None")');
    const unchecked = page.locator('.filter-sampler-list [data-sampler-name]:not(.checked)');
    await expect.poll(() => unchecked.count()).toBeGreaterThanOrEqual(3);
  });

  test('time display toggle exists', async ({ page }) => {
    await expect(page.locator('#timeDisplayBtn')).toBeVisible();
  });

  test('preset controls visible', async ({ page }) => {
    await expect(page.locator('#presetSelect')).toBeVisible();
  });
});

// The colour picker (docs/Tutorial/06-Filter-Bar.md, "Per-Sampler Color Override"): a sampler's dot opens
// it; the colour picked becomes that sampler's on every chart line, its Samplers-table square and its
// Errors-by-Sampler bar, at once on the dot and after the redraw on the charts, and on no other sampler.
// Run on the fixture (whose samplers have errors, so the bar chart has bars) and on a run of other names.
test.describe('Colour picker', () => {
  const { lineStyles, seriesOf, rgb } = require('./setup/charts');
  const { settled } = require('./setup/dashboard');
  const { runCatchup, loadRun } = require('./setup/run-data');
  const DATA = [
    { name: 'data set 1, the fixture', load: (page) => openDashboard(page), sampler: 'POST /api/cart', bar: true },
    { name: 'data set 2, a run', load: (page) => loadRun(page, runCatchup()), sampler: 'POST /checkout', bar: false },
  ];
  const TIMELINE = ['responseTimeChart', 'throughputChart', 'errorRateChart', 'bytesChart', 'connectLatencyChart'];
  const pill = (page, name) => page.locator(`#samplerFilterList .sampler-pill:has(.sampler-name[title="${name}"])`);
  // Every line of the sampler on the Summary chart and the five Timeline charts, with its colour.
  async function colours(page, sampler) {
    await page.click('.tab-btn[data-tab="timeline"]');
    await settled(page);
    const charts = await lineStyles(page);
    await page.click('.tab-btn[data-tab="summary"]');
    const out = {};
    for (const id of ['summaryRTChart', ...TIMELINE]) for (const [n, s] of seriesOf(charts, id, sampler)) out[`${id} ${n}`] = s.color;
    return out;
  }

  for (const ds of DATA) {
    test(`a picked colour is the sampler's on every chart, its square and its bar (${ds.name})`, async ({ page }) => {
      await ds.load(page);
      const names = await page.evaluate(() => S.knownSamplers.slice());
      const before = {};
      for (const n of names) before[n] = await colours(page, n);
      expect(Object.keys(before[ds.sampler]).length, 'the sampler has a line on the Summary and every Timeline chart')
        .toBeGreaterThanOrEqual(6);

      // The popup: one, on this pill, 8 columns, every palette colour once, the sampler's own marked: the palette's as
      // published, which the light theme may draw in a darker shade (docs/FEATURES.md, "Palette Selection").
      await pill(page, ds.sampler).locator('.sampler-color-dot').click();
      const popup = pill(page, ds.sampler).locator('.color-picker-popup');
      await expect(popup).toHaveClass(/open/);
      await expect(page.locator('.color-picker-popup.open')).toHaveCount(1);
      const present = Object.values(before[ds.sampler])[0];
      const published = await page.evaluate((n) => PALETTES.default[S.knownSamplers.indexOf(n)], ds.sampler);
      const grid = await popup.evaluate((p) => ({
        columns: getComputedStyle(p).gridTemplateColumns.split(' ').length,
        swatches: [...p.querySelectorAll('.color-swatch')].map((s) => s.style.background),
        selected: [...p.querySelectorAll('.color-swatch.selected')].map((s) => s.style.background),
        custom: p.querySelector('input[type="color"]').value,
        palettes: Object.values(PALETTES).flat(),
      }));
      expect(grid.columns, 'an 8-column grid').toBe(8);
      expect(new Set(grid.swatches).size, 'each colour once').toBe(grid.swatches.length);
      for (const c of grid.palettes) expect(grid.swatches, `palette colour ${c} offered`).toContain(rgb(c));
      expect(grid.selected, "the sampler's colour marked").toEqual([rgb(published)]);
      expect(grid.custom.toLowerCase(), 'Custom... holds the present colour').toBe(present.toLowerCase());

      // A swatch: the dot at once, the popup closed, every line of this sampler after the redraw, no other.
      await popup.locator(`.color-swatch[style*="${rgb('#FF00FF')}"]`).click();
      await expect(pill(page, ds.sampler).locator('.sampler-color-dot')).toHaveCSS('background-color', rgb('#FF00FF'));
      await expect(popup).not.toHaveClass(/open/);
      await settled(page);
      const after = await colours(page, ds.sampler);
      for (const k of Object.keys(before[ds.sampler])) expect(after[k], k).toBe('#FF00FF');
      for (const n of names.filter((x) => x !== ds.sampler)) expect(await colours(page, n), `${n} keeps its colours`).toEqual(before[n]);

      // Its square in the Samplers table, and its bar in Errors by Sampler.
      await page.click('.tab-btn[data-tab="samplers"]');
      await expect(page.locator(`#samplerTableBody tr[data-sampler="${ds.sampler}"] td:first-child span[style*="border-radius"]`).first())
        .toHaveCSS('background-color', rgb('#FF00FF'));
      if (ds.bar) {
        await page.click('.tab-btn[data-tab="errors"]');
        await settled(page);
        const bar = await page.evaluate((n) => {
          const o = S.charts.errorBarChart.getOption();
          const i = o.xAxis[0].data.indexOf(n);
          return i < 0 ? null : o.series[0].data[i].itemStyle.color;
        }, ds.sampler);
        expect(bar, 'its Errors by Sampler bar').toBe('#FF00FF');
      }
      await page.click('.tab-btn[data-tab="summary"]');

      // Custom...: the same as a swatch.
      await pill(page, ds.sampler).locator('.sampler-color-dot').click();
      await popup.locator('input[type="color"]').fill('#123456');
      await expect(pill(page, ds.sampler).locator('.sampler-color-dot')).toHaveCSS('background-color', rgb('#123456'));
      await settled(page);
      const custom = await colours(page, ds.sampler);
      for (const k of Object.keys(before[ds.sampler])) expect(custom[k], `${k} after Custom...`).toBe('#123456');
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('ld_colors'))), 'saved').toEqual({ [ds.sampler]: '#123456' });
    });
  }

  test('a click outside closes it, and the Σ Total dot opens none', async ({ page }) => {
    await openDashboard(page);
    await pill(page, 'GET /api/products').locator('.sampler-color-dot').click();
    await expect(page.locator('.color-picker-popup.open')).toHaveCount(1);
    await page.click('#testName');
    await expect(page.locator('.color-picker-popup.open')).toHaveCount(0);
    await pill(page, 'Σ Total').locator('.sampler-color-dot').click();
    await expect(page.locator('.color-picker-popup')).toHaveCount(1); // the first pill's, closed
    await expect(page.locator('.color-picker-popup.open')).toHaveCount(0);
  });
});
