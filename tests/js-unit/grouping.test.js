/**
 * The grouping of chart points (downsample, getGranularity, groupedWindowStart, bucketSpan):
 * the laws G1 to G13 of relations.js over generated runs, hand-made edge runs and three real
 * catch-ups. A law's minimum is a floor on what it compared, so it cannot pass on nothing.
 */
'use strict';

const { law } = require('./law');

law('G1', 'one point per period that holds a slot, at the period\'s start', 1000);
law('G2', 'grouping keeps the sample count: a rate point times its period is its slots\' samples', 1000);
law('G3', 'grouping keeps the maximum', 1000);
law('G4', 'grouping keeps the mean weighted by sample count', 1000);
law('G5', 'percentiles: the server\'s exact minute at 1 m, the weighted mean below', 1000);
law('G6', 'at one update a point, the raw data', 500);
law('G7', 'a closed period never changes, as slots arrive or the window starts later', 1000);
law('G8', 'the newest period while live is over the seconds covered so far', 200);
law('G9', 'Auto: the raw data below 150 points, then each step in order', 1000);
law('G10', 'the window starts on the period its start falls in', 1000);
law('G11', 'each button is its updates times the interval, labelled as the docs show', 20);
law('G12', 'older minutes are drawn as they are', 500);
law('G13', 'the minute the live slots begin in is drawn whole, or not at all', 500);

// made with love for performance testing
