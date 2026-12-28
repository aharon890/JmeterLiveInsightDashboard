# Export & Snapshot

## Export Snapshot HTML

The **"Export Snapshot"** button in the footer downloads a self-contained HTML file with all current dashboard data embedded as JSON.

![An exported snapshot opened from disk, with the SNAPSHOT badge in place of LIVE](../images/snapshot.png)

### What's Included

- All 4 tabs: Summary, Timeline, Samplers, Errors
- Fully interactive charts (zoom, pan, legend toggle) via embedded ECharts
- Sampler statistics table and error table fully rendered
- Current dark mode setting preserved
- Filter state (palette, line thickness, metric selection)
- All cumulative data at the time of export
- The state of the run, under the test's name: "Status when saved: Running", Stopping, Ended or Connection lost. Only the numbers and the SLA badge of an Ended run are final. From a page whose updates are paused it adds since when: "Status when saved: Ended, updates paused since 10:11:12, not the final numbers". The numbers are then those on the screen, so the finished test can have more samples and another SLA badge. A page paused only after the end holds every number and says "Ended". When JMeter was gone before you pressed Pause Updates, the time is that of the last update, as in the header

### What's Not Included

- Live SSE connection (snapshot is static)
- Test controls (Stop/Pause buttons)
- Future data (snapshot captures the moment of export)
- Window and Granularity selectors: the snapshot draws every stored point (the 2-second slots of the last `live.dashboard.window.max`, 1-minute points before that)
- The Σ Total pill, filter presets, the Columns menu and Show/Hide Children
- Per-sampler detail charts and the trend arrows on the metric cards

The snapshot's error table lists up to 100 error records (all the server keeps at the default `live.dashboard.error.samples.max`); the live table shows 50. The ⓘ beside its heading says so.

### File Details

| Property | Value |
|----------|-------|
| Format | Self-contained HTML |
| Dependencies | None: works offline, no server needed (one exception below) |
| Filename | `live-dashboard-snapshot_2026-03-31T12-30-50.html`, with the time of the export in UTC |
| Size | Typically 1-5 MB depending on data volume |

**The exception.** The page takes its copy of the charting library when it opens, and writes it into the file. If it could not get the copy then, and JMeter cannot be reached at the export either, the file links to the library on a public server instead (`cdn.jsdelivr.net`). The tables of such a file still open offline; its charts need the network.

### Use Cases

- Share test results with team members who don't have JMeter access
- Archive test results for later review
- Attach to bug reports or performance review documents
- Compare snapshots from different test runs side by side

## Copy Summary as HTML

The **"Copy Summary"** button in the footer copies an HTML table to the clipboard containing the state of the run ("Status when saved: Running", as in the snapshot) and all 8 metric card values.

### Clipboard Contents

Two representations are written to the clipboard:

| Format | Content |
|--------|---------|
| `text/html` | Formatted table with the test name as caption |
| `text/plain` | Simple key-value pairs as plain text |

### Paste Targets

The HTML table is formatted for direct pasting into:
- Confluence pages
- SharePoint documents
- Email reports (Outlook, Gmail)
- Wiki pages
- Google Docs

![The table Copy Summary puts on the clipboard, as an HTML editor renders it](../images/copy-summary.png)

## CSV Export

Two CSV export buttons are available:

### Sampler Statistics CSV

- **Location:** Samplers tab toolbar
- **Filename:** `live-samplers_<timestamp>.csv` (`snapshot-samplers_<timestamp>.csv` from a snapshot)
- **Columns:** All 14 columns (Sampler, # Samples, Errors, Error %, Average, Median, 90% Line, 95% Line, 99% Line, Min, Max, Throughput, Received KB/sec, Sent KB/sec)
- **Throughput:** always per second, with five decimals and without a unit, as JMeter's Aggregate Report saves its table
- **Scope:** All samplers including hidden rows and columns. The Σ Total row is not included

### Error Details CSV

- **Location:** Errors tab toolbar
- **Filename:** `live-errors_<timestamp>.csv` (`snapshot-errors_<timestamp>.csv` from a snapshot)
- **Columns:** 6 columns (Time, Sampler, Response Code, Response Message, Failure Message, URL). Time is the start of the failed sample, in UTC
- **Scope:** The error records the server keeps: the latest `live.dashboard.error.samples.max` (default 100), including those past the 50 the table shows

### CSV Format

- UTF-8 encoding
- Quoted fields with escaped double quotes
- Header row included
- The error CSV's Time column is UTC with milliseconds (`2026-03-31T12:30:50.123Z`); the Errors tab shows local time (or elapsed time, with the Elapsed toggle)
- The timestamp in a CSV's or a snapshot's file name is the time of the export, in UTC to the second, with dashes in place of colons (`2026-03-31T12-30-50`)

## PNG Chart Export

The Summary response time chart and the five Timeline charts have a **Save PNG** button on their card, beside Fullscreen.

![A chart card with Save PNG and Fullscreen at its top right](../images/chart-card.png)

| Property | Value |
|----------|-------|
| Format | PNG |
| Filename | `echarts.png` for every chart, with no time in it: rename the file if you save several |
| Resolution | 2x pixel ratio (retina quality) |
| Scope | The individual chart, including legend and axis labels; on the Timeline too, where the charts are linked |

Available on all Timeline charts and the Summary response time chart, in the live dashboard and in a snapshot. The error charts and the per-sampler mini-charts have no PNG export.

## Tips

- Export the snapshot **after** the test has ended (the status reads Ended), with updates not paused, and before you close or reload the tab: it then holds every request the dashboard received. After Shutdown the status can read Connection lost instead of Ended, as JMeter is gone; the open tab still exports. A snapshot saved while the test runs leaves out the last requests, often the slowest ones, so it can say SLA PASS where the finished test says SLA FAIL.
- The snapshot HTML works on any machine with a modern browser — no JMeter or server required.
- Use Copy Summary for quick status updates in team communication channels.
- A CSV file says nothing about the state of the run: export it after the end, with updates not paused.
- CSV exports include hidden data, so you can hide columns in the UI for presentation while still exporting complete data.
