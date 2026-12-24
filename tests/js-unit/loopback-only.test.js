/**
 * No test plan opens a port to the network (F-420).
 *
 * JMeter's HttpMirrorServer always listens on every interface: it opens `new ServerSocket(port)` and has no setting for an
 * address (JMeter 5.6.3, HttpMirrorServer.java line 143). Four of the suite's plans started one, on the computer itself in
 * the release check and in run-local.sh, while their comments and log lines said 127.0.0.1. They open the socket themselves
 * now, on the loopback address, and hand each connection to JMeter's own HttpMirrorThread. This reads every plan, so the
 * class cannot come back, nor a server socket that names no address. WIR's test-plans/js-unit has the same test.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PLANS = path.join(__dirname, '..', '..', 'test-plans');

/** Every .jmx under test-plans/, the perf harness's included. */
function plans(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? plans(path.join(dir, e.name)) : e.name.endsWith('.jmx') ? [path.join(dir, e.name)] : []);
}

/** What a plan's text opens to every interface: one sentence a place. */
function openToTheNetwork(text) {
  const found = [];
  if (/new\s+[\w.]*HttpMirrorServer\s*\(|HttpMirrorControl/.test(text)) found.push("JMeter's HttpMirrorServer, which listens on every interface");
  for (const m of text.matchAll(/new\s+(?:java\.net\.)?ServerSocket\s*\(([^;\n]*)/g)) {
    if (!/getByName\('127\.0\.0\.1'\)|getLoopbackAddress\(\)/.test(m[1])) found.push(`a ServerSocket that names no loopback address: ${m[0]}`);
  }
  return found;
}

test('no test plan opens a port to the network', () => {
  const files = plans(PLANS);
  assert.ok(files.length >= 10, `${files.length} plans read`);
  const mirrors = files.filter((f) => /HttpMirrorThread/.test(fs.readFileSync(f, 'utf8')));
  assert.ok(mirrors.length >= 4, `${mirrors.length} plans with a mirror read`);
  assert.deepStrictEqual(files.flatMap((f) => openToTheNetwork(fs.readFileSync(f, 'utf8')).map((s) => `${path.relative(PLANS, f)}: ${s}`)), []);
});

test('the rule sees each way to do it, and passes the loopback address', () => {
  for (const wrong of ['def s = new org.apache.jmeter.protocol.http.control.HttpMirrorServer(port)', '<HttpMirrorControl guiclass="HttpMirrorControlGui">',
    'def s = new ServerSocket(0)', 'new java.net.ServerSocket(port, 50)', "new java.net.ServerSocket(p, 50, java.net.InetAddress.getByName('0.0.0.0'))"]) {
    assert.strictEqual(openToTheNetwork(wrong).length, 1, wrong);
  }
  assert.deepStrictEqual(openToTheNetwork("new java.net.ServerSocket(p, 50, java.net.InetAddress.getByName('127.0.0.1'))"), []);
});
