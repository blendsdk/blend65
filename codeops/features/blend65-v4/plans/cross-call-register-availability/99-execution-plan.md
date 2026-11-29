# Cross-call register availability and proved bounds

> **Owner**: [#104](https://github.com/blendsdk/blend65/issues/104),
> [#127](https://github.com/blendsdk/blend65/issues/127),
> [#128](https://github.com/blendsdk/blend65/issues/128) · **Type**: Task
> **CodeOps Artifact Schema**: 1
> **Status**: #127 delivered; #128's reload removed, with the expert window still open. The B1 explicit status-save repair and the retained-store part of RV-002 passed verification. #104's exact witnesses and broader #241 acceptance remain open.
> **Progress**: Parts A and B1 committed; remaining issue and review obligations are tracked below
> **Last Updated**: 2026-11-28

## Tasks (part A)

| # | Task | State |
| --- | --- | --- |
| A1 | Measure every witness on the current tree at `none` and `balanced`, bounds on and off | Done |
| A2 | Requirements frozen from the issues and the measurement; the implementation-blind oracle commissioned from them | Done — two rounds, below |
| A3 | RED measured on the unchanged tree before any source change is committed | Done — 14 / 41 static cases RED, every one a delivery case |
| A4 | Spike both rules and run every existing oracle that builds with bounds checks or pins these witnesses, before committing to a shape | Done — one implementation test adjusted, no oracle red |
| A5 | Implement in the existing owners: bounds emission and the cleanup pipeline | Done |
| A6 | Canonical identities, implementation tests, corpus differential (bounds as configured and forced on) | Done — below |
| A7 | Behaviour oracle in VICE: stores, early returns, safety stop for out-of-range indices | Done — 46 / 46, and the affected emulator files on the final code |
| A8 | Independent reviews (correctness, semantics, SFA/ABI, machine code) and dispositions | B1 explicit status-save repair and the reproduced RV-002 retained-store case verified below. #241 remains open for cases without a retained store and wider acceptance. |
| A9 | Complete gate and closeout | Gate ran with one failure; see exact results below |

## The witnesses, measured

Measured on `69b3e916`, PAL/6581, programBytes of the shipped PRG:

| Witness | `none` | `balanced` | Remaining gap at `balanced` |
| --- | --- | --- | --- |
| #127 guard, call, store; bounds on | 273 | 229 | after `jsr touch`, `lda col / cmp #8 / bcs stop` (7 B / 8 c) |
| the same without the call; bounds on | — | 138 | the same re-check: the call is not the cause |
| `data[seed & 7] = 42`; bounds on | — | 140 | a full check, including `lda #0 / bne stop` on a constant-zero high byte |
| #127 witness; bounds off | — | 207 | none: this is the floor the bounds-on build should reach |
| #128 guard, shift, call, store; bounds off | 282 | 232 | `sta col / jsr touch / ldy col` where `tay / jsr touch` serves (3 B / 4 c; 5 B / 6 c with the store gone) |
| #128 witness; bounds on | — | 254 | the same, plus a check the guard already proves (`ordinal < 64` gives `ordinal >> 3 < 8`) |
| #104 two-call fixed aggregate caller | 920 | 798 | `balanced` already selects a representation without hidden high-address staging. Its 22 B caller is a different construction from the issue's `none` candidate; see the mode-matched measurement below |
| #104 borrowed-base masked leaf | 716 | 716 | the optimizer's candidates are both rejected for this program, so the canonical `row` ships: part B |

So #127 is not a call barrier on today's tree. A bounds check never consults
the use-site maximum the compiler already proves for address selection and
shift lowering; every index whose maximum is below the extent still carries a
check, the guard's own comparison is repeated, and the safety stop is emitted
for checks that can never fail. The proof itself already survives a call to a
function that cannot write the caller's locals (`2f388678`); a temporary probe
found the bound present at all five measured uses, each 7 against extent 8.

#128 and #104 part 2 are one fact consumed at one seam: which registers a
called body, and everything it calls or jumps into, leaves untouched. The
cleanup pipeline already folds `sta home … ldx home` into `sta home; tax` when
nothing between them is a call; it handles only X and stops at every `jsr`.

## Requirements

Frozen before implementation. They restate the issues against the measured
tree; nothing here is new authority.

1. **Proved indices are not checked.** In an optimizing build with bounds
   checks on, an indexed access whose unsigned index is proved below the
   array's fixed extent at that access emits no check. The proofs are the ones
   the compiler already uses for addressing: a dominating guard on an unchanged
   local, including across a direct call that cannot write the caller's locals,
   a mask, a narrowing conversion, and a loop condition. When no check remains,
   the safety stop is not emitted. The #127 witness with bounds on is then no
   larger than the same witness with bounds off.
2. **Unproved indices keep their check.** An index the compiler cannot prove
   in range keeps its check, and an out-of-range value still enters the safety
   stop without performing the access: an unguarded index, a guard weaker than
   the extent, a local reassigned after its guard, a signed index (a maximum
   says nothing about a negative value), and an array whose extent is known
   only at run time.
3. **A value stays in the register a call does not touch.** In an optimizing
   build, when a byte is stored to the caller's own home and reloaded into Y or
   X after a direct call, and the called body together with everything it calls
   or jumps into neither reads nor writes that register, the byte moves into the
   register at the store and the reload is omitted. On the #128 witness this is
   `tay / jsr touch / lda #42 / sta data,y`. The home store stays, so the
   variable remains visible to a debugger.
4. **Anything else keeps the reload.** A callee that writes or reads the
   register, one that calls or jumps into code that does, a call through a
   function value or to a numeric address, and a home the callee can name all
   keep the store and the reload.
5. **What the program does is unchanged.** Every store, its value and order,
   every early return, the safety stop on a failing check, the decimal and
   interrupt-disable flags, the stack and the restoration.
6. **`none` is byte-identical.** Canonical lowering is the reference every
   build is measured against.

B1, frozen before its oracle was commissioned:

7. **A known array is addressed through Y from an index in A.** In an
   optimizing build, a one-byte element of a module array, or of a `const`
   borrowed parameter every caller passes the same module array, whose
   unsigned byte index is computed by an expression and proved inside the
   array, moves that byte to Y and is read or written as `label,y`; no 16-bit
   pointer is built. The borrowed leaf is `lda col / and #7 / tay / lda rows,y /
   rts`.
8. **A value computed through A keeps the index staged.** The store is then
   reached through Y loaded from the index's home.
9. **Unchanged:** `none` keeps its canonical forms (a read through `(zp),y`; a
   write as `ldy home / sta data,y`), a two-byte element and a signed or
   unproved index keep their paths, and every element read or written, its
   neighbours and page-crossing reads are as before.

## The oracle

Implementation-blind, from the requirements above, the frozen specification
and public helpers only; the author was given excerpts of the coding standards
and of the expert skill's bounds and call guidance rather than the skill path.
`test/rd08/proved-index-bounds.spec.test.ts` and
`call-register-retention.spec.test.ts` (43 static cases together) and
`proved-index-bounds-vice.spec.test.ts` (46 emulator cases), after both rounds.

One correction round, which moved no expectation: the safety-stop detector
required the stop's `JMP` to name its own address, while the stop is `SEI`
followed by a `JMP` back to the `SEI`. It found no stop at all, so every
retained-check case failed on a tree where the check was plainly present and
every omission case passed vacuously. The author fixed the detector and added
four controls proving it rejects a retained check. The three files were then
run through Prettier; only whitespace and trailing commas changed.

A second round followed the semantics review (SM-001, below): the reviewer's
counterexample, a bound that does not survive a conversion, is a requirement-2
case, so the author added it from the specification's cast rules alone — a
static case that the check and stop remain, and an emulator case in which seed
255 reaches the stop with all 512 bytes unchanged while seed 3 stores only
`data[3] = 42`. Measured before the fix on the part A code, the witness lost
its stop (no `SEI` emitted), while the baseline `69b3e916` keeps it, as it keeps
every check; after the fix the stop is back. Prettier again changed formatting
only (whitespace, trailing commas, redundant parentheses).

RED on `69b3e916`: 14 / 41 static cases failed, each a delivery case (the
call-crossing check, the shifted guard, the guard, mask and loop omissions,
and the four register transfers); every control and retained-check case
passed. The emulator file passes on both trees, as a behaviour oracle that
guards what must not change should.

## Delivered (part A)

| Seam | Change |
| --- | --- |
| `machine/lower-bounds.ts` | A bounds check is not emitted for an unsigned index whose use-site maximum is below a fixed extent, in an optimizing build that is not the metadata-only copy unoptimized builds compare against. Signed indices and runtime extents keep their check. A loaded private local now carries the bound of its dominating store in the same block to every use of the loaded value; the mask witness needed it |
| `machine/call-register-retention.ts` (new) | `sta home … ldy/ldx home` in one block becomes `sta home; tay/tax …` when nothing between touches that register and every call between reaches only code that neither reads nor writes it nor names the home. A declared local's pair needs a call between store and reload; with none, only a compiler temporary's pair is folded (see the emulator-tier regression below). The home is the caller's own, not persistent, never named by another body and never address-taken. N and Z are proved unchanged or dead on both sides. A compiler temporary nothing reads any more loses its store too |
| `machine/optimization-cleanup.ts` | The new rule runs last, on the bodies as they will be emitted |
| `services/size-observer-effects.impl.test.ts` | The typed-access shape comparison between `size` and `none` now uses bounds off: with bounds on, the optimizing build legitimately drops the checks its masks prove |

Measured after: #127 bounds on 229 -> 207 (equal to bounds off; the post-call
check, both word-loop checks and the stop are gone); #128 232 -> 231 bounds
off and 254 -> 231 bounds on (the column home is in zero page, so `ldy $03` -> `tay` saves 1 B / 1 c; the retained `sta $03` leaves the window at 6 B / 11 c against the issue's 4 B / 8 c, residual #238); the #104 caller 798 -> 793, its `query` leaf now
`lda $02 / and #7 / tay / lda base,y / rts`. The nine canonical identities are
unchanged.

## Corpus differential (part A)

The host capture on `69b3e916` collected 4,103 project inputs through a
temporary hook; six tests did not finish because of Vitest worker timeouts.
Every captured input was replayed with the baseline and final part A compiler,
once as configured and once with bounds checks forced on:

| Configuration | Smaller | Saved | Larger | Construction changed | Build outcome changed | `none` changed |
| --- | --- | --- | --- | --- | --- | --- |
| As configured | 4 | 88 B | 0 | 0 | 0 | 0 |
| Bounds forced on | 74 | 4,090 B | 0 | 12, each to a smaller `mixed` construction (861 -> 703, 1,286 -> 937) | 0 | 0 |

The emulator-tier capture added 1,994 distinct inputs. That capture ran with
VICE unavailable, so cases that stopped early may have omitted later builds:

| Configuration | Smaller | Saved | Larger | Construction changed | Build outcome changed | `none` changed |
| --- | --- | --- | --- | --- | --- | --- |
| As configured | 0 | 0 B | 0 | 0 | 0 | 0 |
| Bounds forced on | 44 | 1,824 B | 0 | 4, each to a smaller `mixed` construction (2,172 -> 1,874) | 0 | 0 |

The call-scope fix was checked by replaying all captured inputs (RV-003):
6,097 per configuration, of which 5,916 built on both trees and 181 failed on
both (178 host, three emulator-tier; causes were not classified). Four
forced-bounds programs kept their byte count while their emitted bytes changed;
inspection of a representative case showed a 16 B code saving absorbed by
alignment fill. The replay found no `none` output changes among successful
builds. The nine example identities also agree.

The older shift-count and raw-address paths that shared SM-001's
strip-and-copy were probed on the baseline with `word(sword(sbyte(a)))` for a
shift count and a `peek` address: the baseline and the fix build the same PRG
at `balanced` and `size`, so this probe shows no baseline miscompile. That
is one witness, not a proof for every consumer; the fix closes the path for
all three either way.

## Regression found in the emulator tier (part A)

The host-tier capture does not reach the projects the emulator tier builds.
Re-running the construction-pinning emulator files found one:
`input-loop-storage` "eight ordinals and ordered nested pairs" at `size`, on
all four profiles. The rule had folded a declared local's adjacent
`sta output / ldy output`, with no call between them, in some layouts and not
in others; the low-byte composition observer compares the reference and the
construction instruction for instruction and refused the low-byte
construction, so `size` fell back to canonical (1,084 -> 1,192 B). Fixed: with
no call between them, only a compiler temporary's pair is folded, which is the
call scope requirement 3 states; a declared local's pair is left to the
existing in-block folds the observers know. Load-bearing implementation test;
the program is back to 1,084 B on the low-byte construction. The separate
emulator-tier capture extends the replay coverage within the limits above.

## Review dispositions (part A)

| ID | Finding | Disposition |
| --- | --- | --- |
| SM-001 (major, semantics) | The block walk carried a local's bound through conversions without checking them: `word(sword(sbyte(a)))` with `a` up to 511 kept 511, though the value can be 65535, and the new loaded-value fact then removed a check that must stay | Fixed: one helper, `throughConversions`, admits a bound through a conversion only when it fits that conversion's range; it replaces all three strip-and-copy sites, so the older shift-count and raw-address copies are fixed too. Load-bearing implementation test (fails with the range check disabled); oracle cases added in round 2. Confirmed by the reviewer |
| (advisor, pre-review) | The loaded-value fact was function-wide while the access re-reads the home after aliasing operations | Fixed before review: the fact is per block and cleared with the bindings; `data[c] = f()` with `f` poking keeps its check |
| MC-001 (minor, machine code) | The rule's recorded saving uses pre-binding absolute costs; #128's zero-page reload saves 1 B, not 2 | Recorded as provisional in the code, like every cleanup record; the witness figures above are measured from the published PRG |
| SFA/ABI | No findings. Suggested an interrupt probe between the inserted transfer and its consumer | Not added: every generated sequence that holds Y or X across an instruction already relies on interrupt entry preserving them; this rule adds no new kind of exposure |
| RV-001 (minor, correctness) | Round 2 was not recorded | Recorded above |
| RV-002 (major, correctness, round 2) | The call-scope restriction does not make the observers compatible in general: a temporary's no-call fold, or a declared local's call-crossing fold, can still be taken by one layout only, and the observers' reload-fold tolerance covers X only, one direction, no calls | Mitigated for the known case. The restriction and load-bearing host pin restore its smaller construction. General observer correspondence remains open as #241; filing did not resolve the finding or approve deferral |
| RV-003 (major, evidence, round 2) | Re-running only previously differing projects does not cover a candidate whose acceptance changes while the shipped output does not | Replayed all captured inputs on the final code in both configurations; capture coverage remains bounded as above |

Filed: #238 (a declared local's home store stays, so #128's window is 6 B / 11 c
against 4 B / 8 c), #239 (the older X reload fold matches by request only and
misses non-store writes).

## Part B (#104 part 1)

Measured on the part A code, the borrowed-base leaf needs two independent
changes, and they are split (an auto-design decision, recorded here):

| Half | What blocks it | Owner |
| --- | --- | --- |
| B1, lowering | A borrowed array that resolves to a known label already takes `label,y` when its index is a byte in storage; an index computed into A (`column & 7`) is refused and the 16-bit pointer is built. 23 B against 10 B for `lda col / and #7 / tay / lda rows,y / rts` | This row |
| B2, admission | An optimized candidate whose body reads raw memory is admitted only as one straight-line block or a proved finite loop, so a `while (true)` main loop ships the canonical program and loses every optimization. Behind it, the issue's exact witness reads a declared object's bytes (`peekw($3200)` over `input`) and is refused for the overlap. Lifting the first premise in a spike (never committed): 716 -> 683 B without the overlap, 700 -> 667 for the inline form | [#240](https://github.com/blendsdk/blend65/issues/240), a proof-design unit in the size observers |

The issue's opaque-base candidate (21 B, `lda (ptr),y` with nonzero Y, after a
complete caller-footprint proof) is not taken: when the base is known the
direct form is 10 B and needs no footprint proof beyond the existing
label-root argument (a typed object cannot be placed over device space,
E10273, so the discarded read of a page crossing stays in ordinary memory).
An opaque base keeps the pointer form.

#104 part 2 (the two-call caller's X staging) remains open. Rebuilt the exact
`input-call-output` fixture at `c464ce8b` (PAL/6581, bounds off) and decoded
the caller's published byte ranges. The `none` caller is **41 B / 55 nominal
cycles**, excluding both callee bodies: the issue's proposed **39 B / 53 cycles**
has not shipped in that construction. `balanced` and `size` ship **22 B / 32
cycles** using `closed:original:full`, which omits hidden-address delivery;
this is a separate construction and does not exercise X retention in this
caller. The exact `input-index-output` fixture at all three goals still ships
a **716 B PRG** with its **23 B** generic leaf; `balanced` and `size` select
the canonical construction. B1's 10 B leaf is on a separate, admitted witness.

### B1 delivered

| Seam | Change |
| --- | --- |
| `machine/lower-aggregate-direct.ts` | A one-byte, unit-stride element of a known array (label root) whose unsigned byte index is already in A, and whose proved maximum is below the array's extent, is addressed as `label,y` after `tay` in an optimizing build. A root-less ordinal (a mask) takes it only where no fixed-loop counter could be narrowed (or in the construction that narrows nothing) and no stable-byte complement could be cached, for the same reason as the plain-variable view |
| `machine/lower-aggregate.ts` | A load takes it always; a store only when its value loads without reading a register (constant, home, label, symbol address), otherwise the index is staged as before |

Measured (PAL/6581, bounds off unless stated): borrowed-base leaf `row` 23 B ->
`lda col / and #7 / tay / lda rows,y / rts` (10 B) where the program is
admitted; `data[seed & 7] = 42` 149 -> 120 B; a two-access program 183 -> 154 B;
the word-loop witness with bounds on 1,109 -> 1,100 B. `none` and the nine
canonical identities are unchanged.

Oracle: `test/rd08/known-array-register-index.spec.test.ts` (21) and
`-vice.spec.test.ts` (12), implementation-blind. One correction round: my
requirement 9 said `none` keeps a pointer form for writes too, but a write at
`none` already uses `sta data,y` with the index reloaded by `ldy`; the two
write/copy controls failed on the unchanged tree and were corrected to that
measured form. Both files then changed only formatting under Prettier
(confirmed by the reviewer against the author's copies). RED on the part A
code: 8 / 21, all delivery; 21 / 21 after. RED was measured on the part A build
from just before its call-scope fix; that fix only narrows which declared-local
pairs part A folds and keeps temporaries' folds, so the one delivery case it
could touch (the plain write, which passes before B1 through a temporary's
fold) is unaffected.

Verification: affected emulator files (the B1 oracle, the construction pins,
the bounds files) 11 files, 373 / 373; host checkpoint green (compiler 275 /
4,664, root 297 / 6,376). B1 versus part A: for both configurations of all
captured inputs, 5,916 successful builds had identical shipped bytes and
construction; the other 181 failed on both sides. B1's effect is shown by the
directed witnesses and oracle, rather than by this replay.

Loop probes (the shapes where a construction compares the reference access by
access): a word-counted loop with `data[seed & 7]` read and written inside it
and after it, a loop with a stable-byte complement candidate, and the borrowed
leaf called from a counted loop, each at `balanced` and `size`, bounds on and
off, against `14119af0`: all 16 builds succeed, none larger (bounds off 191 ->
151, 192 -> 163, 285 -> 274, 212 -> 183; bounds on equal), every selection
change to a smaller construction. The leaf-in-loop shape is pinned in
`test/rd08/register-index-access.impl.test.ts`; host checkpoint green after it
(root 297 / 6,378).

### B1 review dispositions

| ID | Finding | Disposition |
| --- | --- | --- |
| Correctness | Initial review found no issues with the store allowlist and root-less stand-down; it preceded the in-bounds fix | Final-code follow-up and any limitations are recorded below |
| Machine code | Partial audit: `row` matches the expert form (10 B, 18–19 cycles). Y can now end at the ordinal, and omitting pointer arithmetic can change C/V | The audit did not establish that no continuation consumes the old machine state. Store staging residual filed as #243 |
| Platform (TP) | The new branch did not require an in-bounds index; an unchecked out-of-range index on an object near `$CFFF` could move a page-crossing discarded read into I/O | Fixed: the branch requires a proved maximum below the extent, so every access stays inside a confined object; load-bearing test (`data[seed & 200]`). The same question for the older, canonical absolute-indexed paths (present at `none` since before this row) filed as #242. Follow-up: no findings for the revised B1; banking caveat recorded: an unchecked store can change `$01`, so under BASIC banking a discarded read may reach ROM rather than RAM, still with no read-to-clear effect |

### Final-code follow-up

- **Correctness:** Final B1's in-bounds proof and operand selection passed the
  bounded source review. The review flagged one comment: a discarded read can
  reach banked BASIC ROM as well as RAM; the invariant is that it avoids I/O.
  Both specification files were additions; scratch originals were unavailable
  for a second independent provenance comparison.
- **RV-002 (#241):** The affected comparisons require a feasible reference
  and return candidate rejections. This is not itself a hard build failure.
  Adding `let index: byte = input >> 3; touch(); result = data[index];` (32-byte
  `data`, `touch` increments a byte global) after the selection pin's nested
  loops produces a 1,244 B canonical PRG. With retention enabled the low-byte
  candidate fails `Composed main remaining code disagrees`; disabling only
  the rule in an isolated compiler moves its rejection to `Typed access is
  not proved contained in its source object`. Both builds ship the same
  size for that 32-element witness.
  Widening only `data` to 256 elements isolates the cost: retention on rejects
  `closed:low-byte:full` for `Composed main remaining code disagrees` and ships
  1,244 B canonical. Retention off admits that candidate and ships 1,136 B.
  The same 108 B loss occurs for a typed write, a constant-initialized index,
  and a plain byte input. The no-call control ships 1,123 B with either setting.
  This is a reproducible candidate-selection regression, not a build failure.
  The recommended next fix is exact X/Y retained-store correspondence: pair
  the same request and byte offset, require the transfer at its defining
  store, and recheck the call interval and flag proof. A wider span match
  can associate the transfer with an intervening accumulator clobber.
  The subsequent retained-store repair and its remaining scope are recorded below.
- **B1 status regression (major):** In a PAL/6581 build with bounds checks
  off, a real VICE probe saved C/V with an explicit source `asm_php()` after
  `poke($C101, data[seed & 7])`, then read the saved byte through `peek`.
  The inputs set C/V with `$80 + $81` and select index 7 of the array placed
  at `$30FC`. The sum and array byte were `$01` and `$65` in both runs. The
  source saw `$00` for C/V at `none` and `$41` at `size`: B1 removes the
  high-byte `ADC` that cleared those flags. The exact `PHP` and volatile read
  effects are specified in §§2.2 and 3.1 of the intrinsics chapter. Existing
  frame and array oracles did not cover this observation.

The independently authored status oracle
`test/rd08/array-index-status-vice.spec.test.ts` ran before the repair: the
`none` control passed, and `size` failed at the saved-status assertion
(`$41` instead of `$00`). The repair adds a source-status observation fact
to the shared optimizer input. B1 requires the fact to prove there is no
reachable `asm_php()`; if the fact is missing or a save is reachable, it
uses the old address recipe. This conservative scope covers a save in a
caller as well as in the function performing the access, at the cost of
losing some safe fast paths in programs with unrelated status saves. It
does not qualify observations of status captured in hardware interrupt
frames. The independent correctness and design reviews accepted this
explicit-save boundary. Correctness also found two test fixture typing
omissions and a brittle checkpoint locator in the new draft; both were
fixed. Checkpoints now follow decoded instruction boundaries, with assembled
opcodes verified. The final locator reproduced RED on `27d1e771` (size fails,
none passes) and GREEN with the repair (2/2). The prior behavior and no-save
pins passed 78/78 host and 14/14 serialized VICE; the compiler fixture suite
passed 60/60. No existing specification oracle was edited.
Public build probes also confirm that a save in a caller restores a
borrowed leaf's pointer form, while a save in an unreachable function leaves
the leaf on its fast path.
The public closeout corrections are recorded on
[#104](https://github.com/blendsdk/blend65/issues/104#issuecomment-7246786057),
[#127](https://github.com/blendsdk/blend65/issues/127#issuecomment-7246786318),
and [#128](https://github.com/blendsdk/blend65/issues/128#issuecomment-7246786516).
All three issue states remain open.

## Verification (row)

### RV-002 repair (#241)

The user authorized proceeding with the candidate-comparison repair on 2026-11-29.
The acceptance boundary is a retained `STA home` and an exact X/Y reload or transfer
in the same independently bound block. Both layout directions must agree on the
source occurrence, byte of the same private request, and actual instruction interval.
A direct call must leave the retained register and live home alone; the old and new
N/Z observations must agree. The store, call, following instruction and bus accesses
stay in the existing checks. Removed temporary stores and unrelated recipe or
construction changes require their own proof.

- [x] Independently author and run RED on the public selected-construction witness. Six assertions failed on `be6c9c50` as intended: selection, PRG ceiling and retained Y for both read and write.
- [x] Replace the loose X-only correspondence with the exact retained-store check. The store-guard observer consumes the same bound transfer proof. The six new assertions passed, as did 14 related selection tests.
- [x] Run public selection and behavior evidence, adversarial matcher checks and affected existing construction tests; independently review the bounded repair. Targeted checks, both independent fix reviews, both host gates and final VICE replay passed.
- [x] Record measured costs and synchronize the wave board and roadmaps for the green local checkpoint.

Independent review found three ways to accept unequal machine behavior:
indexed endpoints that merely share a base, a callee write through an
overlapping physical home, and a literal reload followed by a later index
clobber before the store. The repair now requires direct symbolic and bound
endpoints, checks actual write ranges over the complete intervening call
graph, and walks backward from a store to its reaching index definition.
The adversarial matcher tests cover both layout directions. These are
hardening of the approved exact-byte repair; existing source and bounds
contracts remain authoritative.

The PAL/6581 `balanced` and `size` witnesses select `closed:low-byte:full`
at 1,135 B for the read and 1,134 B for the write. Each is 109 B smaller
than `be6c9c50`, and one byte smaller than its rule-disabled build.
Both `none` PRGs are byte-identical to the baseline. Boing-ball is
byte-identical in all three measured modes. The retained zero-page store
and call cost 6 bytes / 11 nominal cycles with `TAY`, versus 7 bytes / 12
cycles with `LDY`, excluding the shared continuation and callee. The
optimized programs use 6 B zero page, 2 B stack peak, no scratch, and
1,539 B / 1,538 B reported resident RAM. The final VICE replay seeded
0, 8, 128 and 255 independently for each witness, checked all 80 loop-answer
bytes and 256 array bytes, the touched global, Y and the unchanged SP at
the completion point (8/8). The repair passed the public pins and all
nine matcher tests; those mutations are machine-level controls rather
than observed source-level miscompilations. The earlier no-call witness
still selects the original 1,084 B low-byte artifact. #241 remains open:
this repair does not prove a removed temporary store, re-enable the
declared-local no-call fold, or establish corpus-wide selection identity.

**Task verify:** build and typecheck, directed host/matcher and serialized VICE
tests, then `yarn test:changed --host` and `yarn test` at the local checkpoint.
The complete VICE gate remains required at phase closeout.

### Verification history

| Gate | Result |
| --- | --- |
| Commits | `14119af0` (part A), `39f4ebe5` (B1) |
| Row 9 acquisition and saved-query output guards after the status-save repair | 37/37 across `input-acquisition-output`, `input-saved-query-output`, `optimizer-acquisition-output`, and `optimizer-saved-output` |
| `yarn test:changed --host` on the status-save repair | Passed: 1,360 fast, 1,384 compiler machine, 2 VICE regression, and 6,378 root host tests. |
| `yarn build`, `yarn typecheck`, `yarn test` on the status-save repair | Passed. Compiler 275 files / 4,664 passed and 2 skipped; CLI, language server and VS Code suites passed; root host 297 files / 6,378 passed. |
| Retained-store repair, local checkpoint | Build, typecheck, `yarn test:changed --host`, and `yarn test` passed. Compiler 276 files / 4,673 passed and 2 skipped; root host 298 files / 6,384 passed. Directed VICE suites 31/31, plus 8/8 final read/write probes. Full VICE was not run for this bounded checkpoint. |
| Complete gate `yarn test:full` on `39f4ebe5` | Exited 1. Install, build and typecheck passed; nine identities unchanged; root host 297 files / 6,376 passed; VICE 2,503 passed, 4 skipped, 1 failed (`vic-collision`, #191); two isolated reruns passed 16 / 16 each |
| Emulator claims | VICE-verified / hardware-unverified |

## Deferral expiry

Part A adds a transitive call-crossing fact for Y and X, but the canonical
two-call caller still has the staging that #104 part 2 owns. B1 uses direct
indexing when the borrowed base is known; the exact #104 part 1 witness is
still refused, with admission tracked by #240. #128's remaining 2 B / 3-cycle
window gap is tracked in #238. RV-002's reproduced retained-store cases are
repaired; #241 retains the wider acceptance scope named above. No
expressiveness-ledger row changed.
Other residuals: #239, #242, #243.
