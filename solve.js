// diff-speed entry: a faster drop-in for makefun-diff 1.0.0.
// Written fresh from the competition spec. Same rule as the reference:
// lines cut after every "\n" only; the common prefix, then the common suffix;
// between them Myers's greedy search, keeping on each diagonal the path
// reaching furthest into the old text, the deletion winning a tie, no move
// past either end, no edge-diagonal pruning, every run of equal lines
// followed as far as it goes; the first path to reach both ends is the
// script. Patch format identical to the reference.
//
// How it is fast: lines are interned to small integer ids (one shared map,
// so equal lines in both texts share an id and every comparison is an
// integer compare), and the search keeps the furthest reach per diagonal
// in ONE flat typed array — a single allocation for the whole reach table,
// rows laid end to end with precomputed bases, no per-step path objects,
// no linked lists, no per-row arrays to allocate or fill. The full table
// is kept so the script is rebuilt by walking back from the winning
// diagonal.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/**
 * The runs of the edit script of the middle slice (A[a0..a0+N) into
 * B[b0..b0+M)), as [{ kind, count }] in order. The arrays hold interned
 * line ids, so equality is an integer compare.
 */
function middleRuns(A, B, a0, b0, N, M) {
  if (N === 0 && M === 0) return [];
  // The reach table, flattened into one Int32Array. Row d holds the
  // furthest old-lines-consumed x on diagonal k after d edits (and the
  // snake that follows), or -1 when the diagonal is unreachable. Row d
  // starts at index d*d and element k sits at d*(d+1) + k, so a row's
  // base (k = 0) is d*(d+1) and the previous row's is (d-1)*d. The table
  // starts with room for 128 rows and doubles when the search needs more;
  // every slot starts at -1, so a diagonal the search never reaches reads
  // as unreachable without a fill per row.
  let cap = 128;
  let flat = new Int32Array((cap + 1) * (cap + 1));
  flat.fill(-1);
  const grow = (need) => {
    while (cap < need) cap *= 2;
    const next = new Int32Array((cap + 1) * (cap + 1));
    next.fill(-1);
    next.set(flat);
    flat = next;
  };
  const AA = A;
  const BB = B;
  let x = 0;
  let y = 0;
  while (x < N && y < M && AA[a0 + x] === BB[b0 + y]) { x++; y++; }
  flat[0] = x;
  if (x === N && y === M) return [];
  let foundD = -1;
  let foundK = 0;
  for (let d = 1; d <= N + M; d++) {
    if (d > cap) grow(d);
    const prevRow = (d - 1) * d;
    const curRow = d * (d + 1);
    for (let k = -d; k <= d; k += 2) {
      // Diagonals k-1 and k+1 of the previous row exist only inside
      // [-(d-1), d-1]: at the edges (k = -d, k = d) one of them is absent,
      // and a flat table has no out-of-bounds to read as -1, so say so.
      const a = k === -d ? -1 : flat[prevRow + k - 1];
      const b = k === d ? -1 : flat[prevRow + k + 1];
      const canDel = a >= 0 && a + 1 <= N;
      const canIns = b >= 0 && b - k <= M;
      if (!canDel && !canIns) continue;
      let xx;
      if (canDel && (!canIns || a + 1 >= b)) xx = a + 1;
      else xx = b;
      let yy = xx - k;
      while (xx < N && yy < M && AA[a0 + xx] === BB[b0 + yy]) { xx++; yy++; }
      flat[curRow + k] = xx;
      if (xx === N && yy === M) { foundD = d; foundK = k; break; }
    }
    if (foundD >= 0) break;
  }
  if (foundD < 0) throw new Error('diff: the search ended without reaching both ends');

  // Walk back from the winning diagonal, collecting the script in reverse.
  const rev = [];
  const push = (kind, count) => {
    const last = rev[rev.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else rev.push({ kind, count });
  };
  let d = foundD;
  let k = foundK;
  x = flat[d * (d + 1) + k];
  y = x - k;
  while (d > 0) {
    const prevRow = (d - 1) * d;
    const a = k === -d ? -1 : flat[prevRow + k - 1];
    const b = k === d ? -1 : flat[prevRow + k + 1];
    const canDel = a >= 0 && a + 1 <= N;
    const canIns = b >= 0 && b - k <= M;
    const del = canDel && (!canIns || a + 1 >= b);
    const mx = del ? a + 1 : b;
    const my = mx - k;
    if (x - mx > 0) push(KEEP, x - mx);
    push(del ? DELETE : INSERT, 1);
    k = del ? k - 1 : k + 1;
    d -= 1;
    x = flat[d * (d + 1) + k];
    y = x - k;
  }
  if (x > 0) push(KEEP, x);
  rev.reverse();
  return rev;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new, as one string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const aLines = tokenize(input.old);
  const bLines = tokenize(input.new);
  const n = aLines.length;
  const m = bLines.length;

  // Intern every line to a small id; one map, so a line shared by both texts gets one id.
  const ids = new Map();
  const A = new Int32Array(n);
  const B = new Int32Array(m);
  let nextId = 0;
  for (let i = 0; i < n; i++) {
    let id = ids.get(aLines[i]);
    if (id === undefined) { id = nextId++; ids.set(aLines[i], id); }
    A[i] = id;
  }
  for (let i = 0; i < m; i++) {
    let id = ids.get(bLines[i]);
    if (id === undefined) { id = nextId++; ids.set(bLines[i], id); }
    B[i] = id;
  }

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...middleRuns(A, B, prefix, prefix, N, M));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) { o += r.count; p += r.count; continue; }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) { c.dels += r.count; o += r.count; deleted += r.count; }
    else { c.ins += r.count; p += r.count; inserted += r.count; }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h === undefined ? undefined : h[h.length - 1];
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [FORMAT + ' old=' + n + ' new=' + m + ' hunks=' + hunks.length + ' deleted=' + deleted + ' inserted=' + inserted + '\n'];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push('@ ' + (oldStart + 1) + ' ' + (oldEnd - oldStart) + ' ' + (newStart + 1) + ' ' + (newEnd - newStart) + '\n');
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, aLines[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, aLines[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, bLines[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, aLines[at]));
  }
  return out.join('');
}
