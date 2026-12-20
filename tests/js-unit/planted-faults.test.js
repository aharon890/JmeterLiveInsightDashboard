/**
 * The red proof, kept in the gate: every planted fault of planted-faults.js must turn the laws
 * it names red. A law that a planted change of its own rule leaves green cannot fail, and is
 * worse than none, because it is counted.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { loadPage } = require('./harness');
const { LAWS } = require('./relations');
const { FAULTS, plant } = require('./planted-faults');
const { unknownFailures } = require('./known');

for (const fault of FAULTS) {
    test('planted fault ' + fault.id + ' (' + fault.why + ') is caught by ' + fault.must.join(' and '), () => {
        const page = loadPage({ script: plant(fault) });
        for (const id of fault.must) {
            const r = LAWS[id](page);
            // Only failures no known difference explains count: a known case would make any fault look caught.
            assert.ok(unknownFailures(id, r).length > 0, id + ' stayed green with the fault ' + fault.id + ' planted (' + r.checked + ' comparisons)');
        }
    });
}

test('every law that has a planted fault is named by one, and every fault names a known law', () => {
    for (const fault of FAULTS) for (const id of fault.must) assert.ok(LAWS[id], fault.id + ' names an unknown law ' + id);
});

// made with love for performance testing
