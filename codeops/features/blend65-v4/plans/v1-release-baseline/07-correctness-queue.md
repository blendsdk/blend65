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
| 1 | Restore direct selector provenance in [#198](https://github.com/blendsdk/blend65/issues/198). | Double XOR is verified wrong on the baseline. Compare with plain typed and non-consumer controls and observe real VIC sprite fetch. The inherited whole-object refusal through a helper and the reported decimal identity are separate correctness cases, not covered by the direct repair. |
| 2 | Reproduce potential silent failures in [#201](https://github.com/blendsdk/blend65/issues/201), [#205](https://github.com/blendsdk/blend65/issues/205), and the still-open [#164](https://github.com/blendsdk/blend65/issues/164) routes. | A transformed field choosing a different region, a field being mistaken for an address, and surviving callable-storage overlap are separate contracts. Prior #164 repairs cover the bounded module and local cases; do not repeat or undo them. Start from legal public sources and prioritize any current wrong execution that survives. |
| 3 | Reproduce legal-source refusals in [#188](https://github.com/blendsdk/blend65/issues/188), [#193](https://github.com/blendsdk/blend65/issues/193), [#194](https://github.com/blendsdk/blend65/issues/194), [#199](https://github.com/blendsdk/blend65/issues/199), and [#202](https://github.com/blendsdk/blend65/issues/202). | Group false demands and layout search only where the repros prove the same cause. Two #188 routes already have qualified fixes. |
| 4 | Recheck any remaining test-only failures affecting the release gate. | [#169](https://github.com/blendsdk/blend65/issues/169) and [#191](https://github.com/blendsdk/blend65/issues/191) report intermittent VICE fixture behavior. The exact approved #191 fixture correction passed all 16 historical directed cases and the pre-selector full checkpoint. Do not recast these reports as compiler defects without new evidence. |

The public `bug` label inventory returned 12 open issues on one page. The queue
includes all 12 and preserves broader tracked compiler risks, including the
[missing VIC-fetch observation](../followed-argument-visibility/99-execution-plan.md#disclosures).
This is a routing inventory, not release readiness and not issue-closure
authority. Parity and profitability work wait for the correctness gate.

## First bounded repair: two matching byte XOR operations

The [language operators](../../../../../spec/04-expressions-operators.md#4-bitwise-operators)
make XOR same-width integer arithmetic. An expert expects a byte XOR'ed twice by
the same constant to be the original byte, independent of which operand holds
the constant. The same identity is familiar in C; it does not depend on a C
integer-promotion rule. The current placement walk already has the definitions
of each operand. Recognize the restoring pair only at the consuming typed
sprite-pointer operand, and apply the existing placement constraint there.
The first candidate continued the general walk from the restored value; review
reproduced a new false refusal on a subsequent ordinary RAM store. The narrowed
repair introduces no general propagation edge.
Do not rewrite the emitted computation or assign visibility to a single XOR,
a different mask, or an ordinary raw store. Preserve existing behavior for
unproved paths and explicit placement. This bounded repair does not require
extending the meaning of selector state or introducing another walk.

Production scope: `packages/compiler/src/semantic/block-index-consumers.ts` and,
if needed, its existing `block-index-values.ts` helper. Author the new artifact
and VICE oracles independently. Run the exact oracle on `e4a0a831` before
implementation; a passing pure typed control and a correctly rendered sprite
are required to rule out fixture errors. After the repair, run the new artifact
and serialized pixel tests, the closest existing visibility controls, and
typecheck. Treat exact placement and observed output as independent evidence.
Apply semantics, machine-output, and C64 platform review; add function-storage
review if the scope changes. Use focused verification for this bounded proof
change. The decimal identity is a separate check, not an implied fix.

### Baseline evidence

The final independent test bytes ran before implementation. Each of the artifact
and VICE files had exactly one passing plain-selector control and one failing
restored-selector case. The artifact test found the buffer at `$1400`. VICE 3.10
showed the wrong pixels on both checked sprite rows even though the program
wrote the pointer once and it named the assembled buffer. The fixture therefore
distinguishes actual sprite fetch behavior from a correct CPU-visible pointer.

The oracle SHA-256 values were
`554ff69dec0192e35b1321c4a57270f44c238d2115cbc1443d9fe6966ce393d6`
and `6fd4187f1d0a73ee9d27cb8a4db410cbdc0918c03bff3dc785161003b3655cf2`.
The VICE fixture uses `src/game.blend::Game.main` and the selected profile's
startup restoration checkpoint; an earlier unqualified entry lookup failed
setup and is not part of the baseline evidence.

### Directed verification of the narrowed repair

The final PAL/6581 buffer is at `$2000` in all four modes. Each minimal public
build emits the same 644-byte PRG with SHA-256
`3ce41b8278ee9f56d7aa2f968a97d7518bbe7891e0421e4eee4f7eb7b6fba3cb`.
The 9,000-byte ordinary-RAM control builds. On the first candidate that new
control failed with E10273, while the two original artifact cases passed. The
final artifact oracle hash is
`96a4d9c1a8a07c180c6fbc95e7d2fee969dd3ca3cb48be0195702fdb686b0cbe`.
The independent VICE oracle is unchanged.

`yarn test:changed --include test/rd04/block-index-crossing-visibility.spec.test.ts
--include test/rd04/block-index-fetched-extent.spec.test.ts
--include test/rd04/block-index-vic-visibility.spec.test.ts` passed build, 545
semantic cases, 220 integration cases and two actual serialized VICE cases;
`yarn typecheck` passed. The VICE result covers both checked sprite rows and
one pointer write before `startup.restore`, not post-return state or physical
hardware. No full suite was run.

The direct repair makes placement correct; it does not fold the XOR computation.
The minimal witness's main is 21 bytes versus 13 for equivalent plain
publication, with 10 additional nominal instruction cycles. Complete PRG is
644 versus 634 bytes (including two extra fill bytes), resident RAM is 3,156
versus 3,145, with zero-page 0, generated stack 1 and scratch 0 in both. The
extra EOR and private store/reload are optimization debt for after correctness.

The two remaining #198 cases were rechecked through the final public compiler.
`bcd_sub(lo(&buffer / 64), byte(0))` still leaves the 64-byte buffer at `$1400`.
The restored-byte helper still fails E10273 on a 9,000-byte sheet, while plain
helper publication builds and places the buffer at `$0A80`. These are open
cases with their own contracts. The decimal case must respect Specification
4.0's exact selected-CPU rule for invalid runtime BCD digits, rather than
assuming valid decimal inputs.
