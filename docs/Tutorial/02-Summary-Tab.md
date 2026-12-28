# Summary Tab

The default view when opening the dashboard. Provides at-a-glance test metrics that update in real-time.

![Summary tab: eight metric cards above the response time chart](../images/summary-light.png)

## Metric Cards

Eight cards arranged in a 4x2 grid. All update in real-time from cumulative server statistics.

### Row 1 — Primary Metrics

| Card | Value | Format |
|------|-------|--------|
| **Total Samples** | Running request count | Exact integer, grouped (12,345) |
| **Error Rate** | Percentage of failed requests | 2 decimal places (e.g., "4.05%") |
| **Duration** | Test execution time | HH:MM:SS format |
| **Max Threads** | Peak concurrent thread count; on a distributed run, of all engines together | Integer |

### Row 2 — Statistical Metrics

| Card | Value | Format |
|------|-------|--------|
| **Average Response Time** | Average response time | ms/s/min auto-adapted |
| **P95** | The exact 95th percentile of all samples (the Aggregate Report's TOTAL row) | ms/s/min auto-adapted |
| **Throughput** | Overall request rate, in the unit JMeter's Aggregate Report picks: per second, per minute below 1 a second, per hour below 1 a minute | One decimal, written as JMeter writes it ("49.8/sec", "46.3/min", ".5/hour") |
| **Total Errors** | Running error count | Integer |

### Duration and Throughput Calculation

Throughput divides by the time from the first sample's start to the last sample's end, as JMeter's Aggregate Report does; a transaction ends after its pauses, also when they are left out of its time. Duration counts from the first sample: up to now while the test runs, and to the last sample's end once it has ended.

### Trend Arrows

Six cards show directional trend arrows comparing the current cumulative value to the previous update:

| Card | Good Direction |
|------|---------------|
| Total Samples | Up |
| Error Rate | Down |
| Average Response Time | Down |
| P95 | Down |
| Throughput | Up |
| Total Errors | Down |

Arrows are color-coded: green for favorable change, red for unfavorable change.

### Error Card Highlight

The Error Rate card switches to a red-tinted style when the error rate exceeds 0%.

## Apdex Badge

The header displays an Apdex (Application Performance Index) badge computed from cumulative data, exactly as JMeter's HTML report computes it:

![Dashboard header with the SLA and Apdex badges at the right](../images/header.png)

**Apdex = (Satisfied + Tolerating/2) / Total**

| Condition | Definition |
|-----------|-----------|
| Satisfied | Successful sample, response time <= T |
| Tolerating | Successful sample, response time > T and <= F |
| Frustrated | Everything else, including every failed sample |

Total is every sample the report counts for its Apdex Total: a transaction's steps, redirect hops and embedded resources as well as the samples that hold them, so it covers more samples than the Σ row. A transaction that sampled nothing in an iteration is left out, as the report leaves it out.

T and F are JMeter's report thresholds (`jmeter.reportgenerator.apdex_satisfied_threshold`, 500 ms, and `jmeter.reportgenerator.apdex_tolerated_threshold`, 1500 ms), so the badge and the HTML report agree. Hover the badge to see the thresholds in use.

The badge shows the score from 0.00 to 1.00, with no rating word. Its color says how good the score is:

| Score | Color |
|-------|-------|
| Above 0.85 | Green |
| Above 0.70, up to 0.85 | Amber |
| 0.70 or less | Red |

The color follows the exact score and the badge shows two decimals, so a score shown as 0.85 can be green (0.854) or amber (0.846). The Apdex standard rates the score with two decimals, in words: Excellent from 0.94, Good from 0.85, Fair from 0.70, Poor from 0.50, Unacceptable below that.

Change both thresholds through JMeter's report properties, or override T for the dashboard only with `"-Jlive.dashboard.apdex.threshold=300"`. A T above F is refused: see [Configuration](10-Configuration.md#sla-and-apdex).

## Response Time Chart

A line chart duplicated from the Timeline tab for quick reference without switching tabs.

**Default metric:** P95 response time (configurable via the Metric toggle in the filter bar).

**Controls:**
- **Fullscreen** — expand to full viewport; click Exit Fullscreen to return
- **Legend toggle** — click a sampler name to hide/show its line
- **Zoom and pan** — mouse wheel to zoom; drag inside the chart to pan
- **Time range slider** — draggable slider at the bottom
- **PNG export** — download icon in the chart toolbox (top-right; hover shows "Save PNG")

The chart updates in real-time as data streams in. When the selected metric changes in the filter bar, both the Summary chart and the Timeline response time chart update.

## Tips

- Keep the Summary tab open during tests for a quick health check — the 8 cards cover the most important signals.
- The trend arrows help spot regressions mid-test without watching chart lines.
- Use [Copy Summary](09-Export-Snapshot.md) to capture card values for reporting.
