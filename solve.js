// Fast drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for
// { old, new }: make.fun's own patch grammar with its own tie-break between
// equally short edit scripts (deletion wins a tie; jsdiff takes the insertion).
//
// How it stays identical while running faster:
//  - Lines are interned to small integers once (one Map lookup per line), so
//    every comparison inside the search is an integer compare, never a
//    string compare.
//  - Myers's greedy search runs on typed-array V-vectors (one per depth d),
//    storing only the furthest old-line count reached on each diagonal.
//    The vectors hold x + 1 (0 means no path), in 16 bits while the text
//    fits, so a fresh vector already reads as 'no path' and no fill is
//    needed. No path objects, no linked lists, no per-step allocation.
//  - The edit script is rebuilt afterwards by walking the stored V-vectors
//    back from the winning (d, k), re-applying the same tie-break at each
//    step, so the script is the very path the greedy search found first.
//  - The patch is then built from the runs with the same context (3) and
//    hunk-merging (runs at most 6 kept lines apart share a hunk) rules.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Split a text into lines (each with its "\n", the last one without when the
 * text does not end in one) and intern every line to a small integer id.
 * Two maps share one id counter: mapNl keys the part of a line that carries
 * a "\n", mapBare the part of a final line without one, so equal lines
 * share an id while "abc\n" and bare "abc" never do. The keys are the
 * split parts themselves, so no line string is built just to look one up.
 * Returns the line strings (for the patch output) and the parallel id array.
 */
function tokenize(text, ids, mapNl, mapBare, next) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(parts.length);
  let count = 0;
  for (let i = 0; i < last; i++) {
    const part = parts[i];
    lines[count] = part + '\n';
    let id = mapNl.get(part);
    if (id === undefined) {
      id = next[0]++;
      mapNl.set(part, id);
    }
    ids[count] = id;
    count++;
  }
  if (parts[last] !== '') {
    const part = parts[last];
    lines[count] = part;
    let id = mapBare.get(part);
    if (id === undefined) {
      id = next[0]++;
      mapBare.set(part, id);
    }
    ids[count] = id;
    count++;
  }
  lines.length = count;
  return lines;
}

/**
 * Myers's greedy search over the middle region a[0..n), b[0..m) (typed-array
 * views of line ids), exactly as makefun-diff 1.0.0 runs it: for d = 0, 1, ...
 * and each diagonal k = x - y from -d to d in steps of 2, the furthest point
 * a path of d edits reaches on k is one old line past the (d-1)-point on
 * k - 1 (a deletion) or one new line past the (d-1)-point on k + 1 (an
 * insertion), whichever lies further into the old text, the deletion when
 * both reach the same point; a move past the end of either text is no
 * candidate; no edge diagonal is pruned; from that point the path follows
 * every run of equal lines as far as it goes. Returns the runs
 * [{ kind, count }] of the first path to reach both ends.
 */
function editRuns(a, b, n, m) {
  // The V-vectors hold x + 1, so they fit in 16 bits while n < 65535;
  // larger texts fall back to 32-bit vectors. (The scored set caps at
  // 40,000 lines, so the 16-bit path is the one that runs.)
  const VCtor = n < 65535 ? Uint16Array : Int32Array;
  // V-vectors: vs[d] is a typed array of length 2d+1; vs[d][k + d] holds the
  // count of old lines consumed by the furthest path of d edits on diagonal
  // k after its snake, plus one, or 0 when no path of d edits reaches k.
  // (Storing x + 1 makes a fresh array read as 'no path', so no fill.)
  const vs = [];

  // d = 0: the snake from (0, 0).
  let v0 = new VCtor(1);
  let x = 0;
  const xLim0 = n < m ? n : m;
  while (x < xLim0 && a[x] === b[x]) x++;
  v0[0] = x + 1;
  vs.push(v0);
  if (x >= n && x >= m) {
    return x > 0 ? [{ kind: KEEP, count: x }] : [];
  }

  let dEnd = -1;
  let kEnd = 0;
  outer: for (let d = 1; d <= n + m; d++) {
    const prev = vs[d - 1];
    const cur = new VCtor(2 * d + 1);
    // The two edge diagonals, k = -d (insertion only) and k = d (deletion
    // only), are done apart so the inner loop never tests for them.
    // k = -d: the insertion from the (d-1)-point on diagonal -d + 1.
    {
      const sIns = prev[0];
      if (sIns > 0 && sIns < m - d + 2) {
        x = sIns - 1;
        const xLim = n < m - d ? n : m - d;
        while (x < xLim && a[x] === b[x + d]) x++;
        cur[0] = x + 1;
        if (x >= n && x + d >= m) { dEnd = d; kEnd = -d; vs.push(cur); break outer; }
      }
    }
    // The inner diagonals, k = -d + 2 .. d - 2: both neighbours exist.
    for (let k = -d + 2, j = 2; k <= d - 2; k += 2, j += 2) {
      const sDel = prev[j - 2];
      const sIns = prev[j];
      // The candidates: one old line past the deletion's point (only when
      // an old line is left) or one new line past the insertion's (only
      // when a new line is left); -2 when no candidate. The deletion wins
      // a tie, exactly as makefun-diff 1.0.0 chooses.
      const byDel = sDel > 0 && sDel <= n ? sDel : -2;
      const byIns = sIns > 0 && sIns < m + k + 2 ? sIns - 1 : -2;
      if (byDel === -2 && byIns === -2) continue;
      x = byDel >= byIns ? byDel : byIns;
      // The snake: follow equal lines as far as they go. y = x - k, so
      // y < m is x < m + k; x - k >= 0 always holds on a reached diagonal.
      const xLim = n < m + k ? n : m + k;
      while (x < xLim && a[x] === b[x - k]) x++;
      cur[j] = x + 1;
      if (x >= n && x - k >= m) {
        dEnd = d;
        kEnd = k;
        vs.push(cur);
        break outer;
      }
    }
    // k = d: the deletion from the (d-1)-point on diagonal d - 1.
    {
      const sDel = prev[2 * d - 2];
      if (sDel > 0 && sDel <= n) {
        x = sDel;
        const xLim = n < m + d ? n : m + d;
        while (x < xLim && a[x] === b[x - d]) x++;
        cur[2 * d] = x + 1;
        if (x >= n && x - d >= m) { dEnd = d; kEnd = d; vs.push(cur); break outer; }
      }
    }
    vs.push(cur);
  }
  if (dEnd < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the winning path back from (dEnd, kEnd). At each depth the
  // predecessor is re-decided from vs[d-1] with the same tie-break, which
  // reproduces the exact path the forward search stored.
  const segs = []; // collected backwards: [KEEP snake, EDIT 1] per depth
  let k = kEnd;
  x = vs[dEnd][kEnd + dEnd] - 1;
  for (let d = dEnd; d >= 1; d--) {
    const prev = vs[d - 1];
    const j = k + d;
    const sDel = k > -d ? prev[j - 2] : 0;
    const sIns = k < d ? prev[j] : 0;
    const byDel = sDel > 0 && sDel <= n ? sDel : -2;
    const byIns = sIns > 0 && sIns < m + k + 2 ? sIns - 1 : -2;
    const isDel = byDel >= byIns;
    const xEdit = isDel ? byDel : byIns;
    const keep = x - xEdit;
    if (keep > 0) segs.push(KEEP, keep);
    segs.push(isDel ? DELETE : INSERT, 1);
    if (isDel) {
      // Predecessor: one old line fewer, same new count, diagonal k - 1.
      x = xEdit - 1;
      k = k - 1;
    } else {
      // Predecessor: same old count, one new line fewer, diagonal k + 1.
      x = xEdit;
      k = k + 1;
    }
  }
  // The d = 0 path is one snake from (0, 0): x kept lines remain.
  if (x > 0) segs.push(KEEP, x);

  // Reverse into forward order and merge adjacent runs of one kind (two
  // edits of the same kind with no kept line between them are one run).
  const runs = [];
  for (let i = segs.length - 2; i >= 0; i -= 2) {
    const kind = segs[i];
    const count = segs[i + 1];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const mapNl = new Map();
  const mapBare = new Map();
  const next = [0];
  const aIds = new Int32Array(input.old.length + 1);
  const bIds = new Int32Array(input.new.length + 1);
  const a = tokenize(input.old, aIds, mapNl, mapBare, next);
  const b = tokenize(input.new, bIds, mapNl, mapBare, next);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  const midRuns = editRuns(
    aIds.subarray(prefix, n - suffix),
    bIds.subarray(prefix, m - suffix),
    n - prefix - suffix,
    m - prefix - suffix,
  );
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (let i = 0; i < midRuns.length; i++) runs.push(midRuns[i]);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = first.o - CONTEXT > 0 ? first.o - CONTEXT : 0;
    const newStart = first.p - (first.o - oldStart);
    const after = n - (last.o + last.dels) < CONTEXT ? n - (last.o + last.dels) : CONTEXT;
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) out.push(written('=', a[at]));
      for (let j = 0; j < c.dels; j++) out.push(written('-', a[c.o + j]));
      for (let j = 0; j < c.ins; j++) out.push(written('+', b[c.p + j]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at]));
  }
  return out.join('');
}
