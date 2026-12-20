package com.jmeterinsight.livedashboard.plugin;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.jmeterinsight.livedashboard.server.DashboardServer;
import org.apache.jmeter.util.JMeterUtils;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.PrintStream;
import java.lang.reflect.Field;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.junit.jupiter.api.Assertions.*;

/**
 * The start line is a contract. When the dashboard starts it logs, after its banner,
 * {@code Live Dashboard <version> started: <address>}, and other programs read that line from
 * {@code jmeter.log}: perf hub takes the version from it (the run page's Live dashboard button), the
 * test beds' {@code run-jmeter.sh} take the address (the dashboard may have moved to the next free
 * port), and this repository's Docker E2E takes the access link. A reworded line breaks them in
 * silence, on a run weeks later; this test makes it fail here, in the repository that changed it.
 *
 * <p>{@code src/test/resources/contracts/start-line/readers.json} holds each reader's expression as
 * written in its own repository, with its file and commit, and its Java form. Beside it are two real
 * {@code jmeter.log} files of the Docker E2E (the 1.7.0 jar in JMeter 5.6.3, 2026-12-20): the first
 * run, and the access-link run cut after its 70th line, its generated token replaced by a made-up one
 * of the same length and characters. Copies of the two logs are the examples the readers' own tests
 * read (perf hub's {@code backend/src/test/resources/contracts/lid-start-line/}, the beds'
 * {@code scripts/jmeter/contracts/lid-start-line/}). Reword the line on purpose only together with
 * its readers, and copy the new logs to them. The beds' expression is POSIX sed; its Java form is
 * here, and the beds' own test runs it as written over the same two logs.
 *
 * <p>Its own class, because it swaps the global {@code System.err} to read what the listener logs
 * (slf4j-simple, the test binding, writes there), and starts the real static dashboard.
 */
class StartLineContractTest {

    private static final String RESOURCES = "/contracts/start-line/";
    private static final ObjectMapper JSON = new ObjectMapper();
    /** JMeter's own layout for jmeter.log ({@code %d %p %c{1.}: %m%n}), as the two real logs show it. */
    private static final String JMETER_LOG_PREFIX = "2026-12-20 15:45:29,399 INFO c.j.l.p.LiveDashboardListener: ";

    /** One reader of the line, from readers.json. */
    private static final class Reader {
        final String name;
        final String takes;
        final Pattern line;
        final Pattern regex;

        Reader(JsonNode n) {
            name = n.path("name").asText();
            takes = n.path("takes").asText();
            line = n.hasNonNull("line") ? Pattern.compile(n.path("line").asText()) : null;
            regex = Pattern.compile(n.path("regex").asText());
        }

        /**
         * What this reader takes from a log, as it reads it: the first line its expression applies to.
         * perf hub's reader finds its pattern anywhere in the log's head; the beds' and D16b's take the
         * first line their line expression selects, and the substitution's group.
         */
        String read(List<String> logLines) {
            if (line == null) {
                Matcher m = regex.matcher(String.join("\n", logLines));
                return m.find() ? m.group(1) : null;
            }
            for (String l : logLines) {
                if (line.matcher(l).find()) {
                    Matcher m = regex.matcher(l);
                    return m.matches() ? m.group(1) : null;
                }
            }
            return null;
        }
    }

    private static JsonNode contract() throws Exception {
        try (InputStream in = StartLineContractTest.class.getResourceAsStream(RESOURCES + "readers.json")) {
            assertNotNull(in, "readers.json is missing from the test resources");
            return JSON.readTree(in);
        }
    }

    private static List<Reader> readers() throws Exception {
        List<Reader> readers = new ArrayList<>();
        for (JsonNode n : contract().path("readers")) {
            readers.add(new Reader(n));
        }
        assertEquals(3, readers.size(), "perf hub, the test beds and D16b: the readers this test knows");
        return readers;
    }

    private static List<String> resourceLines(String name) throws Exception {
        try (InputStream in = StartLineContractTest.class.getResourceAsStream(RESOURCES + name)) {
            assertNotNull(in, name + " is missing from the test resources");
            String text = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            return Arrays.asList(text.replace("\r\n", "\n").split("\n"));
        }
    }

    /** The message of the first jmeter.log line that holds " started: ", after JMeter's layout. */
    private static String startMessageOf(List<String> logLines) {
        for (String l : logLines) {
            int at = l.indexOf("LiveDashboardListener: ");
            if (at >= 0 && l.contains(" started: ")) {
                return l.substring(at + "LiveDashboardListener: ".length());
            }
        }
        return null;
    }

    // --- the real listener, as LiveDashboardListenerLifecycleTest starts it ---

    private static void loadProperties() throws Exception {
        File props = File.createTempFile("jmeter-start-line-test", ".properties");
        props.deleteOnExit();
        JMeterUtils.loadJMeterProperties(props.getAbsolutePath());
        JMeterUtils.setProperty(LiveDashboardListener.OPEN_BROWSER, "false");
    }

    @SuppressWarnings("unchecked")
    private static void clearLifecycleState() throws Exception {
        Field hosts = LiveDashboardListener.class.getDeclaredField("startedHosts");
        hosts.setAccessible(true);
        ((Set<String>) hosts.get(null)).clear();
        Field feeders = LiveDashboardListener.class.getDeclaredField("feeders");
        feeders.setAccessible(true);
        feeders.set(null, Collections.emptyMap());
        Field server = LiveDashboardListener.class.getDeclaredField("server");
        server.setAccessible(true);
        DashboardServer running = (DashboardServer) server.get(null);
        if (running != null) {
            running.stop();
        }
        server.set(null, null);
    }

    private static int freePort() throws Exception {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        }
    }

    /** JMeter 5.6.3's bin/log4j2.xml layout of jmeter.log. */
    private static final String JMETER_LAYOUT = "%d %p %c{1.}: %m%n";

    /**
     * Starts the real dashboard on a free port and returns the start line as JMeter's jmeter.log
     * holds it. The test classpath has two slf4j bindings (JMeter's log4j2 and slf4j-simple); with
     * log4j2 the listener's logger gets an appender with JMeter's own layout, so the line is read in
     * jmeter.log's very form; with slf4j-simple, which writes to System.err, the message is read from
     * there and given JMeter's layout's prefix.
     */
    private static String startLineOfARealStart(int port, String accessToken) throws Exception {
        loadProperties();
        JMeterUtils.setProperty(LiveDashboardListener.PORT, String.valueOf(port));
        JMeterUtils.setProperty(LiveDashboardListener.BIND_ADDRESS, "localhost");
        if (accessToken != null) {
            JMeterUtils.setProperty(LiveDashboardListener.ACCESS_TOKEN, accessToken);
        }
        boolean log4j = org.slf4j.LoggerFactory.getILoggerFactory().getClass().getName().toLowerCase().contains("log4j");
        String logger = LiveDashboardListener.class.getName();
        java.io.StringWriter log4jOut = new java.io.StringWriter();
        org.apache.logging.log4j.core.LoggerContext ctx = null;
        org.apache.logging.log4j.core.appender.WriterAppender appender = null;
        PrintStream originalErr = System.err;
        ByteArrayOutputStream captured = new ByteArrayOutputStream();
        LiveDashboardListener listener = new LiveDashboardListener();
        try {
            clearLifecycleState();
            if (log4j) {
                ctx = (org.apache.logging.log4j.core.LoggerContext) org.apache.logging.log4j.LogManager.getContext(false);
                org.apache.logging.log4j.core.config.Configuration config = ctx.getConfiguration();
                appender = org.apache.logging.log4j.core.appender.WriterAppender.newBuilder()
                        .setName("start-line-contract").setTarget(log4jOut)
                        .setLayout(org.apache.logging.log4j.core.layout.PatternLayout.newBuilder()
                                .withPattern(JMETER_LAYOUT).withConfiguration(config).build())
                        .build();
                appender.start();
                config.addAppender(appender);
                org.apache.logging.log4j.core.config.LoggerConfig own = new org.apache.logging.log4j.core.config.LoggerConfig(
                        logger, org.apache.logging.log4j.Level.INFO, false);
                own.addAppender(appender, org.apache.logging.log4j.Level.INFO, null);
                config.addLogger(logger, own);
                ctx.updateLoggers();
            } else {
                System.setErr(new PrintStream(captured, true, StandardCharsets.UTF_8.name()));
            }
            listener.testStarted("local");
            System.setErr(originalErr);
            listener.testEnded("local");
        } finally {
            System.setErr(originalErr);
            if (ctx != null) {
                ctx.getConfiguration().removeLogger(logger);
                ctx.updateLoggers();
                appender.stop();
            }
            clearLifecycleState();
            JMeterUtils.getJMeterProperties().remove(LiveDashboardListener.PORT);
            JMeterUtils.getJMeterProperties().remove(LiveDashboardListener.BIND_ADDRESS);
            JMeterUtils.getJMeterProperties().remove(LiveDashboardListener.ACCESS_TOKEN);
        }
        String text = log4j ? log4jOut.toString() : captured.toString(StandardCharsets.UTF_8.name());
        for (String l : text.replace("\r\n", "\n").split("\n")) {
            if (!l.contains(" started: ")) continue;
            if (log4j) return l;
            // slf4j-simple: "[thread] INFO <logger> - <message>"
            int at = l.indexOf(logger + " - ");
            if (at >= 0) return JMETER_LOG_PREFIX + l.substring(at + logger.length() + 3);
        }
        fail("the listener logged no line with ' started: ' while it started (" + (log4j ? "log4j2" : "slf4j-simple")
                + "):\n" + text);
        return null;
    }

    @Test
    void everyReaderReadsTheVersionAndTheAddressFromTheLineThisBuildLogs() throws Exception {
        int port = freePort();
        String line = startLineOfARealStart(port, null);
        for (Reader r : readers()) {
            String expected = "version".equals(r.takes) ? DashboardServer.PLUGIN_VERSION : "http://localhost:" + port;
            assertEquals(expected, r.read(List.of("2026-12-20 15:45:29,399 INFO c.j.l.p.LiveDashboardListener: "
                            + "========================================================", line)),
                    r.name + " reads its " + r.takes + " from the start line: " + line);
        }
    }

    /** The access link is printed on the start line; the beds print it, and D16b opens it. */
    @Test
    void theAccessLinkIsOnTheStartLineAsItsReadersReadIt() throws Exception {
        int port = freePort();
        String line = startLineOfARealStart(port, "generate");
        for (Reader r : readers()) {
            String read = r.read(List.of(line));
            if ("version".equals(r.takes)) {
                assertEquals(DashboardServer.PLUGIN_VERSION, read, r.name + ": " + line);
            } else {
                assertNotNull(read, r.name + " reads no address from: " + line);
                assertTrue(read.matches("http://localhost:" + port + "/\\?token=[0-9a-f]{48}"),
                        r.name + " reads the address with its access link, got " + read + " from: " + line);
            }
        }
    }

    /**
     * Worded as the real line in the committed jmeter.log: only the version and the address may
     * differ. So a rewording that the readers' expressions still happen to match fails too, and the
     * readers' copies of the example are refreshed on purpose.
     */
    @Test
    void theStartLineIsWordedAsTheCommittedRealLog() throws Exception {
        int port = freePort();
        String built = startLineOfARealStart(port, null);
        String builtMessage = built.substring(JMETER_LOG_PREFIX.length())
                .replace(DashboardServer.PLUGIN_VERSION, "<version>")
                .replace("http://localhost:" + port, "<address>");
        JsonNode example = contract().path("examples").get(0);
        String realMessage = startMessageOf(resourceLines(example.path("file").asText()))
                .replace(example.path("version").asText(), "<version>")
                .replace(example.path("address").asText(), "<address>");
        assertEquals(realMessage, builtMessage,
                "the start line is worded as in the committed jmeter.log (only the version and the address differ)");
    }

    /** Each reader reads the two committed real logs as readers.json says: the first matching line. */
    @Test
    void everyReaderReadsTheCommittedRealLogs() throws Exception {
        List<Reader> readers = readers();
        int examples = 0;
        for (JsonNode example : contract().path("examples")) {
            List<String> log = resourceLines(example.path("file").asText());
            for (Reader r : readers) {
                assertEquals(example.path(r.takes).asText(), r.read(log),
                        r.name + " over " + example.path("file").asText());
            }
            examples++;
        }
        assertEquals(2, examples);
    }
}
