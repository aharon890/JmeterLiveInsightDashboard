// The rates of a run in JMeter's Statistical sample sender mode, for distributed-runs.mjs.
//
// The results file gives a Statistical summary one time, its end, and the summed time of its samples: read back from
// it, JMeter's calculator takes that sum for the length of the run. The Aggregate Report of the run itself gets every
// summary with its first start and last end, and so does the dashboard. Those are the engines' own samples' (JMeter's
// StatisticalSampleResult.add), so the rates become JMeter's rule over them: samples by the time from the first start
// to the last end (SamplingStatCalculator.getRate).
//
// agg: jmeter-aggregate.json (scripts/perf/jmeter-aggregate.groovy), changed in place and returned. rows: the engines' own
// samples, each { label, ts, end }.
const most = (xs) => xs.reduce((m, x) => (x > m ? x : m), -Infinity);
export function withSummaryRates(agg, rows) {
  const put = (row, mine) => {
    const rate = row.samples / ((most(mine.map((r) => r.end)) + most(mine.map((r) => -r.ts))) / 1000);
    for (const f of ['receivedKBs', 'sentKBs']) row[f] *= rate / row.throughput;
    row.throughput = rate;
  };
  // The calculator's views each have a total; "steps", which it writes beside them, has none.
  for (const v of Object.values(agg).filter((x) => x.total)) {
    put(v.total, rows);
    for (const [l, row] of Object.entries(v.samplers)) put(row, rows.filter((r) => r.label === l));
  }
  return agg;
}
// made with love for performance testing
