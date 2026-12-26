// @ts-check
const { test, expect } = require('./fixtures');
const fs = require('fs');
const { openDashboard, settled, allowClipboard } = require('./setup/dashboard');
const { runCatchup, loadRun } = require('./setup/run-data');

test.describe('Summary Tab', () => {
  test.beforeEach(async ({ page }) => {
    await openDashboard(page);
  });

  test('metric cards display values @smoke', async ({ page }) => {
    await expect(page.locator('#valSamples')).not.toHaveText('0');
    await expect(page.locator('#valErrorRate')).toContainText('%');
    await expect(page.locator('#valThroughput')).toHaveText(/^\d+\.\d\/sec$/);
  });

  test('error rate card has error styling when errors exist', async ({ page }) => {
    const card = page.locator('#cardErrorRate');
    await expect(card).toHaveClass(/card-error/);
  });

  test('duration card shows formatted time', async ({ page }) => {
    const text = await page.locator('#valDuration').textContent();
    expect(text).toMatch(/\d{2}:\d{2}:\d{2}/);
  });

  test('response time chart renders @smoke', async ({ page }) => {
    const chart = page.locator('#summaryRTChart');
    await expect(chart).toBeVisible();
    // ECharts renders canvas
    const canvas = chart.locator('canvas');
    await expect(canvas.first()).toBeVisible();
  });

  test('average response time card shows ms or s', async ({ page }) => {
    const text = await page.locator('#valAvgRT').textContent();
    expect(text).toMatch(/\d+\s*(ms|s|min)/);
  });

  test('total errors card displays', async ({ page }) => {
    await expect(page.locator('#valTotalErrors')).not.toHaveText('0');
  });

  // The card is the exact overall P95, the Aggregate Report's TOTAL row; Copy Summary
  // called it "Avg P95", which it is not.
  test('Copy Summary labels P95 as the card does', async ({ page, context }) => {
    await allowClipboard(context);
    await page.click('button:has-text("Copy Summary")');
    // set once this click's copy has landed: the clipboard can still hold an earlier test's
    await expect(page.locator('button:has-text("Copied!")')).toBeVisible();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text).toMatch(/^P95: /m);
    expect(text).not.toContain('Avg P95');
  });
});

// Copy Summary (docs/Tutorial/09-Export-Snapshot.md: "an HTML table ... containing the state of the run ... and all
// 8 metric card values", and the same as key-value pairs in plain text): the state, then each card's label and value,
// in the cards' order. The
// values are written out here for each data set, so a copy that took the wrong card, or a card that read
// wrong, both fail.
test.describe('Copy Summary copies the state and the eight cards', () => {
  const DATA = [
    { name: 'data set 1, the fixture', load: (page) => openDashboard(page), caption: 'Smoke Test — Live Dashboard Summary', state: 'Running',
      cards: [['Total Samples', '500'], ['Error Rate', '1.00%'], ['Duration', '00:00:30'], ['Max Threads', '5'],
        ['Average Response Time', '234 ms'], ['P95', '450 ms'], ['Throughput', '16.7/sec'], ['Total Errors', '5']] },
    { name: 'data set 2, a run', load: (page) => loadRun(page, runCatchup()), caption: 'Run Data — Live Dashboard Summary', state: 'Ended',
      cards: [['Total Samples', '3,276'], ['Error Rate', '3.45%'], ['Duration', '00:05:02'], ['Max Threads', '10'],
        ['Average Response Time', '314 ms'], ['P95', '713 ms'], ['Throughput', '10.8/sec'], ['Total Errors', '113']] },
  ];
  for (const ds of DATA) {
    test(`as text and as a table (${ds.name})`, async ({ page, context }) => {
      await allowClipboard(context);
      await ds.load(page);
      const cards = await page.evaluate(() => [...document.querySelectorAll('.summary-cards .summary-card')]
        .map((c) => [c.querySelector('.card-label').textContent, c.querySelector('.card-value').textContent]));
      expect(cards, 'the cards read').toEqual(ds.cards);
      await page.click('button:has-text("Copy Summary")');
      await expect(page.locator('button:has-text("Copied!")')).toBeVisible();
      const copied = await page.evaluate(async () => {
        const [item] = await navigator.clipboard.read();
        const text = await (await item.getType('text/plain')).text();
        const doc = new DOMParser().parseFromString(await (await item.getType('text/html')).text(), 'text/html');
        return { text, caption: doc.querySelector('caption') && doc.querySelector('caption').textContent,
          rows: [...doc.querySelectorAll('tbody tr')].map((r) => [...r.children].map((td) => td.textContent)) };
      });
      const lines = [['Status when saved', ds.state], ...ds.cards];
      // The system clipboard on Windows gives the text with CRLF line ends.
      expect(copied.text.replace(/\r\n/g, '\n'), 'text/plain').toBe(lines.map(([label, value]) => `${label}: ${value}`).join('\n'));
      expect(copied.caption).toBe(ds.caption);
      expect(copied.rows, 'text/html').toEqual(lines);
    });
  }
});

// Save PNG (docs/Tutorial/02-Summary-Tab.md, "PNG export — download icon in the chart toolbox (top-right;
// hover shows 'Save PNG')"): the button in each chart's toolbox, clicked where it is drawn, downloads a PNG
// of that chart at twice its size (the page asks for pixelRatio 2), on the chart card's colour, with the
// chart's lines in it. The PNG's own header gives its size; its pixels are read back in the page.
test.describe('Save PNG', () => {
  const CHARTS = [['summary', 'summaryRTChart'], ['timeline', 'responseTimeChart'], ['timeline', 'throughputChart'],
    ['timeline', 'errorRateChart'], ['timeline', 'bytesChart'], ['timeline', 'connectLatencyChart']];
  // Clicks the chart's toolbox button where the chart drew it (the icon titled "Save PNG") and returns the
  // file, the chart's size and the colour of its first line with data.
  async function save(page, tab, id) {
    await page.click(`.tab-btn[data-tab="${tab}"]`);
    await settled(page);
    await page.locator('#' + id).scrollIntoViewIfNeeded();
    const b = await page.evaluate((cid) => {
      const chart = S.charts[cid];
      const icon = chart.getZr().storage.getDisplayList(true).find((el) => el.__title === 'Save PNG');
      if (!icon) return null;
      const r = icon.getBoundingRect().clone();
      r.applyTransform(icon.getComputedTransform());
      const box = chart.getDom().getBoundingClientRect();
      return { x: box.left + r.x + r.width / 2, y: box.top + r.y + r.height / 2, w: chart.getWidth(), h: chart.getHeight(),
        line: chart.getOption().series.find((s) => s.type === 'line' && (s.data || []).length > 1).itemStyle.color };
    }, id);
    expect(b, `${id}: a Save PNG button in its toolbox`).not.toBeNull();
    await page.mouse.move(b.x, b.y);
    const [download] = await Promise.all([page.waitForEvent('download'), page.mouse.click(b.x, b.y)]);
    const png = fs.readFileSync(await download.path());
    return { ...b, png, name: download.suggestedFilename(), size: [png.readUInt32BE(16), png.readUInt32BE(20)] };
  }
  // Its pixels: the corner's colour, and how many are the line's colour.
  const pixels = (page, png, line) => page.evaluate(async ([data, col]) => {
    const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode();
    const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height;
    const cx = cv.getContext('2d'); cx.drawImage(img, 0, 0);
    const d = cx.getImageData(0, 0, img.width, img.height).data;
    const want = [1, 3, 5].map((i) => parseInt(col.slice(i, i + 2), 16));
    let lineDrawn = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - want[0]) <= 2 && Math.abs(d[i + 1] - want[1]) <= 2 && Math.abs(d[i + 2] - want[2]) <= 2) lineDrawn++;
    return { corner: [d[0], d[1], d[2], d[3]], lineDrawn };
  }, [png.toString('base64'), line]);
  const DATA = [['data set 1, the fixture', (page) => openDashboard(page)], ['data set 2, a run', (page) => loadRun(page, runCatchup())]];

  for (const [ds, load] of DATA) {
    test(`each chart's button downloads a PNG of it (${ds})`, async ({ page }) => {
      await load(page);
      for (const [tab, id] of CHARTS) {
        const f = await save(page, tab, id);
        expect(f.png.subarray(0, 8).toString('hex'), `${id}: a PNG file`).toBe('89504e470d0a1a0a');
        expect(f.name, `${id}: a .png file`).toMatch(/\.png$/);
        // The Summary chart alone, at twice its size; a Timeline chart's image holds at least the chart (C-0188, below).
        if (tab === 'summary') expect(f.size, `${id}: twice the chart's ${f.w} x ${f.h}`).toEqual([2 * f.w, 2 * f.h]);
        else {
          expect(f.size[0], `${id}: at least twice the chart's width, ${f.w}`).toBeGreaterThanOrEqual(2 * f.w);
          expect(f.size[1], `${id}: at least twice the chart's height, ${f.h}`).toBeGreaterThanOrEqual(2 * f.h);
        }
        const px = await pixels(page, f.png, f.line);
        expect(px.corner, `${id}: the Light theme's white`).toEqual([255, 255, 255, 255]);
        expect(px.lineDrawn, `${id}: its line (${f.line}) drawn in the image`).toBeGreaterThan(50);
      }
    });
  }

  // ECharts saves on white unless told otherwise, where the dark theme's light grey total line is 1.2:1.
  test('a chart saved in the dark theme is on the dark card, with the total line in it', async ({ page }) => {
    await loadRun(page, runCatchup());
    await page.click('button[title="Toggle dark mode"]');
    await page.click('.filter-link-btn:has-text("All") >> nth=0');
    for (const [tab, id] of [CHARTS[0], CHARTS[2]]) {
      const px = await pixels(page, (await save(page, tab, id)).png, '#e2e8f0');
      expect(px.corner, `${id}: the dark card, #1e293b`).toEqual([0x1e, 0x29, 0x3b, 255]);
      expect(px.lineDrawn, `${id}: the total line`).toBeGreaterThan(50);
    }
  });

  // Candidate C-0188 (M-LID-DISPLAY-04): the Timeline's charts are connected for the shared zoom, and ECharts
  // then saves every connected chart into one image: Save PNG on any of the five gives all five stacked, with
  // the other charts' toolbox icons. test.fail: this passes, and so goes red, the day each chart saves alone.
  test.fail('a Timeline chart\'s PNG holds that chart alone (C-0188)', async ({ page }) => {
    await openDashboard(page);
    for (const [tab, id] of CHARTS.filter(([t]) => t === 'timeline')) {
      const f = await save(page, tab, id);
      expect(f.size, `${id}: twice the chart's ${f.w} x ${f.h}`).toEqual([2 * f.w, 2 * f.h]);
    }
  });
});
