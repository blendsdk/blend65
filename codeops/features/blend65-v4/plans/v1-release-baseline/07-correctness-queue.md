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
| 4 | Recheck any remaining test-only failures affecting the release gate. | [#169](https://github.com/blendsdk/blend65/issues/169) and [#191](https://github.com/blendsdk/blend65/issues/191) report intermittent VICE fixture behavior. The exact approved #191 fixture correction passed the pre-selector full checkpoint. The isolated #169 file passed all 16 cases during the #188 review, including the reported PAL/6581 case. Intermittency in the full tier remains unverified. |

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

The independently authored artifact and VICE oracles ran before implementation
on `9065d86e`. The direct and forward artifact controls passed. The backward
step failed only the character-ROM exclusion check at `$1800`. The paired
direct VICE case drew both expected glyph rows. The backward case wrote the
expected field once, selected the same logical first slot, then failed the
rendered pixel check. The earlier probe also observed the second wrong row.
Exact oracle SHA-256:
`6eb1d9420179dd6b6a8b97a041f9d9db1ae89d67c756f0cfd2ffe4909f3ec27f` (artifact)
and `635a29970d9acce44bb81bb261325b396f8da9a1c0e3c43797ee15ce2960b789` (VICE).

The bounded candidate places the first and second slots at `$2000` and
`$2800`. In all four modes the minimal PAL/6581 project emits the same
634-byte PRG, SHA-256
`ebd6c4388293c7e9f202820ae66ec6c5816006469c696c481745580222cb3ef2`.
The original write still evaluates the OR and writes `$D018` once. The
immediate changes from `$06` to `$08`; the screen part remains `$10`.
Ordinary `$C000`, an OR that touches the charset field, an outside-object
selection, a fixed base, and `pokew($D018, ...)` all produce byte-identical
control artifacts relative to `9065d86e`.

The affected checkpoint passed build, 545 compiler semantic cases, 21
existing VIC-field cases, 199 integration cases, and both actual serial VICE
glyph cases. Typecheck passed, and both oracle hashes matched RED. The
displaced case now renders both expected rows and keeps one `$D018` store
with screen `$0400` and bank 0 before `startup.restore`.

The initial candidate was blocked despite those passes. Public baseline and candidate
probes confirmed two field-wrap cases, a bitmap-mode use and a feasible
forward layout that now fail E10273. See the [findings](05-findings.md#displaced-charset-field-201)
and the [scope and oracle ruling](00-ambiguity-register.md).

### Approved one-slot text-mode correction

The user approved the narrower backward step and only one line of change to
the artifact fixture: write standard text mode to `$D011` before publication.
The amended public inputs on the exact `9065d86e` alignment implementation
still place the backward witness at `$1800`; the direct and forward controls
place at `$2000`. The five independent legal controls all build on that
baseline and fail E10273 on the initial broad candidate.

The local mode proof also needs the selected machine's original I/O mapping
and bank 0. Three independent mapping controls and one signed-address bitmap
control all failed E10273 on the first narrow candidate. The final candidate
requires the known 6510, declines if the program can remap CPU/VIC access or
enter asynchronous or external code, and uses the unsigned 16-bit effective
address when checking raw writes. Only the added placement demand is gated;
the original addressed slot still has its ordinary declared guarantee.

Final oracle SHA-256 values:

| Oracle | SHA-256 |
| --- | --- |
| Amended artifact | `9811b32606acf201f3f0d434c6395b633192c5d6ce5644d372ae12d0a871d360` |
| Legal build controls | `b979d0b3fcb4b6cef648edeb9ad2ff7ec59f8bc1a810f0c30d4f858f76ad2304` |
| I/O mapping controls | `0e983cb163c503bfb6c385d88114e914aa0d6e38447b9655ed9c77a925925060` |
| Unchanged VICE | `635a29970d9acce44bb81bb261325b396f8da9a1c0e3c43797ee15ce2960b789` |

With the explicit text-mode write, the minimal PAL/6581 case places slots
at `$2000` and `$2800` in every mode. All four PRGs are 639 bytes and share
SHA-256 `d60d26dec2335e881c0a8ce68c189f3ab3dfcc6c0ba1ad5f10b5c2bcb7103fed`.
The change from `$06` to `$08` keeps the standard text write, OR and exact
pointer store. The baseline and final backward routines are each 15 bytes
and take 17 nominal CPU cycles through the jump to restoration; each artifact
has 634 executable bytes and 4,782 resident bytes (zero-page 0, generated
stack 1, scratch 0). The equivalent plain-field program has a 13-byte,
15-cycle routine, 632 executable bytes, 636 packaged bytes and 4,779 resident
bytes. These costs do not establish expert parity.

The direct, stock-mode-only, driven-bank and signed-address bitmap control
artifacts are byte-identical to their separate `9065d86e` builds. The
stock-mode-only backward witness still places at `$1800`; the forward
placement and layout search case are also open.

The mapping correction's affected run passed build, 545 compiler semantic cases, 21 existing
VIC-field cases, 208 integration cases and both serial VICE cases. All nine
legal-source controls built and all four oracle hashes matched their frozen
inputs. `yarn typecheck` passed. In VICE, the backward and direct forms both
drew the two specified rows from their own first charset, with one `$D018`
write and the same screen field. This is VICE-verified / hardware-unverified.

Two later review probes covered unchecked typed stores and exact conversion
widths. The former can clobber VIC mode; the latter can prove a raw word write
stays clear of CPU ports. The independently authored
`test/rd04/vic-charset-memory-effects.spec.test.ts` failed both checks before
the correction. The code now reuses the existing literal, guarded ordinal
and place-containment queries for these boundaries.

The exact final routine at `$0953` is
`a9 1b 8d 11 d0 a9 08 09 10 8d 18 d0 4c 65 09`,
with the resolved restore label at `$0965`. The four final PRG hashes
reconcile with the measured text-mode images above. The independent
correctness and platform reviews cleared the new proof boundaries.
The final checkpoint passed build, typecheck, 545 compiler semantic tests,
21 existing VIC-field tests, all 14 affected artifact tests and both actual
serial VICE cases. All five oracle hashes matched their frozen inputs.

## Follow-up observations on `126d2142`

| Case | Exact result | Disposition |
| --- | --- | --- |
| [#205](https://github.com/blendsdk/blend65/issues/205): field used as a numeric address | PAL/6581 `none` read `$4A` from `$0008`, then wrote `$5A` back through the `word` converted field; the source charset byte at `$2000` stayed `$37`. VICE observed the three expected stores in order. The earlier public artifacts agree in all four modes. | No reproduced public wrong code in the tested path. The transform-label branch of `staticAddressForm` is unreachable from the two current raw-memory call sites, which require a `static-address` or `symbol-address`. The internal validator still admits a label in memory modes, so the structural guard remains separate. |
| [#164](https://github.com/blendsdk/blend65/issues/164): runtime write over a private callable | The same artifact on PAL/6581 VICE 3.10 returned `37` with disjoint `$C100` and left the selected `$09AF` in home `$0B09–$0B0A`. With the supplied input naming that home, the monitor observed two additional stores and `$0000` at the emitted `JMP ($0B09)` boundary. The corrupted jump was not executed. | The unsupported target proof is real. A blanket runtime-address refusal would also reject the disjoint run. Keep both inputs as evidence for the policy and lowering decision; do not extend the earlier bounded risk acceptance to npm v1.0. |
| [#164](https://github.com/blendsdk/blend65/issues/164): constant overlap in a helper used by main and IRQ | With disjoint `$C100`, PAL/6581 `none` emits main-context dispatch through `$0B65–$0B66` and an IRQ variant comparing callable bytes at `$0B67–$0B68`. Changing only the literal to `$0B65` still builds. In the main variant the two zero stores hit `$0B65–$0B66` immediately before the same indirect dispatch. | This is an exact placed overlap without a runtime-address guess. It is the next tractable callable repair. The artifact result does not qualify IRQ timing or a fix. |

The independent #164 design check found no prior release ruling for the
opaque private-local case. Keeping the typed branch choice in control flow is
an option only if the selected representation proves the write cannot change
the branch or its machine state. Moving a pointer to another writable home
does not prove this. A truly unrestricted address can also name code or stack
bytes; resolving that wider contract is distinct from the known-overlap
repair.

The exact-overlap design review found that the final storage certificate has the
necessary request and home identities. The current projection discards split
homes, and the target resolver keys kills and calls by source identity. The
new check needs the same invocation context that lowering uses for actual
storage and control flow. It must keep proved kills local to that context and
join only failed call verdicts. Verify both homes independently, partial hits,
typed restoration and disjoint controls before claiming the boundary.
The [scope decision](00-ambiguity-register.md#ar-p2-runtime--proved-callable-overlap-in-a-helper-with-multiple-homes)
was then approved and implemented in [T-301](../variant-callable-placement/99-execution-plan.md).

## Split callable frame homes (#164, AR-P2)

The final check uses each reached invocation’s certified frame. A constant
same-body write that reaches a consumed callable value rejects that
representation with E10277 at the call. A disjoint write, a captured value
read before the write, or a complete typed restore preserves the call.
The nine original invalid-build witnesses now reject across the four
optimization goals and the unchanged restoration control still builds.

The [review record](../variant-callable-placement/05-findings.md) covers
nonreturning edges, masked and chained IRQs, mixed IRQ/NMI, exact arguments,
same-path guards, aggregate and checked/unchecked index transfers, and
diagnostic attribution. Twelve accepted PRGs match `411f7bc6`. The disjoint
PAL/6581 VICE control exercised both callable variants and restored CINV.

The [computed-collision policy](00-ambiguity-register.md#ar-p3-runtime--computed-writes-that-hit-compiler-owned-storage)
now permits unproved writes and requires a host-only warning for proved
ownership hits. [T-302](../raw-write-ownership-warning/99-execution-plan.md)
owns delivery once the public warning is authorized. Interrupt interference
remains open. The
[direct constant-index conversion refusal](../variant-callable-placement/05-findings.md#candidate-findings)
is a separate lowering case; it is not an E10277 result.

## Independent ready repair: decimal zero through a helper parameter (#198)

The direct publication repair is already verified. Passing `lo(&buffer / 64)`
to a helper that applies `bcd_sub(block, byte(0))` still rejects the 9,000-byte
buffer, even when the helper only writes to ordinary RAM. The exact byte identity
has the same proof at the helper boundary as inline on the selected 6510.
Moving the operation into an ordinary helper does not change the result.

Verify the typed and RAM-only helpers with independently authored public
oracles. The typed helper must build with its full object intact and expose
the first sprite to the VIC. The RAM-only helper must build without a VIC
placement demand. Preserve the direct path, original operations and effects,
and the fallback on a value-changing operation. The XOR across separate
helper invocations stays separate.

On `aa9358cb`, the new host oracle passed the plain control and the VICE
oracle passed the plain sprite and nonzero decimal controls. Both decimal
zero paths in each file failed at the public build assertion with E10273.
The formatted oracle SHA-256 values were:

| Oracle | SHA-256 |
| --- | --- |
| `test/rd04/block-index-decimal-helper.spec.test.ts` | `69efc57acf09cd338e3dfc98e9a9bd0cd3f495490d30c990d6965036a8940077` |
| `test/rd05/block-index-decimal-helper-vice.spec.test.ts` | `0ac52c50ce7749e64bfd1bc008f58e53707edea8d7d6264b208d875bec2fc50e` |

The first candidate cleared build, typecheck and 698 focused tests, including
six active serial VICE cases. Its PAL/6581 `none` typed case placed at `$2000`;
the CPU-only case stayed at `$1400` like its plain control. The respective
PRGs were 655 and 649 bytes and retained `SED; SEC; SBC #$00; CLD`. These
results are candidate evidence only. Independent review and public ACME
reprobes confirmed two silent placement regressions, and the change was
withdrawn. See [findings](05-findings.md#decimal-selector-inside-a-helper-198).

For the approved correction, the new, independently authored
`test/rd04/block-index-decimal-helper-preservation.spec.test.ts` passed the
plain control and failed exactly the two character-ROM checks after rebuilding
the withdrawn classifier. Its SHA-256 is
`82e2674896531226acbe8d3fac4b4d2c202e8d041dae770bd64c94f4a3174d26`.
The correction leaves the original selector walk in place and drops the
whole-object fallback only for one direct, proved terminal store.

The separately authored `test/rd04/block-index-decimal-helper-restore.spec.test.ts`
recovered the actual save-byte address from the disjoint public build. On
the source-only candidate it failed because the overlapping program still
built. The disjoint control and address discovery succeeded. Oracle SHA-256:
`b0438d4e2d0839c2cf3438247fa26f2f683552b18b868f6525b25fb9b89ce57f`.

The final check requires an executable source selector and direct call, and a
store reachable in that invocation. Source paths after a proved
nonreturning call stay legal. The independently authored
`test/rd04/block-index-decimal-helper-nonreturning.spec.test.ts` passed the
returning-call rejection control and failed the nonreturning case with the
expected E10273 before that correction. Oracle SHA-256:
`02942e9861daf7faf16391a4e591d61dba92022fd85196cb4dd8107e57ccf574`.

The final revision also preserves the visibility fallback if a typed read
could observe the RAM byte at an automatic address. Independent public probes
covered a dead caller, an assignment on the other branch or before a
nonreturning call, an overwritten parameter, and a nonreturning initializer.
All built, while the reachable and returning-initializer controls reported
E10273 at the exact `$0801` store. The latest host oracles were unchanged
between RED and GREEN:

| Oracle | Prior failure and passing control | SHA-256 |
| --- | --- | --- |
| `test/rd04/block-index-decimal-helper-guard.spec.test.ts` | False literal argument caused E10273; true argument correctly rejects at the full store span. | `9621c2219f472ac925193b19d660e5c9eed013d40f6242ca17e81acbcd9d4963` |
| `test/rd04/block-index-decimal-helper-typed-read.spec.test.ts` | Both automatic read cases placed at `$1400`; the explicitly pinned disjoint control built. | `80c488944b51c0b2e130f4b655f6bb070431c5288e5ec2cb83001650f3da28b0` |
| `test/rd04/block-index-decimal-helper-guard-reuse.spec.test.ts` | E10273 on mutually exclusive tests of the same runtime Boolean; the reachable rejection control passed. | `33d62f8b54e3c1576bb3baaaad94ec6b21db42d6e5688b99fdbcaec7759b4501` |
| `test/rd04/block-index-decimal-helper-fixed-entry.spec.test.ts` | `$080D` incorrectly built when a typed read followed; `$080C` correctly rejected at the full store span. | `90b89a835237c6084dd348608d5a7710e907e1fb537a4213862b53e9f0d1006b` |
| `test/rd04/block-index-decimal-helper-caller-guard.spec.test.ts` | Both branches incorrectly combined in the caller; the reachable rejection control passed. | `0e912f29e9602561218ffbcc5274ac5189792d5fa91594e5f24671cb587a1f7f` |
| `test/rd04/block-index-decimal-helper-forwarded-guard.spec.test.ts` | A forwarded `false` incorrectly caused E10273; forwarding `true` kept the exact rejection. | `0c20abf28a59feac8b727579591421abd25ea5e54a9948dc247e5f2b29f12a64` |

An independent follow-up added `if (peek($C002) == 1) { return; }` before
forwarding the Boolean in `dispatch`. The first revision discarded the known
`false` on this unrelated branch and failed at the unreachable `$0801` store.
The unchanged public probe now builds the `false` case and rejects the `true`
case at the store. A writer with an unproved guard keeps the existing visibility
fallback. The final check carries one copied Boolean binding per direct call,
and does not perform general path-sensitive evaluation.

The separate caller-restoration VICE oracle changes the live pointer byte
to `$6A` after startup capture, then observes the assembled restore store
put `$35` back. It also checks one `$C000` store and the original caller's
resume address and stack pointer. Oracle SHA-256:
`f66060e7b2a354fbb56f156bacd7e3afb2852638c487e2a107a4b796644a5954`.
The original same-value tracepoint trial was a setup failure; it is not RED
evidence. The independent host oracle above establishes the overlap RED.

PAL/6581 public artifacts for both accepted helpers match the source-only
candidate by SHA-256 in all four modes. The overlap rejected in each mode
at the full raw store span points to `$3751`, discovered from the actual
sprite-pointer restoration in the matching disjoint artifact.

| Modes | Typed / RAM PRG bytes | Typed / RAM resident bytes | Zero page | Peak hardware stack | Scratch |
| --- | --- | --- | --- | --- | --- |
| `none` | 655 / 649 | 12,104 / 12,097 | 0 | 2 | 0 |
| `balanced`, `speed`, `size` | 646 / 640 | 12,095 / 12,088 | 1 | 2 | 0 |

The exact final revision passed `yarn build`, `yarn typecheck`, and 1,030
focused tests: 616 compiler semantic/service cases, 370 existing public
integration cases, all 21 new helper host cases, and all 23 serial VICE cases.
The host run covered block-index visibility, callable placement, nonreturning
calls, and stored-status and nonreturning startup. Serial VICE exercised both
sprite rows, the single ordinary-RAM store, startup restoration of `$35`,
caller resumption with the original stack pointer, and the 16 existing
stored-status startup cases. The new oracle hashes matched the reviewed inputs.
This is a bounded VICE-verified / hardware-unverified checkpoint. The combined
Boing Ball/M1 checkpoint and the full npm release gate remain pending.

The separate XOR helper recheck used PAL/6581 `none` and the same 2,400-byte
pad. The 64-byte sheet placed at `$2000` with plain publication, an inline
matching XOR pair inside the receiving helper, and `flip(flip(b))`. At 9,000
bytes plain publication still placed the first block at `$2000`; both XOR
forms failed E10273 because the fallback demanded the entire sheet. These
are source-refusal residuals. The small probes did not reproduce wrong
placement.

### Matching XORs through helper calls

The repair follows two matching byte XORs to one proved
typed sprite-pointer store. A direct, single-block helper can supply a step
only when its result is the XOR of its copied argument and its body contains
no other effect. The two results may have no other consumers. Record the known
fetch separately from the permission to stop following this path. Retain the
whole-buffer placement demand if an unproved publication can recover the
selector through RAM. Source arithmetic and call code generation are unchanged.
Like C `uint8_t` and Rust `u8`, each exact pair restores the original byte for
every input.

The independent `test/rd04/block-index-xor-helper.spec.test.ts` and
`test/rd05/block-index-xor-helper-vice.spec.test.ts` each reproduced both
E10273 refusals with the unfixed selector walk; both plain controls passed.
The VICE control rendered two sprite rows and showed both rows changing in
response to changed RAM bytes without another pointer publication.

Correctness RV-001 and emitted-code MC-001 found two more manifestations of
the same identity in the body that publishes the pointer. The independent
extensions were red on the first candidate: the direct nested form still
failed E10273; the mixed inline/helper form built, but its correctly published
block number fetched character ROM. Both original and replacement VICE rows
were wrong and unchanged by the RAM edit. The same terminal proof now applies
before a helper crossing as well. The fix-only reviews cleared both findings
and RV-002's missing return-value documentation. The final host and VICE
oracle SHA-256 values are `30576f8058d27b045282fd8e7da67044dcc6b6987a8decc34ac4b3cfa29159eb`
and `e87a7b43e49b2602009646d1997809bb04fd9d38fd5b94e400aac39b03802ba5`.

The reviews found eleven observer failures across successive drafts:
a typed border write hid the mixed form or caused the nested form to refuse;
potential readback through a live parameter home or the default or relocated
pointer table could escape the first-block demand; and unrelated reads could
cause an unnecessary whole-buffer refusal. The final proof treats the typed
border write like its exact raw effect and checks the value entering each
possible pointer write. That includes reuse of the same store and either byte
of a word write. Discarded and palette-only reads do not trigger the fallback
on their own. An opaque route from a potentially observed selector to a pointer
keeps the existing wide demand.

The independent fourteen-case observer oracle
`test/rd04/block-index-xor-helper-observers.spec.test.ts` has SHA-256
`75af66a0b995072d4d44fb21cd552d7372d9596386a7938ea805ccffb8f0cfc6`.
These host cases establish placement and acceptance/refusal. They do not claim
that a rejected publication was executed. The baseline ACME output established
the relocated `$03F8`/`$03F9` route; public debug showed the ordinary RAM
parameter at `$1417` in the relevant draft. One case distinguishes a real
palette round trip through VIC mirrors `$D061/$D062` from a discarded mirror
read. The selected PAL/6510 profile exposes I/O; the source guard recognizes
the 64-byte register mirrors and the documented low-nibble color values.

The final PAL/6581 four-mode public comparison rebuilt the tracked compiler
at `e8bb51e3`. Sixteen accepted control pairs match exactly in PRG, ASM,
`.memory.json` and `.costs.json`. Twelve refused large-buffer builds now
place at `$2000` and preserve the full buffer. The four mixed forms move
from `$1400` to `$2000`. Eight nonmatching/effectful-helpers keep E10273.

| 9,000-byte case | `none`: PRG / code / ZP / peak program stack (bytes) | `size`, `balanced`, `speed`: same units |
| --- | ---: | ---: |
| Plain typed receiver | 644 / 642 / 0 / 2 | 635 / 633 / 1 / 2 |
| Two XORs in the receiver | 654 / 652 / 0 / 2 | 645 / 643 / 1 / 2 |
| Nested XOR calls in the receiver | 668 / 666 / 0 / 4 | 666 / 664 / 2 / 4 |
| Direct nested XOR calls | 658 / 656 / 0 / 2 | 655 / 653 / 1 / 2 |
| Direct inline XOR plus helper | 660 / 656 / 0 / 2 | 652 / 648 / 1 / 2 |

The XOR instructions and calls remain in the output. The plain publication
is the smaller generated comparison; an expert can remove a proved matching
pair and its pure helper calls. This is placement qualification, with the
measured output debt retained under #198 for the separate optimizer work.

The final revision passed `yarn build`, `yarn typecheck`, 545 compiler semantic
cases, 387 public block-index integration cases and 11 serial VICE cases.
All five new PAL/6581 `none` runtime cases published the exact block once
between disable and enable; both sampled rows changed after the RAM edit
without another pointer write. This is VICE-verified / hardware-unverified.
The branch has pre-existing unrelated workflow changes, so the selector
reported an unknown path in dry-run. The bounded repair used the execution
plan's direct affected checks and will enter the full gate with the release
candidate.

The first host draft also exposed a separate explicit-placement case:
`place(at: $0FC0) let buffer: byte[128];` with
`c64.vic.setSpritePointer(0, (b ^ byte(1)) ^ byte(126))` in the receiver of
`lo(&buffer / 64)`. The program built. The pinned control confirms
the base is `$0FC0`; the expression changes the recorded block 63 to 64.
On the normal bank-zero mapping this predicts a character-ROM fetch at
`$1000–$103F`; the pinned probe was not run in VICE. The current inferred
visibility rule preserves explicit placement and its existing acceptance
oracles. This case belongs with the separate explicit-placement diagnostic
decision (T-159/#158), outside the matching-pair repair.

## Constant array index after an explicit cast

With `const NEG: sbyte = -1`, both public routes refused `data[byte(NEG)]`
for a 256-element array on `345576d0`. The [cast rule](../../../../../spec/02-type-system.md#ts-12--cast-behavior)
preserves the eight bits and interprets them as unsigned 255. The
[index rule](../../../../../spec/08-arrays-strings.md) then uses that value.
C `uint8_t` and Rust `u8` conversions give the same ordinal in this case.
The host and VICE oracles were each red on that form only; the passing
literal control also executed on VICE.

The independent host and VICE oracle SHA-256 values are
`66612e2e05a0b2ccfe41a0d8833919e364a1bedb60bab603d9967dbafee8b45d`
and `65a6b8f19a60b4db6338ffbce6136b8e8f8411dfe502b8c4bb44cd42c427fd01`.

An initial change to the shared retained constant changed a materialized
equality after a volatile read from true to false. Both reviewers found the
problem, and the public ACME output confirmed it. The final change interprets
the bits only at the fixed aggregate address calculation when the retained
number is negative and its destination is unsigned. The conversion and
comparison paths retain their existing representation.

Build and typecheck pass, as do 1,398 machine cases, six public host cases and
38 serial VICE cases. The new VICE cases verify value 37 at element 255,
element zero's original sentinel, exactly one `$C000` store, actual return to
the startup caller, and the restored stack position. VICE-verified /
hardware-unverified.

In PAL/6581, all four modes with bounds checks enabled or disabled produce
the same PRG, assembly and memory reports as the unsigned literal. The cost
reports differ only in candidate identities for the alternate source spelling.
The literal and volatile comparison controls each match all four artifacts
on the `e8bb51e3` baseline in all eight configurations. Sixteen invalid
source/configuration pairs retain `E10240`. A separate public `word(NEG)`
probe with `NEG: sword = -32768` produces the same 635-byte `none` PRG as the
literal ordinal 32768; it was not run in VICE.

The byte case emits 635 PRG bytes in `none` and 97 in the other modes. The
14-byte main path takes 17 nominal cycles through the jump to restoration.
The cast adds no instruction, scratch byte or stack use. The literal baseline
already reloads the just-written array byte (3 bytes, 4 nominal cycles); an
expert can forward A when alias and interrupt proofs exclude a changed value.
That is optimizer work separate from the correctness repair.

## Other public placement rechecks on `aa9358cb`

These are PAL/6581 `none` builds with ACME. They establish acceptance and
assembled addresses, not VIC output.

| Issue | Recheck and control | Disposition |
| --- | --- | --- |
| [#188](https://github.com/blendsdk/blend65/issues/188) | The reported 64-byte module initializer and cross-function module store both place at `$2000`. Both failed with 9,000 bytes, while direct publication still built. | The [bare module-byte correction](#bounded-module-byte-crossings-188) accepts the large typed publication and CPU-only cases. Unproved alias and readback routes retain the fallback. |
| [#193](https://github.com/blendsdk/blend65/issues/193) | On `15621239` all four PAL/6581 modes build both the reported indirect source and its direct-call control with the 18,000-byte sheet at `$0AC0`. With 2,400 live bytes ahead of the sheet, the indirect case places it at `$1D80`, and the direct case at `$1400`. | The exact refusal did not reproduce. The unrelated same-signature call still changes placement unnecessarily under pressure. |
| [#194](https://github.com/blendsdk/blend65/issues/194) | A 9,000-byte sheet failed E10273 both when a callee read its selector through a local array and when a callee wrote the selector for its caller. | The [direct reader](#bounded-byte-array-reader-194) and [write-through](#bounded-write-through-borrow-194) checkpoints pass their public CPU and sprite witnesses. Opaque aliases retain the placement fallback. |
| [#199](https://github.com/blendsdk/blend65/issues/199) | `$C000 + word(i)` with byte `i` failed E10273; the fixed `$C000` case builds at `$0A80`. `$0700 + word(i)` also fails and can genuinely reach the pointer table at `$07F8–$07FF`. | The [bounded CPU-write repair](#computed-cpu-ram-write-199) accepts the proved ordinary byte and word stores. A possible pointer destination or source relay retains the fallback. |
| [#202](https://github.com/blendsdk/blend65/issues/202) | An ordinary charset builds at `$2000` on its own. A live `place(at: $4100) const tail: byte[1] = [17];` makes the mutable charset fail with a visibility E10273; pinning it at `$2000` also fails. The non-VIC control places the mutable charset at `$4101`. | The loaded prefix includes the padding before the tail, so this exact mutable case has no legal placement. A separate [feasible BSS order](#feasible-trailing-bss-layout-202) reproduces the allocator defect with the same charset. |

### Feasible trailing BSS layout (#202)

With no loaded tail, a live 14,500-byte ordinary array declared before a
2,048-byte charset makes automatic placement fail. A pinned control proves
that the requested charset fits at `$2000–$27FF` and the ordinary array at
`$2800–$60A3`, entirely after the PRG payload. An emitted `const` charset
also already builds at `$2000` with the loaded tail. The tail refusal
therefore remains only for non-emitted storage: in the frozen flat-image
contract it must start at `$4101` or above.

The original order runs first. On an automatic VIC visibility refusal after
ordinary mutable storage, retry once from the same loaded image and occupied
intervals with fixed and VIC-dependent objects first. Ordinary storage may
use gaps after the emitted prefix. Only validated fetched runs constrain VIC
access; explicit regions still constrain the entire object. This matches the
run-time result an expert linker script in C or ca65 assembly can arrange
without requiring a manual address in the source.

The storage review found that a final certified function home can make the
ordinary order fail for a different reason than it did in the draft. The
final layout now replays the draft's successful order against the certified
occupied map. It still recomputes all addresses and compares the non-function
layout and code shape. A targeted implementation test reproduces the failure
with a `$0901` frame byte and now verifies identical draft and final BSS.

The independently authored host and VICE suites each went red only for the
automatic charset with the live pad. The pinned and no-pad pixel controls
passed after calibration by one PAL raster line. The final serial VICE cases
observe both distinct glyph rows, the end of the live pad, bank zero and one
main `$D018` publication before restoration. VICE-verified / hardware-unverified.

Four public ACME configurations place the charset at `$2000` and the pad at
`$2800`. The witness uses 658 PRG bytes in `none` and 652 in the other modes;
neither object contributes emitted bytes. The exact accepted comparison
matched 16 PRG, ASM, memory and cost artifact pairs against `e8bb51e3`
(four controls in four modes). The four impossible loaded-tail diagnostics
also matched exactly. No optimizer or output selection rule changed.
In every mode, main emits the expert `LDA #$18; STA $D018` publication:
5 bytes and 6 nominal CPU cycles. This is a local publication comparison,
separate from startup, caller restoration and whole-program parity.

The initial affected checkpoint passed 1,241 layout/service cases (two
existing skips), 411 public integration cases, and 11 serialized VICE cases.
After the replay correction, build, typecheck, 189 layout/selection cases,
24 public integration cases including the 992-byte Boing Ball control, and
11 serialized VICE cases passed. The two new specification-oracle SHA-256
values are `4e3e1c2e9bcade951e42cd6840f23160fa825d35e8df004ad51288f2a451d609`
and `e902a4eae6399c35a2fa2abdcf6b82d4df217e812dfd0073af08676510965ad7`.

### Computed CPU RAM write (#199)

The original byte case and a disjoint word variant failed `E10273` on
`13ce7631`. A fixed `$C000` store built and executed. A C or Rust raw access
with an unsigned byte offset also has a finite address range; on the selected
6510, widening that byte adds no sign bits. Use the existing raw footprint
query to check each accessed byte after 16-bit wrapping.

The placement exception requires ordinary resident RAM, no possible pointer
slot or conflicting fixed object, and no known source route to publish the
stored number. An in-bounds typed write can still publish a pointer when the
program relocates its screen: the review reproduced an automatic sheet at
`$1000` and a screen at `$3400` after a relay through element 1016. The final
proof retains the fallback for that route, its register mirrors, VIC banking
or CPU I/O mapping changes, unresolved effects and separate resident assets.
This is a source visibility proof. It makes no claim that a computed write
misses every generated frame or startup save byte. AR-P3 and the final-layout
warning remain in force; AR-P5's exact terminal-store check is unchanged.

The two new independent oracles have SHA-256
`ee9f0d59f1fc9ec1fd762972540c0fa02e90080bd35fdbaa58039ca576b65e26`
and `3036bc0af710759bd2b828e855ac7896768fdc28fe003071c5749161c433fd59`.
Build, typecheck, 545 compiler semantic, 397 host integration and 13 serial
VICE cases pass. The new VICE cases observe one read before the byte store at
both index endpoints and one read before the two ordered word stores at
`$C0FF/$C100`. The fixed control performs only its store. Neighbouring RAM
is unchanged. This is CPU-write evidence, not sprite fetch evidence, and
is VICE-verified / hardware-unverified.

Across four modes the exact fixed control matches the baseline PRG, ASM,
memory and costs. Twelve computed builds are accepted. Twenty-eight
refusals match exactly, including second-byte pointer overlap, address wrap,
sign extension, typed readback and relocated-screen readback through both
the normal and mirrored register addresses.

The final-layout warning now shares the unsigned-byte proof. The independent
compile-only [warning oracle](../../../../../test/rd04/raw-write-ownership-byte-offset.spec.test.ts)
(`defd152723f564df1cc41af40bd18a0b1e3009eba49449c063f543b905e669ec`)
was red on both unmasked cases and green on the masked and mixed-overlap
controls. All four now pass through both `check` and `build`. The full-span
`W10213` names `$C000–$C0FF` only when every start hits selected private
storage. The final follow-up passed 45 directed integration cases, including
the existing `E10277` and `E10273` controls, and repeated the four bounded
CPU-write cases in serial VICE on the final candidate.
Across the four modes, twelve warning probes (unmasked, masked and mixed)
keep their exact PRG, ASM, memory and costs. The four unmasked builds gain
only the warning; the masked and mixed controls retain their diagnostics.

The byte case emits 672 PRG bytes in `none` and 680 in the other modes; the
word adds five bytes. The byte main path through the return jump takes
41 bytes/55 nominal cycles in `none` and 39/53 otherwise. An equivalent
expert `LDX`/`LDA`/`STA abs,X` path is 11 bytes/14 cycles and needs no
pointer scratch. For the word, the expert stores the high byte using
`$C001,X` after the low byte, reaching 16 bytes/21 cycles. These are local
CPU costs. The measured address-selection gap belongs with
[#140's ordinal raw-write debt](https://github.com/blendsdk/blend65/issues/140);
this correctness change adds no runtime work or optimization pass.

### Bounded module byte crossings (#188)

The 9,000-byte sheet with 2,400 live padding bytes failed `E10273` on
`c9774432` when the selected block number passed through a module initializer
or a separate function's assignment. The direct typed control built. Both
large borrowed-array cases of #194 also failed, with a distinct unresolved
alias between caller and callee storage.

As in C and Rust, a module byte can be stored in one routine and read by
another without changing its value or moving the addressed object. The
placement proof now checks all readers of a bare, automatic module byte
whose address is not taken. A direct typed sprite publication adds the
same 64-byte fetch as the direct expression. A proved CPU-only write adds
no VIC demand. The proof still declines resident assets, possible raw
readback, and any typed load with an unproved destination. It reuses the
existing checks for screen mapping, pointer readback and escaped place
accesses. There is no assumption about the last store or which call runs.

The new host oracle started with six `E10273` failures and two passing
direct controls. The new serial VICE oracle started with two `E10273`
failures and a passing direct display control. Build, typecheck, 545
semantic cases, 411 host integration cases and 12 serial VICE cases passed
before the final readback guards. The final candidate passes build,
typecheck, 36 host and three serial VICE cases. Its host oracle guards
address-taking, CPU RAM relay, pointer readback, VIC register relays and
bus readback through Color RAM or expansion I/O. See
[the readback findings](05-findings.md#bare-module-byte-crossings-188).
The oracle SHA-256 values are
`a91ad1b4dd7de7c740ea89f4b9deb720d6720635be6f2b2616afd643b72bf89e`
and `99be119979c80b303af02246f8ef91db91efe9da0862b97332bd0668ad61214a`.
The PAL/6581 VICE cases observe one pointer write
between disable and enable, the exact buffer address, and both sprite rows
changing after the backing RAM changes without another publication.
The last byte of the full sheet stays resident. Runtime evidence ends at
startup restore entry and is VICE-verified / hardware-unverified.

Public builds on all four cooperative profiles and all four optimization
modes accept each of the initializer, helper, CPU-only and two-direct-reader
forms. The sprite forms start at `$2000`, and the CPU-only form starts at
`$1400`. The 16 direct controls match the retained baseline PRG, ASM,
memory and cost artifacts exactly; 48 alias refusals and 80 additional
hardware readback refusals match their diagnostics. The PAL/6581 `none`
minimal fixtures are 634 PRG bytes for
the direct control, 644 for each module route with one reader, and 650
for two readers. The typed store loads the slot directly and uses one
absolute pointer store: six bytes and eight nominal cycles, with no scratch
for that pair. The known helper call and module byte remain.
There is no runnable same-form automatic baseline for the newly accepted
builds, and these sizes do not compare equivalent whole programs.

### Bounded byte array reader (#194)

The original CPU-only and sprite readers both failed `E10273` on `90b4ee25`
when a caller lent its local byte array holding the block selector. Passing
a scalar or publishing directly kept the full sheet resident. A borrowed
array in Blend65 refers to the same storage as in C and a Rust slice; the
address and the original element count must survive the call either way.

The proof matches the sole whole-array address use to a named call. It
checks the constant byte index against the fixed count of every call that
can enter the unsized formal, without assuming the calls lend the same
object. The callee must read just the matched element as a typed byte, and
the proof accounts for same-cell readers in the caller. Unknown origins,
address-taking of the callee and writes through the borrowed formal retain
the fallback. Raw reads of possible local frame homes, including zero page,
and of the VIC observers remain guarded. The shared observer proof now
also checks page one for saved processor status; see
[the stack readback finding](05-findings.md#borrowed-byte-reader-194).

The independent host oracle initially failed four of ten cases with
`E10273`; the two borrowed VICE cases failed at compilation and the
direct VICE control rendered correctly. The expanded candidate passed
546 semantic, 435 host integration and 11 serial VICE cases. After the
stack readback guards, build, typecheck, 46 host and seven serial VICE cases
passed. PAL/6581 VICE observed one ordered pointer publication and two
sprite rows changing with their backing RAM. Its CPU cases observed the
exact ordinary RAM byte, preserved neighbours, and read distinct length
words 1 and 257 for different arrays in call order. The stack readback
cases are compile-only. Runtime observations end at startup restore
entry and are VICE-verified / hardware-unverified.

The older implementation test now distinguishes a finite typed borrow,
which demands 64 bytes, from an opaque raw read through the borrowed
address, which still demands all 9,000. Existing specification tests
were reused unchanged. The new host, stack and VICE oracle SHA-256 values
are `3af10e732cac8554ec23d776bceb16d784b7b3f0f5ebd306e311d56486cb242a`,
`04f57a920efd1c10ad6df7632c91366a72ef5f93179c400d27b350f415bb4f48`, and
`24a71a97f4fbfb5b0f0ddb46af7973e7f8adcfa83077478d422735f6ee979e4c`.

The four profiles and four optimization modes accepted 32 borrowed-reader
builds. The sprite case placed the full sheet at `$2000` and the CPU case
at `$1440`. The 16 direct controls matched the retained baseline PRG,
ASM, memory and costs; the 16 pointer readback refusals matched their
diagnostics. The PAL/6581 PRGs are 691/685 bytes (sprite/CPU) in `none`
and 693/687 in the other modes. The sprite path still spills and reloads
the borrowed byte. The equivalent direct accumulator transfer saves six
instruction bytes and eight nominal cycles after the same borrow load,
and no longer needs that value home if nothing else reads it. This is
local lowering debt tracked in [#245](https://github.com/blendsdk/blend65/issues/245);
the borrow ABI and all pointer effects remain live.

The reverse shape still reproduces: `fill(xs)` stores the selector through
its borrowed parameter, then the caller reads `xs[0]`. On PAL/6581 and
NTSC/8580, both CPU and sprite consumers fail `E10273` for 9,000 bytes;
each 64-byte control builds at `$2000`. This is a separate unresolved
store-to-caller alias.

### Bounded write-through borrow (#194)

The independently authored host and VICE suites reproduced four host and
two VICE build refusals on `15621239`. Eight host controls passed, and the
direct VICE control rendered both expected rows. The new proof binds the
exact borrowed byte store to its single named call and fixed local actual.
It accounts for all caller reads of the same cell, including a read before
the call that can observe a previous iteration. No last-writer or single
dynamic invocation assumption is needed. A literal array initialization
still undergoes ordinary bounds checks; only its exact same-root completion
store uses the declared local extent. Other aliases, additional static call
sites and raw readback retain the earlier fallback.

The final build and typecheck, 21 focused implementation, 64 directed host
and 10 serial VICE cases passed. The broader pre-initializer check passed
547 compiler semantics and 459 host integration cases. The new host and
VICE oracle SHA-256 values are
`875c8fc23f43c7e9492302dceb726dc4102475eb687e0c3da61cb9d9d017e4c6` and
`b8b32c518e9566a467233349051e9a34f2ca3c2f7c67dbd65ae02efd246e3881`.
PAL/6581 VICE observed one ordered pointer store and both rows changing
from their backing RAM, and separately one exact `$C000` store with
unchanged neighbours. The observation ends at startup restore entry.
VICE-verified / hardware-unverified.

All four cooperative profiles and modes accept 64 write-through artifacts:
CPU-only, direct sprite, loop with an earlier read, and the same loop with
literal initialization. The first sprite block starts at `$2000` and the
CPU-only sheet at `$1440`. The 16 direct controls match the retained
baseline PRG, ASM, memory and costs; 32 alias refusals match their
diagnostics. The PAL/6581 `none` sprite/CPU PRGs are 691/685 bytes
including the load header and the other modes are 700/694. The caller-side
sprite path retains the same six-byte/eight-cycle temporary spill and
reload gap as the typed sink tracked in #245. This is placement
correctness, with unchanged call, array count and volatile operations.

### Current #201 residuals after trailing BSS retry

These public builds use PAL/6581 `none` on `15621239`. They establish
placement and register interpretation; they are not new glyph observations.

| Case | Selected layout and consequence |
| --- | --- |
| Backward step relying on stock startup mode | The first slot still starts at `$1800`, under character ROM. The profile does not make the incoming text mode a general source premise. |
| Forward step after `poke($D011, $1B)` with live 10,000-byte padding | The array starts at `$3800`. The encoded charset field `$0E + 2` becomes `$10`, selecting the charset at `$0000` rather than the next object slot. |
| Proved two-slot feasibility control | Naming both slots places the charset at `$2000` and the pad at `$3000` using the #202 retry. No pins are required. |

AR-P1 approved the backward case only and preserves forward, wrapped and
non-text arithmetic. The now-feasible forward witness supports a separate
bounded ruling: try both same-object slots for a one-step forward write
only after proved standard text mode, with no change to the original
byte arithmetic. An authorization for that slice does not establish a
stock-mode premise or permit new refusals for wrapped or non-text writes.

### Forward one-slot candidate (#201)

The independently authored [host](../../../../../test/rd04/vic-charset-forward.spec.test.ts)
and [VICE](../../../../../test/rd05/vic-charset-forward-vice.spec.test.ts)
oracles have SHA-256 values
`7b81443afdd9e09df161d4c10884241b74f26e042fa8d8264931fbd38b72ea6b` and
`5640d998f31a49fa5419fb1ccefbedf66ca748b94775606ab541acbf3aa11605`.
On `0f05fff4`, four host cases found `$3800/$4000` instead of `$2000/$2800`;
the four no-fit controls passed. PAL/6581 VICE observed `$1E`, then `$10`
at `$D018` instead of `$18`, then `$1A`. The directly addressed control
passed both register and pixel assertions.

In the candidate, the forward source reaches `$2000/$2800`, with the
live pad at `$3000`. Sixteen builds per operand order cover all four
cooperative PRG profiles and modes, with no change in PRG length. In the
PAL/6581 probe the PRG is 656 bytes, including its load header. There
are 192 exact PRG, assembly, memory-map, cost and diagnostic comparisons
for direct, no-fit, stock mode, non-text, alternate screen, wrapped,
fixed and unchecked access controls. PAL/6581 VICE sees `$18`, `$1A`
in order, draws the two glyphs `$CA` and `$35`, and retains both pad bytes.
This pixel observation ends at startup restore entry.

The [startup-visibility finding](05-findings.md#forward-charset-placement-201)
used 10,496 live pad bytes and a 20,480-byte tail. An early preferred
layout placed the saved startup state at `$A900`, where BASIC ROM can
hide it during return. The corrected fallback matches all four artifact
files and keeps the save area at `$9800`. A separate PAL/6581 VICE probe
returned to the actual caller at `$E147`; SP moved from `$F6` to `$F8`,
and CPU port `$2F/$37` and CIA2 `$C7/$3F` were restored. Runtime status:
VICE-verified / hardware-unverified.

Build and typecheck passed. Candidate verification ran 1,848 compiler
semantic, layout, service and target cases (two existing skips), 55
integration, nine M1 fast cases and 30 serial VICE cases. After adding
the startup-visibility veto, the final draft passed the directed 17
host and four serial VICE cases, including both new glyph cases.
Boing Ball and M1 passed their scoped public and emulator journeys.
The [#169](https://github.com/blendsdk/blend65/issues/169) collision
file passed 16/16 within the serial selection; full-tier intermittency
remains unverified. These are directed results, not a full release checkpoint.

The mixed-screen review added a separately authored
[artifact oracle](../../../../../test/rd04/vic-charset-forward-screen.spec.test.ts)
with SHA-256 `c22b1b2d22c33a3c1e6c5654df8eaea43111044185d667c2b7421810e8aaaec2`.
On the earlier draft it failed only in the mixed-screen case: `$0400/$0800`
instead of `$0400/$0C00`. The final preference checks every source
publication to the mirrored VIC memory-control register. The original
layout now preserves the mixed writes `$10/$30`; two writes using the
reserved screen still relocate and publish `$1A/$1A`. Build, typecheck,
88 compiler, 29 integration and eight serial VICE cases passed after
the screen guard. An additional 20 PAL/6581 artifact probes confirmed
the expected layouts for same-screen, literal, mirrored and word-write
forms in all four modes. Those probes did not run in VICE.

### Remaining placement dispositions

| Case | Release status |
| --- | --- |
| #201 incoming horizontal mode | [AR-P8](00-ambiguity-register.md#ar-p8-runtime--incoming-vic-horizontal-mode-in-the-forward-charset-proof) approves the forward proof when `$D011` proves text addressing and incoming `$D016` is unknown. |
| #201 stock-mode-only, wrapped, bitmap, alternate screen, or explicit placement | Retain existing source behavior and diagnostics. The stock-mode-only backward witness still places its first slot at `$1800`. The wider mode and explicit-placement rules require separate authority; the forward candidate does not qualify them. |
| #193 | The exact public legal-source refusal remains a bounded non-reproduction. Extra live storage shows unnecessary placement for the indirect control; that observation is not a reproduced refusal. |
| #205 | The exact public field-to-address route remains a bounded non-reproduction, with the CPU access at `$0008` and the charset byte undisturbed. No change to the internal transform-label boundary. |
| #198 / #158 explicit placement | The pinned `$0FC0` witness stays in the explicit-placement queue. The address interpretation has artifact evidence only. |

### Landed compiler checkpoint

On `c5f993b1`, the combined Boing Ball and M1 selection passed 19 public
integration tests and 24 serialized VICE tests. Boing Ball retains the
992-code-byte PAL/6581 build, matches the independent twin, and passes
the startup and captured-port checks. M1 completes the fixed win trace.
The #169 collision file passed 16/16 in the same VICE selection; this
does not settle its full-tier intermittency.

Separate PAL/6581 VICE 3.10 probes used a two-slot charset filled with
glyph `$A9`. The program publishes its pointer once and waits three
frames before restoration.

| Source or incoming state | First slot | `$D018` writable bits | Rows at restore entry |
| --- | --- | --- | --- |
| Backward step, stock entry, no `$D011` write | `$1800` | `$16` | `00111100`, `00000000` |
| Same step with `poke($D011, $1B)` | `$2000` | `$18` | `10101001`, `10101001` |
| Same stock-only PRG with `$D011=$3B` seeded at startup entry | `$1800` | `$16` | Bitmap mode still set at restore entry; no glyph claim |
| Directly address the intended first slot, stock entry | `$2000` | `$18` | `10101001`, `10101001` |

The stock-only artifact is 776 bytes with load address `$0801` and
SHA-256 `a16d6927953d39d3bc5339291e5122f43023ab8e8c040a0e76db09b17f0dad58`.
ACME emitted `a9 08 8d 16 d0` at `$0969` for the `$D016` write and
`a9 06 09 10 8d 18 d0` at `$0982` for the `$D018` publication.

The cooperative profile does not set the incoming bitmap bit. The
stock-only program's `$16` selects bitmap `$0000` if that bit is already
set; `$18` would select bitmap `$2000`. This is a material hardware
effect, even though the same move corrects the stock text-mode pixels.
Below `$2000`, the resident PRG and VIC character ROM prevent a complete
visible pair. [AR-P9](00-ambiguity-register.md#ar-p9-runtime--stock-mode-only-charset-arithmetic-in-v10)
records the approved v1.0 limitation, now documented in the root README.
This choice resembles explicit volatile register writes in C: store the requested byte and do not infer
an undocumented incoming device mode. The VICE result is hardware-unverified.
