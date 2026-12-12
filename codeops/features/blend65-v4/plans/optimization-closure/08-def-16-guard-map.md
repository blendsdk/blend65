# DEF-16 — original whole-input guards

> **Baseline**: `ef0266958142992afd2bf7e3e06a8037d4503f6d` compiler tree.
> **Compiler checkpoints**: [Six traversal pairs](#combined-compiler-replay) on
> `17570472` include the Room, single-trip and argument-placement changes.
> [The reduced-input fix](10-workload-candidate-evidence.md#reopened-barrier--reduced-lowering-input)
> reopened the barrier at `e8d07722`. The original maximum remains 37.

The [original ST-1–ST-30](../whole-input-cost-closure/07-testing-strategy.md)
and [finite-search contract](../whole-input-cost-closure/03-03-closure-and-modes.md#finite-alternatives-and-termination)
remain the obligations. A mapped check identifies the current verification
owner; only a named current receipt asserts a fresh pass. `rd08` paths below
are relative to `test/rd08/` unless explicitly prefixed. The stopped checklist
remains historical.

| Original guard | Current public check or missing proof | Verified evidence or remaining work |
|---|---|---|
| ST-1 — API and CLI modes, defined answer | `input-size-mode.spec.test.ts`: returned seven via API `none`/`size` and explicit CLI `size` evidence. | Mapped; rerun for mode/entry changes. |
| ST-2 — invalid/injection-like mode, no new output, helper defaults | `input-size-mode.spec.test.ts`: invalid API and CLI modes, check rejecting a build option, helper `none`. | Mapped; separate from ACME path failure. |
| ST-3 — deterministic portable evidence | `input-size-mode.spec.test.ts`: two fresh builds; `packages/compiler/src/services/input-size-frontier.spec.test.ts`: repeated-site clean generations. | Mapped; UUID and host observations keep their original comparison boundaries. |
| ST-4 — fixed Pair forwarding and evaluation order | `input-object-facts.spec.test.ts`: two ordinary forwarding parameters; `input-loop-storage.spec.test.ts`: ordered argument delivery. | Mapped for those shapes; ST-03 owns the separately selected raw argument. |
| ST-5 — differing roots, address taken, unsized/member/opaque | `input-object-facts.spec.test.ts`: differing objects/address-taken entry, crossing/member/unsized and raw-unknown fallbacks. | Mapped. |
| ST-6 — page-cross, raw word wrap and bus footprints | `input-object-facts.spec.test.ts`: crossing field; `input-size-runtime.spec.test.ts`: wrapped word and VIC mirror page crossing. | Mapped; preserve raw count/order and absence of an extra device read. |
| ST-7 — direct returned Pair and observed old destination | `input-object-facts.spec.test.ts`: direct destination and old-state publication; `input-size-runtime.spec.test.ts`: live returned Pair under chained IRQ. | Mapped. |
| ST-8 — overlap, nested results, early exits and alternate interrupts | `input-object-facts.spec.test.ts`: overlapping/nested results; `input-size-runtime.spec.test.ts`: alternate domain and current resource/stack charges. | Mapped for those routes; unproved additional combinations remain generic. |
| ST-9 — exhaustive comparison/AND result and retained A | `input-byte-selection.spec.test.ts`: all byte pairs and linked comparison/AND path. | Mapped. |
| ST-10 — call/load/PLP invalidation and flags | `input-byte-selection.spec.test.ts`: captured values across loads, calls and status; `input-size-runtime.spec.test.ts`: IRQ mutation. | Mapped. |
| ST-11 — canonical Boolean and returned Z only on certified exits | `input-byte-selection.spec.test.ts`: result/branch ownership; implementation proof mutations remain in compiler workspace. | Mapped; preserve retest for an uncertified exit. |
| ST-12 — complement stability and invalidation | `input-byte-selection.spec.test.ts`: stable extremes, raw alias, body write, volatile/zero trip; `input-size-runtime.spec.test.ts`: chained IRQ refresh. | Mapped. |
| ST-13 — word ordinals and ordered nested pairs | `input-loop-storage.spec.test.ts`: eight ordinals and ordered nested pairs. | Mapped; preserve logical word even in a byte/register representation. |
| ST-14 — wider/escaping counters and visible exits | `input-loop-storage.spec.test.ts`: carry past 255, borrow, break, continue, live-out. | Mapped; T-119 adds a separate single-trip exit. |
| ST-15 — eight ordered volatile pairs; retain unsafe fallbacks | `input-loop-storage.spec.test.ts`: eight pairs, early and unknown exits; `optimizer-saved-output.spec.test.ts`: dynamic raw load loop retained. | Saved loop confirmed in the fresh mixed artifact; rest mapped. |
| ST-16 — access-complete lifetimes and shared homes | `input-loop-storage.spec.test.ts`: dead writes, nested scopes and argument delivery; `input-size-runtime.spec.test.ts` and `input-acquisition-nmi.spec.test.ts`: live links and async interference. | The four-profile acquisition link tests and first-slice exact-image alias review pass at `bcca37d0`. Other slices remain mapped for the combined gate. |
| ST-17 — compact startup caller state and no CIA2 PRA/ICR | `input-startup-selection.spec.test.ts`: varied caller P/SP, CPU ports, DDRA, borrowed bytes and stack charge. | Mapped. |
| ST-18 — contiguous and separated borrowed bytes | `input-startup-selection.spec.test.ts`: seven contiguous and discontiguous bytes, safe startup shape. | Mapped. |
| ST-19 — observers, display, opaque initializer and banking | `input-startup-selection.spec.test.ts`: stack-page observer, display dependency, opaque address, mapping and nested status saves. | Mapped; the [T-155 retained frame observer](09-proof-unit-evidence.md#partial-initializer-frame-contrast) separately vetoes startup inlining. |
| ST-20 — NMI at publication, removal and restore | `input-startup-selection.spec.test.ts`: real NMI at named startup boundaries; `input-acquisition-nmi.spec.test.ts`: live acquisition predecessor and callback. | Four-profile acquisition anchors pass. The candidate's independent carry/`RESTORE`, matched-window and IRQ receipts are bound to `bcca37d0`; no external aggregate stack or hardware timing bound is inferred. |
| ST-21 — observed removed/moved homes refuse; disjoint accesses survive | `input-object-facts.spec.test.ts`: captured fields and unknown-address writes; `input-size-runtime.spec.test.ts`: disjoint ordered accesses. | Mapped; repeat the affected reference/candidate interval controls on a shared change. |
| ST-22 — complete B/R/T, padding and honest Unknown | `packages/compiler/src/services/input-size-frontier.spec.test.ts`: complete vectors and evidence validation; `optimizer-acquisition-output.spec.test.ts`: current interval/charge reconciliation. | Both suites pass at `bcca37d0`. The first slice wins on the complete loaded payload; the cycle field remains `unknown` and does not decide the ranking. |
| ST-23 — bounded outer attempts and deterministic full comparison | Loop-bearing public execution, detailed below; a traversal-order probe compares the final decision, cost vector and artifact. | **Unmet:** both orders agree at `17570472` and `e8d07722`. Loop, 32/64 sites and saved make 43 attempts each, acquisition 44 and Room 65. No superseding decision was identified. |
| ST-24 — terminal invariant/fault and last-good retention | `packages/compiler/src/services/input-size-frontier.spec.test.ts`: cancellation, source failure, prior bytes; `src/artifacts/acme.spec.test.ts` and `src/publication/publication*.test.ts` in compiler workspace: assembler and publication boundaries. | The trial-only malformed-prefix, final-observer and startup-layout faults preserve the last-good publication on the compiler diff promoted as `bcca37d0`. The broader assembler and publication controls stay in the combined gate. |
| ST-25 — full acquisition limits and old accounting | `test/rd05/input-acquisition-output.spec.test.ts`; `optimizer-acquisition-output.spec.test.ts`; `optimizer-exact-output.impl.test.ts`. | The affected accounting tests pass across four profiles at `bcca37d0`; the selected PAL/6581 image is 881 loaded / 929 resident B with generated stack 6. The original size limits pass; T-145 expert parity remains open. |
| ST-26 — saved input limits, data and old accounting | `test/rd05/input-saved-query-output.spec.test.ts`; `optimizer-saved-output.spec.test.ts`; `optimizer-exact-output.impl.test.ts`. | Four-profile size/resource limits and the PAL native saved endpoint pass at `bcca37d0`, with the exact saved and excluded-mode pins unchanged. |
| ST-27 — original `none` behavior plus independent `size` and cycle bound | Original `test/rd05/` keyboard/joystick acquisition journeys; `input-size-runtime.spec.test.ts`: released/key/ghost/grounded/invalid/joystick/coexistence/return. | The original 76 cases and the separate `size` matrix belong to the combined gate. Its saved-simple fixture requests `none`; the [separate `size` run](#saved-simple-cycle-control) passed on all four profiles under the original limit. |
| ST-28 — truthful fixed-object/loop debug locations and availability | `input-loop-storage.spec.test.ts`: public location/access ranges; `test/rd09/debug-evidence.spec.test.ts`: version-1 reader guards. | Mapped. |
| ST-29 — legal 72-function rejected reference and feasible selected fit | `packages/compiler/src/services/input-size-frontier.spec.test.ts`: active 72-function, mandatory source failure and rejected-reference controls; `input-object-facts.spec.test.ts`: retained-home observations. | Mapped; no rescue of an unrelated source failure or use of missing intervals as empty. |
| ST-30 — v1 evidence round-trip, invalid alternatives rejected | `packages/compiler/src/services/input-size-frontier.spec.test.ts`: exact version-1 invalid cases, selected/reference vectors and no fabricated attempt field. | Mapped; ST-12 rechecked terminal publication independently. |

## ST-23 — actual attempts versus report entries

The attempt ceiling is disproved on the positive loop witness. The separate
traversal probe below checks reverse-order equivalence and deliberately
puts the eventual winner after an already feasible recipe.

The old contract has `2 × 6 × 3` recipes. RD-08's
[qualified fixed mixed frontier](../rd-08-optimizer/10-phase-5-review.md#explicit-disposition-of-remaining-issues)
keeps an extra seventh loop policy in `sizeSelectionPlans`, for `2 × 7 × 3`
when both axes apply. Its performance and output qualification is evidence
for that current implementation. No decision replacing the original DEF-16
37-attempt ceiling was identified in the plan's admission authority.

The discriminating source uses PAL/6581 `size` with module-level
`let cells: byte[8] = [;0]` and
`for (let i: word = 0; i < 8; i += 1) { cells[i] = byte(i); }`
in `main`. The same source with `place(at: $C100)` disables both compact
startup alternatives and is a narrower control. The ordinary no-loop
inventory cannot distinguish 36 from 42.

Use an inspector `Profiler.startPreciseCoverage` session with call counts
and detailed ranges around exactly one public `buildProject` call per Node
`--no-opt` process. Read
`buildFresh` call-site ranges separately from callee entry counts and retain
the published `.costs.json` decision. The early canonical call site is one
reference attempt; subsequent calls to `closeCanonicalReference` can close
different candidates and do not imply repeated construction of that reference.
Count `closeSharedLayout` passes independently of outer attempts. The
seven-policy witness reaches all 42 base constructor calls; the fixed-address
control reaches 14. A separate Full-only control is
`module Game; function main(): void { poke($C100, peek($D011)); }`.
The 32/64-site controls append repeated typed
`cells[site % 8] = byte(peek($C100));` stores with a literal index for each
site, keeping the eligible word loop.

| Public witness | Base constructors | Outer reference | `closeCanonicalReference` | `closeSharedLayout` | Reported candidates |
|---|---:|---:|---:|---:|---:|
| Ordinary loop | 42 | 1 | 43 | 43 | 42 |
| No-loop / Full only | 2 | 1 | 3 | 3 | 2 |
| Loop plus 32 repeated sites | 42 | 1 | 43 | 43 | 42 |
| Loop plus 64 repeated sites | 42 | 1 | 43 | 43 | 42 |
| Public saved, PAL/6581 | 42 | 1 | 43 | 43 | 42 |
| Public acquisition, PAL/6581 | 42 | 1 | 43 | 43 | 42 |
| Public Ledge Room | 2 | 1 | 63 | 66 | 54 |

No post-frontier construction reached shared closure on the ordinary loop
and repeated-site witnesses. Six earlier-sprite eligibility checks returned
before new construction. The no-loop control similarly had two eligibility
checks and no extra construction. The observed 43 outer attempts already
exceed the original bound without counting any later admission or internal
placement passes.

The public input witnesses also made no post-frontier construction: nine
saved and six acquisition earlier-sprite eligibility checks returned
without another placement (`services.ts:638–644`,
`size-selection.ts:1158–1178`). Ledge Room serves as the positive census
control for later work: 31 complete recipe constructor calls (2 base and
29 follow-on, including the dead-restore wrapper), 1 earlier placement,
16 suffix placements and 14 body placements. They reached
`finishSizeCandidate` 62 times; 54 were reported, leaving **eight
unreported constructions**. There is also one outer canonical reference.
The 66 internal shared-layout calls are three more than the 63 outer
reference/candidate closures. Neither the 54 report entries nor the 66
layout calls is the original outer attempt count.

### Reverse traversal and later winner

On shared checkpoint `b232f564`, a disposable Node loader hook changed only
the order at the public `services.ts` `sizeSelectionPlans` loop. It recorded
every visited recipe and captured the feasible vectors before selection.
The 42 visited IDs were exact reversals in each loop pair; the no-loop
control visited two. The complete reported decision, totals and PRG bytes
matched across directions. Independent ACME 0.97 with `--strict-segments -f cbm`
matched all eight published PRGs.

On the three loop witnesses, forward order first admitted
`direct:original:full`; the selected `closed:original:compact-looped` was
visited at 24 of 42 (19 of 42 in reverse). Vectors below are payload bytes /
resident bytes / reported nominal program-entry range. ZP and scratch are
zero throughout. The loop winners use 3 generated stack bytes versus 2 for
the first feasible recipe. Reported ranges establish selector inputs, not
an independent linked cycle-timing result.

| PAL/6581 `size` witness | First feasible (forward) | Same winner in both orders | Winning PRG SHA-256 |
|---|---:|---:|---|
| Ordinary loop | 707 / 768 / 471–1,380 | 171 / 186 / 100–673 | `bb2e7609a481ff48e91d2aba661ccbd0769e9dccfa07573768a84001cb471812` |
| Loop plus 32 sites | 902 / 963 / 471–1,636 | 366 / 381 / 100–929 | `4ac7734611ab5d23e3f93be4639ef6964a7f5d650ccdfb863b59b3421b12cb22` |
| Loop plus 64 sites | 1,094 / 1,155 / 471–1,892 | 558 / 573 / 100–1,185 | `ef6bdf86ba2be32867a3989925cb2bd85e99f7ea46ec6e93efba96aa20f21ef6` |
| No loop / Full only | 628 / 677 / 439–832 | 628 / 677 / 439–832 | `d561aad8b88e6f6392b389536af73b29845424ad49599d7beb42aa6feb2ff30b` |

This is bounded evidence on the shared checkpoint. The original maximum is
still exceeded, and this result does not close the final mutation barrier.

The Boing Ball palette isolate still reaches 42 base constructors, 43
reference/candidate closures and 43 internal shared-layout calls on a
loop-bearing PAL/6581 `size` control. The 157-byte witness is reproduced
with the eight-byte array **local to `main`**, a `bounded` manifest and
no bounds or division checks. A precise-coverage count enclosed one public build. Its
42 reported candidates selected `closed:original:compact-looped`; strict ACME
matched the published 157-byte PRG
(`4f7a4027c1fb9d272bde6fd1e705b524b57afd53e0d69bc26bfaa1c35f06204c`).
The palette unit does not resolve the construction-attempt blocker.

### Recipe-shape probe on the acquisition first slice

A read-only loader probe counted calls into the real candidate lowerer and
grouped its outputs by emitted block instructions and startup shape, then by
the whole lowered machine representation with the selection evidence omitted.
It did not change enumeration, proof, ranking or publication.

| Bounds-off PAL/6581 `size` witness | Actual constructors | Code/startup shapes | Machine shapes without selection evidence |
|---|---:|---:|---:|
| Ordinary eight-element loop | 42 | 15 | 36 |
| Saved caller | 42 | 30 | 30 |
| Acquisition caller including the wrapping trial | 43 | 28 | 28 |

Both flat-eight policies emit the same instructions on the ordinary loop,
but their complete evidence is not established as interchangeable. On the
saved and acquisition inputs, the flat policies converge to non-flat code
and some other choices converge too. Those equalities were observed **after**
each constructor ran and exclude recipe evidence. Dropping rows on this
basis would not meet ST-23's outer-attempt bound or preserve its exact
selection obligations. The unchanged actual totals, including one canonical
reference per project, are 43, 43 and 44. No pruning or recipe change was made.

### Final traversal and attempt receipt

On `bcca37d098dd5b82ab85042dfc6a27b9d75e5a09`, only base-recipe
traversal order was reversed. All four public witnesses produced identical
complete decisions, cost totals and PRGs in both orders. All eight published
PRGs independently matched strict ACME. Each of the three loop-bearing
cases selected a winner after an earlier feasible candidate. The ordinal
below counts feasible entries in forward order, not all visited recipes.

| Bounds-off PAL/6581 `size` witness | Constructors + reference | Winning feasible entry | SHA-256 |
|---|---:|---:|---|
| Ordinary loop, local array | 42 + 1 | 6 | `4f7a4027c1fb9d272bde6fd1e705b524b57afd53e0d69bc26bfaa1c35f06204c` |
| Saved caller | 42 + 1 | 9 | `0dcf3b28e8c7733734358c463ac9cffa7583a0c3164ad023da53dfc19deca8ec` |
| Acquisition caller | 43 + 1 | 7 | `af529aaad73af3aecb0a5314571ecef340d0e5b6fa8301ca95c7a512ad2fb3fb` |
| No loop / Full only | 2 + 1 | 2 | `d561aad8b88e6f6392b389536af73b29845424ad49599d7beb42aa6feb2ff30b` |

The acquisition count includes the separate admitted clear. Stable ranking
does not satisfy the 37-attempt ceiling. DEF-16 stays open.

The replay on the byte-identical compiler promoted as `ba7e823d` repeated
the four pairs above. Both traversal orders again agreed on complete
decisions and cost totals, with the same four winner IDs, all listed
ordinals and attempt counts, and all eight strict ACME links matching
their public artifacts. AR-P17 did not change the measured DEF-16 result.

### Loop identity reconciliation

On `aebedd8e` the following two one-line `src/game.blend` inputs
reproduce the two historical hashes. All three inputs below are UTF-8
without a trailing newline. The manifest is common; request `size` in
`buildProject`. The original scratch inputs are unavailable, so these
are current reproducible witnesses, not recovered historical source files.

```text
module Game; let cells: byte[8] = [;0]; function main(): void { for (let i: word = 0; i < 8; i += 1) { cells[i] = byte(i); } }
module Game; function main(): void { let cells: byte[8] = [;0]; for (let i: word = 0; i < 8; i += 1) { cells[i] = byte(i); } }
{"schemaVersion":1,"name":"bounded","sourceRoot":"src","entry":"Game","target":"c64-pal-prg-kernal-6581","assetPaths":[],"outDir":"out","optimization":"none","boundsCheck":false,"divisionZeroCheck":false}
```

| Declaration | Source SHA-256 | PRG / loaded / resident B | Generated stack B | Reported clocks |
|---|---|---:|---:|---:|
| Module | `cce75ea49d728267962219490c7dc24d4df8ecb3a1b61bb105de328603f8af85` | 173 / 171 / 186 | 3 | 100–673 |
| Local | `9385a0b9d7b2a574fd7f967636f9cdf2c0837282bcf6b78a8aa5322539ea05b8` | 157 / 155 / 170 | 2 | 66–731 |

Manifest SHA-256 `b00c003c0940afec53be5cd2579246b6ae4461e6f8b8633deaa41ce1bb260699`.
Both inputs use zero ZP and scratch. In four `node --no-opt` runs
the public outputs matched strict ACME. Reversing all 42 visits
left each input's complete decisions, totals and PRG unchanged.
`closed:original:compact-looped` was feasible entry 6 forward and 1
in reverse. Each build reached 42 `closeSizeCandidate` and
`finishSizeCandidate` calls, 43 `closeCanonicalReference` calls
and 43 shared layouts. Both exceed the 37-attempt ceiling.

### Room lower bound under the existing placement rules

Independent challenge found a second obstruction to the 37-attempt
ceiling. A fresh public PAL/6581 `size` build on `20f52c67` matched
strict ACME at 1,189 PRG B,
`596269879d3dd106bdcbc491af7b4112e9aa986412877f98d46cdedc3464d477`.
Each of the 24 `entrant` predicates in
`test/rd05/vic-sprite-cost-reversal.impl.test.ts:212–236` matched exactly
one distinct feasible ID among the 54 records. The 13 body-split parents
are distinct from all 24 IDs; nine of those parents appear in the report.

| Required work with current constructors | Minimum attempts |
|---|---:|
| Protected feasible entrants | 24 |
| Separate ordinary parents supplying the body reservations | 13 |
| Earlier held-tile split reaching the taken-branch page refusal | 1 |
| Canonical reference | 1 |
| **Lower bound** | **39** |

`services/size-frame-delivery.ts:545–578` and
`services/size-held-drawing-tile.ts:79–123` first close ordinary
placements. `services/shared-storage.ts:415–456` requires strictly
reduced fill. The earlier held-tile split must actually reach the
layout refusal in `test/rd06/held-drawing-tile-placement.impl.test.ts:49–78`;
the fresh decision reports that precise reason. The bound is deliberately
weaker than the earlier full census of 63. It applies to this machinery,
not every possible construction algorithm.

Sharing flat and counted recipes when expansion is impossible could
reduce loop-bearing work, but cannot resolve this Room bound. A source
proof would still have to preserve all IDs, refusal order, costs, debug
and proof identities, terminal errors and reverse traversal. A loop with
an eight-trip expandable body alongside an independent four-trip counter
can distinguish register choices. No existing guard authorizes deleting
a policy, skipping a required placement or raising the ceiling.

## Combined compiler replay

**Verified partial — fact.** At `17570472`, each bounds-off PAL/6581
`size` build used one fresh Node `--no-opt` process. The visitor captured
the base IDs and the order of successful insertions into the feasible
map. The second build reversed only the base enumeration. The actual
visits were exact reversals. In each pair the complete decision, totals,
construction counts and PRG agreed. Independent ACME 0.97 with
`--strict-segments -f cbm` matched all twelve publications.

| Witness | Base visits | Feasible / refused rows | Winning insertion forward / reverse | Finished candidates + reference | Shared layouts |
|---|---:|---:|---:|---:|---:|
| [Local array](#loop-identity-reconciliation) | 42 | 6 / 36 | 6 / 1 | 42 + 1 | 43 |
| Saved | 42 | 9 / 33 | 9 / 1 | 42 + 1 | 43 |
| Acquisition | 42 | 7 / 36 | 7 / 2 | 43 + 1 | 44 |
| Full only | 2 | 2 / 0 | 2 / 1 | 2 + 1 | 3 |
| Boing Ball | 2 | 1 / 2 | canonical reference | 2 + 1 | 3 |
| Ledge Room | 2 | 53 / 2 | 53 / 53 | 64 + 1 | 68 |

`finishSizeCandidate` counts the additional acquisition clear and Room
placements. `closeCanonicalReference` gives the total including the
reference. Room reached `closeSizeCandidate` 32 times; counting only
those entries, only the 55 published rows, or all 68 internal layouts
would each give a different answer. Its two recorded refusals concern
startup equivalence and the held-tile taken branch crossing a page.
The [earlier lower bound](#room-lower-bound-under-the-existing-placement-rules)
still applies because the qualified predecessors are retained.

The four original winners retain their [PRG digests](#final-traversal-and-attempt-receipt).
Against the prior local-loop and two caller captures, the only decision
differences were reported cycle endpoints in six, nine and six vectors
respectively. The selected local loop now reports 716–734, saved
657–7,073 and acquisition `unknown`. Treat these as selector inputs.
The separate [counted control](09-proof-unit-evidence.md#ar-p11--applied-startup-admission)
disproves a general upper-bound claim. No new equivalent winner or
requirement for wider mixed selection emerged from these comparisons.

For reproducibility, SHA-256 of UTF-8 compact JSON `[decisions, totals]`
with recursively sorted object keys, original array order, no ASCII escaping
and no trailing newline:

```text
a0528454aa505443ed6ea28643fc5e07e998686d86bd08921ee443e68ff89fbb  local loop
b9aef7d11f67dbbcaad889c63a47d501810758e300ce9bd7a54184d5f2cbc4d7  saved
14131c99d14f5433106cdad79c7c654bde8f9ef45ff5d61c8ad866f72c01b6a0  acquisition
ed58f4010ab3360f0722217b132116ccbef0c167611896773c932b25903b6805  full
60da7a357b078eb0b6ea4057a97f11058136d6bc57f5d58723b6fe1a9b8fc670  Boing Ball
1177c8484efdf2d526caa1456a989f03b916945c6485940cd9907f71a4b402a6  Ledge Room
```

See the [combined workload receipt](10-workload-candidate-evidence.md#combined-compiler-17570472)
for exact selected IDs, profile controls and artifact accounting.

After the [lowering correction](10-workload-candidate-evidence.md#reopened-barrier--reduced-lowering-input),
all six pairs ran again on `e8d07722`. For each of the twelve public
builds, the base visit sequence, winning ordinal, construction and
layout counts, decisions, totals and independent strict PRG matched
the corresponding `17570472` result. The six digests above were
recomputed on both orders and agree. The additional site-count
checks below cover the growth part of ST-23.

### Repeated sites after the lowering correction

On `e8d07722`, take the [module-level array](#loop-identity-reconciliation)
and insert `cells[i] = byte(peek($C100)); ` before the last `}` for
each site, replacing `i` with the decimal site index modulo eight.
The same bounds-off PAL/6581 `size` build selected
`<prefix>:c64-pal-prg-kernal-6581:closed:original:compact-looped`.

| Sites | Input prefix | PRG / loaded / resident B | Reported clocks |
|---|---|---:|---:|
| 32 | `d60f0b59eea1c98c2c4385c29d05a4685c3f678d2208fc8db0b3b9197715a31f` | 368 / 366 / 381 | 930–932 |
| 64 | `1f3a0208224994328be2e22f52b626e28e2cdd64ae25608e7dce8c93a685008f` | 560 / 558 / 573 | 1,186–1,188 |

Both orders reproduced the [earlier PRG hashes](#reverse-traversal-and-later-winner)
and strict ACME bytes. Each has 11 B of uninitialized data, four bytes
of function storage, three generated stack bytes and zero ZP, fill or
scratch. The two directions agree on all decisions and totals for each
input. Both selected the sixth feasible entry forward and first in reverse.
Each run had six feasible and 36 rejected rows, 42 constructions plus
one reference, and 43 shared layouts. Doubling the sites adds no
constructions, but **43 still exceeds 37**.

### Saved-simple cycle control

The twelve original behavior files are the inputs named in
[keyboard tasks 2.1.1–2.1.12](../rd-05-keyboard-input/99-execution-plan.md).
The root classifier assigns one to fast and eleven to serial VICE.
At `e8d07722` their sorted `sha256sum` lines hash to
`b894966fa84cdcfb56ca8b852bacddc7e805102a1515f24d377969a0178020b6`.

The [original ST-27](../whole-input-cost-closure/07-testing-strategy.md)
requires the saved-simple workload in `size` under 100,000,000 cycles.
`test/rd05/source-library-fixture.ts:43` requests `none`, while
`test/rd08/input-size-runtime.spec.test.ts:127–163` uses a different
set of queries. In the isolated proof tree, keep the exact
`input-saved-simple.spec.test.ts` (SHA-256
`7e3e2b394ecbcb1d9e5885aecc63f45ba0ad1b9bd66f3a7309c3115921788d19`).
Change only the scratch helper's `cachedBuildProject` option from `none`
to `size` (helper SHA-256 `740ba3076fe67a318bbbb0b535c761fbda4f2de7d1692b8072452534e01f7ed1`).
Keep the original VICE driver, per-profile limit, 74 answers and 11
preserved snapshot bytes for each of 1,089 observations per profile.

On `e8d07722`, `vitest run test/st27-size/input-saved-simple.spec.test.ts
--maxWorkers=1 --minWorkers=1 --no-file-parallelism --reporter=verbose`
in the proof tree passed **4/4** in 371.82 s. Each VICE session reached
all 1,089 observations within the original launch limit. These are
4,356 checked observations, not an exact clock measurement. All four
strict ACME links matched the independently published PRGs, SHA-256
`eb63bc0170ca04bc7c66696af8da8cd8523f6b6020c632bbd85411ce0ea3306d`.
Each bounds-off `size` build selected `<prefix>:<profile>:canonical`.

| Profile | Input prefix |
|---|---|
| `c64-pal-prg-kernal-6581` | `d27ce705b094d73810679813e5ef9eb6637a3a0a176bd097b7b9b1332e00d61f` |
| `c64-pal-prg-kernal-8580` | `617016bd48bab3f232a8ec4c7d131ce014f942fbaeeac3c140be2aec919a0816` |
| `c64-ntsc-prg-kernal-6581` | `ac080e25c95eb8940db30682ce33b6de3a9a317e92b0242d4ae360d8c338afa4` |
| `c64-ntsc-prg-kernal-8580` | `0738c78bf4f410eb46226941c1d3ff779f1e96b46433869ab95a1ae9da9ad563` |

This two-module repeat-query program costs 1,686 PRG / 1,684 loaded /
1,879 resident B, 31 ZP / seven generated stack / zero scratch B.
Entry-to-return time is unknown. This is a separate workload from
the 703 B saved caller. VICE-verified / hardware-unverified.

## Final gate coverage

The [final run](05-findings.md#final-combined-gate) at `e8d07722` passed
all 15 individually named suites in the ST-1–30 map, both publication
suites and `terminal-failure.spec.test.ts`. This includes the 27 frontier
cases and the separate mode, runtime and startup controls. All twelve
original ST-27 files matched the manifest above and passed 76 cases.
The explicit four-profile `size` replay above remains the independent
cycle-limit check.

ST-23 remains open: the [two traversal orders](#combined-compiler-replay)
agree for these witnesses, but the measured construction counts exceed
37. Suite success covers the mapped cases only. It cannot prove universal
ordering, certify the disputed cycle ranges or discharge other unproved
recipe interactions. Keep the historical plan stopped at 29/40.
