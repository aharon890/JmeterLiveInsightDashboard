// @ts-check
/**
 * The filter bar with many samplers (docs/FEATURES.md, "Sampler Filter Pills"): the list keeps to a few rows with a
 * scroll bar of its own and a "Show all (N)" link, as Grafana's legend does, so the cards and charts stay on the
 * first screen. With 300 samplers it was 1,906 px high at 1280x720 and the cards started 2,065 px down. The snapshot
 * has the same bar.
 */
const { test, expect } = require('./fixtures');
const { openDashboard, sendToPage, settled, countShortTimers } = require('./setup/dashboard');
const { runCatchup, manySamplersCatchup, loadRun, MANY_NAMES } = require('./setup/run-data');

const SIZES = [[1280, 720], [1920, 1080], [390, 844]];
const ROWS = 3;
const list = (page) => page.locator('.filter-sampler-list');
const more = (page) => page.locator('#samplerListMore');
/** The list as it is drawn: how many rows are in view and in all, whether it scrolls, where the cards start. */
const bar = (page) => page.evaluate(() => {
  const l = document.querySelector('.filter-sampler-list'), box = l.getBoundingClientRect();
  const tops = [...l.querySelectorAll('.sampler-pill')].map((p) => p.getBoundingClientRect());
  const row = (r) => Math.round(r.top);
  return { rows: new Set(tops.map(row)).size, inView: new Set(tops.filter((r) => r.top >= box.top - 1 && r.bottom <= box.bottom + 1).map(row)).size,
    scrolls: l.scrollHeight > l.clientHeight + 1 && getComputedStyle(l).overflowY === 'auto', bar: Math.round(document.querySelector('.filter-bar').getBoundingClientRect().height),
    cards: Math.round(document.querySelector('.summary-cards').getBoundingClientRect().top + scrollY) };
});
/** Exported at a computer's size, where the button is in reach, and opened at `size`. */
async function snapshotOf(page, testInfo, size = page.viewportSize()) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Export Snapshot")')]);
  const file = testInfo.outputPath('snapshot.html');
  await download.saveAs(file);
  const snap = await page.context().newPage();
  await snap.setViewportSize(size);
  await snap.goto('file://' + file);
  return snap;
}

/** Names of one width, and how many of them fill exactly the first `rows` rows: found by the page's own wrapping of 40. */
const names = (n) => Array.from({ length: n }, (_, i) => `sampler-${String(i + 1).padStart(3, '0')}`);
async function fills(page, rows) {
  await loadRun(page, runCatchup({ names: names(40), minutes: 1 }));
  return page.evaluate((k) => {
    const tops = [...document.querySelectorAll('.filter-sampler-list .sampler-pill:not(.total-pill)')].map((p) => Math.round(p.getBoundingClientRect().top));
    const inRows = [...new Set(tops)].sort((a, b) => a - b).slice(0, k);
    return tops.filter((t) => inRows.includes(t)).length;
  }, rows);
}

for (const where of ['the page', 'the snapshot']) for (const [width, height] of SIZES) {
  test(`${where}, 300 samplers at ${width}x${height}: ${ROWS} rows that scroll, the cards on the first screen, and all of them on request`, async ({ page }, testInfo) => {
    if (where === 'the page') await page.setViewportSize({ width, height });
    await loadRun(page, manySamplersCatchup());
    const p = where === 'the page' ? page : await snapshotOf(page, testInfo, { width, height });
    const folded = await bar(p);
    expect(folded.inView, 'rows in view').toBe(ROWS);
    expect(folded.scrolls, 'a scroll bar of its own').toBe(true);
    expect(folded.cards, 'the cards start on the first screen').toBeLessThan(height);
    await expect(more(p)).toHaveText('Show all (300)');
    await expect(more(p)).toHaveAttribute('aria-expanded', 'false');

    await more(p).click();
    const open = await bar(p);
    expect(open.inView, 'every row in view').toBe(open.rows);
    expect(open.scrolls).toBe(false);
    await expect(more(p)).toHaveText('Show fewer');
    await expect(more(p)).toHaveAttribute('aria-expanded', 'true');
    await more(p).click();
    expect(await bar(p), 'as it was').toEqual(folded);
  });
}

test('4 samplers: the bar as it always was, with no link', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openDashboard(page);
  const b = await bar(page);
  expect(b.rows).toBe(1);
  expect(b.scrolls).toBe(false);
  await expect(more(page)).toBeHidden();
  await expect(list(page)).not.toHaveAttribute('tabindex', /.*/);
  await list(page).evaluate((l) => { l.style.maxHeight = 'none'; l.style.overflow = 'visible'; });
  expect((await bar(page)).bar, 'as high as without the limit').toBe(b.bar);
});

test(`the edge: ${ROWS} rows show whole and without a link; one row more scrolls, from a sampler that arrives or a window made narrower`, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const full = await fills(page, ROWS);
  expect(full).toBeGreaterThan(10);

  await loadRun(page, runCatchup({ names: names(full), minutes: 1 }));
  expect(await bar(page)).toMatchObject({ rows: ROWS, inView: ROWS, scrolls: false });
  await expect(more(page)).toBeHidden();

  // One sampler more.
  await sendToPage(page, 'catchup', runCatchup({ names: names(full + 1), minutes: 1 }));
  expect(await bar(page)).toMatchObject({ rows: ROWS + 1, inView: ROWS, scrolls: true });
  await expect(more(page)).toHaveText(`Show all (${full + 1})`);
  // A wider window takes the row back, and a narrow one adds some.
  await page.setViewportSize({ width: 1600, height: 720 });
  await expect(more(page)).toBeHidden();
  await page.setViewportSize({ width: 900, height: 720 });
  await expect(more(page)).toBeVisible();
});

/**
 * A page in a new browser whose own setting "Minimum font size" is `size`: Firefox and Chromium take it at their start, and
 * Playwright's WebKit has no such setting.
 */
async function withMinimumFont({ playwright, browserName, baseURL }, size, run) {
  const browser = await playwright[browserName].launch(browserName === 'firefox'
    ? { firefoxUserPrefs: { 'font.minimum-size.x-western': size } } : { args: [`--blink-settings=minimumFontSize=${size}`] });
  try {
    const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 720 } });
    await context.addInitScript(countShortTimers);
    await run(await context.newPage());
  } finally { await browser.close(); }
}

// Text drawn larger makes each row higher than the list's height was made for. Three rows, and at 32 px two rows, were cut
// off then with nothing to say so: the link came only with a fourth row (F-826).
for (const [size, rows] of [[16, 3], [32, 2]]) {
  test(`a minimum font size of ${size} px set in the browser: ${rows} rows are cut, so the link is there and opens them, on the page and in the snapshot @smoke`, async ({ playwright, browserName, baseURL }, testInfo) => {
    test.skip(browserName === 'webkit', "Playwright cannot set WebKit's minimum font size");
    test.slow(); // it starts a browser of its own
    await withMinimumFont({ playwright, browserName, baseURL }, size, async (page) => {
      const n = await fills(page, rows);
      await loadRun(page, runCatchup({ names: names(n), minutes: 1 }));
      const holds = async (p, where) => {
        const folded = await bar(p);
        expect(folded.rows, `${where}: rows in all`).toBe(rows);
        expect(folded.inView, `${where}: rows seen whole`).toBeLessThan(rows);
        await expect(more(p), where).toHaveText(`Show all (${n})`);
        await expect(more(p), where).toBeVisible();
        await expect(list(p), `${where}: a stop for the Tab key`).toHaveAttribute('tabindex', '0');
        await more(p).click();
        expect(await bar(p), `${where}, opened`).toMatchObject({ rows, inView: rows, scrolls: false });
        // Measured again while it is open, the list still has its way back.
        await p.evaluate(() => window.dispatchEvent(new Event('resize')));
        await expect(more(p), where).toHaveText('Show fewer');
        await expect(more(p), where).toBeVisible();
        await more(p).click();
        expect(await bar(p), `${where}: as it was`).toEqual(folded);
      };
      await holds(page, 'the page');
      await holds(await snapshotOf(page, testInfo), 'the snapshot');
    });
  });
}

// A browser draws a border at least one dot of the screen thick, so zoomed out it is thicker for the page: at 67 % three rows
// need 3 px more. The closed list has room for that, or it would cut the third row and show a link for a few px.
// WebKit is given a screen of 0.67 dots a px instead: its zoom enlarges small text too, which is the minimum font size's case.
test.describe('zoomed out', () => {
  test.use({ deviceScaleFactor: async ({ browserName }, use) => { await use(browserName === 'webkit' ? 0.67 : 1); } });
  test(`the page at 67 %: ${ROWS} rows show whole and without a link`, async ({ page, browserName }) => {
    await page.setViewportSize({ width: 860, height: 720 });
    if (browserName !== 'webkit') await page.addInitScript(() => addEventListener('DOMContentLoaded', () => { document.documentElement.style.zoom = '0.67'; }));
    const n = await fills(page, ROWS);
    await loadRun(page, runCatchup({ names: names(n), minutes: 1 }));
    expect(await list(page).evaluate((l) => parseFloat(getComputedStyle(l.querySelector('.sampler-pill')).borderTopWidth)), 'the thicker border').toBeGreaterThan(1.3);
    expect(await bar(page)).toMatchObject({ rows: ROWS, inView: ROWS, scrolls: false });
    await expect(more(page)).toBeHidden();
  });
});

test('a sampler far down the list can be scrolled to and ticked, and the list stays where it was scrolled', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await loadRun(page, manySamplersCatchup());
  const last = page.locator('.sampler-pill').last();
  await last.scrollIntoViewIfNeeded();
  await last.locator('.sampler-name').click();
  await expect(last).not.toHaveClass(/checked/);
  const middle = page.locator('.sampler-pill').nth(200);
  await middle.scrollIntoViewIfNeeded();
  const at = await list(page).evaluate((l) => l.scrollTop);
  expect(at).toBeGreaterThan(100);
  await middle.locator('.sampler-name').click();
  await expect(middle).not.toHaveClass(/checked/);
  await settled(page);
  expect(await list(page).evaluate((l) => l.scrollTop), 'after a click').toBe(at);
  // The list is built anew by None, by a palette and by a new sampler: it keeps its place then too.
  await page.click('button:has-text("None")');
  expect(await list(page).evaluate((l) => l.scrollTop), 'after None').toBe(at);
  await sendToPage(page, 'catchup', runCatchup({ names: [...MANY_NAMES, 'one more'], minutes: 1 }));
  await expect(more(page)).toHaveText('Show all (301)');
  expect(await list(page).evaluate((l) => l.scrollTop), 'after a new sampler').toBe(at);
  // And once opened, it stays open.
  await more(page).click();
  await page.click('button:has-text("All") >> nth=0');
  await expect(more(page)).toHaveText('Show fewer');
});

// The bar is measured again each time something could change its rows. Folded for a moment to do so, the page got shorter
// and Safari's engine moved the reader up, to where the short page ended (Chromium and Firefox did not).
for (const where of ['the page', 'the snapshot']) {
  test(`${where}: with every sampler shown, the page stays where the reader scrolled it to @smoke`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await loadRun(page, manySamplersCatchup());
    const p = where === 'the page' ? page : await snapshotOf(page, testInfo);
    await more(p).click();
    // The last sampler at the window's lower edge: further down than the page with the short list goes.
    const down = await p.evaluate(() => {
      const last = [...document.querySelectorAll('.sampler-pill')].pop();
      window.scrollTo(0, Math.round(last.getBoundingClientRect().bottom + scrollY));
      return scrollY;
    });
    expect(down).toBeGreaterThan(1000);
    const stays = async (after) => expect(await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(scrollY))))), after).toBe(down);
    await p.evaluate(() => window.dispatchEvent(new Event('resize')));
    await stays('after a resize');
    await expect(more(p)).toHaveText('Show fewer');
    if (where === 'the page') {
      await sendToPage(page, 'catchup', runCatchup({ names: [...MANY_NAMES, 'one more'], minutes: 1 }));
      await expect(page.locator('.sampler-pill .sampler-name[title="one more"]')).toHaveCount(1);
      await stays('after a new sampler');
    }
  });
}

test('the keyboard reaches the list, scrolls it, and opens it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await loadRun(page, manySamplersCatchup());
  await list(page).focus();
  await expect(list(page)).toBeFocused();
  await expect(list(page)).toHaveAttribute('aria-label', 'Samplers');
  await page.keyboard.press('End');
  await expect.poll(() => list(page).evaluate((l) => l.scrollTop)).toBeGreaterThan(100);
  await more(page).focus();
  await page.keyboard.press('Enter');
  await expect(more(page)).toHaveText('Show fewer');
  await expect(list(page), 'nothing to scroll: no stop for the Tab key').not.toHaveAttribute('tabindex', /.*/);
});

test('the colour picker of a sampler at the right edge stays inside the window', async ({ page }) => {
  for (const [width, height] of [[1280, 720], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await loadRun(page, manySamplersCatchup());
    // The pill in view whose dot is furthest to the right.
    const name = await page.evaluate(() => [...document.querySelectorAll('.sampler-pill:not(.total-pill)')].slice(0, 12)
      .sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left)[0].dataset.samplerName);
    await page.evaluate((n) => [...document.querySelectorAll('.sampler-pill')].find((p) => p.dataset.samplerName === n).querySelector('.sampler-color-dot').click(), name);
    const box = await page.locator('.color-picker-popup.open').boundingBox();
    expect(box.x, `${width}: its left edge`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${width}: its right edge`).toBeLessThanOrEqual(width);
  }
});

for (const where of ['the page', 'the snapshot']) {
  test(`${where}: the colour picker opens whole over the scrolling list, stays under its dot, and closes when the dot scrolls away`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await loadRun(page, manySamplersCatchup());
    const p = where === 'the page' ? page : await snapshotOf(page, testInfo);
    const pill = p.locator('.sampler-pill:has(.sampler-name[title="GET /api/resource-040"])');
    await pill.scrollIntoViewIfNeeded();
    const dot = pill.locator('.sampler-color-dot'), popup = p.locator('.color-picker-popup.open');
    await dot.click();
    await expect(popup).toHaveCount(1);
    // Its four corners and its middle are its own on the screen: nothing cuts it off or covers it.
    const whole = () => popup.evaluate((e) => {
      const r = e.getBoundingClientRect(), own = (x, y) => { const t = document.elementFromPoint(x, y); return !!t && e.contains(t); };
      return [own(r.left + 3, r.top + 3), own(r.right - 3, r.top + 3), own(r.left + 3, r.bottom - 3), own(r.right - 3, r.bottom - 3), own((r.left + r.right) / 2, (r.top + r.bottom) / 2)];
    });
    const below = async () => { const [d, b] = [await dot.boundingBox(), await popup.boundingBox()]; return [Math.round(b.x - d.x), Math.round(b.y - d.y)]; };
    expect(await whole()).toEqual([true, true, true, true, true]);
    const place = await below();
    expect(place[1], 'under its dot').toBeGreaterThan(5);
    expect(place[1]).toBeLessThan(30);
    await p.mouse.move(640, 600);
    await p.mouse.wheel(0, 40); // the page scrolls: the popup goes with its dot
    await expect.poll(() => p.evaluate(() => scrollY)).toBe(40);
    expect(await below()).toEqual(place);
    await list(p).evaluate((l) => { l.scrollTop = 0; });
    await expect(popup).toHaveCount(0);
    // And it still picks.
    await pill.scrollIntoViewIfNeeded();
    await dot.click();
    await popup.locator('.color-swatch[style*="rgb(255, 0, 255)"]').click();
    await expect(dot).toHaveCSS('background-color', 'rgb(255, 0, 255)');
  });
}
