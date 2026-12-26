/**
 * Which sample holds each sub-result of a results file (scripts/suite/nesting.mjs), as JMeter's own results tree shows it.
 *
 * The LID suite holds the page's "(child of ...)" and the hierarchy LID sends to this. It once took every sub-result's
 * top-level transaction for its parent, and so failed a page that was right about each row two levels deep (F-330).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const run = require('./data/nested-transactions-run.json');

const nesting = import('../../scripts/suite/nesting.mjs');

/** Rows from [thread, label, message]; a label in `top` is a top-level row. */
const rowsOf = (list, top) => list.map(([thread, label, message]) => ({ thread, label, message: message || '', top: top.includes(label) }));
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
  // The same name with sub-results of its own: 0 and 1 are JMeter's, 5 is the tester's.
  rows = rowsOf([['a', 'T', holds(3)], ['a', 'Inner', holds(2)], ['a', 'Page'], ['a', 'Page-0'], ['a', 'Page-1'], ['a', 'Page-1-0'], ['a', 'Page-5'], ['a', 'Step'], ['a', 'next']], ['T', 'next']);
  assert.deepStrictEqual(parentsOf(rows), [null, 'T', 'Inner', 'Page', 'Page', 'Page-1', 'Inner', 'T', null]);
});

test("a row the file does not place goes to its group's top-level row, or to none", async () => {
  const { parentsOf } = await nesting;
  const rows = rowsOf([['a', 'early'], ['a', 'T'], ['a', 'Inner'], ['a', 'x']], ['T']);
  assert.deepStrictEqual(parentsOf(rows), [null, null, 'T', 'T']);
});

test('a label that is a step of two transactions has both, the first met first', async () => {
  const { parentsOf, parentsByLabel } = await nesting;
  const rows = rowsOf([['a', 'B', holds(1)], ['a', 'login'], ['a', 'A', holds(2)], ['a', 'login'], ['a', 'A']], ['A', 'B']);
  rows[4].top = false;   // a step with its transaction's own name: no parent to show
  parentsOf(rows).forEach((p, i) => { rows[i].nestParent = p; });
  assert.deepStrictEqual([...parentsByLabel(rows)].map(([l, p]) => [l, ...p]), [['login', 'B', 'A']]);
});
// made with love for performance testing
