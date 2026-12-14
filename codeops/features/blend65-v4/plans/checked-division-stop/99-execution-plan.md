# T-335: Emit the specified checked division stop

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-335
> **Progress**: 3/3 tasks (100%)
> **Baseline**: `a4f2dcc5`

## Contract

[Chapter 04](../../../../../spec/04-expressions-operators.md#33-division-and-modulo)
and [C64 Appendix §9.4](../../../../../spec/appendix-c64.md#94-optional-safety-stop) require checked
division and remainder by zero to enter a labelled stop after evaluating
both operands once in order and before executing the divider. The stop
uses four code bytes: a two-cycle `SEI` followed by an absolute `JMP` to
itself, at three cycles per turn. The stop adds no writable storage or stack
use. NMI and external hardware follow the existing profile contract.

Reuse the two-block stop emitter and shape proof from checked bounds.
Preserve the division stop's entry label and source span, operand staging,
zero comparison, proof of nonzero divisors, and normal continuation.
Layout must verify both stop blocks independently of alias normalization.
As with Rust's checked integer division, failure belongs ahead of arithmetic.
The exact C64 sequence and the independent default-off option are Blend65's
contract; C's undefined result for division by zero does not apply.

## Tasks

- [x] Check the two approved oracle amendments and independently verify the old linked and runtime result.
- [x] Use the shared stop shape for division and remainder and verify the checked, successful, and unchecked paths.
- [x] Complete review, affected compiler and linked tests, and serial VICE verification.

The user approved only the linked JMP operand and repeated PC changes in
`test/rd04/scalars-arithmetic-runtime.spec.test.ts` and
`test/rd04/oracle-integrity.spec.test.ts`, including the matching synthetic
good sample. Both keep the initial `SEI` checkpoint. Arithmetic results,
operand order and effects, untouched result storage, IRQ and mutation
checks retain their original expectations.

On `a4f2dcc5`, the two amended old-loop witnesses fail at their
four-byte checks. The other 34 cases pass, including successful checked
division and unchecked division and remainder by zero. An independent
PAL/8580 byte-quotient build links `78 4C 81 09` at `$0981`, with the JMP
returning to SEI. The two original
oracle SHA-256 values were `1d59c8b7bd5f80ccea5f5d8135eb1204f7c3cce995ea62300e1b346cbcc06966`
and `7d99522b964914009fd4288c599d81cd819f658f79c56c7ff64d6f10b273cc4c`,
respectively.

The independent word-remainder witness rejects the baseline's
`78 4C C9 09` at `$09C9`; VICE returns to `$09C9` instead of looping
at `$09CA`. Its `$0100` control reaches the divider and returns `$0034`
for `$1234 % $0100`. Both operands are read once in order.

The candidate's byte-quotient stop links as `78 4C 82 09` at `$0981`
in `none` and `balanced`, and `78 4C 85 09` at `$0984` in `speed` and
`size`. The unchecked control has no division stop label. The shared
matcher and layout binding passed all 46 directed compiler tests,
including the test that redirects only the placed JMP back to normal
execution and requires rejection.

The candidate passes the independent word-remainder witness in both
serial VICE runs: `$0000` never enters the divider, writes the result, or
returns; `$0100` reaches the divider and returns `$0034`. The four linked
bytes at `$09C9` are `78 4C CA 09`. The stop repeats at `$09CA` with the
IRQ mask set, the stack pointer unchanged, and the live caller return
address intact. The linked opcodes prove the stop
itself makes no stack writes. The test does not require the rest of the
stack page to be unchanged by a returning interrupt.

The correctness review confirmed the exact two-file oracle authority.
The follow-up uses the same label components to form and recognize the
division stop. The machine-code review found that a malformed jump could
pass if both symbolic and placed layouts agreed on jumping back to SEI.
Both kinds of stop reproduced that failure before the fix. The binder now
requires every named safety stop to have the exact two-block shape in
both layouts before it normalizes edges. The previous check for a
placed-only jump redirected to a normal return still runs.

All 46 focused tests passed after the layout fix. Correctness, machine-code,
and C64 platform follow-ups cleared the label, layout, and test changes.

**Task verify:** `yarn typecheck` and `yarn test:changed --include test/rd04/checked-division-stop-vice.spec.test.ts --include test/rd04/scalars-arithmetic-runtime.spec.test.ts --include test/rd04/scalars-arithmetic-warnings.spec.test.ts --include test/rd04/oracle-integrity.spec.test.ts --include test/rd04/checked-bounds-stop-vice.spec.test.ts --include test/rd04/borrowed-fill-loop-fallback-vice.spec.test.ts --include test/rd05/input-index-bounds.spec.test.ts --include test/rd08/proved-index-bounds.spec.test.ts --include test/rd08/proved-index-bounds-vice.spec.test.ts`.

The final affected run passed build, typecheck, 2,888 compiler tests
(two skipped), all 36 linked tests, and all 115 tests across seven serial
VICE files: 3,039 passed total. The VICE files included 77 actual emulator
runs. Both approved legacy suites passed, including CINV restoration and
unchecked zero division and remainder. The bounds suite still stops
before the 301st write, and the optimized and unoptimized bounds controls
pass. Runtime status: `VICE-verified / hardware-unverified`.

Authority: frozen Specification 4.0, expert 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `MOS-PGM-1976` for NMOS
6510 instruction costs and `MOS-HW-1976` for interrupt behavior. Run ACME
0.97 and serial VICE 3.10; treat linked cycles and emulator behavior as
separate evidence.
