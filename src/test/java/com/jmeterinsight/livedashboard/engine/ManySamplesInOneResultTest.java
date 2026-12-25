package com.jmeterinsight.livedashboard.engine;

import org.apache.jmeter.samplers.SampleResult;
import org.apache.jmeter.samplers.StatisticalSampleResult;
import org.apache.jmeter.visualizers.SamplingStatCalculator;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

/**
 * One result can stand for many samples. The remote engines of a distributed run send such
 * summaries when JMeter's sample sender is set to Statistical ({@code mode=Statistical}): the
 * samples of up to 100 results of one label, their times, bytes and errors added up. A JMS
 * Subscriber does it too, with the number of messages it read.
 *
 * <p>The reference is JMeter's own: every result given to the aggregator is given to
 * {@link SamplingStatCalculator}, the calculator behind the Aggregate Report, and the dashboard's
 * numbers must be that calculator's. The summaries are JMeter's own class, filled by its own
 * {@code add}, as its Statistical sender fills them.
 */
class ManySamplesInOneResultTest {

    private final AtomicLong clockMs = new AtomicLong(1_700_000_000_000L);
    private final long t0 = clockMs.get() + 1000;

    private final LiveAggregator agg =
            new LiveAggregator(2000, 60_000, 100, -1, -1, 500, new String[0], clockMs::get);
    private final SamplingStatCalculator jmeterTotal = new SamplingStatCalculator("TOTAL");
    private final Map<String, SamplingStatCalculator> jmeterRows = new java.util.TreeMap<>();

    /** A normal result, as a sampler makes it. */
    private static SampleResult sample(String label, long start, long elapsed, boolean ok) {
        SampleResult r = new SampleResult();
        r.setSampleLabel(label);
        r.setStampAndTime(start, elapsed);
        r.setSuccessful(ok);
        r.setResponseCode(ok ? "200" : "500");
        r.setResponseMessage(ok ? "OK" : "Internal Server Error");
        r.setBytes(1000L + elapsed);
        r.setSentBytes(200);
        r.setLatency(elapsed / 2);
        r.setConnectTime(elapsed / 10);
        return r;
    }

    /** What the Statistical sender of a remote engine sends for these results. */
    private static StatisticalSampleResult summaryOf(List<SampleResult> batch) {
        StatisticalSampleResult s = new StatisticalSampleResult(batch.get(0));
        batch.forEach(s::add);
        return s;
    }

    /** {@code times} one after the other, every {@code failEvery}th a failure (0: none). */
    private static StatisticalSampleResult summary(String label, long start, int failEvery, long... times) {
        List<SampleResult> batch = new ArrayList<>();
        long at = start;
        for (int i = 0; i < times.length; i++) {
            batch.add(sample(label, at, times[i], failEvery == 0 || (i + 1) % failEvery != 0));
            at += times[i];
        }
        return summaryOf(batch);
    }

    private void give(SampleResult r) {
        agg.addSample(r);
        jmeterTotal.addSample(r);
        jmeterRows.computeIfAbsent(r.getSampleLabel(), SamplingStatCalculator::new).addSample(r);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> map(Map<String, Object> m, String key) {
        assertNotNull(m.get(key), key + " missing");
        return (Map<String, Object>) m.get(key);
    }

    private static double num(Map<String, Object> m, String key) {
        assertNotNull(m.get(key), key + " missing");
        return ((Number) m.get(key)).doubleValue();
    }

    private void assertReadsAs(SamplingStatCalculator jmeter, Map<String, Object> ours, boolean total) {
        String who = jmeter.getLabel() + " ";
        assertEquals(jmeter.getCount(), num(ours, total ? "totalSamples" : "samples"), 0.0, who + "# Samples");
        assertEquals(jmeter.getErrorCount(), num(ours, total ? "totalErrors" : "errors"), 0.0, who + "errors");
        assertEquals(jmeter.getErrorPercentage() * 100, num(ours, total ? "overallErrorRate" : "errorRate"), 1e-9, who + "Error %");
        assertEquals(jmeter.getMean(), num(ours, "avgResponseTime"), 1e-9, who + "Average");
        assertEquals(jmeter.getMin().doubleValue(), num(ours, "minResponseTime"), 0.0, who + "Min");
        assertEquals(jmeter.getMax().doubleValue(), num(ours, "maxResponseTime"), 0.0, who + "Max");
        assertEquals(jmeter.getMedian().doubleValue(), num(ours, "p50"), 0.0, who + "Median");
        assertEquals(jmeter.getPercentPoint(90 / 100f).doubleValue(), num(ours, "p90"), 0.0, who + "90% Line");
        assertEquals(jmeter.getPercentPoint(95 / 100f).doubleValue(), num(ours, "p95"), 0.0, who + "95% Line");
        assertEquals(jmeter.getPercentPoint(99 / 100f).doubleValue(), num(ours, "p99"), 0.0, who + "99% Line");
        assertEquals(jmeter.getRate(), num(ours, total ? "overallThroughput" : "throughput"), 1e-9, who + "Throughput");
        assertEquals(jmeter.getKBPerSecond(), num(ours, "receivedKBs"), 1e-9, who + "Received KB/sec");
        assertEquals(jmeter.getSentKBPerSecond(), num(ours, "sentKBs"), 1e-9, who + "Sent KB/sec");
    }

    private void assertTheRunReadsAsInTheAggregateReport() {
        Map<String, Object> payload = agg.buildCatchupPayload("t");
        assertReadsAs(jmeterTotal, map(payload, "cumulativeStats"), true);
        jmeterRows.forEach((label, row) -> assertReadsAs(row, map(map(payload, "samplerStats"), label), false));
    }

    private void aStatisticalRun() {
        // Several threads fill one summary, so its times add up to more than the span it covers
        List<SampleResult> threads = new ArrayList<>();
        for (int i = 0; i < 100; i++) {
            threads.add(sample("GET /catalog", t0 + i * 20L, 90 + i % 7 * 31, i % 14 != 13));
        }
        give(summaryOf(threads));                                                   // 100 samples, 7 errors
        give(summary("GET /catalog", t0 + 2100, 3, 101, 55, 230, 41, 87, 502, 60)); // 7 samples, 2 errors; 1,076 / 7 is no whole number
        give(summary("POST /orders", t0 + 400, 0, 604, 550, 580));
        give(summary("POST /orders", t0 + 2600, 1, 30));                            // a summary of one, failed
    }

    @Test
    void theTotalsAndTheRowsOfAStatisticalRunAreTheAggregateReports() {
        aStatisticalRun();
        assertEquals(111, jmeterTotal.getCount(), "the run as planned above");
        assertEquals(10, jmeterTotal.getErrorCount());
        assertTheRunReadsAsInTheAggregateReport();
    }

    @Test
    void summariesAndNormalResultsMix() {
        give(sample("GET /catalog", t0, 640, true));
        aStatisticalRun();
        give(sample("GET /catalog", t0 + 5000, 12, false));
        assertTheRunReadsAsInTheAggregateReport();
    }

    @Test
    void theSlotOfASummaryCountsItsSamples() {
        StatisticalSampleResult s = summary("GET /catalog", t0, 3, 101, 55, 230, 41, 87, 502, 60);
        clockMs.set(s.getEndTime());
        agg.addSample(s);
        Map<String, Object> msg = agg.flushCurrentBucket();
        for (Map<String, Object> slot : List.of(map(msg, "overall"), map(map(msg, "samplers"), "GET /catalog"))) {
            assertEquals(7.0, num(slot, "samples"), 0.0);
            assertEquals(3.5, num(slot, "throughput"), 1e-9, "7 samples in a slot of 2 s");
            assertEquals(200.0 / 7, num(slot, "errorRate"), 1e-4, "2 errors of 7");
            assertEquals(1076.0 / 7, num(slot, "avgResponseTime"), 1e-4);   // a closed slot keeps floats
            assertEquals(153.0, num(slot, "p95"), 0.0, "1,076 / 7 in whole ms, as JMeter's calculator divides");
            assertEquals((50 + 27 + 115 + 20 + 43 + 251 + 30) / 7.0, num(slot, "avgLatency"), 1e-4);
            assertEquals((10 + 5 + 23 + 4 + 8 + 50 + 6) / 7.0, num(slot, "avgConnectTime"), 1e-4);
        }
        agg.testEnded();
        List<?> minutes = (List<?>) agg.buildCatchupPayload("t").get("overviewBuckets");
        @SuppressWarnings("unchecked")
        Map<String, Object> minute = map((Map<String, Object>) minutes.get(0), "overall");
        assertEquals(7.0, num(minute, "samples"), 0.0, "and so does its minute");
    }

    @Test
    void theErrorsOfASummaryAreAllCountedAndListedOnce() {
        agg.addSample(summary("GET /catalog", t0, 3, 101, 55, 230, 41, 87, 502, 60));
        Map<String, Object> payload = agg.buildCatchupPayload("t");
        assertEquals(2L, map(map(payload, "errorSummary"), "bySampler").get("GET /catalog"));
        assertEquals(2L, map(map(payload, "errorSummary"), "byCode").values().stream().mapToLong(v -> (Long) v).sum(),
                "the errors by type add up to them too");
        assertEquals(1, ((List<?>) payload.get("recentErrors")).size(),
                "one row: the summary says how many failed, not which or why");
    }

    /** Its errors are frustrated and the others are judged by the time JMeter gives each of them. */
    @Test
    void theApdexScoresEverySampleOfASummary() {
        agg.addSample(summary("fast", t0, 5, 400, 420, 380, 410, 390));             // 400 ms each: 4 satisfied, 1 failed
        agg.addSample(summary("slow", t0, 0, 900, 1100, 1000));                     // 1,000 ms each: 3 tolerating
        assertEquals((4 + 3 / 2.0) / 8, num(map(agg.buildCatchupPayload("t"), "cumulativeStats"), "apdex"), 1e-12);
    }

    /**
     * A JMS Subscriber that got no message returns a failure of 0 samples. JMeter's calculator counts
     * its error and no sample, and the run must still reach the page.
     */
    @Test
    void aFailureOfNoSamplesCountsAsAnErrorAndNoSample() {
        SampleResult nothingRead = sample("Subscribe", t0, 2000, false);
        nothingRead.setSampleCount(0);
        jmeterTotal.addSample(nothingRead);
        agg.addSample(nothingRead);
        clockMs.set(t0 + 2000);
        assertNotNull(agg.flushCurrentBucket(), "an update goes out");
        Map<String, Object> total = map(agg.buildCatchupPayload("t"), "cumulativeStats");
        assertEquals(jmeterTotal.getCount(), num(total, "totalSamples"), 0.0);
        assertEquals(jmeterTotal.getErrorCount(), num(total, "totalErrors"), 0.0);
        assertEquals(jmeterTotal.getErrorPercentage(), num(total, "overallErrorRate"), 0.0);
    }

    /** A subscriber that read messages: the messages are the samples, and share its time. */
    @Test
    void aResultOfSeveralMessagesCountsEachOfThem() {
        SampleResult read = sample("Subscribe", t0, 1000, true);
        read.setSampleCount(8);
        give(read);
        give(sample("Subscribe", t0 + 1000, 300, true));
        assertEquals(9, jmeterTotal.getCount());
        assertTheRunReadsAsInTheAggregateReport();
    }
}
