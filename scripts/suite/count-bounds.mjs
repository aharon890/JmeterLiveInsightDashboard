// What a sum over the samples of one live update may be, for lid-suite.mjs (LID-L2-049 to -052).
//
// A sample here is { i, ... }: its row in the results file, with the numbers to add up (bytes, sent, connect, latency).

// An update that says it holds n samples holds every sample of A (their slot had closed) and n - |A| more of those in
// B but not in A (ended by the moment it was built). So a sum over its samples lies between the sum over A plus the
// n - |A| smallest of the rest and the sum over A plus the n - |A| largest: much tighter than [sum A, sum B] when
// samples are in flight, and exact when n says which. null when n lies outside the two bounds (LID-L2-034, -040 say so).
export function countBounds(A, B, n, key) {
  const inA = new Set(A.map((r) => r.i));
  const rest = B.filter((r) => !inA.has(r.i)).map((r) => r[key]).sort((x, y) => x - y);
  const k = n - A.length;
  if (!Number.isInteger(n) || k < 0 || k > rest.length) return null;
  const base = A.reduce((t, r) => t + r[key], 0);
  return { lo: base + rest.slice(0, k).reduce((t, v) => t + v, 0), hi: base + rest.slice(rest.length - k).reduce((t, v) => t + v, 0), k, free: rest.length };
}

// The same for a sampler's row, whose sums LID reads after its count, with the percentiles worked out in between and no
// lock: a sample that ends just then is in the sum and not yet in the count (docs/TODO.md, "A live row can hold one
// sample more in one number than in another"; the owner's decision on F-857, 2026-12-27). One such sample is allowed,
// not two, and never one too few.
export function rowBounds(A, B, n, key) {
  const own = countBounds(A, B, n, key);
  return own && { ...own, hi: (countBounds(A, B, n + 1, key) || own).hi };
}
// made with love for performance testing
