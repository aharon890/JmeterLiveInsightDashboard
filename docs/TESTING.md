# Testing

**Automation runs locally, except one fast check on GitHub.** `.github/workflows/ci.yml`
runs the smoke tier's static checks and Java unit tests, with the shaded jar
checked (`SKIP_WEB=1 ./scripts/test-smoke.sh`), on every push and pull request,
and CodeQL scans the code (decision of 2026-12-18). The browser layer, the Docker
E2E and the release check run nowhere else, so for them a local run is not a
preview of a verdict issued elsewhere; it is the only verdict there is.

That changes what a skipped layer means. With a full CI, skipping the container
layer locally would be a deferral. Here it is a gap that nothing closes, which is why the
tiers report SKIP separately from PASS and why the merge gate refuses to merge
when anything skipped.

| Tier | When it runs | Contents | Measured |
|---|---|---|---|
| **Smoke** | while developing, on demand | The page's functions in Node, Java fast tier + shaded jar, Playwright `@smoke` | ~40s |
| **Regression** | a feature is finished or a bug is fixed | The page's functions in Node, full Java, full Playwright, Docker E2E | ~3.5 min |
| **Merge gate** | before merging a PR to `master` | Reuses the green regression recorded for the same content; runs it only if there is none | seconds, or ~3.5 min |
| **Release check** | once per release, by the `_perf_release` skill, or on demand | Release version in pom and docs, the jar check, `@smoke` on Firefox and WebKit, Docker E2E with JMeter on Java 11, every `live.dashboard.*` setting in a real JMeter run of the jar (the LID suite's family L8), the life of a run in a real JMeter with the real page (family L7), what the six charts draw in a real JMeter run (family L3, charts), the exported snapshot held to the page in a real JMeter run (family L4), distributed runs on two engines under five sample senders (families L1, L2, L3, L7), what a stranger's request, page or text can do to a run (family L10), hard conditions on one JMeter: no sample, 500 sampler names, a run past the live window, a long pause, a browser clock 5 minutes off, readers that stop reading (family L12) | ~65 min |
| **Load plans** | on demand only, by hand | one long `.jmx` at a time | 20 min+ |

## The flow

```
develop  ──▶  ./scripts/test-smoke.sh          fast feedback, as often as you like
                     │
feature done ──▶  commit, then ./scripts/test-regression.sh   everything, including real JMeter
   or bug fixed     │
                     │
   push branch, open PR
                     │
   merge  ──────▶  ./scripts/merge-pr.sh        merge if that run covers this exact content
```

The regression runs **once** per content. A fully green run on a clean, committed
tree records that tree in `test-results/.regression-green`. The push gate and the
merge gate both accept it, so pushing and merging the same commit does not test it
twice. Any change — a new commit, or merging `master` in — means a new run.

Direct pushes to `main`/`master` are blocked by `.githooks/pre-push`, so work
reaches master through a PR and the merge gate.

### The merge gate

```bash
./scripts/merge-pr.sh            # infers the PR from the current branch
./scripts/merge-pr.sh 11         # or name it
./scripts/merge-pr.sh --squash   # merge strategy passes through to gh
```

It merges only on a fully green regression of the content being merged. It
refuses to start unless three things hold, each of which would otherwise let a
green run certify the wrong tree:

- the working tree is clean — uncommitted work is not in the PR;
- local `HEAD` matches the PR's head commit — otherwise you tested a different
  commit than the one being merged;
- the branch already contains `master` — otherwise you tested the branch, not the
  merge result, and any interaction with what landed since is unverified.

Together these make `HEAD`'s tree the merge result.
- **A green run already recorded for that tree** — usually the one you ran before
  pushing — is reused.
- **Otherwise the gate runs the regression itself.** It requires Docker so the
  container layer cannot skip, and merges only if every layer passed.

A run is recorded only when every layer passed with nothing skipped, on a tree
with no uncommitted or untracked changes.

Needs the GitHub CLI (`gh auth login` once).

## Running it locally

One command per tier:

```bash
./scripts/test-smoke.sh          # ~35s  : Java fast tier + shaded jar + Playwright @smoke
./scripts/test-regression.sh     # ~3.5m : full Java + full Playwright + Docker E2E
```

`scripts/test-smoke.bat` / `test-regression.bat` are thin Windows wrappers. Both
print a PASS/FAIL/SKIP summary and exit non-zero on failure, so they work as a
pre-push gate. If Docker isn't running, regression records the container layer
as **SKIP** rather than PASS — a skipped layer is not a green run.

```bash
SKIP_DOCKER=1 ./scripts/test-regression.sh    # deliberately skip the container layer
DASHBOARD_PORT=7601 ./scripts/test-regression.sh  # override the E2E's port
```

The Docker E2E defaults to port **7599**, not the dashboard's own 7566. Sharing
7566 put the test in competition with the developer's browser: a dashboard tab
left open holds an `EventSource`, keeps the server alive past its idle timeout,
and D5 then fails looking exactly like a product bug. It also refuses to start if
anything is already answering on its port, so a collision is reported up front
instead of surfacing as a puzzling D5 failure a minute later.

Individual layers, when you want to iterate on one:

```bash
node --test tests/js-unit/*.test.js                # ~3s, the page's functions
mvn test -DexcludedGroups=slow                     # ~20s
mvn test                                           # ~50s
mvn test -Dtest=DashboardServerTest                # one class
cd tests/playwright && npm run test:smoke          # ~7s
cd tests/playwright && npm test                    # ~27s
cd tests/playwright && npx playwright test live-updates.spec.js
bash scripts/run-docker-tests.sh                   # D1-D26, ~5.5m
./scripts/test-release.sh                          # the release check, ~65m
node scripts/suite/l8-settings.mjs                 # the settings (suite L8) in the local JMeter, ~8m
node scripts/suite/l7-lifecycle.mjs                # the life of a run (suite L7) in the local JMeter, ~4m
node scripts/suite/l3-charts.mjs                   # what the charts draw (suite L3, charts) in the local JMeter, ~4-5m a data set
node scripts/suite/l4-snapshot.mjs                 # the exported snapshot against the page (suite L4) in the local JMeter, ~3-4m a data set
node scripts/suite/distributed-runs.mjs            # distributed runs under five sample senders (suite L1, L2, L3, L7) in the local JMeter, ~5m
node scripts/suite/l10-security.mjs                # what a stranger can do to a run (suite L10) in the local JMeter, ~2m a data set
node scripts/suite/l12-hard-conditions.mjs         # hard conditions on one JMeter (suite L12) in the local JMeter, ~10-12m a data set
node scripts/suite/l14-cost.mjs                    # what LID costs JMeter (suite L14), on demand only: ~38m (3 pairs), --case long ~75m
node scripts/suite/l90-package.mjs                 # a published release as a user meets it (suite L90), on demand after a release: ~5m
node scripts/suite/l91-versions.mjs --cells java-11,webkit --out <new dir>   # versions and systems (suite L91), on demand: ~6m a Java, ~3m a browser
GATE_JMETER_HOME=<a JMeter folder> bash scripts/run-docker-tests.sh          # D1-D26 on a JMeter installed on this computer, no Docker
cd tests/playwright && PW_BROWSERS=firefox,webkit npx playwright test --grep @smoke
```

`scripts/test-release.sh` is never a regression layer: it needs Docker and
minutes every time, and it covers what doesn't change between commits, only between
machines and releases. It reports an unavailable layer as FAIL, not SKIP.
Every build (`build_plugin`) checks the jar it made (`assert_jar_sane`): the
dashboard files are in it, no other library's classes or signature files are, and
the manifest's `Implementation-Version` is the pom's. The tiers' static checks also
fail on a test plan that sets a `live.dashboard.*` property the plugin doesn't read.

A long plan on demand, when you actually want load signal. From Git Bash, a bare
`docker run` with mounts breaks (see Platform notes); the scripts use `docker_run`
and `docker_host_path` from `scripts/lib/common.sh` instead:

```bash
mkdir -p test-results/load
docker run --rm --user "$(id -u):$(id -g)" \
  -v "$PWD/target/jmeter-live-dashboard-1.7.0.jar:/opt/apache-jmeter-5.6.3/lib/ext/plugin.jar:ro" \
  -v "$PWD/test-plans:/test:ro" -v "$PWD/test-results/load:/results" \
  jmeter-livedashboard-test:5.6.3 \
  -n -t /test/spike-load-test-30min.jmx -l /results/out.jtl -j /results/out.log \
  "-Jlive.dashboard.bind=0.0.0.0" "-Jlive.dashboard.open.browser=false" \
  "-Jlive.dashboard.idle.timeout=10"
```

## Test inventory

**This section is the only place in the repo that states test counts.** They
used to be duplicated into `docs/Instructions.md`, `FEATURES.md` and `CLAUDE.md`,
including per-class and per-spec tables, and they went stale twice — the last
drift had three different totals in three files. Everything else links here.

| Layer | Count | Command |
|---|---|---|
| The page's functions in Node (smoke and regression) | 204 tests in 24 files: 36 laws, 48 on the charts (a choice on a chart kept, linked charts, the small charts, a card's drag, Save PNG, the labels under a chart) and 40 on the keyboard (the sampler list, the Samplers table and its Columns menu, the charts), each on the page and most on an exported file too (added 2026-12-28), 12 on the shades of the palettes, 3 on what the page and a saved file say about the run (added 2026-12-27), 19 planted faults, 2 that no test plan opens a port to the network (added 2026-12-24), 2 that the LID suite takes a run's steps from JMeter's calculator (added 2026-12-27), 13 on which sample holds a sub-result (added 2026-12-27), 3 on what a live update's sums may be (added 2026-12-27), 2 on the rates of a run in Statistical mode (added 2026-12-27), 3 on the Docker tools' ports, mounts and image (added 2026-12-27), 1 on the results file of the README's Docker helper (added 2026-12-28), 3 of the harness itself, 4 known differences shown as TODO, 1 that every fault names a law, 1 that every page fault of the LID suite finds its text in the page (added 2026-12-28); the docs truth, LID suite L11: 5 checks and 6 planted faults (added 2026-12-23) | `node --test tests/js-unit/*.test.js` |
| Java, fast tier (smoke) | 323 | `mvn test -DexcludedGroups=slow` |
| Java, full (regression) | 335 across 18 classes (`SlaRuleTableTest` counts each of its 65 table rows) | `mvn test` |
| Playwright `@smoke` | 34 | `npm run test:smoke` |
| Playwright full | 410 across 33 specs | `npm test` |
| Docker E2E | 33 checks, D1–D26 (with D1b, D2a, D2b, D3b, D16a–e) | `bash scripts/run-docker-tests.sh` |
| The settings, LID suite L8 (release check) | 98 checks over 76 JMeter runs, each judged again on a control run; 2 data sets (`--data-set 2`); added 2026-12-21 | `node scripts/suite/l8-settings.mjs` |
| The life of a run, LID suite L7 (release check) | 53 checks in 12 cases (15 JMeter runs, 14 processes; the page in headless Chromium), each judged again on a control case; 2 data sets (`--data-set 2`); added 2026-12-21 | `node scripts/suite/l7-lifecycle.mjs` |
| What the charts draw, LID suite L3 charts (release check) | 29 checks (LID-L3-062 to -090) over every line of the six charts at every metric and granularity, about 2,700 result lines a run (one real JMeter run; the page in headless Chromium, three tabs, two time zones); 2 data sets (`--data-set 2`); 20 planted page faults and 5 planted faults of the judge; added 2026-12-21 | `node scripts/suite/l3-charts.mjs` |
| The exported snapshot, LID suite L4 (release check) | 38 checks (LID-L4-001 to -038) over every card, cell, CSV line, error row, chart line, tooltip and label of the exported file against the page, about 1,400 result lines a run (one real JMeter run; the page and the file in headless Chromium; five exports: paused mid-run and four page states after the end); 2 data sets (`--data-set 2`); 37 planted page faults and 2 planted faults of the judge; added 2026-12-21 | `node scripts/suite/l4-snapshot.mjs` |
| Distributed runs, LID suite L1, L2, L3 and L7 (release check) | 10 checks (LID-L1-034 to -036, LID-L2-053 to -056, LID-L3-091, LID-L7-053 and -055) with the suite's own L1, L2 and L3, about 7,500 result lines over five real JMeter runs (two `jmeter-server` engines and a controller each, one a sample sender mode; the page in headless Chromium); 8 planted faults of the judge; added 2026-12-22 | `node scripts/suite/distributed-runs.mjs` |
| What a stranger can do to a run, LID suite L10 (release check) | 25 checks (LID-L10-001 to -025) in 3 cases (3 real JMeter runs on the default bind; the page, the exported file and another page's frame in headless Chromium), 21 judged again on a control (the same call with the right token or Host, a local server that allows CORS, the page with its tooltips and table cells unescaped, the dashboard without its framing headers), 4 known differences (C-0379 CSV formulas) each judged on the state its fix would bring; 2 data sets (`--data-set 2`); added 2026-12-23 | `node scripts/suite/l10-security.mjs` |
| Hard conditions on one JMeter, LID suite L12 (release check) | 36 checks (LID-L12-001 to -056, numbered by case) in 4 cases (4 real JMeter runs; up to six pages in headless Chromium and five raw readers at once), each judged again on a control (another case, or a page or moment where the condition was not reached), 3 known differences (C-0400 the browser's clock, C-0401 a minute left out of Full) each judged on the state a fix would bring; with the suite's own L1 and L2 over three of the runs, about 150,000 result lines a data set (most of them L2 over 500 samplers); 2 data sets (`--data-set 2`); added 2026-12-23 | `node scripts/suite/l12-hard-conditions.mjs` |
| What LID costs JMeter, LID suite L14 (on demand only, like the perf harness) | 11 checks (LID-L14-001 to -007, -011 to -014): case `fixed`, 8 result lines a pair over 3 pairs of real JMeter runs with and without LID (300 s, 200 samples a second, 34 sampler names); case `long`, 12 result lines over one pair at the same time (4,200 s, 104 names, a page reload at 4,080 s); each check shown failing on a planted fault: two real ones (`--plant leak`, `--plant burn`) and 10 recording faults (`--judge <dir> --recording-fault all`); added 2026-12-23 | `node scripts/suite/l14-cost.mjs` |
| The package, LID suite L90 (on demand, after a release) | 40 checks (LID-L90-001 to -071, numbered by group) in 7 groups: the released jar against GitHub's digest and a build of its tag (9), the licences inside it (4), the README's install on a clean JMeter (12, 14 or more real JMeter runs), `build.sh` from the source archive (3), the README's Docker command (6, 2 runs in a container), GitHub's side and every link (4), the documentation site in headless Chromium (2); each check judged again with its own fact spoiled and the 5 known differences as if repaired (`--self-test <dir>`); added 2026-12-24 | `node scripts/suite/l90-package.mjs` |
| Versions and systems, LID suite L91 (on demand) | 14 checks (LID-L91-001 to -014) over one cell a version: 8 on a gate cell (`java-<n>`, `installed`), 7 on a `plain-<n>` cell, 3 on a browser cell; each check shown failing on its own planted fault (`--self-test`); added 2026-12-24 | `node scripts/suite/l91-versions.mjs` |
| Coverage and mutation testing of `engine` and `server` (on demand only, like the perf harness) | JaCoCo's lines and branches per class, and PIT's mutants: killed, survived and not covered, per class; every engine mutant that survives has its reading in the design notes ("Coverage and mutation testing"); added 2026-12-23 | `node scripts/mutation-test.mjs` |
| **Total automated** | **949** | the page's functions + Java full + Playwright full; the Docker checks are counted in their own row |

Measured 2026-11-21; the page's functions added 2026-12-20, when Java and
Playwright were counted again (unchanged); `StartLineContractTest` (4) added
2026-12-21, and `SlaRuleTableTest` (71) with one test of the SLA thresholds in
`LiveDashboardListenerConfigTest` the same day; Playwright 213 to 235 the same day
(the controls with no direct check before: the colour picker, Save PNG, dragging a card,
the errors CSV, Copy Summary's values, the SLA notification's text, the connection states,
the saved preferences after a reload and the steps of Auto); Playwright 235 to 298 on 2026-12-21
(`accessibility.spec.js` and `keyboard.spec.js`, M-LID-USABILITY-01); 298 to 302 on 2026-12-23 (`exploring.spec.js`,
family L13, M-LID-EXPLORING-01) and to 305 on 2026-12-24 (the filter bar's focus ring, Firefox's cut stream, M-LID-COMPATIBILITY-01); Java 261 to 287 the same day (`FrozenBucketTest`, 20 more tests of the
engine and one of the access link's generated token, M-LID-SELFTEST-02: what mutation testing showed no test
held), and the ten Playwright checks of
`docs/TODO.md` that passed on a broken page repaired (the count unchanged). Rather than trusting the table,
regenerate it — the breakdown per class and per spec is one command each, which is why neither is
written down:

```bash
mvn test | grep 'Tests run:'                       # per class, then the total
cd tests/playwright && npx playwright test --list | tail -1          # full
cd tests/playwright && npx playwright test --list --grep @smoke | tail -1
```

If you add tests, update this table and nothing else.

## What the layers cover

- **Script modes** (`verify_script_modes` in `scripts/lib/common.sh`) — both
  tiers first check that every tracked hook and `.sh` is committed 100755.
  Windows runs everything through `bash` and never notices a wrong exec bit;
  a Linux/macOS clone gets "Permission denied" — or, for `.githooks/pre-push`,
  a silently disabled hook. `./scripts/install-hooks.sh` repairs what this
  reports. The same step checks that every test plan references only this
  plugin's classes (`verify_test_plan_classes`), and that no script runs a
  bare `docker run` (`verify_docker_path_handling`): under Git Bash its
  container paths get rewritten into Windows paths.
- **The page's functions in Node** (`tests/js-unit`) — the pure half of
  `index.html` without a browser, the way WIR's `test-plans/js-unit/harness.js`
  loads its report. `harness.js` runs the page's one inline script, cut where the
  HTML tokenizer cuts it, in a fresh context; the DOM calls the script makes while
  loading (listener registrations, never fired) are swallowed, and any later DOM
  call throws, so a test that drifts into drawing fails by name.
  - **Laws, not a second implementation** (`relations.js`): the grouping of chart
    points keeps the sample count, the maximum and the weighted mean; a point is
    one clock period at its start; a closed period never changes; Auto, the window
    start, the older minutes and the seam minute (G1–G13); every number, time and
    text format reads back within its last digit, also for a German reader
    (F1–F16); the column decoder gives back every name and value it was sent
    (D1–D6). Each law must compare at least a set number of values, so it cannot
    pass on nothing.
  - **The page with its charts** (`chart-page.js`): the whole page and the file it exports, in a small HTML
    document of its own (`small-dom.js`) over the ECharts the page ships, which lays a chart out in Node too.
    For what the page decides about a chart: its zoom and hidden lines, what it hands the linked charts, what
    a click, a drag and a key do. It draws no hover box and knows no CSS: what a box says, and what fits a
    window, is Playwright's. Something the small document does not know throws, so no test passes on it.
  - **The shades** (`shades.test.js`): in each theme every palette colour is drawn at 3:1
    or more on the chart card, and so is its dot on the sampler's button in the filter bar;
    only a colour under that is swapped, a shade keeps its colour's hue, and no two
    colours of a palette become hard to tell apart, for colour-blind eyes either. WCAG's
    formula is worked out in the test.
  - **JMeter's own words for a rate** (F16): the throughput formats are held to
    `data/jmeter-rates.json`, about 300 rates with the text of the Aggregate Report's
    Throughput column and of its saved table. `JMeterRateTextsTest` makes every text again
    with JMeter's own classes, so the list cannot be somebody's reading of them.
  - **The data** (`generate.js`): 150 runs from a seeded generator (intervals of
    1 to 5 s, sparse samplers, pauses, live and ended), 11 hand-made edge runs, and
    three real catch-ups in `data/`, recorded from real JMeter with the real jar
    (the Docker gate's plain run, and the formats and minutes runs of
    `test-plans/suite-l3-formats.jmx`). About 900,000 comparisons, in a few
    seconds. `JS_UNIT_SEED=<n> JS_UNIT_RUNS=<n>` explores other seeds; a failure
    names its seed.
  - **The red proof stays in the gate** (`planted-faults.js`): 19 one-line
    changes of a copy of the page's script, eight of them grouping rules (two the
    page really had: grouping by position, a rate over the slots present), and
    each must turn its laws red on every run. An anchor must occur once in the
    script, because the exported snapshot holds copies of some formatters.
  - **Known differences** (`known.js`): a case that waits as a candidate of the
    master test plan is left out of its law and shown as a TODO test, which
    fails until the page changes.
  - **The docs are true** (`docs-truth.test.js`, LID suite L11, after WIR's W27):
    every `live.dashboard.*` name in README.md and `docs/` is one the plugin reads
    (L11-001), every property it reads is named in some page (L11-002), README's
    table and Tutorial 10 each list all of them and nothing else (L11-003), with
    the code's defaults (L11-004), and the listener panel's fields, labels and
    defaults are as README and Tutorial 10 say (L11-005). The names and defaults
    are read from the sources, not from a list kept in the test. Six planted
    faults, one text change each, must turn their check red.
    `LID_DOCS_TRUTH_JSONL=<file>` appends one result line per check.
- **Java unit** (`src/test/java`) — aggregation, bucketing, percentiles, the
  HTTP server and its lifecycle, config precedence, and the GUI's
  element↔field mapping. `StartLineContractTest` holds the start line
  (`Live Dashboard <version> started: <address>`) to the programs that read it
  from `jmeter.log`: perf hub takes the version, the test beds' `run-jmeter.sh`
  the address, D16b the access link. Each reader's expression, copied from its
  own repository with its commit, is in
  `src/test/resources/contracts/start-line/readers.json`, beside two real
  `jmeter.log` files of the Docker E2E that the readers' own tests read as
  copies. A reworded line fails it: reword it only together with its readers.
  `BrokenOffRunTest` starts a JVM of its own for each case, with JMeter's own engine
  and the dashboard in it, and waits for its end: a test that JMeter breaks off (a
  Thread Group it cannot start, a listener that fails) must not keep JMeter alive.
- **Playwright** (`tests/playwright`) — the dashboard UI against a mock SSE
  server that serves the *real* `index.html`. The specs cover every tab, plus
  what the page does between runs (`run-transitions.spec.js`).
  `timeline-grouping.spec.js` holds the definition of a grouped Timeline point
  as a small reference implementation and checks every point against it, on
  fixed runs and on seeded random ones.
  The controls are each held by what they produce, on two data sets (the fixture
  and `setup/run-data.js`): the colour a picked swatch gives every line, square and
  bar of its sampler (`setup/charts.js` reads the charts' series); the image Save PNG
  downloads (its size, background and line colour); the order a drag leaves, also
  after a reload; the errors CSV and Copy Summary's text, cell by cell; the
  notification's title and body (a recorder in place of `Notification`); the badge
  through CONNECTING, CONNECTED and LIVE, and DISCONNECTED with its 3 s retry on the
  page clock; every saved preference after a reload; and at each of Auto's
  boundaries, the step its point count gives. Each check was shown failing on a
  planted fault in the page (M-LID-DISPLAY-04).
  `theme-colours.spec.js` reads the colours the browser really drew, on the page and in
  the snapshot, for each palette right after its own button and right after the theme
  button; `sampler-bar.spec.js` holds the three rows of the sampler list, its scroll
  bar, "Show all (N)" and the color picker over it, with 300 samplers, at the exact edge,
  by keyboard, zoomed out to 67 %, and in a browser started with a larger minimum font size of its own
  (Chromium and Firefox; Playwright's WebKit has no such setting).
  Readable and usable (M-LID-USABILITY-01): `accessibility.spec.js` runs axe-core
  (the dev dependency `@axe-core/playwright`, MPL-2.0, used by the tests only and
  never shipped) with the WCAG 2.1 A and AA rules over seven states of the page, in
  the four colour modes, at 1280x720, 1920x1080 and 390x844, on the fixture and on
  `manySamplersCatchup()` (300 samplers, a dozen names over 100 characters with
  markup and non-ASCII letters), and fails on any serious or critical result that no
  known candidate explains; it also checks that nothing of the header, the tab bar
  and the footer lies outside the window, down to 320 px and with a long test name, on the page and in an
  exported snapshot, and that the long names arrive whole.
  `keyboard.spec.js` walks every tab with Tab and Shift+Tab (no trap, the same stops
  reversed, each focus visible in a screenshot and not covered), checks that what the
  mouse can click or read on hover Tab reaches, and drives the tabs, toggles, column menu and
  Fullscreen with Enter and Space, and the samplers, their colours, the table and a chart with the keys
  `docs/Tutorial/07-Dark-Mode-Accessibility.md` names. `chart-hover.spec.js` reads the hover box: the same
  moment on every linked chart, and after a zoom the moment under the mouse. The known faults are narrow `test.fail` tests
  that name their candidate (C-0194, C-0195, C-0197 to C-0199, C-0202 to C-0204, C-0206, C-0211), so a fix turns them
  red to be removed; an axe entry of a known fault names its cause's colours, so the
  same control failing for another reason still fails the scan.
- **Docker E2E** (`scripts/run-docker-tests.sh`) — the only layer with real
  JMeter and the real jar: runs `docker-smoke-test.jmx` in a container and
  asserts D1–D26 against the live dashboard.
  - **The plan:** two thread groups simulate an API. A third feeds the paths a
    real run has to get right:
    - a transaction that generates a parent sample, so its steps arrive as
      sub-results, and one that does not;
    - an assertion that fails every third payment;
    - a Debug Sampler, which the default hide patterns hide;
    - labels with quotes, markup, backslashes and a comma.
  - **D1–D6** are plumbing: reachable through the published port (on 127.0.0.1
    only: most of these runs have no access link), samples flowing, HTML serves,
    SSE catch-up delivered, clean container exit, results written. D1b checks that
    `/api/status` reports the pom's version as `pluginVersion`, which only a real
    jar's manifest can supply.
  - **D7–D8** are the aggregation itself, which every other layer only ever sees
    against mock data: all 15 samplers registered (`knownSamplers`, polled
    because the plan ramps over 5s), and a non-zero percentile in
    `/api/history`. D8 requires non-zero rather than non-null on purpose — a
    percentile calculation that silently failed would report 0, not an error.
  - **D9–D11** are a distributed run: two `jmeter-server` engines and a
    controller on a private Docker network, the same plan driven with `-R`.
    The dashboard runs on the controller, where JMeter gives each engine its
    own copy of the listener — the code once assumed a single copy, and the
    dashboard silently counted one engine's samples. D9 checks that both engines
    ran (otherwise D10 passes trivially), D10 that the dashboard's final total
    equals the JTL's top-level rows across engines, D11 that the thread peak is
    the sum (24), not one engine's share (12). Transaction steps are rows of
    their own in the JTL, but they count once, inside their transaction. Verified
    to fail on the pre-fix jar, back when the plan had two thread groups (307 of
    615 samples, 10 threads).
  - **D12** checks that the dashboard shows the plan's own name. Non-GUI JMeter
    knows the plan only as the script it loaded, which no unit test can stand in
    for; the name used to come from a property JMeter never sets, so every run
    read "JMeter Load Test".
  - **D13** compares the dashboard's numbers with JMeter's own. After the run
    ends it captures the dashboard's final catch-up. Then JMeter's Aggregate
    Report calculator (`SamplingStatCalculator`, via
    `scripts/perf/jmeter-aggregate.groovy`) runs over the same `results.jtl`
    inside the image, and `scripts/lib/dashboard-vs-jmeter.groovy` compares
    them field by field: 208 values in 16 rows.
    - Both halves are compared with the calculator's `plan` view, JMeter's Aggregate
      Report inside the plan: a transaction ends after its pauses, which a report given
      the results file afterwards leaves out of the throughput and KB/s.
    - TOTAL counts top-level samples, so each transaction once.
    - Every label in the JTL has a row, the transaction's steps included.
    - The script's header says which of its three views fits which number;
      `JMeterCalculatorScriptTest` holds all three to numbers worked out by hand.

    Samples, errors, min, max and p50/p90/p95/p99 must be equal; mean, error %,
    throughput and KB/s must agree within the wire's 7 significant digits. The
    failure names the first wrong value. Shown to fail on a build whose
    per-sampler mean was off by 1 ms, and on one that counted transaction steps
    in TOTAL.
  - **D14** checks the two lists a real run builds from JMeter's own results.
    The Debug Sampler must be hidden by the default patterns. The hierarchy must
    map exactly the two steps of the parent-sample transaction to it; the other
    transaction's steps arrive on their own and must not appear. Shown to fail
    on a build that lost the default hide patterns.
  - **D15** compares the Timeline's grouped points with JMeter's numbers for the
    same clock period. At 6s/10s/30s/1m a point is one period [kG, (k+1)G) of
    sample end times, which is how JMeter's own over-time graphs define a point
    (`TimeStampKeysSelector`). JMeter's calculator computes every period from
    `results.jtl` inside the image (`scripts/lib/jmeter-buckets.groovy`).
    `scripts/lib/chart-vs-jmeter.mjs` then loads the real `index.html` with the
    run's final catch-up and compares every plotted point: Average, Max, throughput
    and error % for each sampler and the total, and P95 at 1m, where the page
    draws the server's exact minute values.
    - The end time is the sample's real end, start + elapsed + idle. A
      transaction that excludes its timers reports them as idle time; JMeter's
      HTML report, which rebuilds the end as start + elapsed, places it earlier
      by its timers.
    - Throughput is computed as JMeter's report computes it: the period's count
      over the period's length, the run's partial first and last periods
      included. A period without samples has no point, as in JMeter's report,
      and any value drawn there is a mismatch. Transaction steps are not
      compared: they are charted in their parent's slot, by decision.

    Shown to fail on the pre-fix page, whose points were groups counted from the
    window's start: 578 values differed. Needs Node and the Playwright install in
    `tests/playwright`.
  - **D16** is the access link (`live.dashboard.access.token`), in five checks.
    D16a: the first run, bound to `0.0.0.0` with no token, warns in `jmeter.log` that
    it is open. A second short run asks for `generate`. D16b: its start line prints an
    address ending in `?token=` and 48 hex characters. D16c: without the link the page
    and `/api/status` answer 401. D16d: the link answers 302 and sets a cookie named after
    the published port (7599, not the 7566 inside the container), and the plain address
    then answers 200 with it. D16e: a script's `Authorization: token`
    header is accepted. Only real JMeter shows the `-J` property, the log line and the
    refusal together.
  - **D17** runs the LID suite's families L1 and L2 (`scripts/suite/lid-suite.mjs`)
    over what a tab open during the run received. LID's own stream probe
    (`scripts/perf/sse-probe.mjs`, with `SSE_PROBE_FULL_SLOTS=1`) records every
    update from the moment the dashboard is up.
    - L1: the final update and the catch-up a tab opened after the run gets, TOTAL
      and every row, against JMeter's calculator (D13's `jmeter-aggregate.json`).
    - L1 also holds what only the JTL has: the byte totals to its top-level rows'
      `bytes` and `sentBytes` (a parent already holds its sub-results' bytes), every
      row's connect time and latency to the means of its rows' `Connect` and
      `Latency`, and the hierarchy to the row that holds each sub-result, at any depth
      (`scripts/suite/nesting.mjs`, which L3 uses for the page's `(child of ...)`
      too): the request it is numbered after (`<request>-<n>`), else the innermost
      transaction that still lacks one of the steps its message counts. Known limit: a
      step named as the next sub-result of the request before it (`Load`, then
      `Load-0`) is taken for that request's, a false failure.
    - L2: every closed slot rebuilt from `results.jtl`: the samples whose end falls
      in it, a transaction's steps in their parent's slot. Counts, min, max and
      percentiles exactly; means, rates, error % and mean threads to the wire's
      7 digits. Each update's totals lie between the samples of the slots it had
      closed and the samples ended by the moment it was built; when the two agree,
      the mean and percentiles are exact. Every slot arrived once, the quiet ones
      after the last sample included: LID closes every slot while the test runs, so
      they go on without a hole to the test's end, which `jmeter.log` gives when the
      run folder has it (else the arrival of the final update), and none starts after
      it (`--recording-fault quiet-slot-dropped` and `slot-after-the-end` show it on
      a run with a quiet end). Each update's byte totals, and each row's mean connect time and latency, lie within what the
      update's own sample count allows: the closed slots' samples and that many more
      of those in flight, the smallest and the largest. A row's two means may hold one
      sample more than its count, the one that ended while the row was read
      (`scripts/suite/count-bounds.mjs`; `docs/TODO.md`, "A live row can hold one sample
      more in one number than in another").
    - One result line per check, in the test system's format, in
      `test-results/docker/lid-suite/results.jsonl`. The suite reads any run's
      folder: `results.jtl`, `sse.ndjson` and `jmeter-aggregate.json` (or
      `JMETER_HOME`, and it runs JMeter's calculator itself); `--children` names a
      plan's transaction steps. JMeter's calculator alone reads that pattern and lists
      the labels it found; a `jmeter-aggregate.json` made with another pattern is
      refused (exit 2).
  - **D18** gives the suite the same recording with one slot moved by one interval
    and the final count raised by one: L1 and L2 must both fail it.
  - **D19** runs the suite's family L3 (`scripts/suite/l3-display.mjs`): what the page
    prints. The real `index.html` in Chromium, on the Playwright mock server, is sent
    this run's final catch-up (D13's `dashboard-final.json`) and then the hand-made
    states in `scripts/suite/l3-states/`, and read as text.
    - Read: the eight cards and their trend arrows, the header's threads, SLA and
      Apdex badges, the Errors tab's count, every cell of the Samplers table (the
      Σ Total row and each row, its SLA badge, colour square and indent), sort by
      every column, search, the Columns menu (also after a reload), Hide Children,
      Export CSV, and every row of the Recent Errors table.
    - Expected: JMeter's calculator (D13's `jmeter-aggregate.json`) and the JTL, in
      the formats the docs give (`docs/Tutorial/02-Summary-Tab.md`,
      `04-Samplers-Tab.md`); for a state, its own numbers. The states reach the
      formats one run cannot: no sample, one sample, minutes, 1,234,567 samples,
      the 999 ms / 1.0 s edge, every SLA status and Apdex colour.
    - A failure on a documented difference that waits for a decision or a fix (the
      suite's `KNOWN` list: a finding or candidate, and the exact wrong text) stays a
      failed line, marked `known`, in `test-results/docker/lid-suite-l3/results.jsonl`,
      and does not fail D19. Any other failure does.
  - **D20** reads a page with two planted faults (the Max Threads card shows the active
    threads; the Average cells are rounded, not cut): L3 must fail on each.
    `l3-display.mjs` holds 30 such faults; `--page-fault <name>` plants one, for a red
    proof by hand.
  - **D21** runs a third container run, `test-plans/suite-l5-verdicts.jmx`, under an SLA of
    250 ms P95 and 5 % errors, and the suite's family L5 (`scripts/suite/l5-verdicts.mjs`)
    with L1 and L2 on it. The plan gives every sample an exact response time and result
    (a JSR223 PostProcessor moves the sample's start), so its samplers reach PASS, WARN
    and FAIL on both metrics and both edges: exactly 80 % of a threshold (PASS) and
    exactly the threshold (WARN).
    - SLA: every verdict of every row, in the final update, the catch-up after the end
      and every update while the run went on, against the written rule
      (`docs/FEATURES.md` "SLA Evaluation") worked out in exact fractions over JMeter's
      P95 and error % (D13's calculator, and each row's prefix of the JTL for an update
      while the run went on); the thresholds the dashboard reports (`slaConfig`); every
      row judged. `--l5-require` fails the run if it stops reaching every verdict or
      both edges.
    - Apdex: the final score against JMeter's HTML report of the same JTL (`jmeter -g`
      in the image, `content/js/dashboard.js`), to its printed 3 decimals and exactly;
      T and F against the report's; the documented formula over the JTL; each update's
      score between its two bounds.
    - A known difference stays a failed line marked `known`, as in D19. L5 names two:
      C-0094 (some decimal error-rate thresholds, such as 0.7 % and 5.6 %, read WARN at
      exactly 80 %) and C-0095 (above 10 s a P95 within 0.1 % over an edge reads one
      verdict lower, the percentiles' documented 0.1 %). The gate's thresholds meet
      neither.
  - **D22** gives L5 the same recording with one final verdict, one live verdict, the
    final Apdex and the thresholds changed, and one row left out: L5 must fail it.
  - **D23** runs a fourth container run, `test-plans/suite-l6-errors.jmx`, with a record
    limit of 20 (`-Jlive.dashboard.error.samples.max=20`), and the suite's family L6
    (`scripts/suite/l6-errors.mjs`) on it, and on the plain and verdicts runs too. The plan
    starts JMeter's own HTTP Mirror Server inside the same JMeter, on 127.0.0.1 only (JMeter's
    own class listens on every interface; `tests/js-unit/loopback-only.test.js` keeps every
    plan off it), and fails every way the
    Errors tab must show: HTTP error statuses, a failed assertion on a 200, a refused
    connection (a non-HTTP code), a script failure with no code, failed steps of both kinds
    of transaction; 30 failed rows, more than the limit.
    - The counts by type of error and by sampler, in the final update, the catch-up after
      the end and `dashboard-final.json`, against the failed rows of the JTL; by sampler
      also against JMeter's calculator and the HTML report's `statistics.json`; each live
      update's counts between two bounds made from the JTL, as L2 makes them.
    - The sums written down beside Total Errors: by sampler = Total Errors + the failed
      steps; by type = by sampler - the failed transactions.
    - The counts by type against the HTML report's Errors table, name by name.
    - The records: as many as the failed rows up to the limit; the newest failed rows,
      newest first, in the JTL's order (one thread; a run with several threads as a set);
      each record's time its own row's timeStamp in the JTL (a step's its own, not its
      transaction's), in that order, and no later than the update that carried it; each
      live update's list a run of the newest failed rows so far.
    - `--l6-require` fails the run if it stops holding a kind of error or stops passing the
      limit.
  - **D24** gives L6 the errors run's recording with one count by type and one live count
    by sampler raised, the oldest record dropped, the two newest swapped and one record's
    time moved: L6 must fail it.
  - **D25** runs a fifth container run, `test-plans/suite-l2-http.jmx` with three threads,
    and the suite's L1, L2 and L6 on it: the only gate run where connect time, latency and
    byte counts are real and where sub-results arrive. Real HTTP samples against JMeter's
    own HTTP Mirror Server, started inside the same JMeter: a plain GET, a POST whose body
    grows, a redirect JMeter follows (Follow Redirects: two sub-results, `-0` the 302 and
    `-1` the page it leads to), the same redirect followed by HttpClient (Redirect
    Automatically: none), a page with three embedded resources (a container with `-0` the
    page and `-1` to `-3` the resources), and a transaction that generates a parent sample
    around a GET and a second such page (sub-results two levels deep). An embedded resource
    fails now and then, so L6 holds the error records of sub-results too. Each resource
    asks the mirror for a 204: JMeter sends the page's body with every embedded request,
    and an echoed body would be parsed for resources again, down to JMeter's frame depth.
  - **D26** gives L1 and L2 the HTTP run's recording with each of ten planted faults
    (`lid-suite.mjs --recording-fault all`: the final byte totals, one row's connect time
    and another's latency, a sub-result row dropped, a sub-result given the wrong parent,
    and an update's byte totals and a row's means while the run went on, placed inside the
    bounds the older checks use), then with the mutant of D18: each must fail its own check.
  - **The suite on a run of your own.** `scripts/suite/run-local.sh <plan> <out-dir>
    [-Jname=value ...]` runs a small plan in the local JMeter with the stream probe,
    takes the final catch-up and runs JMeter's calculator; then
    `node scripts/suite/lid-suite.mjs <out-dir> --families L1,L2,L3` reads it; it also
    makes JMeter's HTML report (`jmeter-report/`) with the run's `-J` arguments, which
    L5 reads (`--families L5 --sla-p95 <ms> --sla-error-rate <percent>`, the thresholds
    the run was given). `test-plans/suite-l5-verdicts.jmx` is the verdicts plan: the
    designed schedule (the default), `-Jl5.schedule=float -Jl5.tx=0` (an error-rate SLA
    of 5.6 %, exactly 80 % and exactly the threshold), `-Jl5.schedule=replay
    -Jl5.replay.file=<jtl> -Jl5.tx=0` (another run's rows again, sample by sample, so
    thresholds picked from that file meet its numbers exactly), and `-Jl5.verdicts=0
    -Jl5.tx=0 -Jl5.http=1 -Jl5.http.port=<port>` (HTTP against JMeter's HTTP Mirror
    Server, with `X-Sleep` and `X-ResponseStatus`).
    `test-plans/suite-l6-errors.jmx` is the errors plan (`LID_SUITE_CHILDREN='^TX order
    step '`, then `--families L6 --children '^TX order step ' --error-limit <n>` with the
    limit the run was given; `-Jl6.loops` and `-Jl6.pace` change its length).
    `test-plans/suite-l2-http.jmx` is the HTTP plan (`LID_SUITE_CHILDREN='^TX checkout step
    |-[0-9]+$'`, then `--families L1,L2,L6 --children '^TX checkout step |-[0-9]+$'`;
    `-Jl2h.threads`, `-Jl2h.loops`, `-Jl2h.scale` and `-Jl2h.pace` shape it; one thread
    is about 10 s). `--recording-fault <name>` plants one of the HTTP checks' faults, for a
    red proof by hand.
    `test-plans/suite-l3-formats.jmx` is the formats plan: script samplers only, about
    30 s (`-Jl3.seconds=1` and `-Jl3.minutes=1` with `-Jl3.formats=0 -Jl3.steady=0`
    give samples of seconds and of minutes, the latter about 90 s). The states alone
    need no JMeter: `node scripts/suite/lid-suite.mjs --families L3 --states
    scripts/suite/l3-states --out <dir>`.
  - **The settings, family L8** (`scripts/suite/l8-settings.mjs`, layer 5 of the
    release check). One real JMeter run of `test-plans/suite-l8-settings.jmx` a case: a
    setting on the element, by `-J`, or both, and the edge values (an interval of 0, 1,
    999 and 1000, a history of 30 and 90 s, an error limit of 0 and -1, a port, an
    interval, a history, an idle timeout or an Apdex T that is not a number,
    `open.browser=yes`, `enabled=no` and `false`, an empty `-J`, a bind address of no
    interface here or a name that resolves to nothing). The plan's one thread plays a
    fixed schedule: 9 samplers an iteration with exact response times and designed
    failures, 24 iterations 40 ms apart (216 rows), or 36 iterations 25 ms apart with
    `--data-set 2` (324 rows, other error rates and scores); most of a check's numbers
    come from the run's own results file. A probe reads the start line, the answer
    codes, `/api/config`, `/api/status`, the catch-up and the port closing, and each
    check holds one setting's effect to the documented rule. Every check is judged again on a control
    run without the setting (or with the losing value), which must fail it, or the line
    is a checker error; `--fault no-effect` judges every case on its control and
    `--fault known-gone` removes the known differences, and each must turn every check
    it reaches red. Ports from 47600 (`L8_BASE_PORT`), each bound once before use; the
    documented 7566 only when 7566-7575 are free; a bind beyond loopback only on a
    host-only adapter's address (`L8_HOST_ONLY_BIND`), never a LAN address; no browser
    opens (the `open.browser` cases run headless and record the plugin's attempt). The two
    distributed cases start a `jmeter-server` on 127.0.0.1 over JMeter's RMI TLS with a
    key pair made for the run, since without TLS JMeter 5.6.3 listens on every interface.
    The listener panel is driven headless (`scripts/suite/l8-panel.groovy`), and on
    Windows two cases go through Windows PowerShell 5.1 to show its `-J` split. A case
    the machine cannot run is skipped with its reason. `--jar <file>` tests that jar in a
    copy of JMeter's bin and lib under `<out>/jmeter` (the release check passes the jar it
    built); `--cases <ids>` (commas, `*` for any text) runs some cases with their
    controls; `--judge <dir>` judges a run folder again without JMeter. The lines go to
    `<out>/results.jsonl`.
  - **The life of a run, family L7** (`scripts/suite/l7-lifecycle.mjs`, layer 6 of the
    release check). Each case is one state of a run reached with a real JMeter, mostly
    non-GUI runs of L8's plan (`test-plans/suite-l8-settings.jmx`), and, where a page
    belongs to the state, the real page the real server served, in headless Chromium
    (tests/playwright's own Playwright): the start line on the default bind, 127.0.0.1,
    `::1` and with an access link, read with the expressions perf hub and the test beds
    use (`src/test/resources/contracts/start-line/readers.json`), and the address it
    prints requested; two JMeter at once on one port (the second moves on, each counts
    its own run, one's stop token is refused by the other); ten ports taken (no
    dashboard, the run unharmed) and nine; Stop Test and Shutdown pressed in the page
    with its token (the confirm dismissed, then accepted); a JMeter killed outright with
    a page attached, then a new JMeter on the same port; a second run in the same JMeter
    (JMeter's engine twice in one JVM, as the GUI's Start does:
    `scripts/suite/l7-two-runs.groovy`); and the idle timeout with a tab. An observer in
    the page records every change of the badge, the status, the buttons, the notices
    and Total Samples, with its time; the checks hold them, jmeter.log, the results files
    and when each process ended to the docs and to predictions written before the first
    run. jmeter.log's times are read in the zone its JVM wrote: the host's, or UTC when
    `JAVA_TOOL_OPTIONS`, `_JAVA_OPTIONS` or `JVM_ARGS` sets `-Duser.timezone=UTC` (read as
    the host's time, a UTC log put L7-019 two hours off on a correct run, 2026-12-23). A stop
    whose run ends before its answer reaches the page goes from Running to Ended with no
    Stopping between, and L7-027 takes that Ended in Stopping's place (seen in a whole L7 run
    the same day: Ended 21 ms after the accept, the answer at 23 ms). Every check is judged again on a control case where the state was not reached,
    which must fail it. `--fault no-effect`, `--fault known-gone`, `--data-set 2` (another
    pace, size, and moment for Stop, Shutdown and the kill), `--cases`, `--judge` and
    `--jar` work as in L8. Ports from 48600 (`L7_BASE_PORT`), twenty a
    case, loopback only; no window opens. It imports L8's helpers (finding JMeter and
    Java, the copy of JMeter with a jar, ports, requests, the catch-up, the results file)
    rather than keeping a copy of them.
  - **What the charts draw, family L3 charts** (`scripts/suite/l3-charts.mjs`, layer 7 of
    the release check). One real JMeter run of `test-plans/suite-l3-charts.jmx`: real HTTP
    against JMeter's own HTTP Mirror Server, started inside the same JMeter, with delays,
    random bodies, keep-alive off on two samplers (a connect time on every sample), a
    sampler that fails part of the time, a sparse one and a second thread group that joins
    late. The real page is read in headless Chromium: a tab opened before the first sample
    (every chart drawn while the run goes on, and the time of every update), a tab opened
    in the middle of the run (its catch-up and the update after it), and after the end
    that tab and a new one in another time zone, at every granularity and, for the two
    response time charts, every metric, in Clock and in Elapsed. Each line's points are
    held to JMeter's own calculator per clock period over the results file
    (`scripts/lib/jmeter-buckets.groovy`, at 2, 6, 10, 30 and 60 s), in the documented
    rules (rates over the period's length, means weighted by samples, the 2 s percentiles
    averaged by samples at 6, 10 and 30 s, the closed minute's own at 1m); then the lines
    drawn and their styles, the SLA lines and whether they lie inside the chart, the
    legend's texts, the X axis labels in the browser's own zone and since the start, the Y
    axis units, the tooltips' rows in the documented formats, and the live points: equal
    to the final numbers, never redrawn, arriving every 2 s. `--data-set 2` has other
    threads, pace, failures and zones, a sampler name over 30 characters, and a P95
    threshold above every point. `--plant <page fault>[,...]` reads the page with one
    planted display bug at a time, on the mock server with the run's own final catch-up
    (`none` is the control); `--plant known-gone`, `oracle-shifted` (JMeter's periods one
    slot later), `oracle-incomplete`, `start-late` and `live-tampered` change what is
    judged and must turn their checks red. `--judge <dir>` judges a run folder
    again; `--jar` works as in L8. Ports from 45000 (`L3C_BASE_PORT`), loopback only; no
    window opens.
  - **The exported snapshot, family L4** (`scripts/suite/l4-snapshot.mjs`, layer 8 of the
    release check). One real JMeter run of `test-plans/suite-l4-snapshot.jmx` (L3 charts'
    plan with a parent-sample transaction around two steps). The real page is read whole in
    headless Chromium (the header, the eight cards, the badges and their tooltips, the pills,
    every cell of the Samplers table, both CSV files, Copy Summary, the Recent Errors rows and
    the page's records past its 50, both error charts, every line of the six charts at every
    metric with its style, SLA line, axes, legend and tooltips), then Export Snapshot is clicked
    and the file is opened from disk in a new browser context and read the same way through its
    own controls. The oracle is the page at the moment of export: paused in the middle of the
    run (Pause Updates holds it still), and after the end in four states (metric, Σ Total,
    hidden samplers, Clock or Elapsed, palette, line width, 6s granularity, tab). After the first
    the snapshot's controls (palette, line, a pill, None, All, Clock / Elapsed, every column's
    sort at one and two clicks, the search) are driven on both and compared after each step,
    and every page error of the snapshot is recorded. The documented differences (no Σ Total
    pill, 100 error rows against 50, every stored point at any granularity) are not counted;
    the known ones (C-0180 to C-0185 of M-LID-DISPLAY-03, C-0638: the file's table has no SLA badge
    on its rows, `docs/TODO.md` "A snapshot's
    Throughput chart always draws Σ Total" and "The Clock/Elapsed toggle doesn't redraw the
    Errors table") each match only the lines they explain. `--data-set 2` has another zone and
    language, names with markup, quotes and non-ASCII letters over 30 characters, 150 error
    records kept and `live.dashboard.window.max=60` (minute points before the window).
    `--plant <page fault>[,...]` exports from the page with one fault planted in the snapshot's
    code (or the page's), on the mock server with the run's own final catch-up (`none` is the
    control); `--plant known-gone` and `page-tampered` change what is judged and must turn
    their checks red. `--judge <dir>` and `--jar` as in L3 charts. Ports from 45400
    (`L4S_BASE_PORT`; the first eleven free ones within 1,590 of it), loopback only; no window opens.
  - **Distributed runs, families L1, L2, L3 and L7** (`scripts/suite/distributed-runs.mjs`, layer 9
    of the release check). Five runs of `test-plans/suite-distributed-runs.jmx`, each on two
    `jmeter-server` engines and a non-GUI controller with `-R`, all on 127.0.0.1, RMI over JMeter's
    TLS with a key pair made for the run and deleted after it; one run a sample sender mode:
    `StrippedBatch` (JMeter's default), `Standard`, `StrippedAsynch`, `DiskStore` (every sample held
    to the engine's end; JMeter 5.6.3 has no `Hold` mode) and `Statistical` (summaries, with
    `SampleCount` saved). The oracle is each engine's own samples: the plan's JSR223 Listener stays on
    the engine (it is not Remoteable) and writes every sample there before it crosses RMI. Held to it:
    the controller's file (LID-L1-034), the final totals and rows (-035), Max Threads as both engines'
    threads together (-036), the live and minute slots adding up (LID-L2-053), no sample drawn before
    its slot (-054), `lateSamples` against the samples missing from their slots (-055), every slot
    as the engines ended it (-056, which is also the timeline distortion measured), the Timeline's
    grouped points against JMeter's per clock period (LID-L3-091, D15's comparison), and the log's
    engine lines with the run reading as running until the last engine ends (LID-L7-053), and the
    dashboard staying until its idle timeout (LID-L7-055). The LID
    suite's L1, L2 and L3 run over each folder with `--engines`, so the thread oracle sums each
    engine's latest count, as `LiveAggregator` does; under `Statistical` the oracles that read one row
    as one sample, and two slot checks (-054 and -055: a summary has no sample's own end), are skipped,
    with the reason, and JMeter's rates are taken from the engines' own first start and last end, which
    the controller's file does not hold (`aggregate-with-summary-rates.json`; `jmeter-aggregate.json`
    stays JMeter's own). The known differences (`docs/TODO.md` "Distributed
    runs: the timeline is distorted" under `StrippedBatch` and `DiskStore`, and the candidates of
    M-LID-ROBUSTNESS-02, one of them LID-L2-056 under `Statistical`: a summary is drawn whole in the
    slot where it ended) fail but leave the exit code alone; one that is gone fails it.
    `--judge <dir>` judges saved runs again without JMeter, `--plant <fault>` (with `--judge`) plants
    one of eight faults in what is judged, each must turn its checks red. Ports 47201-47275
    (`DR_BASE_PORT`) and the dashboard from 46201 (`DR_DASH_PORT`); every JVM in UTC with 512 MB of
    heap or less.
  - **What a stranger can do to a run, family L10** (`scripts/suite/l10-security.mjs`, layer 10 of
    the release check; mission M-LID-SECURITY-01). Three real JMeter runs on the default bind
    (localhost) of a plan the script writes: one thread, eight JSR223 samplers whose names, response
    codes and messages carry markup that marks itself (a script that runs sets `window.__l10n/c/m`,
    an element that is built has the class `l10n/c/m`) and harmless spreadsheet formulas. Case
    `open`: the stop calls with no token, another token and over HTTP/1.0 with no Host (403, the run
    goes on), HTTP/1.1 with no Host (400, RFC 9112), four host names of DNS rebinding's shape on every
    path (403), another site's Origin and a CORS preflight (no `Access-Control-Allow-*`), then the
    real page: the Errors charts' tooltips, a pointer over each bar and Recent Errors (the markup shown
    as text, nothing built, nothing run), the same in the exported snapshot opened from its file, and
    the cells of the four CSV files. Case `link` (`access.token=generate`): every path without the
    link or with a wrong one (401, no-store), the link's answer (302, an HttpOnly SameSite cookie, no
    referrer), the dashboard in a frame of a page with the same host name in a browser that opened the
    link (refused), the link without the stop token (403) and with it (200). Case `frame`: another
    site's page on 127.0.0.1 with the dashboard in a frame: its framing headers, no page in the frame,
    no Stop Test to press there. The control of the framing checks is the same frame through a proxy
    of the script that takes the framing headers off: there the page shows, and Stop Test, confirmed,
    ends the run. Each check with a control is judged again on it and must fail there; `--fault
    no-effect` judges every check on its control. The CSV formulas (C-0379) are known differences:
    they fail and leave the exit code alone; `--fault known-gone` judges them on the state a fix would
    bring (each cell guarded by OWASP's rule) and each must fail. The stop token and the access link stay in memory (obs.json holds their lengths);
    the case `link`'s jmeter.log holds the link as JMeter writes it. `--judge <dir>` judges saved
    runs again. Ports from 49100 (`L10_BASE_PORT`); a bind beyond loopback is family L8's
    (`bind-host-only`), never a LAN address.
  - **Hard conditions on one JMeter, family L12** (`scripts/suite/l12-hard-conditions.mjs`, layer 11
    of the release check; mission M-LID-ROBUSTNESS-01). One real JMeter at a time runs
    `test-plans/suite-l12-hard-conditions.jmx` with a schedule the script writes (every sample's
    label, end, response time, success and sub-results), so the results file, the dashboard and the
    script agree on every sample. Case `empty`: a run with no sample (no sampler runs; data set 2: a
    sampler in an If Controller that is never true): the stream, `/api/history`, `/api/status` and the
    page while it runs and after the end (no point, no NaN, no Apdex, `0 ms` as the TOTAL row of
    JMeter's Aggregate Report reads before its first sample). Case `names`: 500 names from a
    generator (paths, other scripts, markup that marks itself, 300-character names, lookalike pairs,
    the page's own words, the default hide patterns): the names the server sends, byte for byte, the
    Samplers table and the filter bar. Case `history`: `window.max=60` on a run of about 210 s with
    samplers that first appear late, a transaction and a hidden sampler: `/api/history`, the minute
    slots against the results file, a page that watched the whole run and one opened at the end; on
    the same run a page paused longer than its buffer against one never paused, and pages whose
    browser clock is 5 minutes ahead and behind (Playwright's clock, never the PC's) against one on
    the true clock. Case `slow`: 500 samplers with 1,000-character names at about 25 samples a second
    beside readers that stop reading (after the catch-up, before it, `/api/history` never read) and
    pages whose script is held busy 40 s and 150 s: the reader that reads everything and JMeter's
    pace, the readers dropped, the frozen pages, new readers and pages while the others stall. Cases
    `names`, `history` and `slow` are judged by the suite's own L1 and L2 too (`lid-suite.mjs` over
    the case's folder; its lines are added, with their families). Each check is judged again on its
    control and must fail there; `--fault no-effect` judges every check on its control. The known
    differences (C-0400, C-0401) fail and leave the exit code alone; `--fault known-gone` judges them on
    the state a fix would bring and each must fail. `--judge <dir>` judges saved runs again; `--jar`
    works as in L8. Every bind is 127.0.0.1, checked with netstat; ports from 48000
    (`L12_BASE_PORT`); every JVM in UTC with 512 MB of heap or less; no token is written. A page
    step that gets no answer in 15 s is recorded with the page, and a page whose script no longer
    answers is left out of the steps after it.
  - **Found right by exploring, family L13** (`tests/playwright/exploring.spec.js`, part of the full
    Playwright run; mission M-LID-EXPLORING-01). What two exploring sessions on a real 5-minute run
    found right and no check held, each check on the mock server and each shown failing on a planted
    fault of the page first: LID-L13-001, what is left after a preset is deleted (the others, in the
    list and in localStorage, after a reload too; Delete with "--" deletes nothing); LID-L13-002, the
    Samplers search takes its term as text (brackets, parentheses and dots match themselves, `.*`
    matches no name) beside a Σ Total row that keeps the run's numbers; LID-L13-003, the Recent
    Errors Time is the browser's clock at UTC, 13 hours ahead and 12 behind, worked out in the test
    from the record, while the Errors CSV keeps UTC; LID-L13-004, the Samplers CSV keeps samplers
    named "Σ Total", "TOTAL" and "" with their own numbers and leaves out only the run's own row.
  - **What LID costs JMeter, family L14** (`scripts/suite/l14-cost.mjs` and
    `l14-cost-probe.groovy`; mission M-LID-COST-01). On demand only, like the perf harness whose plan
    it runs: `test-plans/perf/perf-harness.jmx`, its Groovy inlined as `scripts/perf/run-scenario.sh`
    does, in a copy of the local JMeter with the LID jar and in one without it (the run without LID is
    the same plan minus the listener, the harness's `*-noplugin` way). JMeter runs as bin/jmeter sets
    it up (1 GB heap, G1). The run with LID has the harness's stream recorder and one headless Chromium
    tab (`browser-watch.mjs`; `--no-browser` leaves it out). Each JVM carries the same probe
    (`jsr223.init.file`): its processor time, heap and threads every 5 s; class histograms (`jcmd
    GC.class_histogram`, as `heap-histo.sh`) give the live set, LID's own objects and its frozen slots;
    the host's processor every 10 s and the test beds' and perf hubs' containers before and after each
    run are recorded beside the figures, because they move the processor figure. Case `fixed`: 200
    samples a second (the harness's steady profile at its smoke rate), 300 s, three pairs back to back,
    alternating. Case `long`: 100 names for 4,200 s, both runs at the same time, a reload at 4,080 s.
    The checks hold the run with LID to the run without: LID ran (and only there), each run made its
    planned load, throughput and response times equal, the processor and the live set LID adds under a
    limit, JMeter's health; over 70 minutes the live set at 60 min, its growth after the live window
    filled, the frozen slots against `window.max` and the minutes of the run, and a reload. After each
    run with LID the harness's own `compare.py` is run over its folder. `figures.md` holds the figures
    as tables; `docs/TODO.md` (Current Limitations) holds the measured ones. `--judge <dir>` judges saved runs again; ports from
    48400 (`L14_BASE_PORT`), every bind 127.0.0.1, checked with netstat; every JVM in UTC; no token is
    written.
  - **The package, family L90** (`scripts/suite/l90-package.mjs` and `l90-gui-plan.groovy`; mission
    M-LID-INSTALL-01). On demand, once a release is published: it reads the release from GitHub, so it
    needs the network, `gh`, Maven, a JDK, Chromium and, for its group `docker`, Docker
    (`--groups` picks). `files`: the jar's bytes against GitHub's digest and the notes' sum; its file
    list, classes and manifest equal to a build of the tag on this machine, the text files equal but
    for Windows line ends; Java 11 classes of the plugin alone; no path of the building machine; the
    source archive equal to the tag. `licences`: `LICENSE` against apache.org's text, `NOTICE` against
    the tag's, ECharts against npm's file of the version NOTICE names, and the BSD texts of the code
    inside ECharts. `install`: a control without the jar, JMeter's own Listener menu, a plan saved the
    way the GUI saves it, the start line, who can reach the page, the final numbers against JMeter's
    Aggregate Report, the browser opening (a stub records the address), folders with a space and an
    accent, an older jar left beside the new one under 6 to 24 folder names (the version named against
    the jar the classes came from; it goes on until one is wrong, as the path decides), the README's upgrade, a port held on 127.0.0.1 and on ::1. `build`: `build.sh`
    with `JMETER_HOME`, with a JMeter in the project, with none. `docker`: `run-docker-dashboard.sh`
    stopped during a run, then run whole, its totals against JMeter's, its results file, what Ctrl-C
    leaves, a missing plan. `github`: the release and its tag, private reporting, every link of
    README.md, docs/ and the notes. `site`: `docs/index.html` served on 127.0.0.1, every page its
    links lead to. Known differences fail with `known` and leave the exit code alone: F-618 (the
    version named with two jars), F-619 (a port held on ::1), F-620 (one results file for every
    Docker run), F-621 (the BSD texts), F-622 (the site's links). `--jar <file>` judges another
    file, `--judge <dir>` a saved run again. Ports from 49600 (`L90_BASE_PORT`) and 7566, on
    loopback; the Docker command of 1.7.0 and older publishes 7566 on every interface. On Windows the browser
    stub and Ctrl-C are skipped and say so.
  - **Versions and systems, family L91** (`scripts/suite/l91-versions.mjs`; mission
    M-LID-COMPATIBILITY-01). On demand: before a release, or when a new Java, JMeter or Playwright is
    out. README.md says "JMeter 5.6.3+, Java 11+"; a cell is one version, and `table.md` holds a row
    a cell. `java-<n>` runs this whole gate in an image with Java `<n>` (`IMAGE_NAME` lid-l91:java-<n>,
    never the gate's own image). `installed` runs it on the JMeter installed on this computer.
    `plain-<n>` runs that JMeter, unchanged, on Java `<n>` (`L91_JAVA_<n>` names the folder) with
    `test-plans/suite-l91-no-scripts.jmx`, and holds the numbers with L1 and L2. `chromium`, `firefox`
    and `webkit` run every browser test, and hold what ran to `playwright test --list`, so a browser
    that skips a test cannot pass. Every cell also reads from JMeter's log, or from the browser, which
    version really ran. `--judge <dir>` judges a saved run again, `--reread <dir>` reads its files
    again first, and `--self-test <dir>` spoils each check's own fact and expects that check alone to
    go red, then plants faults in copies of the run's own files (a gate cut off half-way, a failed line,
    another Java in one log, a browser test left out) and reads them as a real run is read.
    - **Java 25 and later: two different things.** LID works there: the `plain` cells run it on
      JMeter as Apache ships it, with a plan that holds no script. JMeter 5.6.3's own Groovy (3.0.20)
      cannot read Java's own classes there, with LID or without it: a script that names one (`Thread`,
      `Math`, `System`, an import) stops its thread with "Unsupported class file major version", and a
      script of JMeter's variables, text and numbers alone runs (measured on Java 25 and 27, 2026-12-24).
      The gate's plans name such classes, so its cells on those Javas put Groovy 4 in place of JMeter's
      own (`GROOVY_VERSION`, a second layer that `run-docker-tests.sh` builds on its image). They show
      LID on that Java, not JMeter as Apache ships it, and their rows say so.
  - **The gate on an installed JMeter** (`GATE_JMETER_HOME`, `scripts/lib/gate-local.sh`). The gate
    reaches its containers through `docker` and `docker_run` only, so this file answers those two with
    processes of this computer and every check stays the same. It works on a copy of the JMeter's `bin`
    and `lib`, started by its own `bin/jmeter`, and opens no port to the network: the dashboard binds to
    `fe80::1%lo0` (the loopback interface's link-local address, which Java does not call loopback, so
    D3b and D16a hold), port 7599 of 127.0.0.1 is passed on to it as Docker passes a published port, and
    the two engines use TLS on 127.0.0.1, because without it JMeter's server listens on every interface.
    Results in `test-results/gate-local`. Written on macOS; on Windows it needs `GATE_LOCAL_BIND` (an
    address of a host-only network, such as the one of "vEthernet (Default Switch)") and `npm ci` in
    `tests/playwright`. On Windows 11 with Java 21 each of its 33 checks has passed, 30 of them in one run and
    three on that run's recordings (2026-12-25).

## Design notes

**Playwright runs fully parallel.** It used to be pinned to `workers: 1`
because the mock server broadcast every `/test/send-*` to *all* connected SSE
clients, so concurrent specs fed each other data. Each worker now starts its
own server on its own OS-assigned port
([`fixtures.js`](https://github.com/aharon890/JmeterLiveInsightDashboard/blob/master/tests/playwright/fixtures.js)) and `baseURL` points at it.
Specs needed no changes: they navigate to `/` and drive the server through
page-relative `fetch`, so every request lands on that page's own origin. The
suite went from ~2.9 min to ~26s.

**On a busy computer, set `PW_WORKERS`.** Playwright starts one browser for every two cores, whatever else is
running. When the computer has other work, tests can break off at their 30 seconds, most of them while a page
opens. `PW_WORKERS=4 ./scripts/test-regression.sh` runs the same tests with 4 browsers at once.

**The whole suite also runs in Firefox and WebKit** (`PW_BROWSERS=firefox` or `webkit`), Safari's
engine. The tests allow for what differs there without asking less:

- Only Chromium knows the clipboard permissions (`allowClipboard`). On a Mac, WebKit would write the
  user's real clipboard, so its pages get one of their own (`clipboardOfItsOwn`).
- In Safari on a Mac, Tab passes over buttons and Option+Tab stops at them, so the keyboard walks press
  that.
- Headless Firefox does not come round at the page's end: Tab stays on the last control. A walk ends
  there only when no control is left to go on to; any other repeat is a trap, as elsewhere.
- In a container without a default route, where L91 runs Firefox on a Mac, Firefox takes its own start for
  a change of the network and ends every connection that then stays silent for 5 seconds. The mock server
  is silent until a test asks, so `playwright.config.js` raises that time (6 of 6 streams lost without a
  route, 0 of 6 with one, 2026-12-24). LID's server, and the mock with it, now give a sign of life every 2 s,
  which leaves Firefox no such silence; the setting stays for the tests that hold the mock silent.
- Firefox writes an error of its own when a page is left (opened again, reloaded) with its stream open.
  `fixtures.js` lets one pass for each time a page was left; a stream lost otherwise fails the test.

A fault that some engines show is a known entry or a `test.fail` that names its candidate, and is told by
what was measured (C-9024: the focus ring is there once the button group's box stops cutting it off).
Playwright's Firefox may not start on a Mac: L91 runs it in Playwright's own container there.

**Every Playwright test fails on an error in the page**, whatever it asserts:
`fixtures.js` collects uncaught exceptions and the page's own `console.error`
lines from every tab in the test's context. The dashboard catches a failed
chart redraw and only logs it, so before this a broken Throughput chart passed
every test that looked for the chart's element: 20 tests caught an injected
fault, and 32 do now. The browser's own `Failed to load resource` lines don't
count, because the server-gone tests expect them. Warnings never count.
Before it checks, it lets each page finish the work its last click put off
(see `settled` below), so a redraw that fails after a test's last step still
fails the test. `page-errors.spec.js` pins both kinds of error, the failed loads
that don't count, and that wait. Pages opened in a context of their own,
`browser.newContext()` (the exported snapshots opened from disk), are watched too: the
worker's `browser` fixture wraps `newContext`, and an error there fails the test that was
running, one raised in a `beforeAll` the first test after it. `page-errors.spec.js` pins
that as well. Added 2026-12-21 (M-LID-DISPLAY-03): before it, an error planted in the
snapshot's own code passed all 42 tests of the four specs that open a snapshot; 33 of
them fail on it now.

**Open the dashboard with `openDashboard(page)`** ([`setup/dashboard.js`](https://github.com/aharon890/JmeterLiveInsightDashboard/blob/master/tests/playwright/setup/dashboard.js)),
not `goto` plus a sleep. It waits until the mock server's catch-up is in the page, about 10 ms.
The fixed 300-800 ms sleeps it replaced were 90 s of the suite's ~400 s, and on a busy
machine they were too short: a regression once timed out there.
Send data the same way: `sendToPage(page, type, body)` (`'bucket'`, `'catchup'` or `'event'`)
returns once the page has handled the message and drawn it, about 12 ms, where specs slept
120-1000 ms; a check that something did *not* change then runs after the message, not before.
After a click, wait with `settled(page)` where the next step needs the page's put-off work done:
a tab draws its charts 50 ms after it is shown, a filter or display option redraws 150 ms after
the click. Every test's pages count those short timers, so it returns as soon as the work is
done, 70-200 ms measured. A check that retries by itself needs no wait at all. Under
`page.clock` the page's timers are the clock's and can't be counted, and `settled` says so
rather than wait. No spec sleeps a fixed time, not even to show that nothing happens. The
no-reconnect test drops the connection the way the real server does when it stops after
`serverClosing` (the mock's `/test/end-clients`), then runs the page's clock past the 3 s
reconnect. Before that, the mock never dropped the connection, so the test passed with the
reconnect bug in place. The cancelled-Stop test records the page's requests in the page itself:
the stop is sent in the click handler, so the record is complete once the click returns.

`snapshot-export.spec.js` opts out with `describe.configure({ mode: 'default' })`
— its tests share one exported snapshot built once in `beforeAll`, which
only makes sense within a single worker.

**`@Tag("slow")`** marks eight tests in `DashboardServerTest`, five of them
idle-timeout tests, and the four of `BrokenOffRunTest`. The waits of the eight
*are* the assertion: the behaviour under test is how long the server takes to
give up. The four each start a small JMeter in a JVM of its own and wait for it to
exit, because what they test is whether it does after a test that JMeter broke off.
So none can be mocked away, and the twelve take as long as those waits do.
Smoke skips them; regression runs them. They guard the path that decides
whether a headless JMeter run ever exits, so don't delete them to save time.

**Long `.jmx` plans are out of automation** because they are load scenarios,
not pass/fail tests. Note that `full-load-test.jmx` and `report-stress-test.jmx`
contain no `LiveDashboardListener` at all — they never exercised this plugin.

**Coverage and mutation testing** (`scripts/mutation-test.mjs`, on demand only, like the perf harness; added
2026-12-23, M-LID-SELFTEST-02). Which lines and branches the Java tests reach (JaCoCo), and how many small changes
of the code they notice (PIT): a change no test notices is a hole, unless reading it shows it cannot change what
LID does. Both run from the command line, so `pom.xml` and the jar are untouched:

```bash
node scripts/mutation-test.mjs --packages engine --threads 6 --skip-slow   # about 8 minutes
node scripts/mutation-test.mjs --packages server --threads 6               # about 16 minutes
```

It writes `test-results/mutation/`: `coverage.json` and `mutation.json` per class, `survivors.md` (every mutant
that survived or was not covered), and the tools' own reports. `--skip-slow` leaves the `@Tag("slow")` tests
out of the mutation run: those of `DashboardServerTest` test the idle timeout, and they cost about 28 s for every engine
mutant they reach. For `server` keep them: they are its only tests of the idle timeout. `BrokenOffRunTest` counts for
nothing here: its JVMs run the code without PIT's changes. PIT runs six test JVMs at once, and
`DashboardServerTest` binds ports that `findFreePort` found free a moment before, so another of those JVMs can take one
first: a test then fails for that reason, and PIT counts its mutant killed. A survivor is always real; a kill by a
server test is checked before it is believed.

Measured 2026-12-23 on master b01d9f7 (Java 21, PIT 1.31.0, JaCoCo 0.8.12):

| Package | Lines covered | Branches covered | Mutants | Killed (score) | Survived | Not covered |
|---|---|---|---|---|---|---|
| engine, before the tests of 2026-12-23 | 99.2 % | 91.1 % | 562 | 407 (72.4 %) | 149 | 6 |
| engine, after them | 99.3 % | 92.9 % | 562 | 512 (91.1 %) | 44 | 6 |
| server | 91.9 % | 83.9 % | 387 | 230 (59.4 %) | 130 | 27 |
| plugin (coverage only) | 87.3 % | 71.6 % | | | | |

PIT's engine reruns killed 513: one of those kills was the port race above (TimeBucket.SamplerBucket line 175,
read below), so it is counted as a survivor here.

The first engine run left 155 mutants alive. 105 were holes: no Java test held what they
changed (most of it the LID suite's L1 and L2 hold on a real run). The tests added that day kill them:
`FrozenBucketTest.theStreamedWritersWriteWhatTheMapHolds` (26), `FrozenBucketTest.theSlotKeepsTheOpenSlotsOverallNumbers` (15), `LiveAggregatorTest.theNumbersOfARunInTotalAndPerSamplerEachOverItsOwnWindow` (13), `LiveAggregatorTest.theTotalsBeforeTheFirstSampleAreZerosAndCarryNoApdex` (8), `ColumnarTest.aLiveMessageHasItsPerSamplerMapsEncodedAndNothingElse` (6), `LiveAggregatorTest.aSamplerReadInTheRunsFirstMillisecondHasRatesOfZeroNotInfinity` (5), `FrozenBucketTest.eachSamplersRowKeepsItsOwnNumbers` (4), `LiveAggregatorTest.theTimerLooksAgainAtTheNextSlotBoundary` (4), `LiveAggregatorTest.theRateWindowFallsBackToTheClockWhenNoSampleHasALength` (4), `LiveAggregatorTest.blankHidePatternsAreDroppedAndNoneMeansNothingIsHidden` (2), `LiveAggregatorTest.aTransactionsStepsAreInTheirParentsSlotAndMinute` (2), `LiveAggregatorTest.aResultWithOnlyATimestampIsSlottedByItsTimestampPlusElapsed` (2), `LiveAggregatorTest.theSlaConfigLeavesOutAThresholdOfZero` (2), `LiveAggregatorTest.aLateTimerSendsEveryDueSlotAndAClockJumpOnlyTheRetainedOnes` (2), `ColumnarTest.aComputedMeanGoesOutWithSevenSignificantDigits` (1), `ExactHistogramTest.aResponseTimeOfWeeksIsCountedInTheLastCells` (1), `ExactHistogramTest.aPercentWhoseRankRoundsToZeroGivesTheMinimum` (1), `FrozenBucketTest.theHistoryStreamHoldsEverySlotAsItsMapFormDoes` (1), `LiveAggregatorTest.aResultWithNoThreadCountKeepsTheThreadsGauge` (1), `LiveAggregatorTest.apdexCountsASuccessAtExactlyTSatisfiedAndAtExactlyFTolerating` (1), `LiveAggregatorTest.theElapsedTimeRunsWithTheClockAndStopsAtTheLastSamplesEnd` (1), `LiveAggregatorTest.aSlotAheadOfTheClockIsClosedAndKeptAtTheEnd` (1), `LiveAggregatorTest.aSlotClosedOnTheTimersThreadDoesNotBlockTheNextSample` (1), `LiveAggregatorTest.closingTheEmptyFirstSlotWhenTheFirstSampleCameLaterSendsNothingAndKeepsTheSample` (1).
The other 50 are read below: equivalent (no input can tell the change apart), not observable (nothing the
product sends or shows changes), or code with no caller in the product. Three methods have no caller at all
(`TimeBucket.getDurationMs`, `TimeBucket.SamplerBucket.getPercentile`, `FrozenBucket.getSampleCount`): noted, not
changed. A mutant that survives a later run and is not in this table is new: read it, then kill it or add it here.

| Class | Line | Mutator | What changed | Reading | Why |
|---|---|---|---|---|---|
| CatchupSnapshot | 68 | VoidMethodCallMutator | removed call to JsonGenerator::writeEndObject | equivalent | both callers close the generator at once, and Jackson's generator closes an open object when it is closed (AUTO_CLOSE_JSON_CONTENT, on by default): the same text |
| Columnar | 65 | RemoveConditionalMutator_EQUAL_ELSE | removed conditional - replaced equality check with false | equivalent | 0 is a whole number: the v == rint(v) test returns it unchanged |
| ExactHistogram | 58 | MathMutator | Replaced integer subtraction with addition | equivalent | (CELLS + CHUNK + 1) divided by 64 is 349 chunks, as (CELLS + CHUNK - 1) divided by 64 is |
| ExactHistogram | 80 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | 10,000 ms lands in cell 10,000 either way: the log formula gives index 0 at the bound |
| ExactHistogram | 83 | MathMutator | Replaced integer subtraction with addition | equivalent | values are capped at Integer.MAX_VALUE first, whose cell (22,283) is below CELLS - 1 (22,284): the cap never binds, at CELLS + 1 neither |
| ExactHistogram | 88 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | valueOf(10,000) is 10,000 either way: ceil(10,000 x e^0) |
| ExactHistogram | 108 | RemoveConditionalMutator_EQUAL_ELSE | removed conditional - replaced equality check with false | equivalent | with no values every target is 0 and the scan meets no counted cell, so the zeros stay: the early return is a shortcut |
| ExactHistogram | 134 | RemoveConditionalMutator_EQUAL_ELSE | removed conditional - replaced equality check with false | equivalent | the scan only goes on once every target is answered, and the while loop then does nothing: time only |
| FrozenBucket | 102 | RemoveConditionalMutator_EQUAL_ELSE | removed conditional - replaced equality check with false | equivalent | the slot is closed under the write lock before it is frozen, so its map cannot grow and i never reaches n inside the loop (the comment calls the guard belt and braces) |
| FrozenBucket | 123 | PrimitiveReturnsMutator | replaced long return with 0 | no caller | FrozenBucket.getSampleCount has no caller in the product |
| FrozenBucket | 169 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a sampler has a row in a slot only from its first sample there: count is at least 1 |
| FrozenBucket | 206 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a sampler has a row in a slot only from its first sample there: count is at least 1 |
| FrozenBucket | 237 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a sampler has a row in a slot only from its first sample there: count is at least 1 |
| LiveAggregator | 205 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | an empty literal appends Pattern.quote(""), \Q\E, which matches nothing more |
| LiveAggregator | 211 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | an empty literal appends Pattern.quote(""), \Q\E, which matches nothing more |
| LiveAggregator | 320 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | with T = 0 (Apdex off) the results are counted, but the cumulative Apdex is written only when T above 0 (line 860), and nothing else reads the counts |
| LiveAggregator | 376 | RemoveConditionalMutator_EQUAL_ELSE | removed conditional - replaced equality check with false | equivalent | JMeter's SampleResult.getUrlAsString() returns "" for a result with no URL, never null; only a mock gives null |
| LiveAggregator | 380 | RemoveConditionalMutator_EQUAL_ELSE | removed conditional - replaced equality check with false | equivalent | pollLast still runs in the condition, so the oldest record still goes; only the counter drifts above the limit, and it is read by this loop alone, which then removes one record for each new one: the list stays at the limit |
| LiveAggregator | 396 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | an empty array runs the loop zero times |
| LiveAggregator | 528 | EmptyObjectReturnValsMutator | replaced return value with Collections.emptyList | equivalent | the list returned is empty either way, and its callers only read it |
| LiveAggregator | 738 | ConditionalsBoundaryMutator | changed conditional boundary | not observable | differs only in a race two writes wide: testEnded sets testRunning false before testEndTime, and a status read between them reads an end of 0; no test can place a read there without changing the code |
| LiveAggregator | 766 | VoidMethodCallMutator | removed call to ConcurrentHashMap::clear | not observable | the gauge is set to 0 beside it; the map matters only for a result arriving after the end, which JMeter does not deliver (the listener ends the aggregator after the last engine finished) |
| LiveAggregator | 775 | RemoveConditionalMutator_EQUAL_ELSE | removed conditional - replaced equality check with false | equivalent | an empty final list makes the next flush return empty instead of closing slots, and after the end nothing flushes: DashboardServer.onTestEnded stops the server's timer |
| LiveAggregator | 804 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a sampler's own window is -1 or more than 0 ms, never 0 (SamplerAggregator.getActiveWindowMs) |
| LiveAggregator | 860 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | with T at 0 or below no result is scored, so the count is 0 and the second condition still fails |
| LiveAggregator | 881 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | the window's end is above 0 only once a timestamp was recorded, and then its start is too: first at least 0 and first above 0 agree wherever last above first |
| LiveAggregator | 889 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | with both thresholds at 0 or below the loop adds nothing (each threshold is tested above 0 again inside it): the same empty map |
| LiveAggregator | 889 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | with both thresholds at 0 or below the loop adds nothing (each threshold is tested above 0 again inside it): the same empty map |
| LiveAggregator | 889 | EmptyObjectReturnValsMutator | replaced return value with Collections.emptyMap | equivalent | an empty map of another class: the JSON is the same {} |
| LiveAggregator | 889 | RemoveConditionalMutator_ORDER_ELSE | removed conditional - replaced comparison check with false | equivalent | with both thresholds at 0 or below the loop adds nothing (each threshold is tested above 0 again inside it): the same empty map |
| LiveAggregator | 889 | RemoveConditionalMutator_ORDER_ELSE | removed conditional - replaced comparison check with false | equivalent | with both thresholds at 0 or below the loop adds nothing (each threshold is tested above 0 again inside it): the same empty map |
| LiveAggregator$Tier | 638 | RemoveConditionalMutator_EQUAL_ELSE | removed conditional - replaced equality check with false | equivalent | before the first result no slot holds data, so the next test (nothing stored yet and no data) returns the same empty list |
| SamplerAggregator | 59 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a timestamp of 0 only feeds the window's end with the elapsed time, below any real end, and leaves the start at 0 (no window) |
| SamplerAggregator | 67 | ConditionalsBoundaryMutator | changed conditional boundary | not observable | a sampler's own Apdex is built and then removed before anything is sent (LiveAggregator.buildSamplerCumulative removes "apdex"): nothing reads it |
| SamplerAggregator | 119 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a sampler's aggregator records its first sample right after it is created: count is at least 1 wherever toMap is read (but for the instants in between) |
| SamplerAggregator | 120 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a sampler's aggregator records its first sample right after it is created: count is at least 1 wherever toMap is read (but for the instants in between) |
| SamplerAggregator | 144 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | the start is 0 only when no timestamp was recorded, and then the end is 0 too; the end equals the start only for one zero-length sample, and 0 and -1 both make the caller fall back to the run's window |
| SamplerAggregator | 144 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | the start is 0 only when no timestamp was recorded, and then the end is 0 too; the end equals the start only for one zero-length sample, and 0 and -1 both make the caller fall back to the run's window |
| SamplerAggregator | 144 | RemoveConditionalMutator_ORDER_ELSE | removed conditional - replaced comparison check with false | equivalent | the start is 0 only when no timestamp was recorded, and then the end is 0 too; the end equals the start only for one zero-length sample, and 0 and -1 both make the caller fall back to the run's window |
| TimeBucket | 34 | ConditionalsBoundaryMutator | changed conditional boundary | no caller | TimeBucket.getDurationMs has no caller in the product (a slot's width is the nominal one, FrozenBucket) |
| TimeBucket | 34 | RemoveConditionalMutator_ORDER_ELSE | removed conditional - replaced comparison check with false | no caller | TimeBucket.getDurationMs has no caller in the product |
| TimeBucket | 35 | MathMutator | Replaced long subtraction with addition | no caller | TimeBucket.getDurationMs has no caller in the product |
| TimeBucket | 35 | PrimitiveReturnsMutator | replaced long return with 0 | no caller | TimeBucket.getDurationMs has no caller in the product |
| TimeBucket | 114 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a slot holding only steps has a count of 0 and NaN means, and FrozenBucket writes a slot's means only when it has samples (null otherwise) |
| TimeBucket | 119 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a slot holding only steps has a count of 0 and NaN means, and FrozenBucket writes a slot's means only when it has samples (null otherwise) |
| TimeBucket$SamplerBucket | 170 | RemoveConditionalMutator_EQUAL_ELSE | removed conditional - replaced equality check with false | equivalent | a sampler's slot row exists only from its first sample, so its minimum is always set |
| TimeBucket$SamplerBucket | 175 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a sampler's slot row exists only from its first sample: count is at least 1. The rerun's kill was DashboardServerTest.testServeHistoryJson failing for another reason: on this change it passed three times run alone (2026-12-23). It binds a port that findFreePort found free a moment before, and with six test JVMs of PIT at once another can take it first (the project's own tiers run one JVM) |
| TimeBucket$SamplerBucket | 179 | PrimitiveReturnsMutator | replaced double return with 0.0d | no caller | SamplerBucket.getPercentile has no caller in the product (FrozenBucket reads getReportedPercentiles) |
| TimeBucket$SamplerBucket | 194 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a sampler's slot row exists only from its first sample: count is at least 1 |
| TimeBucket$SamplerBucket | 199 | ConditionalsBoundaryMutator | changed conditional boundary | equivalent | a sampler's slot row exists only from its first sample: count is at least 1 |

The server's 157 surviving or uncovered mutants, by method (`survivors.md` of a server run lists each):
`DashboardServer.isLoopbackIpv6Literal` 15, `DashboardServer.handleSseEvents` 11, `DashboardServer$SseClient.send` 11, `DashboardServer.handleHistory` 8, `DashboardServer.start` 7, `AccessLink.newToken` 6, `DashboardServer.accessChecked (a lambda)` 6, `DashboardServer.sendToAll` 6, `DashboardServer.stop` 5, `DashboardServer.isHostAllowed` 5, `DashboardServer.notOnThisMachineHint` 4, `DashboardServer.isLoopbackIpv4Literal` 4, `DashboardServer.getDashboardHtml` 4, `DashboardServer.getEchartsJs` 4, `DashboardServer$SseClient.dropLocked` 4, `DashboardServer.scheduleIdleShutdownIfNeeded` 3, `DashboardServer.portOfHost` 3, `DashboardServer.withoutParameter` 3, `DashboardServer.handleStop` 3, `DashboardServer.handleStopNow` 3, `DashboardServer.handleStopNow (a lambda)` 3, `DashboardServer.tick` 3, `DashboardServer$SseClient.writeCatchup` 3, `DashboardServer$SseClient.finish` 3, `DashboardServer.start (a lambda)` 2, `DashboardServer.onTestEnded` 2, `DashboardServer.queryParameter` 2, `DashboardServer.handleDashboard` 2, `DashboardServer.handleConfig` 2, `DashboardServer$SseClient.writeQueuedFrames` 2, `DashboardServer$SseClient.write` 2, `DashboardServer.start (a lambda)` 1, `DashboardServer.onTestEnded (a lambda)` 1, `DashboardServer.onTestEnded (a lambda)` 1, `DashboardServer.scheduleIdleShutdownIfNeeded (a lambda)` 1, `DashboardServer.cancelIdleTimer` 1, `DashboardServer.onClientConnected` 1, `DashboardServer.cookieValue` 1, `DashboardServer.hostChecked (a lambda)` 1, `DashboardServer.handleStatus` 1, `DashboardServer.isStopAuthorized` 1, `DashboardServer.scheduleNextTick` 1, `DashboardServer.broadcastBucket` 1, `DashboardServer.isLoopbackBind` 1, `DashboardServer$1.<init>` 1, `DashboardServer$SseClient.drop` 1, `DashboardServer$SseClient$1.close` 1.
The server's survivors were scored, not read one by one (the mission read the engine's). Three groups matter most. `isStopAuthorized` returning true after its 403 survives because the Java tests read only the 403, and the stop that follows is a no-op with no engine: the LID suite's L7 holds the stop token on a real JMeter (planted fault, 2026-12-23: L7 red on a server that takes any token). `AccessLink.newToken`'s six survive because the token is made once per JVM, in a static holder, before PIT puts its change in; `AccessLinkTest.theGeneratedTokenUsesEveryNibbleOfItsRandomBytes` (2026-12-23) is red on two of those changes planted in the source (no random bytes, the high digit shifted left), so PIT still lists them though a test holds them. The checks of the Host header, the loopback literals and the access link's cookie (`isHostAllowed`, `isLoopbackIpv4Literal`, `isLoopbackIpv6Literal`, `accessChecked`, `hostChecked`, `cookieValue`) have survivors no Java test notices; which other layer holds each is not yet read. The rest are in the SSE delivery, `/api/history`, start and stop: closes, headers and log lines.

## Platform notes

- **`docker -v` needs care under Git Bash.** MSYS rewrites POSIX-looking
  arguments into Windows paths before `docker.exe` sees them, mangling the
  *container* side of a mount — JMeter ends up handed
  `/test/C:/Program Files/Git/test/docker-smoke-test.jmx`. Disabling the
  rewriting wholesale is not an option either: Maven's launcher needs it and
  dies without. `scripts/lib/common.sh` handles this with `docker_run()`
  (scopes `MSYS_NO_PATHCONV` to the docker process alone) and
  `docker_host_path()` (`cygpath -m` for the host side). Use those helpers —
  a bare `docker run` with mounts will break on Windows again.
- **JMeter's image does not run as root.** On Linux the mounted results folder is
  writable only for its owner, so `docker_run()` starts the container as you
  (`--user`) on Linux and macOS; a `docker run` by hand needs the same. With
  rootless Docker or Podman your number is another user inside the container: set
  `DOCKER_RUN_USER=0:0`, whose root is you there (not tried here). Results folders an
  older run left as root's have to be made yours once:
  `sudo chown -R "$(id -u):$(id -g)" test-results`.
- **Quote `-J` arguments in PowerShell.** Unquoted, PowerShell splits
  `-Jlive.dashboard.bind=0.0.0.0` at the first dot and JMeter reads the property
  name as just `live`: the setting is then ignored. The dashboard names it in a warning
  in `jmeter.log`, without its value (`LiveDashboardListener.cutSettingWarning`).
- **Config precedence is not uniform.** Saved element values beat `-J` for
  `port`/`interval` and most other settings, but `-J` beats the saved value for
  `bind` and `open.browser` (deliberately — see `LiveDashboardListener.getBindConfig()`
  and `shouldOpenBrowser()`). Both describe the machine, and the GUI writes both into
  every saved plan, so automation never has to rewrite a `.jmx` to stop a browser
  opening or to make the dashboard reachable from another host.
- **A dashboard left open in a browser keeps the server alive.** Its `EventSource`
  holds the server past its idle timeout. When a new run in the same JMeter starts,
  the tab gets `serverClosing` and stops reconnecting. When the connection drops
  without it (JMeter killed), the tab retries every 3 s and attaches to whatever
  serves that port next, and holds that server too. That is intended behaviour, but
  it can look like a hang. The Docker E2E sidesteps it by defaulting to 7599 and
  refusing to start when its port is already answering.
