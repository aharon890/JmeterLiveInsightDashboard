// Which row holds each sub-result of a results file: the parent JMeter's own results tree shows (View Results Tree).
//
// A CSV results file has no levels. JMeter writes a sample and then what is inside it, depth first, in the thread's own
// order (another thread's rows may stand between them), and leaves two marks this reads:
//   - a request's own sub-results (a followed redirect's hops, a page's container and resources) are renamed
//     <request>-<n>, numbered from 0 (SampleResult.storeSubResult);
//   - a Transaction Controller's sample says how many steps it holds: "Number of samples in transaction : 3, ...". Its
//     steps keep their names, and a step's own name may end in a number too: Login, then Login-2.
// So a row belongs to the open request whose next sub-result has just its name, and any other row is the next step of the
// innermost open transaction that still lacks one. A row neither mark places goes to its group's top-level row: a file
// without the response message, or sub-results JMeter was told not to rename (subresults.disable_renaming).
//
// rows: the file's rows in its order, each { thread, label, message, top }; top: false marks a sub-result (--children).
// Returns, for each row, the label of the row that holds it, or null: a top-level row, or none before it in its thread.
export function parentsOf(rows) {
  // thread -> its open rows, outermost first: { label, lacks: steps still to come, null for a request; next: the number of
  // a request's next sub-result }
  const open = new Map();
  return rows.map((row) => {
    const entry = { label: row.label, lacks: stepsOf(row.message), next: 0 };
    if (row.top) { open.set(row.thread, [entry]); return null; }
    const stack = open.get(row.thread);
    if (!stack) return null;
    let at = stack.map((x) => x.lacks === null && `${x.label}-${x.next}` === row.label).lastIndexOf(true);
    if (at >= 0) stack[at].next++;
    else {
      at = stack.length - 1;
      while (at > 0 && !(stack[at].lacks > 0)) at--;
      if (stack[at].lacks !== null) stack[at].lacks--;
    }
    const holder = stack[at];
    stack.splice(at + 1, stack.length, entry);
    return holder.label;
  });
}

// How many steps a transaction's sample says it holds; null for any other sample.
const stepsOf = (message) => { const m = /^Number of samples in transaction : (\d+),/.exec(message || ''); return m ? Number(m[1]) : null; };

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
