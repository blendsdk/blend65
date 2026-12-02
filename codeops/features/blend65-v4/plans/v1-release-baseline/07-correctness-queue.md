# Compiler correctness queue for v1.0

Baseline: `12a71527` on `feature/v4-rebuild`. The compiler and existing oracles
match the complete, green compiler checkpoint at `92d52603`. Treat this queue as
an ordered set of bounded reproductions, not confirmation of every report.

## Current public-build recheck

All four cases used the reported ordinary 2,400-byte padding and 64-byte buffer,
the PAL/6581 cooperative PRG profile, `none`, and the final address reported in
public debug evidence. All built; each reported the same `W10141`, `W10143`,
`W10141` advisories. Neither defect has a diagnostic that distinguishes it from
the controls.

| Case | Buffer location | Disposition |
| --- | --- | --- |
| [#195](https://github.com/blendsdk/blend65/issues/195): publish to raw `$07F8` | `$2000` | The reported placement failure does not reproduce. `a316a1fe` added [the raw-pointer destination test](../../../../../packages/compiler/src/semantic/block-index-consumers.ts#L468). The wider conservative fallback is separate from this report's witness. |
| Ordinary raw `$C000` store | `$1400` | Correct contrast; the VIC does not use this as a sprite pointer in the tested setup. |
| [#198](https://github.com/blendsdk/blend65/issues/198): publish after XOR by `1` twice | `$1400` | Reproduced: the selector is restored, but the buffer occupies the VIC character-ROM window. |
| Plain typed sprite-pointer publication | `$2000` | Passing public layout control with no source placement. |

This recheck proves reported placement only. The first correctness fix requires
a discriminating sprite-pixel observation in VICE before the issue witness is
considered verified.

## Order of the remaining checks

| Order | Work | Evidence and consequence |
| --- | --- | --- |
| 1 | Restore direct selector provenance in [#198](https://github.com/blendsdk/blend65/issues/198). | Double XOR is verified wrong on HEAD. Compare with plain typed and non-consumer controls; require unchanged expected bytes and real VIC fetch evidence at the selected sprite block. The same issue separately reports a decimal identity. Reproduce that form under its own language and flag contract before declaring all of #198 addressed. |
| 2 | Reproduce potential silent failures in [#201](https://github.com/blendsdk/blend65/issues/201), [#205](https://github.com/blendsdk/blend65/issues/205), and the still-open [#164](https://github.com/blendsdk/blend65/issues/164) routes. | A transformed field choosing a different region, a field being mistaken for an address, and surviving callable-storage overlap are separate contracts. Prior #164 repairs cover the bounded module and local cases; do not repeat or undo them. Start from legal public sources and prioritize any current wrong execution that survives. |
| 3 | Reproduce legal-source refusals in [#188](https://github.com/blendsdk/blend65/issues/188), [#193](https://github.com/blendsdk/blend65/issues/193), [#194](https://github.com/blendsdk/blend65/issues/194), [#199](https://github.com/blendsdk/blend65/issues/199), and [#202](https://github.com/blendsdk/blend65/issues/202). | Group false demands and layout search only where the repros prove the same cause. Two #188 routes already have qualified fixes. |
| 4 | Recheck any remaining test-only failures affecting the release gate. | [#169](https://github.com/blendsdk/blend65/issues/169) and [#191](https://github.com/blendsdk/blend65/issues/191) report intermittent VICE fixture behavior. The exact approved #191 fixture correction passed all 16 historical directed cases and the pre-selector full checkpoint. Do not recast these reports as compiler defects without new evidence. |

The public `bug` label inventory returned 12 open issues on one page. The queue
includes all 12 and preserves broader tracked compiler risks, including the
[missing VIC-fetch observation](../followed-argument-visibility/99-execution-plan.md#disclosures).
This is a routing inventory, not release readiness and not issue-closure
authority. Parity and profitability work wait for the correctness gate.

## First bounded repair: two matching byte XOR operations

The [language operators](../../../../../spec/04-expressions-operators.md#bitwise-operators)
make XOR same-width integer arithmetic. An expert expects a byte XOR'ed twice by
the same constant to be the original byte, independent of which operand holds
the constant. The same identity is familiar in C; it does not depend on a C
integer-promotion rule. The current placement walk already has the definitions
of each operand. Recognize the restoring pair when looking at its second
operation, and continue the existing visibility proof from the restored value.
Do not rewrite the emitted computation or assign visibility to a single XOR,
a different mask, or an ordinary raw store. Preserve existing behavior for
unproved paths and explicit placement. This bounded repair does not require
extending the meaning of selector state or introducing another walk.

Production scope: `packages/compiler/src/semantic/block-index-consumers.ts` and,
if needed, its existing `block-index-values.ts` helper. Author the new artifact
and VICE oracles independently. Run the exact oracle on `12a71527` before
implementation; a passing pure typed control and a correctly rendered sprite
are required to rule out fixture errors. After the repair, run the new artifact
and serialized pixel tests, the closest existing visibility controls, and
typecheck. Treat exact placement and observed output as independent evidence.
Apply semantics, machine-output, and C64 platform review; add function-storage
review if the scope changes. Use focused verification for this bounded proof
change. The decimal identity is a separate check, not an implied fix.
