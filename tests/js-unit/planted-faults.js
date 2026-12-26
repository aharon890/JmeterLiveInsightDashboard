/**
 * Planted faults: each is one text change of a copy of the page's script, which the laws it
 * names must catch. planted-faults.test.js runs every one on every run of the gate, so a law
 * that stops being able to fail is noticed the day it happens, not at the next review.
 *
 * Each anchor must occur exactly once in the page's script. The page holds copies of some
 * formatters inside the exported snapshot's template, so an anchor shared with the copy would
 * plant the fault in the wrong place, or in both; plant() refuses it rather than guess.
 *
 * The first eight are grouping rules, two of them the rules the page really had before
 * (grouping by position, the rate over the slots present).
 */
'use strict';

const { pageScript } = require('./harness');

const FAULTS = [
    { id: 'group-by-position', why: 'a period starts at its first slot, not on the clock (the page before October 2026)',
        anchor: 'var k=Math.floor(times[i]/G)*G,end=i;', change: 'var k=times[i],end=i;', must: ['G1', 'G7'] },
    { id: 'rate-over-slots-present', why: 'a rate over the slots present, not the period\'s length (the sparse-sampler rule the page had)',
        anchor: 'val=any?sum/(open||cut?end-i:G/iv):null;', change: 'val=any?sum/(end-i):null;', must: ['G2'] },
    { id: 'mean-not-weighted', why: 'the plain mean instead of the mean weighted by sample count',
        anchor: 'if(sw>0){val=sv/sw}', change: 'if(false){val=sv/sw}', must: ['G4'] },
    { id: 'max-is-a-mean', why: 'Max grouped like a mean',
        anchor: 'var useMax=metric&&DS_MAX[metric]', change: 'var useMax=false', must: ['G3'] },
    { id: 'period-one-slot-long', why: 'a period also takes the slot that starts at its end',
        anchor: 'while(end<times.length&&times[end]<k+G)end++;', change: 'while(end<times.length&&times[end]<=k+G)end++;', must: ['G1', 'G2'] },
    { id: 'minute-percentile-not-exact', why: 'at 1 m the server\'s exact minute is not used',
        anchor: 'if(usePct&&!cut){var e=ov(k);if(e!==undefined)val=e}', change: 'if(false){var e=ov(k);if(e!==undefined)val=e}', must: ['G5'] },
    { id: 'auto-raw-below-100', why: 'Auto leaves the raw data at 100 points, not 150',
        anchor: 'if(pts<150)return 1;', change: 'if(pts<100)return 1;', must: ['G9'] },
    { id: 'window-not-on-period', why: 'the window starts at its plain start, not at its period\'s',
        anchor: 'while(ws>0&&S.timestamps[ws-1]>=k)ws--;', change: '', must: ['G10'] },
    { id: 'decoder-columns-shifted', why: 'each value read from the next column',
        anchor: 'for(var i=0;i<n;i++)x[c[i]]=r[i];', change: 'for(var i=0;i<n;i++)x[c[i]]=r[(i+1)%n];', must: ['D1', 'D6'] },
    { id: 'decoder-skips-overview', why: 'the overview list not decoded',
        anchor: '[d.recentBuckets,d.overviewBuckets,d.overview].forEach', change: '[d.recentBuckets,d.overviewBuckets].forEach', must: ['D5'] },
    { id: 'cell-ms-rounded', why: 'table cells round the milliseconds instead of cutting them',
        anchor: 'function fmtCellMs(n){return NF_INT.format(Math.trunc(n||0))}', change: 'function fmtCellMs(n){return NF_INT.format(Math.round(n||0))}', must: ['F4'] },
    { id: 'seconds-from-1001', why: 'seconds above 1,000 ms instead of from it',
        anchor: "if(n>=1000)return(n/1000).toFixed(1)+' s'", change: "if(n>1000)return(n/1000).toFixed(1)+' s'", must: ['F2'] },
    { id: 'axis-seconds-from-1001', why: 'axis labels switch to seconds above 1,000 ms instead of from it',
        anchor: "if(n>=1000)return(n/1000).toFixed(1)+'s'", change: "if(n>1000)return(n/1000).toFixed(1)+'s'", must: ['F3'] },
    { id: 'rate-never-per-hour', why: 'a rate under one a minute stays per minute',
        anchor: "if(n<1){n*=60;u='hour'}", change: '', must: ['F16'] },
    { id: 'rate-ties-rounded-up', why: 'a rate exactly between two last digits rounds up, where Java\'s DecimalFormat takes the even one',
        anchor: "if(/[02468]$/.test(q))s=q", change: '', must: ['F16'] },
    { id: 'mini-seconds-to-3-minutes', why: 'the small charts count in seconds up to 3 minutes instead of 2',
        anchor: "if(elapsed<120)return Math.round(elapsed)+'s'", change: "if(elapsed<180)return Math.round(elapsed)+'s'", must: ['F15'] },
    { id: 'escape-misses-quote', why: 'escH leaves the double quote',
        anchor: 'function escH(s){return String(s).replace(/[&<>"]/g,c=>ESC_H[c])}', change: 'function escH(s){return String(s).replace(/[&<>]/g,c=>ESC_H[c])}', must: ['F11'] },
    { id: 'script-json-keeps-lt', why: 'jsonForScript leaves "<", so a name can end the snapshot\'s script',
        anchor: String.raw`.replace(/</g,'\\u003c')`, change: '', must: ['F12'] },
    { id: 'duration-rounded', why: 'the duration rounds the seconds instead of cutting them',
        anchor: 'function fmtDur(ms){var s=Math.floor(ms/1e3)', change: 'function fmtDur(ms){var s=Math.round(ms/1e3)', must: ['F7'] }
];

/** The page's script with one fault planted. */
function plant(fault, script) {
    const source = script === undefined ? pageScript() : script;
    const count = source.split(fault.anchor).length - 1;
    if (count !== 1) {
        throw new Error('planted fault ' + fault.id + ': its anchor occurs ' + count + ' times in the page script, not once: '
            + JSON.stringify(fault.anchor));
    }
    return source.replace(fault.anchor, () => fault.change);
}

module.exports = { FAULTS, plant };

// made with love for performance testing
