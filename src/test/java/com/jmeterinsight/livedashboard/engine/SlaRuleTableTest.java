package com.jmeterinsight.livedashboard.engine;

import org.apache.jmeter.samplers.SampleResult;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;

/**
 * The SLA verdict as a table of value and threshold pairs, both edges included (the test system's
 * M-LID-CALCULATIONS-03, map rows LID-C-023 and LID-R-015).
 *
 * <p>The written rule (docs/FEATURES.md "SLA Evaluation", docs/Tutorial/04-Samplers-Tab.md): FAIL
 * when the metric exceeds the threshold, WARN between 80 % and 100 % of it, PASS under 80 %.
 * Exactly the threshold is WARN ("exceeds" is strict). Exactly 80 % is PASS: the docs leave that
 * point open, LiveAggregator reads it as PASS ({@code > 0.8 x T} warns), and the test system took
 * that reading as its working answer (candidate C-0094, facet a). The expected verdict of every row
 * is worked out here in exact decimals (BigDecimal), never in doubles, so the table cannot share a
 * rounding with the code it checks.
 *
 * <p>Each row is a sampler with a known P95 or a known error %, fed through the aggregator as real
 * SampleResults; the verdict is read from the newest message of a flush, where the server sends it.
 */
class SlaRuleTableTest {

    private static final String[] NO_HIDE = new String[0];
    private static final String LABEL = "row";

    // --- the rule, in exact decimals -----------------------------------------------------------

    /** FAIL above T, WARN above 80 % of T, PASS otherwise; value and T as exact decimals. */
    private static String rule(BigDecimal value, BigDecimal t) {
        if (value.compareTo(t) > 0) return "FAIL";
        if (value.multiply(BigDecimal.TEN).compareTo(t.multiply(BigDecimal.valueOf(8))) > 0) return "WARN";
        return "PASS";
    }

    /** The rule for errors of samples against T %: errors x 100 / samples, compared without division. */
    private static String errorRule(int errors, int samples, BigDecimal t) {
        BigDecimal scaled = BigDecimal.valueOf(errors).multiply(BigDecimal.valueOf(100));   // = rate x samples
        BigDecimal tn = t.multiply(BigDecimal.valueOf(samples));
        if (scaled.compareTo(tn) > 0) return "FAIL";
        if (scaled.multiply(BigDecimal.TEN).compareTo(tn.multiply(BigDecimal.valueOf(8))) > 0) return "WARN";
        return "PASS";
    }

    // --- feeding the aggregator ----------------------------------------------------------------

    private static SampleResult sample(long elapsed, boolean success) {
        SampleResult r = new SampleResult();
        r.setSampleLabel(LABEL);
        r.setStampAndTime(1_700_000_000_000L, elapsed);
        r.setSuccessful(success);
        r.setResponseCode(success ? "200" : "500");
        r.setResponseMessage(success ? "OK" : "Error");
        r.setAllThreads(1);
        return r;
    }

    private static LiveAggregator aggregator(double p95, double errorRate) {
        long[] clock = {1_700_000_001_000L};
        return new LiveAggregator(2000, 60000, 100, p95, errorRate, 500, NO_HIDE, () -> clock[0]);
    }

    /** The verdicts a new tab gets (the catch-up's tail); no slot has to close. */
    @SuppressWarnings("unchecked")
    private static Map<String, String> catchupVerdicts(LiveAggregator agg) {
        Map<String, Map<String, String>> sla =
                (Map<String, Map<String, String>>) agg.buildCatchupPayload("t").get("slaStatus");
        assertNotNull(sla, "the catch-up carries slaStatus");
        return sla.get(LABEL);
    }

    /** The verdicts of the newest message of a flush, which must be the catch-up's too. Once per
     *  aggregator: the slot is closed after it. */
    @SuppressWarnings("unchecked")
    private static Map<String, String> verdicts(LiveAggregator agg) {
        Map<String, String> fromCatchup = catchupVerdicts(agg);
        Map<String, Object> msg = agg.flushCurrentBucket();
        assertNotNull(msg, "a flush with samples sends a message");
        Map<String, Map<String, String>> sla = (Map<String, Map<String, String>>) msg.get("slaStatus");
        assertNotNull(sla, "the newest message of a flush carries slaStatus");
        assertEquals(fromCatchup, sla.get(LABEL), "the update and the catch-up give one verdict");
        return sla.get(LABEL);
    }

    /** A sampler whose P95 is exactly {@code value}: 20 samples, 19 at the value and one slower,
     *  so the P95 (JMeter's 19th of 20) is not the maximum. */
    private static String p95Verdict(String threshold, long value) {
        LiveAggregator agg = aggregator(Double.parseDouble(threshold), 0);
        for (int i = 0; i < 19; i++) agg.addSample(sample(value, true));
        agg.addSample(sample(value + 5000, true));
        Map<String, String> v = verdicts(agg);
        assertNotNull(v, "a sampler with a P95 threshold has a verdict");
        assertNull(v.get("errorRate"), "no error-rate verdict without its threshold");
        return v.get("p95");
    }

    /** A sampler with exactly {@code errors} failures in {@code samples}, the failures spread out. */
    private static String errorVerdict(String threshold, int errors, int samples) {
        LiveAggregator agg = aggregator(0, Double.parseDouble(threshold));
        SampleResult ok = sample(50, true);
        SampleResult bad = sample(50, false);
        int placed = 0;
        for (int i = 0; i < samples; i++) {
            boolean fail = (long) (i + 1) * errors / samples > placed;
            if (fail) placed++;
            agg.addSample(fail ? bad : ok);
        }
        assertEquals(errors, placed);
        Map<String, String> v = verdicts(agg);
        assertNotNull(v, "a sampler with an error-rate threshold has a verdict");
        assertNull(v.get("p95"), "no P95 verdict without its threshold");
        return v.get("errorRate");
    }

    // --- the tables ------------------------------------------------------------------------------

    /** P95 threshold (ms, as typed) and the P95 values around both edges. */
    private static final Object[][] P95_TABLE = {
            {"250", new long[]{0, 199, 200, 201, 225, 249, 250, 251, 900}},          // 200 = 80 %
            {"1000", new long[]{799, 800, 801, 999, 1000, 1001}},                   // 800 = 80 %
            {"1", new long[]{0, 1, 2}},                                             // 0.8 is no integer
            {"5", new long[]{3, 4, 5, 6}},                                          // 4 = 80 %
            {"262.5", new long[]{209, 210, 211, 262, 263}},                         // 210 = 80 %
            {"10000", new long[]{7999, 8000, 8001, 9999, 10000}},                   // the exact range ends at 10 s
    };

    /** Error-rate threshold (%, as typed) and errors-of-samples pairs around both edges. */
    private static final Object[][] ERROR_TABLE = {
            {"5", new int[][]{{0, 100}, {3, 100}, {4, 100}, {41, 1000}, {9, 200}, {49, 1000}, {5, 100}, {51, 1000}, {6, 100}, {100, 100}}},
            {"10", new int[][]{{7, 100}, {8, 100}, {9, 100}, {10, 100}, {11, 100}, {1, 1}}},
            {"2.5", new int[][]{{2, 100}, {1, 40}, {3, 100}}},                     // 2 % = 80 %, 1 of 40 = 2.5 %
            {"1", new int[][]{{0, 1000}, {8, 1000}, {9, 1000}, {10, 1000}, {11, 1000}}},
            {"50", new int[][]{{2, 5}, {1, 2}, {3, 5}}},                          // 40 % = 80 %, 50 %, 60 %
            {"100", new int[][]{{4, 5}, {99, 100}, {1, 1}}},                      // nothing can exceed 100 %
            {"0.5", new int[][]{{2, 500}, {1, 200}, {3, 500}}},                   // 0.4 % = 80 %, 0.5 %, 0.6 %
    };

    @TestFactory
    Stream<DynamicTest> p95VerdictsFollowTheWrittenRule() {
        List<DynamicTest> tests = new ArrayList<>();
        for (Object[] row : P95_TABLE) {
            String t = (String) row[0];
            for (long v : (long[]) row[1]) {
                String expected = rule(BigDecimal.valueOf(v), new BigDecimal(t));
                tests.add(DynamicTest.dynamicTest("P95 " + v + " ms against " + t + " ms is " + expected,
                        () -> assertEquals(expected, p95Verdict(t, v))));
            }
        }
        return tests.stream();
    }

    @TestFactory
    Stream<DynamicTest> errorRateVerdictsFollowTheWrittenRule() {
        List<DynamicTest> tests = new ArrayList<>();
        for (Object[] row : ERROR_TABLE) {
            String t = (String) row[0];
            for (int[] p : (int[][]) row[1]) {
                String expected = errorRule(p[0], p[1], new BigDecimal(t));
                tests.add(DynamicTest.dynamicTest(p[0] + " errors of " + p[1] + " against " + t + " % is " + expected,
                        () -> assertEquals(expected, errorVerdict(t, p[0], p[1]))));
            }
        }
        return tests.stream();
    }

    /** The edges of every whole-number error-rate threshold from 1 % to 100 %: exactly 80 % PASS, one
     *  error more WARN, exactly the threshold WARN, one error more FAIL (500 samples, so 0.2 % a step). */
    @Test
    void everyWholeNumberThresholdHasBothEdgesRight() {
        List<String> wrong = new ArrayList<>();
        for (int t = 1; t <= 100; t++) {
            BigDecimal tt = BigDecimal.valueOf(t);
            int[] errs = {4 * t, 4 * t + 1, 5 * t, 5 * t + 1};
            for (int e : errs) {
                if (e > 500) continue;
                String expected = errorRule(e, 500, tt);
                String got = errorVerdict(String.valueOf(t), e, 500);
                if (!expected.equals(got)) wrong.add(e + "/500 against " + t + " %: " + got + ", the rule " + expected);
            }
        }
        assertEquals(List.of(), wrong);
    }

    /**
     * Known difference, candidate C-0094 (facet b): for some one-decimal error-rate thresholds a
     * sampler exactly at 80 % reads WARN, where the rule (and the same sampler under any whole-number
     * threshold) reads PASS. LiveAggregator compares {@code errorRate > threshold * 0.8} in doubles, and
     * {@code threshold * 0.8} rounds below the rate: 0.7 x 0.8 = 0.5599999999999999 against 7 of 1250 =
     * 0.56. This pins the set as it stands, from 0.1 % to 100.0 % (1250 samples, the error count chosen
     * so the rate is exactly 80 % of the threshold). When the comparison is fixed the set becomes empty
     * and this test fails: then assert the empty set and drop the candidate's mark from the LID suite
     * (scripts/suite/l5-verdicts.mjs, KNOWN_FLOAT).
     */
    @Test
    void knownDifferenceC0094ExactlyEightyPercentOfSomeDecimalThresholdsReadsWarn() {
        TreeSet<BigDecimal> warnAt80 = new TreeSet<>();
        for (int tenths = 1; tenths <= 1000; tenths++) {
            BigDecimal t = BigDecimal.valueOf(tenths, 1);
            // rate = e x 100 / 1250 = 0.08 e, and 80 % of t = 0.08 x tenths: e = tenths
            int e = tenths;
            assertEquals("PASS", errorRule(e, 1250, t), "the rule at exactly 80 %");
            if (!"PASS".equals(errorVerdict(t.toPlainString(), e, 1250))) warnAt80.add(t);
        }
        List<String> known = List.of("0.7", "1.4", "2.3", "2.8", "4.6", "5.6", "9.2", "11.2", "18.4", "22.4",
                "34.3", "36.8", "39.3", "42.3", "44.8", "47.3", "66.1", "68.6", "71.1", "73.6", "76.1", "78.6",
                "82.1", "84.6", "87.1", "89.6", "92.1", "94.6");
        List<String> got = new ArrayList<>();
        for (BigDecimal t : warnAt80) got.add(t.toPlainString());
        assertEquals(known, got, "C-0094: the thresholds whose exact 80 % reads WARN changed");
    }

    /** At exactly the threshold the code agrees with the rule for every one-decimal threshold (WARN):
     *  {@code e x 100.0 / n} lands on the parsed threshold itself, so the FAIL edge has no such slip. */
    @Test
    void exactlyTheThresholdIsWarnForEveryOneDecimalThreshold() {
        List<String> wrong = new ArrayList<>();
        for (int tenths = 1; tenths <= 1000; tenths++) {
            BigDecimal t = BigDecimal.valueOf(tenths, 1);
            // rate = e x 100 / 1000 = e / 10: e = tenths
            String got = errorVerdict(t.toPlainString(), tenths, 1000);
            if (!"WARN".equals(got)) wrong.add(t.toPlainString() + " %: " + got);
        }
        assertEquals(List.of(), wrong);
    }

    /**
     * Known difference, candidate C-0095: above 10 s LiveAggregator's percentiles read up to 0.1 % low
     * (ExactHistogram's cells are 0.1 % wide there; docs/TODO.md "Percentiles are exact only up to
     * 10 s"), so a P95 just over a threshold above 10 s reads WARN where JMeter's P95 exceeds it and the
     * rule says FAIL. Measured: 10,001 to 10,010 ms against 10,000 ms; 60,001 to 60,020 ms against
     * 60,000 ms. This pins both halves: a P95 more than 0.1 % over the threshold always reads FAIL (the
     * documented bound holds), and inside 0.1 % some read WARN (the slip). When the slip goes, the
     * second half fails: then assert FAIL for every value over the threshold.
     */
    @Test
    void knownDifferenceC0095AP95JustOverAThresholdAboveTenSecondsReadsWarn() {
        List<String> beyondTheBound = new ArrayList<>();
        List<String> slips = new ArrayList<>();
        for (long t : new long[]{10000, 12000, 20000, 60000}) {
            for (long v = t + 1; v <= t + t / 250; v++) {
                String got = p95Verdict(String.valueOf(t), v);
                assertEquals("FAIL", rule(BigDecimal.valueOf(v), BigDecimal.valueOf(t)));
                if ("FAIL".equals(got)) continue;
                // 0.1 % low at most: v x (1 - 0.001) <= t, so the slip stays within v <= t / 0.999
                if (BigDecimal.valueOf(v).multiply(new BigDecimal("0.999")).compareTo(BigDecimal.valueOf(t)) > 0) {
                    beyondTheBound.add(v + " ms against " + t + " ms: " + got);
                } else {
                    slips.add(v + "/" + t);
                }
            }
        }
        assertEquals(List.of(), beyondTheBound, "more than 0.1 % over the threshold must read FAIL");
        assertEquals("WARN", p95Verdict("10000", 10001), "C-0095: 10,001 ms against 10,000 ms");
        assertEquals(47, slips.size(), "C-0095: the P95 values within 0.1 % over a threshold that read WARN changed: " + slips);
    }

    /** A threshold of 0 or below turns its metric off, the other still judged. */
    @Test
    void aThresholdOfZeroOrBelowTurnsItsMetricOff() {
        for (double off : new double[]{0, -1}) {
            LiveAggregator p95Only = aggregator(250, off);
            p95Only.addSample(sample(300, false));
            assertEquals(Map.of("p95", "FAIL"), verdicts(p95Only));

            LiveAggregator errorsOnly = aggregator(off, 5);
            errorsOnly.addSample(sample(300, false));
            assertEquals(Map.of("errorRate", "FAIL"), verdicts(errorsOnly));
        }
    }

    /** The verdict is the cumulative one, and it moves both ways: a sampler degrades from PASS
     *  through WARN to FAIL, and another recovers from FAIL through WARN to PASS. */
    @Test
    void theVerdictMovesWithTheCumulativeNumbers() {
        LiveAggregator agg = aggregator(250, 5);
        for (int i = 0; i < 20; i++) agg.addSample(sample(100, true));
        assertEquals(Map.of("p95", "PASS", "errorRate", "PASS"), catchupVerdicts(agg));
        for (int i = 0; i < 20; i++) agg.addSample(sample(240, true));
        assertEquals("WARN", catchupVerdicts(agg).get("p95"), "P95 of 20 x 100 and 20 x 240 is 240");
        for (int i = 0; i < 40; i++) agg.addSample(sample(400, true));
        assertEquals("FAIL", catchupVerdicts(agg).get("p95"), "P95 of 80 with 40 at 400 is 400");

        LiveAggregator rec = aggregator(250, 5);
        rec.addSample(sample(50, false));
        rec.addSample(sample(50, false));
        assertEquals("FAIL", catchupVerdicts(rec).get("errorRate"), "2 of 2");
        for (int i = 0; i < 38; i++) rec.addSample(sample(50, true));
        assertEquals("WARN", catchupVerdicts(rec).get("errorRate"), "2 of 40 = 5 %, exactly the threshold");
        for (int i = 0; i < 10; i++) rec.addSample(sample(50, true));
        assertEquals("PASS", verdicts(rec).get("errorRate"), "2 of 50 = 4 %, exactly 80 %");
    }
}
// made with love for performance testing
