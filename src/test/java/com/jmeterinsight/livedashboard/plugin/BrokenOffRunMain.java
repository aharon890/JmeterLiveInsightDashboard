package com.jmeterinsight.livedashboard.plugin;

import com.jmeterinsight.livedashboard.engine.LiveAggregator;
import org.apache.jmeter.JMeter;
import org.apache.jmeter.control.LoopController;
import org.apache.jmeter.engine.StandardJMeterEngine;
import org.apache.jmeter.engine.util.NoThreadClone;
import org.apache.jmeter.samplers.AbstractSampler;
import org.apache.jmeter.samplers.Entry;
import org.apache.jmeter.samplers.SampleResult;
import org.apache.jmeter.testelement.AbstractTestElement;
import org.apache.jmeter.testelement.TestPlan;
import org.apache.jmeter.testelement.TestStateListener;
import org.apache.jmeter.threads.AbstractThreadGroup;
import org.apache.jmeter.threads.ListenerNotifier;
import org.apache.jmeter.threads.ThreadGroup;
import org.apache.jmeter.util.JMeterUtils;
import org.apache.jorphan.collections.HashTree;
import org.apache.jorphan.collections.ListedHashTree;

import java.io.File;
import java.lang.reflect.Field;
import java.net.ServerSocket;

/**
 * One small test in a JVM of its own, run by JMeter's own engine as {@code jmeter -n} runs it, with the dashboard in it:
 * {@link BrokenOffRunTest} starts it and sees whether it ends. The report plugin's test of the same name does the same.
 *
 * <p>One argument, how the test goes: {@code to-its-end}, {@code refused-group}, {@code fails-at-the-start} or
 * {@code fails-at-the-end}.
 */
public final class BrokenOffRunMain {

    /** Longer than the second JMeter's engine thread lives on once it has nothing to do. */
    private static final long SAMPLE_MILLIS = 2_500;

    static final String SAMPLE_ENDED = "the sample of the group before it ran to its end";
    /** Followed by the samples the dashboard counted, when the JVM ends. */
    static final String COUNTED = "samples on the dashboard: ";

    private BrokenOffRunMain() {
    }

    public static void main(String[] args) throws Exception {
        System.setProperty(JMeter.JMETER_NON_GUI, "true");
        File properties = File.createTempFile("lid-broken-off-", ".properties");
        properties.deleteOnExit();
        JMeterUtils.loadJMeterProperties(properties.getPath());
        try (ServerSocket free = new ServerSocket(0)) {
            JMeterUtils.setProperty(LiveDashboardListener.PORT, String.valueOf(free.getLocalPort()));
        }
        JMeterUtils.setProperty(LiveDashboardListener.BIND_ADDRESS, "127.0.0.1");
        JMeterUtils.setProperty(LiveDashboardListener.OPEN_BROWSER, "false");
        JMeterUtils.setProperty(LiveDashboardListener.IDLE_TIMEOUT, "1");
        Runtime.getRuntime().addShutdownHook(new Thread(() -> System.out.println(COUNTED + counted())));

        String how = args[0];
        HashTree tree = new ListedHashTree();
        HashTree plan = tree.add(new TestPlan("plan"));
        if ("fails-at-the-end".equals(how)) {
            plan.add(new Fails(false));
        }
        plan.add(new LiveDashboardListener());
        if ("fails-at-the-start".equals(how)) {
            plan.add(new Fails(true));
        }
        plan.add(oneUser(new ThreadGroup())).add(new SlowSample());
        if ("refused-group".equals(how)) {
            plan.add(oneUser(new RefusedGroup())).add(new SlowSample());
        }
        StandardJMeterEngine engine = new StandardJMeterEngine();
        engine.configure(tree);
        engine.runTest();
    }

    private static Object counted() {
        try {
            Field aggregator = LiveDashboardListener.class.getDeclaredField("aggregator");
            aggregator.setAccessible(true);
            return ((LiveAggregator) aggregator.get(null)).getStatus("").get("totalSamples");
        } catch (ReflectiveOperationException | RuntimeException e) {
            return e;
        }
    }

    private static AbstractThreadGroup oneUser(AbstractThreadGroup group) {
        LoopController loop = new LoopController();
        loop.setLoops(1);
        group.setName(group.getClass().getSimpleName());
        group.setNumThreads(1);
        group.setSamplerController(loop);
        return group;
    }

    /** As JMeter's Open Model Thread Group with a schedule it cannot read: the error leaves the engine's run. */
    public static final class RefusedGroup extends ThreadGroup {
        private static final long serialVersionUID = 1L;

        @Override
        public void start(int groupNum, ListenerNotifier notifier, ListedHashTree tree, StandardJMeterEngine engine) {
            throw new IllegalStateException("Unexpected input");
        }
    }

    /**
     * A listener that fails: at the start as a Backend Listener with an address it cannot use, or at the end with an
     * Error, as one that ran out of memory. JMeter goes on after an Exception there, and leaves the loop on an Error.
     */
    public static final class Fails extends AbstractTestElement implements TestStateListener, NoThreadClone {
        private static final long serialVersionUID = 1L;
        private final boolean atTheStart;

        Fails(boolean atTheStart) {
            this.atTheStart = atTheStart;
        }

        @Override
        public void testStarted() {
            if (atTheStart) {
                throw new IllegalStateException("no such address");
            }
        }

        @Override
        public void testStarted(String host) {
            testStarted();
        }

        @Override
        public void testEnded() {
            if (!atTheStart) {
                throw new AssertionError("no memory left");
            }
        }

        @Override
        public void testEnded(String host) {
            testEnded();
        }
    }

    public static final class SlowSample extends AbstractSampler {
        private static final long serialVersionUID = 1L;

        @Override
        public SampleResult sample(Entry e) {
            SampleResult result = new SampleResult();
            result.setSampleLabel("GET /a");
            result.sampleStart();
            try {
                Thread.sleep(SAMPLE_MILLIS);
            } catch (InterruptedException stopped) {
                Thread.currentThread().interrupt();
            }
            result.setSuccessful(true);
            result.sampleEnd();
            System.out.println(SAMPLE_ENDED);
            return result;
        }
    }
}
