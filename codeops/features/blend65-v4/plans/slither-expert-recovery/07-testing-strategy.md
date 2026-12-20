# Testing Strategy: Slither expert-cost recovery

## Testing Overview

Every fix is spec-first: an implementation-blind author writes a non-Slither witness from this
document, it is recorded RED on the pre-fix compiler, then implemented. Expert byte/cycle bounds
apply to optimized modes; `none` checks behavior and competent shape (AR-3, AR-5). Behavior oracles
come from language/CPU/platform semantics and run in serial VICE; optimized-versus-`none`
differential runs are supporting evidence only.

## 🚨 Specification Test Cases (MANDATORY — NON-NEGOTIABLE)

### Optimizer foundation (03-01)

| ST | Input | Expected |
|---|---|---|
| ST-1 | Two independent functions, each with a size-improving rule; one rule's observer proof is forced to refuse | `size` keeps the other function's improvement; output is smaller than with both off |
| ST-2 | A rule whose proof fails for an internal-invariant reason | Build fails with the existing diagnostic; nothing is published. Implementation test in task 1.3 with an injected fault: no public interface can force an internal failure |
| ST-3 | A shared helper used by two callers, where inlining at one site alone loses and at both wins | The joint choice is found (no greedy loss) |
| ST-4 | A non-returning game loop whose body has a provably cheaper candidate | `balanced` selects it (differs from `none`); a change in an unprovable region keeps the incumbent. The authored file also needs AR-22 and register induction in a program with raw accesses, so it goes GREEN with task 4.3 |
| ST-4a | A non-returning loop with raw reads and writes that touch no declared object, whose `size` build already selects an optimized candidate | `balanced` selects an optimized candidate too (bytes differ from `none` and are fewer) |
| ST-4b | A returning program (entry to return) whose only loops are finite counted loops with constant bounds, including `word` loops above 256 trips and a non-unit step (for example clearing 8,000 bytes of a placed array, and a stride-320 loop), plus a control whose word bound is read at run time | Every mode reports an `exact` entry-to-return bound (the program is deterministic) equal to a calibrated serial-VICE measurement. Each mode's selection follows its RD-08 rule over the published frontier, with every frontier candidate's cycles known; non-vacuous witness: the fixture's frontier contains a candidate that weakly dominates `none` and every other feasible competitor and is strictly better somewhere (asserted), and `balanced` selects it. `speed` measured cycles never exceed `none`'s. The control's bound, if published as known, must contain its measurement (no mandatory "unknown") |
| ST-4c | A returning program that calls `bcd_add` and `bcd_sub` (byte and word) in straight-line code and also runs a finite counted loop | Every mode reports a known entry-to-return bound equal to serial VICE (a decimal region closed by its own `CLD` does not make unrelated loops unknown); BCD results match the specification. No "unknown" control: source cannot leave D set (BCD operations clear it; `asm_php` pushes only the current status) |
| ST-4d | A program whose `main` performs setup and then calls a routine containing `while (true) { … }` with no reachable exit, plus a control whose called loop has a reachable `break` | The never-returning program is measured on its steady-state startup and iteration regions (not entry-to-return), both known and equal to serial VICE. Over the published `balanced` frontier, assert that a candidate exists that is weakly no worse than `none` and every other feasible competitor in every component and strictly better in at least one (RD-08 R8.7), and that `balanced` selects it. The control keeps the entry-to-return path |
| ST-4e | Amended `balanced` rule (RD-08 R8.7, AR-23), checked over the published frontier: (a) a program whose frontier has a candidate no worse than `none` in every component and better in one, plus another feasible candidate that is better than it in one resource but worse than `none` elsewhere (for example a word loop that the compiler can keep in a register or unroll); (b) two no-regression candidates that are incomparable with each other; (c) no candidate without a regression | (a) `balanced` selects the no-regression winner and its bytes differ from `none`; (b) `balanced` keeps `none`; (c) `balanced` keeps `none`. Case (b) is not constructible in public builds today (explored 2026-12-16), so it is an implementation test over constructed vectors fed to the selector; (a) and (c) are public. Every assertion derives the expected choice from the published vectors and the rule, never from candidate names; serial VICE confirms (a)'s selected program's behaviour and that its measured cycles are no worse than `none`'s |
| ST-4f | A returning program whose routine takes a borrowed `byte[N]` array parameter (N above 256, for example 2,000) and fills it in a counted word loop, called once with a placed array and once with a local array of `main`; plus a control where the loop also stores through a second, unrelated borrowed parameter whose length is too small to prove the access in range | Every mode reports a known entry-to-return bound equal to calibrated serial VICE; array contents and guard bytes either side match the source; the control keeps its cycles unknown only if the compiler cannot prove the store stays inside an object disjoint from the loop counter (a known bound must contain the measurement) |
| ST-4g | Three returning programs, each a counted loop: (a) a routine fills a field array of a struct it receives by borrow, and a function returns a fixed record that the caller stores into a local; (b) a routine writes a borrowed `byte[8000]` buffer at `base + band*320 + line` with nested counted loops whose offsets stay inside the buffer; (c) a loop stores to every element of a `word[256]` array | Every mode reports a known entry-to-return bound equal to calibrated serial VICE; every written object and the guard bytes either side match the source; no cycle claim is made for a variant whose index the compiler cannot prove in range (that variant keeps unknown or a bound containing the measurement) |
| ST-4h | A returning program that reads a position from memory the program never writes before the store (an input-like source), computes `index = f(position)` with no proved range and, with bounds checks off, stores into a byte array at that index once; plus a control with the same arithmetic but an index proved in range | Built output keeps the store, its exact effective address and its order in every mode. The input-index program publishes a known bound; the costs evidence contains an entry of kind `assumption` whose source sites include the unchecked store, and the cycles entry that relies on it lists that entry's id in its `dependencyIds`; the same holds for a variant that writes through a raw run-time address (`poke(peekw(...), v)`) instead of the unchecked index; with an in-range input, the measured serial VICE clock equals or lies within it; the control publishes a known bound whose cycles entry depends on no assumption entry |
| ST-4i | (a) A returning program that branches on a volatile input byte into a short and a long arm, with an optimizable loop elsewhere; (b) a loop whose trip count is `peek(input) & 15`; (c) a never-returning program whose startup depends on an input byte, then `while (true)`; plus a control where the only optimizable code makes one input route faster and another slower | For (a)–(c): `balanced` selects a build other than `none` only if, for every input value tried in serial VICE (both arms; n = 0, 1, 15; at least two startup inputs), its measured clock is at most `none`'s measured clock on the same input; any published bound contains each measurement, and (c) publishes a known steady-state startup bound. Control: `balanced` keeps the `none` build, or selects one whose every input route is measured no slower |
| ST-4j | Returning programs whose typed-array index is formed from program-stored values: (a) a record field written only with masked or constant values (including a masked self-update) and passed by borrow; (b) a global written only with masked values and read back through a call; controls: (c) one extra writer stores an unmasked input byte; (d) the field is written from a hardware-register read; (e) all writers bounded but the arithmetic can leave the whole object | (a), (b): `balanced` and `speed` publish a known entry-to-return bound and no `assumption` entry for the store; no runtime check is added. (c)–(e): the store is never treated as proved in-bounds (cycles unknown, or a known bound that depends on an `assumption` entry at the store). Serial VICE with in-range inputs: exact grid bytes and guards, each named byte stored exactly once and no other grid store (disjoint plain-RAM stores may be reordered), return stack intact, any known bound contains the measurement |
| ST-4k | Returning program, bounds checks off: an input byte chooses between a sixteen-trip fill of one placed record and four constant stores into another; the optimized build's faster fill needs one extra zero-page byte whose save and restore every route pays, so the fill arm gets faster and the store arm slower | `balanced` keeps the `none` build: `selectedCandidateId` is the baseline (ending `:none`) and its bytes equal `none`'s. Precondition: a `size` or `speed` build differs from `none`, and in serial VICE some optimized build is slower than `none` on one arm and faster on the other. Serial VICE times every route in every mode: `balanced ≤ none` on each route, both records exactly as the source writes them, return stack intact, any known bound contains each measurement. Page-crossing and missing-correspondence cases were probed and are infeasible from public evidence (the table move removes far more than the one-clock crossing; optimized builds keep source decisions one-to-one); 1.4j.2 covers them with implementation-level refusal controls |
| ST-4l | Returning programs, bounds checks off, operands from volatile reads: a caller writes one of two marker bytes depending on `f(...) == 0`, where the returned byte comes last from a variable shift, a runtime multiply, divide or remainder, a tail call `h(x) → g(x)` ending in a multiply or a shift, or a function that returns another function's shift result unchanged. Inputs include a shift whose count ends at zero but whose result is nonzero (1 << 3), a zero count with a nonzero result (3 << 0), and zero results from nonzero operands (128 << 1, 16 * 16, 7 / 8) | Every mode builds; each optimized mode's selected candidate is recorded. In serial VICE, every mode and input writes exactly the marker that the returned value selects, the neighbouring bytes stay untouched, and the return stack is intact |
| ST-4m | Returning programs, operands from volatile reads: a caller writes one of two marker bytes depending on `f(...) == 0`, where `f` returns `bcd_add` or `bcd_sub` of its byte arguments, directly, through a forwarding `h`, through a tail-call `h` with an early return, and with `bcd_add` tested inline. Sum inputs include decimal `$00` results with nonzero binary sums ($99+$01, $50+$50, $45+$55) and nonzero decimal results with zero binary sums ($80+$80, $99+$67); differences check borrow wrap ($00−$01 = $99, $12−$45 = $67) and equal operands | Every mode builds; each optimized mode's selected candidate is recorded. In serial VICE, every mode and input writes exactly the marker that the returned packed-decimal value selects (carry clear before adding, no borrow before subtracting, final carry or borrow discarded), the neighbouring bytes stay untouched, and the return stack is intact |
| ST-4n | Returning program, bounds checks off: two borrowed records pass through `relay(p)` to `draw(p)`, which indexes `row * 40 + column`; every row write is masked to 0..3 and every column write to 0..7. Control: the second record's row has an unmasked input writer | Positive: `balanced` and `speed` publish a known entry-to-return bound and no `assumption` entry for the store. Control: never treated as proved in-bounds (cycles unknown, or a known bound depending on a well-formed `assumption` entry at the store). Serial VICE with in-range inputs: exact grid and guards, each named cell stored once with no stray stores (order free), return stack intact, any known bound contains the measurement |
| ST-4o | The index lane is stored from another stored value: (a) globals `limit` ∈ {0, 3} and `lane = limit + 1`; (b) fields of a borrowed record `config.limit` ∈ {0, 4} and `config.lane = config.limit + 1`. Control: the record form where the limit may also receive an input byte | As ST-4n, for both positives and the control |
| ST-4p | Local records initialized from constants (`{ column: 3, row: 2 }`, `{ column: 7, row: 4 }`) lent to `draw` for the index. Control: one field initialized from a volatile read | As ST-4n |
| ST-4q | `prepare(peek(...))` runs first; its parameter and locals hold unmasked input bytes. `stamp` then stores `offset = (a & 7) * 8`, calls another routine and reloads `offset` as the index, while the build gives `offset` the same published home as one of `prepare`'s unbounded variables. Only `stamp`'s write reaches the reload. Control: `offset = a * 8` | Precondition: in `balanced` and `speed`, the offset's published home also holds another variable. Positive: known entry-to-return bound and no `assumption` entry for the store; the earlier occupant's unbounded value must not widen the reload's range. Control: never treated as proved in-bounds. Serial VICE with in-range inputs: exact grid, guards and scratch, each named cell stored once with no stray stores, return stack intact, any known bound contains the measurement. Passes before implementation at `d38cc8a9` (guard) |
| ST-5 | Field reads with Y already holding k, k+1 or k−1, across a fall-through and a branch edge | No redundant `LDY`; `INY`/`DEY` used; N/Z consumers still correct (MC-001) |
| ST-6 | Two values sharing one home at different times inside a size-observed construction | Size candidate accepted; an overlapping-live variant is rejected. Implementation pair in task 1.6: size builds share no homes before Phase 2, so ST-7/ST-8 are its public witnesses |

### Storage sharing (03-02)

| ST | Input | Expected |
|---|---|---|
| ST-7 | The three shapes of `temporary-storage-lifetime.spec` | Storage does not grow from 2 to 8 repetitions in `size`, `speed`, `balanced` |
| ST-8 | Any program | Optimized private storage ≤ `none` private storage |
| ST-23 | Two byte locals each read once through `peek(&x)` right after their uses, the first dead before the second is defined; plus a variant that stores `&x` in a word and reads it after the second is defined | All modes: the first pair shares one home (debug homes equal, live ranges disjoint) and values are correct in VICE; the stored-address variant keeps separate homes |

### Values and layout (03-03)

| ST | Input | Expected |
|---|---|---|
| ST-9 | `temporary-storage-values.spec` (existing, RED) | GREEN: ≤ two intermediates in `size` |
| ST-10 | `borrowed-field-values.spec` (existing, RED) | GREEN: matching expert budgets in `size` |
| ST-11 | `sink(peekw(a) + peekw(b))` | `size` emits `LDA a; CLC; ADC b; STA p; LDA a+1; ADC b+1; STA p+1; JSR` |
| ST-12 | Counted and conditional loops | Body on the fall-through path; no `bcs; jmp` pair; zero-trip loop skips the body |

### Structs and loops (03-04)

| ST | Input | Expected |
|---|---|---|
| ST-13 | Nested struct literal assigned to a global and returned to a caller | Fields stored straight into the destination in `size` |
| ST-14 | Swap-shaped aggregate assignment; field expression reading the destination | Staged construction kept; values correct in VICE |
| ST-15 | Word-counter fill crossing 255/256, nonzero base, `break`, zero trips | Pointer induction used; values and exit state correct |
| ST-16 | Two fills, one ineligible | The eligible one still gets the fast form |

### Arithmetic (03-05)

| ST | Input | Expected |
|---|---|---|
| ST-17 | `x * k` for byte/word `x` and every k in 0..64, 255, 320, 1000 | Correct values; no worse than the old special cases at 3, 5, 7, 10, 255, 320 |
| ST-18 | `1 << (x % 8)` and `v >> (x & 7)` | No general-shift guard |
| ST-19 | `let b: byte = cond ? 1 : 0` | Branch-free where flags allow |
| ST-20 | `score += 1` on a ZP byte with A/C/V dead | `INC`; with C live, `ADC` kept |

### Requalification (03-06)

| ST | Input | Expected |
|---|---|---|
| ST-21 | Amended frozen Slither gate (approved) | Passes in `balanced`, `speed`, `size`; `none` behavior passes |
| ST-22 | Helper extraction or home sharing in a control fixture | Routine charges do not drop |

## Verification Checklist

Per AR-16: `yarn test:changed --include <spec files>` per task; affected integration + serial VICE
for generated-execution changes; `yarn test:full` at the end of phases that change storage,
selection or proofs; Slither VICE replay and per-mode size dump at every phase exit; Ledge Room or
Boing Ball recheck (AR-6); compile time and peak memory recorded (AR-15).
