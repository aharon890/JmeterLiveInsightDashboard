/**
 * What the LID suite lets a live update's sums be (scripts/suite/count-bounds.mjs), for the samples the update says it holds.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const bounds = import('../../scripts/suite/count-bounds.mjs');
const samples = (from, ...latencies) => latencies.map((latency, j) => ({ i: from + j, latency }));

// Three samples whose slot had closed, and three more that had ended by the moment the update was built.
const CLOSED = samples(0, 10, 20, 30);
const ENDED = [...CLOSED, ...samples(3, 5, 7, 100)];
const between = (b) => [b.lo, b.hi];

test('a sum over n samples: the closed ones, and as many more as n says of those that may have arrived', async () => {
  const { countBounds } = await bounds;
  assert.deepStrictEqual(between(countBounds(CLOSED, ENDED, 3, 'latency')), [60, 60]);
  assert.deepStrictEqual(between(countBounds(CLOSED, ENDED, 4, 'latency')), [65, 160]);
  assert.deepStrictEqual(between(countBounds(CLOSED, ENDED, 6, 'latency')), [172, 172]);
  assert.strictEqual(countBounds(CLOSED, ENDED, 2, 'latency'), null);
  assert.strictEqual(countBounds(CLOSED, ENDED, 7, 'latency'), null);
});

test("a row's sum may hold the one sample that ended while the row was read, no second one, and none too few", async () => {
  const { rowBounds } = await bounds;
  assert.deepStrictEqual(between(rowBounds(CLOSED, ENDED, 3, 'latency')), [60, 160], 'the largest of the three, once');
  assert.deepStrictEqual(between(rowBounds(CLOSED, ENDED, 4, 'latency')), [65, 167]);
  assert.deepStrictEqual(between(rowBounds(CLOSED, ENDED, 6, 'latency')), [172, 172], 'nothing else had ended');
  assert.deepStrictEqual(between(rowBounds(CLOSED, CLOSED, 3, 'latency')), [60, 60]);
  assert.strictEqual(rowBounds(CLOSED, ENDED, 2, 'latency'), null, 'a count outside its bounds has none');
});

// The update of 27 December that showed it: 55 samples, 827 ms of latency, and the 56th, of 16 ms, already in the sum.
test('the recorded row: 843 ms over a count of 55', async () => {
  const { countBounds, rowBounds } = await bounds;
  const closed = samples(0, ...Array(53).fill(15)), ended = [...closed, ...samples(53, 16, 16, 16)];
  assert.ok(843 > countBounds(closed, ended, 55, 'latency').hi);
  assert.strictEqual(rowBounds(closed, ended, 55, 'latency').hi, 843);
});
// made with love for performance testing
