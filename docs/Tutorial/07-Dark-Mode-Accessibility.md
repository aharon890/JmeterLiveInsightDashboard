# Dark Mode & Accessibility

## Dark Mode

Toggle via the **crescent/sun icon** in the header.

![Summary tab in dark mode](../images/summary-dark.png)

### What Changes

| Element | Light to Dark |
|---------|--------------|
| **Background** | White to dark grey |
| **Text** | Dark grey to light grey/white |
| **Cards** | White cards to dark cards |
| **Tables** | White rows to dark rows with subtle borders |
| **Charts** | Light canvas to dark canvas with adapted axis colors and grid lines |
| **Badges** | Standard colors to dark-appropriate tones |
| **Buttons** | Light background to dark background with light text |
| **Filter bar** | Light background to dark background |
| **Footer** | Light background to dark background |
| **Tooltips** | Unchanged: the Summary and Timeline chart tooltips are dark in both modes, the other charts' tooltips light |

### Behavior

- **Default:** OFF (light theme)
- **Toggle:** Click icon — CSS variables switch to dark palette
- **Icon changes:** Crescent (light mode) to sun (dark mode)
- **Charts reinitialize:** ECharts instances rebuild with dark-appropriate colors
- **Line colors:** a color too faint for the theme (under 3:1 against the chart card, or against its sampler's button in the filter bar) is drawn in a stronger shade: High Contrast's dark blue, green and red in lighter ones on the dark card, the default palette's pale yellow and green in darker ones on the white card. The Σ Total line is dark grey in the light theme and light grey in the dark one
- **Saved pictures:** Save PNG takes the chart card's background, so a picture saved in dark mode is dark
- **Persistence:** Saved to localStorage; survives page reload

## Colorblind Mode

Toggle via the **eye icon** in the header.

![Summary tab in colorblind mode: blue and orange in place of green and red](../images/colorblind-mode.png)

### What Changes

Swaps all semantic green/red colors to blue/orange:

| Element | Standard | Colorblind |
|---------|----------|------------|
| **PASS badge** | Green | Blue |
| **FAIL badge** | Red | Orange |
| **WARN badge** | Amber | Amber (unchanged) |
| **Error cards** | Red tones | Orange tones |
| **Error code badges** | Red tones | Orange tones |
| **Trend arrows (good)** | Green | Blue |
| **Trend arrows (bad)** | Red | Orange |

### Behavior

- **Default:** OFF
- **Toggle:** Click icon — body gets `cb-mode` CSS class
- **Icon:** looks the same whether the mode is on or off; the badge, card and trend colors show that it is on
- **Persistence:** Saved to localStorage

### Chart Line Colors

Colorblind mode does **not** affect chart line palettes. For colorblind-friendly chart colors, use the **Okabe-Ito** palette in the [Filter Bar](06-Filter-Bar.md).

## Combined Modes

Dark mode and colorblind mode work independently — all 4 combinations are supported:

| Mode | CSS Classes |
|------|-------------|
| Light + Standard | (none) |
| Light + Colorblind | `cb-mode` |
| Dark + Standard | `dark-mode` |
| Dark + Colorblind | `dark-mode cb-mode` |

## Keyboard

Tab goes from control to control, in the dashboard and in an exported snapshot. A list that can hold hundreds is one stop: inside it the arrow keys, Home and End move.

| Where | Keys |
|-------|------|
| **Samplers in the filter bar** | Arrow keys: the checkboxes and color dots. Space: tick or untick. Enter on a dot: its color picker |
| **Color picker** | Arrow keys: the swatches. Enter: pick. Escape: close |
| **Samplers table, a column header** | Enter: sort by it, again: the other way |
| **Samplers table, the rows** | Arrow keys, Home and End: the samplers. Enter: open or close its mini-charts |
| **A chart, its values** | Left and Right, Home and End: the values, with the hover box. Escape: close it |
| **A chart, its zoom** | + and -: zoom in and out around that value. Shift with Left or Right: move the part shown. 0: the whole run |
| **A chart, its legend** | Up and Down: the lines. Enter or Space: hide or show that line |

A chart shows its keys when Tab reaches it. A screen reader reads the chart's name and its keys, then each value as the hover box shows it, the time a zoom shows, and whether a line is shown or hidden. Save PNG and Fullscreen are read with their chart's name. After a click on a chart its keys are off, so that the arrow keys go on scrolling the page.

## Narrow Windows

The dashboard and an exported snapshot fit a window down to 320 px wide: a phone, or a laptop zoomed to 400 %. Up to 600 px the header, the tabs, the filter bar and the footer wrap, and the Errors tab's two charts stand one under the other. Only a table scrolls sideways, in its own box. In a window that is also under 500 px high, the header and the footer scroll with the page.

## Color Palettes

Chart line colors are controlled separately from semantic colors:

| Palette | Best For |
|---------|----------|
| **Default** | General use |
| **Okabe-Ito** | Colorblind users (deuteranopia/protanopia safe) |
| **High Contrast** | Presentations, printed screenshots |

Palette selection is in the [Filter Bar](06-Filter-Bar.md).

## Recommendations

| Audience | Suggested Settings |
|----------|-------------------|
| Screen viewing | Default palette, Medium lines |
| Colorblind users | Okabe-Ito palette + Colorblind mode ON |
| Presentations (projector) | High Contrast palette, Thick lines, Dark mode |
| Screen sharing | Dark mode, Thick lines |

## Snapshot Export

When exporting a [snapshot HTML](09-Export-Snapshot.md), the current dark mode setting is preserved. The exported file opens in the same theme.

## Tips

- Dark mode reduces eye strain during long test monitoring sessions.
- The colorblind toggle changes semantic colors (pass/fail) only — combine it with the Okabe-Ito palette for full colorblind support.
- All 4 mode combinations are tested and render correctly.
