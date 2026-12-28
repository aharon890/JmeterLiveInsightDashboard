// @ts-check
/**
 * Keyboard: a walk through the tabs, the filter bar's pills and the Samplers table's rows, held to WCAG 2.1
 * (2.1.1 Keyboard, 2.1.2 No Keyboard Trap, 2.4.3 Focus Order, 2.4.7 Focus Visible, 4.1.2 Name, Role, Value).
 *
 * - The walk: Tab from the top of the page to its end and on round to the first stop again, on every tab; then
 *   Shift+Tab the whole way back, which must give the same stops in reverse. On every stop the focus must be
 *   visible: the pixels around the control differ with and without focus (two screenshots), and the control is in
 *   the window and not covered by anything (the sticky header, the fixed footer, a fullscreen chart).
 * - What the mouse can click, the keyboard must reach: every visible element the page gives a pointer, grab or help
 *   cursor (the outermost of each such region) must be a Tab stop, hold one, or sit inside one. A chart's own
 *   controls are drawn in its canvas, where no cursor can be read: a test of its own (F-261) uses them by key.
 * - The controls the docs name (docs/FEATURES.md) each work from the keyboard: Enter and Space on a tab and a
 *   toggle, the column menu, Fullscreen, a pill, its colour dot, a column header, a row, a card's drag grip.
 *
 * Known faults are narrow test.fail tests naming their candidate (M-LID-USABILITY-01's evidence); the walk's
 * checks skip only the stops a candidate explains. Added 2026-12-21 (M-LID-USABILITY-01).
 */
const { test, expect } = require('./fixtures');
const { openDashboard, sendToPage, settled, openSnapshot } = require('./setup/dashboard');
const { loadRun, manySamplersCatchup } = require('./setup/run-data');
const basic = require('./fixtures/catchup-basic.json');

const DATA = [
  { name: 'fixture', load: (page) => openDashboard(page) },
  { name: '300 samplers, long names', load: (page) => loadRun(page, manySamplersCatchup()) },
];
/** The fixture's run with 8 points in time instead of 2: enough for a first, a second and a last one, and for a zoom in. */
const EIGHT_POINTS = { load: (page) => loadRun(page, { ...basic, recentBuckets: Array.from({ length: 8 }, (_, i) => ({ ...basic.recentBuckets[i % 2], timestamp: basic.recentBuckets[0].timestamp + i * 2000 })) }) };
const TABS = ['summary', 'timeline', 'samplers', 'errors'];

/** Opens the page in a colour mode and window size (the mode as the page saves it, before it loads). */
async function open(page, data, { dark = false, cb = false, width = 1280, height = 720 } = {}) {
  await page.setViewportSize({ width, height });
  await page.addInitScript((m) => {
    localStorage.setItem('ld_darkMode', String(m.dark));
    localStorage.setItem('ld_cbMode', String(m.cb));
  }, { dark, cb });
  await data.load(page);
  await page.mouse.move(1, 1); // no hover colour in any screenshot
  await page.evaluate(KEYS);
}
/** Gives the page __kbKey. Runs in the page, so it must stay self-contained. */
function KEYS() {
  // A stable name for an element, the same on every pass: its id, its data-* key, or its text.
  window.__kbKey = (e) => {
    if (!e || e === document.body || e === document.documentElement) return 'BODY';
    if (e.id) return '#' + e.id;
    for (const a of ['data-tab', 'data-palette', 'data-thickness', 'data-metric', 'data-gran', 'data-window', 'data-sampler-name', 'data-chart-id']) {
      if (e.hasAttribute(a)) return `${e.tagName.toLowerCase()}[${a}=${e.getAttribute(a)}]`;
    }
    const on = e.getAttribute('onclick');
    if (on) return `${e.tagName.toLowerCase()}[onclick=${on.slice(0, 60)}]`;
    const sec = e.closest('[data-chart-id]');
    return `${e.tagName.toLowerCase()}.${(e.className && e.className.baseVal === undefined ? e.className : '').split(' ')[0]}` +
      (sec ? ` in ${sec.dataset.chartId}` : '') + ` "${(e.textContent || '').trim().slice(0, 30)}"`;
  };
}

/**
 * The focused element: its key, the part of it inside the window, and whether that part is hidden: outside the
 * window, or covered at its centre by something else (named by where it sits: the fixed footer, the sticky header).
 */
async function focused(page) {
  // Safari's engine brings a text box into view a moment after the key (within 50 ms, measured 2026-12-24), the other
  // engines at once: a control outside the window gets half a second to arrive, and is reported if it does not.
  await page.waitForFunction(() => {
    const e = document.activeElement, r = e.getBoundingClientRect();
    return e === document.body || (r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth);
  }, null, { timeout: 500 }).catch(() => {});
  return page.evaluate(() => {
    const e = document.activeElement;
    const key = window.__kbKey(e);
    if (key === 'BODY') return { key };
    const r = e.getBoundingClientRect();
    const v = { x: Math.max(0, r.left), y: Math.max(0, r.top) };
    v.width = Math.min(innerWidth, r.right) - v.x;
    v.height = Math.min(innerHeight, r.bottom) - v.y;
    let hidden = null;
    if (r.width === 0 || r.height === 0) hidden = 'it has no size';
    else if (v.width <= 0 || v.height <= 0) hidden = `it is outside the ${innerWidth}x${innerHeight} window (${Math.round(r.left)}, ${Math.round(r.top)} to ${Math.round(r.right)}, ${Math.round(r.bottom)})`;
    else {
      const hit = document.elementFromPoint(v.x + v.width / 2, v.y + v.height / 2);
      if (hit && hit !== e && !e.contains(hit)) {
        const where = hit.closest('.dashboard-footer') ? 'the fixed footer' : hit.closest('.report-header') ? 'the sticky header'
          : hit.closest('.chart-fullscreen') ? 'a fullscreen chart' : 'the page';
        hidden = `covered by ${where} (${window.__kbKey(hit)})`;
      }
    }
    return { key, rect: v, hidden, vw: innerWidth, vh: innerHeight };
  });
}

/** Pixels that differ (any channel by more than 32) between two PNG screenshots of the same size. */
async function changedPixels(decoder, a, b) {
  return decoder.evaluate(async ([x, y]) => {
    const load = async (s) => {
      const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob());
      const c = new OffscreenCanvas(img.width, img.height);
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, img.width, img.height).data;
    };
    const [p, q] = [await load(x), await load(y)];
    if (p.length !== q.length) return -1;
    let n = 0;
    for (let i = 0; i < p.length; i += 4) {
      if (Math.abs(p[i] - q[i]) > 32 || Math.abs(p[i + 1] - q[i + 1]) > 32 || Math.abs(p[i + 2] - q[i + 2]) > 32) n++;
    }
    return n;
  }, [a.toString('base64'), b.toString('base64')]);
}

/**
 * Tab or Shift+Tab. In Safari on a Mac, Tab stops at text boxes and lists only and passes over every button, unless the
 * user turned on "Press Tab to highlight each item on a webpage"; Option+Tab is Safari's key that stops at them all.
 * Playwright's WebKit does the same on macOS (not on Linux), so there the walks press Option+Tab.
 */
function pressTab(page, key = 'Tab') {
  const safari = process.platform === 'darwin' && page.context().browser().browserType().name() === 'webkit';
  return page.keyboard.press((safari ? 'Alt+' : '') + key);
}

/**
 * How much must change for a focus to count as visible: a quarter of the outline of the control's part in the
 * window, in pixels, each changed by more than 32 of 255 in a channel. WCAG 2.1's Focus Visible asks for a visible
 * indicator and sets no size (that is 2.2's AAA 2.4.13). Measured on this page: Chromium's ring changes about the
 * whole outline in the light theme; on the dark theme's tab buttons it is a faint 1 px line, 94 pixels of a 101x45
 * button (a third of its outline); with the outline removed, 0.
 */
const visibleEnough = (rect) => Math.max(8, Math.round((rect.width + rect.height) / 2));

/** Whether no control Tab could still reach stands after the focused one (Shift+Tab: before it). */
function lastOnThePage(page, key) {
  return page.evaluate((side) => {
    const a = document.activeElement;
    return ![...document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]')].some((e) =>
      (a.compareDocumentPosition(e) & side) && e.tabIndex >= 0 && !e.disabled && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');
  }, key === 'Tab' ? 4 : 2); // Node.DOCUMENT_POSITION_FOLLOWING, _PRECEDING
}

/**
 * How many pixels around the focused control change when it loses the focus. uncut: with the box of its toggle group
 * not cutting anything off, to tell a ring the group hides (C-9024) from one that is not there.
 */
async function focusPixels(page, decoder, f, { uncut = false } = {}) {
  const pad = 4, r = f.rect;
  const clip = { x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad) };
  clip.width = Math.min(f.vw, r.x + r.width + pad) - clip.x;
  clip.height = Math.min(f.vh, r.y + r.height + pad) - clip.y;
  const box = (overflow) => page.evaluate((o) => { const g = (window.__kbLast || document.activeElement).closest('.filter-btn-group'); if (g) g.style.overflow = o; }, overflow);
  await page.evaluate(() => { window.__kbLast = document.activeElement; });
  if (uncut) await box('visible');
  const on = await page.screenshot({ clip, animations: 'disabled' });
  await page.evaluate(() => window.__kbLast.blur());
  const off = await page.screenshot({ clip, animations: 'disabled' });
  if (uncut) await box('');
  // the focus back where it was, so the next Tab is a key press on this control: blurred, a trap here would go unseen
  await page.evaluate(() => window.__kbLast.focus({ preventScroll: true }));
  return changedPixels(decoder, on, off);
}

/**
 * Presses `key` until the focus comes back round to where it started (the first stop after the page, for Tab;
 * the last, for Shift+Tab), and checks the focus on every stop on the way. Returns the stops in order.
 *
 * Headless Firefox does not come round: with no control to go on to, it stays on the page's last one (Shift+Tab: the
 * first), on a plain page too (M-WIR-COMPATIBILITY-01, 2026-12-24). There that is the walk's end, and only there: any
 * repeat with a control still to come is a trap, as in the other engines.
 */
async function walk(page, decoder, key, { max = 400, look = true } = {}) {
  const firefox = page.context().browser().browserType().name() === 'firefox';
  const stops = [], problems = [];
  if (key === 'Tab') await toTop(page); // Shift+Tab goes on from where the Tab walk left the page, past its end
  else if (firefox) { // which in Firefox is still on the last control
    const f = await focused(page);
    if (f.key !== 'BODY') stops.push(f.key);
  }
  for (let i = 0; i < max; i++) {
    await pressTab(page, key);
    const f = await focused(page);
    if (firefox && f.key === stops.at(-1) && await lastOnThePage(page, key)) return { stops, problems, round: true };
    if (f.key === 'BODY') {
      if (stops.length) return { stops, problems, round: true };
      continue;
    }
    if (stops.includes(f.key)) return { stops, problems, round: false, trappedAt: f.key }; // round without leaving the page
    stops.push(f.key);
    if (f.hidden) problems.push(`${f.key}: not visible, ${f.hidden}`);
    else if (look) {
      const n = await focusPixels(page, decoder, f), need = visibleEnough(f.rect);
      if (n < need) {
        const uncut = await focusPixels(page, decoder, f, { uncut: true });
        problems.push(`${f.key}: focus not visible, ${n} pixels change (at least ${need} needed)${uncut >= need ? `; its group's box cuts the ring off, ${uncut} without that` : ''}`);
      }
    }
  }
  return { stops, problems, round: false, trappedAt: `no way out after ${max} presses` };
}

/**
 * Puts the keyboard back at the top of the page, the way a user does: a click on the header's empty corner. blur()
 * would not do: the browser goes on from the element that had the focus.
 */
async function toTop(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.mouse.click(1, 1);
  expect((await focused(page)).key, 'nothing has the focus after a click on the header').toBe('BODY');
}

/** Switches tab the way a keyboard user does: Tab to the tab's button, then Enter. */
async function keyboardToTab(page, tab) {
  await toTop(page);
  for (let i = 0; i < 20; i++) {
    await pressTab(page);
    if ((await focused(page)).key === `button[data-tab=${tab}]`) {
      await page.keyboard.press('Enter');
      await settled(page);
      await expect(page.locator(`#tab-${tab}`)).toHaveClass(/active/);
      return;
    }
  }
  throw new Error(`Tab never reached the ${tab} tab`);
}

/**
 * The stops a candidate explains, so the walk checks the rest. Filled from the first run.
 * match(problem text, where) → true when the candidate explains it.
 */
const KNOWN_WALK = [
  // C-0204: Tab scrolls the next control into view at the window's bottom edge, under the fixed footer
  { candidate: 'C-0204', match: (p) => /: not visible, covered by the fixed footer/.test(p) },
  // C-9024: Firefox and Safari 26 draw a toggle's ring outside the button only, where the group's overflow: hidden cuts it off
  { candidate: 'C-9024', match: (p) => /^button\[data-(palette|thickness|metric|gran|window)=[\w-]+\]: focus not visible.*; its group's box cuts the ring off/.test(p) },
];

test.describe('Keyboard walk: Tab and Shift+Tab over every tab, focus visible on every stop, no trap', () => {
  const RUNS = [
    { mode: 'light', opts: {} },
    { mode: 'dark', opts: { dark: true } },
    { mode: 'light+colorblind', opts: { cb: true } },
    { mode: 'dark+colorblind', opts: { dark: true, cb: true } },
    { mode: 'light, 1920x1080', opts: { width: 1920, height: 1080 } },
    { mode: 'light, 390x844', opts: { width: 390, height: 844 } },
  ];
  for (const data of DATA) for (const run of RUNS) {
    test(`${data.name}, ${run.mode}`, async ({ page, context }) => {
      test.setTimeout(180_000);
      await open(page, data, run.opts);
      const decoder = await context.newPage();
      const where = { data: data.name, mode: run.mode };
      const unexplained = [], seen = [], stopsByTab = {};
      for (const tab of TABS) {
        await keyboardToTab(page, tab);
        const fwd = await walk(page, decoder, 'Tab');
        stopsByTab[tab] = fwd.stops.length;
        expect(fwd.trappedAt, `Tab on ${tab}: a trap`).toBeUndefined();
        expect(fwd.round, `Tab on ${tab}: the focus left the page and came back`).toBe(true);
        expect(fwd.stops.length, `Tab on ${tab}: stops`).toBeGreaterThan(30); // the header, the tabs and the filter bar alone are 34
        const back = await walk(page, decoder, 'Shift+Tab', { look: false });
        expect(back.trappedAt, `Shift+Tab on ${tab}: a trap`).toBeUndefined();
        expect(back.stops, `Shift+Tab on ${tab}: the same stops in reverse`).toEqual([...fwd.stops].reverse());
        for (const p of fwd.problems) {
          const k = KNOWN_WALK.find((x) => x.match(p, { ...where, tab }));
          seen.push(`${tab}: ${p}${k ? ' [' + k.candidate + ']' : ''}`);
          if (!k) unexplained.push(`${tab}: ${p}`);
        }
      }
      test.info().attach('walk.json', { body: JSON.stringify({ stopsByTab, problems: seen }, null, 1), contentType: 'application/json' });
      expect(unexplained, 'stops whose focus is not visible, that no candidate explains').toEqual([]);
    });
  }
});

/** The page's own sign that something can be clicked (a pointer or grab cursor) or read on hover (help), outermost of its region. */
function mouseTargets(page) {
  return page.evaluate(() => {
    const out = [];
    const isTarget = (e) => { const c = getComputedStyle(e).cursor; return c === 'pointer' || c === 'grab' || c === 'help'; };
    for (const e of document.querySelectorAll('body *')) {
      if (!e.getClientRects().length || !isTarget(e)) continue;
      const st = getComputedStyle(e);
      if (st.visibility === 'hidden' || +st.opacity === 0) continue;
      if (e.parentElement && isTarget(e.parentElement)) continue; // inside a larger target
      out.push(window.__kbKey(e));
    }
    return out;
  });
}

/**
 * Mouse targets that are neither a Tab stop nor hold one nor sit inside one. The sampler list and the table's rows are
 * one stop each, and the arrow keys move inside (F-236 and F-240 below walk them): what they stop at counts while one
 * of it is Tab's.
 */
const BY_ARROWS = { list: '.filter-sampler-list,#samplerTableBody', controls: '.sampler-checkbox-box,button.sampler-color-dot,tr.expandable .cell-btn' };
async function unreachable(page) {
  return page.evaluate(({ list, controls }) => {
    const byArrows = (e) => e.matches(controls) && !!e.closest(list) && [...e.closest(list).querySelectorAll(controls)].some((x) => x.tabIndex === 0);
    const focusable = (e) => (e.tabIndex >= 0 || byArrows(e)) && !e.disabled && e.getClientRects().length > 0 &&
      (e.matches('a[href],button,input,select,textarea,summary') || e.hasAttribute('tabindex'));
    const out = [];
    const isTarget = (e) => { const c = getComputedStyle(e).cursor; return c === 'pointer' || c === 'grab' || c === 'help'; };
    for (const e of document.querySelectorAll('body *')) {
      if (!e.getClientRects().length || !isTarget(e)) continue;
      if (e.parentElement && isTarget(e.parentElement)) continue;
      const around = e.parentElement && e.parentElement.closest('a[href],button,select,label');
      const reached = focusable(e) || [...e.querySelectorAll('*')].some(focusable) ||
        (around !== null && (focusable(around) || [...around.querySelectorAll('*')].some(focusable)));
      if (!reached) out.push(window.__kbKey(e));
    }
    return out;
  }, BY_ARROWS);
}

test('a header that keeps the focus does not pull the page back when the window comes to the front again', async ({ page }) => {
  await openDashboard(page);
  await loadRun(page, manySamplersCatchup());
  await page.click('.tab-btn[data-tab="samplers"]');
  await settled(page);
  await page.locator('#samplerTable thead th').nth(1).click();
  await settled(page);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const at = await page.evaluate(() => window.scrollY);
  expect(at, 'the page is long enough to scroll').toBeGreaterThan(1000);
  await page.evaluate(() => document.querySelector('#samplerTable thead .cell-btn').dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
  expect(await page.evaluate(() => window.scrollY)).toBe(at);
});

/** Which candidate explains an unreachable mouse target. Filled from the first run. */
const KNOWN_MOUSE_ONLY = [
  { candidate: 'C-0202', what: "the Timeline cards' drag grips (dragging is the only way to reorder)", match: (k) => /^span\.drag-grip in /.test(k) },
  { candidate: 'C-0211', what: "the header's info icon after the run: its text is a title, for a hovering mouse only", match: (k) => k === '#idleInfo' },
  // not a control: the shared table style gives every header a pointer; the Errors table's do nothing (pinned below)
  { candidate: null, what: "the Errors table's headers", match: (k, tab) => tab === 'errors' && /^th\. "(Time|Sampler|Response Code|Response Message|Failure Message|URL)"$/.test(k) },
];

test.describe('What the mouse can click, Tab reaches', () => {
  for (const data of DATA) {
    test(`${data.name}: every pointer target on every tab is a Tab stop or holds one`, async ({ page }) => {
      await open(page, data);
      const unexplained = [], seen = [];
      for (const tab of TABS) {
        await keyboardToTab(page, tab);
        if (tab === 'samplers') { // the open states have their own targets
          await page.locator('#samplerTableBody tr.expandable').first().click();
          await settled(page);
        }
        const targets = await mouseTargets(page);
        expect(targets.length, `pointer targets on ${tab}`).toBeGreaterThan(20);
        for (const k of await unreachable(page)) {
          seen.push(`${tab}: ${k}`);
          if (!KNOWN_MOUSE_ONLY.find((x) => x.match(k, tab))) unexplained.push(`${tab}: ${k}`);
        }
      }
      test.info().attach('mouse-only.json', { body: JSON.stringify(seen, null, 1), contentType: 'application/json' });
      expect(unexplained, 'mouse targets Tab cannot reach, that no candidate explains').toEqual([]);
    });
  }
});

test.describe('The named controls work from the keyboard', () => {
  test('Enter and Space switch tabs; the arrow keys are not needed (no tab list role)', async ({ page }) => {
    await open(page, DATA[0]);
    await keyboardToTab(page, 'timeline');
    await pressTab(page); // Samplers
    expect((await focused(page)).key).toBe('button[data-tab=samplers]');
    await page.keyboard.press('Space');
    await settled(page);
    await expect(page.locator('#tab-samplers')).toHaveClass(/active/);
    // the bar has no role=tablist, so Tab, not the arrows, moves between its buttons (WAI-ARIA's tab pattern does not apply)
    expect(await page.locator('[role=tablist]').count()).toBe(0);
  });

  test('a toggle of the filter bar works with Space and Enter', async ({ page }) => {
    await open(page, DATA[0]);
    await page.locator('button[data-palette=okabe-ito]').focus();
    await page.keyboard.press('Space');
    await expect(page.locator('button[data-palette=okabe-ito]')).toHaveClass(/active/);
    await page.locator('button[data-metric=p99]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('button[data-metric=p99]')).toHaveClass(/active/);
  });

  test('the column menu opens with Enter, its boxes toggle with Space, and Tab leaves it', async ({ page }) => {
    await open(page, DATA[0]);
    await keyboardToTab(page, 'samplers');
    await page.locator('button[onclick="toggleColMenu()"]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#colMenu input[type=checkbox]').first()).toBeVisible();
    await pressTab(page);
    expect(await page.evaluate(() => document.activeElement.type)).toBe('checkbox');
    const before = await page.locator('#samplerTable thead th:visible').count();
    await page.keyboard.press('Space');
    await settled(page);
    await expect(page.locator('#samplerTable thead th:visible')).toHaveCount(before - 1);
    for (let i = 0; i < 30 && (await page.evaluate(() => !!document.activeElement.closest('#colMenu'))); i++) await pressTab(page);
    expect(await page.evaluate(() => !!document.activeElement.closest('#colMenu')), 'Tab leaves the column menu').toBe(false);
  });

  test('Fullscreen opens and closes with Enter', async ({ page }) => {
    await open(page, DATA[0]);
    await page.locator('button[onclick^="toggleFullscreen(\'summaryRTChart\'"]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#tab-summary .chart-section')).toHaveClass(/chart-fullscreen/);
    await page.keyboard.press('Enter');
    await expect(page.locator('#tab-summary .chart-section')).not.toHaveClass(/chart-fullscreen/);
  });
});

test('the Errors table\'s headers do nothing on a click: their pointer is the shared table style, not a control', async ({ page }) => {
  await open(page, DATA[0]);
  await keyboardToTab(page, 'errors');
  const before = await page.locator('#errorTable').innerHTML();
  for (const th of await page.locator('#errorTable thead th').all()) await th.click();
  await settled(page);
  expect(await page.locator('#errorTable').innerHTML()).toBe(before);
});

/** The first stop of a walk from the top whose key matches, or null. */
async function tabTo(page, re, max = 80) {
  await toTop(page);
  for (let i = 0; i < max; i++) {
    await pressTab(page);
    const f = await focused(page);
    if (re.test(f.key)) return f;
  }
  return null;
}

// The page and an exported snapshot, which is a copy of its own.
for (const where of ['the page', 'an exported snapshot']) {
  /** The dashboard, or its snapshot with the same means to read the focus. */
  async function view(page, testInfo, data = DATA[0]) {
    await open(page, data);
    if (where === 'the page') return page;
    const snap = await openSnapshot(page, testInfo, 'keyboard');
    await snap.setViewportSize({ width: 1280, height: 720 });
    await snap.evaluate(KEYS);
    return snap;
  }

  test(`F-236, ${where}: Tab reaches the samplers, the arrows move, Space ticks; a dot opens its colours with Enter, and one picks with Enter`, async ({ page, context }, testInfo) => {
    const v = await view(page, testInfo), decoder = await context.newPage();
    expect(await tabTo(v, /^input\.sampler-checkbox-box/), 'Tab reaches the first sampler').not.toBeNull();
    const box = v.getByRole('checkbox', { name: 'POST /api/cart', exact: true }), dot = v.getByRole('button', { name: 'Color of POST /api/cart', exact: true });
    for (let i = 0; i < 20 && !(await box.evaluate((e) => e === document.activeElement)); i++) await v.keyboard.press('ArrowRight');
    await expect(box).toBeFocused();
    for (const what of [box, dot]) {
      const f = await focused(v);
      expect(await focusPixels(v, decoder, f), `the focus on ${f.key} is seen`).toBeGreaterThanOrEqual(visibleEnough(f.rect));
      if (what === box) await v.keyboard.press('ArrowRight');
    }
    await expect(dot).toBeFocused();
    await v.keyboard.press('ArrowLeft');
    await expect(box).toBeChecked();
    await v.keyboard.press('Space');
    await expect(box).not.toBeChecked();
    await expect(v.locator('.sampler-pill:has(input:focus)')).not.toHaveClass(/checked/);
    await v.keyboard.press('Space');
    await v.keyboard.press('ArrowRight');
    await v.keyboard.press('Enter');
    const picker = v.getByRole('dialog', { name: 'Color of POST /api/cart' });
    await expect(picker).toBeVisible();
    await expect(picker.locator('.color-swatch.selected')).toBeFocused();
    await v.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(dot).toBeFocused();
    await v.keyboard.press('Space');
    await v.keyboard.press('End'); // #FF00FF, the last of the swatches
    const swatch = await focused(v);
    expect(await focusPixels(v, decoder, swatch), 'the focus on a colour is seen').toBeGreaterThanOrEqual(visibleEnough(swatch.rect));
    await v.keyboard.press('Enter');
    await expect(picker).toHaveCount(0);
    await expect(dot).toHaveCSS('background-color', 'rgb(255, 0, 255)');
    // One stop: the next Tab leaves the list.
    await pressTab(v);
    expect(await v.evaluate(() => !!document.activeElement.closest('.filter-sampler-list')), 'Tab leaves the list').toBe(false);
  });

  // The canvas takes no key: the chart's element does. What it asks ECharts for is tests/js-unit/keyboard-charts.test.js;
  // here is what only a browser shows: the focus, the hover box and its text, which is read out, and the file.
  test(`F-261, ${where}: Tab reaches the Summary chart; its values, zoom and legend work by key, what it shows is read out, and so does its Save PNG`, async ({ page, context }, testInfo) => {
    const v = await view(page, testInfo, EIGHT_POINTS), decoder = await context.newPage();
    const chart = v.getByRole('application', { name: 'Response Time Over Time', exact: true }), box = chart.locator('.chart-tip'), says = v.locator('#chartSays');
    const model = (what) => chart.evaluate((el, w) => {
      const m = echarts.getInstanceByDom(el).getModel(), share = m.getComponent('dataZoom', 0).getPercentRange(), legend = m.getComponent('legend', 0);
      return w === 'zoom' ? share[1] - share[0] : legend.getData().map((e) => e.get('name')).filter((n) => !legend.isSelected(n));
    }, what);
    const f = await tabTo(v, /^#summaryRTChart$/);
    expect(f, 'Tab reaches the chart').not.toBeNull();
    await expect(chart).toBeFocused();
    expect(await focusPixels(v, decoder, f), 'the focus on the chart is seen').toBeGreaterThanOrEqual(visibleEnough(f.rect));
    await expect(chart).toHaveAccessibleDescription(/^Left and right: the values\..*Escape: close\.$/);
    // Every value: the box opens, and what it says is said.
    const read = [], readOut = async (key) => {
      await v.keyboard.press(key);
      await expect(box).toBeVisible();
      await expect(box).toContainText('POST /api/cart');
      const text = (await box.innerText()).split(/\s*\n\s*/).join(', ').trim();
      await expect(says, `what ${key} opens is read out`).toHaveText(text);
      read.push(text);
    };
    for (const key of ['ArrowRight', 'ArrowRight', 'End']) await readOut(key);
    expect(new Set(read).size, 'three moments: ' + read.join(' | ')).toBe(3);
    const before = (await box.textContent()) || '';
    for (let i = 0; i < 2; i++) await v.keyboard.press('+');
    expect(await model('zoom')).toBeCloseTo(49, 0);
    await expect(box, 'the box stays at its moment').toHaveText(before);
    await expect(says).toHaveText(/^\S+.* to \S+/);
    await v.keyboard.press('0');
    expect(await model('zoom')).toBe(100);
    await v.keyboard.press('ArrowDown');
    await expect(box).toBeHidden();
    const [name] = /^(.*): shown, Enter hides it$/.exec((await says.textContent()) || '').slice(1);
    await v.keyboard.press('Enter');
    expect(await model('hidden')).toEqual([name]);
    await v.keyboard.press('Enter');
    expect(await model('hidden')).toEqual([]);
    // A box that was closed fades in when it opens again, and is read out all the same: after the legend, and after Escape.
    await readOut('ArrowRight');
    await v.keyboard.press('Escape');
    await expect(box).toBeHidden();
    await v.waitForTimeout(200); // the fade out is over
    await readOut('ArrowRight');
    await v.keyboard.press('Escape');
    await expect(box).toBeHidden();
    // Its Save PNG is a button of the card, before the chart.
    expect(await tabTo(v, /^button\[onclick=savePng\('summaryRTChart'\)\]$/), 'Tab reaches Save PNG').not.toBeNull();
    const [download] = await Promise.all([v.waitForEvent('download'), v.keyboard.press('Enter')]);
    expect(download.suggestedFilename()).toBe('echarts.png');
  });
}

test('F-240: Tab reaches a column header, which sorts with Enter, and a row, which opens its charts with Enter; an update leaves the focus there', async ({ page, context }) => {
  await open(page, DATA[0]);
  const decoder = await context.newPage();
  await keyboardToTab(page, 'samplers');
  const seen = async () => { const f = await focused(page); expect(await focusPixels(page, decoder, f), `the focus on ${f.key} is seen`).toBeGreaterThanOrEqual(visibleEnough(f.rect)); };
  expect(await tabTo(page, /^button\.cell-btn "# Samples"/), 'Tab reaches the # Samples header').not.toBeNull();
  await seen();
  await page.keyboard.press('Enter');
  await expect(page.locator('#samplerTable thead th').nth(1)).toHaveAttribute('aria-sort', 'ascending');
  await expect(page.locator('#samplerTable thead th[aria-sort]')).toHaveCount(1);
  expect(await tabTo(page, /^button\.cell-btn "(GET|POST) /), 'Tab reaches a row').not.toBeNull();
  await page.keyboard.press('ArrowDown');
  await seen();
  const name = await page.evaluate(() => document.activeElement.textContent);
  await page.keyboard.press('Enter');
  await expect(page.locator('#samplerTableBody tr.detail-row')).toHaveCount(1);
  await expect(page.locator(`#samplerTableBody tr[data-sampler="${name}"] button`)).toHaveAttribute('aria-expanded', 'true');
  const last = await page.evaluate(() => { window.__row = document.activeElement; return { type: 'bucket', timestamp: S.timestamps[S.timestamps.length - 1] + 2000, testRunning: true, overall: { samples: 1 }, samplers: {}, samplerStats: S.samplerStats }; });
  await sendToPage(page, 'bucket', last);
  expect(await page.evaluate(() => [document.activeElement === window.__row, document.activeElement.textContent]), 'the rows were built anew').toEqual([false, name]);
  // One stop: the next Tab leaves the rows' names.
  await pressTab(page);
  expect(await page.evaluate(() => document.activeElement.matches('tr.expandable .cell-btn'))).toBe(false);
});

test.describe('The known keyboard faults, one test a candidate (each fails until its fault is fixed)', () => {

  test('C-0202: a Timeline card can be moved with the keyboard: its grip is a Tab stop', async ({ page }) => {
    test.fail(true, 'C-0202 records it (M-LID-USABILITY-01): reordering the cards is drag-only');
    await open(page, DATA[0]);
    await keyboardToTab(page, 'timeline');
    expect(await tabTo(page, /^span\.drag-grip in /), 'Tab reaches a drag grip').not.toBeNull();
  });

  test('C-0203: the selected tab and the active option of each toggle say so to assistive technology', async ({ page }) => {
    test.fail(true, 'C-0203 records it (M-LID-USABILITY-01): the state is shown only by colour and an underline');
    await open(page, DATA[0]);
    const states = await page.evaluate(() => [...document.querySelectorAll('.tab-btn.active, .filter-toggle-btn.active')].map((b) =>
      ({ key: window.__kbKey(b), state: b.getAttribute('aria-selected') || b.getAttribute('aria-pressed') || b.getAttribute('aria-current') })));
    expect(states.length).toBe(6); // the tab, palette, line, metric, granularity and window
    expect(states.filter((x) => x.state !== 'true' && x.state !== 'page'), 'active, and nothing says so').toEqual([]);
  });

  // every tab: which control stops under the footer follows the fonts (Timeline's in Chromium, Errors' in Firefox)
  test('C-0204: Tab never leaves the focused control under the fixed footer (every tab, 1280x720)', async ({ page }) => {
    test.fail(true, 'C-0204 records it (M-LID-USABILITY-01): the footer covers the control Tab scrolled to');
    await open(page, DATA[0]);
    const hidden = [];
    for (const tab of TABS) {
      await keyboardToTab(page, tab);
      await toTop(page);
      for (let i = 0; i < 60; i++) {
        await pressTab(page);
        const f = await focused(page);
        if (f.key === 'BODY') break;
        if (f.hidden) hidden.push(`${tab}: ${f.key}: ${f.hidden}`);
      }
    }
    expect(hidden).toEqual([]);
  });

  test('C-9024: every toggle of the filter bar shows its focus, the first of each group too', async ({ page, context, browserName }) => {
    test.fail(browserName !== 'chromium', 'C-9024 records it (M-LID-COMPATIBILITY-01): Firefox and Safari 26 draw the ring where the group cuts it off');
    await open(page, DATA[0]);
    const decoder = await context.newPage();
    const { stops, problems } = await walk(page, decoder, 'Tab');
    const toggle = /^button\[data-(palette|thickness|metric|gran|window)=/;
    expect(stops.filter((k) => toggle.test(k)).length, 'toggles walked').toBe(23);
    expect(problems.filter((p) => toggle.test(p))).toEqual([]);
  });

  test('C-0206: in a fullscreen chart, Tab and Shift+Tab stay on what is shown, and Escape leaves it', async ({ page }) => {
    test.fail(true, 'C-0206 records it (M-LID-USABILITY-01): the focus goes on behind the fullscreen chart');
    await open(page, DATA[0]);
    await page.locator('button[onclick^="toggleFullscreen(\'summaryRTChart\'"]').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#tab-summary .chart-section')).toHaveClass(/chart-fullscreen/);
    const hidden = [];
    for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab']) {
      await pressTab(page, key);
      const f = await focused(page);
      if (f.hidden) hidden.push(`${key} to ${f.key}: ${f.hidden}`);
    }
    expect(hidden, 'stops behind the fullscreen chart').toEqual([]);
    await page.keyboard.press('Escape');
    await expect(page.locator('.chart-fullscreen')).toHaveCount(0);
  });

  test('C-0211: after the run, the info icon\'s text (when the dashboard closes) can be reached from the keyboard', async ({ page }) => {
    test.fail(true, 'C-0211 records it (M-LID-USABILITY-01): the text is a title on a span, shown to a hovering mouse only');
    await open(page, DATA[1]); // a finished run: the icon shows once the test has ended
    const icon = page.locator('#idleInfo');
    await expect(icon).toBeVisible();
    const text = await icon.getAttribute('title');
    expect(text).toContain('This dashboard stays open for review after the test ends.');
    const f = await tabTo(page, /idleInfo/);
    expect(f, 'Tab reaches the info icon').not.toBeNull();
  });
});
