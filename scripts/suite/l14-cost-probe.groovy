// The LID suite, family L14 (scripts/suite/l14-cost.mjs): a probe inside JMeter's own JVM that writes, every
// l14.probe.ms (5000), one JSON line to l14.probe.file: the wall clock, the JVM's uptime, the process's processor
// time (all its threads, JIT and GC included), the heap used and committed, non-heap, the thread count, the
// collectors' counts and times, and the direct buffers. A last line ("final": true) is written when the JVM exits.
//
// It is JMeter's own start-up hook (-Jjsr223.init.file=<this file>), which non-GUI JMeter runs before the test, so
// the plan is the same with and without the dashboard: the run without LID carries the same probe. It reads only the
// platform's management beans, about 20 microseconds a line; it never runs a collection.
import groovy.transform.CompileStatic
import java.lang.management.BufferPoolMXBean
import java.lang.management.GarbageCollectorMXBean
import java.lang.management.ManagementFactory

@CompileStatic
class L14CostProbe {
    static String line(boolean last) {
        def os = ManagementFactory.getPlatformMXBean(com.sun.management.OperatingSystemMXBean)
        def mem = ManagementFactory.getMemoryMXBean()
        long gcN = 0, gcMs = 0
        for (GarbageCollectorMXBean g : ManagementFactory.getGarbageCollectorMXBeans()) {
            gcN += Math.max(0L, g.getCollectionCount()); gcMs += Math.max(0L, g.getCollectionTime())
        }
        long direct = 0
        for (BufferPoolMXBean b : ManagementFactory.getPlatformMXBeans(BufferPoolMXBean)) if (b.getName() == 'direct') direct = b.getMemoryUsed()
        def h = mem.getHeapMemoryUsage(); def nh = mem.getNonHeapMemoryUsage()
        return '{' + (last ? '"final":true,' : '') + '"t":' + System.currentTimeMillis() + ',"up":' + ManagementFactory.getRuntimeMXBean().getUptime() +
                ',"cpuNs":' + os.getProcessCpuTime() + ',"heapUsed":' + h.getUsed() + ',"heapCommitted":' + h.getCommitted() +
                ',"nonHeapUsed":' + nh.getUsed() + ',"threads":' + ManagementFactory.getThreadMXBean().getThreadCount() +
                ',"gcCount":' + gcN + ',"gcMs":' + gcMs + ',"direct":' + direct + '}'
    }

    static void start(String file, long every) {
        Writer w = new OutputStreamWriter(new FileOutputStream(file, true), 'UTF-8')
        Object lock = new Object()
        Thread t = new Thread({
            try {
                while (true) { synchronized (lock) { w.write(line(false) + '\n'); w.flush() }; Thread.sleep(every) }
            } catch (InterruptedException ignored) { /* the JVM is ending */ }
        } as Runnable, 'l14-cost-probe')
        t.setDaemon(true)
        t.start()
        Runtime.getRuntime().addShutdownHook(new Thread({
            try { synchronized (lock) { w.write(line(true) + '\n'); w.close() } } catch (Exception ignored) { /* nothing to do */ }
        } as Runnable, 'l14-cost-probe-final'))
    }
}

String file = props.getProperty('l14.probe.file')
if (file) {
    long every = Long.parseLong(props.getProperty('l14.probe.ms', '5000'))
    L14CostProbe.start(file, every)
    log.info('L14 cost probe: one line every ' + every + ' ms')
} else {
    log.warn('L14 cost probe: l14.probe.file is not set, nothing is recorded')
}
// made with love for performance testing
