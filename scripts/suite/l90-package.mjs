// The LID suite, family L90: the package (the master test plan's mission M-LID-INSTALL-01). A published release as a
// user meets it: the files on GitHub, the licences inside the jar, the README's install on a clean JMeter, a build from
// the release's own source, the README's Docker command and the documentation site.
//
//   node scripts/suite/l90-package.mjs [--tag v<version>] [--old v<version>] [--jar <file>] [--out <dir>]
//        [--groups files,licences,install,build,docker,github,site] [--mission <id>] [--version <text>] [--scope <text>]
//   node scripts/suite/l90-package.mjs --judge <dir>       judge a saved run again
//   node scripts/suite/l90-package.mjs --self-test <dir>   red proof over a saved run, see below
//
// On demand, after a release (it needs the network, `gh`, git, Maven, a JDK and Chromium). Every group runs unless
// --groups says otherwise; `docker` builds an image and runs JMeter in it twice, about 2 minutes with the image cached.
// --tag: the release (default: v and pom.xml's version). --old: an earlier release, left beside the new one in the
// two-jars case (default: the published release before it). --jar: judge this file in place of the release's jar.
//
// The oracles:
//   files     the tag: its build on this machine, its files; GitHub's own digest; the release notes' sum
//   licences  apache.org's LICENSE-2.0.txt; npm's package of the ECharts version NOTICE names, and of its zrender
//   install   README.md "Install" and "Use"; docs/FEATURES.md on the port; JMeter's Aggregate Report over the same run
//             (scripts/perf/jmeter-aggregate.groovy, compared by scripts/lib/dashboard-vs-jmeter.groovy)
//   build     docs/Instructions.md on scripts/build.sh
//   docker    README.md's `./scripts/run-docker-dashboard.sh`, run from the source archive, ended with Ctrl-C
//   github    the release, docs/SECURITY.md's way to report, every link of README.md, docs/ and the release notes
//   site      docs/index.html (docsify) served on 127.0.0.1: every page its links lead to, in headless Chromium
//
// A known difference names its candidate (`known`): it still counts as failed and leaves the exit code alone; once it
// has gone the check fails without `known`, so somebody takes it out.
//
// Red proof: --self-test judges a saved run unchanged first (nothing may move), then once for each check with that
// check's own fact spoiled (it must go red, and no other check may move), then each known difference as if it were
// repaired (the check must fail as gone). --jar with another file is the planted fault for real.
//
// JMeter comes from JMETER_HOME or the project's apache-jmeter-*; the runs use copies under --out whose lib/ext holds
// JMeter's own jars and the tested jar only. Ports: 7566 for the README's case and the Docker helper (skipped when it
// is held), else from 49600 (L90_BASE_PORT), on loopback only; the Docker helper of 1.7.0 and older publishes 7566 on
// every interface. `open`/`xdg-open` is a stub that records the address, so no browser window opens. On Windows that
// check and the Ctrl-C of the Docker helper are skipped (no stub for rundll32, no signal to send).
//
// Writes <out>/data.json, <out>/results.jsonl (format F3, suite lid, family L90, the summary last) and a folder a run.
// Exit 0 when every check passed, was skipped or failed only as a known difference, 1 on any other failure, 2 when it
// could not run.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { jmeterHome, javaExe, freeRange, canBind, tcpOpen, request, catchup } from './l8-settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '..', '..');
const REPO = 'aharon890/JmeterLiveInsightDashboard';
const WIN = process.platform === 'win32';
const argv = process.argv.slice(2);
const opt = (name, dflt = null) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : dflt; };
const GROUPS = ['files', 'licences', 'install', 'build', 'docker', 'github', 'site'];
const saved = opt('--judge') || opt('--self-test');
const OUT = path.resolve(saved || opt('--out', path.join(PROJECT, 'test-results', 'l90-package')));
const groups = opt('--groups') ? opt('--groups').split(',').map((g) => g.trim()) : GROUPS;
const pomVersion = (fs.readFileSync(path.join(PROJECT, 'pom.xml'), 'utf8').match(/<artifactId>jmeter-live-dashboard<\/artifactId>\s*<version>([^<]+)</) || [])[1];
const TAG = opt('--tag', `v${pomVersion}`);
const VERSION = TAG.replace(/^v/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const noCr = (b) => Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
const list = (a, n = 6) => (a.length ? a.slice(0, n).join(', ') + (a.length > n ? ` and ${a.length - n} more` : '') : 'none');
const die = (m) => { console.error(`l90: ${m}`); process.exit(2); };

// ---------------------------------------------------------------------------------------------- running and fetching
function run(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...o });
  if (r.error) die(`${cmd}: ${r.error.message}`);
  return r;
}
function must(cmd, args, o = {}) {
  const r = run(cmd, args, o);
  if (r.status !== 0) die(`${cmd} ${args.join(' ')}: exit ${r.status}: ${String(r.stderr || r.stdout).slice(0, 400)}`);
  return r.stdout;
}
const gh = (call) => JSON.parse(must('gh', ['api', call]));
async function download(url) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url, { signal: AbortSignal.timeout(60000) }); if (r.ok) return Buffer.from(await r.arrayBuffer()); if (i > 1) die(`${url}: ${r.status}`); } catch (e) { if (i > 1) die(`${url}: ${e.message}`); }
    await sleep(2000);
  }
}
async function answer(url) {
  for (let i = 0; ; i++) {
    try { return (await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000) })).status; } catch (e) { if (i) return String((e.cause && e.cause.code) || e.message); }
  }
}
// The files of a jar, name -> bytes (the zip's central directory, stored or deflated entries).
function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  const files = new Map();
  for (let i = 0, p = buf.readUInt32LE(e + 16); i < buf.readUInt16LE(e + 10); i++) {
    const [method, size, n, x, c, at] = [buf.readUInt16LE(p + 10), buf.readUInt32LE(p + 20), buf.readUInt16LE(p + 28), buf.readUInt16LE(p + 30), buf.readUInt16LE(p + 32), buf.readUInt32LE(p + 42)];
    const name = buf.toString('utf8', p + 46, p + 46 + n);
    const from = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
    const raw = buf.subarray(from, from + size);
    if (!name.endsWith('/')) files.set(name, method === 8 ? zlib.inflateRawSync(raw) : raw);
    p += 46 + n + x + c;
  }
  return files;
}
function untar(tgz, dest) {
  fs.rmSync(dest, { recursive: true, force: true }); fs.mkdirSync(dest, { recursive: true });
  must('tar', ['-xzf', path.basename(tgz), '-C', path.relative(path.dirname(tgz), dest).split(path.sep).join('/')], { cwd: path.dirname(tgz) });
  return path.join(dest, fs.readdirSync(dest).find((n) => fs.statSync(path.join(dest, n)).isDirectory()));
}
const walk = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')]));

// ------------------------------------------------------------------------------------------------- the release
const work = (...p) => path.join(OUT, ...p);
let rel; // { release, asset, jarFile, jar: Map, src: the source archive's folder, notes }
async function getRelease() {
  fs.mkdirSync(work('download'), { recursive: true });
  const release = gh(`repos/${REPO}/releases/tags/${TAG}`);
  const asset = release.assets.find((a) => /^jmeter-live-dashboard-.*\.jar$/.test(a.name));
  if (!asset) die(`${TAG} has no jar`);
  const jarFile = work('download', asset.name);
  if (opt('--jar')) fs.copyFileSync(opt('--jar'), jarFile); else fs.writeFileSync(jarFile, await download(asset.browser_download_url));
  const tgz = work('download', 'source.tar.gz');
  fs.writeFileSync(tgz, await download(`https://github.com/${REPO}/archive/refs/tags/${TAG}.tar.gz`));
  rel = { release, asset, jarFile, jar: unzip(fs.readFileSync(jarFile)), src: untar(tgz, work('source')), notes: release.body.replace(/\r/g, '') };
}
// The release's source built here, in a copy, once.
let builtJar = null;
function build() {
  if (builtJar) return builtJar;
  const dir = work('build'); fs.rmSync(dir, { recursive: true, force: true }); fs.cpSync(rel.src, dir, { recursive: true });
  must('mvn', ['-q', '-B', 'package', '-DskipTests'], { cwd: dir, shell: WIN });
  const name = fs.readdirSync(path.join(dir, 'target')).find((n) => /^jmeter-live-dashboard-[\d.]+\.jar$/.test(n));
  if (!name) die('the build wrote no jar');
  builtJar = path.join(dir, 'target', name);
  return builtJar;
}

const collect = {
  files() {
    const bytes = fs.readFileSync(rel.jarFile); const built = unzip(fs.readFileSync(build()));
    const names = [...rel.jar.keys()]; const classes = names.filter((n) => n.endsWith('.class'));
    const same = (n) => built.has(n) && rel.jar.get(n).equals(built.get(n)); const sameText = (n) => built.has(n) && noCr(rel.jar.get(n)).equals(noCr(built.get(n)));
    const isText = (n) => !n.endsWith('.class') && n !== 'META-INF/MANIFEST.MF';
    const manifest = rel.jar.get('META-INF/MANIFEST.MF').toString('utf8');
    must('git', ['rev-parse', '--verify', `${TAG}^{commit}`], { cwd: PROJECT });
    const tree = must('git', ['ls-tree', '-r', TAG], { cwd: PROJECT }).trim().split('\n').map((l) => l.match(/^(\d+) \w+ (\w+)\t(.*)$/)).filter(Boolean).filter((m) => m[1] !== '120000');
    const blob = (b) => crypto.createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
    // .gitattributes gives a .bat Windows line ends in the archive; the tag holds it without.
    const archived = (n) => { const b = fs.readFileSync(path.join(rel.src, n)); return /\.(bat|cmd)$/.test(n) ? noCr(b) : b; };
    const here = new Set(walk(rel.src));
    // Upper case only: the page has its own words with "-snapshot".
    const traces = names.filter((n) => /\/Users\/|\/home\/\w|\b[A-Za-z]:\\(?:Users|Work|Dev|Projects?)\b|-SNAPSHOT/.test(rel.jar.get(n).toString('latin1')));
    return { size: bytes.length, sha: sha256(bytes), assetSize: rel.asset.size, digest: (rel.asset.digest || '').replace('sha256:', ''), assetName: rel.asset.name,
      notesSum: (rel.notes.match(/\b[0-9a-f]{64}\b/) || [null])[0], notesName: rel.notes.includes(rel.asset.name),
      only: { release: names.filter((n) => !built.has(n)), build: [...built.keys()].filter((n) => !rel.jar.has(n)) }, count: names.length,
      classes: classes.length, classesDiffer: classes.filter((n) => !same(n)), manifestDiffers: !sameText('META-INF/MANIFEST.MF'),
      texts: names.filter(isText).length, textsDiffer: names.filter((n) => isText(n) && !sameText(n)), lineEnds: names.filter((n) => isText(n) && !same(n) && sameText(n)).length,
      majors: [...new Set(classes.map((n) => rel.jar.get(n).readUInt16BE(6)))], foreign: classes.filter((n) => !n.startsWith('com/jmeterinsight/livedashboard/')),
      version: (manifest.match(/^Implementation-Version: (.*?)\r?$/m) || [])[1], traces,
      archive: { files: tree.length, missing: tree.filter((m) => !here.has(m[3])).map((m) => m[3]), differ: tree.filter((m) => here.has(m[3]) && blob(archived(m[3])) !== m[2]).map((m) => m[3]),
        scripts: tree.filter((m) => /^scripts\/[^/]+\.sh$/.test(m[3])).length, notRunnable: WIN ? [] : tree.filter((m) => /^scripts\/[^/]+\.sh$/.test(m[3]) && !(fs.statSync(path.join(rel.src, m[3])).mode & 0o100)).map((m) => m[3]) } };
  },
  async licences() {
    const text = (n) => (rel.jar.has(n) ? noCr(rel.jar.get(n)) : Buffer.alloc(0));
    const notice = text('META-INF/NOTICE').toString('utf8'); const v = (notice.match(/ECharts (\d+\.\d+\.\d+)/) || [])[1] || null;
    const npm = async (name, version) => {
      const meta = JSON.parse(await download(`https://registry.npmjs.org/${name}/${version}`)); const file = work('download', `${name}-${version}.tgz`); const b = await download(meta.dist.tarball);
      if (`sha512-${crypto.createHash('sha512').update(b).digest('base64')}` !== meta.dist.integrity) die(`${name} ${version}: not the bytes npm names`);
      fs.writeFileSync(file, b); return untar(file, work('npm', name));
    };
    let ec = null; const bundled = [];
    if (v) {
      ec = await npm('echarts', v); const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
      const zv = JSON.parse(read(ec, 'package.json')).dependencies.zrender; const zr = await npm('zrender', zv);
      const texts = [...fs.readdirSync(path.join(ec, 'licenses')).map((n) => [n.replace(/^LICENSE-/, '') + ' (inside ECharts)', read(ec, 'licenses', n)]), [`zrender ${zv}`, read(zr, 'LICENSE')]];
      // BSD's second condition: a binary copy carries the copyright line, the conditions and the disclaimer. A copyright
      // line alone (the minified file keeps one of ZRender's) is not that, so the whole text is looked for, spacing aside.
      const flat = (s) => s.replace(/\s+/g, ' ').trim(); const all = [...rel.jar.values()].map((b) => flat(b.toString('latin1')));
      for (const [name, t] of texts) {
        const copyright = (t.match(/^.*Copyright \D*\d{4}.*$/m) || [''])[0].trim(); const terms = flat(t.slice(t.indexOf('Redistribution and use')));
        bundled.push({ name, copyright, line: all.some((f) => f.includes(flat(copyright))), terms: all.some((f) => f.includes(terms)) });
      }
    }
    return { license: sha256(text('META-INF/LICENSE')), apache: sha256(noCr(await download('https://www.apache.org/licenses/LICENSE-2.0.txt'))),
      notice: sha256(text('META-INF/NOTICE')), tagNotice: sha256(noCr(fs.readFileSync(path.join(rel.src, 'NOTICE')))), echarts: v,
      script: sha256(text('dashboard/echarts.min.js')), npmScript: ec ? sha256(noCr(fs.readFileSync(path.join(ec, 'dist', 'echarts.min.js')))) : null, bundled };
  },
  async install() {
    const base = jmeterHome(); const java = javaExe(); const BASE = Number(process.env.L90_BASE_PORT || 49600); let next = BASE;
    const port = async () => { while (!(await freeRange(next, 3))) next += 3; next += 3; return next - 3; };
    const homes = work('homes'); fs.rmSync(homes, { recursive: true, force: true }); fs.mkdirSync(homes, { recursive: true });
    const home = (name, jars) => {
      const h = path.join(homes, name); fs.cpSync(base, h, { recursive: true, mode: fs.constants.COPYFILE_FICLONE, filter: (f) => !/[\\/](docs|printable_docs|licenses|examples)$/.test(f) });
      const ext = path.join(h, 'lib', 'ext');
      for (const n of fs.readdirSync(ext)) if (n.endsWith('.jar') && !n.startsWith('ApacheJMeter_')) fs.rmSync(path.join(ext, n));
      for (const j of jars) fs.copyFileSync(j, path.join(ext, path.basename(j)));
      return h;
    };
    const stubDir = work('stub'); const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
    if (!WIN) { fs.mkdirSync(stubDir, { recursive: true }); fs.writeFileSync(path.join(stubDir, opener), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$OPEN_LOG"\n', { mode: 0o755 }); }
    // One run of JMeter: its log, the lines on stderr, the final catch-up, its status answers, the page.
    const jmeter = async (name, h, plan, p, props, o = {}) => {
      const dir = work('runs', name); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); const file = path.join(dir, 'plan.jmx');
      fs.writeFileSync(file, fs.readFileSync(plan, 'utf8').replace(/(live\.dashboard\.port">)\d+/g, `$1${p}`));
      const args = ['-n', '-t', file, '-l', path.join(dir, 'results.jtl'), '-j', path.join(dir, 'jmeter.log'), '-Jjmeterengine.nongui.port=0', '-Jlive.dashboard.idle.timeout=4', ...(o.open && !WIN ? [] : ['-Jlive.dashboard.open.browser=false']), ...props];
      const env = { ...process.env, JVM_ARGS: '-Duser.timezone=UTC', PATH: WIN ? process.env.PATH : stubDir + path.delimiter + process.env.PATH, OPEN_LOG: path.join(dir, 'opened.txt'), JMETER_HOME: h };
      const outFile = fs.openSync(path.join(dir, 'console.txt'), 'w'); const byScript = o.script && !WIN;
      const child = spawn(byScript ? path.join(h, 'bin', 'jmeter') : java, byScript ? args : ['-Duser.timezone=UTC', ...(o.jvm || []), '-jar', path.join(h, 'bin', 'ApacheJMeter.jar'), ...args], { cwd: dir, env, stdio: ['ignore', outFile, outFile], windowsHide: true });
      let code; child.on('exit', (c) => { code = c === null ? 'killed' : c; }); const got = { port: p, status: null, final: null };
      for (let i = 0; i < 400 && code === undefined; i++) {
        if (o.watch !== false && !got.final) {
          const s = await request('127.0.0.1', p, '/api/status', { timeout: 1000 });
          if (s && s.status === 200) {
            const j = JSON.parse(s.body);
            if (!got.status) { got.status = j; if (o.whileUp) Object.assign(got, await o.whileUp(p)); }
            if (j.testRunning === false) got.final = await catchup('127.0.0.1', p);
          }
        }
        await sleep(150);
      }
      if (code === undefined) { child.kill(); await sleep(1500); if (code === undefined) child.kill('SIGKILL'); code = 'still up after 60 s'; }
      fs.closeSync(outFile);
      const read = (n) => (fs.existsSync(path.join(dir, n)) ? fs.readFileSync(path.join(dir, n), 'utf8') : ''); const log = read('jmeter.log'); const con = read('console.txt');
      const start = log.match(/Live Dashboard (\S+) started: (\S+)/);
      if (got.final) fs.writeFileSync(path.join(dir, 'final.json'), JSON.stringify(got.final));
      return { ...got, final: !!got.final, exit: code, started: start ? { version: start[1], address: start[2] } : null, unresolved: /CannotResolveClassException.*LiveDashboardListener/.test(log + con),
        copies: (log.match(/more than one copy of the plugin[^\n]*This run uses (\S+) \(version ([^)]+)\); also there: ([^\n]*?)\. Remove/) || []).slice(1), copiesOnConsole: /more than one copy of the plugin/.test(con),
        opened: read('opened.txt').trim().split('\n').filter(Boolean), rows: Math.max(0, read('results.jtl').trim().split('\n').length - 1), dir };
    };
    // Windows has no lsof: netstat's rows whose far end is port 0 are the listening ones, in any language of Windows
    const heard = (p) => ['TCP', 'TCPv6'].flatMap((k) => (run('netstat', ['-ano', '-p', k]).stdout || '').split(/\r?\n/)).map((l) => l.trim().split(/\s+/)).filter((c) => c.length > 3 && c[1].endsWith(`:${p}`) && c[2].endsWith(':0')).map((c) => c[1]);
    const listen = (p) => (WIN ? [...new Set(heard(p))] : [...new Set((run('lsof', ['-nP', `-iTCP:${p}`, '-sTCP:LISTEN', '-Fn']).stdout || '').split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1)))]);
    const clean = home('without', []); const inst = home('installed', [rel.jarFile]);
    // JMeter's own menu, and the plan as its GUI saves it
    const cp = [path.join(inst, 'lib', '*'), path.join(inst, 'lib', 'ext', '*')].join(path.delimiter); const plan = work('plan.jmx'); const short = work('plan-short.jmx');
    const gui = (to, loops) => must(java, ['-Djava.awt.headless=true', '-Duser.timezone=UTC', '-cp', cp, 'groovy.ui.GroovyMain', path.join(HERE, 'l90-gui-plan.groovy'), inst, to, String(loops)]);
    const menu = gui(plan, 25).split('\n').filter((l) => l.startsWith('menu\t')).map((l) => l.trim().split('\t').slice(1)); gui(short, 1);
    const free = (await freeRange(7566, 1)) && !(await tcpOpen('::1', 7566)); const main = free ? 7566 : await port();
    const r = { menu: menu.filter((m) => /livedashboard/.test(m[1])), menuSize: menu.length, defaultPort: free };
    r.without = await jmeter('without', clean, short, await port(), [], { watch: false });
    r.installed = await jmeter('installed', inst, plan, main, [], { open: true, script: true, whileUp: async (p) => {
      const [page, chart] = [await request('127.0.0.1', p, '/'), await request('127.0.0.1', p, '/echarts.min.js')];
      return { listen: listen(p), page: page && page.status, chart: chart && chart.status };
    } });
    r.quiet = await jmeter('quiet', inst, short, await port(), ['-Jlive.dashboard.open.browser=false'], { open: true });
    const agg = run(java, ['-Duser.timezone=UTC', '-cp', cp, 'groovy.ui.GroovyMain', path.join(PROJECT, 'scripts', 'perf', 'jmeter-aggregate.groovy'), path.join(r.installed.dir, 'results.jtl')], { env: { ...process.env, JMETER_HOME: inst } });
    fs.writeFileSync(path.join(r.installed.dir, 'jmeter.json'), agg.stdout.slice(Math.max(0, agg.stdout.indexOf('{'))));
    const d13 = run(java, ['-cp', cp, 'groovy.ui.GroovyMain', path.join(PROJECT, 'scripts', 'lib', 'dashboard-vs-jmeter.groovy'), path.join(r.installed.dir, 'final.json'), path.join(r.installed.dir, 'jmeter.json')]);
    r.numbers = { exit: d13.status, compared: Number((d13.stdout.match(/compared (\d+) values/) || [])[1] || 0), differ: Number((d13.stdout.match(/: (\d+) value\(s\) differ/) || [])[1] || 0), first: (d13.stdout.match(/^ {2}.* :: .*$/m) || [''])[0].trim(), said: String(d13.stderr).slice(0, 200) };
    r.folders = [];
    for (const n of ['JMéter 5', 'My JMeter 5']) { const x = await jmeter(`folder-${r.folders.length + 1}`, home(n, [rel.jarFile]), short, await port(), []); r.folders.push({ name: n, started: x.started, exit: x.exit }); }
    // An older release left beside the new one, in one JMeter under one folder name after another: which version LID names
    // depends on the order Java loads the classes in, and JMeter scans lib/ext through a HashSet of the jars' full paths, so
    // the folder decides (wrong in about half). Six names, then more until one is wrong, 24 at most: luck is no repair.
    const releases = gh(`repos/${REPO}/releases?per_page=20`).filter((x) => !x.draft && !x.prerelease).map((x) => x.tag_name); const oldTag = opt('--old', releases[releases.indexOf(TAG) + 1]);
    const oa = gh(`repos/${REPO}/releases/tags/${oldTag}`).assets.find((a) => /\.jar$/.test(a.name)); const oldJar = work('download', oa.name); fs.writeFileSync(oldJar, await download(oa.browser_download_url));
    r.oldVersion = oldTag.replace(/^v/, ''); r.two = [];
    const names = ['apache-jmeter', 'apache-jmeter-5.6.3', 'apache-jmeter-new', 'jmeter', 'jmeter-5.6.3', 'load', ...Array.from({ length: 18 }, (_, i) => `jmeter-${i + 1}`)]; let up = home('two', [oldJar, rel.jarFile]);
    for (const n of names) {
      if (r.two.length >= 6 && r.two.some((t) => t.line !== t.runs)) break;
      fs.renameSync(up, path.join(homes, n)); up = path.join(homes, n);
      const x = await jmeter(`two-${n}`, up, short, await port(), [], { jvm: ['-Xlog:class+load:file=classes.txt'] }); const classes = path.join(x.dir, 'classes.txt'); const log = fs.readFileSync(classes, 'utf8'); fs.rmSync(classes);
      r.two.push({ folder: n, runs: (log.match(/server\.DashboardServer source: \S*jmeter-live-dashboard-([\d.]+)\.jar/) || [])[1] || null, line: x.started && x.started.version, api: x.status && x.status.pluginVersion, warned: x.copies, onConsole: x.copiesOnConsole });
    }
    // README's upgrade: the older jar removed
    fs.rmSync(path.join(up, 'lib', 'ext', oa.name)); const u = await jmeter('upgraded', up, short, await port(), []);
    r.upgraded = { started: u.started, api: u.status && u.status.pluginVersion, warned: u.copies };
    // The port held by another program on this machine, on 127.0.0.1 and on the IPv6 loopback (what `localhost` means to a browser first)
    r.held = {};
    for (const [k, host] of [['ipv6', '::1'], ['ipv4', '127.0.0.1']]) {
      const p = await port(); if (!(await canBind(host, p))) { r.held[k] = null; continue; }
      const other = http.createServer((q, s) => s.end('another program')); await new Promise((ok) => { other.listen(p, host, ok); });
      const x = await jmeter(`held-${k}`, inst, short, p, [], { watch: false }); r.held[k] = { started: x.started, moved: !!x.started && !x.started.address.includes(`:${p}`) }; await new Promise((ok) => { other.close(ok); });
    }
    for (const x of Object.values(r)) if (x && x.dir) x.dir = path.basename(x.dir);
    return r;
  },
  build() {
    build(); const base = jmeterHome(); const name = path.basename(builtJar); const onPath = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    const sh = (label, home, prepare) => {
      const dir = work('build-sh', label, 'project'); fs.rmSync(work('build-sh', label), { recursive: true, force: true }); fs.cpSync(rel.src, dir, { recursive: true }); const ext = prepare(dir);
      // PATH without any JMeter; where one shares its folder with mvn and java (Homebrew), those are handed over alone.
      const tools = work('build-sh', label, 'tools'); fs.mkdirSync(tools, { recursive: true });
      if (!WIN) for (const t of ['mvn', 'java', 'javac']) { const f = onPath.map((p) => path.join(p, t)).find((x) => fs.existsSync(x)); if (f) fs.writeFileSync(path.join(tools, t), `#!/bin/sh\nexec "${f}" "$@"\n`, { mode: 0o755 }); }
      const env = { ...process.env, PATH: [tools, ...onPath.filter((p) => !['jmeter', 'jmeter.bat'].some((n) => fs.existsSync(path.join(p, n))))].join(path.delimiter) }; delete env.JMETER_HOME; if (home) env.JMETER_HOME = home;
      const x = run('bash', ['scripts/build.sh'], { cwd: dir, env }); fs.writeFileSync(work('build-sh', label, 'console.txt'), x.stdout + x.stderr);
      return { exit: x.status, jars: ext ? fs.readdirSync(ext).filter((n) => /^jmeter-live-dashboard-/.test(n)) : null, others: ext ? fs.readdirSync(ext).filter((n) => /^another-plugin/.test(n)).length : null, said: /No local JMeter found/.test(x.stdout) };
    };
    const fake = (h) => {
      const ext = path.join(h, 'lib', 'ext'); fs.rmSync(h, { recursive: true, force: true }); fs.mkdirSync(path.join(h, 'bin'), { recursive: true }); fs.mkdirSync(ext, { recursive: true });
      for (const n of ['ApacheJMeter.jar', 'jmeter', 'jmeter.bat']) if (fs.existsSync(path.join(base, 'bin', n))) fs.copyFileSync(path.join(base, 'bin', n), path.join(h, 'bin', n));
      fs.writeFileSync(path.join(ext, 'jmeter-live-dashboard-1.0.0.jar'), 'old'); fs.writeFileSync(path.join(ext, 'another-plugin-1.0.jar'), 'other'); return ext;
    };
    const named = work('build-sh', 'a-jmeter');
    return { name, home: sh('home', named, () => fake(named)), local: sh('local', null, (d) => fake(path.join(d, 'apache-jmeter-5.6.3'))), none: sh('none', null, () => null) };
  },
  async docker() {
    if (!(await freeRange(7566, 1)) || (await tcpOpen('::1', 7566))) return { skip: 'port 7566 is held by another program' };
    if (run('docker', ['info']).status !== 0) return { skip: 'Docker is not running' };
    const dir = work('docker'); fs.rmSync(dir, { recursive: true, force: true }); fs.cpSync(rel.src, dir, { recursive: true });
    const names = () => must('docker', ['ps', '-a', '--filter', 'name=ld-dashboard-', '--format', '{{.Names}}']).trim().split('\n').filter(Boolean);
    const jtl = path.join(dir, 'test-results', 'docker-interactive', 'results.jtl'); const rows = () => (fs.existsSync(jtl) ? fs.readFileSync(jtl, 'utf8').trim().split('\n') : []);
    const before = names();
    const helper = async (label, args, until) => {
      const file = fs.openSync(work(`docker-${label}.txt`), 'w'); const p = spawn('bash', ['scripts/run-docker-dashboard.sh', ...args], { cwd: dir, detached: !WIN, stdio: ['ignore', file, file] });
      let code; p.on('exit', (c, s) => { code = c === null ? s : c; }); let first = null; let last = null; const t0 = Date.now();
      while (code === undefined && Date.now() - t0 < 540000) {
        const s = await request('localhost', 7566, '/api/status', { timeout: 1000 });
        if (s && s.status === 200) { last = JSON.parse(s.body); first = first || last; if (until(last)) break; }
        await sleep(400);
      }
      if (code === undefined) { if (WIN) { for (const n of names().filter((x) => !before.includes(x))) run('docker', ['stop', n]); } else process.kill(-p.pid, 'SIGINT'); }
      for (let i = 0; i < 80 && code === undefined; i++) await sleep(250);
      await sleep(500); fs.closeSync(file); const said = fs.readFileSync(work(`docker-${label}.txt`), 'utf8');
      return { exit: code === undefined ? 'still running' : code, version: first && first.pluginVersion, samples: last && last.totalSamples, errors: last && last.totalErrors, ended: !!last && !last.testRunning, banner: /Dashboard: http:\/\/localhost:7566/.test(said),
        refused: (said.match(/ERROR: test plan not found: .*?([^/\\\s]+)\s*$/m) || [])[1] || null, left: names().filter((n) => !before.includes(n)) };
    };
    const stopped = await helper('stopped', ['quick-smoke-test.jmx'], (s) => s.testRunning && s.totalSamples > 40); const cut = rows();
    const whole = await helper('whole', [], (s) => !s.testRunning && s.totalSamples > 0); const all = rows(); const missing = await helper('missing', ['no-such-plan.jmx'], () => false);
    // JMeter's own calculator over a results file; the live view leaves the transaction's steps out, as the Docker gate (SMOKE_CHILDREN)
    const h = jmeterHome(); const total = (file) => {
      const x = run(javaExe(), ['-Duser.timezone=UTC', '-cp', [path.join(h, 'lib', '*'), path.join(h, 'lib', 'ext', '*')].join(path.delimiter), 'groovy.ui.GroovyMain', path.join(PROJECT, 'scripts', 'perf', 'jmeter-aggregate.groovy'), file, '^TX step '], { env: { ...process.env, JMETER_HOME: h } });
      try { const t = JSON.parse(x.stdout.slice(x.stdout.indexOf('{'))).live.total; return { samples: t.samples, errors: t.errors, error: '' }; } catch { return { samples: null, errors: null, error: (x.stderr.match(/\w+(?:Exception|Error): .*/) || ['no answer'])[0] }; }
    };
    // The second run's own rows: from its first whole row on; a row the stopped run left half written swallows it
    const at = Math.max(1, cut.length); const glued = cut.length > 1 && all[cut.length - 1] !== cut[cut.length - 1]; const own = work('docker-own-rows.jtl'); const mended = glued ? [all[cut.length - 1].slice(cut[cut.length - 1].length)] : [];
    fs.writeFileSync(own, [all[0] || '', ...mended, ...all.slice(at)].join('\n') + '\n');
    const image = JSON.parse(must('docker', ['image', 'inspect', process.env.IMAGE_NAME || 'jmeter-livedashboard-test:5.6.3']))[0];
    return { arch: image.Architecture, dockerArch: must('docker', ['version', '--format', '{{.Server.Arch}}']).trim(), stopped, whole, missing, own: total(own), file: { rowsBefore: Math.max(0, cut.length - 1), glued, rows: Math.max(0, all.length - 1), ...total(jtl) } };
  },
  async github() {
    const latest = gh(`repos/${REPO}/releases/latest`); let ref = gh(`repos/${REPO}/git/ref/tags/${TAG}`).object; if (ref.type === 'tag') ref = gh(`repos/${REPO}/git/tags/${ref.sha}`).object;
    const slug = (h) => h.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    const headings = (f) => new Set([...fs.readFileSync(f, 'utf8').matchAll(/^#+\s+(.*?)\r?$/gm)].map((m) => slug(m[1]))); const files = ['README.md', 'NOTICE', ...walk(path.join(rel.src, 'docs')).filter((n) => /\.(md|html)$/.test(n)).map((n) => `docs/${n}`)];
    const web = new Map(); let inside = 0; const broken = [];
    for (const [name, text] of [...files.map((f) => [f, fs.readFileSync(path.join(rel.src, f), 'utf8')]), ['the release notes', rel.notes]]) {
      for (const m of text.matchAll(/\]\(([^)\s]+)\)|(?:href|src)="([^"]+)"|(https?:\/\/[^\s)"'`<>\\]+)/g)) {
        const l = (m[1] || m[2] || m[3]).replace(/[.,;:]$/, '');
        // An example's address (localhost, a name with no dot, a number) is no link
        if (/^https?:/.test(l)) { const host = (l.match(/^https?:\/\/([^/:?#]+)/) || ['', ''])[1]; if (/\.[a-z]{2,}$/i.test(host) && !/(^|\.)example\.|\.example$/.test(host)) web.set(l, name); continue; }
        if (/^(mailto|data|javascript):/.test(l) || (name.endsWith('.html') && l.startsWith('#'))) continue;
        const [p, a] = l.split('#'); const f = p ? path.join(rel.src, path.dirname(name), p) : path.join(rel.src, name); inside++;
        if (!fs.existsSync(f)) broken.push(`${name}: ${l}`); else if (a && f.endsWith('.md') && !headings(f).has(a)) broken.push(`${name}: ${l} (no such heading)`);
      }
    }
    const answers = await Promise.all([...web].map(async ([u, n]) => ({ u, n, code: await answer(u) })));
    return { latest: latest.tag_name, draft: rel.release.draft, prerelease: rel.release.prerelease, assets: rel.release.assets.map((a) => a.name), tagCommit: ref.sha, localCommit: must('git', ['rev-parse', `${TAG}^{commit}`], { cwd: PROJECT }).trim(),
      reporting: gh(`repos/${REPO}/private-vulnerability-reporting`).enabled, reportLink: /security\/advisories\/new/.test(fs.readFileSync(path.join(rel.src, 'docs', 'SECURITY.md'), 'utf8')), inside, broken, web: web.size, noAnswer: answers.filter((x) => x.code !== 200).map((x) => `${x.n}: ${x.u} (${x.code})`) };
  },
  async site() {
    const docs = path.join(rel.src, 'docs'); const types = { '.html': 'text/html', '.md': 'text/markdown; charset=utf-8', '.png': 'image/png' };
    const srv = http.createServer((q, s) => {
      const p = path.join(docs, decodeURIComponent(new URL(q.url, 'http://x').pathname)); const f = fs.existsSync(p) && fs.statSync(p).isDirectory() ? path.join(p, 'index.html') : p;
      if (!fs.existsSync(f)) { s.writeHead(404); s.end(); return; }
      s.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); s.end(fs.readFileSync(f));
    });
    await new Promise((ok) => { srv.listen(0, '127.0.0.1', ok); }); const base = `http://127.0.0.1:${srv.address().port}/`;
    const { chromium } = createRequire(path.join(PROJECT, 'tests', 'playwright', 'package.json'))('@playwright/test'); const browser = await chromium.launch(); const pages = []; const from = {};
    try {
      const page = await (await browser.newContext({ timezoneId: 'UTC', colorScheme: 'light' })).newPage(); const seen = new Set(); const queue = ['#/'];
      while (queue.length) {
        const h = queue.shift(); if (seen.has(h)) continue;
        seen.add(h); await page.goto('about:blank'); await page.goto(base + h, { waitUntil: 'networkidle' }); await page.waitForSelector('.markdown-section h1', { timeout: 15000 }).catch(() => {}); await page.waitForTimeout(200);
        const r = await page.evaluate(() => {
          const hrefs = (s) => [...document.querySelectorAll(s)].filter((a) => !a.classList.contains('anchor')).map((a) => a.getAttribute('href'));
          return { title: (document.querySelector('.markdown-section h1') || {}).textContent || '', links: hrefs('.markdown-section a[href]'), side: hrefs('.sidebar-nav a[href]'), images: [...document.querySelectorAll('.markdown-section img')].map((i) => [i.getAttribute('src'), i.complete && i.naturalWidth > 0]) };
        });
        pages.push({ page: h, title: r.title, found: !!r.title && !/^404\b/.test(r.title), images: r.images.length, broken: r.images.filter((i) => !i[1]).map((i) => i[0]) });
        for (const [where, links] of [['the sidebar', r.side], [h, r.links]]) for (const l of links) if (l.startsWith('#/')) { const t = l.replace(/\?id=.*/, ''); (from[t] = from[t] || []).push(where); if (!seen.has(t)) queue.push(t); }
      }
    } finally { await browser.close(); srv.close(); }
    // Every link counts, two to one page included; the sidebar is read on each page and counts once.
    const dead = pages.filter((p) => !p.found).flatMap((p) => (from[p.page] || []).filter((w, i, all) => w !== 'the sidebar' || all.indexOf(w) === i).map((w) => ({ from: w, to: p.page })));
    return { pages: pages.filter((p) => p.found).length, deadSidebar: dead.filter((d) => d.from === 'the sidebar'), dead: dead.filter((d) => d.from !== 'the sidebar'), images: pages.reduce((n, p) => n + p.images, 0), brokenImages: pages.flatMap((p) => p.broken) };
  },
};

// ------------------------------------------------------------------------------------------------------- the checks
// j(d) returns [expected, actual, ok, note]; spoil(d) plants the check's own fault in the saved facts;
// known: { id, only(d), fix(d) }: the difference is this and nothing else, and the facts its repair would bring.
const V = VERSION;
const CHECKS = [
  { n: 1, g: 'files', where: 'the downloaded jar against GitHub\'s own digest', j: (d) => [`${d.assetSize} bytes, sha256 ${d.digest}`, `${d.size} bytes, sha256 ${d.sha}`, d.sha === d.digest && d.size === d.assetSize], spoil: (d) => { d.digest = d.digest.replace(/^./, (c) => (c === '0' ? '1' : '0')); } },
  { n: 2, g: 'files', where: 'the release notes\' sum and file name', j: (d) => [`sha256 ${d.sha}, ${d.assetName}`, `sha256 ${d.notesSum}, ${d.notesName ? d.assetName : 'another name'}`, d.notesSum === d.sha && d.notesName], spoil: (d) => { d.notesSum = null; } },
  { n: 3, g: 'files', where: 'the files inside the jar against a build of the tag', j: (d) => [`the same ${d.count} files`, `only in the release: ${list(d.only.release)}; only in the build: ${list(d.only.build)}`, d.count > 0 && !d.only.release.length && !d.only.build.length], spoil: (d) => { d.only.build.push('dashboard/new.js'); } },
  { n: 4, g: 'files', where: 'every class and the manifest against the build', j: (d) => [`${d.classes} classes and the manifest, equal`, `${d.classesDiffer.length} classes differ (${list(d.classesDiffer)}), manifest ${d.manifestDiffers ? 'differs' : 'equal'}`, d.classes > 0 && !d.classesDiffer.length && !d.manifestDiffers], spoil: (d) => { d.classesDiffer.push('X.class'); } },
  { n: 5, g: 'files', where: 'every other file against the build, line ends aside', j: (d) => [`${d.texts} files, equal`, `${d.textsDiffer.length} differ (${list(d.textsDiffer)})`, d.texts > 0 && !d.textsDiffer.length, d.lineEnds ? `${d.lineEnds} files hold Windows line ends (built on Windows)` : ''], spoil: (d) => { d.textsDiffer.push('dashboard/index.html'); } },
  { n: 6, g: 'files', where: 'the classes: Java 11, and only the plugin\'s own', j: (d) => ['class file version 55 (Java 11), all in com/jmeterinsight/livedashboard/', `version ${d.majors.join(', ')}; outside: ${list(d.foreign)}`, d.majors.length === 1 && d.majors[0] === 55 && !d.foreign.length], spoil: (d) => { d.majors = [55, 65]; } },
  { n: 7, g: 'files', where: 'the version in the manifest', j: (d) => [V, String(d.version), d.version === V], spoil: (d) => { d.version = '0.0.1'; } },
  { n: 8, g: 'files', where: 'traces of the machine that built it (home folders, a SNAPSHOT version)', j: (d) => ['none', list(d.traces), !d.traces.length], spoil: (d) => { d.traces.push('META-INF/maven/pom.properties'); } },
  { n: 9, g: 'files', where: 'GitHub\'s source archive against the tag', j: (d) => [`${d.archive.files} files of the tag, ${d.archive.scripts} scripts executable`, `missing: ${list(d.archive.missing)}; other content: ${list(d.archive.differ)}; not executable: ${list(d.archive.notRunnable)}`, d.archive.files > 0 && !d.archive.missing.length && !d.archive.differ.length && !d.archive.notRunnable.length], spoil: (d) => { d.archive.notRunnable.push('scripts/build.sh'); } },

  { n: 10, g: 'licences', where: 'META-INF/LICENSE against apache.org\'s text', j: (d) => [`Apache License 2.0, sha256 ${d.apache.slice(0, 12)}`, `sha256 ${d.license.slice(0, 12)}`, d.license === d.apache], spoil: (d) => { d.license = sha256('x'); } },
  { n: 11, g: 'licences', where: 'META-INF/NOTICE against the tag\'s', j: (d) => [`sha256 ${d.tagNotice.slice(0, 12)}, naming the bundled ECharts`, `sha256 ${d.notice.slice(0, 12)}, ECharts ${d.echarts}`, d.notice === d.tagNotice && !!d.echarts], spoil: (d) => { d.notice = sha256('x'); } },
  { n: 12, g: 'licences', where: 'the bundled ECharts against npm\'s file of the version NOTICE names', j: (d) => [`echarts ${d.echarts} dist/echarts.min.js, sha256 ${String(d.npmScript).slice(0, 12)}`, `sha256 ${d.script.slice(0, 12)}`, d.script === d.npmScript], spoil: (d) => { d.script = sha256('x'); } },
  { n: 13, g: 'licences', where: 'the BSD licences of the code inside ECharts: copyright line, conditions and disclaimer', j: (d) => [`in the jar: ${d.bundled.map((b) => `${b.name} ("${b.copyright}")`).join('; ')}`, `not carried: ${list(d.bundled.filter((b) => !b.terms || !b.line).map((b) => b.name))}`, d.bundled.length > 1 && d.bundled.every((b) => b.terms && b.line)],
    spoil: (d) => { d.bundled = [...d.bundled, { name: 'another library', copyright: 'Copyright', line: false, terms: false }]; },
    known: { id: 'F-621', only: (d) => d.bundled.length === 2 && d.bundled.every((b) => !b.terms && /^(d3|zrender)/.test(b.name)), fix: (d) => { for (const b of d.bundled) { b.line = true; b.terms = true; } } } },

  { n: 20, g: 'install', where: 'control: JMeter without the jar', j: (d) => ['JMeter refuses the plan: it cannot resolve the listener, exit 1, no results', `exit ${d.without.exit}, ${d.without.unresolved ? 'cannot resolve the listener' : 'no such error'}, ${d.without.rows} rows`, d.without.exit === 1 && d.without.unresolved && d.without.rows === 0], spoil: (d) => { d.without.unresolved = false; } },
  { n: 21, g: 'install', where: 'JMeter\'s menu Add > Listener', j: (d) => ['"Live Insight Dashboard", once', `${list(d.menu.map((m) => `"${m[0]}"`))} of ${d.menuSize} listeners`, d.menu.length === 1 && d.menu[0][0] === 'Live Insight Dashboard'], spoil: (d) => { d.menu = []; } },
  { n: 22, g: 'install', where: 'the start line, the version and the exit of a plan saved in the GUI', j: (d) => [`Live Dashboard ${V} started: http://localhost:${d.installed.port}, pluginVersion ${V}, exit 0`, `${d.installed.started ? `Live Dashboard ${d.installed.started.version} started: ${d.installed.started.address}` : 'no start line'}, pluginVersion ${d.installed.status && d.installed.status.pluginVersion}, exit ${d.installed.exit}`, !!d.installed.started && d.installed.started.version === V && d.installed.started.address === `http://localhost:${d.installed.port}` && !!d.installed.status && d.installed.status.pluginVersion === V && d.installed.exit === 0, d.defaultPort ? '' : 'port 7566 was held: the plan was given another port'], spoil: (d) => { d.installed.started.version = '1.6.2'; } },
  { n: 23, g: 'install', where: 'who can reach it, and what it serves', j: (d) => ['127.0.0.1 only; the page 200, the chart library 200', `${list(d.installed.listen)}; the page ${d.installed.page}, the chart library ${d.installed.chart}`, d.installed.page === 200 && d.installed.chart === 200 && d.installed.listen.length === 1 && d.installed.listen[0] === `127.0.0.1:${d.installed.port}`], spoil: (d) => { d.installed.page = 404; } },
  { n: 24, g: 'install', where: 'the final numbers against JMeter\'s Aggregate Report', j: (d) => ['150 samples; 52 values in 4 rows, equal', `${d.installed.rows} samples; ${d.numbers.compared} values compared, ${d.numbers.differ} differ${d.numbers.first ? ` (${d.numbers.first})` : ''}${d.numbers.exit === 2 ? ` ${d.numbers.said}` : ''}`, d.installed.rows === 150 && d.numbers.exit === 0 && d.numbers.compared === 52], spoil: (d) => { d.numbers.exit = 1; d.numbers.differ = 1; } },
  { n: 25, g: 'install', where: 'the browser opens at the start, and not with open.browser=false', skip: (d, m) => (m.platform === 'win32' ? 'no stub for rundll32 on Windows' : null), j: (d) => [`opened once: http://localhost:${d.installed.port}; with the setting off: never`, `${list(d.installed.opened)}; ${list(d.quiet.opened)}`, d.installed.opened.length === 1 && d.installed.opened[0] === `http://localhost:${d.installed.port}` && !d.quiet.opened.length && !!d.quiet.started], spoil: (d) => { d.installed.opened = []; } },
  { n: 26, g: 'install', where: 'a JMeter folder with a space and an accent in its name', j: (d) => [`started ${V}, exit 0 in ${d.folders.map((f) => `"${f.name}"`).join(' and ')}`, d.folders.map((f) => `"${f.name}": ${f.started ? f.started.version : 'not started'}, exit ${f.exit}`).join('; '), d.folders.length === 2 && d.folders.every((f) => f.started && f.started.version === V && f.exit === 0)], spoil: (d) => { d.folders[0].started = null; } },
  { n: 27, g: 'install', where: 'an older jar left in lib/ext: the warning', j: (d) => ['a warning in the log and on the console, naming both jars, in every folder', `${d.two.filter((t) => t.warned.length === 3 && t.onConsole).length} of ${d.two.length} warned: ${[...new Set(d.two.map((t) => `${t.warned[0]} beside ${t.warned[2]}`))].join('; ')}`, d.two.length >= 6 && d.two.every((t) => t.warned.length === 3 && t.onConsole && new Set([t.warned[0], t.warned[2]]).size === 2)], spoil: (d) => { d.two[0].onConsole = false; } },
  { n: 28, g: 'install', where: 'an older jar left in lib/ext: the version LID names is the one that runs', j: (d) => ['the same version in the start line, the warning, pluginVersion and the classes, in every folder', d.two.map((t) => `${t.folder}: runs ${t.runs}, says ${[...new Set([t.line, t.warned[1], t.api])].join(' and ')}`).join('; '), d.two.length >= 6 && d.two.every((t) => t.runs && [t.line, t.warned[1], t.api].every((v) => v === t.runs))],
    spoil: (d) => { d.two[0].line = '0.0.1'; },
    known: { id: 'F-618', only: (d) => d.two.every((t) => t.runs === d.oldVersion && [t.line, t.warned[1], t.api].every((v) => v === t.line) && [V, d.oldVersion].includes(t.line)) && d.two.some((t) => t.line === V), fix: (d) => { for (const t of d.two) { t.line = t.runs; t.api = t.runs; t.warned[1] = t.runs; } } } },
  { n: 29, g: 'install', where: 'README\'s upgrade: the older jar removed', j: (d) => [`started ${V}, no warning`, `started ${d.upgraded.started && d.upgraded.started.version}, pluginVersion ${d.upgraded.api}, ${d.upgraded.warned.length ? 'warned' : 'no warning'}`, !!d.upgraded.started && d.upgraded.started.version === V && d.upgraded.api === V && !d.upgraded.warned.length], spoil: (d) => { d.upgraded.api = '1.6.3'; } },
  { n: 30, g: 'install', where: 'the port held by another program on 127.0.0.1', skip: (d) => (d.held.ipv4 ? null : 'no free port on 127.0.0.1'), j: (d) => ['the next free port, named in the start line', d.held.ipv4.started ? d.held.ipv4.started.address : 'not started', d.held.ipv4.moved], spoil: (d) => { d.held.ipv4.moved = false; } },
  { n: 31, g: 'install', where: 'the port held by another program on ::1, which `localhost` also names', skip: (d) => (d.held.ipv6 ? null : 'this machine has no IPv6 loopback'), j: (d) => ['the next free port, named in the start line', `${d.held.ipv6.started ? d.held.ipv6.started.address : 'not started'}${d.held.ipv6.moved ? '' : ', the address at which the other program answers too'}`, d.held.ipv6.moved], spoil: (d) => { d.held.ipv6.started = null; d.held.ipv6.moved = false; },
    known: { id: 'F-619', only: (d) => !!d.held.ipv6.started && !d.held.ipv6.moved, fix: (d) => { d.held.ipv6.moved = true; } } },

  { n: 40, g: 'build', where: 'scripts/build.sh with JMETER_HOME', j: (d) => [`exit 0; lib/ext holds ${d.name}, no older copy, and the other plugin still`, `exit ${d.home.exit}; ${list(d.home.jars)}; other plugins ${d.home.others}`, d.home.exit === 0 && d.home.jars.length === 1 && d.home.jars[0] === d.name && d.home.others === 1], spoil: (d) => { d.home.jars.push('jmeter-live-dashboard-1.0.0.jar'); } },
  { n: 41, g: 'build', where: 'scripts/build.sh with a JMeter in the project', j: (d) => [`exit 0; lib/ext holds ${d.name}, no older copy, and the other plugin still`, `exit ${d.local.exit}; ${list(d.local.jars)}; other plugins ${d.local.others}`, d.local.exit === 0 && d.local.jars.length === 1 && d.local.jars[0] === d.name && d.local.others === 1], spoil: (d) => { d.local.others = 0; } },
  { n: 42, g: 'build', where: 'scripts/build.sh with no JMeter', j: (d) => ['exit 0, saying the deploy was skipped', `exit ${d.none.exit}, ${d.none.said ? 'said so' : 'not said'}`, d.none.exit === 0 && d.none.said], spoil: (d) => { d.none.said = false; } },

  { n: 50, g: 'docker', where: 'the image is built for this machine\'s own processor type', j: (d) => [d.dockerArch, d.arch, d.arch === d.dockerArch], spoil: (d) => { d.arch = 'riscv64'; } },
  { n: 51, g: 'docker', where: 'README\'s command: the dashboard answers with the release\'s version', j: (d) => [`pluginVersion ${V} at http://localhost:7566, the banner names it`, `pluginVersion ${d.whole.version}, banner ${d.whole.banner ? 'shown' : 'missing'}`, d.whole.version === V && d.whole.banner], spoil: (d) => { d.whole.version = null; } },
  { n: 52, g: 'docker', where: 'the run\'s totals against JMeter\'s Aggregate Report over its own rows', j: (d) => [`${d.own.samples} samples, ${d.own.errors} errors`, `${d.whole.samples} samples, ${d.whole.errors} errors, ${d.whole.ended ? 'ended' : 'not ended'}`, d.own.samples > 0 && d.whole.ended && d.whole.samples === d.own.samples && d.whole.errors === d.own.errors, d.own.error], spoil: (d) => { d.whole.errors += 1; } },
  { n: 53, g: 'docker', where: 'Ctrl-C, during a run and after one', skip: (d, m) => (m.platform === 'win32' ? 'no Ctrl-C to send on Windows' : null), j: (d) => ['the script ends, no container left, twice', `exit ${d.stopped.exit} and ${d.whole.exit}; left: ${list([...d.stopped.left, ...d.whole.left])}`, [d.stopped, d.whole].every((h) => h.exit !== 'still running' && !h.left.length)], spoil: (d) => { d.whole.left.push('ld-dashboard-1'); } },
  { n: 54, g: 'docker', where: 'the results file of a run started after another was stopped', j: (d) => [`the second run alone: ${d.own.samples} samples in JMeter's Aggregate Report`, `${d.file.rowsBefore} rows of the first run come before it${d.file.glued ? ', the last one half written and joined to the second run\'s first' : ''}; JMeter ${d.file.error ? `cannot read the file: ${d.file.error}` : `counts ${d.file.samples} samples`}`, !d.file.error && d.file.samples === d.own.samples], spoil: (d) => { d.file = { rowsBefore: 0, glued: false, rows: 0, samples: null, errors: null, error: 'no file' }; },
    known: { id: 'F-620', only: (d) => d.file.rowsBefore > 0 && d.file.rows > d.file.rowsBefore, fix: (d) => { d.file = { rowsBefore: 0, glued: false, rows: d.own.samples, samples: d.own.samples, errors: d.own.errors, error: '' }; } } },
  { n: 55, g: 'docker', where: 'a plan that does not exist', j: (d) => ['exit 1, naming no-such-plan.jmx, no container', `exit ${d.missing.exit}, names ${d.missing.refused}, left: ${list(d.missing.left)}`, d.missing.exit === 1 && d.missing.refused === 'no-such-plan.jmx' && !d.missing.left.length], spoil: (d) => { d.missing.exit = 0; } },

  { n: 60, g: 'github', where: 'the release', j: (d) => [`${TAG} is the latest, published, with one file, at the tag's commit ${d.localCommit.slice(0, 7)}`, `latest ${d.latest}, ${d.draft ? 'a draft' : d.prerelease ? 'a pre-release' : 'published'}, ${list(d.assets)}, ${d.tagCommit.slice(0, 7)}`, d.latest === TAG && !d.draft && !d.prerelease && d.assets.length === 1 && d.tagCommit === d.localCommit], spoil: (d) => { d.latest = 'v0.0.1'; } },
  { n: 61, g: 'github', where: 'SECURITY.md\'s way to report a problem in private', j: (d) => ['the page links GitHub\'s form, and the form is on', `${d.reportLink ? 'linked' : 'not linked'}, ${d.reporting ? 'on' : 'off'}`, d.reportLink && d.reporting === true], spoil: (d) => { d.reporting = false; } },
  { n: 62, g: 'github', where: 'links between files, in README.md, NOTICE and docs/', j: (d) => [`${d.inside} links, none broken`, `broken: ${list(d.broken)}`, d.inside > 50 && !d.broken.length], spoil: (d) => { d.broken.push('README.md: docs/none.md'); } },
  { n: 63, g: 'github', where: 'links to the web, there and in the release notes', j: (d) => [`${d.web} addresses, each answers 200`, `without a 200: ${list(d.noAnswer)}`, d.web > 5 && !d.noAnswer.length], spoil: (d) => { d.noAnswer.push('NOTICE: https://none.invalid (ENOTFOUND)'); } },

  { n: 70, g: 'site', where: 'the documentation site\'s sidebar and images', j: (d) => ['every sidebar link opens its page, every image is drawn', `${d.pages} pages found, dead sidebar links: ${list(d.deadSidebar.map((x) => x.to))}; images not drawn: ${list(d.brokenImages)} of ${d.images}`, d.pages > 10 && !d.deadSidebar.length && d.images > 0 && !d.brokenImages.length], spoil: (d) => { d.deadSidebar.push({ from: 'the sidebar', to: '#/x' }); } },
  { n: 71, g: 'site', where: 'the documentation site\'s links inside its pages', j: (d) => ['none leads to "404 - Not found"', `${d.dead.length} do: ${list([...new Set(d.dead.map((x) => x.from))].map((f) => `${d.dead.filter((x) => x.from === f).length} on ${f}`), 9)}`, !d.dead.length], spoil: (d) => { d.dead = [{ from: '#/Tutorial/04-Samplers-Tab', to: '#/x' }]; },
    known: { id: 'F-622', only: (d) => d.dead.length > 0 && d.dead.every((x) => ['#/', '#/Tutorial/01-Overview', '#/Tutorial/02-Summary-Tab', '#/Tutorial/03-Timeline-Tab', '#/Tutorial/07-Dark-Mode-Accessibility', '#/Instructions', '#/TESTING'].includes(x.from)), fix: (d) => { d.dead = []; } } },
];

const idOf = (c) => `LID-L90-${String(c.n).padStart(3, '0')}`;
function judge(data) {
  const lines = [];
  for (const c of CHECKS) {
    const d = data[c.g]; if (!d) continue;
    const line = { type: 'check', suite: 'lid', checkId: idOf(c), family: 'L90', scenario: c.g, ledgerId: null, runId: null, hub: null, where: c.where }; const end = { oracle: 'the tag; the README', evidence: null };
    const why = d.skip || (c.skip && c.skip(d, data.meta));
    if (why) { lines.push({ ...line, expected: '', actual: '', status: 'skip', ...end, note: why }); continue; }
    try {
      const [expected, actual, ok, note = ''] = c.j(d); const l = { ...line, expected, actual, status: ok ? 'pass' : 'fail', ...end, note };
      if (c.known && !ok && c.known.only(d)) l.known = c.known.id;
      if (c.known && ok) { l.status = 'fail'; l.note = `the known difference ${c.known.id} is gone: take it out of this check`; }
      lines.push(l);
    } catch (e) { lines.push({ ...line, expected: '', actual: '', status: 'checker-error', ...end, note: String(e.message) }); }
  }
  return lines;
}
const state = (l) => `${l.status}${l.known ? ` (known ${l.known})` : ''}`;
function selfTest(data) {
  const now = judge(data); const copy = () => JSON.parse(JSON.stringify(data)); const bad = []; let planted = 0; let gone = 0;
  if (JSON.stringify(judge(copy())) !== JSON.stringify(now)) bad.push('control: the unchanged facts were judged differently');
  for (const l of now) if (l.status === 'checker-error' || (l.status === 'fail' && !l.known)) bad.push(`control: ${l.checkId} is ${state(l)} before anything was planted`);
  for (const [i, l] of now.entries()) {
    if (l.status === 'skip') continue;
    const c = CHECKS.find((x) => idOf(x) === l.checkId);
    const tryOne = (what, change) => {
      const d = copy(); change(d[c.g]); const lines = judge(d); if (lines[i].status !== 'fail' || lines[i].known) bad.push(`${l.checkId} ${what}: ${state(lines[i])}`);
      const others = lines.filter((x, k) => k !== i && state(x) !== state(now[k])).map((x) => x.checkId); if (others.length) bad.push(`${l.checkId} ${what} also moved ${others.join(', ')}`);
    };
    tryOne('with its fault planted', c.spoil); planted++;
    if (c.known) { tryOne('with the known difference repaired', c.known.fix); gone++; }
  }
  console.log(`l90 self-test: control judged twice alike; ${planted} planted faults and ${gone} repaired known differences over ${now.length} checks; ${bad.length} wrong`);
  for (const b of bad) console.log(`  WRONG ${b}`);
  return bad.length ? 1 : 0;
}

async function main() {
  const dataFile = work('data.json'); let data; const startedAt = new Date().toISOString();
  if (saved) {
    if (!fs.existsSync(dataFile)) die(`${dataFile} is missing: a folder this script wrote is needed`);
    data = JSON.parse(fs.readFileSync(dataFile, 'utf8')); if (data.meta.tag !== TAG) die(`${OUT} holds ${data.meta.tag}: pass --tag ${data.meta.tag}`);
    if (opt('--self-test')) process.exit(selfTest(data));
  } else {
    const wrong = groups.filter((g) => !GROUPS.includes(g)); if (wrong.length) die(`no such group: ${wrong.join(', ')}; there are ${GROUPS.join(', ')}`);
    fs.mkdirSync(OUT, { recursive: true }); await getRelease();
    const v = run(javaExe(), ['-version']); data = { meta: { tag: TAG, platform: process.platform, arch: process.arch, java: (String(v.stderr).match(/version "([^"]+)"/) || [])[1], jar: opt('--jar') ? `another file, sha256 ${sha256(fs.readFileSync(rel.jarFile)).slice(0, 12)}` : 'the release\'s', startedAt } };
    for (const g of GROUPS) if (groups.includes(g)) { const t = Date.now(); data[g] = await collect[g](); console.log(`[l90] ${g}: ${((Date.now() - t) / 1000).toFixed(0)} s`); }
    data.meta.endedAt = new Date().toISOString(); fs.writeFileSync(dataFile, JSON.stringify(data, null, 1));
  }
  const lines = judge(data); const count = (s) => lines.filter((l) => l.status === s).length;
  const summary = { type: 'summary', suite: 'lid', scope: opt('--scope', `family L90, ${TAG}, ${Object.keys(data).filter((k) => k !== 'meta').join(', ')}`), mission: opt('--mission'), startedAt: data.meta.startedAt, endedAt: data.meta.endedAt, checks: lines.length, passed: count('pass'), failed: count('fail'), skipped: count('skip'), checkerErrors: count('checker-error'),
    version: opt('--version', `LID ${VERSION}`), environment: `${data.meta.platform} ${data.meta.arch}, Java ${data.meta.java}` };
  const file = work('results.jsonl'); fs.writeFileSync(file, [...lines, summary].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const known = lines.filter((l) => l.known);
  console.log(`l90 ${TAG}: ${lines.length} checks, ${summary.passed} passed, ${summary.failed} failed${known.length ? ` (${known.length} of them known differences)` : ''}, ${summary.skipped} skipped, ${summary.checkerErrors} checker errors`);
  for (const l of lines.filter((x) => x.status !== 'pass')) console.log(`  ${state(l)} ${l.checkId} ${l.where}: ${l.status === 'skip' ? l.note : `expected ${l.expected}, got ${l.actual}${l.note ? ` (${l.note})` : ''}`}`);
  console.log(`results: ${file}`);
  process.exit(lines.some((l) => (l.status === 'fail' && !l.known) || l.status === 'checker-error') ? 1 : 0);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
// made with love for performance testing
