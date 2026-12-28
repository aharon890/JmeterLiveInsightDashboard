/**
 * The Docker tools' JMeter is not reachable from the network, does not run as root and is the genuine one (F-334).
 *
 * The gate and the perf harness start JMeter with a dashboard bound to 0.0.0.0 inside the container, as Docker's published
 * port needs, and mostly with no access link: whoever reaches the port can read the run and stop it. Docker publishes a
 * port on every address of the computer unless the run names one.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

/** Every shell script under scripts/, by its path from the project. */
function scripts(dir = 'scripts') {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? scripts(`${dir}/${e.name}`) : e.name.endsWith('.sh') ? [`${dir}/${e.name}`] : []);
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const code = (text) => text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
/** The shell word at `at`, without its quotes: a "$(command "with quotes of its own")" in it stays whole. */
function wordAt(text, at) {
  let word = '', depth = 0, quote = '';
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '(' && (depth || text[i - 1] === '$')) depth++;
    else if (c === ')' && depth) depth--;
    else if (!depth) {
      if (quote ? c === quote : c === '"' || c === "'") { quote = quote ? '' : c; continue; }
      if (!quote && /[\s;)]/.test(c)) break;
    }
    word += c;
  }
  return word;
}
/** What a script gives docker for an option, in the script's own words and without its comments. */
const given = (text, option) => [...code(text).matchAll(new RegExp(`(?<=^|[\\s(])(?:${option})[ =]+`, 'gm'))].map((m) => wordAt(m.input, m.index + m[0].length));
/** Other programs have a -p and a -v too: a port is a number or has a colon, and a mount has one before a folder's path. In
 *  docker's words -d, -i and -t can stand joined before the letter: -dp. */
const plain = (word) => word.replace(/\$\{[^}]*\}|\$\([^)]*\)/g, '');
const published = (text) => given(text, '-[dit]*p|--publish').filter((w) => /:|^\d+$/.test(plain(w)));
const mounts = (text) => given(text, '-[dit]*v|--volume').filter((w) => /:[/$]/.test(plain(w)));

const openPorts = (text) => [...published(text).filter((p) => !p.startsWith('127.0.0.1:')),
  ...[...code(text).matchAll(/(?<=\s)(?:--net(?:work)?[ =]host|-[dit]*P|--publish-all)(?=\s)/g)].map((m) => m[0])];
/** The jar and the plans are read by JMeter only; /results is where a run writes. */
const writable = (text) => [...mounts(text).filter((m) => !m.endsWith(':ro') && !m.endsWith(':/results')),
  ...given(text, '--mount').filter((m) => /(?:^|,)type=bind(?:,|$)/.test(m) && !/,(?:readonly|ro)(?:=true)?(?:,|$)/.test(m)
    && !/,(?:target|dst|destination)=\/results(?:,|$)/.test(m))];

/** What is wrong with a JMeter image's Dockerfile: one sentence a fault. */
function imageFaults(text) {
  const lines = code(text).replace(/\\\n/g, ' ').split('\n');
  const found = [];
  for (const l of lines.filter((x) => /\b(?:wget|curl)\b.*https?:/.test(x))) {
    // "||" anywhere in the line would let a wrong checksum pass
    if (!/(?:wget|curl)[^&;]*&&[^&;]*sha512sum -c - *&&/.test(l) || l.includes('||')) found.push('a download used before its checksum is checked');
  }
  const user = lines.filter((l) => /^USER\s/.test(l)).pop();
  if (!user || /^USER\s+(?:root|0)\b/.test(user)) found.push('JMeter runs as root');
  return found;
}

test('the Docker tools publish the dashboard on this computer only, and mount the jar and the plans read-only', () => {
  const files = scripts();
  assert.strictEqual(files.flatMap((f) => published(read(f))).length, 8, "six runs of the gate, one of the perf harness, and the README's helper");
  assert.deepStrictEqual(files.flatMap((f) => openPorts(read(f)).map((p) => `${f}: -p ${p}`)), []);
  assert.ok(files.flatMap((f) => mounts(read(f))).length >= 20);
  assert.deepStrictEqual(files.flatMap((f) => writable(read(f)).map((m) => `${f}: -v ${m}`)), []);
});

test("JMeter's image checks what it downloads and does not run as root", () => {
  assert.deepStrictEqual(imageFaults(read('docker/Dockerfile.jmeter')), []);
});

/**
 * What keeps a script's results file to one run: the old file goes before JMeter starts, because JMeter adds to a file that is
 * there, but not under a run of the script that is still open; and each row is written when it is made, because Ctrl-C removes
 * the container and with it what JMeter still holds (F-620). One sentence a fault.
 */
function resultsFileFaults(text) {
  const c = code(text); const run = c.indexOf('docker_run run '); const removed = c.search(/^\s*rm -f [^\n]*\/results\.jtl"/m);
  const noOther = /if \[\[ -z "\$\(docker ps -q --filter name=ld-dashboard-\)" \]\]; then\s*$/;
  return [...(removed < 0 || removed > run ? ['the runs before are in the file too'] : []),
    ...(removed >= 0 && !noOther.test(c.slice(0, removed)) ? ['a second start takes the file of a run that is still open'] : []),
    ...(/\s-Jjmeter\.save\.saveservice\.autoflush=true\s/.test(c.slice(run)) ? [] : ['Ctrl-C cuts the file within a row'])];
}

test("the README's Docker helper leaves a results file of one run, whole up to its last row", () => {
  assert.deepStrictEqual(resultsFileFaults(read('scripts/run-docker-dashboard.sh')), []);
  const run = 'docker_run run -d img \\\n    -l /results/results.jtl \\\n';
  assert.deepStrictEqual(resultsFileFaults(run), ['the runs before are in the file too', 'Ctrl-C cuts the file within a row']);
  const flushed = `${run}    -Jjmeter.save.saveservice.autoflush=true \\\n    -n\n`; const remove = 'rm -f "$R/results.jtl"\n';
  const alone = `if [[ -z "$(docker ps -q --filter name=ld-dashboard-)" ]]; then\n    ${remove}fi\n`;
  assert.deepStrictEqual(resultsFileFaults(alone + flushed), []);
  assert.deepStrictEqual(resultsFileFaults(flushed + alone), ['the runs before are in the file too']);
  assert.deepStrictEqual(resultsFileFaults(remove + flushed), ['a second start takes the file of a run that is still open']);
});

test('the wrong forms are found', () => {
  assert.deepStrictEqual(openPorts('docker_run run -d \\\n    -p "${DASHBOARD_PORT}:7566" \\\n'), ['${DASHBOARD_PORT}:7566']);
  assert.deepStrictEqual(openPorts('docker_run run -p 0.0.0.0:7599:7566 -p "127.0.0.1:$PERF_PORT:7566" img'), ['0.0.0.0:7599:7566']);
  assert.deepStrictEqual(openPorts('    # -p "7566:7566"\n    mkdir -p "$OUT"'), []);
  assert.deepStrictEqual(openPorts('docker_run run --publish "7599:7566" img'), ['7599:7566']);
  assert.deepStrictEqual(openPorts('docker_run run --publish=9999:9999 -p 8080 img'), ['9999:9999', '8080']);
  assert.deepStrictEqual(openPorts('docker_run run --network host img; docker_run run -d -P img'), ['--network host', '-P']);
  assert.deepStrictEqual(openPorts('docker run -dp 7566:7566 img; docker run -itp "7599:7566" img; docker run -dp 127.0.0.1:1:2 img; docker run -dP img'), ['7566:7566', '7599:7566', '-dP']);
  assert.deepStrictEqual(openPorts('docker_run run --network none -p "127.0.0.1:${PORT:-7566}:7566" --name "$X" img'), []);
  assert.strictEqual(writable('-v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR")" \\').length, 1);
  assert.strictEqual(writable('-v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR"):ro" \\').length, 0);
  assert.strictEqual(writable('-v "$(docker_host_path "$OUT"):/results" -v "$(docker_host_path "$PLANS/$P"):/test/$P"').length, 1);
  assert.deepStrictEqual(writable('docker run -v "$PWD:/test" --volume /tmp/a:/b:ro img; m=(-v "$HOME/x":/y)'), ['$PWD:/test', '$HOME/x:/y']);
  assert.deepStrictEqual(writable('docker run --mount type=bind,source="$PWD/a b",target=/test --mount type=bind,src=/a,dst=/b,readonly img'), ['type=bind,source=$PWD/a b,target=/test']);
  assert.deepStrictEqual(writable('docker run --mount "type=bind,src=$OUT,dst=/results" --mount type=bind,src=/a,dst=/b,ro=true --mount type=tmpfs,dst=/t img'), []);
  assert.deepStrictEqual(writable('command -v cygpath; awk -F, -v child="${C:-none}" 1; grep -v "a:b"'), []);
  const fetch = (check) => `FROM a\nRUN wget -q https://archive.apache.org/x.tgz \\\n    ${check}&& tar -xzf x.tgz\n`;
  assert.deepStrictEqual(imageFaults(fetch('')), ['a download used before its checksum is checked', 'JMeter runs as root']);
  assert.deepStrictEqual(imageFaults(fetch('&& echo "$S  x.tgz" | sha512sum -c - ') + 'USER 1000:1000\nUSER root\n'), ['JMeter runs as root']);
  assert.deepStrictEqual(imageFaults(fetch('&& echo "$S  x.tgz" | sha512sum -c - ') + 'USER 1000:1000\n'), []);
  for (const passedOver of ['&& echo "$S  x.tgz" | (sha512sum -c - || true) ', '&& echo "$S  x.tgz" | sha512sum -c - ; true ']) {
    assert.deepStrictEqual(imageFaults(fetch(passedOver) + 'USER 1000:1000\n'), ['a download used before its checksum is checked']);
  }
});
// made with love for performance testing
