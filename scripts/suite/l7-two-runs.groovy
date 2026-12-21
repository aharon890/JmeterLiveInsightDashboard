// The LID suite, family L7 (scripts/suite/l7-lifecycle.mjs, case second-run): a second run in the same JMeter.
// JMeter's GUI runs every Start in the JVM it already has, with a new StandardJMeterEngine each time and the
// plugin's static state from the run before. A window cannot be opened here (headless, no desktop), so this
// drives JMeter's own engine the way the GUI's Start does: the plan loaded with SaveService, its GUI-only
// elements converted as the non-GUI start converts them, a results file of its own a run, the engine's run()
// to its end, then the next run in the same JVM. JMeter.isNonGUI() is false here, as in the GUI.
//
//   java -Djava.awt.headless=true -Dlog4j.configurationFile=<jmeter>/bin/log4j2.xml -Djmeter.logfile=<dir>/jmeter.log
//        -cp "<jmeter>/lib/*<sep><jmeter>/lib/ext/*" groovy.ui.GroovyMain l7-two-runs.groovy <jmeter> <plan.jmx> <dir> <runs> [k=v ...]
//
// k=v are JMeter properties (as -J), set before the first run; testPlanName.<n>=<name> names run n. Before
// run n (n > 1) it waits for the file <dir>/go-run<n>, so the suite decides the moment the next run starts.
// Prints "L7 run <n> start <ms>" and "L7 run <n> end <ms>" to stdout.
import org.apache.jmeter.JMeter
import org.apache.jmeter.engine.StandardJMeterEngine
import org.apache.jmeter.reporters.ResultCollector
import org.apache.jmeter.save.SaveService
import org.apache.jmeter.services.FileServer
import org.apache.jmeter.util.JMeterUtils
import org.apache.jorphan.collections.HashTree

def home = args[0]
def plan = new File(args[1]).getAbsoluteFile()
def dir = new File(args[2]).getAbsoluteFile()
int runs = args[3] as int
JMeterUtils.setJMeterHome(home)
JMeterUtils.loadJMeterProperties(home + '/bin/jmeter.properties')
JMeterUtils.initLocale()
def names = [:]
args.drop(4).each { kv ->
    int i = kv.indexOf('=')
    def k = kv.substring(0, i); def v = kv.substring(i + 1)
    if (k.startsWith('testPlanName.')) names[k.substring('testPlanName.'.length()) as int] = v
    else JMeterUtils.setProperty(k, v)
}
SaveService.loadProperties()
for (int run = 1; run <= runs; run++) {
    if (run > 1) {
        def go = new File(dir, "go-run${run}")
        while (!go.exists()) Thread.sleep(50)
    }
    if (names[run]) JMeterUtils.setProperty('testPlanName', names[run])
    FileServer.getFileServer().setBaseForScript(plan)
    HashTree tree = SaveService.loadTree(plan)
    JMeter.convertSubTree(tree, false)
    def rc = new ResultCollector()
    rc.setFilename(new File(dir, "results-run${run}.jtl").getPath())
    tree.add(tree.getArray()[0], rc)
    def engine = new StandardJMeterEngine()
    engine.configure(tree)
    println "L7 run ${run} start ${System.currentTimeMillis()}"
    System.out.flush()
    engine.run()
    println "L7 run ${run} end ${System.currentTimeMillis()}"
    System.out.flush()
}
// made with love for performance testing
