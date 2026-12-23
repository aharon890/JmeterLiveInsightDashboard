// Coverage and mutation testing of the Java code that calculates, judges and serves (the master test plan's mission
// M-LID-SELFTEST-02): which lines and branches the Java tests reach (JaCoCo), and how many small changes of the code
// they notice (PIT). On demand only, like the perf harness: it is not a layer of any tier.
//
//   node scripts/mutation-test.mjs [--packages engine,server] [--threads N] [--out <dir>] [--no-coverage]
//        [--no-mutation] [--mutators DEFAULTS|STRONGER] [--classes <glob>[,<glob>]] [--skip-slow] [--unit-size N]
//
// Nothing in pom.xml: both tools run from the command line, so the build a user gets is untouched.
//   - Coverage: JaCoCo's Maven plugin by its coordinates (prepare-agent, then `mvn test`, then report). Every test runs,
//     the slow ones too. Per class: lines and branches covered, from JaCoCo's own CSV.
//   - Mutation: PIT's command-line runner with its JUnit 5 plugin, resolved from Maven Central into <out>/pit-tool
//     through a small pom of its own (only PIT's jars; the project's pom is not read for them). The tests run against
//     the project's own test classpath (`mvn dependency:build-classpath`), with the JUnit Platform launcher of the
//     project's own JUnit version. Mutated: the classes of the named packages under target/classes. --threads (default
//     4, at most 6, so other work on the machine keeps running). --unit-size (default 10) is how many mutants one
//     test process takes, so one large class (LiveAggregator) is shared among the threads instead of taking one.
//     --skip-slow leaves the @Tag("slow") tests out of the mutation run (coverage still runs them): the six waits of
//     DashboardServerTest cost about 28 s for every mutant they reach, and they test the idle timeout, not the
//     numbers. Use it for engine; for server they are the only tests of the idle timeout, so keep them.
// The time, measured 2026-12-23 on 6 threads: engine with --skip-slow about 8 minutes, server about
// 16 minutes with its slow tests (its tests start real HTTP servers and wait out idle timeouts).
//
// Writes <out>/coverage.json (per class), <out>/mutation.json (the scores per class and per package, and every mutant
// that survived or was not covered, with its line, method, mutator and description), <out>/survivors.md (the same as a
// table to read), and PIT's and JaCoCo's own reports (<out>/pit/, <out>/jacoco/). Default <out>: test-results/mutation.
// Exit 0 when the tools ran (the scores are figures, not a verdict), 1 when a tool failed, 2 on a wrong argument.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'com.jmeterinsight.livedashboard';
const PIT_VERSION = '1.31.0';
const PIT_JUNIT5_VERSION = '1.2.3';
const JACOCO_VERSION = '0.8.12';

function args(argv) {
  const o = { packages: ['engine', 'server'], threads: 4, out: path.join(ROOT, 'test-results', 'mutation'), coverage: true,
    mutation: true, mutators: 'DEFAULTS', classes: null, skipSlow: false, unitSize: 10 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => { if (i + 1 >= argv.length) usage(`${a} needs a value`); return argv[++i]; };
    if (a === '--packages') o.packages = v().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--threads') o.threads = Number(v());
    else if (a === '--out') o.out = path.resolve(v());
    else if (a === '--no-coverage') o.coverage = false;
    else if (a === '--no-mutation') o.mutation = false;
    else if (a === '--mutators') o.mutators = v();
    else if (a === '--classes') o.classes = v();
    else if (a === '--skip-slow') o.skipSlow = true;
    else if (a === '--unit-size') o.unitSize = Number(v());
    else usage(`unknown argument ${a}`);
  }
  if (!Number.isInteger(o.threads) || o.threads < 1 || o.threads > 6) usage('--threads is 1 to 6');
  if (!Number.isInteger(o.unitSize) || o.unitSize < 1) usage('--unit-size is a whole number above 0');
  if (!o.packages.length || o.packages.some((p) => !/^[a-z]+$/.test(p))) usage('--packages names packages under ' + BASE);
  return o;
}
function usage(msg) { console.error(`mutation-test: ${msg}`); process.exit(2); }

const MVN = process.platform === 'win32' ? 'mvn.cmd' : 'mvn';
function mvn(cwd, list, what) {
  const t0 = Date.now();
  const r = spawnSync(MVN, ['-B', '-q', ...list], { cwd, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) {
    console.error(`mutation-test: ${what} failed (mvn exit ${r.status})\n${(r.stdout || '').slice(-4000)}\n${(r.stderr || '').slice(-2000)}`);
    process.exit(1);
  }
  console.log(`  ${what}: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  return r;
}
const readCp = (f) => fs.readFileSync(f, 'utf8').trim().split(path.delimiter).filter(Boolean);
const javaExe = () => (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java');

function coverage(o) {
  const dir = path.join(o.out, 'jacoco');
  fs.mkdirSync(dir, { recursive: true });
  const exec = path.join(dir, 'jacoco.exec');
  mvn(ROOT, [`org.jacoco:jacoco-maven-plugin:${JACOCO_VERSION}:prepare-agent`, 'test',
    `org.jacoco:jacoco-maven-plugin:${JACOCO_VERSION}:report`, `-Djacoco.destFile=${exec}`, `-Djacoco.dataFile=${exec}`],
    'coverage (mvn test under JaCoCo)');
  // The report goal writes to target/site/jacoco (its output folder has no property): copied next to the data.
  fs.cpSync(path.join(ROOT, 'target', 'site', 'jacoco'), dir, { recursive: true });
  const rows = fs.readFileSync(path.join(dir, 'jacoco.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(','));
  // GROUP,PACKAGE,CLASS,INSTRUCTION_MISSED,INSTRUCTION_COVERED,BRANCH_MISSED,BRANCH_COVERED,LINE_MISSED,LINE_COVERED,...
  const classes = rows.map((c) => ({ package: c[1].replace(BASE + '.', ''), class: c[2], lines: { missed: +c[7], covered: +c[8] },
    branches: { missed: +c[5], covered: +c[6] } }));
  const sum = (list) => list.reduce((a, c) => ({ lm: a.lm + c.lines.missed, lc: a.lc + c.lines.covered, bm: a.bm + c.branches.missed,
    bc: a.bc + c.branches.covered }), { lm: 0, lc: 0, bm: 0, bc: 0 });
  const pct = (c, m) => (c + m ? Math.round((1000 * c) / (c + m)) / 10 : null);
  const packages = {};
  for (const p of [...new Set(classes.map((c) => c.package))]) {
    const s = sum(classes.filter((c) => c.package === p));
    packages[p] = { linePct: pct(s.lc, s.lm), branchPct: pct(s.bc, s.bm), lines: s.lc + s.lm, branches: s.bc + s.bm };
  }
  const out = { tool: `JaCoCo ${JACOCO_VERSION}`, packages, classes: classes.map((c) => ({ ...c,
    linePct: pct(c.lines.covered, c.lines.missed), branchPct: pct(c.branches.covered, c.branches.missed) })) };
  fs.writeFileSync(path.join(o.out, 'coverage.json'), JSON.stringify(out, null, 2) + '\n');
  for (const [p, v] of Object.entries(packages)) console.log(`  coverage ${p}: lines ${v.linePct} %, branches ${v.branchPct} %`);
}

function pitClasspath(o) {
  const dir = path.join(o.out, 'pit-tool');
  fs.mkdirSync(dir, { recursive: true });
  // The JUnit Platform launcher must be the project's own platform version (pitest-junit5-plugin 1.2 brings none).
  const testCp = readCp(path.join(o.out, 'test-classpath.txt'));
  const engine = testCp.map((f) => /junit-platform-engine-([0-9.]+)\.jar$/.exec(f)).find(Boolean);
  if (!engine) { console.error('mutation-test: no junit-platform-engine on the test classpath'); process.exit(1); }
  const dep = (g, a, v) => `<dependency><groupId>${g}</groupId><artifactId>${a}</artifactId><version>${v}</version></dependency>`;
  fs.writeFileSync(path.join(dir, 'pom.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<!-- Written by scripts/mutation-test.mjs: only the classpath of PIT's command-line runner. -->
<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>
<groupId>local.mutation-test</groupId><artifactId>pit-tool</artifactId><version>1</version><packaging>pom</packaging>
<dependencies>${dep('org.pitest', 'pitest-command-line', PIT_VERSION)}${dep('org.pitest', 'pitest-html-report', PIT_VERSION)}${dep('org.pitest', 'pitest-junit5-plugin', PIT_JUNIT5_VERSION)}${dep('org.junit.platform', 'junit-platform-launcher', engine[1])}</dependencies>
</project>
`);
  const cpFile = path.join(dir, 'classpath.txt');
  mvn(dir, ['dependency:build-classpath', `-Dmdep.outputFile=${cpFile}`], `PIT ${PIT_VERSION} resolved`);
  return { tool: readCp(cpFile), launcher: readCp(cpFile).filter((f) => /junit-platform-launcher/.test(f)) };
}

function mutation(o) {
  const pit = pitClasspath(o);
  const testCp = readCp(path.join(o.out, 'test-classpath.txt'));
  const classesDir = path.join(ROOT, 'target', 'classes'), testClassesDir = path.join(ROOT, 'target', 'test-classes');
  const cpFile = path.join(o.out, 'pit-classpath.txt');
  fs.writeFileSync(cpFile, [classesDir, testClassesDir, ...testCp, ...pit.launcher].join('\n') + '\n');
  const report = path.join(o.out, 'pit');
  fs.rmSync(report, { recursive: true, force: true });
  const targets = o.classes || o.packages.map((p) => `${BASE}.${p}.*`).join(',');
  const t0 = Date.now();
  const r = spawnSync(javaExe(), ['-Duser.timezone=UTC', '-cp', pit.tool.join(path.delimiter),
    'org.pitest.mutationtest.commandline.MutationCoverageReport',
    '--reportDir', report, '--targetClasses', targets, '--targetTests', `${BASE}.*`,
    '--sourceDirs', path.join(ROOT, 'src', 'main', 'java'), '--classPathFile', cpFile, '--mutableCodePaths', classesDir,
    '--threads', String(o.threads), '--outputFormats', 'XML,HTML,CSV', '--timestampedReports=false',
    '--mutators', o.mutators, '--timeoutConst', '10000', '--jvmArgs', '-Duser.timezone=UTC',
    '--mutationUnitSize', String(o.unitSize), ...(o.skipSlow ? ['--excludedGroups', 'slow'] : []),
    '--verbosity', 'QUIET_WITH_PROGRESS'],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  fs.writeFileSync(path.join(o.out, 'pit-console.txt'), (r.stdout || '') + (r.stderr || ''));
  if (r.status !== 0) { console.error(`mutation-test: PIT failed (exit ${r.status}); see ${path.join(o.out, 'pit-console.txt')}`); process.exit(1); }
  console.log(`  mutation (PIT, ${o.threads} threads): ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  summarise(o, path.join(report, 'mutations.xml'));
}

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function summarise(o, xmlFile) {
  const xml = fs.readFileSync(xmlFile, 'utf8');
  const tag = (m, t) => { const x = new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(m); return x ? unxml(x[1]) : null; };
  const mutants = [...xml.matchAll(/<mutation ([^>]*)>([\s\S]*?)<\/mutation>/g)].map((m) => ({
    status: /status='([A-Z_]+)'/.exec(m[1])[1], cls: tag(m[2], 'mutatedClass'), method: tag(m[2], 'mutatedMethod'),
    line: Number(tag(m[2], 'lineNumber')), mutator: (tag(m[2], 'mutator') || '').replace(/^.*\./, ''), description: tag(m[2], 'description'),
    killingTest: tag(m[2], 'killingTest') }));
  const score = (list) => {
    const n = list.length, killed = list.filter((m) => ['KILLED', 'TIMED_OUT', 'MEMORY_ERROR', 'RUN_ERROR'].includes(m.status)).length;
    const noCov = list.filter((m) => m.status === 'NO_COVERAGE').length, survived = list.filter((m) => m.status === 'SURVIVED').length;
    return { mutants: n, killed, survived, noCoverage: noCov, scorePct: n ? Math.round((1000 * killed) / n) / 10 : null,
      testStrengthPct: n - noCov ? Math.round((1000 * killed) / (n - noCov)) / 10 : null };
  };
  const pkgOf = (c) => c.replace(BASE + '.', '').split('.')[0], short = (c) => c.replace(/^.*\./, '');
  const packages = {}, classes = {};
  for (const p of [...new Set(mutants.map((m) => pkgOf(m.cls)))]) packages[p] = score(mutants.filter((m) => pkgOf(m.cls) === p));
  for (const c of [...new Set(mutants.map((m) => m.cls.replace(/\$.*$/, '')))].sort()) classes[short(c)] = score(mutants.filter((m) => m.cls.replace(/\$.*$/, '') === c));
  const left = mutants.filter((m) => m.status === 'SURVIVED' || m.status === 'NO_COVERAGE')
    .sort((a, b) => a.cls.localeCompare(b.cls) || a.line - b.line || a.mutator.localeCompare(b.mutator))
    .map((m) => ({ package: pkgOf(m.cls), class: short(m.cls), line: m.line, method: m.method, mutator: m.mutator, status: m.status,
      description: m.description }));
  const out = { tool: `PIT ${PIT_VERSION} (pitest-junit5-plugin ${PIT_JUNIT5_VERSION})`, mutators: o.mutators, threads: o.threads,
    slowTests: o.skipSlow ? 'left out' : 'run', all: score(mutants), packages, classes, left };
  fs.writeFileSync(path.join(o.out, 'mutation.json'), JSON.stringify(out, null, 2) + '\n');
  const md = ['| Package | Class | Line | Method | Mutator | Status | What changed |', '|---|---|---|---|---|---|---|',
    ...left.map((m) => `| ${m.package} | ${m.class} | ${m.line} | ${m.method} | ${m.mutator} | ${m.status} | ${m.description} |`)];
  fs.writeFileSync(path.join(o.out, 'survivors.md'), md.join('\n') + '\n');
  for (const [p, s] of Object.entries(packages)) console.log(`  mutation ${p}: ${s.killed} of ${s.mutants} killed (${s.scorePct} %), ${s.survived} survived, ${s.noCoverage} not covered`);
}

const o = args(process.argv.slice(2));
fs.mkdirSync(o.out, { recursive: true });
console.log(`mutation-test: ${o.packages.join(', ')} -> ${path.relative(ROOT, o.out) || o.out}`);
if (o.coverage) coverage(o);
mvn(ROOT, ['test-compile', 'dependency:build-classpath', `-Dmdep.outputFile=${path.join(o.out, 'test-classpath.txt')}`], 'test classes and their classpath');
if (o.mutation) mutation(o);
