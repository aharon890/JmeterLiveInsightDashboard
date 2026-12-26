/**
 * What the charts draw, read from the chart library's own options: each line's colour and width,
 * by chart and series name. A spec that checks a colour or a width the user chose (the colour
 * picker, the palette, the line thickness, after a reload too) reads it here rather than from the
 * filter bar's dot, which is drawn by other code than the lines are.
 */

/** { <chart id>: { <series name>: { color, width, type } } } for every chart the page has drawn. */
async function lineStyles(page) {
  return page.evaluate(() => {
    const out = {};
    for (const [id, chart] of Object.entries(S.charts)) {
      if (!chart || typeof chart.getOption !== 'function' || chart.isDisposed()) continue;
      const option = chart.getOption();
      if (!option || !option.series) continue;
      out[id] = {};
      for (const s of option.series) {
        if (s.type !== 'line') continue;
        out[id][s.name] = { color: s.itemStyle && s.itemStyle.color, width: s.lineStyle && s.lineStyle.width,
          type: (s.lineStyle && s.lineStyle.type) || 'solid' };
      }
    }
    return out;
  });
}

/** The series of one sampler on one chart: its own name, or its name with a suffix ("(Received)", "(latency)"). */
function seriesOf(charts, chartId, sampler) {
  const all = charts[chartId] || {};
  return Object.entries(all).filter(([name]) => name === sampler || name.startsWith(sampler + ' ('));
}

/** '#FF00FF' -> 'rgb(255, 0, 255)', as the browser reports an element's inline colour. */
function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

module.exports = { lineStyles, seriesOf, rgb };
