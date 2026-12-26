/**
 * The page's number, time and text formats: the laws F1 to F16 of relations.js over numbers
 * at every format's edges and random ones of every size, and over generated names.
 */
'use strict';

const { law } = require('./law');

law('F1', 'counts grouped exactly, other numbers to one decimal', 1000);
law('F2', 'cards and tooltips: ms, s or min from the value, read back within the last digit', 1000);
law('F3', 'axis labels: ms, s or m from the value', 1000);
law('F4', 'table cells: whole milliseconds, cut as the Aggregate Report cuts a mean', 1000);
law('F5', 'KB/s to two decimals', 1000);
law('F6', 'error % to two decimals', 500);
law('F7', 'durations as HH:MM:SS, the seconds cut', 1000);
law('F8', 'time labels in Elapsed and Clock mode', 1000);
law('F9', 'button periods read back within a tenth of a second, or half a second from a minute', 1000);
law('F10', 'the idle timeout in its largest whole unit', 500);
law('F11', 'names shown as text: every special character escaped, and only those', 1000);
law('F12', 'the snapshot\'s data: the same object back, and no "<" to end its script', 300);
law('F13', 'legend names capped at 30 characters', 1000);
law('F13b', 'a legend name is never cut between the two halves of one character', 1000);
law('F14', 'a German reader sees the same text', 1000);
law('F15', 'the small charts\' time axis counts from the start: "Ns" under 2 minutes, "M:SS" under 2 hours', 100000);
law('F16', 'throughput per second, minute or hour, in the words of JMeter\'s Aggregate Report', 600);

// made with love for performance testing
