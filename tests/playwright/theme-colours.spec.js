// @ts-check
/**
 * The colours of the charts and of the filter bar in both themes, on the page and in the snapshot
 * (docs/FEATURES.md, "Palette Selection", "Sampler Filter Pills" and "Dark Mode").
 *
 * The bars are WCAG 2.1's: 3:1 for a line against the card it is drawn on (1.4.11) and 4.5:1 for a name (1.4.3),
 * worked out here by WCAG's formula from the colours the browser reports, never from the page's own tables. Which
 * shade stands for which colour, and the rules the shades keep, are in tests/js-unit/shades.test.js.
 */
const { test, expect } = require('./fixtures');
const { settled } = require('./setup/dashboard');
const { runCatchup, manySamplersCatchup, loadRun } = require('./setup/run-data');

/** One sampler for each colour of the longest palette. */
const TWENTY = Array.from({ length: 20 }, (_, i) => `sampler ${String(i + 1).padStart(2, '0')}`);
const TOTAL = 'Σ Total';
const PALETTES = [['Default', 1], ['Okabe-Ito', 2], ['High Contrast', 3]];
const CHART_TABS = ['summary', 'timeline', 'errors'];

const channels = (c) => (c[0] === '#' ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : c.match(/\d+/g).slice(0, 3).map(Number));
const hex = (c) => '#' + channels(c).map((v) => v.toString(16).padStart(2, '0')).join('');
const luminance = (c) => { const [r, g, b] = channels(c).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

/** Every colour the charts of the open tab draw with, by "chart / series" (a bar by its sampler), and their cards' colour. */
const chartColours = (page) => page.evaluate(() => {
  const out = {};
  for (const el of document.querySelectorAll('.tab-pane.active .chart-container')) {
    const o = echarts.getInstanceByDom(el).getOption();
    const card = getComputedStyle(el.closest('.chart-section')).backgroundColor;
    for (const s of o.series) {
      if (s.type === 'line') out[`${el.id} / ${s.name}`] = { colour: s.itemStyle.color, card, of: s.name.replace(/ \((Received|latency|connect)\)$/, '') };
      if (s.type === 'bar') s.data.forEach((d, i) => { out[`${el.id} / ${o.xAxis[0].data[i]}`] = { colour: d.itemStyle.color, card, of: o.xAxis[0].data[i] }; });
      if (s.type === 'pie') s.data.forEach((d, i) => { out[`${el.id} / ${d.name}`] = { colour: o.color[i % o.color.length], card, of: null }; });
    }
  }
  return out;
});
/** Each sampler's dot in the filter bar with its button's colour, and its square in the Samplers table. */
const marks = (page) => page.evaluate(() => {
  const dots = {}, buttons = {}, squares = {};
  document.querySelectorAll('.filter-sampler-list .sampler-pill').forEach((p) => {
    const n = p.querySelector('.sampler-name').title;
    dots[n] = getComputedStyle(p.querySelector('.sampler-color-dot')).backgroundColor; buttons[n] = getComputedStyle(p).backgroundColor;
  });
  document.querySelectorAll('#samplerTableBody tr:not(.total-sampler-row):not(.detail-row)').forEach((r) => { squares[r.querySelector('.sampler-name-text').textContent] = getComputedStyle(r.querySelector('td span')).backgroundColor; });
  return { dots, buttons, squares };
});

async function openTab(page, tab) { await page.click(`.tab-btn[data-tab="${tab}"]`); await settled(page); }

/** Every chart, dot and square of the page as it is now: each colour at 3:1 on its card or its button, one colour for each sampler. */
async function judge(page, where) {
  const faint = [], byName = {};
  for (const tab of CHART_TABS) {
    await openTab(page, tab);
    const colours = await chartColours(page);
    expect(Object.keys(colours).length, `${where}: lines on ${tab}`).toBeGreaterThan(1);
    for (const [what, { colour, card, of }] of Object.entries(colours)) {
      if (ratio(colour, card) < 3) faint.push(`${where}: ${what} ${hex(colour)} on ${hex(card)} is ${ratio(colour, card).toFixed(2)}:1`);
      if (of) (byName[of] ||= new Set()).add(hex(colour));
    }
  }
  await openTab(page, 'samplers');
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));   // a button fades from theme to theme
  const { dots, buttons, squares } = await marks(page);
  expect(Object.keys(dots).filter((n) => n !== TOTAL).sort(), `${where}: dots`).toEqual(TWENTY);
  for (const [n, dot] of Object.entries(dots)) if (ratio(dot, buttons[n]) < 3) faint.push(`${where}: ${n}'s dot ${hex(dot)} on ${hex(buttons[n])} is ${ratio(dot, buttons[n]).toFixed(2)}:1`);
  expect(Object.keys(byName).filter((n) => n !== TOTAL && n !== 'Active Threads').sort(), `${where}: a line's name is its sampler's, without its suffix`).toEqual(TWENTY);
  expect(Object.keys(squares).length, `${where}: rows`).toBe(TWENTY.length);
  for (const n of TWENTY) expect([...byName[n]], `${where}: ${n}: one colour on every chart, as its dot and its square`).toEqual([hex(dots[n])]);
  for (const n of TWENTY) expect(hex(squares[n]), `${where}: ${n}'s square`).toBe(hex(dots[n]));
  return { faint, byName, dots };
}

async function snapshotOf(page, testInfo) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Export Snapshot")')]);
  const file = testInfo.outputPath('snapshot.html');
  await download.saveAs(file);
  const snap = await page.context().newPage();
  await snap.goto('file://' + file);
  return snap;
}

const isDark = (page) => page.evaluate(() => document.body.classList.contains('dark-mode'));
async function theme(page, dark) { if (await isDark(page) !== dark) await page.click('button[title="Toggle dark mode"]'); await settled(page); }

/** The page with 20 samplers, all of them and Σ Total drawn. */
async function openTwenty(page) {
  await loadRun(page, runCatchup({ names: TWENTY, minutes: 1 }));
  await page.locator(`.sampler-pill:has(.sampler-name[title="${TOTAL}"]) .sampler-name`).click();
  await settled(page);
}

for (const where of ['the page', 'the snapshot']) {
  test(`${where}: every line, dot, square and bar at 3:1 or more in both themes, under each palette`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await openTwenty(page);
    const p = where === 'the page' ? page : await snapshotOf(page, testInfo);
    const faint = [];
    // Each palette is judged right after its button and again right after the theme button, with nothing pressed between:
    // a press of either repaints the bar and the table, and would hide that the other one does not.
    for (const [name, nth] of PALETTES) for (const switched of [false, true]) {
      if (switched) await theme(p, !await isDark(p)); else await p.click(`#paletteToggle .filter-toggle-btn:nth-child(${nth})`);
      await settled(p);
      const dark = await isDark(p);
      const got = await judge(p, `${where}, ${dark ? 'dark' : 'light'}, ${name}`);
      faint.push(...got.faint);
      expect([...(got.byName[TOTAL] || [])], `${TOTAL} in ${dark ? 'dark' : 'light'}: JMeter Web Insight Report's grey`).toEqual([dark ? '#e2e8f0' : '#333333']);
      if (where === 'the page') expect(hex(got.dots[TOTAL]), `${TOTAL}'s dot`).toBe(dark ? '#e2e8f0' : '#333333');
    }
    expect(faint).toEqual([]);
  });
}

test('a colour picked by hand is drawn as picked in both themes, and the picker marks and offers the published ones', async ({ page }) => {
  await loadRun(page, runCatchup({ names: TWENTY.slice(0, 3), minutes: 1 }));
  const dotOf = (n) => page.locator(`.sampler-pill:has(.sampler-name[title="${n}"]) .sampler-color-dot`);
  // sampler 02 takes the palette's second colour, #91cc75, which is 1.89:1 on white and is drawn in a darker shade.
  await dotOf('sampler 02').click();
  const popup = page.locator('.color-picker-popup.open');
  expect(await popup.locator('.color-swatch.selected').evaluateAll((e) => e.map((s) => getComputedStyle(s).backgroundColor))).toEqual(['rgb(145, 204, 117)']);
  await popup.locator('.color-swatch[style*="rgb(240, 228, 66)"]').click(); // #F0E442, 1.32:1 on white
  for (const dark of [false, true]) {
    await theme(page, dark);
    expect((await chartColours(page))['summaryRTChart / sampler 02'].colour.toLowerCase(), dark ? 'dark' : 'light').toBe('#f0e442');
    await expect(dotOf('sampler 02')).toHaveCSS('background-color', 'rgb(240, 228, 66)');
  }
});

/** How a pill that is switched off reads: its name's contrast, its box, and any fade on it or around it. */
const pillLook = (page, name) => page.evaluate((n) => {
  const pill = [...document.querySelectorAll('.filter-sampler-list .sampler-pill')].find((p) => p.querySelector('.sampler-name').title === n);
  let fade = 1; for (let e = pill; e; e = e.parentElement) fade *= parseFloat(getComputedStyle(e).opacity);
  const box = pill.querySelector('.sampler-checkbox-box'), c = (e, k) => getComputedStyle(e)[k];
  return { ticked: pill.classList.contains('checked'), name: c(pill.querySelector('.sampler-name'), 'color'), ground: c(pill, 'backgroundColor'), fade,
    box: c(box, 'backgroundColor'), mark: c(box, 'color'), border: c(box, 'borderTopColor') };
}, name);

for (const where of ['the page', 'the snapshot']) {
  test(`${where}: the "Show all" link under a long list reads at 4.5:1 or more in both themes`, async ({ page }, testInfo) => {
    await loadRun(page, manySamplersCatchup());
    const p = where === 'the page' ? page : await snapshotOf(page, testInfo);
    await p.mouse.move(0, 0);
    for (const dark of [false, true]) {
      await theme(p, dark);
      await p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
      const { link, ground } = await p.evaluate(() => ({ link: getComputedStyle(document.getElementById('samplerListMore')).color, ground: getComputedStyle(document.querySelector('.filter-bar')).backgroundColor }));
      expect(ratio(link, ground), `${dark ? 'dark' : 'light'}: ${hex(link)} on ${hex(ground)}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  test(`${where}: a sampler that is switched off keeps a name that reads, beside an empty box`, async ({ page }, testInfo) => {
    await loadRun(page, runCatchup({ names: TWENTY.slice(0, 3), minutes: 1 }));
    const p = where === 'the page' ? page : await snapshotOf(page, testInfo);
    await p.locator('.sampler-pill:has(.sampler-name[title="sampler 02"]) .sampler-name').click();
    await p.mouse.move(0, 0);
    for (const dark of [false, true]) for (const cb of [false, true]) {
      await theme(p, dark);
      if (cb !== await p.evaluate(() => document.body.classList.contains('cb-mode'))) await p.click('button[title="Toggle colorblind mode"]');
      const mode = `${dark ? 'dark' : 'light'}${cb ? '+colorblind' : ''}`;
      await p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
      const off = await pillLook(p, 'sampler 02'), on = await pillLook(p, 'sampler 01');
      expect([off.ticked, on.ticked], mode).toEqual([false, true]);
      expect(off.fade, `${mode}: no fade`).toBe(1);
      expect(ratio(off.name, off.ground), `${mode}: the name, ${hex(off.name)} on ${hex(off.ground)}`).toBeGreaterThanOrEqual(4.5);
      expect(off.name, `${mode}: it is not the look of one that is on`).not.toBe(on.name);
      expect([off.box, off.mark].every((c) => /, 0\)$/.test(c)), `${mode}: an empty box`).toBe(true);
      expect(ratio(off.border, off.ground), `${mode}: the box's border`).toBeGreaterThanOrEqual(3);
      await p.locator('.sampler-pill:has(.sampler-name[title="sampler 02"])').hover();
      await p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
      const over = await pillLook(p, 'sampler 02');
      expect(ratio(over.name, over.ground), `${mode}: the name under the pointer`).toBeGreaterThanOrEqual(4.5);
      await p.mouse.move(0, 0);
    }
  });
}
