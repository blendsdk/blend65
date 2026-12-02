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

On `5e98f87b`, one separate PAL/6581 VICE 3.10 probe executed
`bcd_sub(value, byte(0))` on all 256 runtime byte patterns. Its assembled
sequence included `SED`, owned `SEC`, `SBC` and `CLD`; the monitor observed
256 stores and every result matched its input, including invalid decimal
nibbles. That proves the selected emulator behavior. Before using it for
placement, establish how the proof is tied to the selected CPU and keep the
arithmetic and processor effects in the generated program.

## Second bounded repair: byte decimal subtraction by zero

The independent design review found that the existing typed sprite-pointer
consumer can recognize this direct byte operation. Pass the CPU identity
already selected by the build service into the placement walk. For `nmos6510`,
a one-byte decimal subtraction whose right operand is the constant zero
publishes its left byte: with carry set on entry, neither digit subtraction
borrows, so neither needs a decimal correction. The all-byte VICE probe also
checks the invalid runtime digit cases. With no selected CPU identity, this
proof is unavailable.

This is a placement inference for argument 1 of `c64.vic.setSpritePointer`.
Keep the generated `SED`, owned `SEC`, `SBC`, `CLD` and the existing pointer
write. [Specification 4.0 §12.2.5](../../../../../spec/12-intrinsics.md#25-packed-bcd-arithmetic)
requires the selected core's byte behavior and does not permit general decimal
algebra on unproved digits. Keep word arithmetic, addition, nonzero subtraction,
wrappers after the subtraction, ordinary RAM, and crossed-path fallback outside
the new inference.

The independently authored artifact and serial VICE tests derive from the
language, 6510 and VIC contracts. Run them on `5e98f87b` before implementation,
then verify the same bytes with the closest existing visibility cases.
Expert authority: `2.0.4` at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`mos-6502-family.md#decimal-behavior` (`MOS-PGM-1976`, `WDC-65C02S-2022`) and
`c64-memory-and-runtime.md#vic-view-and-placement` (`CBM-C64-PRG-1982`,
`VIC-BAUER-2024`).

The exact final oracles were authored independently without implementation
access. On `5e98f87b`, the artifact test passed both the plain-pointer and
ordinary-RAM controls. Decimal code retained its owned instructions but failed
the character-ROM exclusion check at `$1400`. In serial VICE 3.10, the plain
sprite displayed both expected rows; the decimal sprite failed both pixel
checks (rows 4 and 11) after passing the pointer, write-order and D-clear
checks. An earlier VICE trial sampled one line below the patterns and did not
count as RED. The fixture corrected that coordinate before production edits.

The final oracle SHA-256 values are
`a67c0d7be62f5c94b32307cae82f0bc9c37784e32f26acaf966655a615fb96b7` (artifact)
and `7b3cc42a8accb76539c30f735791da3e476960118c9a50ab655dc41b0b66bda0`
(VICE). Both directed runs used `yarn vitest run --reporter=verbose` with
their respective integration and VICE configurations.

The final minimal PAL/6581 image places the buffer at `$2000` in every mode
(`none`, `balanced`, `speed`, `size`). All four generated the same 645-byte
PRG, SHA-256 `fcee582ecaf7ec9ef6f0ae220d2a3b7510f73ed24871be5606d6ddd6336eaabb`.
The minimal plain and nonzero-subtraction controls are byte-identical to their
baseline artifacts. The decimal repair changes the immediate selector from
`$50` to `$80` and leaves `SED; SEC; SBC #$00; CLD`, the store/reload and the
typed pointer store in place. The repaired and broken decimal artifacts have
the same 24-byte `main`, 643 executable CPU-view bytes, 645 PRG bytes, and
3,157 resident bytes; zero-page 0, generated stack 1 and scratch 0.
Separate `none`-mode builds on the four cooperative PAL/NTSC and 6581/8580
profiles also placed the buffer at `$2000` and retained the decimal sequence.
The exact assembled publication at `$0958` is
`a9 80 f8 38 e9 00 d8 8d e4 13 ad e4 13 8d f8 07`.
The repaired and baseline routines each take 31 nominal CPU cycles through
the terminal `JMP`. Expert publication retaining the same owned decimal region
can skip the private store/reload, saving six routine bytes, eight nominal
cycles and one byte of value storage. The placement fix does not claim parity.

The affected `yarn test:changed` run passed build, 1,629 semantic/service cases
(two skipped), 223 integration cases and all four selected serial VICE cases.
Both decimal cases and both XOR cases ran without skips. The decimal sprite
rendered the two expected rows, published the assembled pointer once between
the two enable-register writes, and had D clear before `startup.restore`.
`yarn typecheck` passed and both new oracle hashes matched RED.
The bounded result is VICE-verified / hardware-unverified.

## Following cases checked on `5e98f87b`

| Case | Current evidence |
| --- | --- |
| [#201](https://github.com/blendsdk/blend65/issues/201), charset displacement | With `let charset: byte[2][2048]`, `vicCharsetSelect(&charset[1]) - 2` selects the intended first slot at `$1800`, where the VIC sees character ROM. The directly addressed `vicCharsetSelect(&charset[0])` selects visible RAM at `$2000`. In a separate PAL/6581 VICE 3.10 probe, both programs wrote `$A9` into all eight rows of the first custom glyph and then published the field once to `$D018` with screen bits `$10`. The direct case rendered `10101001` on both checked rows; the displaced case rendered `00111100` and `00000000`. This confirms wrong display for a displaced run within the same object. |
| [#205](https://github.com/blendsdk/blend65/issues/205), field used as a numeric address | In all four modes, public `peek(word(c64.vic.vicCharsetSelect(&charset)))` and the matching `poke` stage the encoded field `$08` with high byte `$00` and use the resulting address `$0008`. They do not address the charset at `$2000`. This is a bounded artifact control, not a proof that every transform-label route is unreachable. |
| [#164](https://github.com/blendsdk/blend65/issues/164), private local callable and computed write | A public two-candidate local function-pointer program accepts both a disjoint constant `pokew` and `pokew(peekw($C010), 0)`. In the latter artifact the callable lives at `$0B09–$0B0A`, the write uses the address loaded from `$C010–$C011`, and dispatch is still `jmp ($0B09)`. This shows a surviving path where the runtime write can cover the callable. It does not settle the runtime-address contract or the dual-domain and interrupt cases. |

### Next bounded repair: a displaced charset run

The independent design review narrowed #201 to a constant step that selects a
complete slot in the same automatically placed module array and reaches a
known byte write to `$D018`. A constant OR is transparent only if it leaves
charset bits 1–3 alone. Retain the original validated run as well as the
selected run. The existing layout already takes more than one run: a public
control naming both slots puts the array at `$2000` and still emits charset
field `$08` for the displaced first slot.

The [C64 field encoding](../../../../../spec/appendix-c64.md#72-charpad-ctm)
derives an ordinary byte from an aligned, visible address. Preserve that byte
arithmetic and MMIO order; for example, adding two to `$0E` also affects the
screen bits, so a general addition cannot be treated as an address adjustment.
The single-slot issue forms select data outside that object; screen, bitmap,
fixed-address arithmetic, and indirect consumers have distinct contracts.
Avoid a whole-object visibility demand, which would reject legal unused
storage. The bounded proof can use the existing placement path.
