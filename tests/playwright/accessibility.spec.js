// @ts-check
/**
 * Accessibility: axe-core's WCAG 2.1 A and AA rules (tags wcag2a, wcag2aa, wcag21a, wcag21aa) over every tab and the
 * page's open states, in the four colour modes (light, dark, light+colorblind, dark+colorblind: docs/FEATURES.md),
 * at three window sizes, on two data sets: the mock server's fixture, and 300 samplers with long names that hold
 * markup characters and letters outside ASCII (setup/run-data.js, MANY_NAMES).
 *
 * A test fails on any serious or critical violation that no entry of KNOWN explains. Each KNOWN entry names the
 * candidate of the test system that records it and matches only the nodes it explains, so another fault of the same
 * rule still fails. Each entry also has a narrow test.fail below that fails while the fault is there: once it is
 * fixed, that test reports "expected to fail, but passed", and the entry and its test go.
 *
 * Moderate and minor violations do not fail a test; they are in each test's attachment (axe.json), and in
 * LID_AXE_OUT/<data set>-<mode>-<size>.json when that variable names a folder. Added 2026-12-21 (M-LID-USABILITY-01).
 */
const fs = require('fs');
const path = require('path');
const { test, expect } = require('./fixtures');
const { AxeBuilder } = require('@axe-core/playwright');
const { openDashboard, settled, openSnapshot } = require('./setup/dashboard');
const { loadRun, manySamplersCatchup } = require('./setup/run-data');

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const MODES = [
  { name: 'light', dark: false, cb: false },
  { name: 'dark', dark: true, cb: false },
  { name: 'light+colorblind', dark: false, cb: true },
  { name: 'dark+colorblind', dark: true, cb: true },
];
const SIZES = [
  { name: '1280x720', width: 1280, height: 720 }, // Playwright's default
  { name: '1920x1080', width: 1920, height: 1080 },
  { name: '390x844', width: 390, height: 844 }, // a phone
];
const DATA = [
  { name: 'fixture', load: (page) => openDashboard(page) },
  { name: '300 samplers, long names', load: (page) => loadRun(page, manySamplersCatchup()) },
];

/** Opens the page in a colour mode, set the way the page saves it (localStorage, before it loads). */
async function openInMode(page, mode, size, data) {
  await page.setViewportSize({ width: size.width, height: size.height });
  await page.addInitScript((m) => {
    localStorage.setItem('ld_darkMode', String(m.dark));
    localStorage.setItem('ld_cbMode', String(m.cb));
  }, mode);
  await data.load(page);
  // the mode really is on: without this, a broken switch would scan the light page four times
  const cls = await page.evaluate(() => document.body.className);
  expect(/\bdark-mode\b/.test(cls), `dark mode in "${cls}"`).toBe(mode.dark);
  expect(/\bcb-mode\b/.test(cls), `colorblind mode in "${cls}"`).toBe(mode.cb);
}

/** Clicks, then moves the pointer off the page's controls, so no hover colour is scanned. */
async function clickAway(page, selector) {
  await page.locator(selector).first().click();
  await page.mouse.move(1, 1);
  await settled(page);
}

/** The page states scanned, in order; each leaves the page as the next expects it. */
const VIEWS = [
  { name: 'Summary', set: (page) => clickAway(page, '.tab-btn[data-tab=summary]') },
  { name: 'colour picker open', set: async (page) => {
    await page.locator('#samplerFilterList .sampler-color-dot').nth(1).click(); // the first sampler's dot (0 is Σ Total)
    await page.mouse.move(1, 1);
    await expect(page.locator('.color-picker-popup.open')).toHaveCount(1);
  } },
  { name: 'Timeline', set: async (page) => {
    await page.evaluate(() => document.querySelectorAll('.color-picker-popup.open').forEach((p) => p.classList.remove('open')));
    await clickAway(page, '.tab-btn[data-tab=timeline]');
  } },
  { name: 'Samplers', set: (page) => clickAway(page, '.tab-btn[data-tab=samplers]') },
  { name: 'Samplers, a row expanded', set: async (page) => {
    await clickAway(page, '#samplerTableBody tr.expandable');
    await expect(page.locator('#samplerTableBody tr.detail-row')).toHaveCount(1);
  } },
  { name: 'Samplers, the column menu open', set: async (page) => {
    await clickAway(page, 'button[onclick="toggleColMenu()"]');
    await expect(page.locator('#colMenu input[type=checkbox]').first()).toBeVisible();
  } },
  { name: 'Errors', set: (page) => clickAway(page, '.tab-btn[data-tab=errors]') },
];

/**
 * The violations a candidate records. `match(node, where)` gets one failing node of the rule (axe's target, html
 * and failureSummary) and where it was found ({ mode, size, data, view });
 * it must match only what the candidate describes. A contrast entry names its cause's colours too, so the same
 * control failing for another reason (another colour, a checked pill dimmed) is not explained away. Filled from the
 * first full run (M-LID-USABILITY-01's evidence).
 */
const LIGHT = (w) => w.mode === 'light' || w.mode === 'light+colorblind';
const DARK = (w) => w.mode === 'dark' || w.mode === 'dark+colorblind';
/** axe's colour pair of a color-contrast node, from its failureSummary. */
const colours = (n) => {
  const m = /foreground color: (#[0-9a-f]{6}), background color: (#[0-9a-f]{6})/.exec(n.summary || '');
  return m ? { fg: m[1], bg: m[2] } : { fg: null, bg: null };
};
const ACCENT = '#3b82f6'; // --color-primary, light theme (also the colorblind "success")
const STATUS = ['#22c55e', '#f59e0b', '#ef4444', '#f87171', '#f97316', '#fb923c', ACCENT]; // success, warning, error, their dark and colorblind forms
const KNOWN = [
  { candidate: 'C-0194', rule: 'color-contrast', what: "the light theme's blue (#3b82f6) as small text, and behind white text: the active toggles, All, None, Save, Delete and the active tab",
    match: (n, w) => LIGHT(w) && /^button\[data-(palette|thickness|metric|gran|window|tab)=|^button\[onclick="(selectAllSamplers\((true|false)\)|savePreset\(\)|deletePreset\(\))"\]$/.test(n.target) &&
      [colours(n).fg, colours(n).bg].includes(ACCENT) },
  { candidate: 'C-0195', rule: 'color-contrast', what: 'the status colours as small text, and behind white text: Running and Ended in the header, the live label, a non-zero Error %, Stop Test and Shutdown, the Error Rate card\'s label',
    match: (n, w) => {
      const c = colours(n);
      if (/^#cardErrorRate > \.card-label$/.test(n.target)) return LIGHT(w) && c.fg === '#64748b' && c.bg !== '#ffffff'; // grey on the card's error tint
      return ((LIGHT(w) && /^#testStatus$|^#liveLabel$|\.cell-error$/.test(n.target)) || /^#btnStop(Now)?$/.test(n.target)) &&
        (STATUS.includes(c.fg) || STATUS.includes(c.bg));
    } },
  { candidate: 'C-0197', rule: 'select-name', what: 'the Preset select has no name', match: (n) => n.target === '#presetSelect' },
  { candidate: 'C-0198', rule: 'color-contrast', what: "the colour picker's \"Custom...\" text, a fixed grey, on the dark theme",
    match: (n, w) => DARK(w) && n.html.includes('>Custom...</span>') && colours(n).fg === '#64748b' },
  // Of the Samplers table's box too, until its headers became buttons (F-240): a box that holds a Tab stop scrolls with it
  { candidate: 'C-0199', rule: 'scrollable-region-focusable', what: "a narrow window: the Errors table's sideways scroll box takes no focus (WebKit; Chromium and Firefox focus it themselves)",
    match: (n, w) => w.size === '390x844' && w.view === 'Errors' && /\.table-section > div:nth-child\(\d\)$/.test(n.target) },
];

function explainedBy(v, node, where) {
  return KNOWN.find((k) => k.rule === v.id && k.match({ target: node.target.join(' '), html: node.html, summary: node.failureSummary }, where));
}

const short = (s, n) => (s && s.length > n ? s.slice(0, n) + '...' : s || '');

/** Waits until no CSS transition runs: a tab's colour read half-way through its fade is no colour of the page's. */
const transitionsDone = (page) => page.waitForFunction(() =>
  document.getAnimations().every((a) => !(a instanceof CSSTransition) || a.playState !== 'running'));

/** Runs axe over the page as it is and returns its violations, each node with where it was found. */
async function scan(page, where) {
  await transitionsDone(page);
  const t0 = Date.now();
  const r = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  // a scan that checked nothing must not pass: axe passes dozens of rules on this page
  expect(r.passes.length, `axe passed rules on ${where.view}`).toBeGreaterThan(10);
  return {
    ms: Date.now() - t0,
    violations: r.violations.map((v) => ({ rule: v.id, impact: v.impact, help: v.help, tags: v.tags.filter((t) => /^wcag\d/.test(t)),
      nodes: v.nodes.map((n) => ({ target: n.target.join(' '), html: short(n.html, 240), summary: short(n.failureSummary, 300),
        known: (explainedBy(v, n, where) || {}).candidate || null })) })),
    incomplete: r.incomplete.map((v) => ({ rule: v.id, impact: v.impact, nodes: v.nodes.length })),
  };
}

function writeReport(testInfo, name, report) {
  const body = JSON.stringify(report, null, 1);
  testInfo.attach('axe.json', { body, contentType: 'application/json' });
  const dir = process.env.LID_AXE_OUT;
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name.replace(/[^A-Za-z0-9+.-]+/g, '_') + '.json'), body);
  }
}

test.describe('axe: WCAG 2.1 A and AA, every tab, four colour modes, three sizes, two data sets', () => {
  for (const data of DATA) for (const mode of MODES) for (const size of SIZES) {
    test(`${data.name}, ${mode.name}, ${size.name}: no serious or critical violation but the known ones`, async ({ page }, testInfo) => {
      test.setTimeout(120_000);
      await openInMode(page, mode, size, data);
      const report = { data: data.name, mode: mode.name, size: size.name, axe: require('axe-core/package.json').version, views: [] };
      for (const view of VIEWS) {
        await view.set(page);
        const where = { data: data.name, mode: mode.name, size: size.name, view: view.name };
        report.views.push({ view: view.name, ...(await scan(page, where)) });
      }
      writeReport(testInfo, `${data.name}-${mode.name}-${size.name}`, report);
      const unexplained = report.views.flatMap((r) => r.violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .flatMap((v) => v.nodes.filter((n) => !n.known).map((n) => `${r.view}: ${v.rule} (${v.impact}) on ${n.target}: ${n.summary}`)));
      expect(unexplained, 'serious or critical violations that no candidate explains').toEqual([]);
    });
  }
});

/**
 * One narrow test a KNOWN entry: it fails while the fault is there. Once the page is fixed it passes, which
 * Playwright reports as a failure ("expected to fail"): then the entry and this test go.
 */
const KNOWN_PROOF = [
  { candidate: 'C-0194', mode: MODES[0], size: SIZES[0], view: 'Summary' },
  { candidate: 'C-0195', mode: MODES[0], size: SIZES[0], view: 'Samplers' },
  { candidate: 'C-0197', mode: MODES[0], size: SIZES[0], view: 'Summary' },
  { candidate: 'C-0198', mode: MODES[1], size: SIZES[0], view: 'colour picker open' },
  { candidate: 'C-0199', mode: MODES[0], size: SIZES[2], view: 'Errors' },
];
test.describe('axe: the known violations, one test a candidate (each fails until its fault is fixed)', () => {
  for (const proof of KNOWN_PROOF) {
    const entries = KNOWN.filter((k) => k.candidate === proof.candidate);
    test(`${proof.candidate}: ${entries.map((k) => k.rule + ', ' + k.what).join('; ')}`, async ({ page }) => {
      test.fail(true, `${proof.candidate} records it (M-LID-USABILITY-01)`);
      await openInMode(page, proof.mode, proof.size, DATA[0]);
      for (const view of VIEWS) {
        await view.set(page);
        if (view.name === proof.view) break;
      }
      const where = { data: DATA[0].name, mode: proof.mode.name, size: proof.size.name, view: proof.view };
      await transitionsDone(page);
      const r = await new AxeBuilder({ page }).withRules([...new Set(entries.map((k) => k.rule))]).analyze();
      const still = r.violations.flatMap((v) => v.nodes.filter((n) => entries.some((k) => k.rule === v.id &&
        k.match({ target: n.target.join(' '), html: n.html, summary: n.failureSummary }, where))).map((n) => `${v.id} on ${n.target.join(' ')}`));
      expect(still, `${proof.candidate}: still there`).toEqual([]);
    });
  }
});

/**
 * Reflow (WCAG 1.4.10): in a narrow window the page must not scroll sideways, and every control of the header, the
 * tab bar and the footer must be inside the window. Tables and charts may scroll in their own box (1.4.10's
 * exception for content that needs two dimensions). 320 px is the criterion's own width: a 1280x1024 window at 400 %
 * is 320x256. There, and only there, the header and the footer scroll with the page, or nothing would be left between.
 */
async function outsideTheWindow(page) {
  return page.evaluate(() => {
    const out = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > innerWidth + 1) out.push(`the page is ${doc.scrollWidth} px wide in a ${innerWidth} px window`);
    for (const e of document.querySelectorAll('.report-header button, .report-header a, .tab-nav button, .dashboard-footer button')) {
      const st = getComputedStyle(e);
      if (!e.getClientRects().length || st.display === 'none' || st.visibility === 'hidden') continue;
      const r = e.getBoundingClientRect();
      if (r.left < 0 || r.right > innerWidth + 0.5) out.push(`"${(e.textContent || e.title).trim()}" spans ${Math.round(r.left)} to ${Math.round(r.right)} px`);
    }
    return out;
  });
}

test.describe('Reflow: the header, the tab bar and the footer fit the window', () => {
  for (const size of SIZES.slice(0, 2)) {
    test(`${size.name}: nothing outside the window`, async ({ page }) => {
      await openInMode(page, MODES[0], size, DATA[0]);
      expect(await outsideTheWindow(page)).toEqual([]);
    });
  }

  const LONG_TITLE = 'Black Friday checkout, 400 concurrent users, all regions, release candidate 7, second try after the database index was added';
  const ONE_WORD = 'BlackFriday_checkout_and_stress_400_concurrent_users_all_regions_release-candidate-7';
  const NARROW = [
    { size: SIZES[2], name: LONG_TITLE }, { size: SIZES[2], name: ONE_WORD },
    { size: { name: '320x568', width: 320, height: 568 }, name: LONG_TITLE },
    { size: { name: '320x256, a laptop at 400 %', width: 320, height: 256 }, name: LONG_TITLE },
  ];
  for (const where of ['the page', 'an exported snapshot']) for (const { size, name } of NARROW) {
    test(`F-252, ${where}, ${size.name}, "${name.slice(0, 20)}...": every tab fits the window, and the header leaves room`, async ({ page }, testInfo) => {
      await openInMode(page, MODES[0], size, { load: (p) => loadRun(p, { ...manySamplersCatchup(), testName: name }) });
      const view = where === 'the page' ? page : await openSnapshot(page, testInfo, 'narrow');
      await view.setViewportSize({ width: size.width, height: size.height });
      for (const tab of ['summary', 'timeline', 'samplers', 'errors']) {
        await view.locator(`.tab-btn[data-tab=${tab}]`).click();
        if (view === page) await settled(page);
        await view.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        expect(await outsideTheWindow(view), tab).toEqual([]);
        // The charts and what is above a table are no tables: they fit too
        expect(await view.evaluate(() => [...document.querySelectorAll('.tab-pane.active :is(.summary-card,.chart-container,.chart-section-header,.table-toolbar), .filter-btn-group, .report-header h1')]
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.left < 0 || r.right > innerWidth + 0.5); }).map((e) => e.id || e.className)), tab).toEqual([]);
        // What the Columns button opens too: nobody can scroll to what is left of the page
        if (tab === 'samplers' && view === page) {
          await page.getByTitle('Toggle columns').click();
          const menu = await page.locator('#colMenu').boundingBox();
          expect(menu.x, 'the Columns menu begins at').toBeGreaterThanOrEqual(0);
          expect(menu.x + menu.width, 'the Columns menu ends at').toBeLessThanOrEqual(size.width);
          expect(await outsideTheWindow(page), 'with the Columns menu open').toEqual([]);
          await page.getByTitle('Toggle columns').click();
          await expect(page.locator('#colMenu')).toBeHidden();
        }
      }
      const low = size.height < 500;
      const kept = await view.evaluate(() => ['.report-header', '.dashboard-footer'].map((s) => document.querySelector(s)).filter((e) => e && getComputedStyle(e).position !== 'static')
        .reduce((sum, e) => sum + e.getBoundingClientRect().height, 0));
      expect(kept, 'px the header and the footer keep of the window').toBeLessThan(low ? 1 : size.height * 0.5);
      if (where !== 'the page') return;
      // The button that was out of reach, with a tap in its middle: over nothing else
      const button = page.getByRole('button', { name: 'Export Snapshot' });
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport({ ratio: 1 });
      const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
      expect(download.suggestedFilename()).toMatch(/\.html$/);
    });
  }
});

test.describe('Long names and 300 pills', () => {
  const { MANY_NAMES, LONG_NAMES } = require('./setup/run-data');
  test('every sampler has a pill whose text and title are its whole name; markup is text; a long name is cut with an ellipsis', async ({ page }) => {
    await openInMode(page, MODES[0], SIZES[0], DATA[1]);
    const pills = await page.evaluate(() => [...document.querySelectorAll('#samplerFilterList .sampler-pill')].map((p) => {
      const n = p.querySelector('.sampler-name');
      return { text: n.textContent, title: n.title, elements: n.children.length, cut: n.scrollWidth > n.clientWidth, ellipsis: getComputedStyle(n).textOverflow };
    }));
    expect(pills.length).toBe(MANY_NAMES.length + 1); // and Σ Total
    expect(pills.slice(1).map((p) => p.text)).toEqual(MANY_NAMES);
    expect(pills.slice(1).map((p) => p.title)).toEqual(MANY_NAMES);
    expect(pills.filter((p) => p.elements > 0), 'a name drawn as markup').toEqual([]);
    for (const p of pills.slice(1, 1 + LONG_NAMES.length)) {
      expect(p.cut, `"${p.text.slice(0, 40)}..." is cut`).toBe(true);
      expect(p.ellipsis).toBe('ellipsis');
    }
  });

  test('300 samplers at 1280x720: the Summary cards start on the first screen', async ({ page }) => {
    await openInMode(page, MODES[0], SIZES[0], DATA[1]);
    const top = await page.evaluate(() => Math.round(document.querySelector('.summary-cards').getBoundingClientRect().top + scrollY));
    expect(top, 'where the Summary cards start, px down the page').toBeLessThan(SIZES[0].height);
  });

  test('the Samplers table has a row a sampler, its whole name as text and title; the Errors table names them whole', async ({ page }) => {
    await openInMode(page, MODES[0], SIZES[0], DATA[1]);
    await clickAway(page, '.tab-btn[data-tab=samplers]');
    const rows = await page.evaluate(() => [...document.querySelectorAll('#samplerTableBody tr.expandable .sampler-name-text')].map((e) => ({ text: e.textContent, title: e.title })));
    expect(rows.map((r) => r.text).sort()).toEqual([...MANY_NAMES].sort());
    expect(rows.every((r) => r.title === r.text)).toBe(true);
    await clickAway(page, '.tab-btn[data-tab=errors]');
    const errorNames = await page.locator('#errorTableBody tr td:nth-child(2)').allTextContents();
    expect(errorNames.sort()).toEqual(MANY_NAMES.slice(0, 10).sort());
  });
});
