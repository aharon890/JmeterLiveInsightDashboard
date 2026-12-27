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

test("the suite places a hop without a thread name by its transaction's end, as LID does", () => {
  // A slow step follows the page: the transaction ends one interval of 2 s after the page's parts. Another thread's row
  // stands before the hop. LID puts every row of a transaction in the interval the transaction ends in.
  const start = 1798000000000, message = `"${holds(2)}"`;
  const rows = (user) => [[100, 50, 'Home', 'OK', `${user}1`, 0], [500, 3000, 'Buy', message, `${user}1`, 754], [500, 40, 'Cart page', 'OK', `${user}1`, 754], [500, 10, 'Cart page-0', 'OK', `${user}1`, 233],
    [510, 10, 'Cart page-1', 'OK', `${user}1`, 352], [510, 9, 'Home', 'OK', `${user}2`, 0], [510, 5, 'Cart page-0', 'Found', '', 183], [515, 5, 'Cart page-1', 'OK', `${user}1`, 169],
    [520, 20, 'Cart page-2', 'OK', `${user}1`, 169], [600, 2900, 'Pay', 'OK', `${user}1`, 0]];
  const intervals = [{ Home: 2 }, { Buy: 1, 'Cart page': 1, 'Cart page-0': 2, 'Cart page-1': 2, 'Cart page-2': 1, Pay: 1 }];
  const suite = (user, ...args) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-nesting-'));
    try {
      fs.writeFileSync(path.join(dir, 'results.jtl'), 'timeStamp,elapsed,label,responseMessage,threadName,bytes,success\n' + rows(user).map(([at, ...r]) => [start + at, ...r, true].join() + '\n').join(''));
      fs.writeFileSync(path.join(dir, 'jmeter-aggregate.json'), JSON.stringify({ steps: { pattern: '^(Cart|Pay)', labels: ['Cart page', 'Cart page-0', 'Cart page-1', 'Cart page-2', 'Pay'] } }));
      fs.writeFileSync(path.join(dir, 'sse.ndjson'), intervals.map((counts, i) => JSON.stringify({ ev: 'bucket', phase: 'live', t: start + 2000 * (i + 2), ts: start + 2000 * i, interval: 2000, overall: {}, cumulative: {},
        samplers: Object.fromEntries(Object.entries(counts).map(([label, samples]) => [label, { samples, errors: 0 }])) }) + '\n').join(''));
      const r = spawnSync(process.execPath, [path.join(__dirname, '../../scripts/suite/lid-suite.mjs'), dir, '--children', '^(Cart|Pay)', '--families', 'L2', '--out', dir, ...args], { encoding: 'utf8', env: { ...process.env, JMETER_HOME: '', LID_SUITE_CHILDREN: '' }, windowsHide: true });
      if (r.status === 2) return r.stderr.trim();
      const lines = fs.readFileSync(path.join(dir, 'results.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
      return lines.filter((l) => l.checkId === 'LID-L2-032' || (l.checkId === 'LID-L2-017' && /slot/.test(l.where))).filter((l) => l.status !== 'pass').map((l) => `${l.where}: expected ${l.expected}, got ${l.actual}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  assert.deepStrictEqual(suite('Users 1-'), []);
  // A distributed run: the hop has its transaction's engine too.
  assert.deepStrictEqual(suite('127.0.0.1:1099-Users 1-', '--engines', '127.0.0.1:1099'), []);
});

test('a label that is a step of two transactions has both, the first met first', async () => {
  const { parentsOf, parentsByLabel } = await nesting;
  const rows = rowsOf([['a', 'B', holds(1)], ['a', 'login'], ['a', 'A', holds(2)], ['a', 'login'], ['a', 'A']], ['A', 'B']);
  rows[4].top = false;   // a step with its transaction's own name: no parent to show
  parentsOf(rows).forEach((p, i) => { rows[i].nestParent = p; });
  assert.deepStrictEqual([...parentsByLabel(rows)].map(([l, p]) => [l, ...p]), [['login', 'B', 'A']]);
});
// made with love for performance testing
