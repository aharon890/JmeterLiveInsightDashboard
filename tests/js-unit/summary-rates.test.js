/**
 * The rates the LID suite works out for a distributed run in JMeter's Statistical mode (scripts/suite/summary-rates.mjs).
 *
 * jmeter-aggregate.json holds the calculator's views and, beside them, the steps it left out. Those were once taken for a
 * view too, and the release check's distributed runs stopped with an error.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const module_ = import('../../scripts/suite/summary-rates.mjs');

const row = (samples, throughput) => ({ samples, throughput, receivedKBs: 10, sentKBs: 2 });
const view = () => ({ total: row(30, 5), samplers: { a: row(20, 4), b: row(10, 1) } });
// The engines' own samples: a runs from 1000 to 5000 ms, b from 2000 to 11000, all of them from 1000 to 11000.
const ROWS = [{ label: 'a', ts: 1000, end: 1200 }, { label: 'a', ts: 4000, end: 5000 }, { label: 'b', ts: 2000, end: 2100 }, { label: 'b', ts: 10500, end: 11000 }];

test("every view gets JMeter's rate over the engines' own samples, and the steps stay as they are", async () => {
  const { withSummaryRates } = await module_;
  const steps = { pattern: '^TX .* step ', labels: ['TX pay step 1'] };
  const got = withSummaryRates({ file: view(), live: view(), plan: view(), steps: { ...steps } }, ROWS);
  assert.deepStrictEqual(Object.keys(got), ['file', 'live', 'plan', 'steps']);
  assert.deepStrictEqual(got.steps, steps);
  for (const v of [got.file, got.live, got.plan]) {
    assert.deepStrictEqual([v.total.throughput, v.samplers.a.throughput, v.samplers.b.throughput], [3, 5, 10 / 9]);
    assert.deepStrictEqual([v.total.receivedKBs, v.total.sentKBs], [6, 1.2]);   // at 3 a second in place of 5
  }
});

test('a file made before the calculator wrote the steps', async () => {
  const { withSummaryRates } = await module_;
  assert.strictEqual(withSummaryRates({ file: view(), live: view() }, ROWS).live.total.throughput, 3);
});
// made with love for performance testing
