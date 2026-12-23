package com.jmeterinsight.livedashboard.engine;

import com.fasterxml.jackson.core.JsonGenerator;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.io.StringWriter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

/**
 * A closed slot (FrozenBucket) against the open one it was made from (TimeBucket): every number of the slot and
 * of each sampler's row, in each of its three forms (the maps the live stream sends, the columnar rows of the
 * catch-up, the objects of /api/history). Added by the master test plan's M-LID-SELFTEST-02: mutation testing showed
 * that a closed slot's per-sampler byte rates, its mean, a sampler's percentiles and the whole /api/history writer
 * could change and no Java test noticed (the LID suite's L2 held them, a real run later).
 */
class FrozenBucketTest {

    private static final long START = 1_700_000_000_000L;
    private static final long WIDTH_MS = 2000;

    /** The aggregator's name table: ids in the order names are first asked for. */
    private static final class Names implements FrozenBucket.SamplerIds {
        final List<String> list = new ArrayList<>();
        @Override public int idOf(String label) {
            int i = list.indexOf(label);
            if (i >= 0) return i;
            list.add(label);
            return list.size() - 1;
        }
    }

    /**
     * Three results (A twice, one of them failed; B once) and a failed step of A, recorded against its own row only
     * (as a transaction's step is). Bytes, connect times and latencies differ, so a swapped field shows.
     */
    private static TimeBucket slot() {
        TimeBucket b = new TimeBucket(START);
        b.addSample("A", 100, true, 1000, 100, 2, 10, 40);
        b.addSample("A", 300, false, 3000, 300, 4, 30, 60);
        b.addSample("B", 200, true, 2000, 200, 3, 20, 50);
        b.addSamplerSample("A step", 50, false, 500, 50, 5, 25);
        return b;
    }

    private static double num(Map<String, Object> m, String key) {
        Object v = m.get(key);
        assertNotNull(v, key + " missing");
        return ((Number) v).doubleValue();
    }

    @Test
    void theSlotKeepsTheOpenSlotsOverallNumbers() {
        FrozenBucket fb = new FrozenBucket(slot(), WIDTH_MS, new Names());
        Map<String, Object> o = fb.overallMap();
        assertEquals(3L, o.get("samples"));
        assertEquals(1L, o.get("errors"));
        assertEquals(200.0, num(o, "avgResponseTime"), 1e-9, "(100 + 300 + 200) / 3");
        assertEquals(100L, ((Number) o.get("minResponseTime")).longValue());
        assertEquals(300L, ((Number) o.get("maxResponseTime")).longValue());
        // JMeter's percent points over 100, 200, 300: rank round(3 x 0.5) = 2, round(3 x 0.9) = 3, ...
        assertEquals(200.0, num(o, "p50"));
        assertEquals(300.0, num(o, "p90"));
        assertEquals(300.0, num(o, "p95"));
        assertEquals(300.0, num(o, "p99"));
        assertEquals(1.5, num(o, "throughput"), 1e-9, "3 samples over the nominal 2 s");
        assertEquals(3000.0, num(o, "receivedBytesPerSec"), 1e-9, "6,000 bytes over 2 s");
        assertEquals(300.0, num(o, "sentBytesPerSec"), 1e-9, "600 bytes over 2 s");
        assertEquals(3.0, num(o, "activeThreads"), 1e-9, "the mean of 2, 4 and 3");
        assertEquals(100.0 / 3, num(o, "errorRate"), 1e-9);
        assertEquals(20.0, num(o, "avgConnectTime"), 1e-9);
        assertEquals(50.0, num(o, "avgLatency"), 1e-9);
    }

    @Test
    void anEmptySlotHasNoValueMetricsAndZeroRates() {
        FrozenBucket fb = new FrozenBucket(new TimeBucket(START), WIDTH_MS, new Names());
        Map<String, Object> o = fb.overallMap();
        assertEquals(0L, o.get("samples"));
        for (String k : new String[]{"avgResponseTime", "minResponseTime", "maxResponseTime", "p50", "p90", "p95", "p99",
                "activeThreads", "avgConnectTime", "avgLatency"}) {
            assertTrue(o.containsKey(k) && o.get(k) == null, k + " is unknown in an empty slot: " + o.get(k));
        }
        assertEquals(0.0, num(o, "throughput"));
        assertEquals(0.0, num(o, "receivedBytesPerSec"));
        assertEquals(0.0, num(o, "errorRate"));
    }

    @Test
    void eachSamplersRowKeepsItsOwnNumbers() {
        Names names = new Names();
        FrozenBucket fb = new FrozenBucket(slot(), WIDTH_MS, names);
        @SuppressWarnings("unchecked")
        Map<String, Map<String, Object>> rows = (Map<String, Map<String, Object>>) (Map<?, ?>) fb.samplersMap(names.list);
        assertEquals(java.util.Set.of("A", "B", "A step"), rows.keySet());

        Map<String, Object> a = rows.get("A");
        assertEquals(2L, a.get("samples"));
        assertEquals(1L, a.get("errors"));
        assertEquals(200.0, num(a, "avgResponseTime"), 1e-6);
        assertEquals(100.0, num(a, "minResponseTime"));
        assertEquals(300.0, num(a, "maxResponseTime"));
        assertEquals(100.0, num(a, "p50"), 0.0, "rank round(2 x 0.5) = 1 of 100, 300");
        assertEquals(300.0, num(a, "p90"));
        assertEquals(300.0, num(a, "p95"));
        assertEquals(300.0, num(a, "p99"));
        assertEquals(1.0, num(a, "throughput"), 1e-9);
        assertEquals(2000.0, num(a, "receivedBytesPerSec"), 1e-3, "4,000 bytes over 2 s");
        assertEquals(200.0, num(a, "sentBytesPerSec"), 1e-3, "400 bytes over 2 s");
        assertEquals(50.0, num(a, "errorRate"), 1e-9);
        assertEquals(20.0, num(a, "avgConnectTime"), 1e-6);
        assertEquals(50.0, num(a, "avgLatency"), 1e-6);

        Map<String, Object> step = rows.get("A step");
        assertEquals(1L, step.get("samples"));
        assertEquals(100.0, num(step, "errorRate"), 1e-9);
        assertEquals(50.0, num(step, "p95"));
        assertEquals(0.5, num(step, "throughput"), 1e-9);
        assertEquals(250.0, num(step, "receivedBytesPerSec"), 1e-3);
        assertEquals(25.0, num(step, "sentBytesPerSec"), 1e-3);

        Map<String, Object> b = rows.get("B");
        assertEquals(200.0, num(b, "p50"));
        assertEquals(1000.0, num(b, "receivedBytesPerSec"), 1e-3);
        assertEquals(0.0, num(b, "errorRate"));
    }

    /** The streamed forms must write what samplersMap builds: the catch-up's rows and /api/history's objects. */
    @Test
    void theStreamedWritersWriteWhatTheMapHolds() throws Exception {
        Names names = new Names();
        FrozenBucket fb = new FrozenBucket(slot(), WIDTH_MS, names);
        ObjectMapper om = new ObjectMapper();
        Object built = fb.samplersMap(names.list);

        StringWriter columnar = new StringWriter();
        try (JsonGenerator gen = om.getFactory().createGenerator(columnar)) {
            fb.writeSamplersColumnar(gen, names.list);
        }
        assertEquals(om.readTree(om.writeValueAsString(Columnar.encode(built))), om.readTree(columnar.toString()));

        StringWriter objects = new StringWriter();
        try (JsonGenerator gen = om.getFactory().createGenerator(objects)) {
            fb.writeSamplers(gen, names.list);
        }
        assertEquals(om.readTree(om.writeValueAsString(built)), om.readTree(objects.toString()));
    }

    /** /api/history streams its slots one after another: each slot's samplers object must be closed in place. */
    @Test
    void theHistoryStreamHoldsEverySlotAsItsMapFormDoes() throws Exception {
        Names names = new Names();
        FrozenBucket first = new FrozenBucket(slot(), WIDTH_MS, names);
        TimeBucket next = new TimeBucket(START + WIDTH_MS);
        next.addSample("B", 400, true, 4000, 400, 1, 40, 80);
        FrozenBucket second = new FrozenBucket(next, WIDTH_MS, names);
        CatchupSnapshot history = CatchupSnapshot.historyOnly(List.of(first, second), names.list);
        ObjectMapper om = new ObjectMapper();
        StringWriter streamed = new StringWriter();
        try (JsonGenerator gen = om.getFactory().createGenerator(streamed)) {
            history.writeBuckets(gen);
        }
        assertEquals(om.readTree(om.writeValueAsString(history.bucketList())), om.readTree(streamed.toString()));
    }
}
