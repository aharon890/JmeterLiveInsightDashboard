/**
 * The column decoder (rowsToObjects, decodeColumnar) against Columnar.java's contract: the
 * laws D1 to D6 of relations.js over generated maps and three real catch-ups.
 */
'use strict';

const { law } = require('./law');

law('D1', 'decoding an encoded map gives every field and value back', 1000);
law('D2', 'no sampler name is lost, whatever the name', 200);
law('D3', 'the order of the columns does not matter', 150);
law('D4', 'a map in object form passes through as the same object', 150);
law('D5', 'every per-sampler map of a message is decoded, and nothing else changes', 1000);
law('D6', 'the real wire: every row as long as its columns, every object exactly the columns', 300);

// made with love for performance testing
