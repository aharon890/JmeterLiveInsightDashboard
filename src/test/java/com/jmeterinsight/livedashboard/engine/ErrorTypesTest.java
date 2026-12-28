package com.jmeterinsight.livedashboard.engine;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.jmeter.assertions.AssertionResult;
import org.apache.jmeter.report.core.Sample;
import org.apache.jmeter.report.core.SampleMetadata;
import org.apache.jmeter.report.processor.ErrorsSummaryConsumer;
import org.apache.jmeter.samplers.SampleResult;
import org.apache.jmeter.samplers.StatisticalSampleResult;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Method;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * The Errors tab's chart names and counts errors as the Errors table of JMeter's HTML report does.
 *
 * <p>The reference is JMeter's own rule: each failed result, written as the row the results file
 * would hold, is given to {@link ErrorsSummaryConsumer}, the class that fills that table. Its rule is
 * not public, so it is reached by reflection; the report feeds it no transaction controller rows
 * ({@link Sample#isController()}), and neither does this test.
 */
class ErrorTypesTest {

    private static final SampleMetadata COLUMNS =
            new SampleMetadata(',', "responseCode", "responseMessage", "success", "failureMessage");

    private final LiveAggregator agg = new LiveAggregator(2000, 60_000, 100, -1, -1, 500, new String[0]);
    private final Map<String, Long> jmetersTable = new TreeMap<>();

    private static SampleResult failed(String label, String code, String message, String... checks) {
        SampleResult r = new SampleResult();
        r.setSampleLabel(label);
        r.setStampAndTime(1_700_000_000_000L, 100);
        r.setSuccessful(false);
        r.setResponseCode(code);
        r.setResponseMessage(message);
        for (String check : checks) {
            AssertionResult a = new AssertionResult("Response Assertion");
            a.setFailure(check != null);
            a.setFailureMessage(check);
            r.addAssertionResult(a);
        }
        return r;
    }

    private static SampleResult transaction(String label, String code, SampleResult... steps) {
        SampleResult r = failed(label, code, "Number of samples in transaction : " + steps.length
                + ", number of failing samples : " + steps.length);
        for (SampleResult step : steps) r.addSubResult(step, false);   // as the controller does: the step keeps its name
        return r;
    }

    private static String nameInJMetersTable(SampleResult r) throws Exception {
        String check = r.getFirstAssertionFailureMessage();
        Sample row = new Sample(0, COLUMNS, r.getResponseCode(), r.getResponseMessage(), "false", check == null ? "" : check);
        if (row.isController()) return null;
        Method rule = ErrorsSummaryConsumer.class.getDeclaredMethod("getErrorKey", Sample.class);
        rule.setAccessible(true);
        return ((String) rule.invoke(null, row)).replace("\\/", "/");   // JMeter escapes it for its page
    }

    /** To the dashboard, and to JMeter's rule: the result's own row and each step's. */
    private void give(SampleResult r) throws Exception {
        agg.addSample(r);
        count(r);
    }

    private void count(SampleResult r) throws Exception {
        String name = nameInJMetersTable(r);
        if (name != null) jmetersTable.merge(name, 1L, Long::sum);
        for (SampleResult step : r.getSubResults()) count(step);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Long> errorsBy(LiveAggregator agg, String what) {
        return (Map<String, Long>) ((Map<String, Object>) agg.buildCatchupPayload("t").get("errorSummary")).get(what);
    }

    @Test
    void theTypesAndTheirCountsAreThoseOfJMetersErrorsTable() throws Exception {
        give(failed("GET /a", "503", "Service Unavailable"));
        give(failed("GET /a", "503", "Service Unavailable"));
        give(failed("GET /b", "503", ""));
        give(failed("GET /b", "404", "Not Found", "Test failed: code expected to equal 200"));
        give(failed("GET /c", "200", "OK", "Test failed: text expected to contain /PAID/"));
        give(failed("GET /c", "200", "OK", null, "The second check says why"));
        give(failed("GET /c", "302", "Found"));
        give(failed("script", "", "script failure without a response code"));
        give(failed("script", "", "", "Only the check says why"));
        give(failed("refused", "Non HTTP response code: java.net.ConnectException",
                "Non HTTP response message: Connection refused"));

        assertEquals(new TreeMap<>(Map.of(
                "503/Service Unavailable", 2L,
                "503", 1L,
                "404/Not Found", 1L,
                "Test failed: text expected to contain /PAID/", 1L,
                "The second check says why", 1L,
                "Assertion failed", 1L,
                "/script failure without a response code", 1L,
                "Only the check says why", 1L,
                "Non HTTP response code: java.net.ConnectException/Non HTTP response message: Connection refused", 1L)),
                jmetersTable, "JMeter's table, as read from its source");
        assertEquals(jmetersTable, new TreeMap<>(errorsBy(agg, "byCode")));
    }

    /** The step is the error; its transaction fails because of it and takes over its response code. */
    @Test
    void aFailedStepIsNotCountedAgainAsItsTransaction() throws Exception {
        give(transaction("Checkout", "503", failed("Pay", "503", "Service Unavailable")));
        give(transaction("Checkout", "200", failed("Pay", "200", "OK", "Test failed: text expected to contain /PAID/")));

        assertEquals(Map.of("503/Service Unavailable", 1L, "Test failed: text expected to contain /PAID/", 1L), jmetersTable);
        assertEquals(jmetersTable, new TreeMap<>(errorsBy(agg, "byCode")));
        assertEquals(Map.of("Checkout", 2L, "Pay", 2L), errorsBy(agg, "bySampler"), "by sampler, each row has its own errors");
    }

    /** JMeter's name for it is an empty text, which a chart cannot show. */
    @Test
    void anErrorThatSaysNothingAtAllHasASliceOfItsOwn() throws Exception {
        SampleResult silent = failed("script", "", "");
        assertEquals("", nameInJMetersTable(silent));
        agg.addSample(silent);
        StatisticalSampleResult summary = new StatisticalSampleResult(silent);
        summary.add(silent);
        summary.add(silent);
        agg.addSample(summary);
        assertEquals(Map.of("No response code", 3L), errorsBy(agg, "byCode"));
    }

    /**
     * A Duration Assertion writes the measured time into its message, so each failure is a type of its
     * own, in JMeter's table too. The chart's counts go to every open page with every update: without a
     * bound they grew for as long as the run went on.
     */
    @Test
    void typesWithoutEndShareOneSliceAfterTheFirstHundred() {
        for (int round = 0; round < 2; round++) {
            for (int ms = 1001; ms <= 1250; ms++) {
                agg.addSample(failed("GET /slow", "200", "OK", "The operation lasted too long: It took " + ms
                        + " milliseconds, but should not have lasted longer than 1,000 milliseconds."));
            }
        }
        Map<String, Long> byCode = errorsBy(agg, "byCode");
        assertEquals(101, byCode.size(), "100 types and the slice for the others");
        assertEquals(300L, byCode.get("Other errors"), "150 types beyond the first 100, twice each");
        assertEquals(500L, byCode.values().stream().mapToLong(Long::longValue).sum(), "no error is lost");
        assertTrue(List.copyOf(byCode.values()).stream().filter(v -> v == 2L).count() == 100, "the first 100 keep their own counts");
    }

    /**
     * A JSON Assertion writes the whole value it found into its message. The names go to every open
     * page with every update for the rest of the run: 300 failures on answers of 19 KB made each
     * update 2 MB.
     */
    @Test
    void aLongFailureTextDoesNotTravelWhole() throws Exception {
        AtomicLong clock = new AtomicLong(1_700_000_000_000L);
        LiveAggregator run = new LiveAggregator(2000, 60_000, 100, -1, -1, 500, new String[0], clock::get);
        for (int i = 0; i < 300; i++) {
            run.addSample(failed("GET /order", "200", "OK",
                    "Value in json path '$.id' expected to be '0', but found '" + i + " " + "abcdefghi ".repeat(1900) + "'"));
        }
        clock.addAndGet(4000);
        int bytes = new ObjectMapper().writeValueAsBytes(Columnar.wireMessage(run.flushCurrentBucket())).length;
        assertTrue(bytes < 80_000, "100 types and 100 records, each with 200 characters of the text, not " + bytes + " bytes");
        assertEquals(300L, errorsBy(run, "byCode").values().stream().mapToLong(Long::longValue).sum(), "no error is lost");
    }

    @SuppressWarnings("unchecked")
    private String reasonIn(SampleResult r) {
        LiveAggregator run = new LiveAggregator(2000, 60_000, 100, -1, -1, 500, new String[0]);
        run.addSample(r);
        List<Map<String, Object>> records = (List<Map<String, Object>>) run.buildCatchupPayload("t").get("recentErrors");
        return (String) records.get(records.size() - 1).get("failureMessage");
    }

    /** The table's rows of failed checks read "200 OK": nothing said why they are errors (F-253). */
    @Test
    void aRecordSaysWhyItFailedWhereItsCodeDoesNot() {
        String check = "Test failed: text expected to contain /ORDER-CONFIRMED/";
        assertEquals(check, reasonIn(failed("GET /a", "200", "OK", check)));
        assertEquals(check, reasonIn(failed("GET /a", "", "", check)));
        assertEquals("Assertion failed", reasonIn(failed("GET /a", "200", "OK")), "a sampler that set itself failed");
        assertEquals("", reasonIn(failed("GET /a", "503", "Service Unavailable")), "the code says it");
        assertEquals("", reasonIn(failed("GET /a", "", "")));
        assertEquals(check, reasonIn(failed("GET /a", "503", "Service Unavailable", check)), "both, as in the results file");
        assertEquals("", reasonIn(failed("TX", "200", "Number of samples in transaction : 3, number of failing samples : 1")),
                "its message says that a step failed");
        assertEquals("x".repeat(197) + "...", reasonIn(failed("GET /a", "200", "OK", "x".repeat(300))));
    }

    @Test
    void aNameIsCutAt200Characters() {
        String fits = "x".repeat(200);
        String begins = "Value in json path '$.items' expected to be '[]', but found '" + "y".repeat(200);
        agg.addSample(failed("GET /a", "200", "OK", fits));
        agg.addSample(failed("GET /a", "200", "OK", begins + " one"));
        agg.addSample(failed("GET /a", "200", "OK", begins + " another"));
        agg.addSample(failed("GET /a", "500", "m".repeat(300)));
        agg.addSample(failed("GET /a", "200", "OK", "z".repeat(196) + "\uD83D\uDE00".repeat(10)));
        assertEquals(new TreeMap<>(Map.of(
                fits, 1L,
                begins.substring(0, 197) + "...", 2L,   // alike up to the cut: one type
                "500/" + "m".repeat(193) + "...", 1L,
                "z".repeat(196) + "...", 1L)),          // never half of a character
                new TreeMap<>(errorsBy(agg, "byCode")));
    }
}
