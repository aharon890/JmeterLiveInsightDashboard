// The LID suite, family L7: the life of a run, each state reached with a real JMeter and held to
// predictions written before the first run (the master test plan's mission M-LID-BEHAVIOUR-01).
//
//   node scripts/suite/l7-lifecycle.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--jobs <n>] [--cases <ids>]
//        [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--fault no-effect|known-gone]
//
// JMeter: JMETER_HOME, or apache-jmeter-* in the project; --jar <file> tests that jar in a copy of JMeter's bin
// and lib under <out>/jmeter, as family L8 does (the release check passes the jar it built).
//
// The states, each one case (test-plans/suite-l8-settings.jmx in JMeter non-GUI unless named, one thread,
// 9 samplers an iteration, the data set's pace):
//   - the start line in jmeter.log, as perf hub and both test beds read it (their expressions as copied
//     in src/test/resources/contracts/start-line/readers.json), on the default bind, 127.0.0.1, ::1, an
//     access link, a moved port and a second run in one JVM; the address it prints is requested;
//   - two JMeter at once on one port: the second moves to the next port, each dashboard shows its own run,
//     one's stop token is refused by the other; ten ports taken (no dashboard, the run unharmed) and nine;
//   - Stop Test and Shutdown pressed in the real page (headless Chromium, Playwright from tests/playwright)
//     that the real server served, with its real token: the confirm dismissed, then accepted; the request,
//     the answer, the page's states, jmeter.log, when the run and the process end, the results file;
//   - a JMeter killed outright with a page attached (DISCONNECTED, the 3 s retries), then a new JMeter on
//     the same port: the tab re-attaches, says it shows a different run, and its stale token is refused;
//   - a second run in the same JMeter: JMeter's own engine run twice in one JVM, as the GUI's Start does
//     (scripts/suite/l7-two-runs.groovy): the old tab gets serverClosing (CLOSED, the reload link, no
//     reconnect), the new run's dashboard counts only its own samples, the reload shows it;
//   - the idle timeout with a tab: a tab holds the server past the timeout, its close starts the countdown.
// Every check names a control case, a run where the state was not reached, and the same check judged on
// the control must FAIL (else it is a checker error): the control is each check's planted fault on every
// run (as family L8). A check whose failure is a documented difference names it (`known`): it still
// counts as failed, the exit code leaves it out, and it fails without `known` the day the difference is
// gone (one that is a race passes with a note when the race went the right way, so the suite does not fail at
// random). --fault no-effect judges every check on its control's run (each must fail); --fault known-gone
// judges every known check as if its difference were gone (each must fail). --data-set 2 plays every
// case at another pace, size and moment (25 ms, 36 or 240 iterations, Stop at 6 s, Shutdown at 3 s, the
// kill at 7 s) instead of data set 1 (40 ms, 24 or 160, 4 s, 4 s, 5 s).
//
// No browser window opens: every JMeter gets -Jlive.dashboard.open.browser=false and the pages are
// headless. Ports: free high ports from L7_BASE_PORT (48600), twenty a case, each tried before use; every
// bind is a loopback address. Nothing is left running: every JMeter this script started has exited, or is
// killed, before the script ends.
//
// Writes <out>/results.jsonl (format F3, suite lid, family L7: one check a line, the summary last) and
// <out>/<case>/ for each case (obs.json; a folder a JMeter with plan.jmx, results.jtl, jmeter.log,
// jmeter.out). Exit 0 when every check passed, 1 on a failure or a checker error, 2 when an input is unusable.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { jmeterHome, javaExe, privateHome, tcpOpen, canBind, request, catchup, decodeCatchup, parseCsv, logTime } from './l8-settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const PLAN = path.join(PROJECT, 'test-plans', 'suite-l8-settings.jmx');
const TWO_RUNS = path.join(HERE, 'l7-two-runs.groovy');
const READERS = JSON.parse(fs.readFileSync(path.join(PROJECT, 'src', 'test', 'resources', 'contracts', 'start-line', 'readers.json'), 'utf8')).readers;
const POM_VERSION = (/<artifactId>jmeter-live-dashboard<\/artifactId>\s*<version>([^<]+)<\/version>/.exec(fs.readFileSync(path.join(PROJECT, 'pom.xml'), 'utf8')) || [])[1];

// --- arguments -------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const usage = 'usage: node scripts/suite/l7-lifecycle.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--jobs <n>] [--cases <ids>] [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--fault no-effect|known-gone]';
const judgeDir = opt('--judge', null);
const outDir = path.resolve(opt('--out', judgeDir || path.join(PROJECT, 'test-results', 'l7-lifecycle')));
const jobs = Math.max(1, Number(opt('--jobs', '3')) || 3);
const casePatterns = opt('--cases', null) ? opt('--cases').split(',').map((p) => p.trim()).filter(Boolean) : null;
const globMatch = (pattern, text) => {
  const parts = pattern.split('*');
  if (parts.length === 1) return pattern === text;
  if (!text.startsWith(parts[0]) || !text.endsWith(parts[parts.length - 1])) return false;
  let at = parts[0].length; const stop = text.length - parts[parts.length - 1].length;
  for (const mid of parts.slice(1, -1)) { const i = text.indexOf(mid, at); if (i < 0 || i + mid.length > stop) return false; at = i + mid.length; }
  return at <= stop;
};
const caseFilter = casePatterns ? { test: (id) => casePatterns.some((p) => globMatch(p, id)) } : null;
const fault = opt('--fault', null);
const jarArg = opt('--jar', null);
if (fault && !['no-effect', 'known-gone'].includes(fault)) { console.error(usage); process.exit(2); }
const mission = opt('--mission', null);
const version = opt('--version', null);
let scope = opt('--scope', 'the life of a run in a real JMeter') + (fault ? ` (planted fault: ${fault})` : '');
const startedAt = new Date().toISOString();
const BASE_PORT = Number(process.env.L7_BASE_PORT || 48600);
// The two data sets: the pace between samples (ms), the iterations of a short run, a long run and the
// second JMeter of a case, and the moments (ms after the dashboard answered) of Stop, Shutdown and the kill.
const DATA_SETS = {
  1: { pace: 40, short: 24, long: 160, second: 80, stopAt: 4000, shutdownAt: 4000, killAt: 5000 },
  2: { pace: 25, short: 36, long: 240, second: 120, stopAt: 6000, shutdownAt: 3000, killAt: 7000 },
};
let dataSet = opt('--data-set', null);
if (dataSet !== null && !DATA_SETS[dataSet]) { console.error(usage); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PER_ITERATION = 9;

// --- the cases -------------------------------------------------------------------------------
// run: the scenario below that drives it. size: short or long (the data set's iterations).
const CASES = [
  { id: 'base', title: 'one JMeter, the default bind (localhost), no tab', run: 'simple', size: 'short' },
  { id: 'bind-127', title: 'one JMeter, -J bind 127.0.0.1', run: 'simple', size: 'short', J: { 'live.dashboard.bind': '127.0.0.1' } },
  { id: 'bind-ipv6', title: 'one JMeter, -J bind ::1 (the IPv6 loopback)', run: 'simple', size: 'short', host: '::1', J: { 'live.dashboard.bind': '::1' } },
  { id: 'token', title: 'one JMeter, -J access.token=generate', run: 'simple', size: 'short', J: { 'live.dashboard.access.token': 'generate' } },
  { id: 'two-jmeter', title: 'two JMeter at once with the same port: A, then B once A answers', run: 'two' },
  { id: 'ten-busy', title: 'ports P to P+9 taken by another program', run: 'simple', size: 'short', hold: 10, expectNoDashboard: true },
  { id: 'nine-busy', title: 'ports P to P+8 taken by another program', run: 'simple', size: 'short', hold: 9 },
  { id: 'stop-page', title: 'Stop Test pressed in the page: the confirm dismissed, then accepted', run: 'stop' },
  { id: 'shutdown-page', title: 'Shutdown pressed in the page and confirmed', run: 'shutdown' },
  { id: 'kill-new-run', title: 'JMeter A killed outright with a page attached, then JMeter B on the same port', run: 'kill' },
  { id: 'second-run', title: "a second run in the same JVM (JMeter's engine twice, as the GUI's Start), a page attached to run 1", run: 'second' },
  { id: 'idle-tab', title: 'idle timeout 5 s: a tab opened 2 s after the end, closed 11 s after it', run: 'idle' },
];

// --- what a run left: accessors ---------------------------------------------------------------
const DOC = {
  feat: 'docs/FEATURES.md',
  life: 'docs/FEATURES.md "Server Lifecycle — what to expect"',
  stop: 'docs/FEATURES.md "Stop Test"; docs/Tutorial/08-Live-Features.md "Stop Test (Graceful)"',
  shut: 'docs/FEATURES.md "Shutdown"; docs/Tutorial/08-Live-Features.md "Shutdown"',
  reconnect: 'docs/FEATURES.md "Auto-Reconnect" and "Connection Status"; docs/Tutorial/08-Live-Features.md "DISCONNECTED"',
  closed: 'docs/FEATURES.md "Auto-Reconnect" (the exception) and "Server Lifecycle"; docs/Tutorial/08-Live-Features.md "CLOSED" and "Multi-Run Isolation"',
  idle: 'docs/FEATURES.md "Idle Timeout" and "Server Lifecycle — what to expect"; docs/Tutorial/08-Live-Features.md "Idle Timeout"',
  readers: 'src/test/resources/contracts/start-line/readers.json: the readers of perf hub and the test beds, as written in their repositories',
  predicted: 'evidence of M-LID-BEHAVIOUR-01, predictions.md (written before the first run)',
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const r = (expected, actual, ok) => ({ expected, actual, ok: ok === undefined ? eq(expected, actual) : !!ok });
const J = (o, k = 'A') => (o && o.jm ? o.jm[k] || null : null);
const logOf = (j) => (j && j.log) || '';
const lines = (j) => logOf(j).split(/\r?\n/);
const startLines = (j) => lines(j).filter((l) => /Live Dashboard \S+ started: /.test(l));
const logLineAt = (j, re) => { const l = lines(j).find((x) => re.test(x)); return l ? logTime(l) : null; };
const logCount = (j, re) => lines(j).filter((x) => re.test(x)).length;
// The readers as written (readers.json): perf hub's finds its pattern in the log's first 512 KB; the beds'
// take the first line their line expression selects, and the substitution's group.
function readWith(name, j) {
  const rd = READERS.find((x) => x.name.startsWith(name));
  const text = logOf(j).slice(0, 512 * 1024);
  if (!rd.line) { const m = new RegExp(rd.regex).exec(text); return m ? m[1] : null; }
  const l = text.split(/\r?\n/).find((x) => new RegExp(rd.line).test(x));
  const m = l && new RegExp(rd.regex).exec(l);
  return m ? m[1] : null;
}
const perfHubRead = (j) => readWith('perf hub', j);
const bedsRead = (j) => readWith('the test beds', j);
const rows = (j, file = 'jtl') => (j && j[file]) || [];
const lastEnd = (j, file = 'jtl') => { const x = rows(j, file); return x.length ? Math.max(...x.map((y) => y.ts + y.elapsed)) : null; };
const pg = (o) => (o && o.page) || null;
const snapsOf = (p) => (p && p.snaps) || [];
const snapAt = (p, t) => { let s = null; for (const x of snapsOf(p)) { if (x.t <= t) s = x; else break; } return s; };
const firstSnap = (p, after, pred) => snapsOf(p).find((s) => s.t >= after && pred(s)) || null;
const num = (text) => (text == null ? null : Number(String(text).replace(/[^0-9.]/g, '')));
const within = (v, lo, hi) => v != null && v >= lo && v <= hi;
const sec = (ms) => (ms == null ? null : Math.round(ms / 100) / 10);
// The /api/events requests the page made after a moment, and their spacing.
const eventsTries = (p, from, to) => ((p && p.requests) || []).filter((q) => q.path === '/api/events' && q.t >= from && q.t <= to).map((q) => q.t);
const gaps = (ts) => ts.slice(1).map((t, i) => sec(t - ts[i]));
// Each try after the first, timed from the failure of the try before it: the page waits 3 s after a failure
// (index.html connectSSE), and how long a refused connection takes to fail is the system's (about 2.3 s on Windows).
// The first try is timed from the stream's own failure (at or after `from`, the loss).
const retryWaits = (p, from, ts) => ts.map((t, i) => { const f = ((p && p.failed) || []).filter((x) => x.path === '/api/events' && x.t >= (i ? ts[i - 1] : from) && x.t <= t).pop(); return f ? sec(t - f.t) : null; });
const firstEnd = (j, file = 'jtl') => { const x = rows(j, file); return x.length ? Math.min(...x.map((y) => y.ts + y.elapsed)) : null; };
const plannedOf = (j) => (j && j.plannedRows) || null;

// --- the checks -------------------------------------------------------------------------------
// Each: its id (written here, never renumbered), the map row, the case, the control (the run whose same
// check must fail), what is checked, the rule, and f(o, x) -> { expected, actual, ok }: o is what a run
// left, x the case judged (its port P and the data set), so a control is judged against the case's own
// expectations.
const CHECKS = [
  // --- the start line (LID-S-004), every shape -------------------------------------------------
  { id: 'LID-L7-001', row: 'LID-S-004', case: 'base', control: 'ten-busy', what: 'one start line "Live Dashboard <version> started: <address>", after the banner and before the first sample ended', rule: `${DOC.readers}; ${DOC.predicted} 1`,
    f: (o) => { const j = J(o); const ls = startLines(j); const all = lines(j); const at = all.findIndex((l) => /Live Dashboard \S+ started: /.test(l));
      const banner = at > 0 && /={20,}/.test(all[at - 1]); const t = ls.length ? logTime(ls[0]) : null; const first = firstEnd(j);
      return r({ lines: 1, afterBanner: true, beforeFirstSample: true }, { lines: ls.length, afterBanner: banner, beforeFirstSample: t != null && first != null && t <= first }); } },
  { id: 'LID-L7-002', row: 'LID-S-100', case: 'base', control: 'ten-busy', what: "perf hub's reader takes the version: the pom's", rule: DOC.readers,
    f: (o) => r(POM_VERSION, perfHubRead(J(o))) },
  { id: 'LID-L7-003', row: 'LID-S-100', case: 'base', control: 'nine-busy', what: "the beds' reader takes the address: http://localhost:<the port that answered>", rule: DOC.readers,
    f: (o, x) => r(`http://localhost:${x.P}`, bedsRead(J(o))) },
  { id: 'LID-L7-004', row: 'LID-S-004', case: 'base', control: 'ten-busy', what: 'the address the start line prints opens the dashboard (GET answers 200)', rule: '"Open this URL in your browser" (the banner\'s next line)',
    f: (o) => r(200, (J(o) || {}).addressAnswer ?? null) },
  { id: 'LID-L7-005', row: 'LID-S-004', case: 'bind-127', control: 'base', what: "bind 127.0.0.1: the beds' reader takes http://127.0.0.1:<port>, which answers 200", rule: DOC.readers,
    f: (o, x) => r({ address: `http://127.0.0.1:${x.P}`, answer: 200 }, { address: bedsRead(J(o)), answer: (J(o) || {}).addressAnswer ?? null }) },
  { id: 'LID-L7-006', row: 'LID-S-024', case: 'token', control: 'base', what: "an access link: the beds' reader takes http://localhost:<port>/?token=<48 hex>; the link answers 302 to / with the cookie ld_access_<port>", rule: `${DOC.readers}; docs/Tutorial/10-Configuration.md (access link)`,
    f: (o, x) => { const a = bedsRead(J(o)); const j = J(o) || {};
      return r({ address: `http://localhost:${x.P}/?token=<48 hex>`, answer: 302, cookie: true },
        { address: a && a.replace(/token=[0-9a-f]{48}$/, 'token=<48 hex>'), answer: j.addressAnswer ?? null, cookie: !!j.addressCookie }); } },
  { id: 'LID-L7-007', row: 'LID-S-004', case: 'token', control: 'ten-busy', what: "an access link: perf hub's reader still takes the version", rule: DOC.readers,
    f: (o) => r(POM_VERSION, perfHubRead(J(o))) },
  { id: 'LID-L7-008', row: 'LID-S-004', case: 'bind-ipv6', control: 'base', known: 'C-0160', what: 'bind ::1: the address the start line prints is a URL of [::1] and the port, and it opens the dashboard', rule: '"Open this URL in your browser"; docs/Tutorial/10-Configuration.md names [::1] among the local names',
    f: (o, x) => { const a = bedsRead(J(o)); let host = null; let port = null; try { const u = new URL(a); host = u.hostname; port = Number(u.port); } catch { host = `not a URL: ${a}`; }
      return r({ host: '[::1]', port: x.P, answer: 200 }, { host, port, answer: (J(o) || {}).addressAnswer ?? null, dashboardOnItsBind: (J(o) || {}).boundAnswer ?? null },
        host === '[::1]' && port === x.P && (J(o) || {}).addressAnswer === 200); } },
  { id: 'LID-L7-009', row: 'LID-S-004', case: 'second-run', control: 'base', what: 'a second run in one JVM: a second start line in the same jmeter.log, both naming port P; perf hub\'s first match still the version', rule: `${DOC.readers}; ${DOC.closed}`,
    f: (o, x) => { const ls = startLines(J(o)); return r({ lines: 2, addresses: [`http://localhost:${x.P}`, `http://localhost:${x.P}`], version: POM_VERSION },
      { lines: ls.length, addresses: ls.map((l) => (/started: (\S+)/.exec(l) || [])[1]), version: perfHubRead(J(o)) }); } },
  { id: 'LID-L7-010', row: 'LID-S-005', case: 'nine-busy', control: 'base', what: 'nine ports taken: the start line names P+9, the port that answers', rule: `${DOC.life}: "the log is the only place that records which"`,
    f: (o, x) => r({ answered: x.P + 9, address: `http://localhost:${x.P + 9}` }, { answered: (J(o) || {}).found ?? null, address: bedsRead(J(o)) }) },
  { id: 'LID-L7-011', row: 'LID-S-005', case: 'two-jmeter', control: 'base', what: "two JMeter: A's start line names P, B's names P+1", rule: `${DOC.life}; ${DOC.readers}`,
    f: (o, x) => r([`http://localhost:${x.P}`, `http://localhost:${x.P + 1}`], [bedsRead(J(o, 'A')), bedsRead(J(o, 'B'))]) },
  { id: 'LID-L7-012', row: 'LID-S-102', case: 'base', control: 'nine-busy', what: 'jmeter.log "Dashboard HTTP server started on localhost:<port>"', rule: 'DashboardServer.start, the line the inventory lists (LID-S-102)',
    f: (o, x) => r(1, logCount(J(o), new RegExp(`Dashboard HTTP server started on localhost:${x.P}$`))) },
  // --- ports taken, two JMeter at once (LID-R-041, R-042, R-029, S-005) ---------------------------
  { id: 'LID-L7-013', row: 'LID-R-042', case: 'two-jmeter', control: 'base', what: 'two JMeter with one port: A answers on P, B on P+1', rule: `${DOC.life}: "running several JMeter instances at once gives each its own dashboard on its own port"`,
    f: (o, x) => r([x.P, x.P + 1], [(J(o, 'A') || {}).found ?? null, (J(o, 'B') || {}).found ?? null]) },
  { id: 'LID-L7-014', row: 'LID-R-041', case: 'two-jmeter', control: 'base', what: "B's jmeter.log: 'Port P was in use, using port P+1 instead'", rule: `${DOC.life}: logs "Port 7566 was in use, using port 7567 instead"`,
    f: (o, x) => r(1, logCount(J(o, 'B'), new RegExp(`Port ${x.P} was in use, using port ${x.P + 1} instead`))) },
  { id: 'LID-L7-015', row: 'LID-R-042', case: 'two-jmeter', control: 'base', what: "each dashboard names its own run: /api/status testName is A's and B's own", rule: `${DOC.life}; the test's name (-JtestPlanName)`,
    f: (o) => r(['L7 run A', 'L7 run B'], [((J(o, 'A') || {}).status || {}).testName ?? null, ((J(o, 'B') || {}).status || {}).testName ?? null]) },
  { id: 'LID-L7-016', row: 'LID-R-042', case: 'two-jmeter', control: 'base', what: "each dashboard counts its own run: each final catch-up's total = its own results file's rows", rule: "each JMeter's own results file",
    f: (o) => { const tot = (j) => (j && j.final && j.final.cumulativeStats ? j.final.cumulativeStats.totalSamples : null);
      const a = J(o, 'A'); const b = J(o, 'B');
      return r([rows(a).length || null, rows(b).length || null], [tot(a), tot(b)], !!a && !!b && rows(a).length > 0 && rows(b).length > 0 && rows(a).length !== rows(b).length && tot(a) === rows(a).length && tot(b) === rows(b).length); } },
  { id: 'LID-L7-017', row: 'LID-R-042', case: 'two-jmeter', control: 'base', what: 'the two servers have different serverInstanceIds and their pages different stop tokens', rule: `${DOC.feat} "Both requests carry a per-server token"`,
    f: (o) => { const a = J(o, 'A') || {}; const b = J(o, 'B') || {};
      return r({ instances: 'two, different', tokens: 'two, different' }, { instances: a.instance && b.instance ? (a.instance !== b.instance ? 'two, different' : 'the same') : 'missing', tokens: a.pageToken && b.pageToken ? (a.pageToken !== b.pageToken ? 'two, different' : 'the same') : 'missing' }); } },
  { id: 'LID-L7-018', row: 'LID-S-021', case: 'two-jmeter', control: 'base', what: "A's stop token sent to B's /api/stop: 403 {\"error\":\"missing or invalid stop token\"}, and B runs to its planned end", rule: `${DOC.feat} "a foreign page cannot trigger them"`,
    f: (o, x) => { const b = J(o, 'B') || {}; const c = b.crossStop || {};
      return r({ status: 403, body: { error: 'missing or invalid stop token' }, rows: 'all planned' }, { status: c.status ?? null, body: c.json ?? null, rows: `${rows(b).length} of ${plannedOf(b)}` }, c.status === 403 && eq(c.json, { error: 'missing or invalid stop token' }) && rows(b).length > 0 && rows(b).length === plannedOf(b)); } },
  { id: 'LID-L7-019', row: 'LID-R-005', case: 'two-jmeter', control: 'shutdown-page', what: 'with no tab, each JMeter exits 0 within the idle timeout (3 s) + 5 s of its own end', rule: DOC.idle,
    f: (o) => { const after = (j) => (j && j.times && j.times.exit && logLineAt(j, /Test ended\. Dashboard remains/) ? sec(j.times.exit - logLineAt(j, /Test ended\. Dashboard remains/)) : null);
      const a = J(o, 'A'); const b = J(o, 'B');
      return r('exit 0 within 8 s of the end, both', { A: a ? `exit ${a.exitCode}, ${after(a)} s` : null, B: b ? `exit ${b.exitCode}, ${after(b)} s` : null },
        !!a && !!b && a.exitCode === 0 && b.exitCode === 0 && within(after(a), 0, 8) && within(after(b), 0, 8)); } },
  { id: 'LID-L7-020', row: 'LID-S-006', case: 'ten-busy', control: 'nine-busy', what: 'ten ports taken: no dashboard (no port of P+10 to P+19 opens) and stderr says "Live Dashboard: NOT started (Could not start the dashboard on localhost, ports P-P+9) - this run has no dashboard."', rule: `${DOC.life}: "If you run more than ten at once, the later ones get no dashboard at all; that failure is printed to stderr as Live Dashboard: NOT started"`,
    f: (o, x) => { const j = J(o) || {}; const line = (/Live Dashboard: NOT started[^\r\n]*/.exec(j.out || '') || [])[0] || null;
      return r({ opened: 0, stderr: `Live Dashboard: NOT started (Could not start the dashboard on localhost, ports ${x.P}-${x.P + 9}) - this run has no dashboard.` }, { opened: j.found ? 1 : (j.portSeenOpen ?? null), stderr: line }); } },
  { id: 'LID-L7-021', row: 'LID-S-006', case: 'ten-busy', control: 'nine-busy', what: 'ten ports taken: jmeter.log "Failed to start Live Dashboard on port P"', rule: 'LiveDashboardListener.startDashboard; inventory LID-R-001',
    f: (o, x) => r(1, logCount(J(o), new RegExp(`Failed to start Live Dashboard on port ${x.P}: `))) },
  { id: 'LID-L7-022', row: 'LID-R-001', case: 'ten-busy', control: 'base', what: 'ten ports taken: the run is unharmed: every planned row in the results file, and JMeter exits 0 within 3 s of its last sample (no server to wait for)', rule: `${DOC.life}; inventory LID-R-001 (the aggregator rolled back)`,
    f: (o, x) => { const j = J(o) || {}; const d = j.times && j.times.exit && lastEnd(j) ? sec(j.times.exit - lastEnd(j)) : null;
      return r({ rows: 'all planned', exit: 0, exitAfterLastSample: '<= 3 s' }, { rows: `${rows(j).length} of ${plannedOf(j)}`, exit: j.exitCode ?? null, exitAfterLastSample: d }, rows(j).length > 0 && rows(j).length === plannedOf(j) && j.exitCode === 0 && within(d, 0, 3)); } },
  { id: 'LID-L7-023', row: 'LID-R-029', case: 'nine-busy', control: 'base', what: "nine ports taken: the dashboard answers on P+9, logged 'Port P was in use, using port P+9 instead'", rule: `${DOC.life}; docs/Tutorial/10-Configuration.md "Auto-increments to next available port (up to 7575)"`,
    f: (o, x) => r({ answered: x.P + 9, logged: 1 }, { answered: (J(o) || {}).found ?? null, logged: logCount(J(o), new RegExp(`Port ${x.P} was in use, using port ${x.P + 9} instead`)) }) },
  // --- Stop Test through the page (LID-S-021, S-085, R-003, R-004, S-101) ---------------------------
  { id: 'LID-L7-052', row: 'LID-R-008', case: 'stop-page', control: 'idle-tab', what: 'a page opened while the run runs: CONNECTING, then CONNECTED, then LIVE with status Running, LIVE within 3 s of opening', rule: 'index.html connectSSE and the catch-up (inventory LID-R-008, LID-R-002); docs/Tutorial/08-Live-Features.md "Connection Status"',
    f: (o) => { const p = pg(o); const order = []; for (const x of snapsOf(p)) { if (order[order.length - 1] !== x.label) order.push(x.label); if (x.label !== 'CONNECTING' && x.label !== 'CONNECTED') break; }
      const live = p ? firstSnap(p, p.opened, (x) => x.label === 'LIVE') : null;
      return r({ order: 'CONNECTING, CONNECTED, LIVE', status: 'Running', within: '<= 3 s' }, { order: order.join(', '), status: live ? live.status : null, within: live ? sec(live.t - p.opened) : null },
        order.join(', ') === 'CONNECTING, CONNECTED, LIVE' && !!live && live.status === 'Running' && live.t - p.opened <= 3000); } },
  { id: 'LID-L7-024', row: 'LID-S-085', case: 'stop-page', control: 'base', what: "the page the real server served carries a stop token, not the placeholder __LD_STOP_TOKEN__ (a UUID)", rule: `${DOC.feat} "Both requests carry a per-server token"`,
    f: (o) => { const t = (snapsOf(pg(o))[0] || {}).token ?? null; return r('a UUID', t, typeof t === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(t)); } },
  { id: 'LID-L7-025', row: 'LID-S-085', case: 'stop-page', control: 'shutdown-page', what: 'Stop pressed and the confirm dismissed: nothing is sent, nothing logged, the run goes on', rule: `${DOC.feat}: "Both require a confirmation dialog"`,
    f: (o) => { const p = pg(o) || {}; const d = (p.dialogs || []).find((x) => x.answer === 'dismiss'); const accepted = (p.dialogs || []).find((x) => x.answer === 'accept');
      const until = accepted ? accepted.t : Infinity; const posts = d ? (p.requests || []).filter((q) => q.method === 'POST' && q.t >= d.t && q.t < until).length : null;
      const logged = d && accepted ? lines(J(o)).filter((l) => /Stop test requested from dashboard/.test(l) && logTime(l) < accepted.t).length : null;
      const s = d ? snapAt(p, d.t + 1000) : null;
      return r({ dismissed: true, posts: 0, logged: 0, status: 'Running' }, { dismissed: !!d, posts, logged, status: s ? s.status : null }); } },
  { id: 'LID-L7-026', row: 'LID-S-021', case: 'stop-page', control: 'kill-new-run', what: 'Stop confirmed: POST /api/stop with X-Stop-Token = the page\'s token, answered 200 {"status":"stopping"}', rule: DOC.stop,
    f: (o) => { const p = pg(o) || {}; const q = (p.requests || []).find((x) => x.method === 'POST' && x.path === '/api/stop'); const a = (p.posts || []).find((x) => x.path === '/api/stop');
      const token = (snapsOf(p)[0] || {}).token;
      let body = null; try { body = a && JSON.parse(a.body); } catch { body = a ? a.body : null; }
      return r({ sent: 'the page\'s token', status: 200, body: { status: 'stopping' } }, { sent: q ? (q.stopToken && q.stopToken === token ? 'the page\'s token' : `another: ${q.stopToken}`) : null, status: a ? a.status : null, body }); } },
  { id: 'LID-L7-027', row: 'LID-R-003', case: 'stop-page', control: 'kill-new-run', what: 'after the answer: status Stopping (or Ended once the run has ended), never Running again; Stop disabled from the answer on', rule: `${DOC.stop}: "the header status shows Stopping until the test actually ends -- data updates that arrive during the wind-down do not re-enable it"`,
    f: (o) => { const p = pg(o) || {}; const a = (p.posts || []).find((x) => x.path === '/api/stop');
      if (!a || !(a.status >= 200 && a.status < 300)) return r('Stopping or Ended, Stop disabled', a ? `answer ${a.status}` : 'no answer', false);
      const acc = (p.dialogs || []).find((d) => d.type === 'confirm' && d.answer === 'accept'); const stopping = acc ? firstSnap(p, acc.t, (x) => x.status === 'Stopping') : null;
      // The run can end before the stop's answer reaches the page: the engine stops and the server sends testEnded while
      // the answer is on its way, and the page goes from Running to Ended with no Stopping between, as the docs allow
      // (Stopping "until the test actually ends"). Seen 2026-12-23 in a whole L7 run (M-LID-SELFTEST-02): Ended 21 ms
      // after the accept, the answer at 23 ms. Only then is Ended taken in Stopping's place: an end after the answer
      // must still show Stopping first.
      const endedFirst = acc && !stopping ? firstSnap(p, acc.t, (x) => x.status === 'Ended') : null;
      const s0 = stopping || (endedFirst && endedFirst.t <= a.t ? endedFirst : null);
      const after = s0 ? snapsOf(p).filter((s) => s.t >= s0.t && s.t <= (p.closed || Infinity)) : [];
      const words = [...new Set(after.map((s) => s.status))]; const enabled = after.filter((s) => !s.stopDisabled).length;
      return r({ stoppingWithin: '<= 1 s of the answer', statuses: 'Stopping, Ended', stopEnabled: 0 }, { stoppingWithin: s0 ? sec(s0.t - a.t) : null, statuses: words.join(', '), stopEnabled: enabled },
        !!s0 && s0.t - a.t <= 1000 && words.every((w) => w === 'Stopping' || w === 'Ended') && words[words.length - 1] === 'Ended' && enabled === 0); } },
  { id: 'LID-L7-028', row: 'LID-S-101', case: 'stop-page', control: 'shutdown-page', what: 'jmeter.log "Stop test requested from dashboard", once', rule: 'DashboardServer.handleStop; inventory LID-S-101',
    f: (o) => r(1, logCount(J(o), /Stop test requested from dashboard/)) },
  { id: 'LID-L7-029', row: 'LID-S-021', case: 'stop-page', control: 'idle-tab', what: 'the run ends early: fewer rows than planned, the last sample ending within 3 s of the confirmed click', rule: `${DOC.stop}: "currently running samplers finish before the test ends"`,
    f: (o, x) => { const p = pg(o) || {}; const acc = (p.dialogs || []).find((d) => d.answer === 'accept' && d.type === 'confirm'); const j = J(o);
      const d = acc && lastEnd(j) ? sec(lastEnd(j) - acc.t) : null;
      return r({ rows: 'below planned', lastSampleAfterClick: '<= 3 s' }, { rows: `${rows(j).length} of ${plannedOf(j)}`, lastSampleAfterClick: d }, !!acc && rows(j).length > 0 && rows(j).length < plannedOf(j) && within(d, -1, 3)); } },
  { id: 'LID-L7-030', row: 'LID-R-004', case: 'stop-page', control: 'kill-new-run', what: 'within 5 s of the end the page shows status Ended, badge ENDED, Stop disabled and the idle info icon', rule: `${DOC.feat} "Keep Alive After Test"; docs/Tutorial/08-Live-Features.md "ENDED"`,
    f: (o) => { const p = pg(o); const end = logLineAt(J(o), /Test ended\. Dashboard remains/);
      const s = end ? firstSnap(p, end, (x) => x.status === 'Ended' && x.label === 'ENDED' && x.stopDisabled && x.idleInfo) : null;
      const last = end ? snapAt(p, end + 5000) : null;
      return r({ status: 'Ended', badge: 'ENDED', stopDisabled: true, idleInfo: true, within: '<= 5 s' }, s ? { status: s.status, badge: s.label, stopDisabled: s.stopDisabled, idleInfo: s.idleInfo, within: sec(s.t - end) } : { at5s: last }, !!s && s.t - end <= 5000); } },
  { id: 'LID-L7-031', row: 'LID-R-005', case: 'stop-page', control: 'base', what: 'a tab attached holds the server past the idle timeout (3 s): it still answers 8 s after the end, and no idle stop is logged while the tab is open', rule: `${DOC.life}: "An open dashboard tab holds the connection, so the countdown does not start until you close it"`,
    f: (o) => { const j = J(o) || {}; const p = pg(o) || {}; const idle = logLineAt(j, /Idle timeout reached/);
      return r({ answersAt8s: 200, idleStopWhileOpen: false }, { answersAt8s: j.answerAt8 ?? null, idleStopWhileOpen: idle != null && p.closed != null ? idle < p.closed : (p.closed == null ? null : false) }); } },
  { id: 'LID-L7-032', row: 'LID-R-005', case: 'stop-page', control: 'shutdown-page', what: 'the tab closed: the server stops 3 to 8 s later (the idle timeout after the 2 s heartbeat notices the tab, which can take two of its writes), JMeter exits 0 at most 1.5 s after, "Idle timeout reached (3s with no clients)" logged', rule: `${DOC.idle}; DashboardServer.startHeartbeat (every 2 s); predictions.md 19, revised after the first run`,
    f: (o) => { const j = J(o) || {}; const p = pg(o) || {}; const stopped = logLineAt(j, /Dashboard server stopped on port/);
      const a = p.closed && stopped ? sec(stopped - p.closed) : null; const b = stopped && j.times && j.times.exit ? sec(j.times.exit - stopped) : null;
      return r({ stoppedAfterClose: '3 to 8 s', exitAfterStop: '<= 1.5 s', exit: 0, logged: 1 }, { stoppedAfterClose: a, exitAfterStop: b, exit: j.exitCode ?? null, logged: logCount(j, /Idle timeout reached \(3s with no clients\)/) },
        within(a, 3, 8) && within(b, 0, 1.5) && j.exitCode === 0 && logCount(j, /Idle timeout reached \(3s with no clients\)/) === 1); } },
  { id: 'LID-L7-033', row: 'LID-S-085', case: 'stop-page', control: 'base', what: "the results file's rows all parse and number the page's final Total Samples", rule: 'the results file; docs/Tutorial/02-Summary-Tab.md (Total Samples)',
    f: (o) => { const j = J(o) || {}; const last = snapsOf(pg(o)).slice(-1)[0];
      return r({ rows: rows(j).length || null, unparsed: 0 }, { pageTotal: last ? num(last.samples) : null, unparsed: j.badRows ?? null }, !!last && rows(j).length > 0 && num(last.samples) === rows(j).length && j.badRows === 0); } },
  // --- Shutdown through the page (LID-S-022, S-086, R-011, R-043, S-097) ----------------------------
  { id: 'LID-L7-034', row: 'LID-S-086', case: 'shutdown-page', control: 'stop-page', what: 'Shutdown confirmed: POST /api/stop-now with the page\'s token, answered 200 {"status":"shutting down"}; Shutdown disabled', rule: DOC.shut,
    f: (o) => { const p = pg(o) || {}; const q = (p.requests || []).find((x) => x.method === 'POST' && x.path === '/api/stop-now'); const a = (p.posts || []).find((x) => x.path === '/api/stop-now');
      const token = (snapsOf(p)[0] || {}).token; let body = null; try { body = a && JSON.parse(a.body); } catch { body = a ? a.body : null; }
      const s = a ? firstSnap(p, a.t, (x) => x.stopNowDisabled) : null;
      return r({ sent: 'the page\'s token', status: 200, body: { status: 'shutting down' }, disabled: true }, { sent: q ? (q.stopToken === token ? 'the page\'s token' : `another: ${q.stopToken}`) : null, status: a ? a.status : null, body, disabled: !!s }); } },
  { id: 'LID-L7-035', row: 'LID-S-101', case: 'shutdown-page', control: 'stop-page', what: 'jmeter.log "Shutdown requested from dashboard", then "Shutting down JMeter process"', rule: 'DashboardServer.handleStopNow; inventory LID-S-101',
    f: (o) => { const a = logLineAt(J(o), /Shutdown requested from dashboard/); const b = logLineAt(J(o), /Shutting down JMeter process/);
      return r({ requested: true, shuttingDownAfter: true }, { requested: a != null, shuttingDownAfter: a != null && b != null && b >= a }); } },
  { id: 'LID-L7-036', row: 'LID-S-022', case: 'shutdown-page', control: 'stop-page', what: 'JMeter exits within 3 s of the confirmed click, exit code 0', rule: `${DOC.shut}: "terminates the JMeter process itself"`,
    f: (o) => { const j = J(o) || {}; const acc = ((pg(o) || {}).dialogs || []).find((d) => d.answer === 'accept'); const d = acc && j.times && j.times.exit ? sec(j.times.exit - acc.t) : null;
      return r({ exitAfterClick: '<= 3 s', exit: 0 }, { exitAfterClick: d, exit: j.exitCode ?? null }, within(d, 0, 3) && j.exitCode === 0); } },
  { id: 'LID-L7-037', row: 'LID-R-011', case: 'shutdown-page', control: 'stop-page', what: 'the loss is unannounced: DISCONNECTED within 4 s of the exit, the cards keep their numbers (above 0), no reload link and no different-run notice', rule: DOC.reconnect,
    f: (o) => { const j = J(o) || {}; const p = pg(o); const ex = j.times && j.times.exit;
      const s = ex ? firstSnap(p, ex - 500, (x) => x.label === 'DISCONNECTED') : null; const before = ex ? snapAt(p, ex - 200) : null; const after = snapsOf(p).filter((x) => s && x.t >= s.t);
      const kept = !!before && after.length > 0 && after.every((x) => x.samples === before.samples) && num(before.samples) > 0;
      return r({ disconnectedWithin: '<= 4 s', numbersKept: true, reloadLink: false, differentRun: false }, { disconnectedWithin: s ? sec(s.t - ex) : null, numbersKept: kept, reloadLink: after.some((x) => x.newRun), differentRun: after.some((x) => x.differentRun) },
        !!s && s.t - ex <= 4000 && kept && !after.some((x) => x.newRun || x.differentRun)); } },
  { id: 'LID-L7-038', row: 'LID-S-097', case: 'shutdown-page', control: 'stop-page', what: 'the page tries /api/events again 3 s after each failure: at least 2 tries in the 12 s after the exit, each 3 s (± 0.5 s) after the failure of the one before', rule: `${DOC.reconnect}: "auto-reconnecting every 3s"; predictions.md 25, revised after the first run`,
    f: (o) => { const j = J(o) || {}; const p = pg(o); const ex = j.times && j.times.exit; const t = ex ? eventsTries(p, ex, ex + 12000) : []; const w = retryWaits(p, ex - 1000, t);
      return r({ triesAfterExit: '>= 2', waitsAfterFailure: '3 s ± 0.5 each' }, { triesAfterExit: t.length, waitsAfterFailure: w }, t.length >= 2 && w.every((x) => within(x, 2.5, 3.5))); } },
  { id: 'LID-L7-039', row: 'LID-S-022', case: 'shutdown-page', control: 'idle-tab', what: "the results file: fewer rows than planned, every row parses, at least the page's last Total Samples", rule: `${DOC.shut}: "stops the test immediately (in-flight samplers are aborted)"`,
    f: (o, x) => { const j = J(o) || {}; const p = pg(o); const ex = j.times && j.times.exit; const s = ex ? snapAt(p, ex) : null;
      return r({ rows: 'below planned', unparsed: 0, atLeastPage: true }, { rows: `${rows(j).length} of ${plannedOf(j)}`, unparsed: j.badRows ?? null, page: s ? num(s.samples) : null },
        rows(j).length > 0 && rows(j).length < plannedOf(j) && j.badRows === 0 && !!s && rows(j).length >= num(s.samples)); } },
  // --- killed with a page attached, then a new run on the port (LID-R-043, R-044, R-013, S-097) ----------
  { id: 'LID-L7-040', row: 'LID-R-043', case: 'kill-new-run', control: 'stop-page', what: 'A killed outright: DISCONNECTED within 4 s, the numbers kept, then a try 3 s after each failure (at least 2 before B starts)', rule: DOC.reconnect,
    f: (o) => { const a = J(o, 'A') || {}; const p = pg(o); const k = a.times && a.times.kill; const bStart = (J(o, 'B') || {}).times ? J(o, 'B').times.spawn : null;
      const s = k ? firstSnap(p, k, (x) => x.label === 'DISCONNECTED') : null; const before = s ? snapsOf(p)[snapsOf(p).indexOf(s) - 1] : null;
      const kept = !!s && !!before && s.samples === before.samples && num(before.samples) > 0; const t = k && bStart ? eventsTries(p, k, bStart) : []; const w = retryWaits(p, k - 100, t);
      return r({ disconnectedWithin: '<= 4 s', numbersKept: true, triesBeforeB: '>= 2', waitsAfterFailure: '3 s ± 0.5 each' }, { disconnectedWithin: s ? sec(s.t - k) : null, numbersKept: kept, shown: before ? before.samples : null, triesBeforeB: t.length, waitsAfterFailure: w },
        !!s && s.t - k <= 4000 && kept && t.length >= 2 && w.every((x) => within(x, 2.5, 3.5))); } },
  { id: 'LID-L7-054', row: 'LID-R-043', case: 'kill-new-run', control: 'stop-page', what: 'A killed outright: the status says "Connection lost, last update" with a time at most 4 s before the kill, then how long ago; Stop Test and Shutdown are disabled until B is on the page', rule: 'docs/Tutorial/08-Live-Features.md "When the connection is lost"',
    f: (o) => { const a = J(o, 'A') || {}; const p = pg(o); const k = a.times && a.times.kill; const s = k ? firstSnap(p, k, (x) => /^Connection lost/.test(x.status)) : null;
      const back = s ? firstSnap(p, s.t, (x) => x.label === 'LIVE') : null; const lost = s ? snapsOf(p).filter((x) => x.t >= s.t && (!back || x.t < back.t)) : [];
      const m = s ? /^Connection lost, last update (\d\d):(\d\d):(\d\d), \d+ seconds? ago$/.exec(s.status) : null; const at = m ? new Date(k).setHours(+m[1], +m[2], +m[3], 0) : null; const before = at ? sec(k - at) : null;
      const same = m ? `last update ${m[1]}:${m[2]}:${m[3]},` : null; const later = lost.slice(-1)[0];
      return r({ lastUpdateBeforeKill: '0 to 4 s', sameTimeAllAlong: true, buttonsDisabled: true, runningAfterB: 'Running' }, { status: s ? s.status : null, later: later ? later.status : null, lastUpdateBeforeKill: before, sameTimeAllAlong: lost.length > 1 && lost.every((x) => x.status.includes(same)), buttonsDisabled: lost.length > 0 && lost.every((x) => x.stopDisabled && x.stopNowDisabled), runningAfterB: back ? back.status : null },
        within(before, -1, 4) && lost.length > 1 && lost.every((x) => x.status.includes(same) && x.stopDisabled && x.stopNowDisabled) && !!back && back.status === 'Running' && !back.stopDisabled); } },
  { id: 'LID-L7-041', row: 'LID-R-041', case: 'kill-new-run', control: 'two-jmeter', what: 'B, started once A is gone, with the same port: it answers on P', rule: `${DOC.life}: "the tab reconnects on its own to whatever now holds that port"`,
    f: (o, x) => r(x.P, (J(o, 'B') || {}).found ?? null) },
  { id: 'LID-L7-042', row: 'LID-R-013', case: 'kill-new-run', control: 'second-run', what: "the tab re-attaches to B within 5 s of B answering (a try every 3 s after a failure): LIVE, 'now showing a different run', B's name, B's own Total Samples (no more than B's rows ended by then), another serverInstanceId", rule: `${DOC.life}: "and says so when it notices"; ${DOC.reconnect}`,
    f: (o) => { const b = J(o, 'B') || {}; const p = pg(o); const found = b.times && b.times.found; const k = (J(o, 'A') || {}).times ? J(o, 'A').times.kill : null;
      const before = k ? snapAt(p, k - 100) : null; const s = found ? firstSnap(p, found, (x) => x.label === 'LIVE' && x.differentRun && x.testName === 'L7 run B') : null;
      const bDone = s ? rows(b).filter((y) => y.ts + y.elapsed <= s.t + 1000).length : null;
      return r({ within: '<= 5 s', badge: 'LIVE', notice: true, name: 'L7 run B', total: `<= B's ${bDone} rows ended by then`, newInstance: true },
        s ? { within: sec(s.t - found), badge: s.label, notice: s.differentRun, name: s.testName, total: num(s.samples), newInstance: !!before && s.instance !== before.instance } : { within: null, at10s: found ? snapAt(p, found + 10000) : null },
        !!s && s.t - found <= 5000 && !!before && num(s.samples) <= bDone && !!s.instance && s.instance !== before.instance); } },
  { id: 'LID-L7-043', row: 'LID-S-085', case: 'kill-new-run', control: 'stop-page', what: "Stop on the re-attached tab carries A's token: 403, the alert 'Stop failed: missing or invalid stop token', Stop still enabled, B runs to its planned end", rule: `${DOC.feat}: "requests carry a per-server token so a foreign page cannot trigger them"; index.html stopFetch (a 403 for a stale token surfaces as an error and leaves the button usable)`,
    f: (o, x) => { const p = pg(o) || {}; const a = (p.posts || []).find((q) => q.path === '/api/stop'); const al = (p.dialogs || []).find((d) => d.type === 'alert');
      const s = a ? snapAt(p, a.t + 1500) : null; const b = J(o, 'B');
      return r({ status: 403, alert: 'Stop failed: missing or invalid stop token', stopEnabled: true, rowsB: 'all planned' }, { status: a ? a.status : null, alert: al ? al.message : null, stopEnabled: s ? !s.stopDisabled : null, rowsB: b ? `${rows(b).length} of ${plannedOf(b)}` : null },
        !!a && a.status === 403 && !!al && al.message === 'Stop failed: missing or invalid stop token' && !!s && !s.stopDisabled && rows(b).length > 0 && rows(b).length === plannedOf(b)); } },
  // --- a second run in the same JVM (LID-R-006, R-012, S-036) -------------------------------------
  { id: 'LID-L7-044', row: 'LID-R-012', case: 'second-run', control: 'kill-new-run', known: 'C-0159', knownRace: true, what: "run 2 starts: the tab attached to run 1 shows CLOSED and the reload link, and keeps run 1's Total Samples", rule: DOC.closed,
    f: (o) => { const p = pg(o) || {}; const go = (o.times || {}).go; const s = go ? firstSnap(p, go, (x) => x.label === 'CLOSED') : null; const one = rows(J(o), 'jtl1').length;
      return r({ badge: 'CLOSED', reloadLink: true, total: one || null }, s ? { badge: s.label, reloadLink: s.newRun, total: num(s.samples) } : { badge: null, at5s: go ? snapAt(p, go + 5000) : null }, !!s && s.newRun && num(s.samples) === one && one > 0); } },
  { id: 'LID-L7-045', row: 'LID-S-097', case: 'second-run', control: 'shutdown-page', known: 'C-0159', knownRace: true, what: 'run 2 started: the tab attached to run 1 opens no new /api/events in the 6 s after', rule: `${DOC.closed}: "permanently disables auto-reconnect"`,
    f: (o) => { const p = pg(o) || {}; const go = (o.times || {}).go; const t = go ? eventsTries(p, go, go + 6000) : null;
      return r({ triesIn6s: 0 }, { triesIn6s: t ? t.length : null }, !!go && (p.reloaded == null || p.reloaded >= go + 6000) && t.length === 0); } },
  { id: 'LID-L7-046', row: 'LID-R-006', case: 'second-run', control: 'base', what: 'jmeter.log: "Dashboard server stopped on port P" before run 2\'s start line, which names P', rule: `${DOC.closed}: "A new server starts on the same port"`,
    f: (o, x) => { const ls = lines(J(o)); const second = ls.map((l, i) => [l, i]).filter(([l]) => /Live Dashboard \S+ started: /.test(l))[1];
      const stopped = ls.findIndex((l) => new RegExp(`Dashboard server stopped on port ${x.P}$`).test(l));
      return r({ stoppedBeforeSecondStart: true, secondAddress: `http://localhost:${x.P}` }, { stoppedBeforeSecondStart: !!second && stopped >= 0 && stopped < second[1], secondAddress: second ? (/started: (\S+)/.exec(second[0]) || [])[1] : null }); } },
  { id: 'LID-L7-047', row: 'LID-R-006', case: 'second-run', control: 'base', what: "run 2's dashboard counts only run 2: its catch-up total = run 2's rows (not run 1's + run 2's), another serverInstanceId", rule: `${DOC.closed}: "No data mixing between test runs"`,
    f: (o) => { const j = J(o) || {}; const two = rows(j, 'jtl2').length; const f = j.final2 || {};
      return r({ total: two || null, newInstance: true }, { total: f.cumulativeStats ? f.cumulativeStats.totalSamples : null, newInstance: !!j.instance1 && !!f.serverInstanceId && f.serverInstanceId !== j.instance1 }); } },
  { id: 'LID-L7-048', row: 'LID-S-036', case: 'second-run', control: 'kill-new-run', what: "the reload (the reload link's action) shows run 2: its name and its total", rule: `${DOC.closed}; index.html newRunNotice ("Reloading replaces the finished run shown here with the new one")`,
    f: (o) => { const p = pg(o) || {}; const s = p.reloaded ? firstSnap(p, p.reloaded, (x) => x.testName === 'L7 same JVM, run 2' && x.label === 'ENDED') : null; const two = rows(J(o), 'jtl2').length;
      return r({ name: 'L7 same JVM, run 2', total: two || null }, s ? { name: s.testName, total: num(s.samples) } : { name: null, last: snapsOf(p).slice(-1)[0] || null }, !!s && num(s.samples) === two && two > 0); } },
  // --- the idle timeout with a tab (LID-R-005, R-032, S-011) ----------------------------------------
  { id: 'LID-L7-049', row: 'LID-R-032', case: 'idle-tab', control: 'base', what: "idle 5 s: a tab opened 2 s after the end gets the ended run (ENDED, the run's total) and holds the server: it still answers 8 s after the end", rule: `${DOC.idle}: "The timeout resets whenever a browser connects"`,
    f: (o) => { const j = J(o) || {}; const p = pg(o); const s = p ? firstSnap(p, p.opened, (x) => x.label === 'ENDED') : null;
      return r({ badge: 'ENDED', total: rows(j).length || null, answersAt8s: 200 }, { badge: s ? s.label : null, total: s ? num(s.samples) : null, answersAt8s: j.answerAt8 ?? null }, !!s && num(s.samples) === rows(j).length && rows(j).length > 0 && j.answerAt8 === 200); } },
  { id: 'LID-L7-050', row: 'LID-R-005', case: 'idle-tab', control: 'shutdown-page', what: 'the tab closed 11 s after the end: the server stops 5 to 10 s later (the idle timeout after the heartbeat notices the tab), JMeter exits 0, one "Idle timeout reached (5s with no clients)"', rule: `${DOC.idle}; predictions.md 36, revised after the first run`,
    f: (o) => { const j = J(o) || {}; const p = pg(o) || {}; const stopped = logLineAt(j, /Dashboard server stopped on port/); const a = p.closed && stopped ? sec(stopped - p.closed) : null;
      return r({ stoppedAfterClose: '5 to 10 s', exit: 0, logged: 1 }, { stoppedAfterClose: a, exit: j.exitCode ?? null, logged: logCount(j, /Idle timeout reached \(5s with no clients\)/) },
        within(a, 5, 10) && j.exitCode === 0 && logCount(j, /Idle timeout reached \(5s with no clients\)/) === 1); } },
  { id: 'LID-L7-051', row: 'LID-S-011', case: 'idle-tab', control: 'shutdown-page', what: 'the end-of-life lines: "Test ended. Dashboard remains at http://localhost:P for review." then "Dashboard server stopped on port P"', rule: 'inventory LID-S-011',
    f: (o, x) => { const a = logLineAt(J(o), new RegExp(`Test ended\\. Dashboard remains at http://localhost:${x.P} for review\\.`)); const b = logLineAt(J(o), new RegExp(`Dashboard server stopped on port ${x.P}$`));
      return r({ ended: true, stoppedAfter: true }, { ended: a != null, stoppedAfter: a != null && b != null && b >= a }); } },
];
const L7_DEF = {};
CHECKS.forEach((c) => {
  if (!/^LID-L7-\d{3}$/.test(c.id || '') || L7_DEF[c.id]) throw new Error(`check id ${c.id} missing, malformed or used twice`);
  if (!CASES.some((k) => k.id === c.case) || (c.control && !CASES.some((k) => k.id === c.control))) throw new Error(`check ${c.id} names an unknown case`);
  c.checkId = c.id; L7_DEF[c.id] = c.what;
});

// --- running: JMeter, the page ------------------------------------------------------------------
function planCopy(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plan.jmx'), fs.readFileSync(PLAN, 'utf8').replace('<!-- L8 element values -->', '<!-- no element values -->'));
}
// One JMeter, non-GUI: java -jar bin/ApacheJMeter.jar (the real exit code, no shell between).
function startJMeter(caseDir, label, props, env) {
  const dir = path.join(caseDir, label);
  planCopy(dir);
  const args = ['-Xms128m', '-Xmx384m', '-jar', path.join(env.home, 'bin', 'ApacheJMeter.jar'), '-n', '-t', 'plan.jmx', '-l', 'results.jtl', '-j', 'jmeter.log',
    ...Object.entries({ 'live.dashboard.open.browser': 'false', ...props }).map(([k, v]) => `-J${k}=${v}`)];
  const rec = watchProcess(spawn(env.java, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }), label, args.slice(args.indexOf('-n')));
  rec.plannedRows = Number(props['l8.loops']) * PER_ITERATION;
  return rec;
}
function watchProcess(child, label, args) {
  const rec = { label, args, times: { spawn: Date.now() }, out: '' };
  child.stdout.on('data', (d) => { rec.out += d; }); child.stderr.on('data', (d) => { rec.out += d; });
  const exitP = new Promise((res) => child.on('exit', (code, signal) => { rec.exitCode = code; rec.signal = signal; rec.times.exit = Date.now(); res(); }));
  Object.defineProperty(rec, 'child', { value: child, enumerable: false });
  Object.defineProperty(rec, 'exitP', { value: exitP, enumerable: false });
  return rec;
}
const exited = (rec) => rec.times.exit != null;
async function waitFound(rec, host, ports, ms = 60000, skip = []) {
  const t0 = Date.now();
  while (!exited(rec) && Date.now() - t0 < ms) {
    for (const p of ports) if (!skip.includes(p) && (await tcpOpen(host, p, 150))) { rec.found = p; rec.times.found = Date.now(); return p; }
    await sleep(100);
  }
  return null;
}
const readLogFile = (rec, dir) => { try { return fs.readFileSync(path.join(dir, rec.label, 'jmeter.log'), 'utf8'); } catch { return ''; } };
async function startLineOf(rec, dir, n = 1) {
  for (let i = 0; i < 80; i++) {
    const all = readLogFile(rec, dir).split(/\r?\n/).filter((l) => /Live Dashboard \S+ started: /.test(l));
    if (all.length >= n) return (/started: (\S+)/.exec(all[n - 1]) || [])[1];
    await sleep(100);
  }
  return null;
}
async function waitEnded(host, port, headers = {}, ms = 200000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const s = await request(host, port, '/api/status', { headers, timeout: 1000 });
    let j = null; try { j = s && JSON.parse(s.body); } catch { j = null; }
    if (j && j.testRunning === false) return { at: Date.now(), status: j };
    if (!s && !(await tcpOpen(host, port, 200))) return null;
    await sleep(250);
  }
  return null;
}
async function waitExit(rec, ms) { await Promise.race([rec.exitP, sleep(ms)]); if (!exited(rec)) { rec.killedAtLimit = true; rec.child.kill('SIGKILL'); await Promise.race([rec.exitP, sleep(5000)]); } }
const pageTokenOf = (body) => (/var LD_TOKEN='([^']+)'/.exec(body || '') || [])[1] || null;
// The address a start line prints, requested as a browser would: a link with ?token= answers 302 to /
// with its cookie; any other, 200 for the page.
async function requestAddress(rec, addr) {
  let u; try { u = new URL(addr); } catch { rec.addressAnswer = `not a URL: ${addr}`; return; }
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const a = await request(host, Number(u.port || 80), u.pathname + u.search);
  rec.addressAnswer = a ? a.status : null;
  rec.addressCookie = !!(a && [].concat(a.headers['set-cookie'] || []).some((s) => s.startsWith(`ld_access_${u.port}=`)));
}

let browserP = null;
function browser() {
  if (!browserP) {
    const req = createRequire(path.join(PROJECT, 'tests', 'playwright', 'package.json'));
    const { chromium } = req('playwright');
    browserP = chromium.launch();
  }
  return browserP;
}
// What the page shows, read in the page; the observer pushes one each time any of it changes.
function pageSnapshot() {
  const $ = (id) => document.getElementById(id);
  const shown = (id) => { const e = $(id); return !!e && getComputedStyle(e).display !== 'none'; };
  return { t: Date.now(), label: $('liveLabel').textContent, status: $('testStatus').textContent, stopDisabled: $('btnStop').disabled, stopNowDisabled: $('btnStopNow').disabled,
    newRun: shown('newRunNotice'), differentRun: shown('differentRunNotice'), idleInfo: shown('idleInfo'), samples: $('valSamples').textContent, testName: $('testName').textContent,
    instance: (window.S && window.S.serverInstanceId) || null, token: typeof window.LD_TOKEN === 'string' ? window.LD_TOKEN : null };
}
// Installed before the page's own script on every load of the page (a reload too): the first snapshot is taken
// when the document is parsed, before the stream can open, so CONNECTING is never missed.
const OBSERVER = `(() => { const snap = ${pageSnapshot.toString()}; window.__l7 = []; let last = '';
    const push = () => { const s = snap(); const k = JSON.stringify(Object.assign({}, s, { t: 0 })); if (k !== last) { last = k; window.__l7.push(s); } };
    document.addEventListener('DOMContentLoaded', () => { push(); new MutationObserver(push).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'style', 'class'] });
      setInterval(push, 200); }, { once: true }); })()`;
async function openPage(url) {
  const b = await browser();
  const ctx = await b.newContext();
  await ctx.addInitScript(OBSERVER);
  const page = await ctx.newPage();
  const rec = { url, opened: Date.now(), requests: [], failed: [], posts: [], dialogs: [], errors: [], snaps: [], nextDialog: 'accept' };
  page.on('request', (q) => { try { const u = new URL(q.url()); if (u.pathname.startsWith('/api/')) rec.requests.push({ t: Date.now(), method: q.method(), path: u.pathname, stopToken: q.headers()['x-stop-token'] ?? null }); } catch { /* not a URL of the page */ } });
  page.on('requestfailed', (q) => { try { rec.failed.push({ t: Date.now(), path: new URL(q.url()).pathname, error: (q.failure() || {}).errorText || null }); } catch { /* ignore */ } });
  page.on('response', async (s) => { if (s.request().method() !== 'POST') return; const e = { t: Date.now(), path: new URL(s.url()).pathname, status: s.status(), body: null }; rec.posts.push(e); try { e.body = await s.text(); } catch { /* the process is gone */ } });
  page.on('dialog', async (d) => { const e = { t: Date.now(), type: d.type(), message: d.message() }; if (d.type() === 'confirm') { e.answer = rec.nextDialog; if (rec.nextDialog === 'dismiss') await d.dismiss(); else await d.accept(); } else await d.accept(); rec.dialogs.push(e); });
  page.on('pageerror', (e) => rec.errors.push(String(e)));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  Object.defineProperty(rec, 'page', { value: page, enumerable: false });
  Object.defineProperty(rec, 'ctx', { value: ctx, enumerable: false });
  return rec;
}
// One evaluate takes the snapshots and empties the list, so none pushed between two calls is lost.
async function pull(rec) { try { const s = await rec.page.evaluate('(() => { const s = window.__l7 || []; window.__l7 = []; return s; })()'); rec.snaps.push(...s); } catch { /* the page is closed */ } }
async function now(rec) { await pull(rec); return rec.snaps[rec.snaps.length - 1] || null; }
async function waitPage(rec, pred, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const s = await now(rec); if (s && pred(s)) return s; await sleep(150); } return null; }
async function closePage(rec) { await pull(rec); rec.closed = Date.now(); await rec.ctx.close(); }
async function holdPorts(from, n) {
  const servers = [];
  // A connection to a held port (a port probe) is closed at once, so the release never waits for one.
  for (let p = from; p < from + n; p++) { const s = net.createServer((sock) => sock.destroy()); await new Promise((res, rej) => { s.once('error', rej); s.listen(p, '127.0.0.1', res); }); servers.push(s); }
  return () => { for (const s of servers) s.close(); };
}

// --- the scenarios ---------------------------------------------------------------------------
const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);
const SCENARIOS = {
  // one JMeter, no tab: the start line, the address it prints, when the server and JMeter end
  async simple(c, x, env, o, dir) {
    const host = c.host || '127.0.0.1';
    const release = c.hold ? await holdPorts(x.P, c.hold) : null;
    try {
      const a = startJMeter(dir, 'A', { 'l8.loops': x[c.size], 'l8.pace': x.pace, 'live.dashboard.port': x.P, 'live.dashboard.idle.timeout': 4, ...(c.J || {}) }, env);
      o.jm.A = a;
      if (c.expectNoDashboard) {
        a.portSeenOpen = 0;
        while (!exited(a) && Date.now() - a.times.spawn < 90000) { for (const p of range(x.P + c.hold, 20 - c.hold)) if (await tcpOpen(host, p, 100)) a.portSeenOpen++; await sleep(100); }
      } else if (await waitFound(a, host, range(x.P + (c.hold || 0), 20 - (c.hold || 0)), 60000)) {
        const addr = await startLineOf(a, dir);
        if (addr) await requestAddress(a, addr);
        // The dashboard itself, asked on the address it is bound to, so a printed address that fails is told apart
        // from a dashboard that does not answer.
        const d = await request(host, a.found, '/', {}); a.boundAnswer = d ? d.status : null;
        await waitEnded(host, a.found, {});
        while (!exited(a) && (await tcpOpen(host, a.found, 200))) await sleep(200);
      }
      await waitExit(a, 30000);
    } finally { if (release) release(); }
  },
  // two JMeter at once, one port
  async two(c, x, env, o, dir) {
    const a = startJMeter(dir, 'A', { 'l8.loops': x.second, 'l8.pace': x.pace, 'live.dashboard.port': x.P, 'live.dashboard.idle.timeout': 3, testPlanName: 'L7 run A' }, env);
    o.jm.A = a;
    if (!(await waitFound(a, '127.0.0.1', range(x.P, 20)))) return waitExit(a, 5000);
    const b = startJMeter(dir, 'B', { 'l8.loops': x.short, 'l8.pace': x.pace, 'live.dashboard.port': x.P, 'live.dashboard.idle.timeout': 3, testPlanName: 'L7 run B' }, env);
    o.jm.B = b;
    await waitFound(b, '127.0.0.1', range(x.P, 20), 60000, [a.found]);
    for (const j of [a, b]) {
      if (!j.found) continue;
      const s = await request('127.0.0.1', j.found, '/api/status'); try { j.status = JSON.parse(s.body); } catch { j.status = null; }
      const page = await request('127.0.0.1', j.found, '/'); j.pageToken = pageTokenOf(page && page.body);
      const cu = await catchup('127.0.0.1', j.found, {}); j.instance = cu ? cu.serverInstanceId : null;
    }
    if (b.found && a.pageToken) {
      const s = await request('127.0.0.1', b.found, '/api/stop', { method: 'POST', headers: { 'X-Stop-Token': a.pageToken } });
      b.crossStop = { status: s ? s.status : null, json: null }; try { b.crossStop.json = JSON.parse(s.body); } catch { b.crossStop.json = s ? s.body : null; }
    }
    for (const j of [b, a]) {
      if (!j.found) continue;
      if (await waitEnded('127.0.0.1', j.found, {})) j.final = decodeCatchup(await catchup('127.0.0.1', j.found, {}));
    }
    await Promise.all([waitExit(a, 40000), waitExit(b, 40000)]);
  },
  // Stop Test in the page: dismissed, then confirmed; the tab held 10 s past the end, then closed
  async stop(c, x, env, o, dir) {
    const a = startJMeter(dir, 'A', { 'l8.loops': x.long, 'l8.pace': x.pace, 'live.dashboard.port': x.P, 'live.dashboard.idle.timeout': 3 }, env);
    o.jm.A = a;
    if (!(await waitFound(a, '127.0.0.1', range(x.P, 20)))) return waitExit(a, 5000);
    const p = await openPage(`http://localhost:${a.found}/`); o.page = p;
    // The moment counts from the page's first numbers, so the page has a run to show when it comes.
    await waitPage(p, (s) => s.label === 'LIVE' && num(s.samples) > 0, 20000); o.times.numbers = Date.now();
    await sleep(x.stopAt);
    p.nextDialog = 'dismiss'; await p.page.click('#btnStop');
    await sleep(1500);
    p.nextDialog = 'accept'; await p.page.click('#btnStop');
    const end = await waitEnded('127.0.0.1', a.found, {}, 30000);
    if (end) {
      await sleep(8000 - (Date.now() - end.at));
      const s = await request('127.0.0.1', a.found, '/api/status', { timeout: 1500 }); a.answerAt8 = s ? s.status : null;
      await sleep(Math.max(0, 10000 - (Date.now() - end.at)));
    }
    await closePage(p);
    await waitExit(a, 30000);
  },
  // Shutdown in the page, confirmed; the tab watched 12 s after the exit
  async shutdown(c, x, env, o, dir) {
    const a = startJMeter(dir, 'A', { 'l8.loops': x.long, 'l8.pace': x.pace, 'live.dashboard.port': x.P, 'live.dashboard.idle.timeout': 30 }, env);
    o.jm.A = a;
    if (!(await waitFound(a, '127.0.0.1', range(x.P, 20)))) return waitExit(a, 5000);
    const p = await openPage(`http://localhost:${a.found}/`); o.page = p;
    await waitPage(p, (s) => s.label === 'LIVE' && num(s.samples) > 0, 20000); o.times.numbers = Date.now();
    await sleep(x.shutdownAt);
    p.nextDialog = 'accept'; await p.page.click('#btnStopNow');
    await waitExit(a, 15000);
    await sleep(12500);
    await closePage(p);
  },
  // A killed with a tab attached; B on the same port; Stop pressed in the re-attached tab
  async kill(c, x, env, o, dir) {
    const a = startJMeter(dir, 'A', { 'l8.loops': x.long, 'l8.pace': x.pace, 'live.dashboard.port': x.P, 'live.dashboard.idle.timeout': 30, testPlanName: 'L7 run A' }, env);
    o.jm.A = a;
    if (!(await waitFound(a, '127.0.0.1', range(x.P, 20)))) return waitExit(a, 5000);
    const p = await openPage(`http://localhost:${a.found}/`); o.page = p;
    await waitPage(p, (s) => s.label === 'LIVE' && num(s.samples) > 0, 20000); o.times.numbers = Date.now();
    await sleep(x.killAt);
    await pull(p);
    a.times.kill = Date.now(); a.child.kill('SIGKILL');
    await waitExit(a, 10000);
    await sleep(10000);
    const b = startJMeter(dir, 'B', { 'l8.loops': x.second, 'l8.pace': x.pace, 'live.dashboard.port': x.P, 'live.dashboard.idle.timeout': 3, testPlanName: 'L7 run B' }, env);
    o.jm.B = b;
    if (await waitFound(b, '127.0.0.1', range(x.P, 20), 60000)) {
      await waitPage(p, (s) => s.differentRun && s.label === 'LIVE', 12000);
      p.nextDialog = 'accept'; await p.page.click('#btnStop');
      await sleep(2000);
      await waitEnded('127.0.0.1', b.found, {}, 120000);
    }
    await sleep(1000);
    await closePage(p);
    await waitExit(b, 30000);
  },
  // JMeter's engine twice in one JVM (scripts/suite/l7-two-runs.groovy); a tab on run 1
  async second(c, x, env, o, dir) {
    const d = path.join(dir, 'A'); planCopy(d);
    const sep = process.platform === 'win32' ? ';' : ':';
    const args = ['-Xms128m', '-Xmx384m', '-Djava.awt.headless=true', `-Dlog4j.configurationFile=${pathToFileURL(path.join(env.home, 'bin', 'log4j2.xml')).href}`, `-Djmeter.logfile=${path.join(d, 'jmeter.log')}`,
      '-cp', [path.join(env.home, 'lib', '*'), path.join(env.home, 'lib', 'ext', '*')].join(sep), 'groovy.ui.GroovyMain', TWO_RUNS, env.home, path.join(d, 'plan.jmx'), d, '2',
      `live.dashboard.port=${x.P}`, 'live.dashboard.open.browser=false', 'live.dashboard.idle.timeout=4', `l8.loops=${x.short}`, `l8.pace=${x.pace}`,
      'testPlanName.1=L7 same JVM, run 1', 'testPlanName.2=L7 same JVM, run 2'];
    const a = watchProcess(spawn(env.java, args, { cwd: d, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }), 'A', args.slice(args.indexOf('groovy.ui.GroovyMain')));
    o.jm.A = a;
    if (!(await waitFound(a, '127.0.0.1', range(x.P, 20)))) return waitExit(a, 5000);
    const p = await openPage(`http://localhost:${a.found}/`); o.page = p;
    await waitPage(p, (s) => s.label === 'LIVE' || s.label === 'ENDED', 10000);
    for (let i = 0; i < 600 && !/L7 run 1 end/.test(a.out); i++) await sleep(100);
    await waitPage(p, (s) => s.label === 'ENDED', 8000);
    await sleep(1500);
    a.instance1 = ((await now(p)) || {}).instance || null;
    o.times.go = Date.now(); fs.writeFileSync(path.join(d, 'go-run2'), '');
    await waitPage(p, (s) => s.label === 'CLOSED', 6000);
    // 6 s with the tab as it is: it must not reconnect
    await sleep(Math.max(0, 6500 - (Date.now() - o.times.go)));
    const addr2 = await startLineOf(a, dir, 2);
    let port2 = null; try { port2 = addr2 ? Number(new URL(addr2).port) : null; } catch { port2 = null; }
    for (let i = 0; i < 600 && !/L7 run 2 end/.test(a.out); i++) await sleep(100);
    if (port2) {
      a.final2 = decodeCatchup(await catchup('127.0.0.1', port2, {}));
      await pull(p); p.reloaded = Date.now();
      await p.page.goto(`http://localhost:${port2}/`, { waitUntil: 'domcontentloaded' });
      await waitPage(p, (s) => s.label === 'ENDED' && s.testName === 'L7 same JVM, run 2', 8000);
      await sleep(500);
    }
    await closePage(p);
    await waitExit(a, 40000);
  },
  // idle timeout 5 s; a tab opened 2 s after the end and closed 11 s after it
  async idle(c, x, env, o, dir) {
    const a = startJMeter(dir, 'A', { 'l8.loops': x.short, 'l8.pace': x.pace, 'live.dashboard.port': x.P, 'live.dashboard.idle.timeout': 5 }, env);
    o.jm.A = a;
    if (!(await waitFound(a, '127.0.0.1', range(x.P, 20)))) return waitExit(a, 5000);
    const end = await waitEnded('127.0.0.1', a.found, {}, 60000);
    if (end) {
      await sleep(2000 - (Date.now() - end.at));
      const p = await openPage(`http://localhost:${a.found}/`); o.page = p;
      await waitPage(p, (s) => s.label === 'ENDED', 6000);
      await sleep(Math.max(0, 8000 - (Date.now() - end.at)));
      const s = await request('127.0.0.1', a.found, '/api/status', { timeout: 1500 }); a.answerAt8 = s ? s.status : null;
      await sleep(Math.max(0, 11000 - (Date.now() - end.at)));
      await closePage(p);
    }
    await waitExit(a, 30000);
  },
};

async function runCase(c, x, env) {
  const dir = path.join(outDir, c.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const o = { case: c.id, title: c.title, ports: { P: x.P }, dataSet: Number(dataSet), jm: {}, page: null, times: {} };
  try { await SCENARIOS[c.run](c, x, env, o, dir); } catch (e) { o.error = String(e && e.stack || e); }
  finally {
    for (const j of Object.values(o.jm)) if (!exited(j)) { j.killedAtEnd = true; j.child.kill('SIGKILL'); await Promise.race([j.exitP, sleep(5000)]); }
    if (o.page && !o.page.closed) { try { await closePage(o.page); } catch { /* already closed */ } }
  }
  for (const j of Object.values(o.jm)) fs.writeFileSync(path.join(dir, j.label, 'jmeter.out'), j.out);
  fs.writeFileSync(path.join(dir, 'obs.json'), JSON.stringify(o, null, 1));
  const desc = Object.values(o.jm).map((j) => `${j.label} ${j.found ? 'on ' + j.found : 'no dashboard'}, exit ${j.exitCode}${j.killedAtLimit || j.killedAtEnd ? ' (killed at the limit)' : ''}`).join('; ');
  console.log(`[l7] ${c.id}: ${desc}${o.error ? ' ERROR ' + o.error.split('\n')[0] : ''}`);
}

// --- reading a run back ----------------------------------------------------------------------
function readJtl(file) {
  const out = { rows: [], bad: 0 };
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  const csv = parseCsv(text); const head = csv.shift() || []; const col = (n) => head.indexOf(n);
  for (const row of csv) {
    const ts = Number(row[col('timeStamp')]);
    if (!(ts > 0) || row.length !== head.length) { out.bad++; continue; }
    out.rows.push({ ts, elapsed: Number(row[col('elapsed')]), label: row[col('label')], success: row[col('success')] === 'true' });
  }
  return out;
}
function load(dir, id) {
  const d = path.join(dir, id);
  if (!fs.existsSync(path.join(d, 'obs.json'))) return null;
  const o = JSON.parse(fs.readFileSync(path.join(d, 'obs.json'), 'utf8'));
  for (const j of Object.values(o.jm || {})) {
    const jd = path.join(d, j.label);
    try { j.log = fs.readFileSync(path.join(jd, 'jmeter.log'), 'utf8'); } catch { j.log = ''; }
    const one = readJtl(path.join(jd, 'results.jtl')) || readJtl(path.join(jd, 'results-run1.jtl'));
    j.jtl = one ? one.rows : []; j.badRows = one ? one.bad : null;
    const r1 = readJtl(path.join(jd, 'results-run1.jtl')); const r2 = readJtl(path.join(jd, 'results-run2.jtl'));
    if (r1) j.jtl1 = r1.rows; if (r2) j.jtl2 = r2.rows;
  }
  return o;
}

// --- judging ---------------------------------------------------------------------------------
const out = [];
const textOf = (v) => (v === undefined ? null : (v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v : JSON.stringify(v)));
function judge(dir, ctxOf, skipped) {
  const obs = {};
  const get = (id) => (id in obs ? obs[id] : (obs[id] = load(dir, id)));
  for (const c of CHECKS) {
    if (caseFilter && !caseFilter.test(c.case)) continue;
    const caseDef = CASES.find((k) => k.id === c.case);
    const base = { type: 'check', suite: 'lid', checkId: c.checkId, family: 'L7', scenario: c.case, ledgerId: null, runId: null, hub: null,
      where: `${c.row}: ${c.what} (case ${c.case}: ${caseDef.title})`, oracle: c.rule, evidence: `${c.case}/obs.json` };
    if (skipped[c.case]) { out.push({ ...base, expected: null, actual: null, status: 'skip', note: skipped[c.case] }); continue; }
    const x = ctxOf(c.case);
    const subject = fault === 'no-effect' && c.control ? get(c.control) : get(c.case);
    if (!subject || !x) { out.push({ ...base, expected: null, actual: null, status: 'checker-error', note: `no run of ${fault === 'no-effect' && c.control ? c.control : c.case} in ${dir}` }); continue; }
    let v;
    try { v = c.f(subject, x); } catch (e) { out.push({ ...base, expected: null, actual: null, status: 'checker-error', note: `the check threw: ${e.message}` }); continue; }
    let status = v.ok ? 'pass' : 'fail'; let note = subject.error ? `the case stopped early: ${subject.error.split('\n')[0]}` : ''; let known = null;
    if (c.control && fault !== 'no-effect') {
      if (skipped[c.control]) note += ` control ${c.control} skipped: ${skipped[c.control]}`;
      else {
        const co = get(c.control);
        if (!co) { status = 'checker-error'; note += ` no run of the control ${c.control}`; } else {
          let cv; try { cv = c.f(co, x); } catch (e) { cv = { ok: false, actual: `threw: ${e.message}` }; }
          if (cv.ok) { status = 'checker-error'; note += ` the check passes on its control ${c.control} too (${textOf(cv.actual)}): it cannot tell the state from its absence`; }
          else note += ` control ${c.control}: ${textOf(cv.actual)} (fails, as it must)`;
        }
      }
    }
    if (c.known && status !== 'checker-error') {
      if (fault === 'known-gone') { status = 'fail'; note = `planted fault: the known difference ${c.known} gone. ${note}`; v = { ...v, actual: v.expected }; }
      else if (status === 'fail') known = c.known;
      // A difference that is a race (knownRace) can go the right way on one run: that run passes, with a note, so
      // the suite does not fail at random; known-gone still shows that the check can see the difference gone.
      else if (c.knownRace) note = `the known difference ${c.known} is a race and went the right way this run. ${note}`;
      else { status = 'fail'; note = `the known difference ${c.known} is gone: take it out of the check. ${note}`; }
    }
    const line = { ...base, expected: textOf(v.expected), actual: textOf(v.actual), status, note: note.trim() };
    if (known) line.known = known;
    out.push(line);
  }
}

async function main() {
  const skipped = {}; const ctx = {};
  const ctxFile = path.join(outDir, 'cases.json');
  const wanted = CASES.filter((c) => !caseFilter || caseFilter.test(c.id) || CHECKS.some((k) => k.control === c.id && caseFilter.test(k.case)));
  if (judgeDir) {
    if (!fs.existsSync(ctxFile)) { console.error(`l7: ${ctxFile} is missing: --judge needs a folder this script wrote`); process.exit(2); }
    const saved = JSON.parse(fs.readFileSync(ctxFile, 'utf8'));
    Object.assign(ctx, saved.ctx); Object.assign(skipped, saved.skipped);
    if (dataSet !== null && dataSet !== String(saved.dataSet || 1)) { console.error(`l7: ${outDir} holds data set ${saved.dataSet || 1}, not ${dataSet}`); process.exit(2); }
    dataSet = String(saved.dataSet || 1);
  } else {
    if (dataSet === null) dataSet = '1';
    if (!POM_VERSION) { console.error('l7: no <version> of jmeter-live-dashboard in pom.xml'); process.exit(2); }
    const env = { home: jmeterHome(), java: javaExe() };
    if (jarArg) env.home = privateHome(env.home, path.resolve(jarArg), path.join(outDir, 'jmeter'), 'l7');
    const jars = fs.readdirSync(path.join(env.home, 'lib', 'ext')).filter((n) => /^jmeter-live-dashboard-.*\.jar$/.test(n));
    if (jars.length !== 1) { console.error(`l7: ${path.join(env.home, 'lib', 'ext')} holds ${jars.length} jmeter-live-dashboard jars; exactly one is needed`); process.exit(2); }
    if (wanted.some((c) => c.page || ['stop', 'shutdown', 'kill', 'second', 'idle'].includes(c.run))) {
      try { await browser(); } catch (e) { console.error(`l7: no headless Chromium (cd tests/playwright && npm ci && npx playwright install chromium): ${e.message}`); process.exit(2); }
    }
    fs.mkdirSync(outDir, { recursive: true });
    const ipv6 = await canBind('::1', BASE_PORT);
    console.log(`[l7] ${wanted.length} cases, data set ${dataSet}, on ${env.home} (${jars[0]}), ${jobs} at a time; ::1 ${ipv6 ? 'bindable' : 'not available'}`);
    let next = BASE_PORT;
    const free20 = async (from) => { for (let p = from; p < from + 20; p++) if (!(await canBind('127.0.0.1', p)) || (await tcpOpen('127.0.0.1', p, 150))) return false; return true; };
    for (const c of wanted) {
      if (c.host === '::1' && !ipv6) { skipped[c.id] = 'the IPv6 loopback ::1 cannot be bound on this machine'; continue; }
      while (!(await free20(next))) next += 20;
      ctx[c.id] = { P: next, ...DATA_SETS[dataSet] };
      next += 20;
    }
    const queue = wanted.filter((c) => ctx[c.id]).sort((a, b) => (['kill', 'second', 'two', 'stop'].includes(b.run) ? 1 : 0) - (['kill', 'second', 'two', 'stop'].includes(a.run) ? 1 : 0));
    let i = 0;
    const worker = async () => { while (i < queue.length) { const c = queue[i++]; await runCase(c, ctx[c.id], env); } };
    try { await Promise.all(Array.from({ length: jobs }, worker)); } finally { if (browserP) (await browserP).close(); }
    fs.writeFileSync(ctxFile, JSON.stringify({ ctx, skipped, jmeter: env.home, jar: jars[0], dataSet: Number(dataSet) }, null, 1));
  }
  if (dataSet !== '1') scope += `, data set ${dataSet}`;
  judge(outDir, (id) => ctx[id], skipped);
  const n = { checks: out.length, passed: 0, failed: 0, skipped: 0, checkerErrors: 0 };
  for (const l of out) { if (l.status === 'pass') n.passed++; else if (l.status === 'fail') n.failed++; else if (l.status === 'skip') n.skipped++; else n.checkerErrors++; }
  const summary = { type: 'summary', suite: 'lid', scope, mission, startedAt, endedAt: new Date().toISOString(), ...n, version };
  const file = path.join(outDir, fault ? `results-fault-${fault}.jsonl` : 'results.jsonl');
  fs.writeFileSync(file, out.map((l) => JSON.stringify(l)).join('\n') + '\n' + JSON.stringify(summary) + '\n');
  const knownN = out.filter((l) => l.known).length;
  console.log(`l7 ${scope}: ${n.checks} checks, ${n.passed} passed, ${n.failed} failed${knownN ? ` (${knownN} of them known differences)` : ''}, ${n.skipped} skipped, ${n.checkerErrors} checker errors`);
  for (const l of out.filter((x) => (x.status === 'fail' && !x.known) || x.status === 'checker-error')) console.log(`  ${l.status} ${l.checkId} ${l.where}: expected ${l.expected}, got ${l.actual}${l.note ? ' (' + l.note + ')' : ''}`);
  const knownIds = [...new Set(out.filter((l) => l.known).map((l) => `${l.checkId} (${l.known})`))];
  if (knownIds.length) console.log(`  known differences, failed and left out of the exit code: ${knownIds.join(', ')}`);
  console.log(`results: ${file}`);
  if (fault) {
    const def = (l) => CHECKS.find((c) => c.checkId === l.checkId);
    const reached = out.filter((l) => l.status !== 'skip' && (fault === 'known-gone' ? def(l).known : def(l).control && !def(l).known));
    const missed = reached.filter((l) => l.status === 'pass' || (l.status === 'fail' && l.known));
    console.log(`planted fault ${fault}: ${reached.length - missed.length} of ${reached.length} checks it reaches went red${missed.length ? '; MISSED: ' + missed.map((l) => l.checkId).join(', ') : ''}`);
    process.exit(missed.length ? 1 : 0);
  }
  process.exit(out.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}
export { L7_DEF, CASES, CHECKS };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
// made with love for performance testing
