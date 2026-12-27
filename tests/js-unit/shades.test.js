'use strict';
/*
 * The shades a chart colour is drawn in where it is too faint for the theme (docs/FEATURES.md, "Palette Selection").
 *
 * The bar is WCAG 2.1's 1.4.11, 3:1 against what a colour is drawn on: the chart card for a line, the sampler's button in
 * the filter bar for its dot. It is worked out here by WCAG's own formula from the colours in the page's stylesheet. The
 * other rules are the ones JMeter Web Insight Report holds its shades to: only what fails is swapped, a shade keeps its colour's hue, and no two colours of a palette become hard to tell apart, for
 * a colour-blind reader either.
 */
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { loadPage, PAGE_HTML } = require('./harness');

const page = loadPage();
const html = fs.readFileSync(PAGE_HTML, 'utf8');
const PALETTES = JSON.parse(JSON.stringify(page.PALETTES));
/** The chart card in each theme, read from the stylesheet: --color-bg-card, or the surface it takes. */
const variable = (block, name) => (new RegExp('--' + name + ':(#[0-9a-fA-F]{6})').exec(block) || [])[1];
const light = html.slice(html.indexOf(':root'), html.indexOf('body.dark-mode {'));
const dark = html.slice(html.indexOf('body.dark-mode {'), html.indexOf('body.cb-mode {'));
const CARD = { light: variable(light, 'color-bg-card') || variable(light, 'color-surface'), dark: variable(dark, 'color-bg-card') };
/** The button of a sampler in the filter bar, by its state: the colour its rule in the stylesheet gives it in each theme. */
const STATES = { on: '.checked', off: '' };
const BUTTON = Object.fromEntries(['light', 'dark'].map((theme) => [theme, Object.fromEntries(Object.entries(STATES).map(([state, suffix]) => {
  const rule = html.slice(html.indexOf(`.filter-sampler-list .sampler-pill${suffix}{`)).split('}')[0];
  let name = (/background:var\(--([\w-]+)\)/.exec(rule) || [])[1];
  for (;;) {   // a variable of the theme, or the light one it leaves as it is; one that names another is followed
    const value = (new RegExp(`--${name}:([^;]+);`).exec(theme === 'dark' ? dark : '') || new RegExp(`--${name}:([^;]+);`).exec(light) || [])[1];
    if (!/^var/.test(value)) return [state, value];
    name = /--([\w-]+)/.exec(value)[1];
  }
}))]));
const THEMES = [['light', false], ['dark', true]];
/** Colours drawn whatever the palette. */
const FIXED = { 'Active Threads': '#91cc75', 'the total line': '#333333' };

const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const lin = (v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
const out = (x) => { const c = Math.max(0, Math.min(1, x)); return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055); };
const luminance = (c) => { const [r, g, b] = rgb(c).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
function lab(c) {
  const [r, g, b] = c.map(lin);
  const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [X, Y, Z] = [f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047), f(0.2126 * r + 0.7152 * g + 0.0722 * b),
    f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883)];
  return [116 * Y - 16, 500 * (X - Y), 200 * (Y - Z)];
}
/* Machado, Oliveira & Fernandes 2009, severity 1.0, in linear RGB; the distance is CIE76's in Lab (D65). */
const EYES = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
};
const seen = (c, m) => { const l = rgb(c).map(lin); return lab(m.map((r) => out(r[0] * l[0] + r[1] * l[1] + r[2] * l[2]))); };
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('the formula gives WCAG\'s own figures', () => {
  assert.strictEqual(ratio('#000000', '#ffffff'), 21);
  assert.strictEqual(ratio('#767676', '#ffffff').toFixed(2), '4.54'); // the lightest grey WCAG lets pass at 4.5:1
  assert.deepStrictEqual(CARD, { light: '#ffffff', dark: '#1e293b' });
  assert.deepStrictEqual(BUTTON, { light: { on: '#f8fafc', off: '#f8fafc' }, dark: { on: '#111827', off: '#111827' } });
});

for (const [theme, isDark] of THEMES) {
  test(`${theme}: every palette colour, Active Threads and the total line at 3:1 or more on the chart card`, () => {
    const under = [];
    const check = (what, c) => { if (ratio(c, CARD[theme]) < 3) under.push(`${what} ${c} is ${ratio(c, CARD[theme]).toFixed(2)}:1`); };
    for (const [name, set] of Object.entries(PALETTES)) set.forEach((c, i) => check(`${name}[${i}]`, page.themeColor(c, isDark)));
    for (const [what, c] of Object.entries(FIXED)) check(what, page.themeColor(c, isDark));
    assert.deepStrictEqual(under, []);
  });

  test(`${theme}: every sampler's dot, and the total line's, at 3:1 or more on its button in the filter bar`, () => {
    const under = []; let dots = 0;
    for (const [name, set] of Object.entries({ ...PALETTES, 'the total line': [FIXED['the total line']] })) set.forEach((c, i) => {
      const dot = page.themeColor(c, isDark); dots++;
      for (const [state, button] of Object.entries(BUTTON[theme])) if (ratio(dot, button) < 3) under.push(`${name}[${i}] ${dot}, ${state}: ${ratio(dot, button).toFixed(2)}:1`);
    });
    assert.strictEqual(dots, 41);
    assert.deepStrictEqual(under, []);
  });

  test(`${theme}: only a colour under 3:1 is swapped, and a palette repeats none`, () => {
    for (const [name, set] of Object.entries(PALETTES)) {
      const drawn = set.map((c) => page.themeColor(c, isDark));
      set.forEach((c, i) => {
        if ([CARD[theme], ...Object.values(BUTTON[theme])].every((on) => ratio(c, on) >= 3)) assert.strictEqual(drawn[i], c, `${name}[${i}] passes and was swapped anyway`);
      });
      assert.strictEqual(new Set(drawn.map((c) => c.toLowerCase())).size, set.length, `${name} repeats a colour`);
    }
  });

  test(`${theme}: a shade keeps its colour's hue`, () => {
    for (const c of new Set(Object.values(PALETTES).flat())) {
      const to = page.themeColor(c, isDark);
      if (to === c) continue;
      const [a, b] = [lab(rgb(c)), lab(rgb(to))];
      if (Math.hypot(a[1], a[2]) < 5) { assert.ok(Math.hypot(b[1], b[2]) < 5, `${c} is a grey and its shade ${to} is not`); continue; }
      const turn = Math.abs((((Math.atan2(b[2], b[1]) - Math.atan2(a[2], a[1])) * 180 / Math.PI + 540) % 360) - 180);
      assert.ok(turn <= 20, `${c} turned ${turn.toFixed(0)} degrees to ${to}`);
    }
  });

  // The bar is the palette's nearest pair as published, and no more than a distance of 5: about twice the 2.3 an eye can
  // just tell apart. Published pairs are nearer than that already (#9a60b4 and #9661bc are 4.4 apart). Two of the dark
  // shades of High Contrast, 5.5 apart under deuteranopia, are nearer than any published pair of it (9.0) and well apart.
  test(`${theme}: no two colours of a palette become hard to tell apart, for colour-blind eyes either`, () => {
    const nearest = (set, m) => {
      let best = { d: Infinity };
      set.forEach((a, i) => set.slice(i + 1).forEach((b) => { const d = apart(seen(a, m), seen(b, m)); if (d < best.d) best = { d, pair: `${a} and ${b}` }; }));
      return best;
    };
    for (const [name, set] of Object.entries(PALETTES)) for (const [eyes, m] of Object.entries(EYES)) {
      const before = nearest(set, m), after = nearest(set.map((c) => page.themeColor(c, isDark)), m);
      assert.ok(after.d >= Math.min(before.d, 5) - 0.05, `${name}, ${eyes}: ${after.pair} are ${after.d.toFixed(1)} apart, the nearest as published, ${before.pair}, ${before.d.toFixed(1)}`);
    }
  });
}

test('the total line is the grey of JMeter Web Insight Report: #333333, and #e2e8f0 on the dark card', () => {
  assert.strictEqual(page.TOTAL_COLOR, FIXED['the total line']);
  assert.strictEqual(page.themeColor(page.TOTAL_COLOR, false), '#333333');
  assert.strictEqual(page.themeColor(page.TOTAL_COLOR, true), '#e2e8f0');
});
