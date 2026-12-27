// Which row holds each sub-result of a results file: the parent JMeter's own results tree shows (View Results Tree).
//
// A CSV results file has no levels. JMeter writes a sample and then what is inside it, depth first, in the thread's own
// order (another thread's rows may stand between them), and leaves two marks this reads:
//   - a request's own sub-results (a followed redirect's hops, a page's container and resources) are renamed
//     <request>-<n>, numbered from 0 (SampleResult.storeSubResult). A page's picture that is itself redirected had the
//     page's name when its own hops were numbered, so inside Page-1 stand Page-0 and Page-1 again. That Page-0 has no
//     thread name, as JMeter adds the first hop without one (addRawSubResult);
//   - a Transaction Controller's sample says how many steps it holds: "Number of samples in transaction : 3, ...". Its
//     steps keep their names, and a step's own name may end in a number too: Login, then Login-2.
// So a row belongs to the open request whose next sub-result has just its name, and any other row is the next step of the
// innermost open transaction that still lacks one. Where two requests wait for the same name, the bytes tell: a request's
// are the sum of its sub-results' (SampleResult.addSubResult), so one that has them all takes no more. A row neither mark
// places goes to its group's top-level row: a file without the response message, or sub-results JMeter was told not to
// rename (subresults.disable_renaming).
// What the file cannot tell: a transaction's step named as the next sub-result of the request before it. A plain Load and
// then a step Load-0, or a Load with one sub-result of a script's own (whose bytes need not add up) and then a step Load-1:
// the step is taken for Load's, and LID, which is right, fails LID-L1-033 and LID-L3-047. Rename the step.
//
// rows: the file's rows in its order, each { thread, label, message, bytes, top }; top: false marks a sub-result
// (--children).
// Returns, for each row, { holder, top }: the label of the row that holds it, and the index of the top-level row it reached
// the listeners with. Both are null for a top-level row, and for one with none before it in its thread.
export function placesOf(rows) {
  // thread -> its open rows, outermost first: { label; numbered: the name its sub-results are numbered after; lacks: steps
  // still to come, null for a request; next: the number of a request's next sub-result; bytes, and held: its sub-results';
  // at: its index in rows }
  const open = new Map();
  let last = '';   // the thread of the row before
  return rows.map((row, i) => {
    const entry = { label: row.label, numbered: row.label, lacks: stepsOf(row.message), next: 0, bytes: row.bytes, held: 0, at: i };
    last = row.top ? row.thread : row.thread || threadOf(row, open, last);
    if (row.top) { open.set(row.thread, [entry]); return { holder: null, top: null }; }
    const stack = open.get(last);
    if (!stack) return { holder: null, top: null };
    let at = requestOf(row, stack);
    if (at >= 0) { stack[at].next++; stack[at].held += row.bytes; entry.numbered = stack[at].numbered; }
    else {
      at = stack.length - 1;
      while (at > 0 && !(stack[at].lacks > 0)) at--;
      if (stack[at].lacks !== null) stack[at].lacks--;
    }
    const holder = stack[at];
    stack.splice(at + 1, stack.length, entry);
    return { holder: holder.label, top: stack[0].at };
  });
}
export const parentsOf = (rows) => placesOf(rows).map((p) => p.holder);

// Whether a request's next sub-result has the row's name: numbered after the request itself, or, once a row without a
// thread has begun them, after the request it is a sub-result of.
const waitsFor = (x, row) => x.lacks === null
  && (row.label === `${x.label}-${x.next}` || (row.label === `${x.numbered}-${x.next}` && (x.next > 0 || !row.thread)));

// The innermost open request that waits for the row and has not all its bytes yet; -1 for none. A row without bytes (a
// resource from the cache) can still follow in one that has.
function requestOf(row, stack) {
  const waits = stack.map((x) => waitsFor(x, row));
  const lacksBytes = waits.map((w, i) => w && !(stack[i].held > 0 && stack[i].held === stack[i].bytes)).lastIndexOf(true);
  return lacksBytes >= 0 || row.bytes > 0 ? lacksBytes : waits.lastIndexOf(true);
}

// The thread of a row that has none: that of the row before it, unless only another thread has a sub-result that waits for it.
const threadOf = (row, open, last) => [last, ...open.keys()]
  .find((t) => open.get(t)?.some((x) => x.numbered !== x.label && waitsFor(x, row))) ?? last;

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
