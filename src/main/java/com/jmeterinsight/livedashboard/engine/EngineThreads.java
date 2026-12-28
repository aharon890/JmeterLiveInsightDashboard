package com.jmeterinsight.livedashboard.engine;

import java.util.HashMap;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * The threads each engine of a distributed run had, by the second its samples ended in, for the
 * most that ran at one time over all engines.
 *
 * <p>An engine whose sample sender is DiskStore sends nothing until its test ends, and then all of
 * it. Engines that ran side by side then arrive one after the other, and a sum over the engines
 * that have reported lately never holds more than one of them: Max Threads read 3 where engines of
 * 3 and 2 threads ran together (F-300). The samples carry the time, so this sum goes by that.
 *
 * <p>An engine counts from its first sample's end to its last one's, with its latest count in a
 * second without a sample. To the second, which keeps an hour of an engine in about 300 KB; within
 * one second it adds each engine's most, whichever came first. No second can be left out because its
 * count is that of the one before: samples that ended around the turn of a second can arrive the other
 * way round, and the sum then needs to know what the earlier second held.
 */
final class EngineThreads {

    /** One second of one engine: the most threads a sample reported, and what the latest one did. */
    private static final class Second {
        int most;
        int latest;
    }

    private final Map<String, TreeMap<Long, Second>> engines = new HashMap<>();
    private int peak;
    // The earliest second whose sum may have changed since the peak was last worked out
    private long changedFrom = Long.MAX_VALUE;

    /** Called for every sample, so it only notes the count: {@link #peak} does the work. */
    synchronized void report(String engine, long endMs, int threads) {
        TreeMap<Long, Second> seconds = engines.computeIfAbsent(engine, k -> new TreeMap<>());
        long at = Math.floorDiv(endMs, 1000L);
        Second second = seconds.get(at);
        if (second != null && second.latest == threads) return;
        if (second == null) {
            // From the second before: the engine now counts in those in between too
            Long before = seconds.lowerKey(at);
            changedFrom = Math.min(changedFrom, before == null ? at : before);
            seconds.put(at, second = new Second());
        }
        changedFrom = Math.min(changedFrom, at);
        second.most = Math.max(second.most, threads);
        second.latest = threads;
    }

    /** The most threads at one time so far. */
    synchronized int peak() {
        if (changedFrom == Long.MAX_VALUE) return peak;
        TreeSet<Long> changed = new TreeSet<>();
        for (TreeMap<Long, Second> seconds : engines.values()) {
            changed.addAll(seconds.tailMap(changedFrom).keySet());
        }
        for (long at : changed) {
            int sum = 0;
            for (TreeMap<Long, Second> seconds : engines.values()) {
                if (at > seconds.lastKey()) continue;
                Map.Entry<Long, Second> last = seconds.floorEntry(at);
                if (last == null) continue;
                sum += last.getKey() == at ? last.getValue().most : last.getValue().latest;
            }
            peak = Math.max(peak, sum);
        }
        changedFrom = Long.MAX_VALUE;
        return peak;
    }

    /** Forgets the seconds of an ended run; the peak stays. */
    synchronized void clear() {
        peak();
        engines.clear();
    }
}
