# Gap attribution: Slither expert-cost recovery (early 6.1)

> Measured 2026-12-16 on `6ccbd153` (public build, Slither witness unchanged). Code bytes per routine in
> `size` mode against the frozen expert limits (routine plus its tables). Causes are classified from
> the generated assembly; byte estimates are approximate and only rank the work. Each cause is a
> general defect with its own non-Slither witness before any fix (`compiler-technique-study` skill).

## Per routine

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

## Causes and owners

| Cause (general) | Main places | Approx. bytes | Owner |
|---|---|---:|---|
| Values routed through temporaries; store/reload pairs | `main` (~29 copies), `resetBoard` (counter copies), record builds | ~250 | Phase 3.2/3.3; 4.2; card `record-field-results` |
| Copy-modify-return of a read-only record; whole-record writes per arm | `nextPosition`, `initialState` | ~150 | 4.2 plus cards `record-field-results`, `branch-common-code`, `fixed-borrow-addresses` (**no task** for the last two) |
| Stores of a value memory already holds (high bytes of words into a buffer the program cleared) | `main` (~26 × `LDA #0; STA`) | ~130 | **No task**: study card needed |
| Clear/fill loops: body after the tail, word pointer rebuilt per trip, no shared fill routine | `main` (3 loops), `resetBoard` | ~200 | 3.4 (layout), 4.3/4.4 (induction, fill); shared routine = outlining, **no task** |
| Address arithmetic (multiply by 320, `% 8`, bit masks) instead of tables or shifts | `pixelByteOffset`, `pixelBit` | ~150 | Phase 5 (general multiply, bounded shift); table form needs a study card |
| `!= 0` normalised to 0/1 when consumers only test zero | `main` (5) | ~25 | **No task** |
| BCD carry chain and early returns | `incrementScore` | ~20 | Phase 5 (flag-based selection) |

## Plan consequences (proposed, to be applied with the next plan revision)

1. Add tasks for: fixed borrowed addresses (records and result destinations), branch-common code
   hoist/sink, stores of already-held values, outlining of repeated sequences (fill routines),
   boolean normalisation elision.
2. Study cards still to write: stores of already-held values, outlining, table-based address
   arithmetic.
3. Fix the `resetBoard` `size` regression inside 3.3 (counter copies) and check every routine for
   `size` > `none` at each phase exit.
