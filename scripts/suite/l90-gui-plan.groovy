// The LID suite, family L90 (scripts/suite/l90-package.mjs): what a user does in the JMeter GUI after copying the
// released jar into lib/ext, headless, in that JMeter's own class path: look the listener up in JMeter's Listener menu
// and save a plan that holds it with its panel as it opens. The plan's samplers are fixed: two threads, <loops> loops,
// three script samplers of set durations, the last one failing, so every count is known before the run.
// Prints "menu <TAB> <label> <TAB> <class>" for every entry of JMeter's Listener menu.
//
//   java -Djava.awt.headless=true -cp "<jmeter>/lib/*<sep><jmeter>/lib/ext/*" groovy.ui.GroovyMain l90-gui-plan.groovy <jmeter> <plan to write> <loops>
import org.apache.jmeter.control.LoopController
import org.apache.jmeter.control.gui.LoopControlPanel
import org.apache.jmeter.control.gui.TestPlanGui
import org.apache.jmeter.gui.util.MenuFactory
import org.apache.jmeter.protocol.java.sampler.JSR223Sampler
import org.apache.jmeter.save.SaveService
import org.apache.jmeter.testbeans.gui.TestBeanGUI
import org.apache.jmeter.testelement.TestElement
import org.apache.jmeter.testelement.TestPlan
import org.apache.jmeter.threads.ThreadGroup
import org.apache.jmeter.threads.gui.ThreadGroupGui
import org.apache.jmeter.util.JMeterUtils
import org.apache.jorphan.collections.ListedHashTree

def (home, planFile, loops) = [args[0], args[1], args[2] as int]
JMeterUtils.setJMeterHome(home)
JMeterUtils.loadJMeterProperties(home + '/bin/jmeter.properties')
JMeterUtils.initLocale()

// JMeter's own menu, built from the classes it finds in lib/ext
MenuFactory.getMenuMap().get(MenuFactory.LISTENERS).each { println "menu\t${it.label}\t${it.className}" }

def named = { element, name, gui, test ->
    element.setName(name)
    element.setProperty(TestElement.GUI_CLASS, gui)
    element.setProperty(TestElement.TEST_CLASS, test)
    element
}
def plan = named(new TestPlan(), 'L90 as installed', TestPlanGui.name, TestPlan.name)
def group = named(new ThreadGroup(), 'users', ThreadGroupGui.name, ThreadGroup.name)
def loop = named(new LoopController(), 'loop', LoopControlPanel.name, LoopController.name)
loop.setLoops(loops); loop.setContinueForever(false)
group.setSamplerController(loop); group.setNumThreads(2); group.setRampUp(0)

def tree = new ListedHashTree()
def inPlan = tree.add(plan)
// The panel as it opens, saved: what "Add > Listener > Live Insight Dashboard" and File > Save write
def guiClass = Class.forName('com.jmeterinsight.livedashboard.plugin.LiveDashboardListenerGui')
def listenerGui = guiClass.getDeclaredConstructor().newInstance()
listenerGui.clearGui()
def listener = listenerGui.createTestElement()
listener.setName(listenerGui.getStaticLabel())
inPlan.add(listener)
def inGroup = inPlan.add(group)
[['home page', 60, true], ['search', 140, true], ['checkout', 30, false]].each { name, ms, ok ->
    def s = named(new JSR223Sampler(), name, TestBeanGUI.name, JSR223Sampler.name)
    s.setProperty('scriptLanguage', 'groovy')
    s.setProperty('cacheKey', 'true')
    s.setProperty('script', "Thread.sleep(${ms}); SampleResult.setSuccessful(${ok}); SampleResult.setResponseCode('${ok ? 200 : 500}'); SampleResult.setResponseMessage('${ok ? 'OK' : 'Internal Server Error'}')")
    inGroup.add(s)
}
new File(planFile).withOutputStream { SaveService.saveTree(tree, it) }
println "plan\t${planFile}"
System.exit(0)
// made with love for performance testing
