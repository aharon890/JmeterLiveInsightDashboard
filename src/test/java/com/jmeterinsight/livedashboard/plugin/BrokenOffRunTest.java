package com.jmeterinsight.livedashboard.plugin;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

/**
 * F-713: a test that JMeter breaks off without telling its listeners ends with the dashboard in the plan too. The
 * server waited for an end that never came: the page said Running and JMeter had to be killed. Each case is a JVM of
 * its own with JMeter's own engine in it ({@link BrokenOffRunMain}), because the end of the JVM is what is tested.
 */
@Tag("slow")
class BrokenOffRunTest {

    @TempDir
    Path dir;

    /** What the run said, once it has ended by itself with exit code 0, as the same plan without the dashboard. */
    private List<String> run(String how) throws Exception {
        File said = dir.resolve("said.txt").toFile();
        ProcessBuilder builder = new ProcessBuilder(Arrays.asList(
                new File(System.getProperty("java.home"), "bin/java").getPath(), "-Xmx128m",
                BrokenOffRunMain.class.getName(), how)).redirectErrorStream(true).redirectOutput(said);
        builder.environment().put("CLASSPATH", System.getProperty("surefire.test.class.path",
                System.getProperty("java.class.path")));
        Process process = builder.start();
        if (!process.waitFor(45, TimeUnit.SECONDS)) {
            process.destroyForcibly();
            fail("the run did not end: " + Files.readString(said.toPath()));
        }
        List<String> lines = Files.readAllLines(said.toPath(), StandardCharsets.UTF_8);
        assertEquals(0, process.exitValue(), lines.toString());
        return lines;
    }

    private static long brokenOff(List<String> said) {
        return said.stream().filter(line -> line.equals(LiveDashboardListener.BROKEN_OFF)).count();
    }

    @Test
    void aGroupJMeterCannotStartEndsTheRunOnceTheOthersAreDone() throws Exception {
        List<String> said = run("refused-group");

        assertEquals(1, brokenOff(said), "said once on the console: " + said);
        assertTrue(said.indexOf(BrokenOffRunMain.SAMPLE_ENDED) >= 0
                        && said.indexOf(BrokenOffRunMain.SAMPLE_ENDED) < said.indexOf(LiveDashboardListener.BROKEN_OFF),
                "the group that ran is not cut off: " + said);
        assertTrue(said.contains(BrokenOffRunMain.COUNTED + 1), "and its sample is on the dashboard: " + said);
    }

    @Test
    void aListenerThatFailsAtTheStartEndsTheRun() throws Exception {
        List<String> said = run("fails-at-the-start");

        assertEquals(1, brokenOff(said), said.toString());
        assertTrue(said.contains(BrokenOffRunMain.COUNTED + 0), said.toString());
    }

    /** That listener stands before the dashboard in the plan, so JMeter never gets to tell the dashboard. */
    @Test
    void aListenerThatFailsWithAnErrorAtTheEndEndsTheRun() throws Exception {
        List<String> said = run("fails-at-the-end");

        assertEquals(1, brokenOff(said), said.toString());
        assertTrue(said.contains(BrokenOffRunMain.COUNTED + 1), said.toString());
    }

    @Test
    void aTestThatEndsIsNotTakenForOne() throws Exception {
        List<String> said = run("to-its-end");

        assertEquals(0, brokenOff(said), said.toString());
        assertTrue(said.contains(BrokenOffRunMain.COUNTED + 1), said.toString());
    }
}
