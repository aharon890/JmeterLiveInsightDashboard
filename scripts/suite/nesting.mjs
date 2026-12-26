// Which row holds each sub-result of a results file: the parent JMeter's own results tree shows (View Results Tree).
//
// A CSV results file has no levels. JMeter writes a sample and then what is inside it, depth first, in the thread's own
// order (another thread's rows may stand between them), and leaves two marks this reads:
//   - a request's own sub-results (a followed redirect's hops, a page's container and resources) are renamed
//     <request>-<n>;
//   - a Transaction Controller's sample says how many steps it holds: "Number of samples in transaction : 3, ...".
// So a row named <request>-<n> belongs to the open row of that name, and any other row is the next step of the innermost
// open transaction that still lacks one. A row neither mark places goes to its group's top-level row: a file without the
// response message, or sub-results JMeter was told not to rename (subresults.disable_renaming).
//
// rows: the file's rows in its order, each { thread, label, message, top }; top: false marks a sub-result (--children).
// Returns, for each row, the label of the row that holds it, or null: a top-level row, or none before it in its thread.
export function parentsOf(rows) {
  const open = new Map();   // thread -> its open rows, outermost first: { label, lacks: steps still to come }
  return rows.map((row) => {
    const entry = { label: row.label, lacks: stepsOf(row.message) };
    if (row.top) { open.set(row.thread, [entry]); return null; }
    const stack = open.get(row.thread);
    if (!stack) return null;
    let at = stack.map((x) => x.label).lastIndexOf(requestOf(row.label));
    if (at < 0) { at = stack.length - 1; while (at > 0 && !(stack[at].lacks > 0)) at--; }
    const holder = stack[at];
    holder.lacks--;
    stack.splice(at + 1, stack.length, entry);
    return holder.label;
  });
}

// How many steps a transaction's sample says it holds; 0 for any other sample.
const stepsOf = (message) => Number(/^Number of samples in transaction : (\d+),/.exec(message || '')?.[1] ?? 0);
// "Page-2" -> "Page"; null for a label that does not end in -<n>.
const requestOf = (label) => /^(.+)-\d+$/s.exec(label)?.[1] ?? null;

// The parents of each sub-result label, the first met first: the same label may be a step of two transactions, and LID
// keeps the one it met first. rows as above, each with its nestParent; a row in one of its own name has none to show.
export function parentsByLabel(rows) {
  const by = new Map();
  for (const r of rows) {
    if (r.top || !r.nestParent || r.nestParent === r.label) continue;
    if (!by.has(r.label)) by.set(r.label, new Set());
    by.get(r.label).add(r.nestParent);
  }
  return by;
}
// made with love for performance testing
