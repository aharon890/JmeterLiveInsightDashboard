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
 * samples of up to 100 results of one label, their times, bytes and errors added up.
 *
 * <p>Only such a summary counts as many. A JMS Subscriber's result carries a sample count too, the
 * messages it read, and stays the one sample that its row in the results file is.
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

    private final LiveAggregator withSla =
            new LiveAggregator(2000, 60_000, 100, 500, 5, 500, new String[0], clockMs::get);

    /** What a JMS Subscriber makes of a read: its sample count is the number of messages it got. */
    private static SampleResult read(long start, long elapsed, int messages, int expected) {
        SampleResult r = sample("Subscribe", start, elapsed, messages == expected);
        r.setResponseCode(messages == expected ? "200" : "404");
        r.setResponseMessage(messages + " message(s) received successfully of " + expected + " expected");
        r.setSampleCount(messages);
        return r;
    }

    /** {@code n} failures, no success, 1,990 ms each: every number that judges the run must say so. */
    private void assertAllFailed(int n) {
        Map<String, Object> payload = withSla.buildCatchupPayload("t");
        Map<String, Object> total = map(payload, "cumulativeStats");
        assertEquals(n, num(total, "totalSamples"), 0.0);
        assertEquals(n, num(total, "totalErrors"), 0.0);
        assertEquals(100.0, num(total, "overallErrorRate"), 0.0);
        assertEquals(0.0, num(total, "apdex"), 0.0);
        assertEquals(1990.0, num(total, "p95"), 0.0);
        Map<String, Object> row = map(map(payload, "samplerStats"), "Subscribe");
        assertEquals(n, num(row, "samples"), 0.0);
        assertEquals(100.0, num(row, "errorRate"), 0.0);
        assertEquals(1990.0, num(row, "avgResponseTime"), 0.0);
        assertEquals(Map.of("p95", "FAIL", "errorRate", "FAIL"), map(map(payload, "slaStatus"), "Subscribe"));
    }

    private static void assertSlotAllFailed(int n, Map<String, Object> slot) {
        assertEquals(n, num(slot, "samples"), 0.0);
        assertEquals(n, num(slot, "errors"), 0.0);
        assertEquals(100.0, num(slot, "errorRate"), 0.0);
        assertEquals(1990.0, num(slot, "avgResponseTime"), 0.0);
        assertEquals(1990.0, num(slot, "p95"), 0.0);
        assertEquals(n / 2.0, num(slot, "throughput"), 0.0);
    }

    /**
     * A JMS Subscriber that got no message returns a failure with a sample count of 0. Taken by that
     * count, twelve such reads were no samples and no error rate, and their SLA read PASS.
     */
    @Test
    void aSubscriberThatGotNoMessageIsAFailedSample() {
        for (int i = 0; i < 12; i++) withSla.addSample(read(t0 + i * 2000L, 1990, 0, 1));
        clockMs.set(read(t0, 1990, 0, 1).getEndTime());   // closes the slot of the first read only
        Map<String, Object> update = withSla.flushCurrentBucket();
        assertSlotAllFailed(1, map(update, "overall"));
        assertSlotAllFailed(1, map(map(update, "samplers"), "Subscribe"));
        assertAllFailed(12);
    }

    /** As its row in the results file, and so JMeter's HTML report, has it: one read, its own time. */
    @Test
    void aSubscriberThatReadManyMessagesIsOneSample() {
        for (int i = 0; i < 5; i++) agg.addSample(read(t0 + i * 4000L, 4000, 8, 8));
        Map<String, Object> total = map(agg.buildCatchupPayload("t"), "cumulativeStats");
        assertEquals(5.0, num(total, "totalSamples"), 0.0);
        assertEquals(4000.0, num(total, "p95"), 0.0);
        assertEquals(4000.0, num(total, "avgResponseTime"), 0.0);
        assertEquals(0.0, num(total, "apdex"), 0.0, "4 s is past the tolerated threshold");
    }

    /**
     * The Statistical sender adds up the sample counts of what it is given, so its summary of reads
     * that got no message is one of 0 samples and 3 errors. JMeter shows it so, with an error rate
     * of 0; a run in which everything failed must not read as passed.
     */
    @Test
    void aSummaryOfFailuresHasAtLeastAsManySamples() {
        StatisticalSampleResult summary = summaryOf(List.of(read(t0, 1990, 0, 1), read(t0, 1990, 0, 1), read(t0, 1990, 0, 1)));
        assertEquals(0, summary.getSampleCount(), "what JMeter makes of them");
        assertEquals(3, summary.getErrorCount());
        withSla.addSample(summary);
        clockMs.set(summary.getEndTime());
        assertSlotAllFailed(3, map(withSla.flushCurrentBucket(), "overall"));
        assertAllFailed(3);
    }
}
