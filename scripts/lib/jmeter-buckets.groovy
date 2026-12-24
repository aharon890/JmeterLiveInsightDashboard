// D15 of the Docker gate: JMeter's numbers for every clock period, the reference for the
// Timeline's grouped points (scripts/lib/chart-vs-jmeter.mjs compares them); and the reference
// for every series of the six charts in the LID suite's family L3 (scripts/suite/l3-charts.mjs).
//
//   java -cp "$JMETER_HOME/lib/*:$JMETER_HOME/lib/ext/*" groovy.ui.GroovyMain \
//        jmeter-buckets.groovy results.jtl <child-label-regex> <span-ms>[,<span-ms>...]
//
// A period is what JMeter's own over-time graphs plot: the samples whose END time falls in
// [kG, (k+1)G) on the epoch clock (TimeStampKeysSelector: time - time % granularity). The end
// is the sample's real end, as the dashboard takes it live (SampleResult.getEndTime): with the
// default sampleresult.timestamp.start=true the JTL holds the start, and a Transaction
// Controller that excludes timers reports them as idle time, so the end is start + elapsed +
// idle. (JMeter's HTML report rebuilds it as start + elapsed and so places such a transaction
// earlier by its timers: 600 ms for the smoke plan's checkout.) Each
// period's numbers come from JMeter's own calculator (SamplingStatCalculator, the class
// behind the Aggregate Report), fed that period's samples, not from a re-implementation.
// Rows are every label in the JTL; TOTAL is JMeter's live view, top-level samples only (the
// child regex names the sub-result labels), which is what the dashboard's TOTAL counts.
//
// Output: {"<span>": {"TOTAL": {"<k>": {...}}, "<label>": {"<k>": {...}}}}, for each period that
// has samples:
//   samples, errors, errorPct, mean, min, max, p50, p90, p95, p99   JMeter's calculator; the
//        percentiles exactly as the Aggregate Report's columns compute them (p50 its Median)
//   bytes, sentBytes        the period's received and sent bytes (JTL columns bytes, sentBytes),
//                           summed: JMeter's Bytes Throughput Over Time divides them by the period
//   latency, connect        the period's mean Latency and Connect (JMeter's Latencies Over Time and
//                           Connect Time Over Time: a mean per period)
//   threads, threadSamples  the mean of allThreads over the period's samples that carry one (> 0),
//                           and how many did: the mean active threads per interval, as JMeter's
//                           Active Threads Over Time computes it (per thread group there; the
//                           total here, as the dashboard draws it)
import groovy.json.JsonOutput
import org.apache.jmeter.reporters.ResultCollector
import org.apache.jmeter.samplers.SampleResult
import org.apache.jmeter.save.CSVSaveService
import org.apache.jmeter.util.JMeterUtils
import org.apache.jmeter.visualizers.SamplingStatCalculator
import org.apache.jmeter.visualizers.Visualizer

def home = System.getenv('JMETER_HOME') ?: '/opt/apache-jmeter-5.6.3'
JMeterUtils.setJMeterHome(home)
JMeterUtils.loadJMeterProperties(home + '/bin/jmeter.properties')
JMeterUtils.initLocale()

if (args.length != 3) { System.err.println('usage: jmeter-buckets.groovy <jtl> <child-regex> <span-ms>[,...]'); System.exit(2) }
def child = args[1] ? java.util.regex.Pattern.compile(args[1]) : null
def spans = args[2].split(',').collect { it.trim() as long }

// span -> row -> period start -> calculator, and the sums JMeter's calculator keeps no field for
def periods = spans.collectEntries { [it, new TreeMap<String, TreeMap<Long, SamplingStatCalculator>>()] }
def sums = spans.collectEntries { [it, [:]] }
def startStamps = JMeterUtils.getPropDefault('sampleresult.timestamp.start', false)
def endOf = { SampleResult r -> startStamps ? r.startTime + r.time + r.idleTime : r.endTime }
def add = { long span, String row, SampleResult r ->
    long k = Math.floorDiv(endOf(r), span) * span
    periods[span].computeIfAbsent(row) { new TreeMap<Long, SamplingStatCalculator>() }
            .computeIfAbsent(k) { new SamplingStatCalculator(row) }.addSample(r)
    def s = sums[span].computeIfAbsent(row + '\u0000' + k) { [bytes: 0L, sentBytes: 0L, latency: 0L, connect: 0L, n: 0L, threads: 0L, threadSamples: 0L] }
    s.bytes += r.bytesAsLong; s.sentBytes += r.sentBytes; s.latency += r.latency; s.connect += r.connectTime; s.n++
    if (r.allThreads > 0) { s.threads += r.allThreads; s.threadSamples++ }
}
def vis = [add: { SampleResult r ->
               spans.each { long span ->
                   add(span, r.sampleLabel, r)
                   if (child == null || !child.matcher(r.sampleLabel).find()) add(span, 'TOTAL', r)
               }
           },
           isStats: { -> true }] as Visualizer
CSVSaveService.processSamples(args[0], vis, new ResultCollector())

// The percentiles exactly as the Aggregate Report's columns compute them (see
// jmeter-aggregate.groovy for why 90, 95 and 99 are the float-widened values); its Median is
// the 50th percentile.
def pf = { String key, String dflt -> ((Float.parseFloat(JMeterUtils.getPropDefault(key, dflt)) / 100f) as float).doubleValue() } // not 'as double': see jmeter-aggregate.groovy
def (q1, q2, q3) = [pf('aggregate_rpt_pct1', '90'), pf('aggregate_rpt_pct2', '95'), pf('aggregate_rpt_pct3', '99')]
def stats = { long span, String row, long k, SamplingStatCalculator c ->
    def s = sums[span][row + '\u0000' + k]
    [samples: c.count, errors: c.errorCount, errorPct: c.errorPercentage * 100, mean: c.mean,
     min: c.min.doubleValue(), max: c.max.doubleValue(),
     p50: c.getPercentPoint(0.5d).doubleValue(), p90: c.getPercentPoint(q1).doubleValue(),
     p95: c.getPercentPoint(q2).doubleValue(), p99: c.getPercentPoint(q3).doubleValue(),
     bytes: s.bytes, sentBytes: s.sentBytes, latency: s.n ? s.latency / (double) s.n : 0d,
     connect: s.n ? s.connect / (double) s.n : 0d,
     threads: s.threadSamples ? s.threads / (double) s.threadSamples : null, threadSamples: s.threadSamples]
}
println JsonOutput.toJson(periods.collectEntries { span, rows ->
    [String.valueOf(span), rows.collectEntries { row, ks -> [row, ks.collectEntries { k, c -> [String.valueOf(k), stats(span, row, k, c)] }] }]
})
// made with love for performance testing
