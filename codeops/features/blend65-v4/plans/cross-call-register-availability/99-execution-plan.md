# Cross-call register availability and proved bounds

> **Owner**: [#104](https://github.com/blendsdk/blend65/issues/104),
> [#127](https://github.com/blendsdk/blend65/issues/127),
> [#128](https://github.com/blendsdk/blend65/issues/128) · **Type**: Task
> **CodeOps Artifact Schema**: 1
> **Status**: #127, #128/#238 and #240 delivered. The bounded optimizing X caller and #241 shifted-store and adjacent-stage proofs pass the complete checkpoint. Broader #241 acceptance remains open.
> **Progress**: Parts A and B1 committed; remaining issue and review obligations are tracked below
> **Last Updated**: 2026-11-29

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

### RV-002 continuation: no-call selection and temporary stores

Baseline: `e91a3dd4`, strict scope. The previous correspondence only pairs
retained stores. A throwaway build with just the no-call restriction removed
still changes the published counted-loop witness from 1,084 B on
`closed:low-byte:full` to 1,192 B canonical. Adding a tail indexed read or
write also loses the closed low-byte construction (1,114 → 1,222 B and
1,113 → 1,221 B). Do not ship the restriction removal by itself.

The smallest unit is to identify the unpaired occurrences, distinguish the
declared-local store (still debugger-visible) from an anonymous dead stage,
and extend only the existing exact-byte correspondence if the bound
instructions and closed storage prove the change. A home or register use,
unproved alias, flag observation or unmatched effect is a rejection.
No new analysis pass, public API or change to an existing oracle is in scope.

- [x] Independently author the output oracle for a no-call declared local and record RED. Two transfer assertions failed on `LDY $07`; both closed-low-byte and both `none` controls passed. The author repaired the locator before freeze; no expected values were changed.
- [x] Explain the regression's exact unmatched occurrences and repair their comparison. The old comparison rejected a repeated retained store followed by `LDY`/`TAY` and a counter load whose home changes. The adjacent pair now requires the same retained store pair in the full comparison; tests check both layout directions and reject deletion of that store.
- [x] Re-enable the adjacent declared-local fold and compare selected constructions against the restricted rule on the three PAL/6581 witnesses. Non-adjacent no-call intervals and deleted temporary stores still need separate proof.
- [x] Run directed and host gates, obtain independent reviews, and record the local checkpoint.

The first changed/host gate passed 6,396 of 6,397 root host tests. Its sole
failure was the exact implementation cost pin (`expected 1083 to be 1084`)
after the low-byte construction assertion had already passed. Update only
that measured byte pin in `test/rd08/call-register-retention-selection.impl.test.ts`.
No existing specification oracle changes; both host commands are required
again before committing this slice.

The corrected directed gate passed 13/13, and both `yarn test:changed --host`
and `yarn test` passed all 6,397 root host tests (300 files). The changed gate
passed the selected machine and service areas (2,439 passed, two existing
skips). The full host run passed 4,674 compiler tests (two existing skips),
70 CLI, 21 language-server and 18 VS Code tests. The adjacent slice is 4/4;
this is not a full serialized VICE closeout.

Build and typecheck passed; the two public composition suites passed 12/12
and the directed optimizer and matcher suites passed 20/20. For the new
PAL/6581 optimized fixtures, the debug evidence locates the declared index
at `$07`. Actual ACME bytes at `$0AA4` are `85 07 A8 B9 61 0C` (read)
and `85 07 A8 A9 2A 99 60 0C` (write). They store to the declared home,
transfer A to Y and use Y for the intended distinct array address. Both
select `closed:low-byte:full`: 1,121 / 1,120 PRG bytes and 1,107 / 1,106
code bytes, with 6 B zero page, 2 B stack peak and no scratch. The new
oracle's only post-freeze change wrapped one line; its formatted SHA-256 is
`fa63b1badf24efc41cb5fd9ef840905059f187c04b4d51217c177010dbed5fdb`.

The exact counted-loop pin is **1,084 → 1,083 B**. The adjacent read is
1,123 → 1,121 B and the write 1,122 → 1,120 B. All 18 paired PAL/6581
builds (three witnesses by three goals and both bounds settings) matched
their previous selected construction. Twelve were smaller, none larger,
and the six `none` PRGs were byte-identical. The wider replay did not
finish within its 600-second limit; these counts are the directed matrix
only. Directed VICE passed 98/98. On the actual new `size` PRGs, eight
additional PAL runs with inputs 0, 8, 128, and 255 verified A before the
transfer, exactly one data access, Y and the stored debugger home, the
complete arrays and unchanged SP at restoration entry.

Independent correctness and SFA/ABI reviews found no production defects
within the adjacent slice. The machine review found a remaining comparison
limit: removing an earlier unrelated instruction can shift a repeated store
off its matching slot. The proof then refuses the whole construction rather
than choosing an ambiguous store. This was shown with a synthetic matcher
case; a public-source consequence has not yet been established. This remains
within broader #241 qualification. The correctness review also identified
that the new assembly oracle alone does not establish the store's debug-home
identity. The independent assembled-byte check above establishes that
identity on both witnesses and keeps the frozen assertions intact.

A completed profile replay used the same restricted-rule counterfactual
for read, write and read-after-write controls across PAL/NTSC and both SID
profiles, all three tested modes and both bounds settings. Of 72 paired
builds, 48 were smaller, none grew, and all selected construction IDs
matched. The 24 `none` PRGs were byte-identical. This qualifies that
bounded matrix; it is not a replacement for broader source replay.

For the shifted adjacent case, use only occurrence cuts already proved by
the existing comparison. Locate the store in the ordered streams after
those cuts, then check the original uncut `STA; LDY/LDX` and selected
uncut `STA; TAY/TAX` at their real positions. The final comparison must
still pair the two exact stores. Do not match repeated stores by the
source span alone or by scanning past an unexplained difference.
Deletion of the stage store itself is separate: its original request
must be an actual private temporary, every selected access must be gone,
and the transfer must still take the same reaching A value. Use the
existing dead-stage accounting only after those premises close.

- [x] Match shifted adjacent repeated stores using already-proved original cuts and the uncut windows in all three consumers. Baseline 2 RED and ten passing matcher controls at `da0d0156`. RV-001 reproduced one additional rejection failure: equal position keys could invert the exact store pair. The bound-item fix, both independent re-reviews, 192-pair replay and complete checkpoint passed.
- [x] Admit adjacent deleted-stage correspondence only for an independently bound literal in A and a genuine private temporary. The positive synthetic case went RED before implementation; all 20 final matcher cases and the complete checkpoint passed. A public-source selection witness and wider stage shapes remain open.

**Auto-design — deleted temporary stage.** The independent challenge found
that symbolic operand spelling cannot prove the same accumulator value:
a relocatable address-byte immediate can bind differently. Admit only
equal bound literal loads immediately before the `STA; LDX/LDY` in one
layout and the `TAX/TAY` in the other. The reference byte must have no
other symbolic or physical user, and the temporary must match its original
request and private home. The exact producer and substitute still pair
in `unchanged`. A stage cannot also be removed by another proof or supply
the source-bound home for an indexed-write guard. Wider windows are not
admitted by this proof.

**Task verify:** build, typecheck, new output oracle, affected compiler
observer and machine tests, serialized loop/retention VICE, and
`yarn test:changed --host` followed by `yarn test`.

### #240 and #104: raw reads in the exact unconditional caller loop

The actual #104 source lowers to an empty entry, a literal-true condition with
an unconditional edge, one body, and a dead while-exit. In a scratch build,
loosening the shape guard and allowing fixed-placed reads produced a 683 B
`closed:original:full` PRG and the five-instruction `LDA; AND; TAY; LDA label,Y;
RTS` leaf, both with and without the `input` declaration. The scratch guard
proves neither execution count nor overlap ownership and is not an
implementation candidate. It establishes the reachable win after both
rejections are addressed. The canonical 716 B PRG still uses the generic leaf.

**Auto-design decision:** Prove the single-entry, unconditional raw-read cycle
in each final layout using the existing checked source/block associations and
bound effects. The independent challenge ruled out replacing the shape guard
with static operation counts: one attributed operation can still execute
different numbers of times on different paths. The narrower useful proof
follows the entry and back edge, requires physical fallthrough adjacency,
rejects bypasses, side entries and repeated occurrences, and checks direct
calls and raw bytes in actual instruction order. It needs no general CFG
equivalence pass. This path covers exact fixed reads in CPU-visible ordinary
RAM only. For #240 both bytes must be disjoint from every interval in both
layouts. For the exact #104 overlap, separately require one identical explicitly
placed uninitialized word and its exact BSS interval and rule out any competing
access or bank-changing route. Raw writes, device reads, dynamic addresses and
unproved routes keep the previous rejection and canonical fallback. Raw reads
remain volatile. Confidence: high for the design within this shape; reopen if
either layout cannot prove the actual trace. In each construction, compare one
source-bound occurrence sequence: low read, high read, `row` call, direct
result store, `observed` call and back edge. Separate raw and call lists do not
establish their relative order. Require plain `JSR` to each selected body
and independently prove normal `RTS` to that call's following PC; a tail
continuation or unknown return cannot discharge this proof. The fixed-word
exception is keyed to the entire checked raw read and the same explicitly
placed mutable `word` binding with `entry === null`. A matched interval start
or an initialized global represented as BSS cannot admit either byte. Check
the actual accesses from startup, the loop and each selected callee; any
unmatched volatile or CPU-control effect keeps the fallback. For both
strands, also exclude extra effective and discarded CPU bus accesses to
either byte. In particular a page-fix read can touch `$3200` with
`rows` at `$32FC` even though the two source objects are disjoint.
Keep the cooperative map and the stock handlers; application bank
or vector changes and unknown external entries cannot use the new path.

The positive public acceptance runs on PAL/6581 with bounds off in both
`balanced` and `size`, at most 683 PRG bytes including the load word and at
most 10 bytes / 18 nominal cycles in the selected leaf including `RTS`
(one extra cycle when the indexed read crosses the page). Verify the selected
construction separately from the ACME operands and serialized PRG budget.
Seed RAM after startup and observe full iterations between assembled loop-head
PCs. Use independent `rows[column & 7]` results across page crossing, and
assert no input write. The existing `none` tests stay frozen and its PRG
stays byte-identical.

Denial controls must still build the legal program and show the specific
candidate rejection, not infer which guard ran from a canonical output.
Include a high-byte-only overlap, a bypass and nonreturning or tail-call
route, a competing discarded read, an initialized `word` also placed as
BSS, and raw write, dynamic-address and device cases. Synthetic final
layout faults that structured source cannot express must challenge each layout
in turn, including a moved/duplicated raw byte or call and a false back edge.
Where canonical fallback is expected, compare its actual bytes as well.

- [x] Preflight this bounded unit and freeze separate behavior and code budget tests.
- [x] Qualify the disjoint raw-read cycle with final operand, order and back-edge evidence.
- [x] Qualify the exact fixed-object read and verify the exact optimized borrowed leaf without changing the `none` oracle.
- [x] Run boundary controls, VICE, independent review and both host gates before a local checkpoint. Each selected optimized witness reads `$3200` then `$3201` once per iteration across changing inputs.

The two implementation-blind drafts were run against the existing compiler in
an isolated test directory before any implementation edit. The four output
cases failed on canonical selection, **716 B** versus 683 B, and **23 B**
versus 10 B in the leaf. The two partial-overlap cases built but reported
the prior control-flow rejection. All four runtime cases failed only on the
selection assertion: their VICE checks completed four laps apiece with the
ordered low/high reads, result, returning calls and balanced stack. This is
canonical baseline evidence; optimized candidate verification is pending.
Before freeze the authors corrected the report locator to the requested
goal's `${mode}.whole-program` and kept runtime checks independent of the
selection assertion.

Repository RED on `7838a787`: integration 8 failed / 5 passed, VICE four
selection failures with all canonical behavior assertions passing. Frozen
SHA-256 prefixes: output `40f2a9b8d98f`, fallback `850141c18589`, runtime
`cea297dbb35b`.

An instrumented copy of the existing compiler recorded both final layouts
without changing selection. Both have two empty aliases at the body entry,
ordinary `JSR` sites and the recurring body `JMP`; the dead source exit
retains a separate restoration jump. The reference leaf computes the
borrowed effective pointer and reads with Y zero. The selected leaf uses a
direct indexed read; its potentially discarded page-fix address therefore
differs from the reference's. Compare their bus footprints with precise
separate input domains, not an aggregate-wide indirect envelope. Assembled
before-change `size` and `none` PRGs are byte-identical for the disjoint,
placed, partial, discarded-read, initialized, device, raw-write, bypass
and nonreturning witnesses.

In an isolated compiler copy, a narrow proof matched the source trace and each
bound caller and callee, decoded effective and discarded accesses, and allowed
the same exact whole-word BSS backing only when both layouts proved it. All
17 output, fallback and VICE cases passed. The generated PRGs satisfy the
683 B / 10 B / 18-cycle budgets and the four native cases observe four full
laps each. The dynamic-address control legitimately has different canonical
bytes in `none` and optimized modes at the baseline, so its optimized artifact
uses the measured pre-change hash as its byte oracle. This copy has not been
integrated; the synthetic layout tests, independent reviews and host gates
are still required before claiming delivery.

The integrated compiler emitted **683 PRG B**, down from 716 B, for both
source forms in `balanced` and `size`. Each selected `closed:original:full`.
The leaf is **10 B / 18 nominal cycles**, down from 23 B / 37 cycles; its
`LDA $30FC,Y` adds one cycle on crossing. Zero page drops from 2 B to 0,
resident RAM from 783/785 B to 745/747 B (unplaced/placed input), and stack
stays 2 B with no scratch. Fresh `none` hashes match the earlier pair
(`b0ea40997453…` / `8b7a2442b18c…`).

Build, typecheck, 13 integration cases and the 4 new PAL VICE cases passed.
The existing canonical masked-borrow suite passed 8/8 across the four
profiles with no oracle changes. The synthetic negatives independently
rejected a duplicate raw read, reordered call and wrong back edge in each
layout; the six cases and 23 neighboring service checks passed. Independent
reviews and both host gates remain pending.

First review found three necessary proof corrections under auto-design:
RV-001 limits the index/pointer domain to the exact physical leaf
occurrence; RV-002/SF-002 excludes inline transfers from the executing
startup block and verifies its selected entry address; SF-001/MC-001 checks
direct argument and pointer operands and excludes any intervening physical
write to each delivered address byte up to the call. These strengthen the
existing proof without widening source admission or changing any oracle.
The four new controls failed before the repair and passed after it. Current
build, typecheck, 33 service cases, 13 integration cases and 12 directed
VICE cases are green. Correctness, SFA/ABI and machine-code follow-ups
closed all three findings. The target-platform review found no issue in
the admitted RAM/interrupt boundary. `yarn test:changed --host` passed
1,360 fast cases, 1,065 compiler service cases (two existing skips),
13 integration cases, four serialized VICE cases and 6,410 root host
cases. `yarn test` passed 4,684 compiler cases (two existing skips),
70 CLI, 21 language-server, 18 VS Code and all 6,410 root host cases.
The raw-read unit is **4/4**, VICE-verified / hardware-unverified.

### #104 caller: assembled X-retaining budget

ACME assembled the exact PAL/6581 `none` main instructions as emitted, then
an isolated candidate at the same origin with the genuine `sample`, `query`,
and restore destinations. The original sequence decodes to 41 B / 55 nominal
cycles. The candidate replaces `LDA #$0B; STA $07` with `LDX #$0B; STX $07`
and `LDA #$0B; STA $0BD9` with `STX $0BD9`, decoding to 39 B / 53 nominal
cycles. The two `JSR`s, quality output store, remaining argument stores,
result store and terminal jump are unchanged. This evidence assembles the
instruction candidate only. Two PAL/6581 VICE runs, one with the actual
compiler image and one with only that caller replaced in place, verified
the exact snapshot and borrow homes, ordered `$AC`/`$13` output stores, X
across both calls in the candidate, and unchanged D/I/SP at restore entry.
The replaced caller's two unused bytes remained as padding. The compiler
still emits 41 B / 55 cycles at `none` and a different 22 B / 32-cycle
construction when optimizing. This bounded confirmation does not provide a
general clobber proof or a shipped code win.

A fresh checked build on all four cooperative profiles emitted identical
920 B `none` PRGs with the 41 B caller, and identical 793 B `balanced`
and `size` PRGs selecting `closed:original:full` with the 22 B caller.
`none` / optimized resources are 6 / 4 ZP bytes, 997 / 866 B resident,
2 / 2 stack and 0 / 0 scratch. Assembled optimized caller bytes verify its
two `JSR`s, fixed output stores and restore jump. This is a cheaper
whole-source representation; the precise same-home X-retaining path
above remains a distinct scratch candidate.

A separate checked-source witness keeps address delivery in the selected
optimizing fallback without modifying `none`: declare an uninitialized
byte at `$3302` and make `main` begin with `poke($3303, peek($3302))`.
The fixed raw observation deliberately overlaps that placed object, so the
closed allocation is rejected. `size` selects canonical at 916 PRG B:
the prefix is a direct `LDA $3302; STA $3303`. The distinct fixture with
declared output bytes then has a 40 B / 54-cycle two-call window, ending
at the restoration jump. The 41 B / 55-cycle pin belongs to the original
exact `none` witness. Unlike a dynamically resolved raw write, this fixture
does not give unproved instructions a way to rewrite code or arguments.
This gives the exact X-delivery continuation a public optimized witness.
Keep the cheaper 22 B construction on the original source where it wins.

The separate output oracle has SHA-256
`7275a90f760f4acb5ab95404e0cf0e12ec03900dc34c5056b1cd6291a13e7f8a`.
Before any production edit, all three optimized cases failed at 916 rather
than 914 PRG B, and at 40 B / 54 cycles rather than 38 B / 52 cycles.
The exact generated operands use two high-byte loads in A. The `none`
control passed, and the original input-call oracle is unchanged. The new
oracle checks both call destinations and the actual snapshot and parameter
home addresses separately from the nominal cost.

**Auto-design — retained high address.** The independent challenge
confirmed that the existing call footprint can prove X untouched, but
the existing spill/reload rule cannot prove symbolic address retention.
Use one optional sibling only after the transformed frontier is empty.
The reference remains independently closed; the alternative must match
the exact symbolic rewrite, preserve the complete storage demand, and
pass the normal final handoffs. The only admitted raw read in this
PAL/6581 unit must resolve to the same explicitly placed uninitialized
byte in both layouts. This avoids relaxing the general overlap check.
The second delivery keeps its two original stores and the first callee
must kill the changed A before observing it. Before query, the next byte
load kills the changed A/N/Z; neither callee may touch X and restoration
must replace it before use. Other transformed recipes keep their priority.

- [x] Freeze the separate optimizing-fallback oracle and establish three expected RED cases with `none` green.
- [x] Prove both address deliveries and close the alternative independently in the existing fallback. The frozen four-case output suite, six public selection controls and three directed PAL VICE probes pass. The SFA/ABI fix review cleared SF-001.

**SF-001 — fixed.** The independent reviewer found that unchecked
typed indexing could observe a changed opcode or corrupt another home.
A placed `byte[1]` indexed by a runtime `word` reproduced alternate
selection before the fix. The sibling now requires containment of every
typed place access, including initializers and hidden aggregate destinations,
using the existing ordinal bounds and place checks. The legal unchecked
read and write retain the original canonical build; a contained typed
access still qualifies. Additional public controls decline a second raw
read, an initialized raw home and the non-PAL profile.

The three optimizing goals emit **914 PRG B** (was 916) and the exact
**38 B / 52-cycle** caller window (was 40 B / 54 cycles). Each PAL/6581
VICE run verified the 11 source-derived snapshot bytes at `$0BC7`,
both delivered pointers (hidden `$06–$07`; borrowed `$0BD2–$0BD3`),
and X holding `$0B` before each actual call. The fixed raw marker read
and the three output stores occurred once in order. Quality was `$AC`,
query was `$13`, and the monitor observed the actual SYS return `$E147`
with SP and D/I restored. The frozen `none` artifact and the cheaper
construction for the original input witness remain separate.
The sibling reports 997 → 995 resident bytes, 6 B zero page, 2 B
hardware stack and no scratch. Artifact SHA-256
`599000ab76a07dc2f5606e1dc64f855746d865c21a039adeb04fa94cf0067219`
matched the exact image after the later proof fixes.
The independent emitted-code review confirmed the 38 B / 52-cycle
window from the actual bytes: both `JSR`s and the restoration `JMP`
are charged, but the called bodies and restoration body are outside
the window. The first X delivery costs the same as the A delivery;
the whole saving comes from the second immediate load. Lineage:
qualified expert `2.0.4`, `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`mos-6502-family.md#official-nmos-instruction-and-addressing-grid`,
`MOS-PGM-1976` Appendices B–C. Whole-entry-to-return cycle cost
remains unknown.

On the combined directed run, 29 compiler tests, 20 public integration
tests and 53 serialized VICE tests passed. The 53 include the original
caller oracle on all four profiles. VICE-verified / hardware-unverified;
the complete gate and broader fixture replay are separate.

Correctness found two further issues. **RV-001**: the recorded-call
suffix used the old numeric rank, which can point to an unrelated store
when the selected stream contains the extra stage reload. The caller
now requires the exact matched call and starts checking after its
matched prefix, including any selected-only instructions. The synthetic
reversed-X delivery control distinguishes the old rank from the actual
call occurrence. **RV-002**: ordinary proof rejection and resource
limits keep canonical output; terminal storage, layout and observer
errors must propagate. Test-only forced outcomes through the public
build returned 916 B for a capacity rejection and the original
diagnostic for storage and layout invariant failures, without an artifact.
Both fixes cleared the workspace-only re-review.
After the fixes, build and typecheck passed and so did all 43 focused
compiler tests. The public frozen and refusal cases passed 14/14 in the
combined run. Two composition setup hooks timed out with concurrent
host and corpus runs; the same six tests passed in isolation with one
worker. An overlapping host run also loaded the new matcher assertion
before its paired implementation; that result does not qualify either
tree. On stable sources, `yarn install --frozen-lockfile`, `yarn build`,
`yarn typecheck`, `yarn test:changed --host` and `yarn test:full` all passed.
Both host runs passed 6,432 tests in 306 files, the full run passed all
279 compiler test files and the CLI, language-server and VS Code suites,
and the serialized VICE tier passed 2,517 tests with four skips.
The earlier #191 failure did not recur in this checkpoint.

**Bounded source replay:** Rebuilt 48 distinct standalone RD-05/RD-08
fixtures against `da0d0156` and the final source tree, including the
caller-suffix and error-propagation fixes. On PAL/6581, `none` and `size`
with bounds on and off made 192 paired builds. Eight declined on both
compilers with the same diagnostic codes; 182 PRGs were byte-identical,
including all 92 successful `none` builds. Only the two `size`
configurations of the new #104 fixture changed selection and shrank
(916 → 914 B); nothing grew and no build outcome changed. The replay
matched the earlier post-SF-001 result. Neither replay establishes a
public #241 case.

The exact #128 fixture still emits 231 PRG bytes in all four PAL/6581
`balanced`/`size` and bounds combinations. The assembly confirmed
`STA $03; TAY; JSR touch` before `LDA #$2A; STA data,Y`, and `.debug.json`
identifies `$03` as `column`'s home. #238 must replace that debug location
with a proved register range before removing the remaining 2 B / 3-cycle
store or updating SFA.

### #238 candidate-only register location

The independent design challenge identified an existing path through storage
projection and published register locations. Use the existing retention rule
and bind an exact candidate witness to the original local request, selected
transfer, preserving call interval and final indexed use. Keep the spill in
the optimized canonical reference. The candidate can omit it only when no
other access needs the home anywhere in the program; a surviving bounds
check, other read, escaped address or unproved call keeps the spill. The
same candidate proof must inform SFA projection, the observer and debug
publication. Do not infer the declaration from the physical address, and do
not create a dummy selected home for the store-guard observer.

The existing register availability format can describe `column` in Y. Its
range starts after `TAY`, includes the `JSR` and the indexed `STA` at
instruction entry, and ends at the last proven live use or an earlier
clobber. It does not describe callee or interrupt PCs or bypass paths.
Recheck final instruction occurrences before publishing or admitting any such
candidate. The reason to carry a small explicit witness is that `TAY`
has no storage operand and a source span alone can match multiple machine
occurrences. No new public format or general availability pass is proposed.

First qualification probe: separately verify the selected `size`, bounds-on
PAL/6581 build at 4 B / 8 nominal cycles for `TAY; JSR touch`, the real
`column`-in-Y ranges, and the absent home. Then verify both optimized
goals and bounds settings and compare `none` unchanged. This slice still
needs preflight, independent tests and executable proof; no reduction beyond
231 PRG bytes is claimed.

The minimum unit is one selected mainline local with one definition, one
read, and one same-block call and indexed-write continuation. Start from the
exact retained-store proof, and omit the selected store only on an
allocation-independent recipe. The witness names the original request and
source definition, the transfer, the direct call and the indexed consumer.
Storage projection removes only an original request with no remaining
symbolic operand, address or memory-effect use anywhere. Final admission
checks the reference store and the exact selected transfer-to-use region,
including the bound callee and matched index/value/store. A distinct read
or write of the local, callable/interrupt ownership, a live status observer
or a proved-to-clobber Y call leaves the existing route. Start with Y and a
typed byte store; the issue's X extension can reuse the representation only
once a witness exists.

Preflight found two missing handoffs. The existing retained-store comparer
requires stores and homes on both sides; its composed runtime-store guard
cannot cover this home-free, original-loop construction. Require the
home-free witness directly in `validateSizeObservers` before the tuple can
win. Reuse bound occurrence and register-window checks. Resolve the actual
reference home and encoding independently of the current published
optimized construction, match the reaching accumulator definition and
typed source use, and require the selected request and home to be absent.

Do not leave range representability to post-selection packaging. Use the
existing `machineFunctionSegments` mapping on the same final ordinary
function before admission. Require one exact segment for each instruction
entry from after `TAY` through the indexed store, all in the same source
context and without bypass entries. Resolve the original symbol from the
existing original inventory. The debug publisher uses those same
coordinates and the existing register location format. Missing or
unrepresentable evidence rejects the candidate while the reference can
still serve as fallback. These checks need no new debug schema, pass, or
post-selection retry.

The rebuilt `size` reference really uses `STA column; JSR; LDY column`,
while the currently winning `closed:original:compact-unrolled` uses
`STA column; TAY; JSR`. Both reach the call from the same direct load and
three accumulator shifts, and both immediately deliver literal 42 through
the same typed Y-indexed `STA`. This distinguishes the reference
comparison from a diff against the current winning construction.

The implementation-blind output draft reproduced **six expected failures**
in a scratch suite: all three optimizing goals at both bounds settings
emitted 231 B, retained the direct `STA` before `TAY`, and placed `column`
in memory. Both canonical `none` hash controls passed. This proof does not
yet include the serialized runtime draft or production regression run.

An isolated build that removed only the known store and request measured
**211 PRG B** in all three optimized goals, with `closed:original:compact-looped`
winning over the previous compact-unrolled construction. The one-byte
zero-page reduction (2 B to 1 B) changed the startup choice; do not credit
the whole 20 B to the two-byte store. Resident RAM measured 249 B to 227 B,
and stack stayed 3 B with no scratch. `none` stayed at 259 B. This scratch
copy did not publish the required debug location or run the new final
proof; it is opportunity evidence only.

The integrated implementation passed build, typecheck, 18 output and
fallback cases, 14 focused implementation cases and 52 serialized VICE
cases. Independent emitted-code review then found **MC-001**: with no
borrowed BASIC bytes, `compact-looped` skipped the saved-status reload
before `main`, leaving I set even when the caller entered with I clear.
The 211 B artifact is invalid; the existing behavior oracle observed D/I
only from `main` onward and cannot catch this. Under auto-design, correct
the shared constructor's no-capture path to emit the existing status
handoff inline. The scope is the proved defect exposed by this candidate,
without new startup policy, storage, or oracle edits. Freeze and reproduce
the incoming I=0/I=1 and D=1 VICE regression first, and remeasure the
assembled PRG after the repair.

Correctness review found no production defect in the local proof. Its
minor oracle note is addressed by comparing the complete actual half-open
Y ranges separately, with the frozen entry-PC assertions intact. SFA/ABI
review found no issue at the request, machine and debug handoffs.

After repair, the public PAL/6581 builds in all three optimized modes
emit **219 PRG B** with bounds checks on; the frozen output suite also
passes with bounds off. The exact call/consumer bytes are
`A8 20 B6 08 A9 2A 99 DA 08`. The debugger publishes Y over
`[$0881,$0884)`, `[$0884,$0886)` and `[$0886,$0889)` in the same caller
context. The 259 B `none` PRG retains its exact hash. Against the prior
optimized winner, whole-artifact costs are
231 → 219 PRG B, 249 → 235 resident B, 2 → 1 ZP B, 3 stack B and no
scratch. The exact `STA zp` deletion accounts for 2 B / 3 cycles;
the no-borrow startup accounts for the other 10 B.

The final startup tail is `BA E8 BD 00 01 48 28 D8` (8 B / 17 cycles).
The independent startup oracle exercised both incoming I values with D
set: `main` sees I preserved and D clear, and the real SYS return restores
I, D and SP. The repaired artifact passed the original six runtime and
eight output cases. Eighteen focused implementation cases pass, including
the companion full-range check, foreign/missing witnesses, a clobber,
an interior entry that cannot be represented, and a second source use.
The emitted-code and target-platform fix reviews closed MC-001. The first
changed/host gate then passed 6,412 of 6,418 root tests. The six failures
were two implementation cost/selection fixtures that pinned artifacts
without the required status handoff. Re-assembly verified the same
closed loop shapes and the eight handoff bytes: the borrowed-index
fixture is 183 → 191 B with a goal-dependent compact variant; the
continued callee is still 126 B with identical looped and unrolled
costs; the entry continuation is 191 → 199 B. Only those implementation
pins were re-derived. Both host gates passed all 6,418 root cases on
rerun. `yarn test:changed --host` also passed 1,360 fast, 157 layout,
1,384 machine, 1,073 services (two existing skips), 113 storage, 25
directed integration and seven serialized VICE cases. `yarn test`
passed 4,692 compiler cases (two existing skips), 70 CLI, 21 language
server and 18 VS Code cases. The three frozen oracle hashes are
unchanged. #238 is **3/3**, VICE-verified / hardware-unverified.

- [x] Finish scoped preflight, freeze output/debug and behavior oracles, and establish RED on the current compiler. On `ab8fe3b8` all six optimized output cases failed for the expected spill, size and memory location; both `none` controls and all six serialized behavior controls passed. Oracle hashes `5f10d318c745…` and `640ecff3f337…`.
- [x] Carry one witness through cleanup and storage projection, then independently recheck it with both actual layouts before publishing Y ranges. The frozen startup oracle `f74b56e2e3bf…` reproduced MC-001 at main entry with incoming I=0 and passed after repair and independent review.
- [x] Verify `TAY; JSR` fits 4 B / 8 nominal cycles with no memory home; check exact range boundaries, fallback, E2E behavior, canonical identity and both host gates.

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

Part A adds a transitive call-crossing fact for Y and X. The PAL/6581
optimizing fallback now reuses the high address in X; the original
canonical `none` caller still has its original staging. B1 uses direct
indexing when the borrowed base is known; #240 now admits that leaf on the
exact loop in the optimizing modes. #238 removed #128's remaining
2 B / 3-cycle spill. RV-002's reproduced retained-store cases are
repaired; #241 retains the wider acceptance scope named above. No
expressiveness-ledger row changed.
Other residuals: #239, #242, #243.

## #241 public proof: pair table and cross-call lookup

**Verified on ordinary source** at `6088b08d`: the retained-store correspondence
admits a production `size` candidate that is **74 PRG bytes smaller** with bounds
checks off and **73 bytes smaller** with them on. The earlier composition fixture
was reduced to one pair-enumeration loop nest and given a lookup table with
defined entries on both sides of a page boundary.

The exact `src/game.blend` source is:

```blend65
module Game;
place(at: $3400) let answers: byte[80] = [; 0];
let input: byte = 4;
let stop: byte = 0;
let result: byte = 0;
place(at: $35FC) let data: byte[256];

function touch(): void {
  stop += 1;
}

function main(): void {
  data[0] = 11; data[1] = 23; data[16] = 89; data[31] = 199;
  let output: byte = 10;
  for (let column: word = 0; column < 8; column += 1) {
    for (let other: word = column + 1; other < 8; other += 1) {
      answers[output] = byte(column);
      output += 1;
      answers[output] = byte(other);
      output += 1;
    }
  }
  answers[66] = output;
  let index: byte = input >> 3;
  touch();
  result = data[index];
}
```

Public `buildProject` used entry `Game`, target `c64-pal-prg-kernal-6581`,
ACME 0.97, and identical source and options in paired builds. The only
counterfactual was in a disposable copy of the compiler: remove the reference
and selected map entries for the single proved `STA`–`JSR`–`LDY` occurrence in
`foldedRegisterReloads`. The test asserted that at most one fold in each
comparison crossed a `JSR`; it left lowering, the other proofs, and candidate
ranking intact. With that one correspondence removed, the `low-byte` and
`mixed` constructions report `Composed main remaining code disagrees`; the
public build succeeds with the canonical fallback.

| Mode | Bounds checks | Without that correspondence | Production | Resident RAM |
| --- | --- | --- | --- | --- |
| `size` | Off | 1,102 B, canonical | **1,028 B**, `closed:low-byte:full` | 1,504 → 1,421 B |
| `size` | On | 1,118 B, canonical | **1,045 B**, `closed:low-byte:full` | 1,520 → 1,438 B |
| `none` | Off | 1,120 B | Byte-identical | 1,521 B |
| `none` | On | 1,138 B | Byte-identical | 1,539 B |

Lengths include the two-byte PRG load address. Both `size` layouts use 2 B
of zero page, a 2 B generated stack component, and no scratch. `none` uses
no zero page. With bounds off, `main` falls from 208 to 134 code bytes. The
look-up window is one byte and one nominal cycle shorter on both page paths:

```text
Fallback:   STA $03;     JSR touch; LDY $03; LDA $35FC,Y
Production: STA $03; TAY; JSR touch;         LDA $35FC,Y
```

The other 73 payload bytes come from choosing the smaller loop construction.
The physical lookup uses `$35FC`, `$35FD`, `$360C`, and `$361B` for the four
directed indices. VICE 3.10 ran both exact bounds-off artifacts for inputs
0, 8, 128 and 255. All **8 observations passed**: results 11, 23, 89 and
199; all 80 answer bytes; 59 ordered traced stores per run (56 pair bytes,
the final count, `touch`, and the lookup result); balanced SP; and real SYS
return with the original I/D and CPU-port state. **VICE-verified /
hardware-unverified.** The existing composition and selection suites passed
13/13.

Bounds-off PRG SHA-256: fallback
`04e770e2be4434cd36b95787ef74f0a862ac763351d64f9eac44120645355960`,
production `7afe684dac07f6ab5bdda0d0bc04cbaa749775698bb9fecb1287c47922d2b56e`,
and `none` `606661e773abb7b17310662fac3860c2f00a6fa518c46033dc7222f367ff43e2`.
This witness isolates the retained store across a call. The later shifted
repeated-store and deleted temporary substitutions have separate proof
obligations and are not exercised by this win.

Authority: Specification 4.0 and expert skill `2.0.4`, content
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`;
[behavior and cost oracles](../../../../../.agents/skills/blend65-domain-expert/references/il-and-optimization.md#two-oracle-proof)
and [6510 status and register effects](../../../../../.agents/skills/blend65-domain-expert/references/mos-6502-family.md#status-flags-as-dataflow),
`MOS-PGM-1976`.
