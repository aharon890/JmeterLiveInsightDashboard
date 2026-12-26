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
/** The README's helper for a computer without JMeter. What it publishes is the owner's to decide (F-334). */
const HELPER = 'scripts/run-docker-dashboard.sh';

/** Every shell script under scripts/, by its path from the project. */
function scripts(dir = 'scripts') {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? scripts(`${dir}/${e.name}`) : e.name.endsWith('.sh') ? [`${dir}/${e.name}`] : []);
}
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
/** The published ports (-p <what>) and the mounts (-v "<what>") a script gives docker, without its comments. */
const code = (text) => text.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
const published = (text) => [...code(text).matchAll(/(?:^|\s)-p "?([^"\s]*:7566)"?/g)].map((m) => m[1]);
const mounts = (text) => [...code(text).matchAll(/-v "(\$\(docker_host_path "[^"]*"\):(?:[^"$]|\$\w+|\$\([^)]*\))*)"/g)].map((m) => m[1]);

const openPorts = (text) => published(text).filter((p) => !p.startsWith('127.0.0.1:'));
/** The jar and the plans are read by JMeter only; /results is where a run writes. */
const writable = (text) => mounts(text).filter((m) => !m.endsWith(':ro') && !m.endsWith(':/results'));

/** What is wrong with a JMeter image's Dockerfile: one sentence a fault. */
function imageFaults(text) {
  const lines = code(text).replace(/\\\n/g, ' ').split('\n');
  const found = [];
  for (const l of lines.filter((x) => /\b(?:wget|curl)\b.*https?:/.test(x))) {
    if (!/(?:wget|curl)[^&;]*(?:&&|;)[^&;]*sha512sum -c -/.test(l)) found.push('a download used before its checksum is checked');
  }
  const user = lines.filter((l) => /^USER\s/.test(l)).pop();
  if (!user || /^USER\s+(?:root|0)\b/.test(user)) found.push('JMeter runs as root');
  return found;
}

test('the Docker tools publish the dashboard on this computer only, and mount the jar and the plans read-only', () => {
  const files = scripts().filter((f) => f !== HELPER);
  assert.strictEqual(files.flatMap((f) => published(read(f))).length, 7, 'six runs of the gate and one of the perf harness');
  assert.deepStrictEqual(files.flatMap((f) => openPorts(read(f)).map((p) => `${f}: -p ${p}`)), []);
  assert.ok(files.flatMap((f) => mounts(read(f))).length >= 20);
  assert.deepStrictEqual(files.flatMap((f) => writable(read(f)).map((m) => `${f}: -v ${m}`)), []);
});

test("JMeter's image checks what it downloads and does not run as root", () => {
  assert.deepStrictEqual(imageFaults(read('docker/Dockerfile.jmeter')), []);
});

test("F-334, the owner decides: the README's helper publishes the dashboard on every address of the computer", { todo: 'F-334 waits for the owner' }, () => {
  assert.deepStrictEqual([...openPorts(read(HELPER)), ...writable(read(HELPER))], []);
});

test('the wrong forms are found', () => {
  assert.deepStrictEqual(openPorts('docker_run run -d \\\n    -p "${DASHBOARD_PORT}:7566" \\\n'), ['${DASHBOARD_PORT}:7566']);
  assert.deepStrictEqual(openPorts('docker_run run -p 0.0.0.0:7599:7566 -p "127.0.0.1:$PERF_PORT:7566" img'), ['0.0.0.0:7599:7566']);
  assert.deepStrictEqual(openPorts('    # -p "7566:7566"\n    mkdir -p "$OUT"'), []);
  assert.strictEqual(writable('-v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR")" \\').length, 1);
  assert.strictEqual(writable('-v "$(docker_host_path "$PLUGIN_JAR"):$CONTAINER_EXT/$(basename "$PLUGIN_JAR"):ro" \\').length, 0);
  assert.strictEqual(writable('-v "$(docker_host_path "$OUT"):/results" -v "$(docker_host_path "$PLANS/$P"):/test/$P"').length, 1);
  const fetch = (check) => `FROM a\nRUN wget -q https://archive.apache.org/x.tgz \\\n    ${check}&& tar -xzf x.tgz\n`;
  assert.deepStrictEqual(imageFaults(fetch('')), ['a download used before its checksum is checked', 'JMeter runs as root']);
  assert.deepStrictEqual(imageFaults(fetch('&& echo "$S  x.tgz" | sha512sum -c - ') + 'USER 1000:1000\nUSER root\n'), ['JMeter runs as root']);
  assert.deepStrictEqual(imageFaults(fetch('&& echo "$S  x.tgz" | sha512sum -c - ') + 'USER 1000:1000\n'), []);
});
// made with love for performance testing
