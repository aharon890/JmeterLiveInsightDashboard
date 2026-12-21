// The LID suite, family L8 (scripts/suite/l8-settings.mjs, case history-panel): the listener's GUI panel
// headless, in JMeter's own class path. A plan's live.dashboard.window.max (seconds) is shown in the
// panel's Chart History Limit field (minutes) and saved back, as opening a plan in the JMeter GUI and
// saving it does. One line a value: "<seconds in the plan> <the field's text> <seconds saved back>".
//
//   java -Djava.awt.headless=true -cp "<jmeter>/lib/*<sep><jmeter>/lib/ext/*" groovy.ui.GroovyMain l8-panel.groovy <jmeter> <seconds>...
import org.apache.jmeter.util.JMeterUtils
import com.jmeterinsight.livedashboard.plugin.LiveDashboardListener
import com.jmeterinsight.livedashboard.plugin.LiveDashboardListenerGui

def home = args[0]
JMeterUtils.setJMeterHome(home)
JMeterUtils.loadJMeterProperties(home + '/bin/jmeter.properties')
JMeterUtils.initLocale()
def gui = new LiveDashboardListenerGui()
args.drop(1).each { seconds ->
    def inPlan = new LiveDashboardListener()
    inPlan.setProperty(LiveDashboardListener.MAX_RETENTION, seconds)
    gui.configure(inPlan)
    def shown = gui.maxRetentionField.getText()
    def saved = new LiveDashboardListener()
    gui.modifyTestElement(saved)
    println "${seconds} ${shown} ${saved.getPropertyAsString(LiveDashboardListener.MAX_RETENTION)}"
}
// made with love for performance testing
