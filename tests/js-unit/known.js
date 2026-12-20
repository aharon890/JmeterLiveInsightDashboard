/**
 * Known differences: cases a law finds wrong that wait as candidates of the master test plan
 * (found by mission M-LID-SELFTEST-01, 2026-12-20). A case matching one is left out of its law's
 * test, so the gate stays a test of everything else, and is shown by a TODO test of its own
 * that fails until the page changes. When the page is fixed, the TODO test passes: remove
 * the entry then. A known entry never hides any other failure of its law.
 */
'use strict';

const KNOWN = [
    { law: 'D2', candidate: 'C-0065', words: 'a sampler named __proto__ is lost by the column decoder',
        match: /; lost \["__proto__"\]$/ },
    { law: 'F9', candidate: 'C-0066', words: 'a button reads "Nm60s" at some intervals in the old millisecond unit',
        match: /= "\d+m60s" \(/ },
    { law: 'F13b', candidate: 'C-0067', words: 'a legend name is cut inside a character outside the Basic Multilingual Plane',
        match: /\\ud[89ab][0-9a-f]{2}\.\.\." cuts a character in two$/ },
    { law: 'F15', candidate: 'C-0068', words: 'the small charts\' axis reads "N:60" when the test started up to 500 ms past a second',
        match: /= "\d+:60" \(seconds past 59\)$/ }
];

/** The failures of a law's result that no known entry explains. */
function unknownFailures(id, result) {
    const known = KNOWN.filter((k) => k.law === id);
    return result.failures.filter((f) => !known.some((k) => k.match.test(f)));
}

module.exports = { KNOWN, unknownFailures };

// made with love for performance testing
