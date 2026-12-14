# T-333: Emit the specified checked bounds stop

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-333
> **Progress**: 3/3 tasks (100%)
> **Baseline**: `210bf59c`

## Contract

Specification 4.0 [Chapter 08, AR-8](../../../../../spec/08-arrays-strings.md#ar-8--bounds-checking)
requires failed checked array accesses to stop before the access. The C64
stop is four bytes: a two-cycle `SEI` executed on entry, followed by an
absolute `JMP` to the JMP itself, at three cycles per trip. It is
source-labelled, nonreturning, and needs no RAM, zero page or stack storage.
NMI and external hardware remain under the existing profile contract.

The baseline jump targets `SEI`, so it repeats in five cycles. Keep the
existing failure target at `SEI`; give the next instruction its own block
and make it target itself. Keep both blocks adjacent and both removable
when the borrowed-fill proof eliminates the last checked access. This
preserves the valid path, the source label, the four-byte size, and the
existing no-storage result. The failed access needs no change to the source
language or options. C and Rust similarly distinguish ordinary indexed
access from the selected safety policy; their trap mechanisms do not
supersede the exact C64 contract.

The division-by-zero stop is emitted separately. It has the same repeated
`SEI` issue against Appendix C64 §9.4; T-335 owns that separate repair.

## Tasks

- [x] Author the independent linked-byte and serial VICE oracle and record a meaningful failing baseline.
- [x] Emit the separate entry and self-jump, keep the borrowed-fill proof correct, and verify in-bounds and rejected accesses.
- [x] Reconcile the legacy oracle under exact approval and complete reviews and the affected gate.

The legacy [`input-index-bounds.spec.test.ts`](../../../../../test/rd05/input-index-bounds.spec.test.ts)
required the encoded jump to target `SEI` and expected a repeated stop at
the entry PC. Both directly conflict with AR-8. The user expressly approved
only the JMP operand change to `SEI address + 1` and the VICE change to
observe entry at `SEI` followed by two stops at the JMP. The first
breakpoint stays armed to reject a return to `SEI`. All source, access,
input, guard, stack, IRQ-mask, valid-index, and profile assertions remain
in force.

The original legacy file (SHA-256
`4514c3f9f649253235aae9fb5cab99a5f725134a499ac4a3ded3981f359afedf`)
passes the directed runtime ordinal 8 fixture on the baseline. On the fixed
candidate the same command failed its byte-pattern lookup before launching
VICE, until the approved amendment.

On the baseline, the new linked test reads `78 4C FD 09` at `$09FD`: the
jump goes back to `SEI`. VICE also returns to `$09FD` instead of `$09FE`
for both indices `-1` and `8`. The valid index `7` writes only the last
array element and returns. ACME independently assembles the requested
four-byte pattern at `$3000` as `78 4C 01 30`.

On the PAL/8580 KERNAL PRG profile, the candidate links `78 4C FE 09` at
the same `$09FD` source-labelled entry. Both invalid indices reach `$09FD`
once, then repeat at `$09FE` with the IRQ mask set and the stack unchanged.
Neither reaches the indexed access or returns to the caller. The new suite
passes all four cases, and all four borrowed-fill fallback VICE cases pass,
including the stop before the 301st write.

The same source links the exact four-byte stop in all four optimization
modes. `none` and `balanced` link `78 4C FE 09` at `$09FD`. `speed` and
`size` link `78 4C 00 0A` at `$09FF`: the fallthrough crosses the page,
but the absolute jump targets its own opcode at `$0A00` and still takes
three nominal cycles.

Build and typecheck pass, as do 31 directed compiler tests, 35 linked
integration checks of the borrowed-fill and proved-index paths, and the
strict TypeScript check of the new oracle. The correctness, machine-code,
and C64 platform reviews found no implementation defect. The follow-up
correctness review cleared the two approved legacy assertions and confirmed
that the other checks are unchanged.

The first affected run failed 25 implementation tests in three files.
The size optimizer's proof checks treated the terminal JMP as a stepping
stone and required `SEI` and the back edge to share one block. The fix
shares an exact stop-shape check: it authenticates adjacent SEI and JMP
blocks, recognizes only the proved back edge as a terminal destination,
and omits the stop from a comparison only when both blocks disappear.
The unchanged checked-division shape still counts where a proof only
needs a non-returning stop. All 50 tests in the three failing files
passed after this correction. The follow-up review found that a placed
jump redirected to a normal return could still pass edge normalization.
The layout check now authenticates the symbolic and placed stop separately.
It also requires the canonical stop labels so unrelated loops cannot gain
that exception. The two new negative cases failed before their fixes.
All 68 tests across the six focused compiler files passed after the fixes,
including five checks in
[`bounds-stop.impl.test.ts`](../../../../../packages/compiler/src/machine/bounds-stop.impl.test.ts)
and a placed-only jump mutation in
[`size-observer-bounds-stop.impl.test.ts`](../../../../../packages/compiler/src/services/size-observer-bounds-stop.impl.test.ts).
The correctness and machine-code follow-up reviews cleared both changes.

**Task verify:** `yarn typecheck` and `yarn test:changed --include test/rd04/checked-bounds-stop-vice.spec.test.ts --include test/rd05/input-index-bounds.spec.test.ts --include test/rd08/proved-index-bounds.spec.test.ts --include test/rd08/proved-index-bounds-vice.spec.test.ts --include test/rd04/borrowed-fill-loop.spec.test.ts --include test/rd04/borrowed-fill-loop-fallback-vice.spec.test.ts`.

Also include the checked linked controls for status-save windows, repeated
source reads, wrapper calls, returned bytes, stable classifiers, repeated
private-home reads, runtime shifts, return boundary delivery, repeated
element accesses, typed-capture comparisons, and Boing Ball production
hashes. The final affected run passed build and typecheck, 2,886 compiler
tests (two skipped), all 572 linked tests, and all 78 tests in the four serial
VICE files: 3,536 passed in total. The VICE tier included 67 real emulator
cases, including the borrowed-fill store boundary, signed checked reads
across the four cooperative PRG profiles, and proved and unproved indices
in `balanced` and `size`. All five Boing Ball builds matched their existing
exact PRG hashes, including the checked `size` build.

Authority: frozen Specification 4.0, Chapter 08 AR-8 and Appendix C64 §9.4;
qualified expert 2.0.4 at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`;
`references/mos-6502-family.md`, `MOS-PGM-1976` for NMOS 6510 instruction costs
and `MOS-HW-1976` for interrupt behavior. ACME 0.97 proves the linked form.
VICE 3.10 proves the bounded runtime observations. The stop uses four code
bytes and no added RAM, zero page, or stack storage. The separately counted
two-cycle entry and three-cycle loop are nominal CPU costs.
Runtime status: `VICE-verified / hardware-unverified`.
