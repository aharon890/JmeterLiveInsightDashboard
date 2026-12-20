/**
 * One law as one test: it must compare at least `min` values (a law that compared nothing has
 * proven nothing, and would pass), and none may fail. The failure lists the first cases.
 * A case that a known difference explains (known.js) is shown by a TODO test instead.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { loadPage } = require('./harness');
const { LAWS } = require('./relations');
const { KNOWN, unknownFailures } = require('./known');

const results = new Map();
function result(id) {
    if (!results.has(id)) results.set(id, LAWS[id](loadPage()));
    return results.get(id);
}

function law(id, title, min) {
    test(id + ': ' + title, () => {
        const r = result(id);
        assert.ok(r.checked >= min, id + ' compared ' + r.checked + ' values, fewer than ' + min + ': it proves nothing');
        assert.ok(r.failed === r.failures.length, id + ': ' + r.failed + ' failures, more than the ' + r.failures.length + ' kept');
        const unknown = unknownFailures(id, r);
        assert.strictEqual(unknown.length, 0, id + ': ' + unknown.length + ' of ' + r.checked + ' comparisons failed. The first:\n  '
            + unknown.slice(0, 25).join('\n  '));
    });
    for (const k of KNOWN.filter((x) => x.law === id)) {
        test(id + ', known difference ' + k.candidate + ': ' + k.words, { todo: k.candidate + ' waits for its retest' }, () => {
            const hits = result(id).failures.filter((f) => k.match.test(f));
            assert.strictEqual(hits.length, 0, hits.length + ' cases, the first:\n  ' + hits.slice(0, 10).join('\n  '));
        });
    }
}

module.exports = { law };

// made with love for performance testing
