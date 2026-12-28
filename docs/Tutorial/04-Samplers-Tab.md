# Samplers Tab

Detailed per-sampler statistics table with sorting, filtering, column control, and inline chart expansion. All values update in real-time.

![Samplers tab: the statistics table](../images/samplers-light.png)

## Statistics Table

### Columns (14 total)

| Column | Description | Format |
|--------|-------------|--------|
| **Sampler** | Request label with color dot and, when an SLA is set, its badge | Text (truncated at 350px, hover for full name) |
| **# Samples** | Total request count | Integer with comma separator |
| **Errors** | Failed request count | Integer |
| **Error %** | Error rate | Percentage (e.g., "4.05%") |
| **Average (ms)** | Average response time | Whole ms with comma separator (e.g., "1,077"), truncated as JMeter's Aggregate Report shows it |
| **Median (ms)** | 50th percentile: half of the requests were at least this fast | Whole ms with comma separator |
| **90% Line (ms)** | 90th percentile | Whole ms with comma separator |
| **95% Line (ms)** | 95th percentile | Whole ms with comma separator |
| **99% Line (ms)** | 99th percentile | Whole ms with comma separator |
| **Min (ms)** | Minimum response time | Whole ms with comma separator |
| **Max (ms)** | Maximum response time | Whole ms with comma separator |
| **Throughput** | Request rate, in the unit JMeter's Aggregate Report picks: per second, per minute below 1 a second, per hour below 1 a minute | One decimal, written as JMeter writes it ("15.2/sec", "46.3/min", ".5/hour") |
| **Received KB/sec** | Received kilobytes per second | Two decimals (e.g., "12.34") |
| **Sent KB/sec** | Sent kilobytes per second | Two decimals |

**Cumulative statistics:** The table always shows full-test cumulative values, not windowed data. This ensures consistent reporting regardless of the selected time window.

**While the test runs,** a row, or the Σ Total row, can now and then hold one request more in one number than in another, for example in Throughput and KB/sec but not yet in # Samples: the request that ended while the row was being read. The next update is right again, and so are the final numbers. The live numbers of JMeter's own Aggregate Report can do the same.

### Sigma Total Row

A synthetic aggregate row pinned at the top of the table with bold styling. Its values are not computed from the rows below. They are the server's statistics over all top-level samples, as JMeter's Aggregate Report computes its TOTAL row. Transaction children are not counted twice.

| Metric Type | Calculation |
|-------------|-------------|
| # Samples, Errors | Counted over all top-level samples |
| Average | Average of all top-level samples |
| Median, 90% Line, 95% Line, 99% Line | Exact percentile of all top-level samples (not an average of the samplers' percentiles) |
| Min, Max | Overall minimum and maximum |
| Error % | Total errors / total samples |
| Throughput, Received KB/sec, Sent KB/sec | Totals divided by the run's duration |

### SLA Badges

When an SLA is set, each sampler row shows an inline badge. Without one nothing is judged, and the rows have no badge.

| Badge | Condition |
|-------|-----------|
| **PASS** (green) | All metrics under 80% of threshold |
| **WARN** (amber) | At least one metric between 80% and 100% of threshold |
| **FAIL** (red) | At least one metric exceeds threshold |

Above 10 seconds a percentile reads up to 0.1% low, so a P95 that is over an edge by no more than that gets the badge below it: with a limit of 35,000 ms, a true P95 of 35,006 ms can read 34,987 and WARN.

![Sampler rows with PASS, WARN and FAIL badges, under a P95 SLA of 800 ms and an error-rate SLA of 10%](../images/samplers-table.png)

### Color Dots

Each sampler row includes a colored square matching its chart series color, providing visual correlation between the table and charts.

## Table Interactions

### Sorting

- Click any **column header** to sort ascending
- Click the **same header again** to sort descending
- Visual indicator (triangle) appears on the sorted column
- Throughput sorts by the rate itself, not by the text: 46.3/min stands below 1.2/sec
- With the keyboard: Tab to a header, Enter sorts by it

### Search / Filter

![The table toolbar: search box, Export CSV, Hide Children and Columns](../images/table-toolbar.png)

- A text input above the table filters rows by sampler name
- Matching is case-insensitive
- Non-matching rows are hidden (not removed)
- Clear the input to restore all rows

### Column Visibility

![The Columns dropdown with a checkbox per column](../images/column-menu.png)

- Click the **"Columns"** button to open a dropdown
- The 13 data columns are listed with checkboxes; the Sampler column is always shown
- Uncheck a column to hide it from the header and all data rows
- Re-check to restore it in its original position
- State persists in localStorage

### CSV Export

- Click the **"Export CSV"** button to download `live-samplers_<timestamp>.csv`
- Exports every sampler and all 14 columns, including rows and columns hidden in the table. The Σ Total row is not included
- Throughput is always per second here, with five decimals and without a unit (`.77131`), as the Aggregate Report's "Save Table Data" writes it, so the column can be sorted and compared
- CSV uses UTF-8 encoding with quoted fields

## Per-Sampler Detail Expansion

Click any sampler row to expand an inline detail panel with **3 mini-charts**.

### Expand/Collapse

- **Click row** — detail panel appears below the row
- **Click row again** — panel collapses
- **Keyboard** — Tab to the rows (one stop for all of them), the arrow keys, Home and End to the sampler, Enter to open or close it

### Chart Slots

The detail panel has 3 chart slots:

| Slot | Chart | Description |
|------|-------|-------------|
| 1 | Response Time | Per-sampler response time using the selected metric |
| 2 | Throughput | Per-sampler throughput over time |
| 3 | Error Rate | Per-sampler error rate with area fill |

### Behavior

- Charts update in real-time alongside the main charts, and follow the filter bar (Metric, Granularity, Palette, a sampler's own color) at once, after the run and while zoomed too
- Any number of samplers can be expanded at once
- Charts are arranged in a 3-column grid below the sampler row
- Mini-chart time labels count from the start of the test (30s, 2:15); after two hours they switch to the main charts' Clock/Elapsed format
- Zooming one mini-chart zooms all of them (every expanded sampler, all three KPIs); the zoom is not reset by live data updates, and the mini-charts hold still until you zoom back out to the whole run

![An expanded sampler row with its Response Time, Throughput and Error Rate mini-charts](../images/sampler-detail-row.png)

## Transaction Controller Hierarchy

Parent and child rows come from JMeter's own results, not from sampler names.

![A plan with both Transaction Controller modes: the steps of Checkout Transaction (Generate parent sample) are indented as its children and sort with the other rows; the Browse steps are ordinary rows](../images/samplers-transactions.png)

### Default Behavior

- Both parent transactions and child samplers are shown
- Child samplers appear with left padding (24px indent)
- Child rows include a tooltip indicating the parent name

### Show/Hide Children Toggle

- A **"Show Children" / "Hide Children"** button in the Samplers toolbar
- When hidden, child samplers are removed from the table
- When shown, children appear indented, in the table's sort order like any other row (they are not grouped under their parent)

### Detection

When a sample carries sub-results, as a Transaction Controller with "Generate parent sample" produces, each sub-result is shown as a child of that sample. Sampler names play no part: two samplers named `"Login Flow"` and `"Login Flow-Authenticate"` are not related unless one is a sub-result of the other.

## Name Truncation

Long sampler names are truncated with ellipsis at 350px width. The full name appears in a hover tooltip.

## Tips

- Use the search filter to focus on specific samplers during complex tests with many endpoints.
- Expand the 2-3 most critical samplers to watch their individual trends while the test runs.
- Column toggle is useful for presentations — hide technical columns and show only what matters.
- The Sigma Total row provides a quick overall health check — if the total P95 is climbing, something is degrading.
