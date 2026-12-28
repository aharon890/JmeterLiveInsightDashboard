// @ts-check
const { test, expect } = require('./fixtures');
const { openDashboard, dashboardReady, sendToPage, settled } = require('./setup/dashboard');
const { lineStyles, rgb } = require('./setup/charts');
const { runCatchup, loadRun } = require('./setup/run-data');

const pill = (page, name) => page.locator(`#samplerFilterList .sampler-pill:has(.sampler-name[title="${name}"])`);

test.describe('User Interactions', () => {
  test.beforeEach(async ({ page }) => {
    await openDashboard(page);
  });

  // --- Column Visibility ---
  test('toggle column hides cells in table', async ({ page }) => {
    await page.click('.tab-btn[data-tab="samplers"]');
    await page.click('button:has-text("Columns")');
    const checkboxes = page.locator('#colMenu input[type="checkbox"]');
    await checkboxes.first().uncheck();
    const samplesHeader = page.locator('#samplerTable thead th:nth-child(2)');
    await expect(samplesHeader).toBeHidden();
  });

  test('hidden column persists after tab switch', async ({ page }) => {
    await page.click('.tab-btn[data-tab="samplers"]');
    await page.click('button:has-text("Columns")');
    await page.locator('#colMenu input[type="checkbox"]').first().uncheck();
    await page.click('.tab-btn[data-tab="summary"]');
    await page.click('.tab-btn[data-tab="samplers"]');
    await expect(page.locator('#samplerTable thead th:nth-child(2)')).toBeHidden();
  });

  // --- Filter Presets ---
  test('save and load preset', async ({ page }) => {
    await page.click('button:has-text("None")');
    page.on('dialog', async dialog => { await dialog.accept('MyPreset'); });
    await page.click('button:has-text("Save")');
    await page.click('button:has-text("All")');
    await page.selectOption('#presetSelect', 'MyPreset');
    const unchecked = page.locator('.filter-sampler-list .sampler-pill:not(.checked)');
    await expect.poll(() => unchecked.count()).toBeGreaterThanOrEqual(3);
  });

  test('delete preset removes from dropdown', async ({ page }) => {
    page.on('dialog', async dialog => { await dialog.accept('ToDelete'); });
    await page.click('button:has-text("Save")');
    await page.selectOption('#presetSelect', 'ToDelete');
    await page.click('button:has-text("Delete")');
    await expect.poll(() => page.locator('#presetSelect option').allTextContents()).not.toContain('ToDelete');
  });

  // The rebuild restored the deleted name as the selection, which matches no option:
  // selectedIndex -1, an empty box instead of "--".
  test('deleting the selected preset returns the dropdown to "--"', async ({ page }) => {
    page.on('dialog', async dialog => { await dialog.accept('Gone'); });
    await page.click('button:has-text("Save")');
    await page.selectOption('#presetSelect', 'Gone');
    await page.click('button:has-text("Delete")');
    await expect.poll(() => page.locator('#presetSelect').evaluate(s =>
      [s.selectedIndex, s.selectedIndex >= 0 ? s.options[s.selectedIndex].text : null])).toEqual([0, '--']);
  });

  // --- Chart Drag-and-Drop ---
  test('a Timeline card is dragged by its grip alone', async ({ page }) => {
    await page.click('.tab-btn[data-tab="timeline"]');
    await expect(page.locator('#timelineContent .chart-section .drag-grip[draggable="true"]')).toHaveCount(5);
    await expect(page.locator('#timelineContent [draggable="true"]')).toHaveCount(5);
  });

  // docs/Tutorial/03-Timeline-Tab.md "Zoom and pan": "drag inside the chart to pan". The whole card was draggable, so
  // the browser took the drag for the card's after a few pixels (F-341): 446 ms of the 1,870 ms the Summary's chart moved.
  test('a drag inside a zoomed Timeline chart pans it as far as the Summary\'s, and moves no card (F-341)', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.evaluate(() => { window.__drags = 0; document.addEventListener('dragstart', () => { window.__drags++; }, true); });
    /** Zoom the chart, drag 200 px to the left inside it, and say by how much of the drawn part it moved. */
    const pan = async (id) => {
      await page.evaluate((c) => S.charts[c].dispatchAction({ type: 'dataZoom', start: 30, end: 60 }), id);
      const from = () => page.evaluate((c) => S.charts[c].getModel().getComponent('dataZoom', 0).getPercentRange()[0], id);
      const before = await from(), box = await page.locator('#' + id).boundingBox();
      const x = box.x + box.width * 0.7, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 200, y, { steps: 20 });
      await page.mouse.up();
      return (await from()) - before;
    };
    const summary = await pan('summaryRTChart');
    expect(summary, "the Summary's chart moved").toBeGreaterThan(3);
    await page.click('.tab-btn[data-tab="timeline"]');
    await settled(page);
    const timeline = await pan('responseTimeChart');
    expect(Math.abs(timeline - summary), `the Timeline's moved ${timeline.toFixed(2)} %, the Summary's ${summary.toFixed(2)} %`).toBeLessThan(0.5);
    expect(await page.evaluate(() => window.__drags), 'drags of a card').toBe(0);
  });

  // docs/Tutorial/03-Timeline-Tab.md "Drag-and-Drop Reorder": drop to reorder, the chart settles into its
  // new slot, the order is kept across reloads. A card dragged down lands after the one it is dropped on,
  // a card dragged up before it; each chart keeps its lines and is redrawn at its card's width.
  test('dragging a card reorders the Timeline, and the order is kept after a reload', async ({ page }) => {
    const order = () => page.evaluate(() => [...document.querySelectorAll('#timelineContent .chart-section[data-chart-id]')].map((s) => s.dataset.chartId));
    const card = (id) => `#timelineContent .chart-section[data-chart-id="${id}"]`;
    await page.setViewportSize({ width: 1280, height: 2400 }); // every card on screen: a drag does not scroll
    await page.click('.tab-btn[data-tab="timeline"]');
    await settled(page);
    expect(await order()).toEqual(['responseTimeChart', 'throughputChart', 'errorRateChart', 'bytesChart', 'connectLatencyChart']);

    await page.dragAndDrop(`${card('responseTimeChart')} .drag-grip`, card('errorRateChart'));
    await expect.poll(order).toEqual(['throughputChart', 'errorRateChart', 'responseTimeChart', 'bytesChart', 'connectLatencyChart']);
    await page.dragAndDrop(`${card('connectLatencyChart')} .drag-grip`, card('throughputChart'));
    const moved = ['connectLatencyChart', 'throughputChart', 'errorRateChart', 'responseTimeChart', 'bytesChart'];
    await expect.poll(order).toEqual(moved);
    await page.dragAndDrop(`${card('errorRateChart')} .drag-grip`, card('errorRateChart')); // onto itself
    await settled(page);
    expect(await order(), 'a card dropped on itself stays').toEqual(moved);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('ld_chartOrder'))), { message: 'saved' }).toEqual(moved);
    const drawn = () => page.evaluate((ids) => ids.map((id) => {
      const c = S.charts[id], box = document.getElementById(id), cs = getComputedStyle(box);
      const inner = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      return [id, c.getWidth() === inner ? 'at its width' : `${c.getWidth()} px in ${inner}`, c.getOption().series.some((s) => (s.data || []).length > 0)];
    }), moved);
    expect(await drawn(), "each chart at its card's width, with its lines").toEqual(moved.map((id) => [id, 'at its width', true]));

    await page.reload();
    await dashboardReady(page);
    await page.click('.tab-btn[data-tab="timeline"]');
    await settled(page);
    expect(await order(), 'after a reload').toEqual(moved);
    expect(await drawn(), 'drawn after a reload').toEqual(moved.map((id) => [id, 'at its width', true]));
  });

  // --- Hide/Show Children ---
  test('hide children button toggles text', async ({ page }) => {
    await page.click('.tab-btn[data-tab="samplers"]');
    const btn = page.locator('#btnToggleChildren');
    await expect(btn).toHaveText('Hide Children');
    await btn.click();
    await expect(btn).toHaveText('Show Children');
    await btn.click();
    await expect(btn).toHaveText('Hide Children');
  });

  // --- Per-Sampler Detail Expansion ---
  test('clicking sampler row expands detail charts', async ({ page }) => {
    await page.click('.tab-btn[data-tab="samplers"]');
    await page.locator('#samplerTableBody tr.expandable').first().click();
    await expect(page.locator('.detail-row')).toBeVisible();
    await expect(page.locator('.detail-row .detail-chart')).toHaveCount(3);
  });

  test('clicking expanded row collapses it', async ({ page }) => {
    await page.click('.tab-btn[data-tab="samplers"]');
    const row = page.locator('#samplerTableBody tr.expandable').first();
    await row.click();
    await expect(page.locator('.detail-row')).toBeVisible();
    await settled(page); // its charts are built, so collapsing has them to dispose
    await row.click();
    await expect(page.locator('.detail-row')).toHaveCount(0);
  });

  // docs/Tutorial/04-Samplers-Tab.md "Behavior": any number of samplers can be expanded at once, each detail row below
  // its own sampler's row with its 3 mini-charts. The test this replaced ("max 3 expanded enforced") clicked three rows
  // of a three-sampler fixture, so it tested a limit removed in LID's PR #56 and passed with one put back
  // (docs/TODO.md; repaired and shown red by M-LID-SELFTEST-02). Five samplers here, all five expanded.
  test('any number of rows expand at once, each with its own charts', async ({ page }) => {
    const names = ['GET /a', 'GET /b', 'GET /c', 'GET /d', 'GET /e'];
    await loadRun(page, runCatchup({ names }));
    await page.click('.tab-btn[data-tab="samplers"]');
    const rows = page.locator('#samplerTableBody tr.expandable');
    await expect(rows).toHaveCount(names.length);
    for (let i = 0; i < names.length; i++) await rows.nth(i).click();
    await settled(page);
    await expect(page.locator('.detail-row')).toHaveCount(names.length);
    const layout = await page.locator('#samplerTableBody tr').evaluateAll((trs) => trs.map((tr) =>
      (tr.classList.contains('detail-row') ? `detail:${tr.dataset.detailFor}:${tr.querySelectorAll('.detail-chart canvas').length > 0 ? 'drawn' : 'empty'}`
        : tr.dataset.sampler ? `row:${tr.dataset.sampler}` : 'total')));
    expect(layout).toEqual(['total', ...names.flatMap((n) => [`row:${n}`, `detail:${n}:drawn`])]);
    expect(await page.evaluate(() => Object.keys(S.detailCharts).length), 'three charts a row').toBe(3 * names.length);
  });

  // --- Time Display Toggle ---
  test('time display toggle changes button text', async ({ page }) => {
    const btn = page.locator('#timeDisplayBtn');
    expect(await btn.textContent()).toContain('Clock');
    await btn.click();
    expect(await btn.textContent()).toContain('Elapsed');
    await btn.click();
    expect(await btn.textContent()).toContain('Clock');
  });

  // Kept after a reload, and applied: the button and the time axis read Elapsed (docs/Tutorial/06-Filter-Bar.md:
  // "Clock/Elapsed ... saved in localStorage and survive a page reload"). Writing the key alone proved nothing.
  test('time display persists across reload', async ({ page }) => {
    await page.click('#timeDisplayBtn');
    await page.reload();
    await dashboardReady(page);
    await expect(page.locator('#timeDisplayBtn')).toContainText('Elapsed');
    await settled(page);
    const label = await page.evaluate(() => {
      const f = S.charts.summaryRTChart.getOption().xAxis[0].axisLabel.formatter;
      return f(S.testStartTime + 65000);
    });
    expect(label, 'the time axis in elapsed time').toBe('+00:01:05');
  });

  // --- Dark Mode Persistence ---
  test('dark mode persists across reload', async ({ page }) => {
    await page.click('#darkModeIcon');
    await expect(page.locator('body')).toHaveClass(/dark-mode/);
    await page.reload();
    await dashboardReady(page);
    await expect(page.locator('body')).toHaveClass(/dark-mode/);
  });

  // --- Colorblind Persistence ---
  test('colorblind mode persists across reload', async ({ page }) => {
    await page.click('#cbModeIcon');
    await expect(page.locator('body')).toHaveClass(/cb-mode/);
    await page.reload();
    await dashboardReady(page);
    await expect(page.locator('body')).toHaveClass(/cb-mode/);
  });

  // --- Window Size ---
  test('changing window changes active button', async ({ page }) => {
    const btn1m = page.locator('#windowToggle .filter-toggle-btn[data-window="60"]');
    const btnFull = page.locator('#windowToggle .filter-toggle-btn[data-window="0"]');
    await expect(btnFull).toHaveClass(/active/);
    await btn1m.click();
    await expect(btn1m).toHaveClass(/active/);
    await expect(btnFull).not.toHaveClass(/active/);
  });

  // --- Palette Persistence ---
  // Kept after a reload, and applied: Okabe-Ito active and the lines in its colours, in order (orange,
  // sky blue, bluish green: Okabe and Ito's published palette). The orange and the sky blue, 2.3:1 on white, are
  // drawn in darker shades (docs/FEATURES.md, "Palette Selection").
  test('palette persists across reload', async ({ page }) => {
    await page.click('#paletteToggle .filter-toggle-btn[data-palette="okabe-ito"]');
    await page.reload();
    await dashboardReady(page);
    await expect(page.locator('#paletteToggle .filter-toggle-btn[data-palette="okabe-ito"]')).toHaveClass(/active/);
    await expect(page.locator('#paletteToggle .filter-toggle-btn.active')).toHaveCount(1);
    await settled(page);
    const lines = (await lineStyles(page)).summaryRTChart;
    const names = await page.evaluate(() => S.knownSamplers.slice());
    expect(names.map((n) => lines[n] && lines[n].color)).toEqual(['#7a4a00', '#466e82', '#009E73']);
    await expect(pill(page, names[0]).locator('.sampler-color-dot')).toHaveCSS('background-color', rgb('#7a4a00'));
  });

  // The other saved preferences (docs/Tutorial/01-Overview.md "Persistence": dark and colorblind mode, palette,
  // line thickness, sampler colors, Clock/Elapsed, chart order, hidden columns, presets), each kept and applied
  // after a reload. Dark mode, colorblind mode, Clock/Elapsed and palette are above, the chart order with the drag.
  test('line thickness persists across reload', async ({ page }) => {
    await page.click('#lineToggle .filter-toggle-btn[data-thickness="3"]');
    await page.reload();
    await dashboardReady(page);
    await expect(page.locator('#lineToggle .filter-toggle-btn[data-thickness="3"]')).toHaveClass(/active/);
    await expect(page.locator('#lineToggle .filter-toggle-btn.active')).toHaveCount(1);
    await page.click('button:has-text("All")'); // Σ Total drawn too: 1 px thicker (06-Filter-Bar.md)
    await settled(page);
    const lines = (await lineStyles(page)).summaryRTChart;
    const names = await page.evaluate(() => S.knownSamplers.slice());
    expect(names.map((n) => lines[n] && lines[n].width), 'Thick: 3 px').toEqual([3, 3, 3]);
    expect(lines['Σ Total'] && lines['Σ Total'].width, 'Σ Total: 4 px').toBe(4);
  });

  test('a sampler colour persists across reload', async ({ page }) => {
    const name = 'POST /api/cart';
    await pill(page, name).locator('.sampler-color-dot').click();
    await pill(page, name).locator(`.color-swatch[style*="${rgb('#FF00FF')}"]`).click();
    await page.reload();
    await dashboardReady(page);
    await expect(pill(page, name).locator('.sampler-color-dot')).toHaveCSS('background-color', rgb('#FF00FF'));
    await settled(page);
    const lines = (await lineStyles(page)).summaryRTChart;
    expect(lines[name].color).toBe('#FF00FF');
    const others = await page.evaluate((n) => S.knownSamplers.filter((x) => x !== n), name);
    for (const o of others) expect(lines[o].color, `${o} keeps the palette's colour`).not.toBe('#FF00FF');
  });

  test('a hidden column stays hidden after a reload', async ({ page }) => {
    await page.click('.tab-btn[data-tab="samplers"]');
    await page.click('button:has-text("Columns")');
    await page.locator('#colMenu label:has-text("90% Line") input').uncheck();
    await page.reload();
    await dashboardReady(page);
    await page.click('.tab-btn[data-tab="samplers"]');
    const shown = await page.evaluate(() => {
      const heads = [...document.querySelectorAll('#samplerTable thead th')];
      const col = heads.findIndex((t) => t.textContent.trim() === '90% Line (ms)');
      const rows = [...document.querySelectorAll('#samplerTableBody > tr')].filter((r) => r.children.length === heads.length);
      return { col, header: col < 0 ? null : getComputedStyle(heads[col]).display,
        cells: rows.map((r) => getComputedStyle(r.children[col]).display),
        others: heads.filter((t, i) => i !== col && getComputedStyle(t).display === 'none').length };
    });
    expect(shown.col, 'a 90% Line column').toBeGreaterThan(0);
    expect(shown.header, 'the 90% Line header').toBe('none');
    expect(shown.cells.length, 'rows read').toBeGreaterThanOrEqual(4);
    expect([...new Set(shown.cells)], 'every 90% Line cell').toEqual(['none']);
    expect(shown.others, 'no other column hidden').toBe(0);
    await page.click('button:has-text("Columns")');
    await expect(page.locator('#colMenu label:has-text("90% Line") input')).not.toBeChecked();
  });

  test('a preset persists across reload, and still applies its selection', async ({ page }) => {
    page.on('dialog', async (dialog) => { await dialog.accept('Cart hidden'); });
    await pill(page, 'POST /api/cart').locator('.sampler-name').click();
    await expect(pill(page, 'POST /api/cart')).not.toHaveClass(/checked/);
    await page.click('button:has-text("Save")');
    await page.reload();
    await dashboardReady(page);
    expect(await page.locator('#presetSelect option').allTextContents()).toEqual(['--', 'Cart hidden']);
    await expect(pill(page, 'POST /api/cart'), 'the selection itself is not kept (06-Filter-Bar.md)').toHaveClass(/checked/);
    await page.selectOption('#presetSelect', 'Cart hidden');
    await expect(pill(page, 'POST /api/cart')).not.toHaveClass(/checked/);
    await expect(pill(page, 'GET /api/products')).toHaveClass(/checked/);
    await expect(pill(page, 'GET /api/checkout')).toHaveClass(/checked/);
  });

  // Not kept, by the docs (06-Filter-Bar.md): "Metric, window, granularity and the sampler selection go back to
  // their defaults on reload".
  test('metric, window and granularity go back to their defaults on reload', async ({ page }) => {
    await page.click('#metricToggle [data-metric="p99"]');
    await page.click('#windowToggle [data-window="60"]');
    await page.click('#granularityToggle [data-gran="15"]');
    await page.reload();
    await dashboardReady(page);
    await expect(page.locator('#metricToggle .filter-toggle-btn.active')).toHaveAttribute('data-metric', 'p95');
    await expect(page.locator('#windowToggle .filter-toggle-btn.active')).toHaveAttribute('data-window', '0');
    await expect(page.locator('#granularityToggle .filter-toggle-btn.active')).toHaveAttribute('data-gran', '0');
  });

  // --- All/None after test ends ---
  // After the end the charts are final and live updates no longer redraw them, but the filter bar still does:
  // docs/Tutorial/06-Filter-Bar.md "All / None" checks or unchecks every sampler and Σ Total, and an unchecked
  // sampler's line leaves the charts. The test this replaces only saw a canvas, so it passed without a redraw
  // (docs/TODO.md; repaired and shown red by M-LID-SELFTEST-02). The lines are read from the charts' own options.
  test('All/None updates charts after test ends', async ({ page }) => {
    await sendToPage(page, 'event', { type: 'event', event: 'testEnded', data: { endTime: Date.now() } });
    await expect(page.locator('#liveLabel')).toHaveText('ENDED');
    const lines = async () => Object.keys((await lineStyles(page)).summaryRTChart || {}).sort();
    const samplers = ['GET /api/checkout', 'GET /api/products', 'POST /api/cart'];
    expect(await lines(), 'before: every sampler, Σ Total off').toEqual(samplers);
    await page.click('button:has-text("None")');
    await settled(page); // None's redraw runs, instead of being cancelled by All's
    expect(await lines(), 'None: no line').toEqual([]);
    await page.click('button:has-text("All")');
    await settled(page);
    expect(await lines(), 'All: every sampler and Σ Total').toEqual([...samplers, '\u03A3 Total'].sort());
  });
});
