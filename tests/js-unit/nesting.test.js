/**
 * Which sample holds each sub-result of a results file (scripts/suite/nesting.mjs), as JMeter's own results tree shows it.
 *
 * The LID suite holds the page's "(child of ...)" and the hierarchy LID sends to this. It once took every sub-result's
 * top-level transaction for its parent, and so failed a page that was right about each row two levels deep (F-330).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const run = require('./data/nested-transactions-run.json');

const nesting = import('../../scripts/suite/nesting.mjs');

/** Rows from [thread, label, message, bytes]; a label in `top` is a top-level row. */
const rowsOf = (list, top) => list.map(([thread, label, message, bytes]) => ({ thread, label, message: message || '', bytes, top: top.includes(label) }));
const holds = (n) => `Number of samples in transaction : ${n}, number of failing samples : 0`;

test("a real run: every sub-result's parent is the one JMeter's results tree shows", async () => {
  const { parentsOf } = await nesting;
  const rows = rowsOf(run.rows, run.topLevel);
  const want = rows.map((r) => (r.top ? null : run.parents[r.label]));
  assert.strictEqual(want.filter(Boolean).length, 24);
  assert.deepStrictEqual(parentsOf(rows), want);
  // The reading that F-330 repaired, the top-level row before it: this run tells the two apart.
  const flat = rows.map((r) => (r.top ? null : 'Outer'));
  assert.strictEqual(flat.filter((p, i) => p !== want[i]).length, 18);
});

test('two threads whose rows stand between each other', async () => {
  const { parentsOf } = await nesting;
  const rows = rowsOf([['a', 'T', holds(2)], ['a', 'Inner', holds(1)], ['b', 'T', holds(2)], ['a', 'x'], ['b', 'Inner', holds(1)], ['b', 'x'], ['a', 'y'], ['b', 'y']], ['T']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'T', null, 'Inner', 'T', 'Inner', 'T', 'T']);
});

test('steps after a nested transaction, an empty one, three levels, and a redirect', async () => {
  const { parentsOf } = await nesting;
  const rows = rowsOf([['a', 'T', holds(4)], ['a', 'Empty', holds(0)], ['a', 'One', holds(2)], ['a', 'Two', holds(1)], ['a', 'deep'], ['a', 'after Two'],
    ['a', 'link'], ['a', 'link-0'], ['a', 'link-1'], ['a', 'last'], ['a', 'next']], ['T', 'next']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'T', 'T', 'One', 'Two', 'One', 'T', 'link', 'link', 'T', null]);
});

test('a step named with a number of its own is no sub-result of a request that is not there', async () => {
  const { parentsOf } = await nesting;
  const rows = rowsOf([['a', 'T', holds(2)], ['a', 'step-1'], ['a', 'step-2']], ['T']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'T', 'T']);
});

test("a step whose own name ends in a number is no sub-result of a step or a transaction it is named after", async () => {
  const { parentsOf } = await nesting;
  // JMeter numbers a request's sub-results from 0, and gives a transaction's steps no number.
  let rows = rowsOf([['a', 'T', holds(3)], ['a', 'Login'], ['a', 'Login-2'], ['a', 'Logout']], ['T']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'T', 'T', 'T']);
  rows = rowsOf([['a', 'Order', holds(2)], ['a', 'Pay', holds(3)], ['a', 'Order-0'], ['a', 'Pay-0'], ['a', 'Card'], ['a', 'Bye']], ['Order']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'Order', 'Pay', 'Pay', 'Pay', 'Order']);
  // A step named as a hop of a redirected part of the request before it would be, but JMeter gives that hop no thread.
  rows = rowsOf([['a', 'V', holds(2), 4], ['a', 'W', holds(2), 4], ['a', 'Load', 'OK', 4], ['a', 'Load-0', 'OK', 0], ['a', 'Load-1', 'OK', 0], ['a', 'Load-0', 'OK', 0], ['a', 'X', 'OK', 0]], ['V']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'V', 'W', 'Load', 'Load', 'W', 'V']);
  // The same name with sub-results of its own: 0 and 1 are JMeter's, 5 is the tester's.
  rows = rowsOf([['a', 'T', holds(3)], ['a', 'Inner', holds(2)], ['a', 'Page'], ['a', 'Page-0'], ['a', 'Page-1'], ['a', 'Page-1-0'], ['a', 'Page-5'], ['a', 'Step'], ['a', 'next']], ['T', 'next']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'T', 'Inner', 'Page', 'Page', 'Page-1', 'Inner', 'T', null]);
});

test('a page with a picture that is itself redirected and another picture after it, alone and in a transaction', async () => {
  const { parentsOf, parentsByLabel } = await nesting;
  // One thread's first pass of a real run, JMeter 5.6.3, with the parents of its XML results file. The picture's own hops
  // have the page's name and numbers from 0 again, and JMeter gives the first of them no thread.
  const page = (name) => [['Users 1-1', name, 'OK', 754], ['Users 1-1', `${name}-0`, 'OK', 233], ['Users 1-1', `${name}-1`, 'OK', 352],
    ['', `${name}-0`, 'Found', 183], ['Users 1-1', `${name}-1`, 'OK', 169], ['Users 1-1', `${name}-2`, 'OK', 169]];
  const parts = (name) => [name, name, `${name}-1`, `${name}-1`, name];
  const rows = rowsOf([...page('Shop page'), ['Users 1-1', 'Buy', holds(3), 754], ['Users 1-1', 'Choose', 'OK', 0], ...page('Cart page'), ['Users 1-1', 'Pay', 'OK', 0]], ['Shop page', 'Buy']);
  const got = parentsOf(rows);
  assert.deepStrictEqual(got, [null, ...parts('Shop page'), null, 'Buy', 'Buy', ...parts('Cart page'), 'Buy']);
  got.forEach((p, i) => { rows[i].nestParent = p; });
  assert.deepStrictEqual([...parentsByLabel(rows).get('Cart page-2')], ['Cart page']);
});

/** A sample as JMeter builds it, with the samples inside it: the tree itself says which holds which. `thread` is '' for none, and left out for the user's own. */
const sample = (label, bytes, start, inside = [], thread = undefined) => ({ label, bytes, start, inside, thread });
const buy = (start, ...steps) => ({ ...sample('T', 754, start, [...steps, sample('Pay', 0, start + 90)]), message: holds(steps.length + 1) });
/** The rows JMeter writes of it, depth first, each with the label of the sample that holds it and its top-level sample. */
function written(user, top) {
  const rows = [];
  const end = (x) => Math.max(x.start + 1, ...x.inside.map(end));
  (function write(x, holder) {
    rows.push({ thread: x.thread ?? user, label: x.label, message: x.message || 'OK', bytes: x.bytes, ts: x.start, elapsed: end(x) - x.start, top: !holder, holder: holder?.label ?? null, group: top });
    x.inside.forEach((y) => write(y, x));
  })(top, null);
  return rows;
}
// JMeter 5.6.3 numbers what is inside a part of a page after the page too, from 0 again. The first of it has no thread name
// and the start of the part itself; the later ones have the name of the thread that fetched them (`by`; `within`: a frame's).
const SHAPES = {
  'a picture redirected once, another after it': (t, by) => buy(t, sample('P', 754, t, [sample('P-0', 233, t),
    sample('P-1', 352, t + 10, [sample('P-0', 183, t + 10, [], ''), sample('P-1', 169, t + 12, [], by)]), sample('P-2', 169, t + 20)])),
  'a picture redirected twice, two after it': (t, by) => buy(t, sample('P', 1106, t, [sample('P-0', 233, t),
    sample('P-1', 535, t + 10, [sample('P-0', 183, t + 10, [], ''), sample('P-1', 183, t + 12, [], by), sample('P-2', 169, t + 14, [], by)]), sample('P-2', 169, t + 20), sample('P-3', 169, t + 30)])),
  'two redirected pictures, the last one redirected': (t, by) => buy(t, sample('P', 937, t, [sample('P-0', 233, t),
    sample('P-1', 352, t + 10, [sample('P-0', 183, t + 10, [], ''), sample('P-1', 169, t + 12, [], by)]), sample('P-2', 352, t + 20, [sample('P-0', 183, t + 20, [], ''), sample('P-1', 169, t + 22, [], by)])])),
  'a frame with a picture, two pictures after it': (t, by) => buy(t, sample('P', 973, t, [sample('P-0', 233, t),
    sample('P-1', 402, t + 10, [sample('P-0', 233, t + 10, [], ''), sample('P-1', 169, t + 12, [], by)]), sample('P-2', 169, t + 20), sample('P-3', 169, t + 30)])),
  'a frame with a redirected picture': (t, by, within) => buy(t, sample('P', 1156, t, [sample('P-0', 233, t),
    sample('P-1', 754, t + 10, [sample('P-0', 233, t + 10, [], ''), sample('P-1', 352, t + 12, [sample('P-0', 183, t + 12, [], ''), sample('P-1', 169, t + 13, [], within)], by), sample('P-2', 169, t + 14, [], by)]), sample('P-2', 169, t + 20)])),
  "a step named as the page's next part": (t, by) => buy(t, sample('P', 754, t, [sample('P-0', 233, t),
    sample('P-1', 352, t + 10, [sample('P-0', 183, t + 10, [], ''), sample('P-1', 169, t + 12, [], by)]), sample('P-2', 169, t + 20)]), sample('P-3', 5, t + 40)),
};

test('parts of a page with parts of their own, of one user and of two whose rows mix, with and without parallel downloads', async () => {
  const { placesOf, parentsByLabel } = await nesting;
  for (const [name, shape] of Object.entries(SHAPES)) for (const parallel of [false, true]) {
    const user = (name, start, first) => written(name, shape(start, ...(parallel ? [`ResDownload-Thread-${first}`, `ResDownload-Thread-${first + 1}`] : [])));
    const one = user('u 1-1', 1000, 3);
    const files = { alone: one };
    // The second user's rows stand between the first one's in turn, from the row `later` on, and start as many ms later.
    for (let later = 0; later < 6; later++) {
      const two = user('u 1-2', 1000 + later, 5);
      files[`two users, ${later} rows apart`] = [...one.slice(0, later), ...one.slice(later).flatMap((r, i) => [r, ...two.slice(i, i + 1)]), ...two.slice(one.length - later)];
    }
    for (const [mix, rows] of Object.entries(files)) {
      const where = `${name}${parallel ? ', parallel downloads' : ''}, ${mix}`, places = placesOf(rows);
      assert.deepStrictEqual(places.map((p) => p.holder), rows.map((r) => r.holder), where);
      // Not the users of two such pages at once: a redirected picture that ends a page looks like a plain one that is done.
      const swapped = name.includes('the last one redirected') && mix === 'two users, 0 rows apart';
      if (!swapped) assert.deepStrictEqual(places.map((p) => rows[p.top]?.group ?? null), rows.map((r) => (r.top ? null : r.group)), `${where}: the top-level row`);
      const parents = (of) => parentsByLabel(rows.map((r, i) => ({ ...r, thread: r.group === one[0].group ? 'u 1-1' : 'u 1-2', nestParent: of(r, i) })));
      assert.deepStrictEqual([...parents((r, i) => places[i].holder)], [...parents((r) => r.holder)], `${where}: the parents of a label`);
    }
  }
});

test("parallel downloads, two users' parts that wait for the same row: not a full one, one of another time or one of another downloader", async () => {
  const { placesOf } = await nesting;
  const once = SHAPES['a picture redirected once, another after it'], twice = SHAPES['a picture redirected twice, two after it'];
  // Rows 0 to 4 of each: the transaction, the page, its first part, the redirected picture, its first hop; then the downloader's.
  const judge = (where, rows) => {
    const places = placesOf(rows);
    assert.deepStrictEqual(places.map((p) => p.holder), rows.map((r) => r.holder), where);
    assert.deepStrictEqual(places.map((p) => rows[p.top]?.group ?? null), rows.map((r) => (r.top ? null : r.group)), `${where}: the top-level row`);
  };
  {
    // Downloader 7 has done with the first user's picture and fetches the second one's. Judged by the bytes alone: no elapsed.
    const one = written('u 1-1', once(1000, 'ResDownload-Thread-7')), two = written('u 1-2', twice(1000, 'ResDownload-Thread-7'));
    judge('one downloader for both', [...one.slice(0, 6), ...two, ...one.slice(6)].map(({ elapsed, ...r }) => r));
  }
  for (const start of [800, 1200]) {
    // Neither picture has a downloader's row yet, and the first of them is the second user's.
    const one = written('u 1-1', twice(1000, 'ResDownload-Thread-7')), two = written('u 1-2', twice(start, 'ResDownload-Thread-8'));
    judge(`the second user began ${start - 1000} ms later`, [...one.slice(0, 5), ...two, ...one.slice(5)]);
    judge(`the second user began ${start - 1000} ms later, and the first one's row comes first`, [...one.slice(0, 5), ...two.slice(0, 5), ...one.slice(5), ...two.slice(5)]);
  }
  {
    // Both at the same time, and each has a row of its own downloader: only the name says whose the next one is.
    const one = written('u 1-1', twice(1000, 'ResDownload-Thread-7')), two = written('u 1-2', twice(1001, 'ResDownload-Thread-8'));
    judge('two downloaders at the same time', [...one.slice(0, 6), ...two, ...one.slice(6)]);
  }
  // A clock set back during the page: no row starts in its part's time, and the only part there is keeps them.
  judge('a clock that was set', written('u 1-1', twice(1000, 'ResDownload-Thread-7')).map((r) => ({ ...r, elapsed: 0 })));
});

test("the first row inside a redirected picture is the one before it, not another user's plain picture that began in the same millisecond", async () => {
  const { placesOf } = await nesting;
  // A page whose second part is redirected and whose third, the last, is plain: it stays the last row of a user who is done.
  const page = (user, start, plain, downloader) => [
    [start, 60, 'Page', user, 1000, null], [start, 20, 'Page-0', user, 200, 'Page'],
    [start + 20, 30, 'Page-1', user, 500, 'Page'], [start + 20, 15, 'Page-0', '', 150, 'Page-1'], [start + 35, 15, 'Page-1', downloader ?? user, 350, 'Page-1'],
    [start + plain, 12, 'Page-2', user, 300, 'Page']].map(([ts, elapsed, label, thread, bytes, holder]) => ({ ts, elapsed, label, thread, bytes, holder, user, message: 'OK', top: !holder }));
  const one = page('Users 1-1', 1000000, 20, 'ResDownload-Thread-1'), two = page('Users 1-2', 1000000, 20, 'ResDownload-Thread-2');
  for (const [what, rows] of Object.entries({
    'parallel downloads, both users at once': [...one, ...two],
    "no parallel downloads, the second user's redirected picture begins with the first one's plain one": [...page('Users 1-1', 1000000, 50), ...page('Users 1-2', 1000030, 50)],
    'the first user stopped before the first row inside his picture': [...one.slice(0, 3), ...two.slice(0, 5), ...one.slice(3), two[5]],
    // Seen in a real run: the first user's last row stands between the second one's, directly before the redirected picture.
    'the rows mixed where the first page ends': [...one.slice(0, 5), ...two.slice(0, 2), one[5], ...two.slice(2)],
  })) {
    assert.deepStrictEqual(placesOf(rows), rows.map((r) => ({ holder: r.holder, top: r.top ? null : rows.findIndex((x) => x.top && x.user === r.user) })), what);
  }
});

test('a request whose sub-results have all its bytes takes no more of them', async () => {
  const { parentsOf } = await nesting;
  // The picture is redirected twice, and before the hop without a thread stands another thread's row for the same page.
  let rows = rowsOf([['a', 'Page', 'OK', 60], ['a', 'Page-0', 'OK', 10], ['a', 'Page-1', 'OK', 30], ['b', 'Page', 'OK', 5], ['', 'Page-0', 'Found', 10], ['a', 'Page-1', 'Found', 10],
    ['b', 'Page-0', 'OK', 5], ['a', 'Page-2', 'OK', 10], ['a', 'Page-2', 'OK', 20]], ['Page']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'Page', 'Page', null, 'Page-1', 'Page-1', 'Page', 'Page-1', 'Page']);
  // A followed redirect, then a step the tester named as its next hop would be; and a sub-result without bytes.
  rows = rowsOf([['a', 'T', holds(3), 60], ['a', 'Load', 'OK', 30], ['a', 'Load-0', 'Found', 10], ['a', 'Load-1', 'OK', 20], ['a', 'Load-2', 'OK', 30], ['a', 'End', 'OK', 0]], ['T']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'T', 'Load', 'Load', 'T', 'T']);
  rows = rowsOf([['a', 'T', holds(2), 30], ['a', 'Page', 'OK', 30], ['a', 'Page-0', 'OK', 30], ['a', 'Page-1', 'from the cache', 0], ['a', 'End', 'OK', 0]], ['T']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'T', 'Page', 'Page', 'T']);
});

test("a row the file does not place goes to its group's top-level row, or to none", async () => {
  const { parentsOf } = await nesting;
  const rows = rowsOf([['a', 'early'], ['a', 'T'], ['a', 'Inner'], ['a', 'x']], ['T']);
  assert.deepStrictEqual(parentsOf(rows), [null, null, 'T', 'T']);
});

test("the suite places a page's inner parts by their transaction's end, as LID does", () => {
  // A slow step follows the page: the transaction ends one interval of 2 s after the page's parts, and LID puts every row of
  // a transaction in the interval it ends in. [start, elapsed, label, message, thread, bytes]
  const zero = 1798000000000, home = (user) => [510, 9, 'Home', 'OK', user, 0];
  const cart = (user, start, pay, by = user) => [[start, pay + 100, 'Buy', `"${holds(2)}"`, user, 754], [start, 40, 'Cart page', 'OK', user, 754], [start, 10, 'Cart page-0', 'OK', user, 233],
    [start + 10, 10, 'Cart page-1', 'OK', user, 352], [start + 10, 5, 'Cart page-0', 'Found', '', 183], [start + 15, 5, 'Cart page-1', 'OK', by, 169],
    [start + 20, 20, 'Cart page-2', 'OK', user, 169], [start + 100, pay, 'Pay', 'OK', user, 0]];
  const parts = { Buy: 1, 'Cart page': 1, 'Cart page-0': 2, 'Cart page-1': 2, 'Cart page-2': 1, Pay: 1 };
  /** The false failures of the suite on these rows, where LID counted `intervals` right. */
  const suite = (rows, intervals, ...args) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-nesting-'));
    try {
      fs.writeFileSync(path.join(dir, 'results.jtl'), 'timeStamp,elapsed,label,responseMessage,threadName,bytes,success\n' + rows.map(([at, ...r]) => [zero + at, ...r, true].join() + '\n').join(''));
      fs.writeFileSync(path.join(dir, 'jmeter-aggregate.json'), JSON.stringify({ steps: { pattern: '^(Cart|Pay)', labels: ['Cart page', 'Cart page-0', 'Cart page-1', 'Cart page-2', 'Pay'] } }));
      fs.writeFileSync(path.join(dir, 'sse.ndjson'), intervals.map((counts, i) => JSON.stringify({ ev: 'bucket', phase: 'live', t: zero + 2000 * (i + 2), ts: zero + 2000 * i, interval: 2000, overall: {}, cumulative: {},
        samplers: Object.fromEntries(Object.entries(counts).map(([label, samples]) => [label, { samples, errors: 0 }])) }) + '\n').join(''));
      const r = spawnSync(process.execPath, [path.join(__dirname, '../../scripts/suite/lid-suite.mjs'), dir, '--children', '^(Cart|Pay)', '--families', 'L2', '--out', dir, ...args], { encoding: 'utf8', env: { ...process.env, JMETER_HOME: '', LID_SUITE_CHILDREN: '' }, windowsHide: true });
      if (r.status === 2) return r.stderr.trim();
      const lines = fs.readFileSync(path.join(dir, 'results.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      return lines.filter((l) => l.checkId === 'LID-L2-032' || (l.checkId === 'LID-L2-017' && /slot/.test(l.where))).filter((l) => l.status !== 'pass').map((l) => `${l.where}: expected ${l.expected}, got ${l.actual}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  for (const [what, by] of [['one after the other', undefined], ['parallel downloads', 'ResDownload-Thread-3']]) {
    // Another user's row stands before the hop without a thread name.
    const rows = (engine) => { const r = cart(`${engine}u 1-1`, 500, 2900, by); r.splice(4, 0, home(`${engine}u 1-2`)); return r; };
    assert.deepStrictEqual(suite(rows(''), [{ Home: 1 }, parts]), [], what);
    // A distributed run: every row has its transaction's engine.
    assert.deepStrictEqual(suite(rows('127.0.0.1:1099-'), [{ Home: 1 }, parts], '--engines', '127.0.0.1:1099'), [], `${what}, distributed`);
    // Two users' rows in turn, and only the first one's step is slow.
    const quick = cart('u 1-2', 501, 100, by && 'ResDownload-Thread-4');
    assert.deepStrictEqual(suite(cart('u 1-1', 500, 2900, by).flatMap((r, i) => [r, quick[i]]), [parts, parts]), [], `${what}, two users`);
  }
  // The check still sees a hop that LID put in the interval it ended in itself.
  assert.strictEqual(suite(cart('u 1-1', 500, 2900).concat([home('u 1-2')]), [{ Home: 1, 'Cart page-0': 1 }, { ...parts, 'Cart page-0': 1 }]).length, 2);
});

test('a label that is a step of two transactions has the first one met in each thread', async () => {
  const { parentsOf, parentsByLabel } = await nesting;
  // LID keeps the first it meets. The file does not say which of two threads that was, but it does within a thread.
  const rows = rowsOf([['a', 'B', holds(1)], ['a', 'login'], ['a', 'A', holds(2)], ['a', 'login'], ['a', 'A'], ['b', 'C', holds(1)], ['b', 'login'], ['b', 'A', holds(1)], ['b', 'login']], ['A', 'B', 'C']);
  rows[4].top = false;   // a step with its transaction's own name: no parent to show
  parentsOf(rows).forEach((p, i) => { rows[i].nestParent = p; });
  assert.deepStrictEqual([...parentsByLabel(rows)].map(([l, p]) => [l, ...p]), [['login', 'B', 'C']]);
});
// made with love for performance testing
