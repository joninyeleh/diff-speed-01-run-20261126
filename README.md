[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/joninyeleh/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/joninyeleh/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# Diff two texts faster

A faster drop-in for makefun-diff 1.0.0, make.fun's own line diff. `run(input)`
returns exactly what makefun-diff 1.0.0's `diffPatch` returns for `{ old, new }`
— the same patch, byte for byte, on every input — while running several
times faster.

## Files

- `solve.js` — the diff. Dependency-free ES module; `run(input)` returns the
  `makefun-diff/1` patch of `{ old, new }` as one JSON string.
- `main.ts` — the program the harness runs: reads every case from
  `/input/cases.json`, answers each with `run()`, writes
  `/output/answers.json`. Turns V8's incremental marking off before importing
  `solve.js`, as the house baseline does.
- `LICENSE` — MIT.

## How it works

The reference algorithm is Myers's greedy line diff with make.fun's own
tie-break (a deletion wins when a deletion and an insertion reach the same
point; jsdiff takes the insertion), followed by make.fun's patch grammar
(3 lines of context, runs at most 6 kept lines apart share a hunk, `%`
after a final line with no newline). This entry reproduces that algorithm
exactly, only faster:

- **Lines are interned once.** Each distinct line becomes a small integer
  id (two maps share one id counter, so `abc\n` and bare `abc` never share
  an id), so every comparison inside the search is an integer compare.
- **The search runs on typed-array V-vectors.** For each depth `d` the
  furthest old-line count reached on every diagonal is kept in one typed
  array; the vectors store `x + 1` (0 means no path), in 16 bits while the
  text fits, so a fresh vector already reads as "no path" and no fill is
  needed. There are no path objects, no linked lists, and no per-step
  allocation at all — the house baseline allocates one path object (plus
  linked-list nodes) per diagonal it visits.
- **The script is rebuilt by walking back.** The stored V-vectors are walked
  back from the winning `(d, k)`, re-applying the same tie-break at each
  step, so the script is the very path the greedy search found first.
  Edge diagonals are handled apart from the inner loop, so the hot loop
  never tests for them.

Nothing is cached from one case to the next, nothing is read from outside
the repository, and the output is deterministic (two runs are byte-identical).

## Local test results

Practice set from the kit (4 cases, 21,584–31,525 old lines each, edit
distance 3,477–3,979):

- **Exactness: 4/4 cases byte-identical to makefun-diff 1.0.0's answers**
  (checked against `practice/reference/expected.json`).
- **Fuzz: 199/199 cases identical** to the reference — targeted edge cases
  (empty texts, missing final newlines, CRLF, identical texts, fully
  replaced texts, repeated lines, moved blocks) plus random cases of
  0–16,000 lines.
- **CPU time** (user + system, whole 4-case set, fresh `node` processes,
  median of 7 runs on this machine): this entry **~1.71 s**, house baseline
  **~4.00 s**, do-nothing control **~0.40 s**. Net of the control:
  ~1.31 s vs ~3.60 s, about **2.7× faster**.

## Run

```sh
MAKEFUN_INPUT_DIR=path/to/input MAKEFUN_OUTPUT_DIR=path/to/output node main.ts
```
