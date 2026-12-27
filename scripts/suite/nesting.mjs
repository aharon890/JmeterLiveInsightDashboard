// Which row holds each sub-result of a results file: the parent JMeter's own results tree shows (View Results Tree).
//
// A CSV results file has no levels. JMeter writes a sample and then what is inside it, depth first, in the thread's own
// order (another thread's rows may stand between them), and leaves two marks this reads:
//   - a request's own sub-results (a followed redirect's hops, a page's container and resources) are renamed
//     <request>-<n>, numbered from 0 (SampleResult.storeSubResult). A page's picture that is itself redirected had the
//     page's name when its own hops were numbered, so inside Page-1 stand Page-0 and Page-1 again. JMeter names the user's
//     thread in the page's own parts only (JMeterThread.fillThreadInformation): that Page-0 has no thread name, as it was
//     added raw (addRawSubResult), and with "Parallel downloads" the later hops have the downloader's. A frame is the same;
//   - a Transaction Controller's sample says how many steps it holds: "Number of samples in transaction : 3, ...". Its
//     steps keep their names, and a step's own name may end in a number too: Login, then Login-2.
// So a row belongs to the open request whose next sub-result has just its name, and any other row is the next step of the
// innermost open transaction that still lacks one. Where two requests wait for the same name, the bytes tell: a request's
// are the sum of its sub-results' (SampleResult.addSubResult), so one that has them all takes no more. A row neither mark
// places goes to its group's top-level row: a file without the response message, or sub-results JMeter was told not to
// rename (subresults.disable_renaming).
//
// What the file cannot tell, each a false failure of LID-L1-033 and LID-L3-047 on a dashboard that is right:
//   - a transaction's step named as the next sub-result of the request before it: a plain Load and then a step Load-0; a
//     Load with one sub-result of a script's own, whose bytes need not add up, and then a step Load-1; a step of 0 bytes with
//     a page's next number. Rename the step;
//   - a picture redirected twice whose last hop comes from the cache with 0 bytes: only with
//     cache_manager.cached_resource_mode=RETURN_200_CACHE, not the default;
//   - a file without the bytes column: a page's part after a redirected one is placed inside that one;
//   - two users' rows mixed, and a picture of each fits a row without the user's name: for the first row inside a picture,
//     both pictures began in the same millisecond; for a downloader's row ("Parallel downloads"), its time and bytes fit
//     both, and both have the same downloader or one has no downloader's row yet. threadOf then takes the likelier one.
//     Two users in step, row by row in the same milliseconds, can have their top-level rows swapped, with every parent right;
//     rows mixed otherwise, two by two for example, can get wrong parents. Users whose rows are not mixed are told apart,
//     also when they start in the same millisecond.
//
// rows: the file's rows in its order, each { thread, label, message, bytes, ts, elapsed, top }; ts: its timeStamp; top: false
// marks a sub-result (--children).
// Returns, for each row, { holder, top }: the label of the row that holds it, and the index of the top-level row it reached
// the listeners with. Both are null for a top-level row, and for one with none before it in its thread.
export function placesOf(rows) {
  // thread -> its open rows, outermost first: { label; numbered: the name its sub-results are numbered after; lacks: steps
  // still to come, null for a request; next: the number of a request's next sub-result; bytes, and held: its sub-results';
  // at: its index in rows; ts; elapsed; unnamed: it has no thread name; loader: the downloader whose name its sub-results have }
  const open = new Map();
  let last = '';   // the thread of the row before
  return rows.map((row, i) => {
    const entry = { label: row.label, numbered: row.label, lacks: stepsOf(row.message), next: 0, bytes: row.bytes, held: 0, at: i, ts: row.ts, elapsed: row.elapsed, unnamed: !row.thread, loader: '' };
    last = row.top || (row.thread && open.has(row.thread)) ? row.thread : threadOf(row, open) ?? (row.thread || last);
    if (row.top) { open.set(row.thread, [entry]); return { holder: null, top: null }; }
    const loader = row.thread !== last ? row.thread : '';
    const stack = open.get(last);
    if (!stack) return { holder: null, top: null };
    let at = requestOf(row, stack);
    if (at >= 0) { stack[at].next++; stack[at].held += row.bytes; stack[at].loader ||= loader; entry.numbered = stack[at].numbered; }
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

// The thread whose page has the part that waits for a row without that thread's name. A row without any name is the first inside
// such a part: it has the part's own start, and no more bytes. A later one has a downloader's name, the same for all that is
// directly inside one part; but JMeter uses its downloaders again for other parts, so the part must still lack the row's
// bytes. A plain picture looks like one that waits, so more than one user can be left. Then a part in whose own time the row
// did not start is out (it stays when it is the only one: a clock can be set between the two), and of the rest the user
// whose row was written last is taken, as rows seldom mix. Where they do, users often write row by row in turn: if another
// one's row stands directly before that, and its page still lacks bytes, so more of it is to come, that one is next.
function threadOf(row, open) {
  const first = (x) => x.next === 0 && !x.unnamed && x.ts === row.ts && !(x.bytes < row.bytes);
  const later = (x) => x.next > 0 && (x.loader || row.thread) === row.thread && !(x.held + row.bytes > x.bytes);
  const outside = (x) => row.ts < x.ts || row.ts > x.ts + x.elapsed;
  const holds = (x) => x.numbered !== x.label && waitsFor(x, row) && (row.thread ? later(x) : first(x));
  const more = (x) => x.lacks === null && x.held > 0 && x.held < x.bytes;
  const waiting = [...open].map(([thread, stack]) => ({ thread, part: stack.findLast(holds), at: stack.at(-1).at, more: stack.some(more) })).filter((w) => w.part);
  const inTime = waiting.filter((w) => !outside(w.part));
  const left = (inTime.length ? inTime : waiting).sort((a, b) => b.at - a.at);   // the last written first
  let k = 0;
  while (left[k + 1]?.more && left[k + 1].at === left[k].at - 1) k++;
  return left[k]?.thread;
}

// How many steps a transaction's sample says it holds; null for any other sample.
const stepsOf = (message) => { const m = /^Number of samples in transaction : (\d+),/.exec(message || ''); return m ? Number(m[1]) : null; };

// The parents of each sub-result label: the first one met in each thread. LID keeps the first it meets, and of two threads
// the file does not say which that was. rows as above, each with its nestParent; a row in one of its own name has none to show.
export function parentsByLabel(rows) {
  const by = new Map();   // label -> thread -> parent
  for (const r of rows) {
    if (r.top || !r.nestParent || r.nestParent === r.label) continue;
    if (!by.has(r.label)) by.set(r.label, new Map());
    if (!by.get(r.label).has(r.thread)) by.get(r.label).set(r.thread, r.nestParent);
  }
  return new Map([...by].map(([label, first]) => [label, new Set(first.values())]));
}
// made with love for performance testing
