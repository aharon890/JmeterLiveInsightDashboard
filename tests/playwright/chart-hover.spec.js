// @ts-check
/**
 * What a hover on a chart says, read from the box on the screen (docs/FEATURES.md, "Hover tooltips -- exact values at any
 * data point"; docs/Tutorial/03-Timeline-Tab.md, "All 5 Timeline charts follow"): each chart of the Timeline names the
 * moment pointed at, where the first request in the list has no sample too (F-749), and a turn of the wheel with the
 * mouse at rest leaves the box on the moment it was on (F-723), on the page and in an exported snapshot.
 */
const { test, expect } = require('./fixtures');
const { openDashboard, settled, openSnapshot } = require('./setup/dashboard');
const { runCatchup, loadRun } = require('./setup/run-data');

const TIMELINE = ['responseTimeChart', 'throughputChart', 'errorRateChart', 'bytesChart', 'connectLatencyChart'];
const NAMES = ['Log in', 'Browse', 'Pay'];
/** Users who log in once and then work; no two moments have the same response times. */
function run() {
  const catchup = runCatchup({ names: NAMES, minutes: 2 });
  catchup.recentBuckets.forEach((b, i) => {
    if (i) delete b.samplers['Log in'];
    Object.values(b.samplers).forEach((s, k) => { s.p95 = 100 + i + 300 * k; s.receivedBytesPerSec = 1000; });
  });
  return catchup;
}

/** The text of the box each chart shows now; '' where it shows none. */
const boxes = (view, ids = TIMELINE) => view.evaluate((all) => all.map((id) => {
  const box = [...document.getElementById(id).querySelectorAll('div')].find((d) => d.style.zIndex === '9999999');
  const style = box && getComputedStyle(box);
  return style && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0' ? box.innerText.replace(/\s+/g, ' ').trim() : '';
}), ids);
/** Puts the mouse on a chart, at the moment of its nth point, and says how the page writes that moment. */
async function pointAt(view, id, n) {
  await view.locator('#' + id).scrollIntoViewIfNeeded();
  const at = await view.evaluate(([i, k]) => {
    const chart = echarts.getInstanceByDom(document.getElementById(i)), t = chart.getOption().series[1].data[k][0], r = chart.getDom().getBoundingClientRect();
    return { x: r.left + 8 + chart.convertToPixel({ xAxisIndex: 0 }, t), y: r.top + r.height / 2, time: (typeof fT === 'function' ? fT : fmtTime)(t) };
  }, [id, n]);
  await view.mouse.move(at.x - 30, at.y);
  await view.mouse.move(at.x, at.y);
  return at.time;
}

test.describe('Chart hover', () => {
  test.beforeEach(async ({ page }) => {
    await openDashboard(page);
    await loadRun(page, run());
    await page.click('.tab-btn[data-tab="timeline"]');
    await settled(page);
  });

  test('every Timeline chart names the moment pointed at, where the first request has no sample too (F-749)', async ({ page }) => {
    for (const from of ['responseTimeChart', 'throughputChart']) {
      for (const n of [10, 31, 47]) {
        const time = await pointAt(page, from, n);
        await expect.poll(async () => (await boxes(page)).filter((b) => b.includes(time) && b.includes('Browse') && b.includes('Pay')).length,
          { message: `${from}, point ${n}: charts that name ${time} with both requests` }).toBe(5);
      }
    }
  });

  for (const where of ['the page', 'an exported snapshot']) {
    test(`the wheel with the mouse at rest leaves the box on its moment, on ${where} (F-723)`, async ({ page }, testInfo) => {
      const view = where === 'the page' ? page : await openSnapshot(page, testInfo, 'hover');
      const shown = where === 'the page' ? TIMELINE : ['responseTimeChart'];
      if (view !== page) { await view.click('.tab-btn[data-tab="timeline"]'); await settled(view); }
      const time = await pointAt(view, 'responseTimeChart', 31);
      await expect.poll(async () => (await boxes(view, shown)).every((b) => b.includes(time))).toBe(true);
      const before = await boxes(view, shown);
      expect(before[0]).toContain('Browse');
      for (let turn = 0; turn < 3; turn++) { await view.mouse.wheel(0, -120); await settled(view); }
      expect(await view.evaluate(() => echarts.getInstanceByDom(document.getElementById('responseTimeChart')).getModel().getComponent('dataZoom', 0).getPercentRange()[0]), 'the wheel zoomed').toBeGreaterThan(1);
      await view.waitForTimeout(300); // ECharts opens a box again in a timer of its own; the wrong one came then and stayed
      expect(await boxes(view, shown), 'the box after the wheel').toEqual(before);
    });
  }

  test('a drag of a zoomed chart goes through without an error, and the box is back when the button is let go (F-723)', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await pointAt(page, 'responseTimeChart', 31);
    for (let turn = 0; turn < 3; turn++) { await page.mouse.wheel(0, -120); await settled(page); }
    const chart = await page.locator('#responseTimeChart').boundingBox();
    const start = () => page.evaluate(() => echarts.getInstanceByDom(document.getElementById('responseTimeChart')).getModel().getComponent('dataZoom', 0).getPercentRange()[0]);
    const before = await start(), y = chart.y + chart.height / 2;
    await page.mouse.move(chart.x + chart.width * 0.5, y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) { await page.mouse.move(chart.x + chart.width * 0.5 + i * 8, y); await page.waitForTimeout(40); }
    await page.mouse.up();
    await settled(page);
    expect(await start(), 'the drag moved the part shown').toBeLessThan(before);
    await expect.poll(async () => (await boxes(page)).filter(Boolean).length, { message: 'charts with a box after the drag' }).toBe(5);
    expect(errors).toEqual([]);
  });

  test('a zoom with the mouse on no chart opens no box (F-723)', async ({ page }) => {
    await pointAt(page, 'responseTimeChart', 31);
    await expect.poll(async () => (await boxes(page))[0]).not.toBe('');
    await page.mouse.move(5, 5);
    await expect.poll(() => boxes(page)).toEqual(['', '', '', '', '']);
    await page.evaluate(() => S.charts.throughputChart.dispatchAction({ type: 'dataZoom', start: 20, end: 60 }));
    await page.waitForTimeout(300);
    expect(await boxes(page)).toEqual(['', '', '', '', '']);
  });
});
