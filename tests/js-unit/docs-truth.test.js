/**
 * What the documentation says about LID's settings is what the plugin does (LID suite L11,
 * M-LID-DOCUMENTATION-01). The model is WIR's check W27 (test-plans/js-unit/docs-truth.test.js there).
 *
 *  L11-001  every `live.dashboard.*` name in README.md and docs/ is one the plugin reads. A renamed or
 *           retired property left in a page sends a reader to a setting that does nothing, and JMeter
 *           says nothing about a -J property nobody reads.
 *  L11-002  every property the plugin reads is named in some page: a name only the code knows is a
 *           setting no reader can find.
 *  L11-003  both settings references, README.md's table and Tutorial 10's tables, list every
 *           `live.dashboard.*` property the plugin reads, and nothing else. README sends readers to
 *           Tutorial 10 as the full reference; a property missing from one is missing for its readers.
 *  L11-004  the default each reference gives is the code's default.
 *  L11-005  the listener panel: the settings README.md and Tutorial 10 say have a field are the ones the
 *           panel saves, and Tutorial 10's panel table gives each field's label and default as the panel
 *           has them.
 *
 * The plugin's names and defaults are read from its sources (LiveDashboardListener.java,
 * LiveDashboardListenerGui.java, DashboardServer.java), not from a list kept here, so a source this
 * check cannot read fails it rather than passing on nothing. The planted faults below are the red
 * proof, kept in the gate as planted-faults.test.js keeps the laws': each must turn its check red.
 * LID_DOCS_TRUTH_JSONL=<file> appends one result line per check (the test system's format F3).
 * No DOM, no fixture, no network, no JMeter.
 */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const PKG = 'src/main/java/com/jmeterinsight/livedashboard';
const LISTENER = PKG + '/plugin/LiveDashboardListener.java';
const GUI = PKG + '/plugin/LiveDashboardListenerGui.java';
const SERVER = PKG + '/server/DashboardServer.java';
const TUTORIAL_10 = 'docs/Tutorial/10-Configuration.md';

/** Names the docs may mention that are deliberately not settings, each with the place that says so. */
const NOT_A_PROPERTY = {
    'live.dashboard.allowed.hosts': 'docs/TODO.md names it as the opt-in that does not exist',
};
/** Names the plugin reads that are not for readers, each with why. */
const INTERNAL = {
    'live.dashboard.test.mode': 'a Java system property the tests set so Shutdown leaves their JVM running (DashboardServerTest, the suite\'s LID-L8-090)',
};
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

function mdFiles(dir) {
    const out = [];
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = dir + '/' + e.name;
        if (e.isDirectory()) out.push(...mdFiles(rel));
        else if (e.name.endsWith('.md')) out.push(rel);
    }
    return out.sort();
}

/** The files the check reads, as text: the docs and the three sources. */
function readTree() {
    const files = {};
    for (const rel of ['README.md', ...mdFiles('docs'), LISTENER, GUI, SERVER]) {
        files[rel] = fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
    }
    return files;
}

// ------------------------------------------------------------------ what the plugin reads

/** A `static final` constant of a source, as written: `= 7566;`, `= "localhost";`, `= 500;`. */
function constantOf(src, name, file) {
    const m = src.match(new RegExp('\\b' + name + '\\s*=\\s*("(?:[^"\\\\]|\\\\.)*"|-?[\\d.]+|true|false)\\s*;'));
    assert.ok(m, `${file} no longer defines ${name} as a literal - this check cannot read the default`);
    return m[1].startsWith('"') ? JSON.parse(m[1]) : m[1];
}

/** A method's body, from its name to the brace that closes it. */
function bodyOf(src, signature, file) {
    const at = src.indexOf(signature);
    assert.ok(at >= 0, `${file} has no ${signature.trim()} - this check cannot read it`);
    let depth = 0;
    for (let i = src.indexOf('{', at); i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
    }
    assert.fail(`${file}: ${signature.trim()} never closes`);
}

/**
 * The code's default of each live.dashboard property, by the constant's name in LiveDashboardListener.
 * Each is read from where the plugin takes it, so a refactor that moves one fails here with its name.
 */
const DEFAULT_RULES = {
    PORT: s => constantOf(s, 'DEFAULT_PORT', LISTENER),
    BIND_ADDRESS: s => constantOf(s, 'DEFAULT_BIND', LISTENER),
    UPDATE_INTERVAL: s => constantOf(s, 'DEFAULT_UPDATE_INTERVAL_SECONDS', LISTENER),
    MAX_RETENTION: s => constantOf(s, 'DEFAULT_MAX_RETENTION_SECONDS', LISTENER),
    HIDE_PATTERNS: s => constantOf(s, 'DEFAULT_HIDE_PATTERNS_STR', LISTENER),
    SLA_P95: s => matchOf(s, /getDoubleConfig\(SLA_P95,\s*(-?[\d.]+)\)/, 'getDoubleConfig(SLA_P95, <default>)'),
    SLA_ERROR_RATE: s => matchOf(s, /getDoubleConfig\(SLA_ERROR_RATE,\s*(-?[\d.]+)\)/, 'getDoubleConfig(SLA_ERROR_RATE, <default>)'),
    // T, after JMeter's own apdex_satisfied_threshold, which defaults to this constant too
    APDEX_THRESHOLD: s => constantOf(s, 'DEFAULT_APDEX_THRESHOLD', LISTENER),
    MAX_ERROR_SAMPLES: s => constantOf(s, 'DEFAULT_MAX_ERROR_SAMPLES', LISTENER),
    IDLE_TIMEOUT: s => constantOf(s, matchOf(s, /getIntConfig\(IDLE_TIMEOUT,\s*(\w+)\)/, 'getIntConfig(IDLE_TIMEOUT, <default>)'), LISTENER),
    ENABLED: s => matchOf(s, /getPropDefault\(ENABLED,\s*(true|false)\)/, 'getPropDefault(ENABLED, <default>)'),
    OPEN_BROWSER: s => {
        const returns = [...bodyOf(s, 'boolean shouldOpenBrowser()', LISTENER).matchAll(/return\s+(true|false)\s*;/g)];
        assert.ok(returns.length, `${LISTENER}: shouldOpenBrowser() has no literal default to return`);
        return returns[returns.length - 1][1];
    },
    // read with getProperty and no default: unset is "not set"
    ACCESS_TOKEN: s => { matchOf(s, /AccessLink\.from\(JMeterUtils\.getProperty\(ACCESS_TOKEN\)\)/, 'AccessLink.from(JMeterUtils.getProperty(ACCESS_TOKEN))', true); return 'not set'; },
};

function matchOf(src, re, what, whole) {
    const m = src.match(re);
    assert.ok(m, `${LISTENER} no longer reads ${what} - this check cannot read the default`);
    return whole ? m[0] : m[1];
}

function pluginNames(files) {
    const listener = files[LISTENER];
    const byConstant = {};                                   // PORT -> live.dashboard.port
    for (const m of listener.matchAll(/public static final String (\w+)\s*=\s*"(live\.dashboard\.[^"]+)"/g)) byConstant[m[1]] = m[2];
    const jmeter = [...listener.matchAll(/public static final String \w+\s*=\s*"(jmeter\.[^"]+)"/g)].map(m => m[1]);
    const literal = [...listener.matchAll(/JMeterUtils\.getProp(?:erty|Default)\(\s*"([^"]+)"/g)].map(m => m[1]);
    const internal = [...files[SERVER].matchAll(/Boolean\.getBoolean\("(live\.dashboard\.[^"]+)"\)/g)].map(m => m[1]);
    // A source this check could not parse would pass on nothing.
    assert.ok(Object.keys(byConstant).length >= 13, `only ${Object.keys(byConstant).length} live.dashboard names read from ${LISTENER} - the parse broke`);
    for (const c of Object.keys(byConstant)) assert.ok(DEFAULT_RULES[c], `${LISTENER} names ${c} = ${byConstant[c]}, whose default this check does not know how to read - add it to DEFAULT_RULES`);
    for (const n of internal) assert.ok(INTERNAL[n], `${SERVER} reads ${n}, which this check does not know - add it to INTERNAL with the reason, or document it`);
    const defaults = {};
    for (const [c, name] of Object.entries(byConstant)) defaults[name] = String(DEFAULT_RULES[c](listener));
    return { byConstant, settings: Object.values(byConstant), other: [...new Set([...jmeter, ...literal])], internal, defaults };
}

/** The listener panel: each field's label, default (clearGui) and the property it saves (modifyTestElement). */
function panel(files, byConstant) {
    const gui = files[GUI], listener = files[LISTENER];
    const labels = {};
    for (const m of gui.matchAll(/addField\(\w+,\s*"([^"]+)",\s*(\w+)\)/g)) labels[m[2]] = m[1];
    for (const m of gui.matchAll(/(\w+)\s*=\s*new JCheckBox\("([^"]+)"/g)) labels[m[1]] = m[2];
    const value = expr => {
        let m;
        if ((m = expr.match(/^"(.*)"$/))) return m[1];
        if ((m = expr.match(/^(true|false)$/))) return m[1];
        if ((m = expr.match(/^(?:String\.valueOf\()?LiveDashboardListener\.(\w+)\)?$/))) return String(constantOf(listener, m[1], LISTENER));
        assert.fail(`${GUI}: clearGui sets a field to ${expr}, which this check cannot read`);
    };
    const defaults = {};
    for (const m of bodyOf(gui, 'void clearGui()', GUI).matchAll(/(\w+)\.(?:setText|setSelectedItem|setSelected)\((.+)\);/g)) defaults[m[1]] = value(m[2].trim());
    const saves = {};
    const save = bodyOf(gui, 'void modifyTestElement(', GUI);
    const declaration = v => (save.match(new RegExp('\\b' + v + '\\s*=([^;]*);')) || [])[1] || '';
    for (const m of save.matchAll(/setProperty\(LiveDashboardListener\.(\w+),([^;]*)\);/g)) {
        // the field is named in the call, or in the line that read it into a variable (bind, intervalSec, retentionMin)
        let field = Object.keys(labels).find(f => m[2].includes(f));
        for (const v of m[2].match(/\b[a-z]\w*\b/g) || []) {
            if (field) break;
            field = Object.keys(labels).find(f => declaration(v).includes(f));
        }
        assert.ok(field, `${GUI}: modifyTestElement saves ${m[1]} from a field this check cannot find`);
        saves[field] = byConstant[m[1]];
    }
    assert.ok(Object.keys(labels).length >= 6 && Object.keys(saves).length >= 6, `${GUI}: only ${Object.keys(labels).length} labelled fields and ${Object.keys(saves).length} saved properties read - the parse broke`);
    return Object.keys(saves).map(f => ({ field: f, label: labels[f], default: defaults[f], saves: saves[f] }));
}

// ------------------------------------------------------------------ what the docs say

/** Rows of every Markdown table whose first cell is a backticked live.dashboard name: name -> cells. */
function settingRows(text, file) {
    const rows = {};
    text.split('\n').forEach((line, i) => {
        const m = line.match(/^\|\s*`(live\.dashboard\.[^`]+)`\s*\|(.*)\|\s*$/);
        if (m) rows[m[1]] = { cells: m[2].split('|').map(c => c.trim()), where: `${file}:${i + 1}` };
    });
    return rows;
}

/**
 * A default cell as a value: its last backticked word ("JMeter's `apdex_satisfied_threshold` (`500`)" -> 500),
 * else its words without a unit or emphasis ("2 (seconds)" -> 2, "*(not set)*" -> "not set").
 */
function cellValue(cell) {
    const ticks = [...cell.matchAll(/`([^`]+)`/g)];
    if (ticks.length) return ticks[ticks.length - 1][1].trim();
    return cell.replace(/\((seconds|minutes|off)\)/g, '').replace(/[*()]/g, '').trim();
}

const same = (a, b) => (/^-?[\d.]+$/.test(a) && /^-?[\d.]+$/.test(b)) ? Number(a) === Number(b) : a === b;

/** Tutorial 10's panel table: the rows between "| Setting | Default | Description |" and the next blank line. */
function panelTable(text) {
    const lines = text.split('\n');
    const at = lines.findIndex(l => /^\|\s*Setting\s*\|\s*Default\s*\|/.test(l));
    assert.ok(at >= 0, `${TUTORIAL_10} has no "| Setting | Default |" table - the page moved`);
    const rows = [];
    for (let i = at + 2; i < lines.length && lines[i].startsWith('|'); i++) {
        const c = lines[i].split('|').slice(1, -1).map(x => x.trim());
        rows.push({ name: c[0].replace(/\*/g, ''), value: cellValue(c[1]), where: `${TUTORIAL_10}:${i + 1}` });
    }
    return rows;
}

// ------------------------------------------------------------------ the judgement

const IDS = ['L11-001', 'L11-002', 'L11-003', 'L11-004', 'L11-005'];

function judge(files) {
    const problems = Object.fromEntries(IDS.map(id => [id, []]));
    const plugin = pluginNames(files);
    const known = new Set([...plugin.settings, ...plugin.internal]);
    const pages = Object.keys(files).filter(f => f.endsWith('.md'));
    assert.ok(pages.length >= 15, `only ${pages.length} pages found - the docs moved`);

    // 001 and the mentions 002 needs
    const mentioned = new Set();
    let mentions = 0;
    for (const page of pages) {
        files[page].split('\n').forEach((line, i) => {
            for (const m of line.matchAll(/live\.dashboard\.[A-Za-z0-9_.*-]*[A-Za-z0-9_*]/g)) {
                const name = m[0];
                mentions++;
                mentioned.add(name);
                if (known.has(name) || NOT_A_PROPERTY[name]) continue;
                if (name.endsWith('.*') && [...known].some(k => k.startsWith(name.slice(0, -1)))) continue;   // a family
                problems['L11-001'].push(`${page}:${i + 1} names ${name}, which the plugin does not read`);
            }
            for (const name of plugin.other) if (line.includes(name)) mentioned.add(name);
        });
    }
    assert.ok(mentions >= 100, `only ${mentions} live.dashboard mentions found - the docs moved or the pattern broke`);
    for (const name of Object.keys(NOT_A_PROPERTY)) {
        if (known.has(name)) problems['L11-001'].push(`${name} is listed here as not a property, but the plugin reads it now`);
    }

    // 002
    for (const name of [...plugin.settings, ...plugin.other].sort()) {
        if (!mentioned.has(name)) problems['L11-002'].push(`${name} is read by the plugin and named in no page`);
    }

    // 003 and 004
    const references = { 'README.md': settingRows(files['README.md'], 'README.md'), [TUTORIAL_10]: settingRows(files[TUTORIAL_10], TUTORIAL_10) };
    for (const [file, rows] of Object.entries(references)) {
        assert.ok(Object.keys(rows).length >= 10, `${file}: only ${Object.keys(rows).length} setting rows found - the table moved`);
        for (const name of plugin.settings) if (!rows[name]) problems['L11-003'].push(`${file} has no row for ${name}`);
        for (const name of Object.keys(rows)) if (!plugin.settings.includes(name)) problems['L11-003'].push(`${rows[name].where} has a row for ${name}, which the plugin does not read`);
        for (const [name, row] of Object.entries(rows)) {
            if (!(name in plugin.defaults)) continue;
            const doc = cellValue(row.cells[0]), code = plugin.defaults[name];
            if (!same(doc, code)) problems['L11-004'].push(`${row.where} gives ${name} the default "${doc}", the code's is "${code}"`);
        }
    }

    // 005
    const fields = panel(files, plugin.byConstant);
    const savedNames = fields.map(f => f.saves).sort();
    // "Six settings have a field in the listener's GUI panel: `port`, ... and `hide.patterns`. Every setting ..."
    const words = files['README.md'].match(/(\w+) settings have a field[^:]*:(.*?)\.(?:\s|$)/i);
    if (!words) problems['L11-005'].push('README.md no longer says which settings have a field in the panel');
    else {
        const listed = [...words[2].matchAll(/`([a-z.]+)`/g)].map(m => 'live.dashboard.' + m[1]).sort();
        if (NUMBER_WORDS[words[1].toLowerCase()] !== fields.length) problems['L11-005'].push(`README.md says "${words[1]} settings have a field"; the panel saves ${fields.length}`);
        if (JSON.stringify(listed) !== JSON.stringify(savedNames)) problems['L11-005'].push(`README.md lists ${listed.join(', ')} as the panel's; it saves ${savedNames.join(', ')}`);
    }
    const t10words = files[TUTORIAL_10].match(/^(\w+) settings have fields in the JMeter GUI/m);
    if (!t10words || NUMBER_WORDS[t10words[1].toLowerCase()] !== fields.length) problems['L11-005'].push(`${TUTORIAL_10} line 3 does not say the panel's ${fields.length} fields ("${t10words ? t10words[1] : 'nothing'} settings have fields")`);
    const table = panelTable(files[TUTORIAL_10]);
    if (table.length !== fields.length) problems['L11-005'].push(`${TUTORIAL_10}'s panel table has ${table.length} rows; the panel has ${fields.length} fields`);
    const label = s => s.replace(/:$/, '').replace(/\s*\([^)]*\)$/, '').toLowerCase();
    for (const row of table) {
        const f = fields.find(x => label(x.label).startsWith(row.name.toLowerCase()));
        if (!f) { problems['L11-005'].push(`${row.where}: no panel field is labelled "${row.name}" (labels: ${fields.map(x => x.label).join(', ')})`); continue; }
        if (!same(row.value, f.default)) problems['L11-005'].push(`${row.where}: "${row.name}" defaults to "${row.value}" in the page, "${f.default}" in the panel`);
    }
    return { problems, counts: { settings: plugin.settings.length, other: plugin.other.length, pages: pages.length, mentions, fields: fields.length } };
}

// ------------------------------------------------------------------ the gate

const TITLES = {
    'L11-001': 'every live.dashboard name in the docs is one the plugin reads',
    'L11-002': 'every property the plugin reads is named in some page',
    'L11-003': 'README\'s table and Tutorial 10 list every live.dashboard property, and nothing else',
    'L11-004': 'the defaults in README\'s table and Tutorial 10 are the code\'s',
    'L11-005': 'the panel\'s fields, labels and defaults are as README and Tutorial 10 say',
};

let real, realError;
try { real = judge(readTree()); } catch (e) { realError = e; }

function resultLine(id) {
    const list = real ? real.problems[id] : null;
    return {
        type: 'check', suite: 'lid', checkId: 'LID-' + id, family: 'L11', scenario: null, ledgerId: null, runId: null, hub: null,
        where: 'README.md, docs/ and the plugin\'s sources at this tree', expected: 'no difference',
        actual: realError ? String(realError.message) : list.length ? list.length + ': ' + list.slice(0, 3).join('; ') : 'no difference',
        status: realError ? 'checker-error' : list.length ? 'fail' : 'pass',
        oracle: 'the plugin\'s sources (LiveDashboardListener, LiveDashboardListenerGui, DashboardServer)', evidence: null,
        note: real ? `${real.counts.settings} live.dashboard properties and ${real.counts.other} other names read; ${real.counts.mentions} mentions in ${real.counts.pages} pages; ${real.counts.fields} panel fields` : '',
    };
}
if (process.env.LID_DOCS_TRUTH_JSONL) {
    fs.appendFileSync(process.env.LID_DOCS_TRUTH_JSONL, IDS.map(id => JSON.stringify(resultLine(id))).join('\n') + '\n');
}

for (const id of IDS) {
    test(`LID-${id}: ${TITLES[id]}`, () => {
        if (realError) throw realError;
        assert.deepStrictEqual(real.problems[id], [], `LID-${id} found ${real.problems[id].length} difference(s)`);
    });
}

/** Each planted fault is one text change in one file; it must turn its check red and leave the parse whole. */
const FAULTS = [
    { id: 'renamed-in-a-page', must: 'L11-001', file: 'docs/Tutorial/08-Live-Features.md', from: '`live.dashboard.idle.timeout`', to: '`live.dashboard.idle.timeouts`' },
    { id: 'a-property-nobody-documents', must: 'L11-002', file: LISTENER, from: 'ACCESS_TOKEN = "live.dashboard.access.token"', to: 'ACCESS_TOKEN = "live.dashboard.access.key"' },
    { id: 'a-row-gone-from-tutorial-10', must: 'L11-003', file: TUTORIAL_10, from: /^\| `live\.dashboard\.enabled` \|.*\n/m, to: '' },
    { id: 'a-default-changed-in-code', must: 'L11-004', file: LISTENER, from: 'DEFAULT_IDLE_TIMEOUT_SECONDS = 600', to: 'DEFAULT_IDLE_TIMEOUT_SECONDS = 300' },
    { id: 'a-panel-label-renamed', must: 'L11-005', file: GUI, from: '"Chart History Limit (minutes):"', to: '"History (minutes):"' },
    { id: 'a-panel-default-changed', must: 'L11-005', file: GUI, from: 'maxRetentionField.setText("60");\n        hidePatternsField', to: 'maxRetentionField.setText("30");\n        hidePatternsField' },
];

for (const f of FAULTS) {
    test(`planted fault ${f.id} turns LID-${f.must} red`, () => {
        const files = readTree();
        const before = files[f.file];
        files[f.file] = before.replace(f.from, f.to);
        assert.notStrictEqual(files[f.file], before, `the planted fault ${f.id} no longer applies to ${f.file} - update it`);
        const { problems } = judge(files);
        assert.ok(problems[f.must].length > 0, `LID-${f.must} stayed green with the fault ${f.id} planted`);
    });
}
