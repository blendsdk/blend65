# Gap attribution: Slither expert-cost recovery

> Refreshed 2026-12-22 by the Phase 1 machine-code audit, instruction by instruction, on the current `size`
> and `speed` build (`d2567aed…`). Counted from assembly, labels and memory records; cycles are nominal CPU
> cycles and not emulator measurements. Application code only: no BASIC stub, no startup. The 2026-12-16
> table is kept at the end; its cause estimates overlapped and must not be added up.

## Recount at 1,483 B (2026-12-26)

Same file on PAL/6581 and, after 6.1d step A, on PAL/8580, in `size` and `speed`. Read from the listing by the machine-code
auditor; the savings are estimates. Application code 1,416 B (limit 790), function homes 40 B (limit 18), of which
zero page 6 B (limit 2). Startup 53 B, BASIC stub 12 B and load address 2 B are separate.

A routine is charged its own body plus the shared implementation helpers and tables it uses (AR-14), not other source
routines that have their own limit.

| Routine | Now | Limit | Expert rewrite (597 B) |
|---|---:|---:|---:|
| `main` | 524 | 268 | 303 |
| `resetBoard` | 281 | 156 | 115 |
| `markPixel` / `isOccupied` | 173 / 173 | 84 / 89 | 69 / 71 |
| `nextPosition` | 144 | 71 | 49 |
| `initialState` / `startRound` | 77 / 41 | 28 / 30 | 37 / 35 |
| `incrementScore` | 51 | 47 | 21 |
| `chooseDirection` / `canStartRound` | 35 / 22 | 37 / 23 | 16 / 10 |
| `beginCollision` / `finishCollision` | 6 / 6 | 20 / 18 | 6 / 6 |

The expert rewrite meets every total but not three routine limits: `main`, `initialState` and `startRound` (MC-4801).
The auditor's hand count for those is 267, 26 and 24 B; nobody has built or run that yet. `main` is the hardest limit.

| Order | Work | Tasks | Code | Code after | Homes after |
|---|---|---|---:|---:|---:|
| 1 | Keep known register values, results straight into their final home, one-step address construction | 3.3, 4.2, 4.2b, 4.2c | 314 | 1,102 | 34 |
| 2 | Border loops: count or index instead of rebuilding the address | 3.4, 4.3 | 122 | 980 | 28 |
| 3 | Conditions as conditions, direct bit shift | 5.3, truth part of 5.3b | 98 | 882 | 26 |
| 4 | Common work once per branch, compact loops, one shared copy of repeated code | 3.4c, 3.4d, 6.1b | 262 | 620 | 24 |
| 5 | Final storage sharing | 2.4 | 0 | 620 | 10 |
| 6 | Remaining routine limits | 6.1, 6.2 | 54 (+7 table) | 566 | 10 |

Each rule still needs a second program that gains (MC-4802); not shown yet for the conditions, the bit shift and two
small address rules.

## Whole program

Shared expert helpers are charged once here, so this table adds up. The frozen gate's per-routine limits are
separate assertions and are unchanged.

| Owner | Now | Expert | Difference | Main tasks |
|---|---:|---:|---:|---|
| `main` + expert `copy_state` | 819 | 284 | 535 | 3.2, 3.4, 4.2–4.4, 5.3, 5.3b, 6.1b |
| `resetBoard` + expert fill and edge helpers | 434 | 156 | 278 | 4.2b, 4.3, 4.4, 3.4 |
| `markPixel`, `pixelByteOffset`, `pixelBit` | 259 | 84 | 175 | 3.2, 3.3, 4.2b, 5.x |
| `nextPosition` | 207 | 71 | 136 | 4.2b, 4.2c, 3.4c, 5.3 |
| `isOccupied` | 96 | 18 | 78 | 3.2, 4.2b, 5.x, 6.1b |
| `initialState` | 77 | 28 | 49 | 4.2, 6.1b |
| `startRound` | 41 | 15 | 26 | 3.2, 6.1b |
| `incrementScore` | 69 | 47 | 22 | 3.2, 3.3, 5.x |
| `chooseDirection`, `canStartRound`, `beginCollision`, `finishCollision`, `inputsReady`, `completed` | 75 | 87 | −12 | 3.4d (unreachable `RTS`) |
| **Total** | **2,077** | **790** | **1,287** | |

## `main`, disjoint slices

| Slice | Now | Expert | Cycles now / expert | Owner |
|---|---:|---:|---|---|
| Three clear loops | 244 | 63 | 757,943 / 99,977 | 3.4, 4.3, 4.4; shared form 6.1b |
| Initializer and word-result staging | 96 | 0 | 128 / 0 | 3.2, 4.2 |
| Five truth normalisations | 30 | 0 | 30 / 0 | 5.3b |
| 23 stores of a zero high byte | 115 | 0 | 138 / 0 | 3.4b; needs a proof that nothing wrote in between, which `markPixel` blocks today |
| Two Boolean result diamonds | 44 | 0 | up to 38 / 0 | 5.3 |
| `nextPosition` destination pointer | 8 | 0 | 10 / 0 | 4.2b |
| Two state-output runs | 96 | 38 | 128 / 382 | 6.1b with copy-loop formation |
| Runtime input copies | 60 | 39 | 80 / 163 | 6.1b with copy-loop formation |
| Scalar and borrow setup | 15 | 36 | 21 / 46 | already better |
| Calls, transfers, continuation | 111 | 108 | 170 / 170 | 3.4d |

## `resetBoard`

| Section | Now (bytes / cycles) | Expert | At `37f16003` |
|---|---|---|---|
| Clear | 74 / 656,274 | 49 / 88,573 | 56 / 480,243 |
| Vertical sides | 191 / 39,314 | 61 / 5,626 | 157 / 30,482 |
| Horizontal edges | 168 / 8,586 | 45 / 2,138 | 134 / 6,746 |
| **Total with return** | **434 / 704,180** | **156 / 96,343** | **348 / 517,477** |

**MC-2801:** the last column shows a Phase 1 regression of 86 bytes and 186,703 cycles. It is repaired before
the Phase 1 exit by the first slice of 4.2b (witness ST-24).

**Repaired (2026-12-22, confirmed by the audit):** `resetBoard` 321 bytes and 449,852 cycles; Slither application
code 2,077 → 1,876 bytes and function homes 51 → 49. The forecast below already included this saving.

## Forecast (estimates)

- After 3.2, 3.4 and 4.2–4.4: about 1,300 code bytes, planning range 1,230–1,450. The AR-29 checkpoint of
  1,600 is therefore a fair bar; missing it needs a diagnosis.
- After the later tasks: about 800–900 bytes, and 730–820 with compact copy loops formed from straight-line
  copies. 790 is plausible, not demonstrated.
- Storage is a separate limit: 51 function-home bytes against 18, and 6 zero-page bytes against 2.

## Function storage (2026-12-22 SFA audit)

51 bytes now (45 RAM, 6 zero page); the limits are 18 in total and 2 in zero page.

| Storage | Bytes | Finding | Owner |
|---|---:|---|---|
| Five records in `main` (`sample` 4, `p` 3, `q` 3, `score` 3, `state` 8) | 21 | Source locals lent to calls. Only `p` and `q` are live together, so 8 bytes hold them all | 2.4 |
| Three startup counters in `main` | 6 | Used one after another before any record exists; they can reuse the same 8 bytes | 2.2 |
| Shared operand, staging and intermediate range | 10 | Partly temporaries, partly real locals | 3.2, 4.2 |
| Callee locals and loop counters | 4 | Sharing, or less demand from better loops | 2.2, 4.3, 4.4 |
| `main` index scratch and conditional results | 4 | Direct operands and Boolean lowering | 4.3, 4.4, 5.3 |
| Zero-page address pairs and scalars | 6 | Fixed addresses and sharing | 4.2b, 2.2 |

Sharing the records and counters alone gives 51 → 32 bytes. The other 14 bytes must come from the remaining
rows; how they combine is unknown until each change is measured. Removing temporaries alone cannot meet the
limit, because the records by themselves exceed it.

## Superseded estimate (2026-12-16)

> Measured 2026-12-16 on `6ccbd153` (public build, Slither witness unchanged). Code bytes per routine in
> `size` mode against the frozen expert limits (routine plus its tables). Causes are classified from
> the generated assembly; byte estimates are approximate and only rank the work. Each cause is a
> general defect with its own non-Slither witness before any fix (`compiler-technique-study` skill).

### Per routine

| Routine | `none` | `size` | Limit | Gap |
|---|---:|---:|---:|---:|
| `main` | 1,122 | 819 | 268 | 551 |
| `resetBoard` | 359 | 434 | 156 | 278 |
| `markPixel` + `pixelByteOffset` + `pixelBit` | 324 | 259 | 84 | 175 |
| `nextPosition` | 273 | 207 | 71 | 136 |
| `initialState` | 85 | 77 | 28 | 49 |
| `incrementScore` | 109 | 69 | 47 | 22 |
| `startRound` | 58 | 41 | 30 | 11 |
| `isOccupied` | 117 | 96 | 89 | 7 |
| `chooseDirection`, `canStartRound`, `beginCollision`, `finishCollision` | | | | within limits |

`resetBoard` is larger in `size` than in `none`: the optimized form addresses the placed bitmap
directly but copies the word counter through two temporaries on every trip.

### Causes and owners

| Cause (general) | Main places | Approx. bytes | Owner |
|---|---|---:|---|
| Values routed through temporaries; store/reload pairs | `main` (~29 copies), `resetBoard` (counter copies), record builds | ~250 | Phase 3.2/3.3; 4.2; card `record-field-results` |
| Copy-modify-return of a read-only record; whole-record writes per arm | `nextPosition`, `initialState` | ~150 | 4.2 plus cards `record-field-results`, `branch-common-code`, `fixed-borrow-addresses` (**no task** for the last two) |
| Stores of a value memory already holds (high bytes of words into a buffer the program cleared) | `main` (~26 × `LDA #0; STA`) | ~130 | **No task**: study card needed |
| Clear/fill loops: body after the tail, word pointer rebuilt per trip, no shared fill routine | `main` (3 loops), `resetBoard` | ~200 | 3.4 (layout), 4.3/4.4 (induction, fill); shared routine = outlining, **no task** |
| Address arithmetic (multiply by 320, `% 8`, bit masks) instead of tables or shifts | `pixelByteOffset`, `pixelBit` | ~150 | Phase 5 (general multiply, bounded shift); table form needs a study card |
| `!= 0` normalised to 0/1 when consumers only test zero | `main` (5) | ~25 | **No task** |
| BCD carry chain and early returns | `incrementScore` | ~20 | Phase 5 (flag-based selection) |

### Plan consequences (proposed, to be applied with the next plan revision)

1. Add tasks for: fixed borrowed addresses (records and result destinations), branch-common code
   hoist/sink, stores of already-held values, outlining of repeated sequences (fill routines),
   boolean normalisation elision.
2. Study cards still to write: stores of already-held values, outlining, table-based address
   arithmetic.
3. Fix the `resetBoard` `size` regression inside 3.3 (counter copies) and check every routine for
   `size` > `none` at each phase exit.

## Attribution with fills (2026-12-24)

Machine-code audit of the Slither `size` listing with slice 1 of 4.4 (not committed yet): 1,419 code
bytes, 40 homes, 6 zero page. Limit 790, so 629 bytes remain. The savings are hand-counted and do not
overlap; none has been built.

| Finding | Cause | Now → expert | Saves | Task |
| --- | --- | ---: | ---: | --- |
| MC-4501 | Border loops rebuild word addresses on every trip | 257 → 95 | 162 | 4.3 |
| MC-4502 | Records built and returned through temporaries | 270 → 127 | 143 | 4.2, 4.2c |
| MC-4503 | Pixel arithmetic, its arguments and result spills | 223 → 125 | 98 | 5.2, 5.3, 3.2 |
| MC-4504 | A returned Boolean is turned into a Boolean again | 66 → 11 | 55 | 3.4 (own item), 5.3 |
| MC-4505 | Zero loaded again for 22 high bytes although a register holds it | 44 → 0 | 44 | 3.3 |
| MC-4506 | Decimal result stored and reloaded before a branch | 51 → 41 | 10 | 3.3 |
| MC-4507 | Two one-store functions called, four unreachable bytes | 22 → 10 | 12 | 6.1b |
| | **Total** | | **524** | |

That leads to about 895 bytes. Where the last 105 can come from, compared with the reference in the
frozen test:

- The reference keeps row addresses (50 B), bit masks (8 B) and field tables (15 B) in 73 table bytes
  outside the 790. The audit assumed no tables; task 5.3b covers them.
- The reference draws each side with one shared 28-byte routine and one two-byte pointer, first one
  side and then the other. The audit's version needs four zero-page bytes, but the limit is two. One
  pointer can also reach both sides in the source's order, because they are 312 bytes apart (one page
  and 56 bytes); that must be counted before 4.3 starts.
- Sharing the two identical 24-byte bitmap clears saves another 17 bytes for 24 cycles (6.1b).
- Fill set-up that keeps a known zero in A saves up to 4 bytes (4.4, overlaps MC-4505).

Order: MC-4504 and MC-4505 first (small, local, general), then MC-4501 and MC-4502, then MC-4503 with
tables. For `speed`, eight stores per trip bring the 8,000-byte clear from 88,303 to 67,303 cycles for
21 more bytes (4.4 slice 2).

## Comparison with Oscar64 (2026-12-24)

A C port of the same program was compiled with Oscar64 1.32.273 (`external/ports/slither/` in the runtime
folder) and run against our build in a 6502 simulator (`external/tools/sim6502.py`). For all 68 input sets
`bitmap`, `observed` and `inputs` were identical. This is simulator evidence, not a VICE run.

| Build | Code | Tables | Zero page written | RAM written | Average cycles after input |
|---|---|---|---|---|---|
| Blend65 `size` with fills (uncommitted) | 1,419 B | 0 | 6 | 33 | 120,293 |
| Oscar64 `-Os` | 715 B | 57 B | 12 | 5 | 96,364 |
| Oscar64 `-O3` | 682 B | 57 B | 8 | 5 | 96,128 |
| Frozen limit | 790 B | 73 B | 2 | 18 homes in total | none |

RAM excludes the three global arrays and the stack.

So an automatic compiler can get below 790 bytes. Not everything carries over:

- Oscar64 skips and reorders reads of `inputs`, although the port declares them volatile. Blend65 must read each
  one once, in source order.
- It groups the stores into `observed` by value, which changes the order of ordinary stores. Whether Blend65 may
  do that is still an open question for the user.
- It uses more zero page than the frozen limit allows.

What it does that we do not, largest first:

1. **It dissolves local records.** The round state never exists in memory. Its constant fields go straight into
   the stores that use them, also across calls that were folded into the caller (MC-4502, MC-4505).
2. **It folds in functions that are called once**, so arguments and results need no homes (MC-4507 and part of
   MC-4502).
3. **It computes the pixel address in 39 bytes**: `(y / 8) * 320` becomes `y / 8 * 5` in one byte, followed by a
   16-bit shift, with one shared function for both callers and a table for the bit (MC-4503).
4. **It keeps two border pointers and steps the band with one 16-bit add** (MC-4501, but with more zero page than
   the limit allows).

