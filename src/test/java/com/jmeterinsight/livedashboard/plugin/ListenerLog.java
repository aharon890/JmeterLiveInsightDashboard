package com.jmeterinsight.livedashboard.plugin;

import org.apache.logging.log4j.Level;
import org.apache.logging.log4j.LogManager;
import org.apache.logging.log4j.core.LoggerContext;
import org.apache.logging.log4j.core.appender.WriterAppender;
import org.apache.logging.log4j.core.config.Configuration;
import org.apache.logging.log4j.core.config.LoggerConfig;
import org.apache.logging.log4j.core.layout.PatternLayout;

import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;

/**
 * What the listener, or another class, logs while something runs, one entry a line. The test classpath has two slf4j
 * bindings (JMeter's log4j2 and slf4j-simple). With log4j2 the listener's logger gets an appender with
 * JMeter's own layout, so a line reads as in {@code jmeter.log}; slf4j-simple writes to
 * {@code System.err}, which is swapped meanwhile.
 */
public final class ListenerLog {

    public interface Action {
        void run() throws Exception;
    }

    /** JMeter 5.6.3's bin/log4j2.xml layout of jmeter.log. */
    private static final String JMETER_LAYOUT = "%d %p %c{1.}: %m%n";
    private static final String LOGGER = LiveDashboardListener.class.getName();

    static final boolean LOG4J =
            org.slf4j.LoggerFactory.getILoggerFactory().getClass().getName().toLowerCase().contains("log4j");

    private ListenerLog() {}

    static String[] during(Action action) throws Exception {
        return during(LOGGER, action);
    }

    public static String[] during(String logger, Action action) throws Exception {
        String text = LOG4J ? withLog4j(logger, action) : withSimple(action);
        return text.replace("\r\n", "\n").split("\n");
    }

    private static String withLog4j(String logger, Action action) throws Exception {
        StringWriter out = new StringWriter();
        LoggerContext ctx = (LoggerContext) LogManager.getContext(false);
        Configuration config = ctx.getConfiguration();
        WriterAppender appender = WriterAppender.newBuilder().setName("listener-log").setTarget(out)
                .setLayout(PatternLayout.newBuilder().withPattern(JMETER_LAYOUT).withConfiguration(config).build())
                .build();
        appender.start();
        config.addAppender(appender);
        LoggerConfig own = new LoggerConfig(logger, Level.INFO, false);
        own.addAppender(appender, Level.INFO, null);
        config.addLogger(logger, own);
        ctx.updateLoggers();
        try {
            action.run();
        } finally {
            config.removeLogger(logger);
            ctx.updateLoggers();
            appender.stop();
        }
        return out.toString();
    }

    private static String withSimple(Action action) throws Exception {
        PrintStream originalErr = System.err;
        ByteArrayOutputStream captured = new ByteArrayOutputStream();
        System.setErr(new PrintStream(captured, true, StandardCharsets.UTF_8.name()));
        try {
            action.run();
        } finally {
            System.setErr(originalErr);
        }
        return captured.toString(StandardCharsets.UTF_8.name());
    }
}
