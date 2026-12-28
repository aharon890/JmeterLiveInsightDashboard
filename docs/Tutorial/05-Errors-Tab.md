# Errors Tab

Error breakdown charts and detail table for investigating test failures.

![Errors tab: errors by response code and by sampler, above the Recent Errors table](../images/errors-light.png)

## Error Charts

Two charts displayed side by side:

### Errors by Response Code (Pie/Donut)

- Donut chart showing how many errors there are of each type, named and counted as in the **Errors** table of JMeter's HTML report
- Labels shown when there are 8 or fewer types
- The labels and the legend shorten a name. The beginning that many names share is left out ("Non HTTP response code: " with the Java package and the word Exception, "Test failed: "), so a timeout reads `SocketTimeout/Read timed out` and a refused connection `Connect/Connection refused`. A name still longer than 28 characters is cut in the middle: `text expecte...ontain /PAID/`
- The hover tooltip shows the name itself, the count and the percentage

| The sample failed because | Its type |
|---------------------------|----------|
| the server answered with an error | the response code and message, e.g. `503/Service Unavailable` |
| no connection was made | JMeter's code and message, e.g. `Non HTTP response code: ...ConnectException/Non HTTP response message: Connection refused` |
| a check failed on a good answer (code 200 to 399), or on a sample without a code | the failed check's text, e.g. `Test failed: text expected to contain /welcome/`, or `Assertion failed` when it has none |
| there is no code, no message and no failed check | `No response code` |

- Every error counts once: a failed step of a transaction is counted, the Transaction Controller's own sample, which fails with it, is not. JMeter's report does the same.
- The chart names up to 100 types. A run that makes more (a Duration Assertion writes the measured time into its text, so every failure is a new type) has the later ones counted together as `Other errors`.
- A name longer than 200 characters is cut there, with "..." at its end (a JSON Assertion writes the whole answer it found into its text). Two texts that are alike up to the cut are one type here and two in JMeter's report.

![Errors by Response Code: a donut chart with one slice per type of error](../images/error-pie.png)

### Errors by Sampler (Bar Chart)

- Vertical bar chart showing the top 15 samplers by error count
- Per-sampler colors matching the filter bar color dots
- Sorted by count descending
- Sampler names truncated at 25 characters in axis labels, and to fewer in a narrow window; the tooltip shows the full name

![Errors by Sampler: one bar per sampler, in its chart color](../images/error-bar.png)

### Chart Controls

The error charts have no Fullscreen button. Hover a slice or bar to see its count.

Charts refresh automatically when switching to the Errors tab.

## Error Details Table

A table of individual error records:

| Column | Description |
|--------|-------------|
| **Time** | When the failed sample started: its own time in JMeter's results file, to find it there. A failed step inside a transaction has the step's own time |
| **Sampler** | Request label (truncated at 250px, hover for full name) |
| **Response Code** | HTTP response code with colored badge |
| **Response Message** | Response message text (truncated at 60 characters) |
| **Failure Message** | Why the sample failed when a check failed it: the assertion's text, as in the `failureMessage` column of JMeter's results file, e.g. `Test failed: text expected to contain /welcome/`. `Assertion failed` when a good answer (code 200 to 399) is an error without a text, also without an assertion in the plan: when an embedded file of a page failed, Response Message says so. Empty when the code and message already say it (truncated at 60 characters; hover for up to 200) |
| **URL** | The request URL that failed (truncated at 60 characters) |

### Error Count Display

The error count appears in two places:
- The section header above the table
- The Errors tab label (e.g., "Errors (42)")

### Error Sampling

The server retains up to **100 recent error samples** (configurable via `"-Jlive.dashboard.error.samples.max=100"`). The table shows up to 50 results, newest first by their Time.

Failed steps inside a transaction are listed too, beside the transaction itself, while **Total Errors** and the count in the heading and the tab label count the transaction only, as JMeter's Aggregate Report does during a run. So the table can have more rows than the count above it. The **ⓘ** beside the heading says the same: point at it, tap it, or reach it with Tab.

### CSV Export

Click **"Export CSV"** to download `live-errors_<timestamp>.csv` with 6 columns (Time, Sampler, Response Code, Response Message, Failure Message, URL). It holds the error records the server keeps (up to 100 by default), not every error of the run. Uses UTF-8 encoding with quoted fields.

## Sampler Filter Integration

The sampler pills in the filter bar do not apply to this tab. Both charts and the table always include every sampler's errors, whichever pills are checked.

## Edge Cases

| Scenario | Behavior |
|----------|----------|
| Zero errors | Tab shows empty charts and empty table — no layout issues |
| 100% errors | All charts render normally, all table rows show error data |
| Many types of error | Pie chart labels hidden when > 8 types; hover for values |

## Tips

- The pie chart quickly reveals which errors dominate — 500s, 404s, 503s and failed checks tell different stories.
- The bar chart identifies which samplers fail most, helping prioritize investigation.
- To look at one endpoint's errors, export the CSV and filter it by the Sampler column.
- Export the error CSV for sharing with developers who need the raw error data.
