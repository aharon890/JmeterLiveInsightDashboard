# TODO — Known Issues & Future Work

## Port Management (needs careful design)

- Server MUST stay alive after JMeter exits so user can review the report in browser
- Server MUST be stopped when a new test starts (port reuse)
- JVM shutdown hook approach was tried and reverted — it kills the server when JMeter exits, preventing post-exit review
- The correct approach: only stop the server when starting a new test, NOT on JVM shutdown
- Port auto-increment (7566-7575) is the fallback for stale ports from killed processes
- Windows TIME_WAIT may hold port for 30-240s after server.stop() — auto-increment covers this
- Consider adding brief delay or port-probe between stop and start in testStarted()

## Known Bugs

### Each catch-up adds another window resize listener

Found in the 1.6.0 review, older than 1.6.0. `initCharts()` adds a `resize` listener on
every call (each catch-up, reconnect and theme toggle) and never removes the old one, so
a long-lived tab resizes its charts several times per window resize. Harmless until a tab
has reconnected many times.

### Open mini-charts ignore Palette, Metric and Granularity changes

Found 2026-10-19 in 1.6.2, reproduced, not fixed. The filter controls redraw the main
charts and the Samplers table (`debouncedRefresh`), not an expanded sampler's mini-charts,
and switching tabs doesn't redraw them either:
- Metric and Granularity: while the test runs they reach the mini-charts at the next
  update; after it ends, never (`refreshDetailCharts` skips an ended run), until the row
  is collapsed and re-expanded.
- Palette and custom colours: applied only when a mini-chart is built, so an open one
  keeps its old colour.

FEATURES.md and the Timeline tutorial describe the intended behaviour. Candidate: redraw
the expanded rows from `debouncedRefresh`, forced past the ended-run guard as
`refreshAfterBucket` does, and set the series colour on each redraw.

### The Clock/Elapsed toggle doesn't redraw the Errors table

Found 2026-10-19 in 1.6.2, reproduced, not fixed. `toggleTimeDisplay` redraws the charts
only. The Recent Errors table's Time column is rebuilt at the next update, and after the
test ends there is none, so the column keeps the old format until reload. FEATURES.md
describes the intended behaviour. Candidate: call `renderErrorTable` from the toggle.

### A snapshot's Throughput chart always draws Σ Total

Found 2026-10-19 in 1.6.2, reproduced, not fixed. With more than one sampler, the exported
snapshot adds the dashed Σ Total line to Throughput even when Σ Total was unchecked on the
live page, which leaves it out. The snapshot's Response Time chart follows the setting.
Candidate: give the snapshot's Throughput builder the same `samplerVisibility` check its
Response Time builder has.

### Dragging inside a Timeline chart moves the card instead of panning

Found 2026-10-19 in 1.6.2, reproduced in Chromium and Firefox, not fixed. The whole
Timeline card is `draggable` so cards can be reordered, and the browser starts that drag
as soon as the mouse moves inside the chart, so a zoomed chart never pans. The same drag
pans the Summary chart, whose card is not draggable. The Timeline tutorial describes
drag-to-pan. Candidate: let only the drag grip (left of the title) start the reorder.

### Distributed runs: the timeline is distorted under JMeter's default sample sender
- Totals, percentiles, errors and thread counts are correct across engines
  (Docker D9–D11). The *per-interval* charts are not, by default: remote engines
  send samples in batches of 100 (`mode=StrippedBatch`). Measured before slots
  followed sample end times, with two engines at ~45 samples/2s, samples per
  bucket read `2 0 0 0 0 0 200 0 0 0 100 100 0 0 0 100 115`.
- Slots now follow each sample's end time and stay open for one slot of grace,
  so a batch arriving within that lands in its own slots. A batch held longer
  goes into the oldest open slot and is counted in `lateSamples`. Not
  re-measured on a distributed run.
- `-Jmode=StrippedAsynch` on the controller sends samples as they happen and
  gives a true timeline (`4 18 34 45 40 44 50 41 …`), same totals.
- Under `-Jmode=DiskStore` an engine sends nothing until its test ends. The dashboard shows
  no samples and no threads until then; the totals and Max Threads are right once the
  samples are in.
- Under `-Jmode=Statistical` an engine sends one summary for up to 100 samples of a
  sampler. Samples, errors, error rate, average and throughput are right, as in JMeter's
  Aggregate Report. The rest is only as good as the summary, in JMeter too: min, max,
  percentiles and Apdex are made from each summary's average, there are no thread counts,
  codes or messages (its errors are `No response code`, one record a summary), and the
  charts draw a whole summary in the slot where it ended.

## Current Limitations (measured 2026-12-23 on 1.7.0; at 1,000 samplers on 1.4.0)

What LID costs JMeter, measured on 1.7.0 by the LID suite's L14 (`scripts/suite/l14-cost.mjs`, on demand):
the perf harness's own plan (`test-plans/perf/perf-harness.jmx`: 60 paced threads and 5 transaction
threads, 200 samples a second, 2 % errors) on JMeter 5.6.3 with its default heap (1 GB) and collector
(G1), Java 21, the dashboard on 127.0.0.1 with one headless Chromium tab open on it, against the same
plan without the listener in the same JMeter without the jar. Machine: a Windows 11 PC, Intel Core
i9-12900KF (24 logical processors), 64 GB, with two kind test clusters running beside the runs (the
whole host was 20 to 24 % busy on average during each run). The figures for 1,000 samplers were
measured by the perf harness (`scripts/perf/`) on the 1.4.0 jar and have not been measured again: the
scenarios that can (A1-max, A2-500, A2-1000, A2-1000-70m, B180, B720) run at up to 10 times this load,
unpaced, or for 3 to 12 hours.

### What LID costs JMeter at a small fixed load (1.7.0)
Three pairs of 300 s runs at 34 sampler names, back to back, alternating which ran first. The
processor figure moves with the host's other work (by about 0.1 % of one core between pairs); the
memory, throughput and response time figures do not.
- **Processor:** JMeter alone used 4.1 to 4.3 % of one core in the steady part of the run; with LID
  4.6 to 4.8 %. LID adds about 0.5 % of one core (0.47 to 0.58 over the three pairs), about 12 % of
  what JMeter itself uses at this load.
- **Throughput and response times:** unchanged. Samples with LID / without 0.9995 to 1.0001; the
  mean response time 0.998 to 1.007 of the run without (90.4 to 91.1 ms).
- **Memory:** JMeter's live set (after a full collection) 38 MB alone; LID adds 4.6 to 4.8 MB after
  5 minutes. No full collection, no OutOfMemoryError.
- **Browser:** three long tasks a run, the worst 68 to 73 ms; the tab's heap about 20 MB, 1,451 DOM nodes.

### Memory over 70 minutes at 104 sampler names (1.7.0)
One pair of 4,200 s runs at the same time, the live window at its default of 1 h:
- **Memory:** JMeter alone holds 34 to 38 MB all along. What LID adds grows by 0.19 MB a minute
  while the live window fills (6.5 MB after 5 minutes, 11.3 MB after 30, 17.0 MB after 60), about
  60 bytes a sampler name a 2-second slot, and then stays flat: 17.05 MB after 65 minutes. The
  frozen slots are 1,800 and one a minute once the window filled, as documented. No full collection,
  no OutOfMemoryError.
- **Processor, throughput, response times:** LID adds 0.24 % of one core in the steady part (4.8 %
  against 4.6 %; both runs at the same time), 0.31 % over the whole run (208 s of processor time
  against 196 s); samples with LID / without 1.0013, the mean response time 0.999 of the run without.
- **Updates:** about 11 KB a frame on the wire at 104 names (37 KB of JSON, 16 KB at most); 4 KB at
  34 names.
- **Browser:** the worst long task in 68 minutes 98 ms, the tab's heap 52 MB. A reload after 68
  minutes shows the charts again in 3.9 s (one 433 ms long task); the catch-up of 1,800 slots is
  18 MB of JSON, 6 MB on the wire; the tab's heap peaks at 78 MB.

### Browser at many samplers (1.4.0)
- Opening the Timeline tab at 1,000 samplers draws 5 charts x 1,000 series at once
  (~1.4 s long task). The Samplers table is 18,000 DOM nodes at that size.

### Reload after a long run at many samplers (1.4.0)
- Reloading after 1 h at 1,000 samplers takes ~34 s in the browser (one 4.5 s long
  task, 666 MB browser heap): the catch-up carries 1,800 slots x 1,000 samplers.
  Serving it no longer costs JMeter heap (streamed). Options: send the 2 s tier for
  a shorter recent span and the 1-minute tier for the rest, or load history lazily.

### JMeter heap at many samplers (1.4.0)
- At 1,000 samplers the plugin holds ~150 MB after 1 h (live set measured with
  mixed GCs; JMeter alone ~40 MB): at the budget, with the default 1 GB heap.
  Whether it stays flat after the 1 h window fills is not proven at that size (only 10 min of
  data past the hour). The 1-minute tier adds ~3 MB per hour at 1,000 samplers.

### Not measured yet
- Runs longer than 3 h (12, 24 h). Memory is bounded by design (fixed 1 h live
  window, 1-minute whole-run tier), with one exception on a distributed run: for Max
  Threads each engine keeps an entry for every second in which a sample of its ended,
  until the test ends (worked out, not measured: about 300 KB an hour an engine, so
  about 70 MB for 10 engines in 24 h). 3 h runs at 30 and 100 samplers met every
  criterion (2026-10-03, 1.4.0), but nothing longer has completed.
- Update size at 1,000 samplers is ~10.5% of the old size at p50 (84 KB on the
  wire), just above the 10% target; max 130 KB (1.4.0).
- On 1.7.0: the processor ceiling with no pacing (A1-max), 500 and 1,000 samplers (A2-500,
  A2-1000), and 3 h and 12 h runs (B180, B720).

## Design Constraints (deliberate)

### Percentiles are exact only up to 10 s — fixed, not configurable
- `ExactHistogram` keeps one counter per millisecond up to 10,000 ms, so every
  percentile under 10 s matches the Aggregate Report exactly. Above that,
  counters are 0.1% wide and a percentile reads at most 0.1% low (a true p99 of
  23,456 ms shows somewhere in 23,433-23,456).
- The bound caps memory, and raising it costs most in an overloaded test, where
  slow responses spread widely — while heap at 1,000 samplers is already at its
  budget. A 60 s bound would cost up to ~3x per histogram that reaches it.
- No setting: nobody would know to change it. The 0.1% shows in one place: a P95
  above 10 s that is over an SLA limit, or over 80% of it, by no more than that
  gets the verdict below it. The docs say so (FEATURES, "SLA Evaluation").

### A live row can hold one sample more in one number than in another — not fixed, by decision
- Every sample is counted without a lock, so that the threads of the test never wait for one another and the
  measured times stay true. A row is read the same way: its count first, then the percentiles, then the sums
  behind Throughput, KB/sec and the mean latency. A request that ends in between is in the later numbers only.
- Measured on 2026-12-27 (8 users, an update every second): 4 of 1,460 rows in 2 of 5 runs of 30 s, and the
  Σ Total row in 2 of 5. It was always one sample, 0.15 to 1.15 % too much, for one update, and the last
  update was right in 5 of 5. JMeter's own class behind the Aggregate Report does the same when it is read
  during a run.
- Reading the sums before the percentiles would only make it rarer, and a lock would be waited for by every
  request of every user. The LID suite allows a row's mean latency and connect time that one sample
  (LID-L2-051 and LID-L2-052).

### Stop and Shutdown do not work on distributed runs — not fixed, by decision
- Verified with a real two-engine run (Docker): `/api/stop` returns
  `200 {"status":"stopping"}` and the engines run to their scheduled end.
  `StandardJMeterEngine.stopEngine()` acts on a static singleton that only a
  *local* engine sets; on a controller driving `-R` engines it is null.
- `/api/stop-now` would `System.exit(0)` the controller. Not run; from reading
  the code, the remote engines would keep generating load.
- Deliberately left alone: the plugin is a reporter, and distributed test
  control is documented as unsupported in the release notes. The dashboard's
  job on a distributed run is correct numbers, which it now gives.

### SLA stays two global thresholds — no rule engine, by decision
- The dashboard is a live view for a person watching a test, not a pass/fail
  gate. The two optional thresholds (`sla.default.p95`, `sla.default.errorRate`,
  both off by default) give the reference lines and badges that viewer needs.
- A per-sampler rule language was planned (a parser, per-sampler rules,
  sustained-violation timers, WARN-progress display) and dropped as over-engineering.
  The existing browser notification on an SLA FAIL stays.
  Pass/fail gating belongs to the post-test report or CI, not the live view.

## Ideas (not started)

### Filter samplers by type, not only by name
- Raised 2026-10-11. Let the operator show or hide samplers by kind ("HTTP
  samplers only", "hide every JSR223") alongside the name-based hide patterns.
- To check first: an HTTP sampler's result is an `HTTPSampleResult`, but JSR223,
  Debug and JDBC results are all plain `SampleResult`. The type would have to
  come from the sampler that produced the result (the sampling thread's current
  sampler at `sampleOccurred`), not from the result itself.

### Check the charts' numbers against JMeter, not only the table
- Raised 2026-10-11. D13 compares the table: TOTAL and every sampler row at the
  end of the run. D15 now compares the Timeline's points at 6s/10s/30s/1m with
  JMeter's numbers per clock period: Average, Max, throughput and error % for each
  sampler and the total, and P95 at 1m, which the page takes from the 1-minute
  slots. Transaction steps are left out. No check compares the single 2 s slots,
  their percentiles, or the error summary behind the pie and bar. Extend the
  checks to them. Group the JTL rows by the slot holding their
  end time (start + elapsed + idle), run JMeter's `SamplingStatCalculator` over
  each group, and compare TOTAL and every sampler field by field. Rates per slot
  are count or bytes divided by the slot width, as JMeter's over-time graphs do.
- Measured 2026-10-11 on a run with transactions, an assertion failure and a
  hidden sampler: 3,375 values in 17 slots, all equal to JMeter's except 37, all
  on one transaction step. Not a bug: a deliberate rule the check has to expect.
  - A step of a transaction that generates a parent sample is charted in the
    slot where its transaction ended (`LiveAggregator.addSample`), so a
    transaction and its steps share an interval. JMeter's HTML report draws each
    step at its own end time. Kept by decision: run-level numbers are unaffected,
    and JMeter hands over the steps only when the transaction finishes. A slot
    closes one slot after it ends, so a step that ended 2-4 s before its
    transaction could not go back into its own slot anyway.
- The 1-minute slots matched too, but that run fit in one minute; checking that
  tier needs a run of a few minutes.

### Security hardening: binds beyond loopback, framing, CSV formulas
- Raised 2026-10-11 by the pre-public review.
- **Fixed 2026-11-21, on a loopback bind: DNS rebinding and cross-origin reads.**
  - Measured 2026-10-11 against a real run on the default `localhost` bind, sending the
    requests a hostile page would send. No handler read the `Host` header: `GET /` with
    `Host: attacker.example:<port>` was served, stop token included, and a
    `POST /api/stop-now` with that host and the token answered 200; JMeter exited a second
    later with exit code 0. Every JSON response, the SSE stream and the error responses
    carried `Access-Control-Allow-Origin: *`, so any page open in the operator's browser
    could read the test name, sampler names (often internal URLs) and error messages.
  - Now a loopback bind answers only to `localhost`, `127.x.x.x` and `[::1]`, on any port,
    so SSH tunnels keep working, and answers 403 otherwise (`DashboardServer.hostChecked`).
    webpack-dev-server and Vite defend the same way. No response carries the CORS header;
    curl and scripts are unaffected, since only browsers enforce CORS.
  - Chosen with it: a reverse proxy in front of a loopback-bound dashboard has to send
    `Host: localhost`. There is no `live.dashboard.allowed.hosts` opt-in; nobody has asked
    for one.
- Still open:
  - **A bind beyond loopback has no Host check, and a login only when asked for.** On
    `0.0.0.0` or a named interface the dashboard is reached by whatever name the network
    gives the machine, so `http://loadgen01:7566` keeps working.
    - Since 2026-11-22 `live.dashboard.access.token` gives it an access link, the way
      Jupyter does it: the start line of `jmeter.log` prints the address with `?token=...`,
      opening it once sets a cookie, a script sends `Authorization: token <token>`, and a
      request without the token gets 401 on every path. Docker checks D16a-e pin it
      against real JMeter. A token that is set is asked for on every bind, localhost
      included: a proxy or a tunnel in front of a localhost dashboard writes its own
      Host header.
    - Known limits of the link: an empty value counts as not set (JMeter drops
      `-Jname=`); a token of your own is readable in every run's `jmeter.log`; the
      browser JMeter opens gets the link as a command-line argument.
    - Still open: it is off unless asked for. Not set, anyone who can reach the port can
      read and stop the run, and the log warns at start. Making the link the default
      beyond localhost waits until the tools that open dashboards pass the token (perf
      hub's Live link, the test beds' runners and Jenkins links).
    - The token is not encryption. HTTPS is not planned: the plugin embeds the JDK's
      plain HTTP server.
  - Not verified: the browser half. Chrome's Local Network Access should block a public
    page reaching loopback, or ask first; Firefox and Safari were not checked.
- **Fixed 2026-12-26: framing.** The page sent neither `X-Frame-Options` nor a
  `frame-ancestors` policy. Confirmed 2026-12-23 on real runs: a page served from the same
  computer (in Firefox any page) showed the dashboard in an invisible frame, and one click and an
  OK stopped the run or ended JMeter. The access link did not help against a page of the same
  host name, whose frame carries the link's cookie.
  - Now the page answers with `frame-ancestors 'none'` and `X-Frame-Options: DENY`
    (`DashboardServer.handleDashboard`). The LID suite's checks LID-L10-022 to -025 hold it in a
    real browser.
  - Chosen with it: no page may frame the dashboard, and no setting allows one. perf hub, the
    test beds and Jenkins open it by a link, which is no frame.
- One more item from the same review, recorded as the review states it: **CSV formulas.** Neither
  CSV export (samplers, errors) neutralises a cell that starts with `=`, `+`, `-` or `@`. An
  error message from the system under test can then run as a formula when the file is opened in a
  spreadsheet. Candidate: prefix such text cells with `'`, as OWASP recommends. To research: the
  prefix changes the text a developer reads, and numbers must be left alone.

### Playwright checks that pass when the page is broken

Measured 2026-10-17: each test below passed 3 of 3 runs with the page broken in
exactly the way it claims to check (`tmp/waits/breaks5.py`, not committed). Each
needs a check of the actual effect instead.

- `idle-timeout`: "shows DISCONNECTED when SSE connection drops" closes the connection
  quietly and accepts LIVE. Drop it with `/test/end-clients`, expect DISCONNECTED, run
  the page clock past 3 s, expect LIVE again.
- `live-updates`: "resume applies pending data" re-sends the data after Resume; "error
  shows in error table" looks for a 500 the opening data already has.
- `samplers`: "search filters rows" checks text that is there before searching. The
  snapshot's sort test only counts rows.
- `timeline`: "charts have PNG export toolbox" only checks the chart is visible.
- `sla` / `samplers`: the per-row SLA badge tests run on data with no SLA results, so
  every row says OK (the "fixture has WARN" comment is wrong).
- `filters`: "sampler filter pills rendered" expects 3 or more where there are 4.
- `interactions`: "All/None updates charts after test ends" passes without a redraw;
  "max 3 expanded enforced" tests a limit removed in PR #56.

The plan also listed exact card and Σ-row values, the 403 stop path, and fixtures
generated from a real Java run.
