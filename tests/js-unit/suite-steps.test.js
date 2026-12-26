/**
 * The LID suite takes a run's transaction steps from JMeter's calculator, and reads no pattern of its own (F-121).
 *
 * `--children` names the steps. The suite used to make a second regular expression of it, beside the calculator's: code
 * scanning rightly flagged that, and two patterns that differed went unnoticed, with false failures as the only sign.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const SUITE = path.join(__dirname, '..', '..', 'scripts', 'suite', 'lid-suite.mjs');

/** The suite over a run folder whose jmeter-aggregate.json was made with `pattern` (null: there is none). */
function suite(pattern, ...args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-steps-'));
  try {
    fs.writeFileSync(path.join(dir, 'results.jtl'), 'timeStamp,elapsed,label,success\n1797980000000,20,TX pay,true\n1797980000000,20,TX step card,true\n');
    fs.writeFileSync(path.join(dir, 'sse.ndjson'), '');
    if (pattern !== null) fs.writeFileSync(path.join(dir, 'jmeter-aggregate.json'), JSON.stringify({ steps: { pattern, labels: pattern ? ['TX step card'] : [] } }));
    const env = { ...process.env, JMETER_HOME: '', LID_SUITE_CHILDREN: '' };
    const r = spawnSync(process.execPath, [SUITE, dir, ...args], { encoding: 'utf8', env, windowsHide: true });
    return { exit: r.status, said: r.stderr.trim() };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('a run whose steps were named otherwise, or not at all, is unusable (exit 2)', () => {
  // The folder holds no recording: the suite that accepts the steps says so next, and stops there.
  const accepted = { exit: 2, said: 'lid suite: sse.ndjson holds no live update' };
  assert.deepStrictEqual(suite('^TX step ', '--children', '^TX step '), accepted);
  assert.deepStrictEqual(suite('', '--families', 'L6'), accepted);
  for (const [made, given] of [['^TX step ', ['--children', '^TX ']], ['^TX step ', []], ['', ['--children', '^TX step ']], ['^TX step ', ['--children', '(']]]) {
    const r = suite(made, ...given);
    assert.strictEqual(r.exit, 2);
    assert.match(r.said, /^lid suite: jmeter-aggregate\.json was made with .*give both the same/);
  }
  // What Java on Windows is handed of a letter outside the computer's code page: giving both the same does not help there.
  assert.match(suite('^TX step ??', '--children', '^TX step \u65e5\u672c').said, /write such a letter as \\uXXXX/);
  assert.doesNotMatch(suite('^TX ', '--children', '^TX step ').said, /uXXXX/);
  const none = suite(null, '--children', '^TX step ');
  assert.strictEqual(none.exit, 2);
  assert.match(none.said, /no readable jmeter-aggregate\.json to name the steps/);
});

test('the suite makes no regular expression from what it is given', () => {
  assert.doesNotMatch(fs.readFileSync(SUITE, 'utf8'), /\bRegExp\s*\(/);
});
// made with love for performance testing
