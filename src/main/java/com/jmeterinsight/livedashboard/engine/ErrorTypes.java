package com.jmeterinsight.livedashboard.engine;

import org.apache.jmeter.report.utils.MetricUtils;
import org.apache.jmeter.samplers.SampleResult;
import org.apache.jmeter.util.JMeterUtils;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/**
 * The errors by type, named and counted as the Errors table of JMeter's HTML report does, so
 * that the chart and the table of the same run agree.
 *
 * The report's rule (ErrorsSummaryConsumer.getErrorKey, which is not public): the response code
 * and message, "503/Service Unavailable"; but a failure whose code says success, or that has no
 * code, is named by the check that failed. Transaction Controller samples are left out: a
 * failed step is a row of its own, and its transaction, which fails because of it and takes over
 * its code, would count it twice. Counting by the bare code instead made "200" the largest error
 * of a run whose checks failed, and showed no slice at all for a script that failed without a code.
 */
final class ErrorTypes {

    /**
     * A failure without code, message or check, whose type is an empty text in JMeter's table.
     * All errors of a Statistical summary are such: it carries only how many there were.
     */
    static final String UNNAMED = "No response code";

    /**
     * The types past the limit, counted together. Some checks write the measured value into their
     * message (a Duration Assertion: "It took 1,203 milliseconds"), so every failure is a new
     * type. JMeter's table is made once, after the run; these counts go to every open page with
     * every update, and without a limit they would grow for as long as the run goes on.
     */
    static final String OTHERS = "Other errors";
    static final int MAX_TYPES = 100;

    /**
     * A longer name is cut here. Some checks write the whole answer they found into their message (a
     * JSON Assertion does), and the names go out with every update: 100 of 19 KB each made an update
     * of 2 MB. Texts that are alike up to the cut become one type.
     */
    static final int MAX_NAME = 200;
    private static final String CUT = "...";

    /** How Transaction Controller's message starts (report.core.Sample.isController). */
    private static final String TRANSACTION_PREFIX = "Number of samples in transaction";

    // With the property off, the results file has no failure message and the report names the
    // check "Assertion failed"
    private final boolean checksAreNamed =
            JMeterUtils.getPropDefault("jmeter.save.saveservice.assertion_results_failure_message", true);

    private final ConcurrentHashMap<String, AtomicLong> counts = new ConcurrentHashMap<>();

    void add(SampleResult result, int errors) {
        String type = typeOf(result);
        if (type == null) return;
        type = cut(type);
        AtomicLong count = counts.get(type);
        if (count == null) {
            // Threads that meet new types at the same moment may pass the limit by one each,
            // which does no harm
            count = counts.computeIfAbsent(counts.size() < MAX_TYPES ? type : OTHERS, k -> new AtomicLong(0));
        }
        count.addAndGet(errors);
    }

    /** The name of a failed result's type, or null for a Transaction Controller's result. */
    private String typeOf(SampleResult result) {
        String code = orEmpty(result.getResponseCode());
        String message = orEmpty(result.getResponseMessage());
        if (message.startsWith(TRANSACTION_PREFIX)) return null;
        String check = orEmpty(result.getFirstAssertionFailureMessage());
        if (MetricUtils.isSuccessCode(code) || (code.isEmpty() && !check.isBlank())) {
            return checksAreNamed && !check.isBlank() ? check : MetricUtils.ASSERTION_FAILED;
        }
        String type = message.isEmpty() ? code : code + "/" + message;
        return type.isEmpty() ? UNNAMED : type;
    }

    /**
     * Which check failed a result, for its record: the check's text whatever the code, as failureMessage in
     * JMeter's results file, or "Assertion failed" for a failure without one on a good answer. Empty
     * where the code and message tell why: a transaction's message counts its failed steps.
     */
    String failureMessageOf(SampleResult result) {
        String check = orEmpty(result.getFirstAssertionFailureMessage());
        if (!check.isBlank()) return checksAreNamed ? cut(check) : MetricUtils.ASSERTION_FAILED;
        boolean transaction = orEmpty(result.getResponseMessage()).startsWith(TRANSACTION_PREFIX);
        return !transaction && MetricUtils.isSuccessCode(orEmpty(result.getResponseCode())) ? MetricUtils.ASSERTION_FAILED : "";
    }

    private static String cut(String name) {
        if (name.length() <= MAX_NAME) return name;
        int end = MAX_NAME - CUT.length();
        if (Character.isHighSurrogate(name.charAt(end - 1))) end--;   // an emoji is two chars: never half of it
        return name.substring(0, end) + CUT;
    }

    private static String orEmpty(String s) {
        return s == null ? "" : s;
    }

    Map<String, Long> toMap() {
        Map<String, Long> map = new LinkedHashMap<>();
        counts.forEach((type, count) -> map.put(type, count.get()));
        return map;
    }
}
