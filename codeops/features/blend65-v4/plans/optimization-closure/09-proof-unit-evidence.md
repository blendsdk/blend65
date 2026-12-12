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
change A/N/Z. Public reachability of either no-call case is still
unproved. The bounded nested-call repair does not close that proof.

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
