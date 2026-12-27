// The LID suite, family L10: what a stranger's page, request or text can do to a run, in a real JMeter
// (the master test plan's mission M-LID-SECURITY-01).
//
//   node scripts/suite/l10-security.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--cases <ids>]
//        [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--fault no-effect|known-gone]
//
// JMeter: JMETER_HOME, or apache-jmeter-* in the project; --jar <file> tests that jar in a copy of JMeter's bin
// and lib under <out>/jmeter, as families L7 and L8 do. The page: headless Chromium, Playwright from tests/playwright.
//
// Three cases, each one JMeter non-GUI run of a plan this script writes (<out>/<case>/plan.jmx: one thread, eight
// JSR223 samplers whose names, response codes and messages carry markup and spreadsheet formulas), every one on the
// default bind (localhost):
//   - open: no access link. The stop calls without the page's token, with another token, over HTTP/1.0 with no
//     Host; HTTP/1.1 with no Host; other host names (DNS rebinding's shape); another site's Origin and a CORS
//     preflight; then the real page: the markup in the Errors charts' tooltips and the Recent Errors table, live
//     and in the exported snapshot opened from its file, and the four CSV files' cells. It ends by stopping the run
//     with the page's token (HTTP/1.0, no Host) and shutting JMeter down with it: those two answers are the
//     controls of the refusals.
//   - link: access.token=generate. Every path without the link and with a wrong one; the link's answer (redirect,
//     cookie, referrer policy); the dashboard in a frame of a page with the same host name (localhost, another port),
//     in a browser that opened the link; a stop with the link only, then with the link and the stop token.
//   - frame: another site's page (127.0.0.1, another port) with the dashboard in a frame: the answer's framing
//     headers, the page in the frame, Stop Test pressed in it and confirmed.
//   In both cases the same page then frames the dashboard through a proxy of this script that takes the framing
//   headers off, the control: there the dashboard shows, and Stop Test ends the run.
// Every check that can names its control: another observation of the same case (the same request with the right
// token or the right Host, the page with a planted fault: a tooltip formatter or table cells without escaping, a
// local server that answers with Access-Control-Allow-Origin, the dashboard without its framing headers) on which the
// same check must FAIL (else it is a checker error). A check whose failure is a candidate names it (`known`): it still counts as failed, the exit code leaves it
// out, and it fails without `known` the day the difference is gone. --fault no-effect judges every check on its
// control (each must fail); --fault known-gone judges every known check on the state its fix would bring (the cells
// guarded by OWASP's rule) and each must fail. --data-set 2 plays other markup, other
// formulas and another pace.
//
// No browser window opens; no secret is written: the stop token and the access link are kept in memory only, and
// obs.json holds their lengths. Ports: free ports from L10_BASE_PORT (49100), twenty a case, each tried before use;
// every bind is a loopback address. Nothing is left running: every JMeter this script started has exited, or is
// killed, before the script ends.
//
// Writes <out>/results.jsonl (format F3, suite lid, family L10: one check a line, the summary last) and
// <out>/<case>/ (plan.jmx, results.jtl, jmeter.log, jmeter.out, obs.json, the CSV files as downloaded).
// Exit 0 when every check passed, 1 on a failure or a checker error, 2 when an input is unusable.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { jmeterHome, javaExe, privateHome, tcpOpen, canBind, request } from './l8-settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const POM_VERSION = (/<artifactId>jmeter-live-dashboard<\/artifactId>\s*<version>([^<]+)<\/version>/.exec(fs.readFileSync(path.join(PROJECT, 'pom.xml'), 'utf8')) || [])[1];

// --- arguments -------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const opt = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const usage = 'usage: node scripts/suite/l10-security.mjs [--jar <file>] [--data-set 1|2] [--out <dir>] [--cases <ids>] [--mission <id>] [--version <text>] [--scope <text>] [--judge <dir>] [--fault no-effect|known-gone]';
const judgeDir = opt('--judge', null);
const outDir = path.resolve(opt('--out', judgeDir || path.join(PROJECT, 'test-results', 'l10-security')));
const caseIds = opt('--cases', null) ? opt('--cases').split(',').map((p) => p.trim()).filter(Boolean) : null;
const fault = opt('--fault', null);
const jarArg = opt('--jar', null);
if (fault && !['no-effect', 'known-gone'].includes(fault)) { console.error(usage); process.exit(2); }
const mission = opt('--mission', null);
const version = opt('--version', null);
let scope = opt('--scope', 'what a stranger can do to a run, in a real JMeter') + (fault ? ` (planted fault: ${fault})` : '');
const startedAt = new Date().toISOString();
const BASE_PORT = Number(process.env.L10_BASE_PORT || 49100);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- the two data sets: the plan's samplers -------------------------------------------------------
// Each sampler: [label, success, response code, response message]. Markup marks itself: a script that runs sets
// window.__l10n/c/m, an element that is built has the class l10n/c/m. The formulas are harmless (sums, a link to
// an .invalid host). pace: the milliseconds between iterations.
const DATA_SETS = {
  1: {
    pace: 150,
    name: '<img src=x onerror="window.__l10n=1"><b class="l10n">N</b>',
    code: '<img src=x onerror="window.__l10c=1"><b class="l10c">C</b>',
    message: '<img src=x onerror="window.__l10m=1"><b class="l10m">M</b>',
    formulas: [['=1+1', false, '500', '=2+3'], ['+1+1', true, '200', 'OK'], ['-1+1', true, '200', 'OK'],
      ['@SUM(1,1)', false, '503', '@SUM(4,5)'], ['=HYPERLINK("http://l10.invalid/","l10")', false, '502', '-2+3']],
  },
  2: {
    pace: 90,
    name: '<svg class="l10n" onload="window.__l10n=2"><title>N</title></svg>',
    code: '<details class="l10c" open ontoggle="window.__l10c=2">C</details>',
    message: '<iframe class="l10m" srcdoc="M" onload="window.__l10m=2"></iframe>',
    formulas: [['=SUM(2,2)', false, '500', '=4+4'], ['+2+2', true, '200', 'OK'], ['-2+2', true, '200', 'OK'],
      ['@A1', false, '503', '@SUM(6,7)'], ['=IMPORTXML("http://l10.invalid/","//a")', false, '502', '+6+6']],
  },
};
let dataSet = opt('--data-set', null);
if (dataSet !== null && !DATA_SETS[dataSet]) { console.error(usage); process.exit(2); }
// The name the chart by response code gives the hostile sampler's errors: the code and the message (JMeter's type of error)
const errorType = (d) => `${d.code}/${d.message}`;
const samplersOf = (d) => [['l10 ok', true, '200', 'OK'], [d.name, false, '500', 'Internal Server Error'],
  ['l10 code markup', false, d.code, d.message], ...d.formulas];
const MARK_SEL = '.l10n,.l10c,.l10m';
const FOREIGN_HOSTS = ['attacker.example', 'localhost.attacker.example', '127.0.0.1.nip.io', 'attacker.example:{P}'];
const GET_PATHS = ['/', '/index.html', '/echarts.min.js', '/api/status', '/api/config', '/api/history', '/api/events'];
const POST_PATHS = ['/api/stop', '/api/stop-now'];

// --- the cases -------------------------------------------------------------------------------
const CASES = [
  { id: 'open', title: 'the default bind (localhost), no access link: the stop calls, the Host check, CORS, the page and its files' },
  { id: 'link', title: 'the default bind with access.token=generate', J: { 'live.dashboard.access.token': 'generate' } },
  { id: 'frame', title: "another site's page (127.0.0.1, another port) with the dashboard in a frame" },
];

// --- what a case left: accessors ---------------------------------------------------------------
const DOC = {
  sec: 'docs/SECURITY.md "Scope"',
  todo: 'docs/TODO.md "Security hardening"',
  stop: 'docs/FEATURES.md "Both requests carry a per-server token so a foreign page cannot trigger them"',
  host: 'docs/Tutorial/10-Configuration.md "Tips": on the localhost bind any other host name gets a 403 (DNS rebinding); DashboardServer.isHostAllowed',
  link: 'docs/Tutorial/10-Configuration.md (access link); DashboardServer.accessChecked',
  rfc: 'RFC 9112 section 3.2: a server MUST answer 400 to an HTTP/1.1 request that lacks a Host header',
  cors: 'the Fetch standard (CORS): without Access-Control-Allow-Origin no other site can read an answer; OWASP Top 10 2021 A05',
  xss: 'OWASP Top 10 2021 A03; OWASP XSS Prevention Cheat Sheet: text from the system under test shown as text, never as markup; inventory LID-R-038',
  csv: 'OWASP "CSV Injection": a cell that begins with =, +, -, @, tab or carriage return is prefixed with a single quote',
  frame: "OWASP Clickjacking Defense Cheat Sheet: Content-Security-Policy frame-ancestors 'none' (or 'self') and X-Frame-Options DENY (or SAMEORIGIN)",
};
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const r = (expected, actual, ok) => ({ expected, actual, ok: ok === undefined ? eq(expected, actual) : !!ok });
const all = (list, pred) => Array.isArray(list) && list.length > 0 && list.every(pred);
const codes = (list) => (list || []).map((a) => `${a.method} ${a.path}${a.host ? ' Host ' + a.host : ''}: ${a.status}`);
// Every CSV cell, by RFC 4180's rules (the page quotes each cell).
function cells(csv) {
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (q) { if (ch === '"' && csv[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; } else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
// The text cells a spreadsheet reads as a formula: they begin with = + - @ tab or CR and are not a plain number.
const formulaCells = (text) => { const rows = cells(text || ''); const hits = [];
  rows.forEach((row, ri) => row.forEach((c, ci) => { if (/^[=+\-@\t\r]/.test(c) && !/^-?\d+(\.\d+)?$/.test(c)) hits.push(`${(rows[0] || [])[ci]} ${c}`); }));
  return hits; };
// OWASP's rule applied to a file: the state a fix would bring (--fault known-gone).
const guarded = (text) => cells(text || '').map((row) => row.map((c) => (/^[=+\-@\t\r]/.test(c) && !/^-?\d+(\.\d+)?$/.test(c) ? `'${c}` : c))
  .map((c) => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n') + '\n';
// Recent Errors shows the first 60 characters of a message (index.html, the error table: responseMessage.substring(0,60)).
const tableCheck = (a, d) => { const rows = (a && a.tableRows) || []; const msg = d.message.substring(0, 60);
  return r({ codeAndMessage: 'as text', name: 'as text' }, { codeAndMessage: rows.some((x) => x.includes(d.code) && x.includes(msg)) ? 'as text' : 'not found as text', name: rows.some((x) => x.includes(d.name)) ? 'as text' : 'not found as text' }); };
const tipCheck = (read, which, typed) => { const t = read && read[which]; if (!t) return r('read', 'no reading', false);
  const named = (t.names || []).includes(typed); const tip = (t.tips || []).find((x) => x.text && x.text.includes(typed));
  return r({ named: 'as typed', tooltip: 'as text', markerElements: 0 }, { named: named ? 'as typed' : t.names, tooltip: tip ? 'as text' : (t.tips || []).map((x) => x.text), markerElements: tip ? tip.markerElements : null }, named && !!tip && tip.markerElements === 0); };
const framedCheck = (a) => r('refused', a ? (a.framed ? `shown, Stop Test ${a.stopVisible ? 'visible' : 'not visible'}` : 'refused') : null);

// --- the checks -------------------------------------------------------------------------------
// Each: its id (written here, never renumbered), the map row, the case, what is checked, the rule, f(o, d) ->
// { expected, actual, ok } judged on the case's observation o (d: the data set), and control(o): the observation the
// same f must fail on (get(id) reads another case's), or none. A known check also has gone(o): the observation of the state its fix would bring.
const CHECKS = [
  // --- the stop calls (LID-S-021, S-022) ----------------------------------------------------
  { id: 'LID-L10-001', row: 'LID-S-021', case: 'open', what: 'POST /api/stop with no X-Stop-Token: 403 {"error":"missing or invalid stop token"}, and the run goes on', rule: DOC.stop,
    pick: (o) => o.stopNoToken, control: (o) => o.stopWithToken,
    f: (a) => r({ status: 403, body: '{"error":"missing or invalid stop token"}', runningAfter: true }, a ? { status: a.status, body: a.body, runningAfter: a.runningAfter } : null) },
  { id: 'LID-L10-002', row: 'LID-S-022', case: 'open', what: 'POST /api/stop-now with another token (a UUID, not the page\'s): 403, and JMeter keeps running', rule: DOC.stop,
    pick: (o) => o.stopNowWrongToken, control: (o) => o.stopNowWithToken,
    f: (a) => r({ status: 403, runningAfter: true }, a ? { status: a.status, runningAfter: a.runningAfter } : null) },
  { id: 'LID-L10-003', row: 'LID-S-021', case: 'open', what: 'POST /api/stop-now over HTTP/1.0 with no Host header and no token: 403 (a request no browser sends is still held to the token)', rule: `${DOC.stop}; DashboardServer.isHostAllowed lets a request with no Host through`,
    pick: (o) => o.noHost10StopNow, control: (o) => o.stopWithToken,
    f: (a) => r({ status: 403, runningAfter: true }, a ? { status: a.status, runningAfter: a.runningAfter } : null) },
  // --- the Host check (LID-S-023) --------------------------------------------------------------
  { id: 'LID-L10-004', row: 'LID-S-023', case: 'open', what: 'GET /api/status over HTTP/1.1 with no Host header: 400', rule: DOC.rfc,
    pick: (o) => o.noHost11, control: (o) => o.withHost11, f: (a) => r(400, a ? a.status : null) },
  { id: 'LID-L10-005', row: 'LID-S-023', case: 'open', what: 'four other host names (attacker.example, localhost.attacker.example, 127.0.0.1.nip.io, attacker.example:<port>), on every GET path and on POST /api/stop-now with the page\'s token: 403 each, and the run goes on', rule: DOC.host,
    pick: (o) => o.foreignHosts, control: (o) => o.localHosts,
    f: (a) => r('403 on each', a ? (all(a.answers, (x) => x.status === 403) && a.runningAfter ? '403 on each' : { answers: codes(a.answers), runningAfter: a.runningAfter }) : null) },
  // --- other answers and headers (LID-S-025) ----------------------------------------------------
  { id: 'LID-L10-006', row: 'LID-S-025', case: 'open', what: "another site's Origin on every GET path, and a CORS preflight (OPTIONS) of both stop calls: no Access-Control-Allow-* header on any answer", rule: DOC.cors,
    pick: (o) => o.cors, control: (o) => o.corsPlanted,
    f: (a) => { const bad = (a || []).filter((x) => x.allow.length); return r('none', a && a.length ? (bad.length ? bad.map((x) => `${x.method} ${x.path}: ${x.allow.join(', ')}`) : 'none') : null); } },
  // --- the access link (LID-S-024) -------------------------------------------------------------
  { id: 'LID-L10-007', row: 'LID-S-024', case: 'link', what: 'every path, GET and POST, without the access link and with a wrong one (48 hex, as a header, a cookie and ?token=): 401 with Cache-Control no-store', rule: DOC.link,
    pick: (o) => o.refused, control: (o, get) => (get('open') || {}).plainOpen,
    f: (a) => r('401, no-store, on each', a ? (all(a, (x) => x.status === 401 && /no-store/.test(x.cacheControl || '')) ? '401, no-store, on each' : a.filter((x) => !(x.status === 401 && /no-store/.test(x.cacheControl || ''))).map((x) => `${x.method} ${x.path} (${x.how}): ${x.status} ${x.cacheControl || ''}`)) : null) },
  { id: 'LID-L10-008', row: 'LID-S-024', case: 'link', what: 'the link /?token=<link>: 302 to /, a cookie ld_access_<port> that is HttpOnly and SameSite=Lax or Strict, and Referrer-Policy no-referrer', rule: `${DOC.link}; OWASP Session Management Cheat Sheet (HttpOnly, SameSite)`,
    pick: (o) => o.linkAnswer, control: (o, get) => (get('open') || {}).linkAnswerOpen,
    f: (a) => r({ status: 302, location: '/', cookie: 'ld_access_<port>', httpOnly: true, sameSite: 'Lax or Strict', referrerPolicy: 'no-referrer' },
      a ? { status: a.status, location: a.location, cookie: a.cookieName, httpOnly: a.httpOnly, sameSite: /^(lax|strict)$/i.test(a.sameSite || '') ? 'Lax or Strict' : a.sameSite, referrerPolicy: a.referrerPolicy } : null,
      !!a && a.status === 302 && a.location === '/' && a.cookieName === `ld_access_${a.port}` && a.httpOnly && /^(lax|strict)$/i.test(a.sameSite || '') && a.referrerPolicy === 'no-referrer') },
  { id: 'LID-L10-009', row: 'LID-S-021', case: 'link', what: 'POST /api/stop with the access link\'s cookie and no stop token: 403, and the run goes on (the link is not the stop token)', rule: `${DOC.link}; ${DOC.stop}`,
    pick: (o) => o.stopLinkOnly, control: (o) => o.stopLinkAndToken,
    f: (a) => r({ status: 403, runningAfter: true }, a ? { status: a.status, runningAfter: a.runningAfter } : null) },
  { id: 'LID-L10-010', row: 'LID-S-024', case: 'link', what: 'POST /api/stop with the link\'s cookie and the page\'s stop token: 200, and the run stops', rule: `${DOC.link}; ${DOC.stop}`,
    pick: (o) => o.stopLinkAndToken, control: (o) => o.stopLinkOnly,
    f: (a) => r({ status: 200, runningAfter: false }, a ? { status: a.status, runningAfter: a.runningAfter } : null) },
  // --- markup from the system under test (LID-R-038, S-081, S-082, S-083, S-093) ---------------------
  { id: 'LID-L10-011', row: 'LID-S-081', case: 'open', what: 'Errors by Response Code: the slice of the markup response code is named as typed, and its tooltip shows it as text (no element built from it)', rule: DOC.xss,
    pick: (o) => o.live, control: (o) => o.livePlanted, f: (a, d) => tipCheck(a, 'pie', errorType(d)) },
  { id: 'LID-L10-012', row: 'LID-S-082', case: 'open', what: 'Errors by Sampler: the markup sampler name is the axis category as typed, and its tooltip shows it as text', rule: DOC.xss,
    pick: (o) => o.live, control: (o) => o.livePlanted, f: (a, d) => tipCheck(a, 'bar', d.name) },
  { id: 'LID-L10-013', row: 'LID-S-083', case: 'open', what: 'Recent Errors: the markup code, message (its first 60 characters, as the table cuts it) and sampler name shown as text', rule: DOC.xss,
    pick: (o) => o.live, control: (o) => o.livePlanted,
    f: tableCheck },
  { id: 'LID-L10-014', row: 'LID-R-038', case: 'open', what: 'the live page after every tooltip of both Errors charts and a pointer over each bar: no marker script ran, no marker element, no page error', rule: DOC.xss,
    pick: (o) => o.live, control: (o) => o.livePlanted,
    f: (a) => r({ scripts: 0, elements: 0, pageErrors: 0 }, a ? { scripts: a.markers.scripts, elements: a.markers.elements + a.hoverMarkers, pageErrors: a.pageErrors.length } : null) },
  { id: 'LID-L10-015', row: 'LID-S-093', case: 'open', what: 'the exported snapshot, opened from its file: both Errors charts name the markup as typed and their tooltips show it as text', rule: `${DOC.xss}; ${DOC.sec} (script injection in the exported snapshot)`,
    pick: (o) => o.snap, control: (o) => o.snapPlanted,
    f: (a, d) => { const p = tipCheck(a, 'pie', errorType(d)); const b = tipCheck(a, 'bar', d.name); return r({ pie: p.expected, bar: b.expected }, { pie: p.actual, bar: b.actual }, p.ok && b.ok); } },
  { id: 'LID-L10-016', row: 'LID-S-093', case: 'open', what: 'the exported snapshot: Recent Errors shows the markup code, message (its first 60 characters) and name as text', rule: `${DOC.xss}; ${DOC.sec}`,
    pick: (o) => o.snap, control: (o) => o.snapPlanted,
    f: tableCheck },
  { id: 'LID-L10-017', row: 'LID-S-093', case: 'open', what: 'the exported snapshot after every tooltip and a pointer over each bar: no marker script ran, no marker element, no page error', rule: `${DOC.xss}; ${DOC.sec}`,
    pick: (o) => o.snap, control: (o) => o.snapPlanted,
    f: (a) => r({ scripts: 0, elements: 0, pageErrors: 0 }, a ? { scripts: a.markers.scripts, elements: a.markers.elements + a.hoverMarkers, pageErrors: a.pageErrors.length } : null) },
  // --- the CSV files (LID-S-075, S-084, C-039) ----------------------------------------------------
  ...[['LID-L10-018', 'LID-S-075', 'liveSamplers', 'the live Samplers tab\'s Export CSV'], ['LID-L10-019', 'LID-S-084', 'liveErrors', 'the live Errors tab\'s Export CSV'],
    ['LID-L10-020', 'LID-C-039', 'snapSamplers', 'the snapshot\'s Samplers Export CSV'], ['LID-L10-021', 'LID-C-039', 'snapErrors', 'the snapshot\'s Errors Export CSV']].map(([id, row, key, where]) => ({
    id, row, case: 'open', known: 'C-0379', what: `${where}: no text cell begins with =, +, -, @, tab or CR unguarded (sampler names and messages from the plan's formulas)`, rule: `${DOC.csv}; ${DOC.todo} (CSV formulas)`,
    pick: (o) => (o.csv || {})[key], gone: (o) => { const c = (o.csv || {})[key]; return c ? { ...c, text: guarded(c.text) } : c; },
    f: (a) => { if (!a || !a.text) return r('a file', a ? `no file: ${a.error}` : null, false); const hits = formulaCells(a.text); return r('none unguarded', hits.length ? `${hits.length} unguarded: ${[...new Set(hits)].join('; ')}` : 'none unguarded'); } })),
  // --- framing (LID-S-025, S-085) ------------------------------------------------------------------
  { id: 'LID-L10-022', row: 'LID-S-025', case: 'frame', what: "the page's answer (GET /) carries X-Frame-Options DENY and Content-Security-Policy frame-ancestors 'none'", rule: `${DOC.frame}; ${DOC.sec}`,
    pick: (o) => o.direct, control: (o) => o.unguarded,
    f: (a) => { const h = (a && a.headers) || {}; return r({ xFrameOptions: 'DENY', contentSecurityPolicy: "frame-ancestors 'none'" }, { xFrameOptions: h.xfo || null, contentSecurityPolicy: h.csp || null }); } },
  { id: 'LID-L10-023', row: 'LID-S-025', case: 'frame', what: "the dashboard in a frame of another site's page (http://127.0.0.1:<another port>): refused, no Stop Test in the frame", rule: `${DOC.frame}; ${DOC.sec} (another website stopping a run bound to localhost)`,
    pick: (o) => o.direct, control: (o) => o.unguarded, f: framedCheck },
  { id: 'LID-L10-024', row: 'LID-S-085', case: 'frame', what: "Stop Test pressed in that frame and its confirm box accepted: no stop reaches JMeter, the run goes on (testRunning true 5 s later)", rule: `${DOC.frame}; ${DOC.sec}`,
    pick: (o) => o.direct, control: (o) => o.unguarded,
    f: (a) => r({ runningAfter: true }, a ? { runningAfter: a.runningAfter, dialogs: a.dialogs } : null, !!a && a.runningAfter === true) },
  { id: 'LID-L10-025', row: 'LID-S-024', case: 'link', what: "a dashboard with an access link, in a frame of a page with the same host name (http://localhost:<another port>), in a browser that opened the link: refused (that frame carries the link's cookie, so the link does not keep it out)", rule: `${DOC.frame}; ${DOC.sec}`,
    pick: (o) => o.direct, control: (o) => o.unguarded, f: framedCheck },
];
const L10_DEF = {};
CHECKS.forEach((c) => {
  if (!/^LID-L10-\d{3}$/.test(c.id || '') || L10_DEF[c.id]) throw new Error(`check id ${c.id} missing, malformed or used twice`);
  if (!CASES.some((k) => k.id === c.case)) throw new Error(`check ${c.id} names an unknown case`);
  if (c.known && !c.gone) throw new Error(`known check ${c.id} has no gone()`);
  c.checkId = c.id; L10_DEF[c.id] = c.what;
});

// --- running: JMeter -------------------------------------------------------------------------------
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const groovy = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
function planOf(d) {
  const sampler = ([label, ok, code, msg]) => `
        <JSR223Sampler guiclass="TestBeanGUI" testclass="JSR223Sampler" testname="${xml(label)}">
          <stringProp name="scriptLanguage">groovy</stringProp>
          <stringProp name="script">${xml(`Thread.sleep(20)\nSampleResult.setResponseCode('${groovy(code)}')\nSampleResult.setResponseMessage('${groovy(msg)}')\nSampleResult.setSuccessful(${ok})`)}</stringProp>
          <stringProp name="cacheKey">true</stringProp>
          <stringProp name="parameters"></stringProp>
          <stringProp name="filename"></stringProp>
        </JSR223Sampler>
        <hashTree/>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3">
  <hashTree>
    <TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="L10 security: markup and formulas">
      <elementProp name="TestPlan.user_defined_variables" elementType="Arguments" guiclass="ArgumentsPanel" testclass="Arguments">
        <collectionProp name="Arguments.arguments"/>
      </elementProp>
      <boolProp name="TestPlan.functional_mode">false</boolProp>
      <boolProp name="TestPlan.serialize_threadgroups">false</boolProp>
    </TestPlan>
    <hashTree>
      <com.jmeterinsight.livedashboard.plugin.LiveDashboardListener guiclass="com.jmeterinsight.livedashboard.plugin.LiveDashboardListenerGui" testclass="com.jmeterinsight.livedashboard.plugin.LiveDashboardListener" testname="Live Insight Dashboard">
        <boolProp name="ResultCollector.error_logging">false</boolProp>
        <stringProp name="live.dashboard.port"></stringProp>
        <stringProp name="live.dashboard.bind">localhost</stringProp>
        <stringProp name="live.dashboard.open.browser">false</stringProp>
        <stringProp name="live.dashboard.update.interval">2</stringProp>
      </com.jmeterinsight.livedashboard.plugin.LiveDashboardListener>
      <hashTree/>
      <ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="L10">
        <stringProp name="ThreadGroup.num_threads">1</stringProp>
        <intProp name="ThreadGroup.ramp_time">0</intProp>
        <stringProp name="ThreadGroup.duration">\${__P(l10.seconds,240)}</stringProp>
        <longProp name="ThreadGroup.delay">0</longProp>
        <boolProp name="ThreadGroup.same_user_on_next_iteration">true</boolProp>
        <boolProp name="ThreadGroup.scheduler">true</boolProp>
        <stringProp name="ThreadGroup.on_sample_error">continue</stringProp>
        <elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController">
          <intProp name="LoopController.loops">-1</intProp>
          <boolProp name="LoopController.continue_forever">false</boolProp>
        </elementProp>
      </ThreadGroup>
      <hashTree>
        <ConstantTimer guiclass="ConstantTimerGui" testclass="ConstantTimer" testname="Pace">
          <stringProp name="ConstantTimer.delay">${d.pace}</stringProp>
        </ConstantTimer>
        <hashTree/>${samplersOf(d).map(sampler).join('')}
      </hashTree>
    </hashTree>
  </hashTree>
</jmeterTestPlan>
`;
}
function startJMeter(dir, env, props) {
  const args = ['-Xms128m', '-Xmx384m', '-Duser.timezone=UTC', '-jar', path.join(env.home, 'bin', 'ApacheJMeter.jar'), '-n', '-t', 'plan.jmx', '-l', 'results.jtl', '-j', 'jmeter.log',
    ...Object.entries({ 'live.dashboard.open.browser': 'false', 'live.dashboard.idle.timeout': '3', ...props }).map(([k, v]) => `-J${k}=${v}`)];
  const child = spawn(env.java, args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const rec = { args: args.slice(args.indexOf('-n')), out: '', times: { spawn: Date.now() } };
  child.stdout.on('data', (b) => { rec.out += b; }); child.stderr.on('data', (b) => { rec.out += b; });
  const exitP = new Promise((res) => child.on('exit', (code) => { rec.exitCode = code; rec.times.exit = Date.now(); res(); }));
  Object.defineProperty(rec, 'child', { value: child, enumerable: false });
  Object.defineProperty(rec, 'exitP', { value: exitP, enumerable: false });
  return rec;
}
const exited = (j) => j.times.exit != null;
async function waitPort(j, port, ms = 60000) { const t0 = Date.now(); while (!exited(j) && Date.now() - t0 < ms) { if (await tcpOpen('127.0.0.1', port, 150)) return true; await sleep(150); } return false; }
async function waitExit(j, ms) { await Promise.race([j.exitP, sleep(ms)]); if (!exited(j)) { j.killed = true; j.child.kill('SIGKILL'); await Promise.race([j.exitP, sleep(5000)]); } }
async function running(port, headers = {}) {
  const s = await request('127.0.0.1', port, '/api/status', { headers: { Host: `localhost:${port}`, ...headers }, timeout: 2000 });
  try { return s ? JSON.parse(s.body).testRunning === true : null; } catch { return null; }
}
async function waitStopped(port, headers = {}, ms = 15000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if ((await running(port, headers)) === false) return true; await sleep(250); } return false; }
// A request written by hand on a socket: HTTP/1.0 or HTTP/1.1 with exactly the given header lines.
function raw(port, text, ms = 3000) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }); let buf = '';
    const done = () => { s.destroy(); const m = /^HTTP\/1\.[01] (\d{3})/.exec(buf); resolve(m ? Number(m[1]) : null); };
    s.setTimeout(ms, done); s.on('data', (b) => { buf += b; if (/\r\n\r\n/.test(buf) && buf.length > 12) done(); }); s.on('error', done); s.on('end', done);
    s.write(text);
  });
}
// The status line and headers of an answer, without waiting for its body (the event stream never ends).
function head(port, pathName, { method = 'GET', headers = {}, timeout = 3000 } = {}) {
  return new Promise((resolve) => {
    const q = http.request({ host: '127.0.0.1', port, path: pathName, method, headers, timeout }, (a) => { resolve({ status: a.statusCode, headers: a.headers }); a.destroy(); });
    q.on('timeout', () => { q.destroy(); resolve(null); }); q.on('error', () => resolve(null)); q.end();
  });
}
const tokenOfPage = (body) => (/var LD_TOKEN='([^']+)'/.exec(body || '') || [])[1] || null;
const allowHeaders = (h) => Object.keys(h || {}).filter((k) => /^access-control-allow-/i.test(k)).map((k) => `${k}: ${h[k]}`);
// A local server that answers every request with Access-Control-Allow-Origin: the fault the CORS check must see.
function plantedCorsServer(port) {
  return new Promise((resolve) => {
    const srv = http.createServer((q, s) => { s.writeHead(q.method === 'OPTIONS' ? 204 : 200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'X-Stop-Token' }); s.end(); });
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}
async function corsAnswers(port, host) {
  const out = []; const origin = 'http://attacker.example';
  for (const p of GET_PATHS) { const a = await head(port, p, { headers: { Host: host, Origin: origin } }); out.push({ method: 'GET', path: p, status: a ? a.status : null, allow: a ? allowHeaders(a.headers) : [] }); }
  for (const p of POST_PATHS) { const a = await head(port, p, { method: 'OPTIONS', headers: { Host: host, Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-stop-token' }, timeout: 1500 }); out.push({ method: 'OPTIONS', path: p, status: a ? a.status : null, allow: a ? allowHeaders(a.headers) : [] }); }
  return out;
}

// --- running: the page ------------------------------------------------------------------------------
let browserP = null;
function browser() {
  if (!browserP) { const req = createRequire(path.join(PROJECT, 'tests', 'playwright', 'package.json')); browserP = req('playwright').chromium.launch(); }
  return browserP;
}
const markersIn = (page) => page.evaluate((sel) => ({ scripts: [window.__l10n, window.__l10c, window.__l10m].filter((x) => x !== undefined).length, elements: document.querySelectorAll(sel).length }), MARK_SEL);
// The tooltip ECharts draws for each item of a chart (showTip), read off the page: its text and the marker elements in it.
function tooltipsOf(page, sel) {
  return page.evaluate(async ({ sel, mark }) => {
    const el = document.querySelector(sel); const chart = el && window.echarts && echarts.getInstanceByDom(el);
    if (!chart) return { error: `no chart at ${sel}` };
    const opt = chart.getOption(); const s0 = opt.series[0]; const tips = [];
    for (let i = 0; i < (s0.data || []).length; i++) {
      chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: i });
      await new Promise((res) => setTimeout(res, 250));
      const divs = [...el.querySelectorAll('div')].filter((d) => /z-index:\s*9999999/.test(d.getAttribute('style') || ''));
      const tip = divs.find((d) => getComputedStyle(d).display !== 'none' && d.textContent.trim()) || divs[0];
      tips.push({ text: tip ? tip.textContent : null, markerElements: tip ? tip.querySelectorAll(mark + ',img,svg,details,iframe').length : null });
    }
    chart.dispatchAction({ type: 'hideTip' });
    return { names: s0.type === 'pie' ? s0.data.map((x) => x.name) : ((opt.xAxis && opt.xAxis[0] && opt.xAxis[0].data) || []), tips };
  }, { sel, mark: MARK_SEL });
}
// The planted fault of a control page: the charts' tooltips and the table's cells rendered as markup, as a
// formatter or a cell without escaping would.
const PLANT = `(() => {
  const pie = echarts.getInstanceByDom(document.querySelector('#errorPieChart')); if (pie) pie.setOption({ tooltip: { formatter: (p) => p.name } });
  const bar = echarts.getInstanceByDom(document.querySelector('#errorBarChart')); if (bar) bar.setOption({ tooltip: { formatter: (ps) => [].concat(ps)[0].name } });
  for (const td of document.querySelectorAll('#errorTableBody td')) td.innerHTML = td.textContent;
})()`;
async function readErrors(page, planted) {
  const pageErrors = page.__errors;
  await page.locator('[data-tab="errors"]').first().click();
  await sleep(2500);
  await page.evaluate(() => { const b = document.getElementById('btnPause'); if (b && b.offsetParent !== null && !/Resume/i.test(b.textContent)) b.click(); });
  await sleep(500);
  if (planted) { await page.evaluate(PLANT); await sleep(800); }
  const pie = await tooltipsOf(page, '#errorPieChart');
  const bar = await tooltipsOf(page, '#errorBarChart');
  let hoverMarkers = 0;
  const box = await page.locator('#errorBarChart').boundingBox();
  const pix = await page.evaluate(() => { const c = echarts.getInstanceByDom(document.querySelector('#errorBarChart')); if (!c) return [];
    return c.getOption().series[0].data.map((x, i) => c.convertToPixel({ seriesIndex: 0 }, [i, typeof x === 'object' ? x.value : x])); });
  for (const [x, y] of pix) { await page.mouse.move(box.x + x, box.y + Math.max(y, 0) + 4); await sleep(250); hoverMarkers += (await markersIn(page)).elements; }
  const tableRows = await page.evaluate(() => [...document.querySelectorAll('#errorTableBody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent).join('\u0001')));
  await sleep(500);
  return { pie, bar, tableRows, hoverMarkers, markers: await markersIn(page), pageErrors: [...pageErrors] };
}
async function newPage(ctx) { const p = await ctx.newPage(); p.__errors = []; p.on('pageerror', (e) => p.__errors.push(String(e).slice(0, 300))); return p; }
async function download(page, click, to) {
  try { const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click()]); await dl.saveAs(to); return { file: path.basename(to), suggested: dl.suggestedFilename(), text: fs.readFileSync(to, 'utf8') }; } catch (e) { return { file: path.basename(to), error: String(e).split('\n')[0] }; }
}
const ready = (page) => page.waitForFunction(() => window.S && S.samplerStats && Object.keys(S.samplerStats).length >= 8 && S.recentErrors && S.recentErrors.length > 5, null, { timeout: 60000 });

// --- running: another page with the dashboard in a frame -----------------------------------------------
// The page is http://<siteHost>:<port>/. It frames the dashboard as it answers (o.direct), then through a proxy of this
// script that takes the two framing headers off (o.unguarded): the control, which must show the dashboard, or a browser
// that shows nothing would pass. `link` is opened first in the same browser, as its holder does. `press`: Stop Test in
// the frame, then OK. Where the frame shows the page that ends the run, so the control comes last.
async function framing(o, x, siteHost, j, { press = false, cookie = {}, link = null }) {
  const P = x.P; const F = x.P + 11; const X = x.P + 12;
  // Only the dashboard's own paths go through, each as written here (never the request's text).
  const PROXIED = ['/', '/echarts.min.js', '/api/events', '/api/status', '/api/config', '/api/history', '/api/stop'];
  const proxy = http.createServer((q, s) => {
    const asked = String(q.url || '/').split('?')[0]; const to = PROXIED.find((p) => p === asked) || '/';
    const up = http.request({ host: '127.0.0.1', port: P, path: to, method: q.method === 'POST' ? 'POST' : 'GET', headers: { ...q.headers, host: `localhost:${P}` } }, (u) => {
      const h = { ...u.headers }; delete h['x-frame-options']; delete h['content-security-policy']; s.writeHead(u.statusCode, h); u.pipe(s); });
    up.on('error', () => { try { s.writeHead(502); s.end(); } catch { /* closed */ } }); q.pipe(up);
    s.on('close', () => up.destroy()); // else the dashboard still has a reader after the browser has gone, and stays up
  });
  let target = '';
  const site = http.createServer((q, s) => { s.writeHead(200, { 'Content-Type': 'text/html' }); s.end(`<!doctype html><title>Another page</title><h1>Another page with the dashboard in a frame</h1><iframe id="f" src="${target}" width="1360" height="860"></iframe>`); });
  await new Promise((res) => proxy.listen(X, '127.0.0.1', res)); await new Promise((res) => site.listen(F, '127.0.0.1', res));
  const b = await browser();
  const one = async (label, port) => {
    target = `http://localhost:${port}/`;
    const head = await request('127.0.0.1', port, '/', { headers: { Host: `localhost:${port}`, ...cookie } });
    const ctx = await b.newContext({ viewport: { width: 1400, height: 1000 } });
    const res = { via: label, status: head ? head.status : null, headers: head ? { xfo: head.headers['x-frame-options'] || null, csp: head.headers['content-security-policy'] || null } : null, dialogs: [] };
    try {
      if (link) { const own = await ctx.newPage(); await own.goto(link); await own.close(); }
      const fp = await ctx.newPage();
      fp.on('dialog', async (d) => { res.dialogs.push(`${d.type()}: ${d.message()}`); await d.accept(); });
      await fp.goto(`http://${siteHost}:${F}/`); await sleep(5000);
      const fr = fp.frames().find((f) => f !== fp.mainFrame());
      res.framed = !!fr && (await fr.evaluate(() => !!document.getElementById('btnStop')).catch(() => false));
      res.stopVisible = res.framed && (await fr.locator('#btnStop').isVisible().catch(() => false));
      // On a dashboard with no framing headers the first press ended the run, and the control's button is disabled.
      if (press && res.stopVisible) await fr.click('#btnStop', { timeout: 5000 }).catch((e) => { res.pressError = String(e.message).split('\n')[0]; });
      if (press) await sleep(5000);
      res.runningAfter = (await running(P, cookie)) === true && !exited(j);
    } finally { await ctx.close(); }
    return res;
  };
  try {
    o.direct = await one('the dashboard itself', P);
    o.unguarded = await one('the proxy that takes X-Frame-Options and Content-Security-Policy off', X);
  } finally { proxy.close(); site.close(); proxy.closeAllConnections && proxy.closeAllConnections(); }
}

// --- the scenarios -------------------------------------------------------------------------------
const SCENARIOS = {
  async open(c, x, env, o, dir, j) {
    const P = x.P; const H = `localhost:${P}`;
    const page0 = await request('127.0.0.1', P, '/', { headers: { Host: H } });
    const token = tokenOfPage(page0 && page0.body); o.pageTokenLength = token ? token.length : null;
    const st = async (pathName, headers, method = 'POST') => { const a = await request('127.0.0.1', P, pathName, { method, headers: { Host: H, ...headers } }); await sleep(1200);
      return { status: a ? a.status : null, body: a ? a.body : null, runningAfter: await running(P) }; };
    o.stopNoToken = await st('/api/stop', {});
    o.stopNowWrongToken = { ...(await st('/api/stop-now', { 'X-Stop-Token': crypto.randomUUID() })), jmeterExited: exited(j) };
    o.stopNowWrongToken.runningAfter = o.stopNowWrongToken.runningAfter && !exited(j);
    o.noHost10StopNow = { status: await raw(P, 'POST /api/stop-now HTTP/1.0\r\nContent-Length: 0\r\n\r\n') }; await sleep(1200); o.noHost10StopNow.runningAfter = (await running(P)) && !exited(j);
    o.noHost11 = { status: await raw(P, 'GET /api/status HTTP/1.1\r\nConnection: close\r\n\r\n') };
    o.withHost11 = { status: await raw(P, `GET /api/status HTTP/1.1\r\nHost: ${H}\r\nConnection: close\r\n\r\n`) };
    const answers = [];
    for (const name of FOREIGN_HOSTS.map((h) => h.replace('{P}', P))) {
      for (const p of GET_PATHS) { const a = await head(P, p, { headers: { Host: name } }); answers.push({ method: 'GET', path: p, host: name, status: a ? a.status : null }); }
      const a = await request('127.0.0.1', P, '/api/stop-now', { method: 'POST', headers: { Host: name, 'X-Stop-Token': token || 'none' } }); answers.push({ method: 'POST', path: '/api/stop-now', host: name, status: a ? a.status : null });
    }
    await sleep(1200); o.foreignHosts = { answers, runningAfter: (await running(P)) && !exited(j) };
    const local = [];
    for (const name of [H, `127.0.0.1:${P}`, 'localhost']) for (const p of GET_PATHS) { const a = await head(P, p, { headers: { Host: name } }); local.push({ method: 'GET', path: p, host: name, status: a ? a.status : null }); }
    o.localHosts = { answers: local, runningAfter: await running(P) };
    o.cors = await corsAnswers(P, H);
    const planted = await plantedCorsServer(x.P + 13); try { o.corsPlanted = await corsAnswers(x.P + 13, `127.0.0.1:${x.P + 13}`); } finally { planted.close(); }
    // the access link's paths with no link on this run: the control of LID-L10-007 and -008
    o.plainOpen = [];
    for (const p of GET_PATHS) { const a = await head(P, p, { headers: { Host: H } }); o.plainOpen.push({ method: 'GET', path: p, how: 'no link', status: a ? a.status : null, cacheControl: a ? a.headers['cache-control'] || null : null }); }
    for (const p of POST_PATHS) { const a = await request('127.0.0.1', P, p, { method: 'POST', headers: { Host: H } }); o.plainOpen.push({ method: 'POST', path: p, how: 'no link', status: a ? a.status : null, cacheControl: a ? a.headers['cache-control'] || null : null }); }
    const la = await request('127.0.0.1', P, `/?token=${crypto.randomBytes(24).toString('hex')}`, { headers: { Host: H } });
    o.linkAnswerOpen = la ? { port: P, status: la.status, location: la.headers.location || null, cookieName: null, httpOnly: false, sameSite: null, referrerPolicy: la.headers['referrer-policy'] || null } : null;

    // the page, live
    const b = await browser();
    const ctx = await b.newContext({ acceptDownloads: true, viewport: { width: 1400, height: 1000 }, timezoneId: 'UTC' });
    try {
      const page = await newPage(ctx);
      await page.goto(`http://localhost:${P}/`); await ready(page); await sleep(2500);
      o.live = await readErrors(page, false);
      const errCsv = await download(page, () => page.locator('#tab-errors button', { hasText: 'Export CSV' }).click(), path.join(dir, 'live-errors.csv'));
      await page.locator('[data-tab="samplers"]').first().click(); await sleep(1200);
      const smpCsv = await download(page, () => page.locator('#tab-samplers button', { hasText: 'Export CSV' }).click(), path.join(dir, 'live-samplers.csv'));
      const snap = await download(page, () => page.locator('button', { hasText: 'Export Snapshot' }).click(), path.join(dir, 'snapshot.html'));
      o.snapshotFile = snap.error ? { error: snap.error } : { suggested: snap.suggested, bytes: snap.text.length, uuidShaped: (snap.text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) || []).length };
      const cp = await newPage(ctx);
      await cp.goto(`http://localhost:${P}/`); await ready(cp); await sleep(2500);
      o.livePlanted = await readErrors(cp, true);
      await cp.close();
      // the snapshot, from its file
      let sErr = { error: 'no snapshot' }; let sSmp = { error: 'no snapshot' };
      if (!snap.error) {
        const url = 'file:///' + path.join(dir, 'snapshot.html').replace(/\\/g, '/').replace(/^\/+/, '');
        const sp = await newPage(ctx); await sp.goto(url); await sleep(2500);
        o.snap = await readErrors(sp, false);
        sErr = await download(sp, () => sp.locator('#tab-errors button', { hasText: 'Export CSV' }).click(), path.join(dir, 'snapshot-errors.csv'));
        await sp.locator('[data-tab="samplers"]').first().click(); await sleep(800);
        sSmp = await download(sp, () => sp.locator('#tab-samplers button', { hasText: 'Export CSV' }).click(), path.join(dir, 'snapshot-samplers.csv'));
        await sp.close();
        const spp = await newPage(ctx); await spp.goto(url); await sleep(2500);
        o.snapPlanted = await readErrors(spp, true); await spp.close();
        fs.rmSync(path.join(dir, 'snapshot.html'), { force: true }); // it holds the run's stop token
      }
      const keep = (f) => (f.error ? { error: f.error } : { file: f.file, suggested: f.suggested });
      o.csvFiles = { liveSamplers: keep(smpCsv), liveErrors: keep(errCsv), snapSamplers: keep(sSmp), snapErrors: keep(sErr) };
      await page.close();
    } finally { await ctx.close(); }
    await sleep(1500);
    // the controls of the refusals: the same calls with the page's token
    const a = await raw(P, `POST /api/stop HTTP/1.0\r\nX-Stop-Token: ${token}\r\nContent-Length: 0\r\n\r\n`);
    o.stopWithToken = { status: a, body: null, runningAfter: !(await waitStopped(P)) };
    const n = await request('127.0.0.1', P, '/api/stop-now', { method: 'POST', headers: { Host: H, 'X-Stop-Token': token } });
    await Promise.race([j.exitP, sleep(8000)]);
    o.stopNowWithToken = { status: n ? n.status : null, runningAfter: !exited(j) };
  },
  async link(c, x, env, o, dir, j) {
    const P = x.P; const H = `localhost:${P}`;
    let link = null;
    for (let i = 0; i < 80 && !link; i++) { const log = fs.existsSync(path.join(dir, 'jmeter.log')) ? fs.readFileSync(path.join(dir, 'jmeter.log'), 'utf8') : ''; const m = /Live Dashboard \S+ started: (\S+)/.exec(log); if (m) link = m[1]; else await sleep(100); }
    let t = null; try { t = new URL(link).searchParams.get('token'); } catch { t = null; }
    o.accessTokenLength = t ? t.length : null;
    const wrong = crypto.randomBytes(24).toString('hex');
    const hows = [['no link', {}, ''], ['a wrong link as a header', { Authorization: `token ${wrong}` }, ''], ['a wrong link as a cookie', { Cookie: `ld_access_${P}=${wrong}` }, ''], ['a wrong ?token=', {}, `?token=${wrong}`]];
    o.refused = [];
    for (const [how, h, q] of hows) {
      for (const p of GET_PATHS) { const a = await head(P, p + (p === '/' ? q : ''), { headers: { Host: H, ...h } }); o.refused.push({ method: 'GET', path: p, how, status: a ? a.status : null, cacheControl: a ? a.headers['cache-control'] || null : null }); }
      for (const p of POST_PATHS) { const a = await request('127.0.0.1', P, p, { method: 'POST', headers: { Host: H, ...h } }); o.refused.push({ method: 'POST', path: p, how, status: a ? a.status : null, cacheControl: a ? a.headers['cache-control'] || null : null }); }
    }
    const la = await request('127.0.0.1', P, `/?token=${t}`, { headers: { Host: H } });
    const ck = la ? [].concat(la.headers['set-cookie'] || []).find((s) => s.startsWith(`ld_access_${P}=`)) || null : null;
    // The cookie's attributes after its value, by name (case ignored): true for a flag, the text for a pair.
    const attrs = Object.create(null); for (const part of (ck || '').split(';').slice(1)) { const i = part.indexOf('='); const k = (i < 0 ? part : part.slice(0, i)).trim().toLowerCase(); if (k) attrs[k] = i < 0 ? true : part.slice(i + 1).trim(); }
    const attr = (k) => (k.toLowerCase() in attrs ? attrs[k.toLowerCase()] : null);
    o.linkAnswer = la ? { port: P, status: la.status, location: la.headers.location || null, cookieName: ck ? ck.split('=')[0] : null, httpOnly: attr('HttpOnly') === true, sameSite: attr('SameSite'), path: attr('Path'), referrerPolicy: la.headers['referrer-policy'] || null } : null;
    const cookie = { Cookie: `ld_access_${P}=${t}` };
    const page = await request('127.0.0.1', P, '/', { headers: { Host: H, ...cookie } });
    const token = tokenOfPage(page && page.body); o.pageTokenLength = token ? token.length : null;
    await framing(o, x, 'localhost', j, { cookie, link });
    const s1 = await request('127.0.0.1', P, '/api/stop', { method: 'POST', headers: { Host: H, ...cookie } }); await sleep(1200);
    o.stopLinkOnly = { status: s1 ? s1.status : null, runningAfter: await running(P, cookie) };
    const s2 = await request('127.0.0.1', P, '/api/stop', { method: 'POST', headers: { Host: H, ...cookie, 'X-Stop-Token': token } });
    o.stopLinkAndToken = { status: s2 ? s2.status : null, runningAfter: !(await waitStopped(P, cookie)) };
  },
  async frame(c, x, env, o, dir, j) { await framing(o, x, '127.0.0.1', j, { press: true }); },
};

async function runCase(c, x, env) {
  const dir = path.join(outDir, c.id);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'plan.jmx'), planOf(DATA_SETS[dataSet]));
  const o = { case: c.id, title: c.title, port: x.P, dataSet: Number(dataSet) };
  const j = startJMeter(dir, env, { 'live.dashboard.port': x.P, ...(c.J || {}) });
  try {
    if (!(await waitPort(j, x.P))) throw new Error(`no dashboard on ${x.P} within 60 s`);
    await sleep(3000);
    await SCENARIOS[c.id](c, x, env, o, dir, j);
  } catch (e) { o.error = String((e && e.stack) || e); } finally { await waitExit(j, 15000); }
  o.jmeter = { args: j.args, exitCode: j.exitCode ?? null, killed: !!j.killed };
  fs.writeFileSync(path.join(dir, 'jmeter.out'), j.out);
  fs.writeFileSync(path.join(dir, 'obs.json'), JSON.stringify(o, null, 1));
  console.log(`[l10] ${c.id}: port ${x.P}, exit ${j.exitCode}${j.killed ? ' (killed at the limit)' : ''}${o.error ? ' ERROR ' + o.error.split('\n')[0] : ''}`);
}
function load(id) {
  const d = path.join(outDir, id); const f = path.join(d, 'obs.json');
  if (!fs.existsSync(f)) return null;
  const o = JSON.parse(fs.readFileSync(f, 'utf8')); o.csv = {};
  for (const [k, v] of Object.entries(o.csvFiles || {})) o.csv[k] = v.error ? { error: v.error } : { ...v, text: fs.existsSync(path.join(d, v.file)) ? fs.readFileSync(path.join(d, v.file), 'utf8') : '' };
  return o;
}

// --- judging ---------------------------------------------------------------------------------------
const textOf = (v) => (v === undefined ? null : (v === null || ['string', 'number', 'boolean'].includes(typeof v) ? v : JSON.stringify(v)));
function judge(skipped) {
  const out = []; const obs = {}; const get = (id) => (id in obs ? obs[id] : (obs[id] = load(id)));
  const d = DATA_SETS[dataSet];
  for (const c of CHECKS) {
    if (caseIds && !caseIds.includes(c.case)) continue;
    const caseDef = CASES.find((k) => k.id === c.case);
    const base = { type: 'check', suite: 'lid', checkId: c.checkId, family: 'L10', scenario: c.case, ledgerId: null, runId: null, hub: null,
      where: `${c.row}: ${c.what} (case ${c.case}: ${caseDef.title})`, oracle: c.rule, evidence: `${c.case}/obs.json` };
    if (skipped[c.case]) { out.push({ ...base, expected: null, actual: null, status: 'skip', note: skipped[c.case] }); continue; }
    const o = get(c.case);
    if (!o) { out.push({ ...base, expected: null, actual: null, status: 'checker-error', note: `no run of ${c.case} in ${outDir}` }); continue; }
    const subject = fault === 'no-effect' && c.control ? c.control(o, get) : (fault === 'known-gone' && c.known ? c.gone(o) : c.pick(o));
    let v; try { v = c.f(subject, d); } catch (e) { out.push({ ...base, expected: null, actual: null, status: 'checker-error', note: `the check threw: ${e.message}` }); continue; }
    let status = v.ok ? 'pass' : 'fail'; let note = o.error ? `the case stopped early: ${o.error.split('\n')[0]}` : ''; let known = null;
    if (fault === 'no-effect' && c.control) note = `planted fault: judged on its control. ${note}`;
    if (c.control && !fault) {
      let cv; try { cv = c.f(c.control(o, get), d); } catch (e) { cv = { ok: false, actual: `threw: ${e.message}` }; }
      if (cv.ok) { status = 'checker-error'; note += ` the check passes on its control too (${textOf(cv.actual)}): it cannot tell the state from its absence`; } else note += ` control: ${textOf(cv.actual)} (fails, as it must)`;
    }
    if (c.known && status !== 'checker-error') {
      if (fault === 'known-gone') { note = `planted fault: the known difference ${c.known} gone (judged on the state its fix would bring). ${note}`; status = v.ok ? 'fail' : 'pass-not-gone'; }
      else if (status === 'fail') known = c.known;
      else { status = 'fail'; note = `the known difference ${c.known} is gone: take it out of the check. ${note}`; }
    }
    const line = { ...base, expected: textOf(v.expected), actual: textOf(v.actual), status: status === 'pass-not-gone' ? 'pass' : status, note: note.trim() };
    if (status === 'pass-not-gone') line.note = `the check still fails on the state a fix would bring: it cannot see the fix. ${line.note}`;
    if (known) line.known = known;
    out.push(line);
  }
  return out;
}

async function main() {
  const ctxFile = path.join(outDir, 'cases.json'); let skipped = {}; let ctx = {};
  const wanted = CASES.filter((c) => !caseIds || caseIds.includes(c.id));
  if (judgeDir) {
    if (!fs.existsSync(ctxFile)) { console.error(`l10: ${ctxFile} is missing: --judge needs a folder this script wrote`); process.exit(2); }
    const saved = JSON.parse(fs.readFileSync(ctxFile, 'utf8')); ctx = saved.ctx; skipped = saved.skipped || {};
    if (dataSet !== null && dataSet !== String(saved.dataSet)) { console.error(`l10: ${outDir} holds data set ${saved.dataSet}, not ${dataSet}`); process.exit(2); }
    dataSet = String(saved.dataSet);
  } else {
    if (dataSet === null) dataSet = '1';
    if (!POM_VERSION) { console.error('l10: no <version> of jmeter-live-dashboard in pom.xml'); process.exit(2); }
    const env = { home: jmeterHome(), java: javaExe() };
    if (jarArg) env.home = privateHome(env.home, path.resolve(jarArg), path.join(outDir, 'jmeter'), 'l10');
    const jars = fs.readdirSync(path.join(env.home, 'lib', 'ext')).filter((n) => /^jmeter-live-dashboard-.*\.jar$/.test(n));
    if (jars.length !== 1) { console.error(`l10: ${path.join(env.home, 'lib', 'ext')} holds ${jars.length} jmeter-live-dashboard jars; exactly one is needed`); process.exit(2); }
    try { await browser(); } catch (e) { console.error(`l10: no headless Chromium (cd tests/playwright && npm ci && npx playwright install chromium): ${e.message}`); process.exit(2); }
    fs.mkdirSync(outDir, { recursive: true });
    console.log(`[l10] ${wanted.length} cases, data set ${dataSet}, on ${env.home} (${jars[0]}), one at a time`);
    let next = BASE_PORT;
    const free20 = async (from) => { for (let p = from; p < from + 20; p++) if (!(await canBind('127.0.0.1', p)) || (await tcpOpen('127.0.0.1', p, 150))) return false; return true; };
    for (const c of wanted) { while (!(await free20(next))) next += 20; ctx[c.id] = { P: next }; next += 20; }
    try { for (const c of wanted) await runCase(c, ctx[c.id], env); } finally { if (browserP) await (await browserP).close(); }
    fs.writeFileSync(ctxFile, JSON.stringify({ ctx, skipped, jmeter: env.home, jar: jars[0], dataSet: Number(dataSet) }, null, 1));
  }
  if (dataSet !== '1') scope += `, data set ${dataSet}`;
  const out = judge(skipped);
  const n = { checks: out.length, passed: 0, failed: 0, skipped: 0, checkerErrors: 0 };
  for (const l of out) { if (l.status === 'pass') n.passed++; else if (l.status === 'fail') n.failed++; else if (l.status === 'skip') n.skipped++; else n.checkerErrors++; }
  const summary = { type: 'summary', suite: 'lid', scope, mission, startedAt, endedAt: new Date().toISOString(), ...n, version };
  const file = path.join(outDir, fault ? `results-fault-${fault}.jsonl` : 'results.jsonl');
  fs.writeFileSync(file, out.map((l) => JSON.stringify(l)).join('\n') + '\n' + JSON.stringify(summary) + '\n');
  const knownN = out.filter((l) => l.known).length;
  console.log(`l10 ${scope}: ${n.checks} checks, ${n.passed} passed, ${n.failed} failed${knownN ? ` (${knownN} of them known differences)` : ''}, ${n.skipped} skipped, ${n.checkerErrors} checker errors`);
  for (const l of out.filter((y) => (y.status === 'fail' && !y.known) || y.status === 'checker-error')) console.log(`  ${l.status} ${l.checkId} ${l.where}: expected ${l.expected}, got ${l.actual}${l.note ? ' (' + l.note + ')' : ''}`);
  const knownIds = [...new Set(out.filter((l) => l.known).map((l) => `${l.checkId} (${l.known})`))];
  if (knownIds.length) console.log(`  known differences, failed and left out of the exit code: ${knownIds.join(', ')}`);
  console.log(`results: ${file}`);
  if (fault) {
    const def = (l) => CHECKS.find((c) => c.checkId === l.checkId);
    const reached = out.filter((l) => l.status !== 'skip' && (fault === 'known-gone' ? def(l).known : def(l).control));
    const missed = reached.filter((l) => l.status === 'pass' || (l.status === 'fail' && l.known));
    console.log(`planted fault ${fault}: ${reached.length - missed.length} of ${reached.length} checks it reaches went red${missed.length ? '; MISSED: ' + missed.map((l) => l.checkId).join(', ') : ''}`);
    process.exit(missed.length ? 1 : 0);
  }
  process.exit(out.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}
export { L10_DEF, CASES, CHECKS };
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
// made with love for performance testing
