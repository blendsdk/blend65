# Optimizer foundation: Slither expert-cost recovery

## Overview

Make optimized selection choose per dependency-closed group instead of one whole-program variant,
give non-returning programs comparable cycle regions, propagate known register values, and let size
observers prove time-shared homes. Decisions: AR-7, AR-8, AR-9, AR-10, AR-15; MC-001.

## Architecture

### Current Architecture

- `size-selection.ts:898–960` builds up to 42 whole-program recipes; `size-selection.ts:1724–1746`
  rejects a whole recipe on one observer refusal; `services.ts` selects one complete tuple.
- Cycle evidence is one `program.entry-to-return` component; non-returning programs are `unknown`.
- Observers compare each physical access with one owning request (`size-observer-selected-loop-layout.ts:427–434,489–516`).

### Proposed Changes

1. **Choice map (AR-7).** One internal map from rule-application identity to on/off, keyed by the
   existing source/link/execution-context identity of an emitted body. Lowering reads it where it
   reads whole-program recipe flags today. Mixed choices are lowered by the real lowerer and closed
   by the existing storage closure, binding, layout and observers; bodies and certificates are never
   spliced.
2. **Refusal attribution (AR-7, AR-8).** Observer refusal records gain the choice identities that
   caused them (`size-observers.ts:60–91`). A localised refusal turns off only those choices; an
   unlocalised refusal keeps the wider scope. Invariant, certificate, convergence and mandatory-stage
   failures stay terminal with no publication.
3. **Search (AR-7, AR-15).** Start from the current best whole-program recipe; for each refused
   group, retry with that group's choices off; keep finite coupled alternatives until closure; stop
   when no refusal is localisable or a fixed attempt bound (recorded, not cutting required search)
   is met. Deterministic order by choice identity.
4. **Region cycles (AR-9).** Generalise the walker (`entry-path-cycles.ts:20–39,307–380`) to a
   candidate-independent region cover: startup to steady state, one source iteration per loop path,
   returning calls as summaries, poll fail/success, IRQ/NMI entry to return or handoff. Unknown stays
   unknown; `balanced` keeps the incumbent for an unproved changed region; `speed` uses the same
   regions.
5. **Known registers (MC-001).** Propagate known A/X/Y constants over the CFG with invalidation at
   clobbers, calls and joins with disagreeing values; drop a redundant `LDY #k`, use `INY`/`DEY`
   for `k±1`, and keep N/Z liveness separate. The borrowed-field stage recogniser accepts a Y proved
   on entry to the read's block.
6. **Time-shared homes in observers (AR-10).** _Re-scoped 2026-12-16: qualify the candidates' existing
   sharing (ST-6); the reference stays unnarrowed; see 99 §1.6 result._ Carry request identity through binding; an observer
   accepts an access to a home when the accessing request is the one live at that position, using the
   existing lifetime-aware checks (`size-observer-low-byte-read-inputs.ts:129–156`,
   `size-observer-borrows.ts:730–770`). The overlap check is never disabled.

## Implementation Details (task 1.2, measured 2026-12-15)

### What the measurements showed

| Witness | Today (`size`) | Refusal | Finding |
|---|---|---|---|
| ST-1 (`clean` beside `blocked`'s `peek(peekw($C2F0))`) | `canonical`, 850 B; `clean` 75, `blocked` 104 | `size-observer-effects.ts:1623` "Raw address has no proved ordinary-RAM envelope", then `size-observer-raw-layout.ts:673` (no CPU footprint without pointees) | `direct:original:full` and `closed:original:full` both reach the win (control 765 B), so it comes from the selected lowering itself (the byte-element view at `lower-aggregate-direct.ts:286–297`), not from the `closed` bundle. Admitting the read (measurement bypass) gives 806 B, `clean` 63, `blocked` 92: **both** functions keep their win and nothing needs withholding |
| Slither rules harness | `canonical` | `size-observer-borrows.ts:513` "Address transport has no complete named aggregate backing" at `&inputs[0]` in the driver's `main`; after resolving that, "Aggregate address has an unsupported publication or capture consumer" at the same `peek(&inputs[0])` | One ordinary form in `main` discards every game routine's optimization. `&arr[k]` with constant `k` on a global is a link-time address that the raw observer already handles (T-337); it should not enter the borrow proof |

The frozen `test/rd08/unconditional-raw-read-fallback.spec.test.ts` passes unchanged with the read
admission (its run-time-address case is refused earlier at `size-observer-effects.ts:1484`, which
this task leaves alone).

### Decision

Fix the refusals instead of building machinery around them. Per-function choice withholding and the
retry loop are dropped from this task: no witness needs them. Both ST-1 and Slither turn on proofs
that are missing, not on refusals that are correct but too wide. If a later refusal is correct and
cannot be narrowed, localisation returns with its own failing witness. Task 1.2 becomes:

1. **Unknown-address raw reads (AR-17, AR-18).** A raw read whose address has no proved range stays in
   the per-access count and order proof (`expected`/`actual` in `size-observer-raw-layout.ts`) with no
   range. Its effective read and its NMOS dummy read are reads at the program's own run-time address,
   identical in both layouts. It is admitted only after the protected-state proof below. Raw writes
   of unknown addresses keep today's refusal.
2. **Protected-state proof (AR-17, AR-18, AR-19).** Unexposed compiler storage (private homes whose
   address the program never takes), generated code bytes, code layout, hardware-stack contents and
   the addresses of data without `place(at:)` have no baseline-preservation guarantee towards a read of
   an address that was not derived from them. Protected state is: every object whose address the
   program forms (`&x`, addresses computed from it, including ones stored in memory and read back),
   live borrows (`inspect(&x)` must still see `x`), `place(at:)` data, fixed-address assets and MMIO.
   Derived addresses are compared by object and offset, fixed ones physically. For every body that
   can overlap the read in time, the candidate must show, on the actual lowered instructions and final
   layout: the same initial contents of protected objects, the same order and values of writes to
   them, and harmless incidental accesses (the dummy read of a new `sta array,y`). Overlap is
   symmetric and context-sensitive: a mainline reader overlaps itself, its transitive callees (every
   proved indirect target), its transitive callers and every interrupt body that can preempt it; an
   interrupt-context reader overlaps every body it can preempt with their live call chains. Bodies
   that finished before the read contribute their completed protected writes and pending effects
   (installed interrupt links, device commands, banking). Startup and initializers are execution
   roots; the startup policy is exempt only through the existing startup-equivalence proof. An
   unknown relation keeps the refusal.
   **How it is checked.** Today no observer compares write order: raw ranges were simply never allowed
   to overlap an object (`size-observer-raw-layout.ts:475–500`), and the typed-footprint observer
   (`size-observers.ts:495`) proves only containment. The representation-changing recipes (zero-page
   residents, held-value forms, call-first comparisons, byte-unit updates, frame delivery) never
   inspect `place-address` or raw accesses, so their soundness against raw reads rested on that
   blanket refusal. The new check therefore runs on the candidate's final instructions for every
   overlapping body and every protected object O (actual final interval per layout):
   - every source operation that writes O emits its writes to O only inside its own instruction group
     (instructions attributed to that operation's span), at the operation's position in the block;
   - no instruction outside such a group may write O (decoded with the NMOS access decoder on the
     final layout; an undecidable write envelope that may reach O refuses);
   - O keeps one memory home per layout, so no recipe holds O's current value in a register or a
     resident copy across a raw read, call or return in an overlapping body;
   - O's initial bytes are identical in both layouts (same initializer, same loaded contents);
   - incidental accesses of the candidate's new forms (a dummy read of `sta array,y`) are decoded
     and must lie in ordinary RAM.
   Values written by a matched operation are trusted to the lowering, as every observer does today.
   Store identity (AR-21): every store that can reach protected memory carries the emitting
   lowering's label (operation, protected object, byte) and the addressing that lowering chose.
   A direct store must name exactly the object's root plus recorded displacement plus byte in each
   layout; an indexed store must use the recorded index register and name exactly root plus
   displacement (the index supplies the byte). Only pointer-form element stores and constructions
   (through the caller's result pointer or a by-reference destination) may write through a run-time
   pointer, whose value is trusted like the values written; scalar stores and initializers must be
   direct. Only homes that hold object bytes count as an object's root (a by-reference parameter's
   pointer slot does not). A labelled instruction that does not store, or an unlabelled store that
   may reach protected memory, refuses. Fixed-address MMIO and CPU-port stores are identified by
   their address. Events are keyed by label, never by ordinal or offset guesses.
   Failing any item refuses the candidate with the operation's span (AR-8), exactly as today.

3. **Constant element addresses of globals.** A `place-address` of a global aggregate element at a
   constant index, consumed only by raw accesses, is dispatched to the raw observer as a link-time
   address instead of the whole-aggregate borrow proof. It keeps its symbolic object and complete
   offset until each layout resolves it, the access width of the intrinsic, read-only and bounds
   diagnostics (E10123, E10240), and the raw observer's ownership of its footprint; publishing the
   address (`pokew(p, &G[0])`) is a separate consumer with its own proof. Then re-measure Slither and repeat for the next refusal it reports (task 1.2 ends
   when Slither's `size` decision selects a non-canonical recipe, or the remaining refusal is correct
   and gets its own witness and task).

### Burn-down log

| Step | Slither `size` refusal before | Change (scratch worktree, not yet committed) | Refusal after |
|---|---|---|---|
| 1 | `size-observer-borrows.ts:513` at `&inputs[0]` | Fixed addresses of declared data used only by raw reads skip the whole-object borrow proof (`rawReadOnlyAddress`) | `size-observer-effects.ts:1484` (driver `main`) |
| 2 | `:1484`, trigger "raw-owning body with control flow", only in the driver `main` (12 raw reads, 19 blocks) | Bodies whose raw accesses are all reads with no proved range skip that trigger; each read is an object site (`&G[k]`, resolved per layout) or a run-time-address read, and all pass `protectedWriteFailure` | `size-observers.ts:461` "Typed access is not proved contained" at `bitmap[leftEdge]` in `resetBoard` |
| 3 | `bitmap[leftEdge]`, `leftEdge = band + scanline`, `band < 8000` stepping by 320 | Loop recurrences in the guarded bound walk, on request only (the typed-containment observer): stepped counters, sums of two bounded values, facts kept across loop back edges with widening limited to what each natural loop changes, and in-bounds indexed stores that leave locals unchanged. Lowering keeps the loop-blind bounds, so no generated code changes | `score.blend` "Source needs a stronger physical observer proof" at `bcd_add` |
| 4 | `bcd_add` not on the typed observer's operation list | `bcd` admitted: a pure value operation, and every generated interrupt entry clears the decimal flag (`lower-c64-interrupt.ts:145`) | `bitmap[offset]` in `isOccupied`/`markPixel`, offset from `pixelByteOffset(position)` with `Position.x` a `word` |
| 5 | Unprovable unchecked index (AR-20) | Such typed accesses join the protected-memory comparison as pinned events (span, opcode, mode) instead of refusing the program | none: `size` and `speed` select `closed:original:full` |

Result (scratch, 2026-12-15): Slither `size`/`speed` PRG 2,762 bytes, function code 2,091 (was 2,311 in
`size` and 2,571 in `none`), function homes 51 bytes (was 118), zero page 6; VICE replay matches the
frozen expert reference in both modes. `balanced` still selects `none` (plan Phase 1.4/1.5).

Fixed-address reads and raw writes in control-flow bodies keep the line-1484 refusal, which keeps every
variation of the frozen `unconditional-raw-read-fallback` test on its pinned reason. Whether
fixed-address reads there should also be admitted through the same comparison is a frozen-pin question
for the user when it is reached.

## Implementation Details (task 1.4 region cover, design check 2026-12-15)

Independent `design-challenger` verdict (expert 2.0.4, content `0e2a6280`), adopted:

1. **Replace, not extend.** For a program whose original semantic CFG proves `main` never returns,
   a region catalogue replaces `program.entry-to-return`. Programs that may return, or whose
   non-return is unproved, keep today's single path unchanged. No new measurement kind.
2. **One catalogue, built once from source** before candidate construction and handed to the `none`
   baseline, every candidate and final evidence. Region ids come from source function, execution
   context, loop identity and route/outcome, never machine addresses.
3. **Non-return proof** is conservative reachability over the original CFG: any reachable return,
   unproved branch arm, or call whose targets are not all resolved and proved non-returning defeats
   it. Each final candidate is then checked against the catalogue: no unexpected return, restore edge
   or uncovered transfer may escape it.
4. **Anchors** are instruction boundaries carried as source-to-machine provenance in every mode,
   including `none`, without turning on observer-only lowering choices. For `while (true)` the
   anchor is body entry. A missing, conflicting or unexplained duplicate anchor gives unknown.
5. **Complete-cover gate.** A partial cover never authorises selection: startup into the steady
   state, every loop route (inner finite loops included), returning call summaries, polls and
   IRQ/NMI routes must all be covered, or the program keeps the legacy unknown path. The gate runs
   before cycle-based selection in both `balanced` and `speed` (the `speed` comparator can otherwise
   decide on a known path before it sees an unknown one). Distinct source routes stay separate
   regions, never merged into one range. (Clarified 2026-12-19: where one range does cover several routes, `balanced` compares it
   only by separation, the candidate's maximum at most the baseline's minimum; equal or endpoint-dominant ranges are never a
   tie or a win.)
6. **Evidence:** one cycle entry per region from the same catalogue, with source sites; equal
   region-id sets across a decision's candidates.

Expected frozen movement (to be confirmed by a prototype, then approved by the user as exact values):
`test/rd05/vic-sprite-cost-selection.spec.test.ts:252–254` and `test/rd06/qp15.spec.test.ts:117–122`
only if their unknown actually disappears; returning-program tests (`rd08/entry-path-cycles`,
`rd08/inactive-startup-selection`) and the comparator specs stay unchanged; plus any `balanced`/
`speed` output pins of non-returning programs whose winner changes.

## Integration Points

`services.ts` selection loop; `size-selection.ts` recipe construction and `closeSizeCandidate`;
`machine/optimization-cost.ts`; `services/evidence.ts`; `machine/optimization-cleanup.ts`.

## Error Handling

Per AR-8: refusal → choice off; anything else → existing terminal diagnostic.

## Testing Requirements

ST-1..ST-6 (`07-testing-strategy.md`). Machine-code and SFA audits; target-platform audit for IRQ/NMI
regions.
