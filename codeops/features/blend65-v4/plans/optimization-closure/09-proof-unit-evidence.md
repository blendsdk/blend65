# Proof-unit execution evidence

## T-135 — Nested argument overwrites the outer formal

On `bcca37d0`, a normal call to
`deliver(byte(peek($C100)), adjust(byte(peek($C102))))` misdelivers the
first sample in PAL/6581 bounds-off `balanced`, `speed` and `size`.
`adjust` returns its byte plus one; `deliver` writes both arguments to
`$C120/$C121`. Specification 4.0, Chapter 06, requires left-to-right
evaluation and preservation of the already evaluated values. The previous
conditional-join contrasts remain upstream refusals.

The shared optimized image loads `$C100` and writes `$02` at `$0840`,
then loads `$C102` and writes the same `$02` at `$0845` before calling
`adjust`. `deliver` reads that overwritten byte at `$084C`. The public
memory record puts the two formal requests in the same one-byte overlay.
That overlay is valid with the caller stage retained; early delivery makes
the two values live at the same time.

A bounded host instruction walk starts at actual `main`, uses binary
arithmetic, checks both source reads in order and stops after the two
source writes. It does not exercise startup, hardware interrupt arrival
or BASIC restoration. Strict ACME matches each published artifact.

| Case | Complete PRG | Output for inputs `$21/$65` and `$A7/$FF` |
|---|---:|---|
| Current `none` | 677 B | `$21/$66`; `$A7/$00` |
| Current `balanced`, `speed`, `size` | 124 B | `$65/$66`; `$FF/$00` |
| Diagnostic refusal of early delivery across an intervening `JSR` | 136 B | `$21/$66`; `$A7/$00` in all three optimized modes; `none` byte-identical |

The incorrect optimized digest is
`284e78d9ed2ccaa05de53e2a9eba9f0e6ec34d1768dffc695641373876900041`;
the diagnostic guard digest is
`516b77c6b2161b0f4893c0bb2914862627cd3f238ee4113037ef0776417adb1b`.
The guard was applied only inside a disposable process. The 12-byte
increase is relative to incorrect code and is not an expert comparison.

The independent author supplied the [off-discovery behavior oracle](early-raw-argument-delivery-vice.spec.test.ts.txt)
without reading implementation or emitted output. Its SHA-256 is
`812f2187bd66ca30d0e5bccb43d92f5f37e9eccf751df8a3201057e617f8c4f1`.
Isolated Vitest collection found all four modes. The exact frozen
source and ordinary fixture defaults reproduce the same four PRG hashes
and resolve the linked `main` and restore labels.
Serial VICE RED ran the byte-identical frozen test outside discovery on
`bcca37d0`. Both `none` cases passed. In each of `balanced`, `speed` and
`size`, VICE reached the output comparison and returned `$65/$66`
instead of `$21/$66` on the first input. No optimized failure was a
setup, discovery or timeout failure. The separate cost witness remains
open.

After adding only the AR-P17 call-window check in the isolated compiler,
the byte-identical frozen test passed all four modes in serial VICE
3.10, with both inputs per mode. The isolated compiler's two focused
cleanup and rule suites passed 25 tests. The candidate source file
`packages/compiler/src/machine/optimization-argument-delivery.ts` has
SHA-256 `4a8e2e8b4db85ea34e7d95ecccb90465cbeae354eb78b31bf6fc0b77c635e3fc`.
The runtime claim covers this PAL/6581 fixture: VICE-verified /
hardware-unverified.

On the isolated `size` link, `main` stores the first raw sample in
`$088C` before the nested call. That call still reads its formal at
`$02`. After the return, `main` preserves the returned byte at `$088B`
and marshals from those two stages to `$02/$03`. At `$0858`, `deliver`
reads and writes the two source outputs in order. The original sibling
overlay at `$02` is still legal because the two formal lifetimes no
longer overlap.

The independent SFA/ABI review confirmed that a per-producer `JSR` veto
retains the original late marshal across a call and introduces no stack
save or storage request. It also identified a separate proof gap in the
remaining no-call rewrite: a different logical request can bind to the
same byte in the moved store's window, and the removed last `LDA` can
change A/N/Z. The later reversed call below reaches the flag hazard;
the bounded nested-call repair does not close the general alias proof.

A separate PAL/6581 `size` probe tried two consecutive raw reads, two
source forms for a later raw read through `$C200 + index`, and a later
typed array read masked to `0..7`. The straight and typed-array cases
retained direct formal stores at `$02/$03`. Both raw-index cases retained
the public canonical predecessor after the raw-address proof refused.
Their generated pointer occupies `$02/$03`, while the formals occupy
`$04/$05`. These are passing separation controls, not evidence that
unproved no-call aliases can never occur.

The exact isolated compiler passed all seven existing serial tests in
`call-return-linkage-vice.impl.test.ts` and `input-acquisition-nmi.spec.test.ts`.
The latter reached live returning NMI and acquisition links on all four
cooperative profiles. Strict ACME matched the isolated compiler's PRGs
for all four nested modes and the unchanged straight-line, saved-input
and acquisition images. The shared source and live additive test match
the verified isolate byte-for-byte, and independent correctness review
cleared the applied files. The shared build and typecheck passed. The
additive test is discovered only in the serial VICE tier.

The process-only `JSR` guard was also compared against the unchanged
compiler for four PAL/6581 bounds-off `size` builds. In each pair, the
public PRG bytes, reported resource totals and selected recipe were
identical: saved input **703 B**, acquisition **883 B**, Ledge Room
**1,189 B** and Boing Ball **7,169 B**. This scoped check establishes
workload sensitivity for the diagnostic guard, before a production
diff or serial qualification.

On the frozen nested fixture, the diagnostic `size` guard builds at
134 loaded / 142 resident B, 2 zero-page B, 3 generated stack B and
zero scratch B. The emitted stack peak is unchanged. The reported
73–195-clock interval is the compiler's nominal program-entry estimate,
not linked elapsed timing. A straight-line variant with no nested call
keeps its 113-byte PRG and reports the same complete resource and cycle
totals on both builds.

The machine reviewer separately priced the stage-free final marshal:
the first value stays in its caller stage, and the final nested result
goes straight from A to its formal. The original 13-byte, 18-clock
marshal becomes 7 bytes and 10 nominal clocks when the reached callee
overwrites A/N/Z before use, or 9 bytes and 13 nominal clocks when a
final `LDA` restores the exact entry state. Independent strict ACME
linked complete scratch images at **130 B** (SHA-256
`29b41180b167cad33a6e75cf2a422f615fafe2e6f1151019fe8c4d5ce05c321a`)
and **132 B** (SHA-256
`4267a93d88187ffdfc45bfe00c84aa141f769016a7618cf6ca37f75df5c062b8`)
against the correct 136-byte compiler image. These prices do not
establish a public candidate, resource certificate or VICE replay.

### Nested result — cost RED and fallback

The independent author used Specification 4.0 FN-10, the two byte reads
and outputs, the NMOS cost target, the qualified control hashes and
public fixture signatures. The [frozen host source](early-raw-argument-delivery.spec.test.ts.txt)
has SHA-256 `0778c4af6712d15b17bb24a85095d2fd47ccaba5a46401d1490dbafc41f6be72`.
On `20f52c67`, a byte-identical isolated copy at the planned path ran with
`vitest run --root "$proof" --no-cache --testTimeout 120000 --reporter verbose test/rd08/early-raw-argument-delivery.spec.test.ts`
using the ordinary public fixtures. The three PAL/6581 bounds-off
`size`, `speed` and `balanced` failures were **136 > 130 PRG bytes**,
each after byte accounting. `none` and the three flag-reading controls
passed. Shared tier enumeration found only the existing serial behavior
test. The test deliberately checks both output pairs without demanding
an `RTS` from a void function that continues into startup restoration.

In the six ordinary recipes, the selected `closed:original:compact-unrolled`
body keeps the nested result in the private `v4` request after `JSR`.
The reference and selected body both load it again after copying the
first stage. At the final placed call the outer formals are `$02/$03`
and the first stage is `$088C`. A process-only refusal of all three
Closed recipes selected `direct:original:compact-unrolled` in each
optimized mode on both sources. All six strict ACME links retained
the corresponding incumbent exactly: 136 B for the nested case, and
138 B, SHA-256 `d218c64dd509ae1104663be1b2faeeca02dba08158e9b70d432e9faf95905084`,
for the callee beginning with `PHP`. This proves availability of those
fallback bytes, not a reached rejection by a new delivery guard.

### Nested result — placed guard contrast

On `20f52c67`, the independent design challenge identified the existing
Closed/Original construction as a way to price this change without losing
the staged Direct or canonical forms. In a disposable process, after the
inner `JSR` only, replacing the private result save and late reload with
`STA second; LDA firstStage; STA first` gave the following strict links.
The source is the [frozen host fixture](early-raw-argument-delivery.spec.test.ts.txt),
PAL/6581, bounds off. These are measurements of a proposed instruction
window, not an admitted compiler change.

| Construction | PRG / loaded / resident B | ZP / generated stack / scratch B | Reported entry clocks |
|---|---:|---:|---:|
| Correct staged incumbent | 136 / 134 / 142 | 2 / 3 / 0 | 73–195 |
| Direct result, `closed:original:compact-unrolled` | 130 / 128 / 135 | 2 / 3 / 0 | 73–187 |
| Leading `PHP` refused, `direct:original:compact-unrolled` | 138 / 136 / 144 | 2 / 4 / 0 | 73–202 |

The general observers alone also accepted the unsafe 132-byte `PHP`
contrast `a490c77c7126479d81b69078ecad0f025d6233eab5496d6db1bae035bb044d01`.
The composed low-byte path has no nested loop to inspect here. A second
probe used `side` and `body` for each placed construction at
`validateByteWindowObservers`. Both raw loads belong to the independently
discharged effects set. `continuationCall` matched the source's final
call to the actual fallthrough on each side. Starting `continuationsIgnoreState`
at the receiving entry with A/N/Z changed succeeds at its `LDA` and
refuses at its `PHP`. All three Closed startup variants reached this refusal
in **each** optimized mode. In `size`, `speed` and `balanced` the positive
strict links all yielded
`7c79d6772ed7b367d0fbeb87eb18fd256e6492e0a908d7333424826a912e0244`;
the three negatives retained the exact `d218c64d…` incumbent above.

In the shorter link the inner and first formal still overlay `$02`,
the second formal is `$03` and the live first sample stays at `$0885`.
The inner result location is `a`. Existing projection drops the last
stage, whose `v4` identity survives in the original inventory. The first
stage's `v1` has different request classes on the two sides. Match its
source occurrence and owner independently, not request-string equality.
The measured change is six loaded bytes, one additional resident byte
released and eight nominal clocks per final marshal. The entry estimates
have the separate accounting limits below.

The probe used a known fixture. Production still needs source-derived
eligibility, exact inner result and outer formal bindings, sole-use and
private-stage proof, actual disjoint byte windows and complete effect
order. It must keep the intervening-call veto and exclude malformed
trials from lowering and startup-data fallback. This probe cannot establish
those conditions, a genuine production refusal or runtime equivalence.

The pre-cleanup trace of the `compact-unrolled` Closed trial confirms
the same seam in the positive and the leading-`PHP` control. There are
six operations in the main block: constant/read twice, then the nested
and outer calls. Immediately before appending the outer call, the
emitted prefix ends in `STA innerFormal; JSR inner; STA v4`. The outer
marshaller supplies `LDA v1; STA formal1; LDA v4; STA formal2; JSR outer`.
Both input values are one-byte storage values. Before the new trial,
the final canonical body has the first and result stages at `$0AD3`
and `$0AD4`; the selected body has them at `$088C` and `$088B`. Both
use `a` for the sole ordinary inner result and both final outer calls
are fallthroughs. This confirms the producer placement proposed by
the independent challenge without assuming a surviving outer `JSR`.

### Reversed call — observed status is a separate obligation

Swapping the adjusted argument to the first position leaves the second
raw producer **after** the only nested `JSR`. A leading `PHP` now has
different live inputs even on the pre-existing no-intervening-call route.
With no stack read the strict `size` links are 132 B
(`4b8aa572a3247724695f055ebbe81c02035223b071714dfd3792ddb8549c82ad`)
versus 138 B with only the final retarget inhibited
(`b74cc6117f252ab3d6e95fb2c671f48f9eee427e719ca4a043358aec2404e012`).

Add `poke($C122, peek($01F6));` immediately after `asm_php();` and
balance it with `asm_plp();` after the two argument writes. The raw stack
read selects the optimized canonical fallback with full startup: the
entry `PHP; PLA` balances before `main`, and `deliver` is a fallthrough.
The discriminating slot is **conditional on actual S at `PHP`**. The
earlier `$01F5` contrast assumes a different entry S; it is not evidence
of a source observation at S=`$F6`.

| PAL/6581, bounds off, `size` / `balanced` / `speed` | PRG / loaded / resident B | SHA-256 |
|---|---:|---|
| Public canonical, last load is first stage | 676 / 674 / 728 | `44fc79e0dc85290c8162f4243b618042209efdc821dba27259c2d85153ee99fa` |
| Process-only late marshal, last load is second stage | 682 / 680 / 734 | `cebbb2b18b8f06ea1a9fece261ca66ff21712f1db2853371b15f1fda32934933` |

All six strict links matched, with 2 ZP / 3 generated stack / 0 scratch B.
`$FF + 1` wraps to zero. For inputs `$FF/$80` the last `LDA` therefore
leaves N/Z bits `$02` instead of `$80`; `$7F/$00` reverses those bits.
Neither `STA` nor the fallthrough changes them. The independent semantic
review requires preserving this particular observed status under R8.27
and Specification 4.0 §12.2.2. FN-10 does not promise that arbitrary
callers pass the last argument's N/Z. Check the actual S, pushed byte,
raw effects and restored status before claiming runtime evidence. A
candidate-only guard cannot fix this canonical route.

The independent author supplied two additional off-discovery cases
without reading compiler sources, assembly or the other tests:

| Case under `test/rd08/` in the isolated tree | Frozen SHA-256 |
|---|---|
| [Linked status fallback](early-argument-status.spec.test.ts.txt) | `1a2d0c4ad73a1df17d09bad419bf41815d9712c03677dad97442ba3e689a1ce0` |
| [Saved byte and effect order](early-argument-status-vice.spec.test.ts.txt) | `e6cbde8bf62a2e6368cd7710019af476db49890a7613d6eed48b9f3e3f400345` |

Both use the exact `$01F6` source above. On `20f52c67`,
`vitest run --root "$proof" --no-cache --testTimeout 120000 --reporter verbose test/rd08/early-argument-status.spec.test.ts`
failed all three linked cases. Reading the required 16-byte suffix
before `deliver` finds the `$C102` operand in a supposed private slot:
the actual suffix is **six bytes shorter**, not a real allocation of
the raw address as storage. The separate serial source collected three
mode cases. It checks the actual slot, both input polarities, full
represented status, raw access order and caller return.

### Shared status guard — isolated qualification

The isolated cleanup source has SHA-256
`7d72ad1a8ab67ce5f2a941b06fa47dec52436b73be125ed79eca6b43eb455b7d`;
the adjacent implementation test has
`911e5d30410b762d985432d3f45c4f90484dcec4a1620c395db606547c98601d`.
The guard decides pairs in execution order, ignoring only removals
already committed. The last reload survives unless A/N/Z already agree
or the receiving entry overwrites all three before use. The proof looks
past a removable parameter copy and independent Y initialization. A
storage load at the caller's entry or a receiver entry load can disappear
when an internal edge forwards a previous load. The caller mutation
reproduced three instructions instead of five before the correction.
All twelve directed mutations passed after both predecessor checks.

All **24** strict links matched the preceding isolated images on the
final source revision. The table gives PRG bytes; the final column counts
the exact `size` decision rows. Decisions and totals also compared equal.

| Input | `size` | `speed` | `balanced` | `none` | Rows |
|---|---:|---:|---:|---:|---:|
| Reversed, stack-visible status | 682 | 682 | 682 | 685 | 3 |
| Reversed, ordinary receiver | 130 | 130 | 130 | 677 | 6 |
| Two disjoint plain samples | 113 | 113 | 113 | 664 | 6 |
| Nested second argument, before AR-P21 | 136 | 136 | 136 | 677 | 6 |
| Saved query | 703 | 703 | 703 | 2,161 | 42 |
| Acquisition | 883 | 937 | 937 | 2,388 | 43 |

The status marshal uses `$0ADB/$0ADC` for the two private bytes and
`$02/$03` for the formals. Independent machine review confirmed **16 B /
22 nominal clocks** versus 10 B / 14 for the incorrect sequence. The
correct ordinary reverse call keeps the short sequence. The full status
image matches the staged contrast above, including the 446–919 reported
clock range. No external timing bound follows.

The three frozen linked status cases, optimizer exact-output pins and
acquisition construction passed. The same one-worker Vitest invocation
reported two worker `onTaskUpdate` timeouts during saved-query testing;
its standalone replay at the same deadline passed all four profiles.
The isolated build and strict test typecheck passed. These host results
do not establish the actual stack position.

The mixed-copy contrast with a copied parameter before `PHP` still has
an independent hazard. The eight-trip, one-trip, call-loop and stack-read
inputs refused upstream at `Selected loops need synchronous scalar source
and both actual layouts`. The 301-trip variant offered no mixed recipe.
None proves a reached final mixed-copy refusal.

### Late nested result — first isolated construction

On the isolated status correction, the unchanged nested oracle failed
three times at 136 versus 130 PRG bytes and passed four controls. After
the selected composition, both frozen host files passed **10/10**.
Independent strict ACME matched all eight published images. For each of
`size`, `balanced` and `speed`, all six recipes were reported. The
positive selected `closed:original:compact-unrolled` at 130 B, digest
`7c79d6772ed7b367d0fbeb87eb18fd256e6492e0a908d7333424826a912e0244`.
All three Closed startup variants per mode reached the incoming A/N/Z
refusal on the leading `PHP` control. Direct/Original compact-unrolled
retained the exact 138-byte incumbent. `none` remained 677 and 679 B.

### Late nested result — hardened selection and fallback

The stale-intent mutation initially returned `complete` instead of
`failure`: selecting again silently replaced the stale stage. The
closure now refuses an incoming marked plan as an invariant error.
Source, offset, class, symbolic reference, caller and receipt checks
also bind the actual trial. Fault injection at lowering, receipt
consumption and invalid startup data kept the last-good publication.

In the isolated ESM tree the compiler build and strict NodeNext test
typecheck passed, including exact optional properties and unused checks.
Vitest with `--no-cache --maxWorkers=1 --minWorkers=1 --testTimeout 120000`
passed **67/67** across `services/{size-observer-nested-delivery,size-observer-byte-windows,size-observer-boolean-joins,canonical-fallback}.impl.test.ts`
and the frozen nested host file. This includes all 24 delivery cases.

| Isolated file under `packages/compiler/src/` | SHA-256 |
|---|---|
| `machine/lower-function.ts` | `9285cdbf410244b422b6f9bf47f3b610fbd7e1d5e5ae6fc2be297960c9858f4b` |
| `machine/machine-types.ts` | `6c52c6e4b4e2d3f61a5653f7c6935512cd0044190c7dacefdf966749e1e99ac0` |
| `services/size-selection.ts` | `7653cf7db0246444bdafe814e707931efd68146c014c14bdf60aef8872f21616` |
| `services/size-observer-byte-windows.ts` | `2271466c0451dd1a92ebd7ae2f2094cd7db24647eb8e79663dc1ebd5e03b6d94` |
| `services/size-observer-nested-delivery.impl.test.ts` | `6dac64a240decde6aad1d159521aae0f4b7a3e96147dd298f087b5c03f1795f4` |

All **17** fresh `acme --strict-segments -f cbm` links matched. The
eight positive and status images repeated the exact earlier digests.
The winning positive remains 128 loaded / 135 resident B, 2 ZP / 3
generated stack / 0 scratch B and 73–187 reported clocks. Six
process-only Closed refusals restored the exact 136/138 B Direct images.
Independently fixing `deliver` at `$1800` kept the outer `JSR`. Each
optimized mode reported six entrants and selected Direct compact-looped,
4,108 B including placement fill, SHA-256
`7970511f023ec6ecf94cc10e8cdd3e1597be3b7cae27f697d6aee7929f9e3119`.
Each Closed trial refused normally at the returning-call/continuation
check. This addresses the independent semantics review's fixed-placement
question. Runtime remains a separate gate.

The final isolated recheck added two indexed-stage mutations and the
unused sprite-helper regression. An indexed load on either side first
escaped the check; both must now be direct and free of attached effects
or origins. An uncalled `offscreen(x: byte)` using `setSpritePosition`
also triggered an inherited full-plan intent. The corrected applicability
test requires three declared as well as three reachable routines.
The helper control again matches the 136 B incumbent. Compiler build,
strict NodeNext test typecheck, **27 mutations, seven linked cases and
four serial cases** passed. The ordinary serial controls do not exercise
the retained observer below. Updated isolated SHA-256 values:

| File in `services/` | SHA-256 after hardening |
|---|---|
| `size-selection.ts` | `be13b74c49aa9c1dd3ee25bb51f4d572d59ad4644f5085cb84bf4e7fce45ba00` |
| `size-observer-byte-windows.ts` | `71d7bdc3d32c592abe547676d74dcf3f1aa0781342b74b333e26368b48393014` |
| `size-observer-nested-delivery.impl.test.ts` | `69d1ab29e48f1db2422c47cc9b22fa6f9a60cdd06953a1eb27dbe8f452af18ee` |

### Late nested result — retained status veto

On the exact strict 136/130 B PRGs above, VICE 3.10, PAL/6581, VIC-II,
SID and both CIA model resources 0, stock 901227-03 ROM and `$06`
mapping, install an external `$C800` owner at BASIC `$E136`, before
program entry. No generated hook, saved link, helper, chain, compiler
callback or new SFA home. Both PRGs matched RAM at `main`. With inputs
`$A7/$FF`, arm CIA2 Timer A one-shot at `$084B` just after `adjust`
returns: A/X/Y = `$00/$F6/$00`, S = `$F5`, same represented P. The
retained owner saves A/X, leaves Y untouched, uses `TSX; LDA $0103,X`
to persist the hardware P at `$C880`, acknowledges `$DD0D` once and
stores `$81` at `$C881`, restores X/A and executes `RTI`.

| Timer latch | 136 B stacked PC / P | 130 B stacked PC / P |
|---|---|---|
| 10 | `$0858 / $23` | `$0857 / $A1` |
| 8 | `$0856 / $23` | `$0857 / $A1` |

Both entries reached `$FE43` at S=`$F2`, then `$C800`. Each resumed
at its own PC with A/X/Y, represented P including D/I, and S restored.
The ordered input reads and output stores, `$C120/$C121 = $A7/$00`,
unchanged retained vector, BASIC `$E147`, S and caller D/I passed.
The handler persisted P before either output on the incumbent, between
outputs on the alternative. No CIA1 IRQ entered the measured interval.
The first scratch recorder stopped before VICE flushed the final store;
the completed runs drain after the verified initial restore `SEI`.
These are paired timer settings at the same reached instruction, not a
claim of identical VIC phase or a universal timing bound.

Hardware entry costs 7 clocks and three stack bytes, the 4 existing
ROM bytes cost 7 clocks, and the 20 external bytes cost 42 clocks
including acknowledgement and `RTI`, two further live stack bytes.
That is 56 nominal clocks, five live stack bytes and two external
result bytes. Independent platform review confirmed this accounting.
No extra PRG charge. The **13 B / 18 → 7 B / 10** marshal changes a
persistent observation. External aggregate stack and completion remain
unproved. VICE-verified / hardware-unverified. Expert 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `sfa-and-abi#interrupt-route-completion-gate`,
`c64-memory-and-runtime#interrupt-entry-and-exit-contracts`,
`CBM-C64-KERNAL-03`, `MOS-PGM-1976`, `VICE-310-MANUAL`.

### Interim read — physical overlap

Replace only the second sample of the two-raw control with `peek($0002)`.
The [independent serial specification](early-argument-alias-vice.spec.test.ts.txt)
has SHA-256 `ad0cfa57463fffc5aca1b97dc9ce45c25b78839ab803e7ef4700700ba37cd333`.
Its source matches the probed input byte-for-byte. Isolated Vitest
collection finds eight cases, two sample pairs per mode. It is absent
from shared discovery. The [host specification](early-argument-alias.spec.test.ts.txt)
was independently authored from the same source; SHA-256
`2be0c010df30fbe78de4fb31b328cb63e72428d421224c4f91de5e0f8444bb29`.
All three optimized host cases reached the intended `STA $02` failure
at the instruction boundary immediately after `LDA $C100`. The following
isolated replay reproduced `[133, 2]` at line 41 in all three modes.
`$proof` contains the unchanged frozen copy and resolves the shared compiler.

```shell
TMPDIR="$proof/cache" node_modules/.bin/vitest run --root "$proof" \
  --dir "$proof/test/rd08" --no-cache --maxWorkers=1 --minWorkers=1 \
  --testTimeout 120000 --reporter verbose early-argument-alias.spec.test.ts
```

The clean serial baseline used `vitest run --root "$proof" --dir
"$proof/test/rd08" --no-cache --maxWorkers=1 --minWorkers=1
--no-file-parallelism --testTimeout 180000` with the two frozen
`early-argument-{status,alias}-vice.spec.test.ts` basenames. Only these
two files ran: **nine intended failures and two passing `none` controls**.
In every optimized mode the reversed call exposed N/Z `$02` instead of
`$80`. For the two alias inputs, `$35/$9A` became `$35/$35` and
`$C6/$27` became `$C6/$C6`. The broader scratch-root invocation had
also found nested proof trees; its aggregate is not used.

The isolated status-only correction passed **3/3** serial cases, two
input pairs in each mode. `PHP` at the receiver changed S from `$F6`
to `$F5`, writing the actual saved P at `$01F6`. The `$FF/$80` and
`$7F/$00` inputs produced N/Z `$80` and `$02` respectively. The ordered
two reads and three writes, restored P/S and BASIC `$E147` at S=`$F8`
passed. The first combined status and alias correction passed **17/17**
in this same isolated directory arrangement: six linked assertions and
eleven serial cases. Both optimized corrections selected the canonical
fallback. VICE-verified / hardware-unverified.

| PAL/6581 bounds off, strict ACME | PRG B | SHA-256 |
|---|---:|---|
| Current and isolated AR-P20, all optimized modes | 650 | `c33a5b9c935312713352908dc2c64ea8b6cffab50d3799af443d58d9268ebe05` |
| Process-only interim veto, all optimized modes | 656 | `4ce4462f3ba46b1437db413f5c5a2da1e964e068195e7238ad445beb36de392d` |
| All three `none` controls | 663 | `1568e21ecf30b56de40bad420c458d49087084cdf6e2ddb0555e6aa98e9a550a` |

`LDA $C100; STA $02; LDA $02; STA $03` makes both arguments equal:
the store changes the second sample. The reached diagnostic veto keeps
`STA $0AC1` at the first save, followed by `LDA $02; STA $03; LDA $0AC1;
STA $02`. The entry `LDA` in the receiver overwrites A/N/Z. This
contrast costs 15 B / 21 nominal clocks versus the incorrect 9 B / 13.
It proves neither that the stage is always disjoint nor that zero page
is the only place a formal can live. A separate `none` build reads both
arguments before either formal write.

Turning off delivery on the whole optimized canonical route retained
the two-raw disjoint `size` image at 113 B, but lost the mixed saved
and acquisition winners: **2,128 and 2,347 PRG B**, respectively. Both
reached `Composed main remaining code disagrees`. The optimized reference
is a public fallback as well as comparison evidence. Match actual home
lifetimes and intervening reads and writes, not just volatile read order.

### Interim read — pre-projection placement bounds

The paired demand and instruction probes used the isolated status
correction. Each cell below gives **total requests / ZP-eligible bytes**
before private-home removal. Every measured profile offered the inclusive
`$02–$8F` window (142 distinct bytes).

| Input | Canonical | Direct original | Direct mixed | Closed original | Closed mixed |
|---|---:|---:|---:|---:|---:|
| Two disjoint samples | 4 / 2 | 4 / 2 | — | 4 / 2 | — |
| Saved | 70 / 40 | 69 / 38 | 67 / 45 | 61 / 28 | 55 / 31 |
| Acquisition | 76 / 47 | 76 / 47 | 76 / 55 | 69 / 39 | 63 / 42 |

Both query callers cross the `$C102` absolute sample and a RAM stage.
Canonical also crosses low/high immediate global addresses and their
stores to a separate two-byte parameter. In both query bodies the
internal arguments cross a local read, `AND #31` and a temporary store.
The local crosses the same source call in both the original and narrowed
lifetimes. The ordinary reversed call crosses a caller temporary read
and another formal store. The acquisition route alone also has an NMI
handler. Thus a prohibition on all intervening memory or all programs
with a handler would discard measured disjoint cases.

The independent challenge confirmed the bound for a one-byte,
alignment-one preferred formal. If all ZP demands fit without overlap,
other requests combined leave at least one usable byte. Greedy placement
cannot spill that formal. Even on exact fallback, a completed solution
putting it in RAM could move it alone into a free ZP byte with no earlier
choice changed. The ZP-first search would have found that solution first.
Count all demands, not just earlier requests. The draft already includes
every late request that the finite binder can discover. Projection can
remove requests, and shared layout changes trailing RAM rather than ZP.
This proves a region bound, not disjointness between requests in it.

### Interim read — retained stage counterexamples

**Incorrect — both isolated corrections are held.** On `aebedd8e`,
the shared compiler still has the `ba7e823d` machine code. A veto on
the early store changes where the caller saves the value. A later source
read can then see that save instead. This occurs even with a guard that
only protects flags. [AR-P24](00-ambiguity-register.md#ar-p24-runtime--t-135-retained-stages-can-overwrite-raw-inputs)
owns the placement decision.

#### Scope of the earlier passes

The third isolated revision (Guard3) passed 22 machine cases. After
restoring the missing, unchanged `input-caller.blend` and
`input-saved-caller.blend` fixtures in the isolate, the one-worker
replay passed **23/23 in six files** (556.61 s). It covered all four
saved-query profiles, acquisition construction, the three exact-output
checks and the serial status, alias and nested-call files (3 + 8 + 4).
All 28 four-mode PRGs agreed with the respective staged or disjoint
controls. The seven `size` and seven retained `balanced` decision lists
and totals agree. The previous generations retained `balanced`, not
`speed`, even where both modes emitted identical bytes.

On Guard3, strict PAL/6581 `size` links in both visit orders gave:

| Input | PRG B | Winner ordinal forward / reverse | Attempts including reference |
|---|---:|---:|---:|
| Module-level loop | 173 | 6 / 1 | 43 |
| Full only | 630 | 2 / 1 | 3 |
| Saved | 703 | 9 / 1 | 43 |
| Acquisition | 883 | 7 / 2 | 44 |

The visit lists reversed exactly. The winning digests, decisions, totals
and call counts agreed, as in the [frontier map](08-def-16-guard-map.md).
The other two strict links retained the 7,169 B Boing Ball and 1,189 B
Room digests. None of these probes crosses the offending RAM save.

Guard4 requires the constant raw origin's `addressInput` to agree with
the actual operand. A contradictory origin first escaped the guard.
The isolated compiler build and **23/23** adjacent cases then passed,
including wrong source identity, shifted byte, overlapping storage
windows, origin position/length and effect address/kind/order/width.
The four earlier frozen sources matched their original hashes.

| Isolated Guard4 file under `packages/compiler/src/machine/` | SHA-256 |
|---|---|
| `lower.ts` | `6912dc742f5b6b1c288301195c208b48a64e8c143c24a596899101a6e8362185` |
| `optimization-rules.ts` | `bdce8e5923662b8aa5d33e906cb45174c20efbccce2f9b71ac0d4f915419497f` |
| `optimization-cleanup.ts` | `3b53598f39e56113aba8639aecefa68a3f672b7e997255118cbd7a52bfeec6ca` |
| `optimization-argument-delivery.ts` | `54e2eb02dd4edb85154094fc0ab51d3dfd04a698e39908eb782547ef4beebc4a` |
| `optimization-argument-delivery.impl.test.ts` | `7e52d477536cedfa1fd6257c28fe8633d82833c5405ed3b1cc133b8f026cef13` |

The seven missing historical `speed` reports were checked by rebuilding
the same input texts on Guard4 and independently linking each PRG. For
each input, the bytes, complete decision list and totals equal the
corresponding status-only or targeted-veto control. The retained `size`,
`balanced` and `none` records also match their own modes, including
empty decision lists. No `balanced` report stands in for `speed`.

| PAL/6581 case | `size` / `speed` / `balanced` / `none` PRG B |
|---|---|
| `$0002` pair, staged control | 656 / 656 / 656 / 663 |
| Reversed, observable status | 682 / 682 / 682 / 685 |
| Ordinary reversed | 130 / 130 / 130 / 677 |
| Two disjoint raw reads | 113 / 113 / 113 / 664 |
| Nested | 136 / 136 / 136 / 677 |
| Saved | 703 / 703 / 703 / 2,161 |
| Acquisition | 883 / 937 / 937 / 2,388 |

#### Physical stores and actual samples

The three-argument call reads `$C100`, `$0ADC`, then `$008F` or `$0002`,
seeded at the real `main` entry with `$35/$9A/$47`. All data below
are hexadecimal. Ten serial PAL/6581 VICE runs yielded six wrong results.
The two `none` failures predate both candidate changes. The indirect
case uses `peek(peekw($C102))` for the second input.

| Input | Shared `size` | Guard4 `size` | Shared `none` |
|---|---|---|---|
| Triple ending `$008F` | `35 9A 47` | **`35 35 47`** | **`35 35 47`** |
| Triple ending `$0002` | **`35 9A 35`** | **`35 35 47`** | **`35 35 47`** |
| Two inputs, `$0003` and leading `PHP` | `35 9A B0` | `35 9A B0` | Not run |
| Indirect `$0AF7` | `35 9A` | **`35 35`** | Not run |

At `$095D` both guarded triples start `LDA $C100; STA $0ADC; LDA $0ADC`.
The shared `$0002` case instead overwrites its third input via `STA $02`.
The `$0003` control grows 658 → 670 B despite correct values. A separate
status-only contrast with `adjust(peek($C100))` first changes the saved
result's address to `$0ADB`, exactly the second input. The output changes
from `36 9A 30` (already wrong N/Z) to `36 36 30`. The required output
is `36 9A` and N/Z `$80`.

| Strict `size` image | Shared PRG B / SHA-256 | Guard4 or status-only PRG B / SHA-256 |
|---|---|---|
| Triple `$008F` | 670 / `595794667fb2131053768297b27d662aa4d75b0e376a9c28b91e43f2e38da7c3` | 682 / `ac9ce6742d07a6bfa8b7f69bfafb998f90d69a13bcf154b9c963c37d2b54dc31` |
| Triple `$0002` | 670 / `78e5647822367fc94ff41c849a2265033196a7a3e295ea000ff2b91cfcb9490a` | 682 / `ca2eff0a8bc6e8981c49ecd84f4d1c52161d4c63645c04a42d5dbe3123dd98cb` |
| Indirect | 694 / `edbc9f12db92b7c5f4b98afca9f461b2c7544f820f54f3909f04deb9a5727da6` | 706 / `28f9cbd88dc4c7713d5ce81e65224bf631d6affc96440c3633b908bedad7e8cc` |
| Adjusted `$0ADB` | 676 / `c9f26b6c64499021d15cb9f90cf92553a74ba56ed7088342c64d96dacd99a1b4` | 682 / `59f348027f370a84919242aa2854d86ded669095c7bbfd1e58dbd5ce5e4373b7` |

Six further executions changed only the runtime pointer. At `$0004`
the shared build returned `35 35` and Guard4 `35 9A`. At `$0AF7` those
outcomes reversed. At `$C111` both returned `35 9A`. Both images start
at `$0962`; the first value goes to `$04` or `$0AF7`, respectively.
Moving the store trades one collision for another. A literal exclusion
cannot protect an unknown address. Specification 4.0
[Chapter 12](../../../../../spec/12-intrinsics.md) keeps the expression
legal; W10213 concerns proved **writes**, not a waiver for reads.

#### Independent interim specification

The [frozen VICE case](early-argument-interim-vice.spec.test.ts.txt),
SHA-256 `208dbaf4647f28189a5d2afcb8396c47dbbfd17a2dc236270b48fb9d87399807`,
typechecked with strict NodeNext and `noUncheckedIndexedAccess`. Both
isolated copies matched. It checks each first load before any store to
that address, permits reuse after the sample, and checks outputs, actual
status save, I/D and stack through BASIC return.

```shell
vitest run --root "$proof" --dir "$proof/test/rd08" --no-cache \
  --maxWorkers=1 --minWorkers=1 --no-file-parallelism --testTimeout 180000 \
  --reporter verbose early-argument-interim-vice.spec.test.ts
```

In each of `size`, `balanced` and `speed`, the baseline passed the
`$008F` case, failed on a store before the `$0002` load, and observed
N/Z 0 instead of `$80` (**6 RED / 3 pass**). Guard4 failed **9/9**,
twice per mode at the premature `$0ADC` store and once per mode at
`$0ADB`. These failures precede the output comparisons. The values above
come from the separate probes. No failing source entered shared discovery.

#### Disjoint two-byte delivery and the retained observer

For `$C100/$008F`, the 650 B public image
`2ce0ca1f37200a59645f3bae3dd515ea03e1f2e2469d76d7cd9c1be9ced481d5`
and 656 B Guard4 image
`417e6751309e6292e39ed93d1b2ee1d6037b71839a929ae7399bd5c949d3b144`
both deliver `$A7/$00`. Use the same [external returning
owner](#late-nested-result--retained-status-veto) and machine setup,
armed at `$095B` with A/X/Y=`$A7/$2F/$37`, S=`$F6`. Latches 5, 7, 9 and
10 agreed on N/Z. At latch 12, repeated in a dedicated pair, the hardware
stack at `$FE43` (S=`$F3`) held `$0968/$22` versus `$0969/$A0` (PC/P).
The owner persisted P between outputs versus before both. Latches 14
and 16 reached restoration and failed the probe's before-restore check.
Raster phases were not matched. Each latch-12 run acknowledged `$81`
once, restored its interrupted CPU state, kept the vector, and returned
to `$E147` with correct I/D and stack. This is a persistent difference
on a previously correct, disjoint input.

#### Price of keeping the direct stores

A process-only hook supplied the argument index, formal or stage, and
literal forbidden byte to the existing `placementBlocked` predicate on
the isolated status build. It **did not derive** these facts. All 19
`size` listings (seven prices and twelve controls) and four `none`
listings independently reassembled with `acme --strict-segments -f cbm`.

| Priced `size` case | PRG / loaded / resident B | ZP / generated stack / scratch B | Reported clocks | PRG SHA-256 |
|---|---|---|---|---|
| Pair `$0002` | 650 / 648 / 702 | 2 / 2 / 0 | 446–865 | `5edaa86cc20bf0cde99ce10928d5d02a1fc144f68ef955d31a2bb2e39fe49f92` |
| Triple `$0002` | 670 / 668 / 725 | 3 / 2 / 0 | 453–893 | `6baa9449bed68bf2b601626ad1fd27830476063f3206c849e0707cccf31e21d3` |
| Adjusted `$0ADB` | 682 / 680 / 734 | 2 / 3 / 0 | 446–919 | `6677fd39a10935f771bf3e5acdd71be947aa02ee5ceb246e7c3667d875d56fdf` |

The pair now uses `STA $03; LDA $02; STA $02`; the triple writes
`$03/$04/$02`. The earlier adjusted result moves to `$0ADC` and the
later sample can reuse `$0ADB` after its load. Both `$008F` controls
and the `$0003` leading-`PHP` case keep the shared hashes. The ordinary
`$C102` status case keeps the corrected status hash. Nine more strict
links using the exact three frozen program texts in all optimized modes
reproduced the corresponding priced `size` images.

All nine prices passed the serial value probes: seven `size` and the
two experimental `none` triples. The same run observed the shared
`$30` status and deliberately failed on the status-only `36 36` control.
Only the priced status cases explicitly asserted N/Z. Both experimental
`none` images cost 681 PRG / 679 loaded / 734 resident B, 0 ZP / 2 stack /
0 scratch, 439–907 reported clocks, as before. Their hashes are
`75758c60e1ac03b93153e47aebf92b5609bcf4def5858d444fa8ac7d9056c01c`
and `40c58c3f11139e6f60fe1d063d762082b1beed9c1aa0b8bd12d79b59b23f4681`
for `$0002` and `$008F`. Neither is an approved `none` change.

These are prices, not a compiler pass or general alias proof. Entry
ranges are reported estimates, not measured deadlines. VICE-verified /
hardware-unverified. Expert 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`il-and-optimization.md#memory-effects-and-volatility`,
`sfa-and-abi.md#interrupt-route-completion-gate`,
`c64-memory-and-runtime.md#interrupt-entry-and-exit-contracts`;
`BLEND65-SPEC-4-038b70e9`, `MOS-PGM-1976`, `CBM-C64-KERNAL-03`,
`MOS-6526-1981`, `ACME-097-R266`, `VICE-310-MANUAL`.

#### Size assessment of the isolated change

The project has a 500-line class rule; these are function modules.
The source/test assessment signals are 700/300 lines. `lower.ts`
(1,037) has a current keep-whole decision for its lowering transaction.
The other two isolated source modules are below the signal.

| Module | Evidence | Disposition |
|---|---|---|
| `optimization-cleanup.ts` | 1,166 shared lines, 1,169 in Guard4. Storage facts (19–175), forwarding (177–711), dead work (713–960), label cleanup (962–1029), scheduling and obligations (1031–1166). `copyForward` spans 316–511; deepest block nesting six at 547–550. 25 commits in 90 days and total, including independent return-flag, reload and dead-store fixes. Four machine and four service modules already import distinct parts. | **Split** at the independent empty-block rule if separately scoped. `empty-block.ts` would keep `referencedLabels` private and export `emptyBlock` to the scheduler, importing only machine, semantic and rule types. No shared mutable state or public import changes. Guard4 only passes inventory through the scheduler. No refactor or registry change in this trial. |
| `optimization-argument-delivery.impl.test.ts` | 516 isolated lines. One local machine fixture `deliver` (80–206) supplies both entry-state (208–316) and storage (318–516) mutations of the same call. Longest callback 318–516, deepest nesting three at 393–395, 485–487 and 494–496. No external consumers or shared history. | **Keep whole** for this isolated characterization: a split would export the private caller/receiver, inventory and raw-origin builders solely to couple the same positive control to two files. No shared file exists for the registry helper. Reassess the actual candidate at promotion. |

### AR-P24 — Applied fixed argument protection

**Verified partial — fact.** The seven authorized compiler owners, two
adjacent implementation tests and six additive specifications were compared
against `fa1b699ca8ec14459e67bd7478bc596c249b8224`. The binary Git diff
in path order (including new files) is 117,812 bytes, SHA-256
`782b060dff4d7fe49d206a1a17e341b133812ddc6fb474ea8a466edce7e3c35c`.
The original T-135 composed-call saving remains open. The isolated
`early-raw-argument-delivery.spec.test.ts` still has exactly three
**136 > 130** failures at line 129 and four passing controls on these
bytes. The retained-status veto in AR-P23 still applies.

The six files below, relative to `test/rd08/`, compare byte-for-byte
with their independently frozen `.txt` counterparts here. The first
five RED records are above. For the [separate unoptimized case](early-argument-none-vice.spec.test.ts.txt),
the independent author required source order, no write before each first
load, exactly three ordered outputs `$35/$9A/$47`, BASIC return at
`$E147`, restored I/D and stack, and a 681-byte ceiling. Before the
`none` correction both cases failed at line 80: a store to `$0ADC`
preceded its first load (`[1, 4]` included 4). The same failure repeated
on the pre-placement compiler with the single-trip changes. The isolated
command was the [interim run](#independent-interim-specification) with
`early-argument-none-vice.spec.test.ts` as the sole filter.

| Specification | SHA-256 |
|---|---|
| `early-argument-alias.spec.test.ts` | `2be0c010df30fbe78de4fb31b328cb63e72428d421224c4f91de5e0f8444bb29` |
| `early-argument-alias-vice.spec.test.ts` | `ad0cfa57463fffc5aca1b97dc9ce45c25b78839ab803e7ef4700700ba37cd333` |
| `early-argument-status.spec.test.ts` | `1a2d0c4ad73a1df17d09bad419bf41815d9712c03677dad97442ba3e689a1ce0` |
| `early-argument-status-vice.spec.test.ts` | `e6cbde8bf62a2e6368cd7710019af476db49890a7613d6eed48b9f3e3f400345` |
| `early-argument-interim-vice.spec.test.ts` | `208dbaf4647f28189a5d2afcb8396c47dbbfd17a2dc236270b48fb9d87399807` |
| `early-argument-none-vice.spec.test.ts` | `df87ab9d33ff3d7ebfb8557711fbdf2cbd04a1ad65459a77e6f70a83ea588ff9` |

#### Reached checks and placement

On the cooperative PAL/6581 PRG, the machine pass checks the actual
producer, stage, formal, lifetimes and surviving A/N/Z in marshal order.
The [capacity bound](00-ambiguity-register.md#ar-p24-runtime--t-135-retained-stages-can-overwrite-raw-inputs)
counts original and late demands. After cleanup and storage projection,
walk the surviving `main` backwards. Each writer must avoid the union
of all still-pending literal reads across **every** use of that home.
The immutable list reaches first-fit, exact backtracking and repeated
closure after the RAM base moves. It neither reserves a byte permanently
nor assumes that changing a symbolic store necessarily fixes its address.

| Public source or injection | Reached result |
|---|---|
| Pair with second read `$02` | Canonical, Direct and Closed all retarget both pairs. The first formal excludes `$02`. The linked stores use `$03` and then `$02`. |
| Triple with `$0ADC` then `$02` | The initial tight startup test declines the fixed rewrite. Ordinary retargeting survives. All three final binders independently exclude `$02/$0ADC` for the first formal and `$02` for the second. `none` protects the two corresponding RAM stages. |
| `deliver(adjust(peek($C100)), peek(...))` with leading `PHP` | All three paths reach the status refusal, on both `$C102` and `$0ADB`. On the latter, save the first result to `$0ADC`, then sample `$0ADB`. Both late load/store pairs survive; the last load supplies N/Z. The `$01F6` observation depends on S at `PHP`. |
| Nested second argument | Each route refuses the first move at the intervening `LDA $C102`, before the nested `JSR`. `closed:original:compact-unrolled`, 136 B, `516b77c6b2161b0f4893c0bb2914862627cd3f238ee4113037ef0776417adb1b`. |
| `peek(peekw($C102))` | Ordinary delivery and placement in every route. Strict 694 B image `edbc9f12db92b7c5f4b98afca9f461b2c7544f820f54f3909f04deb9a5727da6`. VICE gives incumbent `[53,53]` at runtime `$0004` and `[53,154]` at `$0AF7`. No general disjointness claim. |
| Damaged sample identity, twice on canonical and once each on Direct, Closed and `none` | All five builds return `COMPILER_INCOMPLETE` at static storage closure. Each preserves the last-good pointer, generation directory set and PRG bytes. An earlier Closed-only trial incorrectly published Direct. The explicit `null` proof now rejects even with exhausted RAM, before discovery. `undefined` means no obligation. |

The 50 strict links for 13 programs matched the isolated placement
results. The second `none` triple (`$008F`) reproduces
`40c58c3f11139e6f60fe1d063d762082b1beed9c1aa0b8bd12d79b59b23f4681`.
Seven separate serial placement probes covered both indirect addresses,
repeated samples, a shared formal, a nested writer, the `$0003` status
control and `$0ADB` seeded at `$080D` and checked again at `main`.
The adjusted cases returned `[54,154,176]`. In the eighth probe the
disjoint `$008F` pair retained
`2ce0ca1f37200a59645f3bae3dd515ea03e1f2e2469d76d7cd9c1be9ced481d5`.
At CIA2 latch 12 both executions reached `$0968`, acknowledged `$81`
once, persisted P `$22` and resumed with S `$F6`. Guard4 alone had
persisted `$A0`. This is a matched interruption, not all-arrival proof.

#### Collateral writes and unsupported calls

[AR-P27](00-ambiguity-register.md#ar-p27-runtime--t-135-collateral-writes-in-fixed-callees)
limits changed delivery to small, unplaced, single-block byte callers
and direct leaves with separated fixed outputs. An output can clobber
the relocated **last** formal even when that formal precedes no sample.
Five receiver mutations first failed with nine instructions instead of
the ordinary seven. The hardened compiler reproduces the incumbent in
all four modes on both low writes, both shifted RAM cases and startup
inputs `$0AD6/$0AD9`. The separate `$0AD5` collision changes only two
optimized save/reload operands to `$0AD6`; `none` stays identical.

| Seed or effect | Provisional output | Hardened serial output, matching incumbent |
|---|---|---|
| Receiver writes 10 over first formal | `[10]` | `[53]` |
| Receiver writes 10 over second formal | `[53,10]` | `[53,53]` |
| Nested write to `$0AEE` (`size`) or `$0AF0` (`none`) | `[10,71,154]` | `[53,71,53]` in both |
| Seed `$0AD9=$9A`, `$07FF=$47` at `$080D` | `[54,71]` | `[54,154]` |

Before trusting a near input, count the unbound entry and restoration,
the 49-byte save area, bound instruction widths, eleven bytes per
borrowed BASIC byte and only proved terminal fallthroughs. Repeat with
the surviving code. In `none`, the triple's first free byte is `$0AD9`;
one extra `PHP` changes admission to ordinary refusal, or contradiction
if the rewrite already relied on separation. With the optimized status
correction, startup state occupies `$0AA9–$0ADA` inclusive. A test
which seeded only at `main` would miss the `$0AD9` damage.

In the 10 receiver × 7 argument matrix, an early build rejected ten
legitimate sibling-result programs. The real lowering test failed
because a `return-stage` can be reused for a saved call result. Check
the producing call, result, span and crossing lifetime; a changed result
identity still fails. An empty receiver also failed its ordinary-delivery
control; it now keeps the incumbent instructions with independent
placement checks. The empty `$02` collision costs 657 B, changing just
two `$02` operands to `$03` rather than growing to 663 B.

All 70 corrected pairs built. `none` was identical throughout; `size`
changed 20 collision cases and four further status cases. Six status
corrections (including two collisions) grew by 6 B. All ten sibling
shapes matched in all four modes. Ten additional leaf bodies matched
in `size` and `none`. Of 14 repeated-call pairs, five optimized images
changed: two by 10 B for avoiding a later `$02` sample, two by 22 B for
that and two retained status reloads, one by 12 B for the reloads alone.
All 14 `none` images matched. The comparison compiler predates placement
and includes the single-trip changes; its `lower.ts` lacks only the later
Room transition argument relative to the parent for these callers.

#### Linked accounting

For these public builds, strict ACME matched the complete PRG. The first
three use `canonical` in `size` and have the same PRG in `balanced` and
`speed`. The sibling uses `closed:original:compact-unrolled`. Count the
two-byte load address only in the file, the 12-byte BASIC stub once in
loaded bytes and the CPU intervals only once in resident RAM. Zero
padding, assets, separate helper code and scratch in all five images.
The linked RAM charges include any retained, unused private homes.

| Input | PRG / loaded / resident B | Entry + main + receiver + restore + leaf B, after stub | Startup state / RAM homes / ZP / generated stack B | Nominal clocks in same order | PRG SHA-256 |
|---|---|---|---|---|---|
| Pair | 650 / 648 / 702 | 331 + 9 + 10 + 286 + 0 | 50 / 2 / 2 / 2 | 446 + 13 + 14 + 392 = 865 | `5edaa86cc20bf0cde99ce10928d5d02a1fc144f68ef955d31a2bb2e39fe49f92` |
| Triple | 670 / 668 / 725 | 336 + 14 + 15 + 291 + 0 | 51 / 3 / 3 / 2 | 453 + 20 + 21 + 399 = 893 | `6baa9449bed68bf2b601626ad1fd27830476063f3206c849e0707cccf31e21d3` |
| Adjusted | 682 / 680 / 734 | 331 + 27 + 18 + 286 + 6 | 50 / 2 / 2 / 3 | 446 + 39 + 29 + 392 + 13 = 919 | `6677fd39a10935f771bf3e5acdd71be947aa02ee5ceb246e7c3667d875d56fdf` |
| Triple `none` | 681 / 679 / 734 | 326 + 41 + 19 + 281 + 0 | 49 / 6 / 0 / 2 | 439 + 56 + 30 + 385 = 910 | `75758c60e1ac03b93153e47aebf92b5609bcf4def5858d444fa8ac7d9056c01c` |
| Siblings | 141 / 139 / 147 | 48 + 32 + 10 + 31 + 6 | 4 / 2 / 2 / 3 | 73 + 48 + 14 + 54 + 2 × 13 = 215 | `9ed3e4e45dcbd2f52be92c30236506e04fcfac7bc1b792c02297f5321b398701` |

An independent decode from `$080D` followed actual calls, jumps and
returns through the final `RTS`, covering every instruction byte after
the stub. There were 225, 233, 239, 234 and 65 executed instructions.
The sibling's indexed loads use `$0100,X` without crossing a page;
the compiler reports 215–217. The nominal prices exclude VIC stalls
and interrupts. The following SHA-256s bind each complete `.asm`,
`.labels`, `.memory.json` and `.costs.json` concatenation, in that order:

```text
9bf5d6c03233742b59e3f0dc136a4ecdd0ba6ecfd26e778b0bdadd60f74cbb7d  pair
61e3a041662be4e05dc8940962d04613c042a0430bf5ef9c7c537c650d74af1b  triple
c80e6ff81b5f0dca8a1ff78347f9ecee272a82cfb8b7279f9d4196e52f32ebac  adjusted
ef1e2bc48e5e9dfe0a28e1d424177fa74a50842152e2112bda72c6fedae1b03c  triple-none
b96a7eca84ac4b8e92d2f6f34ae5c94353c24af0cea6cc4972c021ce69d02b55  siblings
```

#### Applied verification

The selector dry run widened to `test:full`. The [validated direct
slice](07-testing-strategy.md#test-slices-and-commands) used the following
root commands after formatting. `yarn build` passed 4/4 and
`yarn typecheck` passed 7/7. Standalone strict NodeNext TypeScript
also passed for the new implementation test and six public files.
Targeted Prettier passed on the nine compiler paths and four formatted
specifications. The interim and status VICE tests retain their original
formatting and exact frozen bytes.

```shell
yarn workspace @blend65/compiler test src/storage/ src/machine/optimization- \
  src/machine/call-register-retention src/machine/private-byte-arguments \
  src/services/input-size-frontier.spec.test.ts \
  src/services/size-observer-register-retention.impl.test.ts \
  --maxWorkers=1 --minWorkers=1 --reporter=dot

BLEND65_TEST_WORKERS=1 yarn vitest run --config vitest.integration.config.ts \
  test/rd08/early-argument-{alias,status}.spec.test.ts \
  test/rd08/optimizer-exact-output.impl.test.ts \
  test/rd08/optimizer-acquisition-output.spec.test.ts \
  test/rd05/input-{acquisition-construction,saved-query-output}.spec.test.ts \
  --reporter=verbose

BLEND65_TEST_WORKERS=1 yarn vitest run --config vitest.vice.config.ts \
  test/rd08/early-argument-{alias,interim,none,status}-vice.spec.test.ts \
  test/rd08/early-raw-argument-delivery-vice.spec.test.ts \
  test/rd08/{optimizer-saved-output,input-acquisition-nmi}.spec.test.ts \
  --reporter=verbose
```

| Check | Actual result |
|---|---|
| Compiler | 288/288, 23 files, 212.45 s. Includes 32 delivery, 34 closure and 27 input frontier tests. |
| Integration | 26/26, six files, 454.38 s. The two additive host files ran three modes each. |
| Serial VICE | 47/47, seven files, 434.73 s. Respectively 8, 9, 2, 3, 4, 17 and 4 cases, no skips. |
| Additional serial collateral replay | `PROOF_VERSION=hardened29` with isolated `collateral.probe.test.ts`, one worker, no file parallelism, 5/5 in 8.17 s. |
| Frontier | Saved 703 B and acquisition 883 B matched independent strict ACME in both traversal orders. Decisions, costs and hashes agreed. Winning feasible ordinals 9/1 and 7/2 respectively; actual attempts 43 and 44 including reference. |

The [applied reviews](05-findings.md#phase-2--bounded-proof-reviews)
cover the bounded correction. VICE-verified / hardware-unverified.
Expert 2.0.4 at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`6502-lowering-casebook.md#loads-stores-and-moves`,
`il-and-optimization.md#memory-effects-and-volatility`,
`sfa-and-abi.md#interrupt-route-completion-gate`,
`c64-memory-and-runtime.md#interrupt-entry-and-exit-contracts`;
`BLEND65-SPEC-4-038b70e9`, `MOS-PGM-1976`, `CBM-C64-KERNAL-03`,
`MOS-6526-1981`, `ACME-097-R266`, `VICE-310-MANUAL`.

#### Applied size assessment

These are function modules. Commit counts cover both 90 days and all
history before this checkpoint. The two retention decisions are in the
registry. The split previews require separate scope beyond AR-P24.

| File | Evidence and verdict |
|---|---|
| `optimization-argument-delivery.ts` | 1,041 / 700 lines, 5 commits. Entry/domain and extent 37–282, demands and identities 291–409, projected writer scan 425–546, local proofs and producer 552–708. Longest `argumentDelivery` 724–1032, depth six at 849–867 and 933–940. **Split preview:** separate fixed-caller and startup admission with the projected scan into `fixed-argument-reads.ts`; expose admission and shared operand checks to delivery and the scan to `lower.ts`. No independent mutable state. The original delivery had only the cleanup consumer; lowering now needs placement even in `none`. |
| `optimization-argument-delivery.impl.test.ts` | 706 / 300 lines, new. Shared `deliver` 83–234, state tests 236–357, `lowerCaller` 360–370, longest group 372–706, depth three. **Keep whole:** the same private caller, effects, and lifetime fixtures bind both positive and negative mutations. |
| `optimization-cleanup.ts` | 1,172 / 700 lines, 25 commits, eight importers. Longest `copyForward` 319–514, depth six at 550–553. **Split preview:** the independent label rule at 966–1032 retains the earlier `empty-block.ts` boundary. The scheduler now passes the original inventory and returns the separation dependency. |
| `lower.ts` | 1,052 / 700 lines, 66 commits. Longest transaction 128–1025, depth eleven at 810–831. **Keep whole:** startup, late requests, selection, projection and final binder depend on the same local transaction. Recent Room changes also span that state. |
| `closure.impl.test.ts` | 752 / 300 lines, 9 commits. Fixtures 14–119, new pending reads 121–198, graph helpers 201–251, longest group 252–752, depth four at 141–143. **Split preview:** isolate weighted graph/clique checks and their enumeration oracle from late demands, stack routing and placement. Share only the small private inventory builders via a test fixture. No production consumers. |

## Specification freeze

The independent authors used the public source, platform behavior, cost
requirements and test helper interfaces. They did not inspect compiler
implementation. The following cases were run before production changes to
their units.

| Unit | Directed integration RED | Directed serial behavior controls |
|---|---|---|
| T-119 | `test/rd08/finite-loop-single-trip.spec.test.ts`: all four `size`/`balanced` plain/displaced cases failed on emitted work bytes. Each retained X initialization, an indexed store, increment, comparison and backward branch. | `test/rd08/finite-loop-single-trip-vice.spec.test.ts`: **5/5**. Ordinary, displaced, `none`, zero-trip and three ordered raster read/store pairs reached their live endpoints. |
| T-133 | `test/rd08/predicate-proved-return.spec.test.ts`: exact edge is `4C 94 08`, expected `A9 02 60`. The positive 237-byte and separate 120-byte fallthrough ceilings passed. | `test/rd08/predicate-proved-return-vice.spec.test.ts`: **4/4**. Five `size` inputs reached distinct return paths and the shared comparison; the three other modes passed their caller-visible control. |
| T-152 | `test/rd08/cross-join-nmi-consumption.spec.test.ts`: **12 intended RED** across `size`/`balanced`/`speed` and all four profiles; **4/4 `none` controls**. Incumbent 36 emitted B, peak 6, 75/67 complete route clocks versus 27 B, peak 5 and 57/55 clocks. | `test/rd08/cross-join-nmi-consumption-vice.spec.test.ts`: **16/16** over two disjoint serial invocations, first PAL/6581 and then the other three profiles. Each image executed both Timer A NMI arms through `$FE43` and the installed vector. Each checked hardware-stacked status and PC, one ICR read followed by both stores, and caller and vector restoration. |
| T-155 | `test/rd04/partial-initializer-evidence.spec.test.ts`: **2 intended RED** on initializer ownership and missing startup bytes, and **6/6** retained-call controls. Validators accepted the published sidecars before the targeted failures. | `test/rd04/partial-initializer-evidence-vice.spec.test.ts`: **2/2** baseline behavior controls. Both omitted tail bytes survive and the effectful initializer reads once before the store through a reached startup call. |

Commands used `yarn vitest run --config vitest.integration.config.ts
<host file>` and one serialized `yarn vitest run --config
vitest.vice.config.ts <two runtime files>` in the repository. The pre-change
PRG and bridge comparator identities are in [Phase 1 evidence](08-phase-1-evidence.md).

| Specification | SHA-256 at freeze |
|---|---|
| `test/rd08/finite-loop-single-trip.spec.test.ts` | `d56d0c5995646f52cc3177264581819f228035644824d5d2dad207e3d1b28fc1` |
| `test/rd08/finite-loop-single-trip-vice.spec.test.ts` | `c05ebeb9af637f91591dd40fa97f10fa3d50af962ed882079ab9c2f8e220a6fb` |
| [Predicate host](predicate-proved-return.spec.test.ts.txt) | `c133d0822d328c0cde3d2d292faddacc4e76667fa35a5f592075d89764e87c88` |
| [Predicate runtime](predicate-proved-return-vice.spec.test.ts.txt) | `9cafbfc865eb0543dc146ffd7961556ba2d4f94d5bfa2a990f2eddddfd68ae40` |
| [Cross-join host](cross-join-nmi-consumption.spec.test.ts.txt) | `d36da126723ceab867dbafc84f32af42a952ae8a089bb28b7d5163a27e0a8315` |
| [Cross-join runtime](cross-join-nmi-consumption-vice.spec.test.ts.txt) | `8ae99e404f3a27ef25dff19ef9c8f26afc0e988ef6640acbba924cc260b4fab5` |
| [Partial initializer host](partial-initializer-evidence.spec.test.ts.txt) | `c4a02347fea0bd15b9c8ea3c53208eda84a5e2ba4ac4c05f6dd732e0b795a97c` |
| [Partial initializer runtime](partial-initializer-evidence-vice.spec.test.ts.txt) | `ed3801dbe4577cee79fa60b71abbb3222f400577e9e14ed5bacebc0fa4b738ba` |

The predicate, cross-join and initializer files were retained unchanged outside
automatic discovery during proof. The qualified predicate and cross-join
specifications are now active with their frozen bytes intact. The cross-join
baseline confirms reachable behavior; reached proof mutations below
separately check equal incoming stack depths, alternate entries and A at the join.

The initializer's effectful control proves I/O order and the physical call.
It is a single-module case and does not qualify retained-interrupt frame
observation.

## Partial-initializer frame contrast

The strict ACME replay of the public, 101-byte PAL/6581 `size` PRG uses
the original Phase 1 hash. The equally strict 97-byte inline contrast
has SHA-256 `25b3506eaca94f36691e061caaf3780a771b84a56d9395dc0ee93314c8b02f95`.
It removes the `JSR`/`RTS`, moves the same two initializer instructions
into startup and re-places following code. Neither review nor test changes
were needed to produce the contrast.

On both images, a retained `$0318` owner receives a genuine one-shot CIA2
Timer A NMI through `$FE43` immediately after the supplied byte's store.
The hardware stacks `$0849` (call) or `$0835` (inline) and the same
represented status. The handler acknowledges `$DD0D` once, persists the
hardware-entry stack pointer to ordinary RAM, and restores A/X/Y/P/SP
on its own RTI. Main sees the same `[9, $BB, $CC]` in both cases. The
captured byte differs: `$F0` with the call versus `$F2` with inlining.
Matching final CPU state and initializer data do not recover that effect.
The cooperative entry offers no proof that an installed predecessor cannot
observe the dropped frame. Keep the public call under this contract.

### Current initializer evidence and publication controls

On `e8d07722` the [original manifest](#original-test-manifest) selects
`closed:original:compact-looped` for this PAL/6581 `size` input. The
published source range for `[9]` (bytes 35–38, end exclusive) covers
`$0844–$0849` in two adjacent segments belonging to the actual initializer.
All three bytes of `values` are available at `$0864–$0867`. The startup
entry occupies `$080D–$083B`; the call at `$0830` is inside that interval,
the store is not. The ordinary build succeeds with truthful attribution.

The isolated host test again failed only at `:145:25` and `:87:59`
with all six retained-call controls passing. Reassembled all seven
listings with strict ACME. `size` on all four cooperative profiles and
PAL/6581 `balanced` and `speed` produce the same 101 B image above.
PAL/6581 `none` produces 639 B, SHA-256
`9ff3100ed523f45a8bce4113df8ede5536ad4e752b6f07de443e91787a62ca67`,
calling `$095F` and storing to `$0A7E`. Each entry calls its initializer
once and the linked sequence still costs 9 B / 18 clocks including return.

Two disposable Node loader faults exercised the existing evidence writer
after a successful 101 B publication. In `services/evidence-records.ts`,
make only the lookup for `init.src/game.blend:13:39` at line 308 return
`undefined`, or separately override only the `startup.entry` range end
at line 299 with `$080C`. Each injection fired once. The first reached
`Reachable function has no final machine function`; the second reached
`.debug.json: debug evidence is malformed`. Both returned
`ARTIFACT_EVIDENCE`, preserving the previous `current.json`, directory
entries and every published file digest. These are corruption controls
on the incumbent, not a public inline build.

The independent design challenge found no frame to reuse: startup falls
through to `main` (`layout/startup.ts:704–706`). The held status byte
and transient `PHA`/`PLP` at `layout/startup-status.ts:186–198` do not
reproduce the two return-address bytes while the initializer runs.
Recreating the frame adds work beyond `LDA #9; STA abs`. `SEI` already
executes and does not mask NMI. By [the cooperative entry rule](../../../../../spec/15-platform-profile.md),
lines 284–289, a program without generated NMINV installation cannot
assume a stock predecessor. A constant literal and no source callback
therefore do not prove that removing this call is unobservable.

### Same timer, separate stack and output observations

On `e8d07722` the [frozen startup test](partial-initializer-evidence-vice.spec.test.ts.txt)
passed both cases in isolation. The literal image matched the 101 B
incumbent. The effectful initializer read `$C002` once before its store
through a reached call. Its 108 B PRG, SHA-256
`d10108c74ae2c397b6e459642ba7fb9342c6d9b922990cb33913cd29b159eeab`,
selected `ec8448a8d072c92a1c52e1179289867fe24963ca071d417f74f788331fae4328:c64-pal-prg-kernal-6581:closed:original:compact-looped`.
Both strict links matched. The unchanged `test/rd04/partial-array-construction.spec.test.ts`
passed all 16 serial `none` cases across four profiles.

The two additional paired probes used the [same two strict images](#partial-initializer-frame-contrast).
To reproduce the contrast, substitute the two store-sequence instructions
for `JSR $0844`, remove the entire six-byte initializer function and move
`main` to `$083D`, restoration to `$0846`, `values` to `$0860` and startup
state to `$0863`. Reassemble all references. This is a hand-priced
97 B contrast, not a selectable compiler recipe. Loaded / resident B
are 99 / 105 versus 95 / 101, including six uninitialized resident bytes
in each. The generated stack peaks are three versus two bytes, with no
ZP or scratch. The local saving would be four bytes and 12 nominal clocks.

In VICE 3.10, PAL/6581, use a fresh process for each image and latch.
At `$E136` replace the stock predecessor at `$0318` with `$C800`;
at `$080D` turn off display and sprites, seed `values` with
`$35,$BB,$CC` and `$C000` with `$DB`. At `$0830` both runs start with
A/X/Y/SP/P = `$3C/$2F/$00/$F5/$04`, port mapping 6 and VIC-II, SID,
CIA1 and CIA2 model resources all zero. Clear the CIA2 masks, stop both
timers, drain ICR, set Timer A to the indicated decimal latch, enable
its mask and write `$19` to `$DD0E`. This matches the arming boundary
and delay, not necessarily the instruction at interrupt acceptance.

| Latch | Retained handler sample stored at `$C880` | Call: resume PC / sample | Inline: resume PC / sample |
|---:|---|---|---|
| 3 | Hardware-entry SP after compensating for two handler saves | `$0849` / `$F0` | `$0837` / `$F2` |
| 30 | Ordinary `LDA $C000`, with no frame inspection | `$083E` / `$DB` | `$0847` / `$09` |

At latch 3 the stacked status was `$24` versus `$A4`, unlike the
earlier after-store pair. At latch 30 hardware-entry SP was `$F2`
in both runs. The handler read the
application output **before** its store on the call image and **after**
it on the inline image. This is a timing distinction for this schedule,
not a universal cycle-order requirement. Ignoring private frame contents
alone does not make these two observations agree. Both images still
finished with output 9, the two omitted bytes intact and no tail stores.

The handler prefixes were `PHA; TXA; PHA; TSX; INX; INX; TXA` and
`PHA; LDA $C000`. Both then ran `STA $C880; LDA $DD0D; STA $C881`,
restored X if saved, restored A and executed `RTI`. Each one-shot
returned `$81` on the single ICR read. The entry and resume checks
covered A/X/Y, represented P including D/I, SP and stacked PC. Each
returned to SYS with the retained vector intact. No generated handler,
chain, helper or shared function home participates. The external
handlers cost 20 B / 44 clocks and 15 B / 29 clocks respectively.
Hardware entry adds three stack bytes and seven clocks; the `$FE43`
stub adds four existing ROM bytes and seven clocks. The two routes
therefore cost 58 and 43 nominal clocks including `RTI`. These tests add
no PRG bytes and establish no external stack or completion bound.
VICE-verified / hardware-unverified.

## Single-trip trial

The `mixed` candidate retains the counted X-first and Y-first constructions.
Before the zero-page correction, the candidate passed build/typecheck,
182 directed implementation tests and 17 linked integration cases. The
five live cases in the frozen VICE suite were 3/5; the two optimized single
trips failed only the trace event list at restoration entry. The existing
eight-trip Gap B serial test passed. The ordinary candidate PRG is
114 bytes, SHA-256 `f155fb9766c1f4cc464d3b5cc6628b3b1e4b781140fed5a6f22ad2b1c4d1b105`;
strict ACME matches. The selected body at `$0852` is five bytes and
falls through to `$0857`. At `$0857` the written byte is `7` and the two
adjacent sentinels are unchanged. A stopping store checkpoint reported
the expected trace at `$0857`; under a non-stopping tracepoint, it appeared
after the `SEI`. The proposed exact observation-only change passed **5/5**
in scratch after the zero-page correction. The frozen test remains
unchanged; see [AR-P4](00-ambiguity-register.md#ar-p4-runtime--t-119-vice-observation-point).

The zero-page correction binds `STA zp` at two bytes and three clocks.
The carry observer inserts `LDA #0; ADC #0` on the real caller continuation:
the `LDA` kills A dependence but not C. The focused case passes with the
full exit-state mask and fails when only its C bit is removed. The production
draft and both unchanged tests are preserved in local worktree
`optimization-single-trip-proof` at `2125b3eb`. The worktree patch was
compared byte for byte before removing the draft from shared discovery.

The final isolated worktree passed the frozen offline install, build,
typecheck, **184/184** directed implementation tests and **17/17**
integration tests. A separate public zero-page probe linked
`A9 07 85 02` in all three optimized modes; strict ACME matched the
157-byte PRG, SHA-256
`86e6c5a115a3450d050d4ca90f96d89af96ab688c2c56635408ae074354392bf`.
A PAL/6581 VICE replay reached the four-byte body at `$085B`, observed
one store to `$02` and two preserved neighbors, and reached the restore
entry at `$085F`. The separate `none` control reconciled at 254 bytes.
After the user approved AR-P4, the isolated runtime spec matched the
approved successor digest and passed **5/5** on the pre-reporting-fix
compiler. Only the two optimized single-trip cases advance through
the initial restore `SEI` before reading the trace.

The independent correctness reviewer received the complete zero-context
diff inline against `3af2c117` (seven tracked files and both new specs).
The isolated checkout's diff SHA-256 is
`297c000b1a1a1fe5c9796d956de145d4c6df41a7e39255401ea8601b88fafad6`.
The existing implementation suite gained 109 lines with no deletions;
the two specification hashes match the freeze above. A read-only
`git apply --check --reverse --unidiff-zero` accepted the packet
against all nine paths in the isolated checkout.

The reviewer cleared the additive tests and found two publication defects.
Rebuilding the original PAL/6581 `size` witness in the isolated checkout
reproduced the exact 114-byte hash above, with strict ACME byte equality.
An independent decode of the actual straight-line instructions from
`$080D` through `RTS` gives 100 nominal clocks for startup entry, six
for the direct store body, and 47 for restoration: **153 nominal clocks**,
excluding external interrupt and VIC stalls. Both linked indexed loads use
page-aligned bases. `.costs.json` instead reports **100–101 clocks** for
`program.entry-to-return`, and `.debug.json` contains the rule
`fixed-counter:x` even though the body has no counter. See
[AR-P9](00-ambiguity-register.md#ar-p9-runtime--t-119-published-evidence-after-completion).

The new independently authored `test/rd08/finite-loop-single-trip-evidence.spec.test.ts`
failed both intended assertions before AR-P9 (SHA-256
`457f1af68026db62421bd3da65831065ffd22d010a4ee9c9d95865b326c7b891`).
After AR-P9, debug passed and the cost assertion still failed at the
100-clock lower bound. The public image still has the same 114-byte
hash. The reported range is now 100–155.

A read-only load-time contrast in the isolated build replaced the
alternative-path combination on unconditional edges with a sequential
sum. The exact same single-trip bytes then report 153–155. On a
separate `function main(): void { poke($C000, 7); }` `size` build the
same contrast changes the report from 66–121 to 122–124 on identical
PRG bytes, SHA-256
`612cc054966586e331a220cecb26eac05bc8a8350965790bca77582dc84e7b76`.
The contrast was a load-time probe with no source edit. See
[AR-P10](00-ambiguity-register.md#ar-p10-runtime--t-119-sequential-cycle-accounting).

With the approved AR-P10 production code applied in the isolated
checkout, both public `size` builds again matched strict ACME byte for
byte. The 114-byte single-trip PRG retained its SHA-256 and reported
153–155 clocks; the 91-byte no-loop control retained its SHA-256 and
reported 122–124. Each range matched the selected candidate's exact
cost vector, with the expected `mixed:compact-looped` and
`original:compact-looped` recipes respectively.
The compiled cycle walker also reports 12–13 for a direct fallthrough
to a restoration block, 15–16 for the same path via a three-cycle
unconditional jump, and `unknown` when the jump target is missing.

Final isolated `yarn typecheck` and the affected build passed. The
compiler machine/service slice passed 2,693 tests with two existing
skips. The eight public integration files passed 108 of 109 tests,
including both new evidence assertions, the four single-trip shape
cases and 13 Gap B host controls. The failure is the existing
PAL/6581 saved-input `speed` payload pin: 809 versus 701 loaded
bytes. The test stops there, before its acquisition `balanced` and
`speed` checks. Both input `size` identities and the separate Boing
Ball, acquisition-construction and NMI host controls passed.

The affected runner stopped before the VICE tier. A separate serial
invocation on the identical isolated candidate passed 6/6: the five
single-trip cases (including active ordinary `size` and displaced
`balanced` paths) and the existing eight-trip Gap B fill.
`VICE-verified / hardware-unverified`. Static fix-only re-review
cleared the cycle and debug changes, but the saved-input pin blocks
promotion.

The candidate remains in `optimization-single-trip-proof`. The final
production-and-specification diff (tracked compiler binary diff
followed by no-index additions for the host, evidence and VICE specs)
has SHA-256
`fa27088c27e32036d7f85bb602be1f0ddc603536a9d844ac31d2115584d7a028`.
Both approved test digests and all 22 shared input/oracle digests
were rechecked. The shared protected test has no edit.

### Input ranking after AR-P10

A paired public PAL/6581 build changed only the two unconditional-edge
accounting cases at load time. All eight published PRGs matched
independent strict ACME. The previous edge accounting matched both
protected `speed` counts, and the corrected edge accounting changed
both `speed` winners. `balanced` retained the compact-looped bytes
for both inputs. The affected integration check independently retained
both `size` pins.

| Caller | Compact-looped payload / resident | Compact-unrolled `speed` payload / resident | Corrected reported cycle ranges, looped → unrolled |
|---|---:|---:|---:|
| Saved | 701 / 746 B | 809 / 854 B | 657–7,073 → 497–6,835 |
| Acquisition | 935 / 983 B | 1,060 / 1,108 B | 671–7,492 → 511–7,254 |

Both use the Closed `mixed` recipe. ZP stays at 14 B and scratch at
zero. Generated stack stays at 5 B for saved and 6 B for acquisition.
These are reported path ranges, not independently proved worst-case
times. The previous edge accounting reported 51–7,070 and 51–7,486
for the two looped images. The displaced startup policies trade
108 and 125 loaded bytes for lower reported cycle bounds. The
`speed` selector is still cycle-first; the mode's comparison policy
was not changed.

| Caller | Incumbent PRG SHA-256 | New isolated `speed` PRG SHA-256 |
|---|---|---|
| Saved | `0dcf3b28e8c7733734358c463ac9cffa7583a0c3164ad023da53dfc19deca8ec` | `b11444955731fc90927b4006d9351c9bd175cf42826d055f49551591ae0a3855` |
| Acquisition | `761eb2bb4e87fed84d336d3f57a5218e5dbd07797e09f81e5846dcd2bcf5eefc` | `41bdc97bb9193a8bde57bffaa5ea3c490e05df6da9e1df02c05fa3a32aaf7a6a` |

A separate walker probe still reports 2–8 for `BNE` over one `NOP`
to a same-page return. The linked shape's two nominal paths are
3 + 6 = 9 and 2 + 2 + 6 = 10 clocks. The conditional transfer also
runs in sequence with its chosen successor; its accounting was
explicitly outside AR-P10. This probe establishes a remaining lower
and upper bound defect in the general walker. A read-only contrast
added both bounds of the conditional transfer to the joined successor
range. It enclosed the microprobe's two paths (8–11) and left both
PAL/6581 `speed` winners byte-identical. Its reported ranges were
673–7,213 → 513–6,975 for saved and 697–7,641 → 537–7,403 for
acquisition. This is a conservative contrast, not an exact
branch-cost correction or a worst-case proof.

On the two exact saved-input hashes, one serialized PAL/6581 replay
per image checked all 11 snapshot bytes, closed DELETE and open
joystick result bytes, no device access in the saved work, no snapshot
rewrite after the copy, and stack/status through the SYS return.
With VIC DMA and external interrupts disabled for this timing probe,
observed clocks were **1,847 → 1,662**: startup 291 → 200, work
1,283 → 1,281, and restore 273 → 181. The 185-clock saving on this
input is genuine. It does not prove a worst-case advantage or
preserved behavior under all retained interrupt arrivals.
`VICE-verified / hardware-unverified`.

The two exact acquisition hashes passed four serial PAL/6581 replays:
one all-high scan and one timer-output refusal for each image. The
normal path preserved the 14 ordered CIA1 reads, the 15 writes
including direction restoration, the quality-0 snapshot and both
open inputs. The refusal read the two timer controls, issued no
CIA1 writes and returned ten zero bytes, quality 2 and two uncertain
inputs. SYS status and stack, and CIA1 direction, were restored.

| Acquisition path | CompactLooped complete clocks | CompactUnrolled complete clocks | Work-only clocks, looped → unrolled |
|---|---:|---:|---:|
| All-high scan | 1,250 | 1,153 | 771 → 858 |
| Timer refusal | 725 | 541 | 246 → 246 |

Startup plus restore fell from 479 to 295 clocks in both cases.
The normal work grew by 87 clocks, so its end-to-end gain is 97
clocks. This replay used the same masked timing setup as saved and
did not exercise a returning `RESTORE`. It is not the independent
T-145 expert-parity or carry/retained-NMI gate.

#### Retained NMI rejects the new saved-input startup

A separate two-run PAL/6581 replay loaded both exact saved PRGs.
The no-hook caller retained an existing NMINV owner outside compiler
storage. At the same SYS entry checkpoint, CIA2 DDRA started at `$A7`
and a one-shot CIA2 timer with latch 70 requested NMI. The owner
acknowledged `$81`, cleared DDRA bit 5, returned to the stacked PC,
and preserved A/X/Y, represented P and SP. The NMINV link and both
input answers survived.

| Saved image | DDRA capture instruction | NMI return PC | Completed capture slot | DDRA after SYS return |
|---|---:|---:|---:|---:|
| CompactLooped incumbent | `$0825` | `$0839` | `$0ACD = $A7` | `$A7` |
| CompactUnrolled `speed` | `$0866` | `$0842` | `$0B39 = $87` | `$87` |

The same retained event hits after the incumbent capture and before
the new capture. Both images faithfully restore their own saved value;
the values differ. This is a reached compatibility refusal, not a byte
pin that can be updated to admit the candidate. It applies to this
saved/no-hook witness. The acquisition image uses a different entry
contract; this test does not claim an independent retained vector
owner is permitted there. See
[AR-P11](00-ambiguity-register.md#ar-p11-runtime--protected-input-speed-selections).
`VICE-verified / hardware-unverified`.

The bounded change keeps the fixed-loop selection source and indexed
observer tests together. The producer's scheduling, emitted control
operations and final proof share one per-function state. The test
mutations share the same private source-to-placement helpers and
exercise one observer contract. This change introduces no independent
owner to justify splitting either file.

#### AR-P11 — startup admission price

The independent challenge identified the final **size-quality winner**
in the `speed` build as the comparison anchor. It can differ from both
the canonical reference and a separate `size` build. On `20f52c67` a
process-only contrast loaded the isolated AR-P10 cycle walker, then
compared the final placed challengers against that build's `baselineEntry`
before ranking. It exercised the existing `sameWrappingClearStartup`
comparison on returning compact-looped entries with an actual capture
loop and no initializers. Refusals retained their IDs with a semantics
reason and no cost vector.

| PAL/6581 `speed` | Unguarded loaded B / reported clocks | Guarded loaded B / reported clocks | Newly refused / all records |
|---|---|---|---:|
| Saved | 809 / 497–6,835 | 701 / 657–7,073 | 8 / 42 |
| Acquisition | 1,060 / 511–7,254 | 935 / 671–7,492 | 5 / 42 |

All four PRGs matched strict ACME and the [earlier paired hashes](#input-ranking-after-ar-p10).
Each guarded build kept only `closed:mixed:compact-looped` feasible.
That is a real cost of conservative admission: even other looped choices
failed this comparison. The shorter images recover 108 and 125 resident
bytes respectively, with no change to ZP, generated stack or scratch.
The reported ranges still have the conditional-transfer defect above.
These probes neither qualify the remaining relocations nor establish
that every rejected image is observably different.

The saved refusal has a reached counterexample. Acquisition's required
stock predecessor still permits RESTORE; the masked timing run does not
prove that route. Require separate proof before admitting the changed
startup. The proposed two-owner scope is recorded under
[AR-P11](00-ambiguity-register.md#ar-p11-runtime--protected-input-speed-selections).

#### AR-P11 — applied startup admission

On `ce75867c` plus the applied ST-01 changes, the public PAL/6581
`speed` build checks the actual size-quality incumbent before cycle
ranking. It needs a returning cooperative capture and restore loop,
including the two `BPL` targets, fallthroughs and returning tail. A
requested policy is insufficient. As in C and Rust, removing private
induction work is legal only where no observation depends on it. Blend65
also requires the explicit status, effect order and selected entry
contract to survive.

| Strict ACME image | PRG / loaded / resident B | ZP / generated stack / scratch B | Reported clocks | SHA-256 |
|---|---|---|---|---|
| Plain single trip | 114 / 112 / 123 | 0 / 3 / 0 | 153–155 | `f155fb9766c1f4cc464d3b5cc6628b3b1e4b781140fed5a6f22ad2b1c4d1b105` |
| Displaced single trip | 88 / 86 / 106 | 0 / 3 / 0 | 119–121 | `b88c9c60c94c1130d97eb84fd194357ab6aaa9b5d5a8d18470bfa00b485e0b6f` |
| Eight trips | 121 / 119 / 130 | 0 / 3 / 0 | **Incorrect: 223–225** | `b999e23164591e3f09d9a5f63225ac8fc77755bc6e8e45ffaefabb588e31d1c3` |
| Saved `speed` | 703 / 701 / 746 | 14 / 5 / 0 | 657–7,073 | `0dcf3b28e8c7733734358c463ac9cffa7583a0c3164ad023da53dfc19deca8ec` |
| Acquisition `speed` | 937 / 935 / 983 | 14 / 6 / 0 | 671–7,492 | `761eb2bb4e87fed84d336d3f57a5218e5dbd07797e09f81e5846dcd2bcf5eefc` |

Twelve strict `acme --strict-segments -f cbm` reconciliations of the
three loop sources cover all four modes. The three optimized modes
agree per source; `none` is 200 / 174 / 200 PRG B respectively.
The single trips select `closed:mixed:compact-looped`: `A9 07 8D 71 08`
or `A9 07 8D 60 08` falls through to `SEI`. Both cost 5 B / 6 clocks,
or 6 B / 12 clocks with a separate `RTS` when required. An independent
instruction walk from `$080D` through `RTS` gives 48 instructions / 153
clocks and 39 / 119. Neither requires loop storage or a new helper.

**Counted control MC-001.** The unchanged `closed:x-first:compact-looped`
image executes 80 instructions: 100 startup clocks, 4 setup clocks,
eight 9-clock store/update/compare groups, seven 3-clock branches at
`$085C` to `$0856`, one 2-clock exit to `$085E`, then 47 restore clocks.
The sum is **246**, excluding interrupt service and VIC stalls. The
same PRG on the pre-ST-01 Room compiler reports 100–225. Sequential
addition changes the lower endpoint, not the missing 23 clocks:
`entry-path-cycles.ts:397–423` prices the header instructions without
its branch. Counted handling and general conditional costs are outside
AR-P10. Retain the finding, not the range as a valid bound. The input
ranges are also reports, not deadlines.

The separate cycle-exact VICE 3.10 replay on `b999e231` traced `$080D`
at 2,970,597, `RTS` at 2,970,837 and `$E147` at 2,970,843. All eight
branch deltas match the independent decode: **246 clocks** total.

**Competition and faults.** Forward and reverse enumeration give
identical decisions, totals and PRGs for both input callers. Of 42
distinct IDs each, 8 saved and 5 acquisition challengers become single
`semantics` rejections without vectors; `closed:mixed:compact-looped`
alone remains feasible. Removing capture, restore or tail, changing
initializer/restore/policy metadata, or crossing an indexed reload or
branch page fails the appropriate domain/comparison check. A safe
one-byte private state rebase passes. Real startup construction excludes
`[]` and `[2]`, includes `[3]` and `[2,3,4,4]` only without initializers,
and rejects `[3,5]` as noncontiguous. A gapped public placement at
`$03` and `$80` selects unrolled startup with zero new refusals.

For `zeropage { place(at: $03) owned: byte[9]; }` with
`owned[3] = 7; poke($C100, owned[3]);` the pre-ranking probe independently
compared the actual startup blocks, constructor facts and state interval
for Direct and Closed. All three are deeply equal. Of six feasible
entrants **both** `original:compact-looped` candidates compete in the
stable-ID tie. Each has 115 loaded B; four other records are refused.
Both traversals select Closed, 117 PRG B, SHA-256
`6e0d9116023b38a0934705a678e8ad9a9dc56d093ac771b56224f34a3f1da8cd`.
Deleting only the Direct map entry while retaining its feasible row
before admission yields `COMPILER_INCOMPLETE` at startup selection.
The publication directory and the prior PRG remain identical.

**Interrupt witnesses.** Four serialized `placed-startup` replays on
VICE 3.10 `x64sc`, `-model c64 -pal -VICIImodel 6569 -sidmodel 0
-ciamodel 0`, KERNAL 901227-03, used the two exact guarded hashes and
the [unguarded pair](#input-ranking-after-ar-p10). CIA1 IRQ disabled,
`$DD02=$A7`, CIA2 Timer A latch 70 armed at `$080D`. Each reached
`$FE43`, one `$DD0D` acknowledgement, stacked P `$24`, resumed at
`$0839` guarded or `$0842` unguarded with registers, status and stack
restored, then returned to `$E147` with original I/D and stack.
Saved uses the retained `$C800` owner. It persists `$81`, clears bit 5
of DDRA with a read and a separate store, and returns via `PLA; RTI`.
The 17 external bytes cost 31 nominal clocks plus 14 for CPU entry and
the four existing ROM stub bytes, four incremental stack bytes, zero
emitted bytes. Saved returns `[0,1]`, DDRA `$A7` versus `$87`.
Acquisition has the required stock `$FE47` predecessor and returns
`[1,1]`, DDRA `$A7` on both. This observation does not establish
equivalence for different arrivals. No new sink, vector link or
interrupt wrapper. The existing acquisition route retains its own
[qualification](10-workload-candidate-evidence.md); external stack,
firmware completion and all-arrival timing remain unknown.
VICE-verified / hardware-unverified.

**Applied verification.** The `ce75867c` compiler diff followed by the
three added specs in path order hashes to
`3b78728006f7f5ec407693b72e65b7973d744fd9cc5059eea70ea15b02a1aab9`.
The two host digests match the independent freezes. Removing only the
approved five-line AR-P4 drain from `ca76e0a3` recovers `c05ebeb9`.
`yarn build`, `yarn typecheck` and targeted Prettier passed. The selector
widened to the complete checkpoint; the validated direct slice used:

- `yarn workspace @blend65/compiler test` with `--maxWorkers=1
  --minWorkers=1` on `src/machine/fixed-loop-selection` (both files),
  `optimization-cost.spec.test.ts`, and the service files
  `size-observer-register-index`, `size-observer-selected-loops`,
  `size-observer-loops`, `size-selection` (implementation tests) and
  `input-size-frontier.spec.test.ts`: **323/323**, 142.61 s.
- `yarn vitest run --config vitest.integration.config.ts` on the two
  new host specs, `finite-loop-invariant-load.spec.test.ts`,
  `optimizer-exact-output.impl.test.ts`, `optimizer-acquisition-output.spec.test.ts`
  and `test/rd05/input-acquisition-construction.spec.test.ts`:
  **35/35**, 387.54 s. The protected `speed` assertions ran.
  `test/rd05/input-saved-query-output.spec.test.ts` belongs to this
  tier and passed **4/4** separately, 4.72 s.
- `yarn vitest run --config vitest.vice.config.ts` ran **27/27** in
  four files, 229.63 s. Under `test/rd08/`, `finite-loop-single-trip-vice`
  ran both completed stores, `none`, zero trips and three raster reads;
  `finite-loop-invariant-load-vice` ran the eight-trip fill.
  `optimizer-saved-output` and `input-acquisition-nmi` ran 17 and four
  cases respectively. The host-only saved-query file in the filter
  contributed zero cases to this count. All root slices used
  `BLEND65_TEST_WORKERS=1` and the existing deadlines.

**Size assessment.** Function modules, no class over the project limit.
Counts are 90-day / all-time commits. Block depths include function bodies.

| Owner | Evidence and verdict |
|---|---|
| `fixed-loop-selection.ts` | 976 / 700 lines, 14 / 14 commits. Preparation 99–347, emission 356–562, completion 570–668, longest `finishFixedLoops` 671–976, depth five at 378–390. `lower-function` and `lower-control` share one schedule; recent hoist and liveness changes span the same state. Keep whole: separating completion would expose private block substitutions and proof state. |
| `size-observer-register-index.impl.test.ts` | 780 / 300 lines, 4 / 4 commits. One suite 197–780, longest nested group 198–305, depth four at 321–378. Completion, indexing and hoist mutations consume the same private helpers at 33–195; no importers. Keep whole to avoid exporting the linked pair and proof editors. |
| `size-selection.ts` | 1,848 / 700 lines, 40 / 40 commits. Longest `closeCanonicalStorage` 364–568; depth five at 919–934. Canonical and trial construction share closure, failure and finishing. Startup equivalence at 1473–1634 now has a distinct consumer in `services.ts` as well as application candidates. Split preview only: `size-startup-equivalence.ts` could take the two layout/profile predicates plus private `sameBorrowedBytes`, using a type-only layout import and retaining re-exports for callers. No refactor or registry change under the two-owner AR-P11 scope. |

`machine-types.ts`, `evidence-records.ts` and `services.ts` have current
retention decisions. Expert 2.0.4, `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`il-and-optimization.md#two-oracle-proof`,
`mos-6502-family.md#status-flags-as-dataflow`,
`sfa-and-abi.md#interrupt-route-completion-gate`,
`c64-memory-and-runtime.md#interrupt-entry-and-exit-contracts`;
`BLEND65-SPEC-4-038b70e9`, `MOS-PGM-1976`, `CBM-C64-KERNAL-03`,
`MOS-6526-1981`, `ACME-097-R266`, `VICE-310-MANUAL`.

## T-133 — Public predicate-proved return

The user approved [AR-P3](00-ambiguity-register.md#ar-p3-runtime--t-133-mode-admission).
The isolated checkout was pinned to `90160ed2`; both unchanged, independently
authored oracle hashes at the top of this record were checked on activation.
The host run failed only the intended shape (`4C 94 08` versus `A9 02 60` at
`$08CF`); both no-growth controls passed. The first implementation run of that
same file passed **3/3**.

On the PAL/6581 fixture, the checked source zero test at `$088A` is the sole
entry to the checked threshold at `$08C8`. Its untaken `BCS` is the sole edge
onto the physical three-byte bridge. Both the bridge and its immediate
predecessor have unique origins. The shared comparison at `$0894` remains
byte-for-byte intact. The approved late check matches both `seed` loads to the
same ordinary private binding at `$08F4`; neither intervening source/machine
block writes it. The incoming `CMP #5` and the omitted seed test both leave C
clear on this edge. `LDA #$02; RTS` preserves the old caller-visible A/N/Z/C,
X/Y/V/D/I, return PC and stack effect.

| Public PAL/6581 comparison | Linked result |
|---|---|
| Before | 237 B PRG, `78475ba251caaebb7b19afafbbb57a6900ee607f6d39c652c7dff66ae5361630` |
| After | 237 B PRG, `ea16f63c24ec0b3dca9fd8394db2c8c89e95c738f4c2be0452a8c2783ad0d29c` |
| Exact changed range | `$08CF–$08D1`: `4C 94 08` → `A9 02 60`; 19 → 8 nominal clocks through `RTS` |
| Both linked images | 235 loaded B, no fill; 253 resident B (11 user BSS, 3 startup BSS, 4 SFA); 3 B generated stack, 0 ZP, 0 scratch |
| Excluded modes | `balanced` and `speed` retain the 237-byte incumbent digest; `none` is unchanged at `7f1193437f3cbe4a273be84355fd4ea435f6fb788ad36a6bc6fd593b26751b8b` |

All eight A/B links matched independent strict ACME. The A/B switched only
the new late-admission call off for its control. A scratch trial that
reused the incumbent's candidate ID after the edit hit the existing
stable-ID tie validator: the published path report changes from 116–733
to 116–731, so the former exact tie is false. The isolated production
draft prices a separate `closed:original:compact-looped:predicate-return`
entrant, retains the pre-edit vectors and selects the new entrant through
the usual `size` comparator. The chosen cost vector matches the final
report. The exact local 11-clock difference is independent of the
whole-program cycle walker and is the cost expectation for this edge.

On the selected incumbent, six scratch negative cases exercised the
actual candidate gate. Inverting either guard, adding a second incoming
edge, inserting a placed alias at the middle or inside the bridge, or
adding an asynchronous source root returned the incumbent unchanged.

The checked fallthrough control remains 120 bytes, strict-match SHA-256
`a7efd0a8ecc00d3e78096b4634b73db90d98fef5a0bdbe37f6c780136ab3df3a`.
Its linked `$0850` begins `AD 77 08 C9 05 B0 03`, with no intervening
bridge and no late entrant. This is the live control for the historical
261 → 264 B refusal, not a reconstruction of that old PRG.

A separate fault probe reached the alternate's final representation
check once on the pre-fix draft. Its injected invariant incorrectly
published the incumbent. On the fixed service the same fault returns
`COMPILER_LAYOUT`, and an injected alternate serialization error returns
`COMPILER_SERIALIZATION`. Each leaves `out/current.json`, the previous
PRG and the output-directory entries byte-for-byte unchanged. Ordinary
candidate refusal still publishes the exact 237-byte incumbent, and the
unmodified winner still publishes the independently linked successor.

The bounded edits stay with the placed-branch owner, the final C64
layout validation and the live publication decision. The matcher needs
the same block sizing and incoming edges as branch placement; the
layout seam preserves the existing immutable interval map; the service
keeps the incumbent, its vector and single publication outcome together.

The affected `yarn test:changed` checkpoint included compiler layout,
machine and service tests (**2,845 passed, two existing skips**);
Boing Ball branch/fallthrough, protected input identities and the
T-133 host tests (**15 passed**); and the serialized frozen T-133
VICE suite (**4 passed**). The latter exercised five inputs on the
candidate hash, including the direct return and the still-reached
shared comparison, plus one behavior case each for `none`, `balanced`
and `speed`. Final build, typecheck, formatting and both frozen
digests passed.

A separate two-run VICE 3.10 replay on the two exact PAL/6581 images
armed the same one-shot CIA2 NMI at the reached bridge. The retained
owner acknowledged `$81`, preserved A/X/Y and represented P, and
returned to its own stacked PC: `$0897` on the incumbent and `$0862`
on the replacement. Both reached the ordinary continuation `$0862`
with A=2, X=`$F6`, Y=7, P=`$20` and SP=`$F5` (from `$F3` before
the bridge). Both wrote the same answer and all eight ordinals, returned
to BASIC `$E147`, restored DDRA to `$A7`, preserved NMINV and restored
incoming represented status and SP through SYS return.
`VICE-verified / hardware-unverified`.

The independent machine, SFA/ABI and platform reviews cleared this
bounded ordinary return under the unchanged cooperative contract.
Lineage: frozen expert `2.0.4` / `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`;
`sfa-and-abi.md#interrupt-route-completion-gate`,
`c64-memory-and-runtime.md#interrupt-entry-and-exit-contracts`;
`MOS-PGM-1976`, `MOS-HW-1976`, `CBM-C64-KERNAL-03`.
The observed PC difference is not a requirement for an identical
ordinary instruction trace. This does not certify external aggregate
stack, firmware completion, physical hardware or a finite deadline.

## Cross-join physical placement contrast

The independent design review identified eager shared-tail placement as a
separate requirement from the edge-consume and wrapper proof. All three
strict complete PRG contrasts link to 892 bytes at the same PAL/6581
addresses and emit 27 handler bytes. From the actual linked branches, the
current eager order costs 40/44 or 44/40 generated clocks; keeping the
then jump and placing the else arm just before the join costs 43/41.
No compared branch crosses a page. See
[AR-P6](00-ambiguity-register.md#ar-p6-runtime--t-152-placed-join-order).

The latter exact PRG has SHA-256
`37fa8ac7f26e3a376f098a501ae48245026c55a3a00d63e87e2f3b0dbcddf79e`.
It reached the real installed NMINV at `$0A47` on both arms on all four
VICE profiles, eight serial executions (one arm per emulator session).
At `$FE43` the stacked resume was `$096E` with P `$22`; KERNAL dispatch
preserved the hardware-frame depth. Each run saw one `$DD0D` load, then
the branch-specific `$C001` store followed by `$0410`, same-image CPU
restoration and live NMINV removal back to `$FE47`. This verifies the
strict contrast, not compiler selection, the published peak or the
no-effect boundary for other handlers and arrival schedules.

## T-152 — public optimized join

The isolated compiler based on `b232f564` selects this body in `size`,
`balanced` and `speed` on PAL/NTSC × 6581/8580. The independent specification
reproduced 12 intended baseline failures and four `none` passes before the
change. The final candidate includes both raw-address and typed-place guards.
Its `git diff --binary` over `block-layout.ts`, `lower-function.ts` and
`lower-state.ts` in path order hashes to
`0a7ac18b10963bc67352ae9fb0f26dd2de68cbce9b5bf7add556d61a1cfef898`.
Build, typecheck and targeted formatting pass. Both specification file
digests match the frozen sources. Final-candidate checks:

- `yarn vitest run --config vitest.integration.config.ts test/rd08/cross-join-nmi-consumption.spec.test.ts`: **16 passed**.
- `yarn vitest run --config vitest.vice.config.ts test/rd08/cross-join-nmi-consumption-vice.spec.test.ts test/rd08/nmi-residual-forms-vice.spec.test.ts`: **18 passed**, including both genuine Timer A arms in each profile/mode plus two unchanged controls.

Hardware remains unverified. The affected checkpoint after exact protected
assertion approval is recorded below.

The optimized `$0A47` body occupies 27 bytes, including the save/restore of A,
`CLD` and `RTI`. It retains the true `JMP $0A5D` and the false-arm fallthrough.
Both arms consume one slot and enter the common output store with the same
sample in A and zero body bytes live. X/Y are never clobbered. The reached peak
is 5 bytes (three hardware, one saved A, one sample), with no handler private
RAM/ZP or scratch demand. The linked arms take 43/41 generated nominal clocks,
with no page-cross penalty, versus 61/53. Hardware acceptance and the four-byte
`$FE43` ROM stub add 7 clocks each and no output bytes, for 57/55 versus 75/67.
The source is callback-only; the pinned exclusive route reads `$DD0D` once
and writes `$C001` before `$0410`. The existing installation and restoration
own the saved predecessor; this handler has no chained exit. `RTI` restores
the hardware frame, including P/D and PC. This is a bounded generated entry;
external aggregate stack, unproved retained-firmware completion, and finite
timing under VIC stalls are not established.

Thirty-two post-fix public links independently matched
`acme --strict-segments -f cbm`. Each row includes all four cooperative profiles.
The host and VICE fixtures have different main bodies, so their hashes differ.

| Fixture | `none`, unchanged: 901 B PRG, 899 loaded | Optimized: 892 B PRG, 890 loaded |
|---|---|---|
| Linked host and protected `CROSS_JOIN` shape | `92dfdfa72045e8042df2694be74a580ba56b288f239d274e1bf8ca6911cf251d` | `12a067631ce83313c46c8dc942925988d07b83bb4abe6ea890d3902390876ae5` |
| Genuine Timer A VICE fixture | `485fb1750a0c3dbc30b88bac581d86ec008de734cb6dfd6ca4f5fac172d5e347` | `fe6e5a361cbe9273e0fe2fc40df65341b2ae31ba7dbc6a28cad2a6dffbce75cd` |

Linked handler bytes:

```text
none       48 8A 48 D8 AD 0D DD 48 AD 00 C0 D0 0D A9 00 8D 01 C0 68 8D 10 04 68 AA 68 40 BA BD 01 01 8D 01 C0 4C 59 0A
optimized  48 D8 AD 0D DD 48 AD 00 C0 F0 07 68 8D 01 C0 4C 5D 0A 8D 01 C0 68 8D 10 04 68 40
```

### Reached observer refusal and proof mutations

The first draft changed residual page-one bytes even when architectural CPU
state was restored. Two strict PAL/6581 `balanced` images replayed the same
genuine NMI with interrupted SP `$F4`, X `$2F`, and CIA2 sample `$81`. A source
`peek($01F0)` after `RTI` saw `$2F` with the guard and `$81` with only the
source-observer guard disabled. Both restored registers, real status bits, SP
and stock `$FE47`. The guarded 36-byte body hash is
`65ecf78acbcb0081f325595e7fb3e10c60f96638654a1c530fca62d35dabb207`;
the rejected 27-byte contrast hash is
`c722a2fa911137932eb9df3f4d0f360ecb77db940811ba33f0ffca6be7d0bdea`.
A runtime-address `peek` separately retained the 36-byte body and observed
`$2F`. A join write to resident `$0A61` must also refuse: that is the
successor's live `RTI`. Its guarded image matches the incumbent hash
`57eea3149a3b3d1bd3ae033ad61f9240d728d8bece03865e9f8476cffc03a26d`.
The guard admits fixed raw accesses only in the profile's screen RAM below
resident code; it excludes unresolved addresses and unproved external effects.

The typed-place follow-up reproduced the same difference without a raw stack
address. The source reads index `$40F0` from screen RAM and indexes a two-byte
array at `$C100` without bounds checks. The effective address wraps to
`$01F0`. Under real CIA2 Timer A, the guarded 36-byte body preserves the
source-observed `$2F`; disabling only typed-place containment selects the
27-byte body and changes the source-observed value to `$81`. Both restore
SP, A/X/Y, real P bits and stock NMINV. Strict PRG hashes are
`ec9560d53d4f113d2de5cfa8592c006cc7839ba261504d2c27c4a5d013c85be8`
and `69be0af8233ff88bc660f51c1176e71f745f9de0b6564cbd8ba8fd4aa2c3e853`,
respectively. The optimization now requires the existing typed-place proof
to contain the full access within its root, including aggregate destinations.

Seven probes reached the live lowering proof and returned their original block
array: wrong true and false targets, wrong slot, nonzero false value, extra
entry and A clobbers before the true store or at the join. The actual scheduler
helper was reached twelve times; changed false-edge kind or target, missing
queued arm, missing publication marker and wrong wrapper demand each refused.
Two source controls (false stores 1; two retained slots) linked byte-identical
to the incumbent. Source variants refused earlier by mandatory reentrancy rules
are not counted as lowering mutations.

Before AR-P12, the unchanged protected host suite reported
**72 passes / five expected `balanced` conflicts**. All five stop at the
old peak-6 expectation. The PAL/6581 case stops before its later mask and
comparison checks; the complete file must pass after approval. See
[AR-P12](00-ambiguity-register.md#ar-p12-runtime--t-152-protected-balanced-pins).

### Approved AR-P12 checkpoint

The user approved the two exact `balanced` calls, and independent review
matched the actual diff to that authority. The protected file's digest
changed from `1f2cd4b65d3af8bcb178558bb00b752b837c127551121b6e4d74bdd08b4e680a`
to `0f513cc3a988b3a29bf535529a85da5e74125f7b89c73adc5bc9cb32798907a8`.
Both additive spec files were activated byte-identical to their frozen
sources. Prettier passes on production sources and the changed protected
test. The frozen VICE test has a pre-existing Prettier line-wrap warning;
its original bytes and SHA-256 were verified instead of reformatting it.

`yarn typecheck` passed. The affected selector built the workspaces and ran:

```shell
yarn test:changed \
  --include test/rd08/cross-join-nmi-consumption.spec.test.ts \
  --include test/rd08/cross-join-nmi-consumption-vice.spec.test.ts \
  --include test/rd08/nmi-residual-forms.spec.test.ts \
  --include test/rd08/nmi-residual-forms-vice.spec.test.ts
```

Results: **1,511 compiler machine tests**, **93 public host tests** (16
cross-join plus all 77 protected tests), and **18 serial VICE tests**.
The promoted sources and test bytes match the isolated checkpoint.

Authority: qualified expert `2.0.4` at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`;
`sfa-and-abi.md#interrupt-route-completion-gate`,
`c64-memory-and-runtime.md#revision-pinned-nmi-contracts-and-costs` and
`c64-hardware.md#interrupt-control`; `MOS-PGM-1976`, `CBM-C64-KERNAL-03`,
`MOS-6526-1981`, `ACME-097-R266`, `VICE-310-MANUAL`.

## Combined proof-unit replay

**Verified partial — fact.** At the [combined checkpoint](10-workload-candidate-evidence.md#combined-compiler-17570472)
`17570472`, seven public PAL/6581 `size` rebuilds from the actual fixture
strings used `src/game.blend` and a `profile-build` manifest with both
safety fields explicitly false. Each published PRG matched a separate
`acme --strict-segments -f cbm` link and the complete SHA-256 from the
linked receipt. These builds used ordinary selection, without traversal
instrumentation. The candidate ID is `<prefix>:c64-pal-prg-kernal-6581:<suffix>`.

| Witness | ID prefix | Suffix | PRG / loaded / resident B | ZP / generated stack / scratch B | PRG digest prefix |
|---|---|---|---:|---:|---|
| [Single trip](#ar-p11--applied-startup-admission) | `b671954d41dc1773a14a35cf8b25bfdf38479439f1405372b08dfa8457c657dc` | `closed:mixed:compact-looped` | 114 / 112 / 123 | 0 / 3 / 0 | `f155fb97` |
| Displaced | `6c8ab230038e7c1573daf5647872c28cde011f5e2624a23a693ae8023b094f22` | `closed:mixed:compact-looped` | 88 / 86 / 106 | 0 / 3 / 0 | `b88c9c60` |
| [Placed return](#t-133--public-predicate-proved-return) | `7663217d2c0f17e7911cdcb95d4e29195ab0b085102fde50ba8b745a61d877e1` | `closed:original:compact-looped:predicate-return` | 237 / 235 / 253 | 0 / 3 / 0 | `ea16f63c` |
| [Nested arguments](#ar-p24--applied-fixed-argument-protection) | `5cc7e165ee7f4bff71ef2a21372e6cf2659faa5895a69be4d872392b6d6f32b1` | `closed:original:compact-unrolled` | 136 / 134 / 142 | 2 / 3 / 0 | `516b77c6` |
| [NMI host](#t-152--public-optimized-join) | `303bfaafdeb08c153183bc17fe3a4377316abc2435ade0ce6ebb771130f7eb06` | `canonical` | 892 / 890 / 943 | 0 / 5 / 0 | `12a06763` |
| NMI Timer A | `3fa82c6ed98c7270039a31fc939186af11961b85c49dd45b33ec43fd62df8f17` | `canonical` | 892 / 890 / 943 | 0 / 5 / 0 | `fe6e5a36` |
| [Initializer](08-phase-1-evidence.md#t-155--partial-initializer) | `21ec6979a8175687f2704edb02abe2a1ac496bd20878f9b81078d7bc993cb083` | `closed:original:compact-looped` | 101 / 99 / 105 | 0 / 3 / 0 | `9bbefb3c` |

The two NMI fixtures have 204 and 160 loaded fill bytes respectively;
the other five have none. Each NMI fixture reports two bytes for the
generated program and five for the separate NMI entry. The five-byte
charge does not bound total interrupted execution. The 27-byte handler and the two genuine arm
costs are unchanged. The two single-trip reports are 153–155 and
119–121 nominal clocks. The return still saves 11 clocks locally; its
current 706–734 whole-program report is not a verified execution bound.
The [initializer frame veto](#partial-initializer-frame-contrast) still
applies to the exact 101-byte incumbent: `JSR $0844`, followed at the
target by `LDA #9; STA $0864; RTS`. The two-byte frame remains observable.

The unchanged isolated `partial-initializer-evidence.spec.test.ts`
reproduced both expected failures (`:145:25` function owner instead
of startup, `:87:59` missing inline sequence). Its six retained-call
controls passed. Use `vitest run --root "$proof" --dir "$proof/test"
--no-cache --testTimeout 120000 --maxWorkers=1 --minWorkers=1
--no-file-parallelism --reporter=verbose` with this basename and
`input-acquisition-resident-parity.spec.test.ts`. The latter's 90 s
setup hook timed out in this invocation; none of its four cases counts.
The [separate acquisition run](10-workload-candidate-evidence.md#workload-comparisons-at-the-barrier)
reached both original limits.

### Original test manifest

`test/rd05/profile-fixture.ts:63–76,114–122` omits both safety fields
and passes `size` to `buildProject`. Its PAL/6581 manifest hashes to
`c5d4b9532e07080500dea5c1f1359fc155ea774b71d4ef7b43aa9a615e9f7033`.
For all seven witnesses and both input callers on all four cooperative
profiles (15 builds), the resulting options still disable both checks.
Strict ACME matched the public PRGs. They match the explicit-setting
builds, including totals and all decision fields after substituting
only the input prefix. The following original prefixes use the same
profile and recipe suffix as the corresponding explicit-setting row.

```text
2ca266ca7f7ed0efa34d8789b200197bd10ee5bf893048b9c3f8f4ff3d1d2343  acq-c64-ntsc-prg-kernal-6581
a4da13d76ef6c1e4830b44c2bad4438aea6c99d21951fb2c76e5ac7d4e383008  acq-c64-ntsc-prg-kernal-8580
bd2e73d6a39fa4cd352e556bce0e02a9c814fbd7fc1e91462d84764da263c570  acq-c64-pal-prg-kernal-6581
87feec23241c0aa7b47346c779c6b1401bc51ddc07edd15d3d19bed020d7b3a0  acq-c64-pal-prg-kernal-8580
8a232db0a37ff6b8b1b6b193d336627f50deaced5e6f168db7d66f6858a3bd2a  initializer-c64-pal-prg-kernal-6581
e42f690413e6ce5276506223591baf69c423287910410909b52a382b0f5c9d15  join-c64-pal-prg-kernal-6581
fb83cd23513a46860ab36370e85c19f87d7329918012e37133716de8c4d47a3e  member-c64-pal-prg-kernal-6581
77269f47cf985d607377654c566e738d41c99a4b5525838254e23d881b59119d  nested-c64-pal-prg-kernal-6581
ea21c80702c116cef583305e2978d78fa490a052895750bed9d572f32cb8e7a3  plain-c64-pal-prg-kernal-6581
5d6ea326dbbbe0fdac8f7c08e62526dcb01f5b077ade0795357de967aed16281  predicate-c64-pal-prg-kernal-6581
2d2571284439efb7caac261a8d06bccaf05b0ee83fed1a701c90aeba58bc9b53  saved-c64-ntsc-prg-kernal-6581
f4cdb54c0f64c6c4f9b665511974e2dad56cde24dc54dc8d3bca51fdffef2f17  saved-c64-ntsc-prg-kernal-8580
f66dab8b4da39d1ceb4851a36cfb36f64722adb3835985b5598924400e120e45  saved-c64-pal-prg-kernal-6581
128804252cca24492f7ab8cbacd0073b7eba614feeab0d30da1093b115accb95  saved-c64-pal-prg-kernal-8580
d44cf584432d2987ce41ee00fcdfafa9cda17d9e5785d4719ba623b16ccd363a  timer-c64-pal-prg-kernal-6581
```

`plain` and `member` are the ordinary and displaced single trips;
`join` and `timer` are the two NMI fixtures. The digest of these lines,
including the last LF, is `43ce59aeb39029f1d20d6eed368c091a946542944bf6939ec0206f696cc832a5`.
Checked the published file sizes and digests against `.build.json`,
the primary digest against `.debug.json`, and the resource charges
against disjoint CPU intervals and per-domain peaks in `.memory.json`.

### Reduced lowering input

The combined run on `17570472` exposed four `TypeError` failures in the
existing `src/machine/lowering.spec.test.ts`. Its reduced one-function
program omits load-unit metadata. Optional admission must establish
an empty list before assuming no nonresident code. Refuse admission
when the list is absent, without treating it as proof of emptiness.
This changes only line 69 of `optimization-argument-delivery.ts`. A
failure after reliance on separation still returns `null`, preserving
the mandatory closure check. No fixture or public type changed.

Git binary diff from `17570472` for this file:
`557ef03ad83b79e2e5271b6ef32dca13649202e907c099da0120ef8ff5f4d88d`.
Corrected source SHA-256:
`05d2b6006510d63b614cb68c560a1dd3346af51c6d6dd73b44ca895ce16de16e`.
The 1,041-line file retains the [same ownership assessment](#applied-size-assessment).
Targeted Prettier, frozen install, `yarn build` (4/4) and `yarn typecheck`
(7/7) passed. The following affected checks ran after the correction:

```shell
yarn workspace @blend65/compiler test src/machine/lowering.spec.test.ts \
  src/machine/optimization-argument-delivery.impl.test.ts \
  --maxWorkers=1 --minWorkers=1 --reporter=verbose
BLEND65_TEST_WORKERS=1 yarn vitest run --config vitest.integration.config.ts \
  test/rd08/early-argument-{alias,status}.spec.test.ts --reporter=verbose
BLEND65_TEST_WORKERS=1 yarn vitest run --config vitest.vice.config.ts \
  test/rd08/early-argument-{alias,none,status}-vice.spec.test.ts --reporter=verbose
```

Compiler **39/39** (4.40 s), integration **6/6** (10.75 s), serial
VICE **13/13** (34.71 s). The affected witnesses exercise the real
byte-group path with proved load-unit metadata, including `none`.
`yarn test:changed --dry-run` with those five `--include` paths selected
the same root files and the entire `src/machine/` directory. The two
direct files cover the reduced fixture and the changed admission owner;
the combined gate includes the entire directory.

The [source reviews](05-findings.md#phase-4--combined-verification)
traced public inputs from `frontend/service.ts:504–521` through
`semantic/lower.ts:294`. Projection retains the program, so valid
empty and nonempty lists reach the same predicate as before.
`pendingArgumentReads` still distinguishes absence before admission
from contradiction after reliance. `storage/closure.ts:415–416`
rejects the latter before discovery or allocation.
