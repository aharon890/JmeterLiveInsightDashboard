package com.jmeterinsight.livedashboard.tools;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

/**
 * scripts/perf/jmeter-aggregate.groovy, the calculator the checks take JMeter's numbers from, on a results file small
 * enough to work out by hand.
 *
 * <p>JMeter gives a transaction with a pause in it two throughputs. In the plan its result ends at start + elapsed +
 * idle; a row read back from the file has lost the idle time and ends at start + elapsed. The script gave the second
 * only, so a check of a number made in the plan expected too high a rate, by 29 % on one saved run (F-073).
 */
class JMeterCalculatorScriptTest {

    /** Two passes of a transaction, one after the other: 400 ms of work and a 600 ms pause, then 300 ms and 700 ms. */
    private static final String RESULTS = String.join("\n",
            "timeStamp,elapsed,label,responseCode,responseMessage,threadName,dataType,success,failureMessage,bytes,sentBytes,grpThreads,allThreads,URL,Latency,IdleTime,Connect",
            "1797980000000,400,TX pay,200,OK,T 1-1,,true,,2048,1024,1,1,null,0,600,0",
            "1797980000000,400,TX step card,200,OK,T 1-1,text,true,,2048,1024,1,1,null,0,0,0",
            "1797980001000,300,TX pay,200,OK,T 1-1,,false,,2048,1024,1,1,null,0,700,0",
            "1797980001000,300,TX step card,200,OK,T 1-1,text,false,,2048,1024,1,1,null,0,0,0", "");

    @TempDir
    static Path dir;

    private static JsonNode numbers;

    @BeforeAll
    static void calculateOnce() throws Exception {
        numbers = calculate("^TX step ");
    }

    @Test
    void testAPauseInATransactionIsInThePlansNumbersAndNotInTheFiles() {
        // In the plan: 2 results in the 2,000 ms from the first start to the last end.
        for (JsonNode plan : List.of(numbers.at("/plan/total"), numbers.at("/plan/samplers/TX pay"))) {
            assertEquals(2, plan.get("samples").asInt());
            assertEquals(1.0, plan.get("throughput").asDouble(), 1e-9);
            assertEquals(2.0, plan.get("receivedKBs").asDouble(), 1e-9);
            assertEquals(1.0, plan.get("sentKBs").asDouble(), 1e-9);
            assertEquals(350.0, plan.get("mean").asDouble(), 1e-9, "the pause is not in the elapsed time");
            assertEquals(50.0, plan.get("errorPct").asDouble(), 1e-9);
        }
        // From the file: the same 2 results in 1,300 ms.
        for (JsonNode file : List.of(numbers.at("/live/total"), numbers.at("/file/samplers/TX pay"))) {
            assertEquals(2, file.get("samples").asInt());
            assertEquals(2 / 1.3, file.get("throughput").asDouble(), 1e-9);
            assertEquals(4 / 1.3, file.get("receivedKBs").asDouble(), 1e-9);
        }
    }

    @Test
    void testTheStepsCountInTheFilesTotalAloneAndAreNamed() {
        assertEquals(4, numbers.at("/file/total/samples").asInt());
        for (String view : List.of("file", "plan")) {
            assertEquals(2, numbers.at("/" + view + "/samplers/TX step card/samples").asInt(), view);
        }
        for (String view : List.of("live", "plan")) {
            assertEquals(2, numbers.at("/" + view + "/total/samples").asInt(), view);
        }
        assertTrue(numbers.at("/live/samplers/TX step card").isMissingNode());
        assertEquals("{\"pattern\":\"^TX step \",\"labels\":[\"TX step card\"]}", numbers.get("steps").toString());
    }

    /**
     * The script as the gate runs it, in a Java of its own. Its JMeter home holds the one setting of JMeter's own file
     * that these numbers need: without it a row's time stamp is read as the sample's end.
     */
    private static JsonNode calculate(String steps) throws Exception {
        Path results = Files.write(dir.resolve("results.jtl"), RESULTS.getBytes(StandardCharsets.UTF_8));
        Files.createDirectories(dir.resolve("bin"));
        Files.write(dir.resolve("bin").resolve("jmeter.properties"),
                "sampleresult.timestamp.start=true\n".getBytes(StandardCharsets.UTF_8));
        File out = dir.resolve("numbers.json").toFile();
        File err = dir.resolve("calculator.err").toFile();
        ProcessBuilder java = new ProcessBuilder(
                Paths.get(System.getProperty("java.home"), "bin", "java").toString(), "-Xmx128m", "groovy.ui.GroovyMain",
                Paths.get("scripts", "perf", "jmeter-aggregate.groovy").toString(), results.toString(), steps)
                .redirectOutput(out).redirectError(err);
        java.environment().put("JMETER_HOME", dir.toString());
        java.environment().put("CLASSPATH", System.getProperty("java.class.path"));
        Process p = java.start();
        assertTrue(p.waitFor(60, TimeUnit.SECONDS), "the calculator ended within 60 s");
        assertEquals(0, p.exitValue(), new String(Files.readAllBytes(err.toPath()), StandardCharsets.UTF_8));
        return new ObjectMapper().readTree(out);
    }
}
