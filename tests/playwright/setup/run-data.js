/**
 * A catch-up for a whole run, sent through the worker's mock server.
 *
 * Built in code rather than as a fixture file because the specs need its shape to
 * vary (ended or running, the update interval, connect/latency at zero) and because
 * the timestamps must be relative to now: an ended run's windows are measured from
 * its end, a running one's from the wall clock.
 *
 * Kept slim on purpose: a 3-minute run at 2 s slots is 90 slots, and every spec that
 * loads one pays for it.
 */
const { openDashboard } = require('./dashboard');

const NAMES = ['GET /search', 'POST /checkout', 'POST /token'];

function slot(ts, { zeroConnect = false, names = NAMES } = {}) {
  const samplers = {};
  names.forEach((n, i) => {
    samplers[n] = { samples: 10, avgResponseTime: 200 + 100 * i, p95: 350 + 100 * i, maxResponseTime: 450 + 100 * i,
      throughput: 5, errorRate: 0, avgConnectTime: zeroConnect ? 0 : 5, avgLatency: zeroConnect ? 0 : 50 };
  });
  return { timestamp: ts, overall: { samples: 30, avgResponseTime: 300, p95: 450, maxResponseTime: 650, throughput: 15,
    errorRate: 0, activeThreads: 10 }, samplers };
}

/**
 * A run of `minutes` (default 3). `endedAgoMs` places its last slot that far in the past; the end
 * time is 845 ms into that slot, as a real run's is (slots are labelled by their
 * start, the run ends partway through the last one). The sampler statistics are
 * session 1's real numbers, which is what exposed the table's rounding. `now` is the page's
 * present, for a spec that holds its clock.
 */
function runCatchup({ now = Date.now(), endedAgoMs = 10 * 60_000, running = false, interval = 2000, zeroConnect = false, minutes = 3, names = null } = {}) {
  const last = Math.floor((now - endedAgoMs) / interval) * interval;
  const start = last - minutes * 60_000;
  const recentBuckets = [];
  for (let t = start + interval; t <= last; t += interval) recentBuckets.push(slot(t, { zeroConnect, names: names || NAMES }));
  const run = {
    type: 'catchup', testName: 'Run Data', testStartTime: start, testRunning: running, testEndTime: running ? 0 : last + 845,
    interval, maxRetentionMs: 3_600_000, overviewInterval: 60_000, knownSamplers: NAMES, hiddenSamplers: [],
    slaConfig: {}, slaStatus: {}, recentErrors: [], errorSummary: { byCode: {}, bySampler: {} },
    cumulativeStats: { totalSamples: 3276, totalErrors: 113, totalBytes: 166493, totalSentBytes: 622368, elapsedTime: 302975,
      activeThreads: running ? 10 : 0, maxThreads: 10, overallThroughput: 10.81277, overallErrorRate: 3.4493,
      receivedKBs: 0.53665, sentKBs: 2.00604, p50: 258, p90: 578, p95: 713, p99: 1030, avgResponseTime: 314.95,
      minResponseTime: 51, maxResponseTime: 1350, apdex: 0.895, apdexThreshold: 500, apdexToleratedThreshold: 1500 },
    samplerStats: {
      'GET /search': { samples: 633, errors: 18, errorRate: 2.8436, avgResponseTime: 411.0, minResponseTime: 150, maxResponseTime: 1048,
        p50: 398, p90: 594, p95: 740, p99: 954, throughput: 2.1232, receivedKBs: 0.08575532, sentKBs: 0.1990519 },
      'POST /checkout': { samples: 457, errors: 42, errorRate: 9.1904, avgResponseTime: 618.27, minResponseTime: 301, maxResponseTime: 1350,
        p50: 592, p90: 875, p95: 1077, p99: 1256, throughput: 1.53616, receivedKBs: 0.08212782, sentKBs: 0.7680801 },
      'POST /token': { samples: 460, errors: 11, errorRate: 2.3913, avgResponseTime: 352.08, minResponseTime: 203, maxResponseTime: 502,
        p50: 352, p90: 465, p95: 481, p99: 496, throughput: 1.53453, receivedKBs: 0.08009828, sentKBs: 0.3836326 },
    },
    recentBuckets,
  };
  return names ? withNames(run, names) : run;
}

/**
 * The same run with other sampler names: statistics made up from each name's position (some with errors),
 * and a failed sample of each of the first ten names in the Errors tab. For the many-sampler data set below.
 */
function withNames(run, names) {
  const samplerStats = {};
  names.forEach((n, i) => {
    const errors = i % 7 === 0 ? 3 + (i % 5) : 0, samples = 100 + i;
    samplerStats[n] = { samples, errors, errorRate: (100 * errors) / samples, avgResponseTime: 200 + i, minResponseTime: 50 + (i % 40),
      maxResponseTime: 900 + i, p50: 190 + i, p90: 400 + i, p95: 450 + i, p99: 800 + i, throughput: 1 + (i % 9) / 10,
      receivedKBs: 0.5 + (i % 3) / 10, sentKBs: 0.2 + (i % 4) / 10 };
  });
  const recentErrors = names.slice(0, 10).map((n, i) => ({ timestamp: run.testStartTime + 5_000 + 1_000 * i, sampler: n,
    responseCode: i % 2 ? '503' : '500', responseMessage: (i % 2 ? 'Service Unavailable' : 'Internal Server Error') + ' for ' + n,
    requestUrl: 'http://example.com/' + encodeURIComponent(n) }));
  const bySampler = {};
  recentErrors.forEach((e) => { bySampler[e.sampler] = (bySampler[e.sampler] || 0) + 1; });
  return { ...run, testName: 'Many samplers, long names', knownSamplers: names, samplerStats, recentErrors,
    errorSummary: { byCode: { 500: 5, 503: 5 }, bySampler } };
}

/**
 * 300 sampler names (data set 2 of the accessibility and keyboard specs): twelve of them over 100 characters, with
 * markup characters (<b>, &amp;, quotes) and letters outside ASCII (Hebrew, Greek, German, French, Japanese), the rest
 * short ones like a real plan's.
 */
const LONG_NAMES = [
  'POST /api/v2/orders/{orderId}/items?expand=<b>price</b>&amp;currency="EUR" — Bestellung prüfen: Größe, Maß, Übersicht',
  'GET /חיפוש/מוצרים?שם=<i>כיסא</i>&מיון=מחיר — חיפוש מוצרים לפי שם ומחיר, עמוד ראשון של התוצאות עם סינון',
  "GET /κατάλογος/προϊόντα?κατηγορία='έπιπλα' — Αναζήτηση προϊόντων στον κατάλογο με φίλτρο κατηγορίας και τιμής",
  'PUT /api/utilisateurs/{id}/préférences — Mise à jour des préférences: thème sombre, langue française, café',
  'GET /検索/商品一覧?カテゴリ=家具&並び順=価格 — 商品一覧の検索、家具カテゴリ、価格順、最初のページの結果を表示 — Japanese product search by category and price, first page',
  'POST /graphql {"query":"mutation { checkout(cart: \"c1\") { id total } }"} — the whole checkout mutation as a label',
  'TX 01 Login → Browse catalogue → Add three items to the cart → Apply the voucher <WINTER-25> → Pay & confirm',
  'GET /api/reports/2026/12/daily?from=2026-12-01T00:00:00Z&to=2026-12-21T23:59:59Z&tz=Asia/Jerusalem&format=csv',
  'DELETE /api/v1/sessions/0f8fad5b-d9cb-469f-a165-70867728950e/tokens/7c9e6679-7425-40de-944b-e07fc1f90ae7',
  'GET /api/search?q=%3Cscript%3Ealert(1)%3C%2Fscript%3E&page=1&size=50 — encoded markup in a long query string',
  'JSR223 Sampler: compute the next order number from ${__time(yyyyMMddHHmmss)} and the thread number ${__threadNum}',
  'Ünïcödé Sämplér Nämé Wïth Dïäcrïtïcs Ëvërywhërë — ÀÁÂÃÄÅ ÈÉÊË ÌÍÎÏ ÒÓÔÕÖ ÙÚÛÜ Ýÿ Ññ Çç Œœ Ææ Øø ß — Ŵŷ Ğğ Şş',
];
const SHORT_VERBS = ['GET', 'POST', 'PUT', 'DELETE'];
const MANY_NAMES = [...LONG_NAMES];
for (let i = 1; MANY_NAMES.length < 300; i++) {
  MANY_NAMES.push(`${SHORT_VERBS[i % 4]} /api/resource-${String(i).padStart(3, '0')}`);
}

/** Data set 2: a finished 1-minute run of 300 samplers (MANY_NAMES), 30 slots. */
function manySamplersCatchup() {
  return runCatchup({ names: MANY_NAMES, minutes: 1 });
}

/** Load the page, replace the default catch-up with `catchup`, and wait until it is charted. */
async function loadRun(page, catchup) {
  await openDashboard(page);
  await page.evaluate(async (p) => {
    await fetch('/test/send-catchup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
  }, catchup);
  await page.waitForFunction((n) => window.S && S.timestamps.length === n, catchup.recentBuckets.length);
}

module.exports = { NAMES, LONG_NAMES, MANY_NAMES, slot, runCatchup, manySamplersCatchup, loadRun };
