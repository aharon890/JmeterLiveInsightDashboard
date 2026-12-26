package com.jmeterinsight.livedashboard.server;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.jmeter.util.JMeterUtils;
import org.apache.jmeter.visualizers.StatGraphVisualizer;
import org.apache.jorphan.gui.RateRenderer;
import org.junit.jupiter.api.Test;

import java.io.File;
import java.lang.reflect.Method;
import java.text.Format;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * The list of rates and their texts that the page's tests are held to
 * ({@code tests/js-unit/data/jmeter-rates.json}, law F16) is JMeter's own: each text is made here again
 * by the classes of JMeter's Aggregate Report, the renderer of its Throughput column and the format its
 * "Save Table Data" writes that column with. The page is JavaScript and cannot call them, so without
 * this test the list would be somebody's reading of them.
 */
class JMeterRateTextsTest {

    private static final int THROUGHPUT = 10;

    private static Object columnOf(String method) throws Exception {
        Method m = StatGraphVisualizer.class.getDeclaredMethod(method);
        m.setAccessible(true);
        return ((Object[]) m.invoke(null))[THROUGHPUT];
    }

    @Test
    void everyTextOfTheListIsWhatJMetersAggregateReportWrites() throws Exception {
        File props = File.createTempFile("jmeter-test", ".properties");
        props.deleteOnExit();
        JMeterUtils.loadJMeterProperties(props.getAbsolutePath());
        RateRenderer cell = (RateRenderer) columnOf("getRenderers");
        Format saved = (Format) columnOf("getFormatters");

        JsonNode rates = new ObjectMapper().readTree(new File("tests/js-unit/data/jmeter-rates.json"));
        assertTrue(rates.size() > 200, rates.size() + " rates");
        for (JsonNode r : rates) {
            double perSecond = r.path(0).asDouble();
            cell.setValue(perSecond);
            assertEquals(cell.getText(), r.path(1).asText(), "the cell for " + perSecond);
            assertEquals(saved.format(perSecond), r.path(2).asText(), "the saved table for " + perSecond);
        }
    }
}
