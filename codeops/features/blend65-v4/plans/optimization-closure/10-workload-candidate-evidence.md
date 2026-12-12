# Workload candidate evidence

## Acquisition — pre-status-save construction

PAL/6581 `size`, strict ACME, same caller and placed snapshot. The
publication pin remains 916 complete PRG bytes / 914 loaded payload bytes.
The first 50 bytes of `c64.input.readInputSnapshot` set up a pointer and
clear fields before `PHP` at `$0AE7`. The scratch contrasts replace
only that initial sequence (plus the final two listed stages where
indicated) and re-place its shortened linked routine.

| Construction | Complete PRG | Loaded payload | Delta | First `PHP` |
|---|---:|---:|---:|---|
| Current public image | 916 | 914 | 0 | `$0AE7` |
| Ten literal `STA abs` stores plus status | 903 | 901 | −13 | `$0ADA` |
| Eight indexed clears ending with `CPY #8`, plus remaining stores | 889 | 887 | −27 | `$0ACC` |
| Ten indexed clears from `Y=$F6` to wrap, plus status | 883 | 881 | −33 | `$0AC6` |
| Wrap clear and consume the second control read directly in `ORA` | 881 | 879 | −35 | `$0AC6` |
| Wrap clear, direct `ORA`, and remove the second control byte's old staging store | 879 | 877 | −37 | `$0AC6` |

The wrap stores visit exactly `saved` through `saved+9`: base is
`saved-$F6`; `INY/BNE` leaves C unchanged. `LDY #7` matches the previous
Y before the final `LDA #2; STA saved+10`, which restores baseline A/N/Z.
The absolute-indexed store's dummy read is ordinary RAM at `$0A94–$0A9D`
for `saved=$0B94`; it is not an extra write. This wrap prefix takes 111
nominal clocks versus 94 in the incumbent. Direct `ORA` plus removal of
the second staging store saves six clocks on the reached path, leaving
an 11-clock increase before the subsequent branch. No retained-arrival
timing or resident-byte qualification follows from the file length.

Serial VICE 3.10 ran the public, `CPY #8` and 879-byte scratch images with
C clear/set on entry and CIA1 available/unavailable, twelve executions total.
All reached the real routine, performed the eleven initial stores in order
and returned the expected snapshot. With incoming C clear, `CPY` pushed
and restored `$35` instead of `$34` on both paths. The wrap plus direct
`ORA` image preserved `$34`/`$35` for both paths and returned through the
original caller. The scratch image at 877 payload bytes has SHA-256
`6a806a4e6669ba08ae2923c88889bcea1d714176076f4de814450b55fdc29e63`;
it matches the expert payload **price** only. The public compiler, exact
resident/stack obligations, native returning `RESTORE` before/during
ownership, `.costs.json` selection, and explicit M1 `size` journey still
need qualification. No protected pin change is requested.

The public image and 879-byte contrast also passed returning `RESTORE` in
VICE/GDB, at the end of the fourth clear store (stock `$FE47`) and after the
first scoped `$DC00=$FF` store (`$0947` chaining to `$FE47`). Each restored
its own stacked PC and A/X/Y/P/SP, pushed and restored the expected
`$34`/`$35`, kept the original vector at caller return, and produced
quality 0 or 1 along the same reached scan effects.

### Returning quality and unused staging

The 865-byte strict contrast adds two independent changes: remove the
unused `$0BB3/$0BB4` stage stores in `readInputSnapshot` (six bytes;
the same physical slots still serve another routine), and share the
quality output tail (eight bytes). The common tail stores A after
`LDA scanInterrupted; BEQ output; LDA #1`. This retains a single source
read and normalizes every nonzero sample, as before. The earlier
timer-unavailable `PLP; RTS` remains separate. These changes do not
reselect function homes, omit raw device reads or reorder the output stores.

| Exact scratch artifact | Value |
|---|---|
| Loaded payload / complete PRG | 863 / 865 B |
| Combined resident accounting projection | 911 B if the public candidate retains the same non-loaded allocation; no new certificate yet |
| SHA-256 | `08b23628f154a81adb3c6a0308f1111d11ae59b4adcd1e921af78aada192a278` |
| Serial runtime | 6/6: both carry values on normal and unavailable paths, and both returning `RESTORE` boundaries |

The 865-byte replay retained `$0ABC` for its stock return PC and `$0B11`
for its scoped return PC. The two snapshots were ten `$FF` bytes plus
quality 0, and nine `$FF` bytes plus joystick 2 `$7F` and quality 1.
The carry cases separately checked all eleven initialization writes and
the actual pushed and restored status. Public selection still needs a
certificate, exact old/new review, protected oracle authority and the
explicit M1 `size` journey on the successor.

The separate M1 `size` baseline on `85b1f93a` passes. A scratch copy of
`test/m1/vice.spec.test.ts` supplied only the explicit `optimization: "size"`
build option and linked-image observations; it retained the same frozen
joystick trace, independent oracle and VICE driver. Strict ACME matches
the public 6,657-byte PRG, SHA-256
`ef36392e325fe40ab7568554b88ce4621b02ef1395e6cfd75c3e61ffd3dc851a`.
All 441 frames passed, including BASIC return and restored state. This is
a baseline control for the eventual successor replay, separate from the
acquisition caller's returning `RESTORE` cases.

The [frozen host specification](input-acquisition-resident-parity.spec.test.ts.txt)
ran as `test/rd05/input-acquisition-resident-parity.spec.test.ts` under the
integration config. Loaded 914 exceeded 877 and resident 962 exceeded 912;
the profile/link and bounded-resource controls passed. SHA-256:
`67620740d0943bb1f6bc40d64b85550f1dae4d2540bddfb9eef2c4e03ce3e1d6`.
The original protected counts, digest and unrolled-construction
assertions are unchanged. See [AR-P8](00-ambiguity-register.md#ar-p8-runtime--t-145-first-acquisition-slice)
for the independently challenged first-slice production scope.

### AR-P8 — first-slice arrival and compiler admission

The approved first slice starts from the 916-byte public PAL/6581 `size`
image (`8e9746e9c8c450cc53719d439d25c40b02b11bea119fa3f188b8ee8b6dca6e9b`).
The independent [first-slice budget oracle](input-acquisition-construction-budget.spec.test.ts.txt)
checks `PHP` before `SEI` and a complete PRG of at most 883 bytes. Its isolated
baseline run failed only at `916 <= 883`. The source is frozen outside shared
discovery (SHA-256 `9ce68e791210286d3ba80633b9de73a8690cabf90a9b04827489f1aa809f560e`).

Strict ACME assembled the first slice alone to **883 PRG / 881 loaded bytes**,
digest `1b737ecc5e48a1c37d128b31892742c9e5b5840c96bf7147aa6639e3a16fd0fb`.
The 865-byte combined contrast is a different image. Serial VICE 3.10
calibrated from the actual scanner entry at `$0AB5`: the checkpoint just
after publishing the scoped vector was at elapsed CIA2 clocks 187 and 204.
With the same Timer A latch of 193 from that entry, the real NMI entered the
scoped `$0947` owner on the incumbent (resumed `$0B33`, quality 1) and the
stock `$FE47` owner on the wrap contrast (resumed `$0B09`, quality 0). Both
restored SP and the stock vector. The ten raw result bytes matched.

The platform reviewer found this quality difference lawful: the source
reports interruption **during the scoped scan**. It does not fix a clock
offset for publication. The probe exposes the shifted ownership window; it
does not settle every capture, removal, or IRQ boundary. This result is
`VICE-verified / hardware-unverified` for the reached schedules only.

The isolated compiler trial changed the original mixed recipe in place.
The existing composed counter check rejected both compact startup candidates
as `Composed counter has an unrecorded code entry`. The published fallback
was then **1,187 B**, recipe `closed:original:compact-looped`, instead of the
exact 916-byte incumbent. That outcome fails the fallback requirement; no
production file or protected assertion from this isolate was promoted.

A second disposable diagnostic run suppressed only the reached composed
code-entry check for this exact indexed store. The normal public build,
sidecars and strict ACME then agreed on **883 PRG / 881 loaded / 929 resident
bytes**, 14 ZP bytes, six generated stack bytes and zero scratch. PRG SHA-256:
`af529aaad73af3aecb0a5314571ecef340d0e5b6fa8301ca95c7a512ad2fb3fb`.
The placed store at `$0AB9` encodes base `$0A7D` inside compiler-owned code;
its discarded reads are `$0A73–$0A7C` and its ten effective zero writes
are `$0B73–$0B7C`. The base is neither a code entry nor a pointer escaping
the instruction. The abstract operand check does not distinguish it from
one. The diagnostic confirmed placement and cost only, with the old proof
deliberately bypassed; the clean configured compiler still rejects it.
This compiler output has a different hash from the 883-byte hand contrast.
It has not inherited that contrast's VICE results or qualified an oracle
replacement. The branch-free construction assertion remains protected along
with the acquisition count and digest.

### AR-P14 — separately ranked public first slice

The detached `optimization-acquisition-proof` worktree starts at `19635d92`.
The seven-source-file trial diff hashes to
`7ecb755e1726dbf5b850fe5b902229638e60c1cbeedc2ba2b0d2d023afcca8af`.
Only the selected PAL/6581 bounds-off `size` recipe
`closed:mixed:compact-looped` can offer this trial. It keeps the actual
incumbent for comparison and the independent canonical reference for
composed-counter validation. The 883-byte public build and strict ACME
independently agree on the diagnostic image's hash
`af529aaad73af3aecb0a5314571ecef340d0e5b6fa8301ca95c7a512ad2fb3fb`.
The hash differs from the 883-byte hand contrast. The frozen 883-byte
budget and `PHP; SEI` test passes unchanged in isolated discovery.

| Public cost | Incumbent | Successor | Expert gate |
|---|---:|---:|---:|
| Complete PRG | 916 B | 883 B | 879 B |
| Loaded payload | 914 B | 881 B | 877 B |
| Resident RAM | 962 B | 929 B | 912 B |
| Generated stack | 6 B | 6 B | 5 B |
| Zero page / scratch | 14 / 0 B | 14 / 0 B | — |
| Nominal clocks through the first eleven writes, before `PHP` | 94 | 111 | — |

The placed clear at `$0AB9` uses Y `$F6–$FF`, the ten effective writes and
ordinary-RAM dummy reads above, then restores Y to 7, loads quality 2
and writes `$0B7D` before `PHP` at `$0AC6`. Startup capture and restore
keep their placed blocks and ordered operations. The private 16-byte
startup object moves from `$0BA1–$0BB0` to `$0B80–$0B8F`; the proved
indexed reload does not acquire a page-cross penalty.
The entry-to-return cycle summary becomes `unknown` because the wrap
loop is not a source-counted loop. Size is decided by the strictly
smaller loaded payload before that comparison; no cycle value is
fabricated. The table gives the independently decoded prefix cost.

The public probe reaches both feasible tuples. An ordinary refusal
publishes the strict 916-byte incumbent with its original digest.
Wrong initial Y, biased base, loop predicate, quality, additional
entry and save order all refuse at the actual placed observer.
A different store object with the same encoded base also refuses at
the composed entry check, leaving the exact incumbent. A malformed
selected prefix fails with `COMPILER_INCOMPLETE`. Invalid retained
startup-state layout fails with `COMPILER_LAYOUT`. The last-good
publication survives both, as it does a terminal final-observer
failure before ACME.

The pair `$04/$05` retains the same private pointer request and the
same five one-byte aliases in both final certificates. The linked
inventory has the same 27 surviving direct zero-page accesses at the
same PCs. The only removed accesses to the pair are its two writes at
`$0AB7/$0ABB` and its eight indirect address reads at `$0AC1–$0AD6`.
The generated interrupt wrapper does not access the pair. Startup
captures and restores it through its existing indexed zero-page loop;
no relocation changes that interval. The unchanged generic raw
admission excludes low zero page, and rejects unproved computed
addresses before an access can bypass that bound.
Public negative callers with `peek($0004)`, `peek($0005)` and a
computed byte address reached those existing raw checks and retained
canonical output. These controls refuse before an incumbent can
offer the wrapping trial.

The placed control-flow walk treats both bytes as stale at `PHP`,
follows both branch arms and actual `JSR`/`RTS` continuations, and
rejects any data or pointer read of a stale byte. Both images reach
221 states. They clear the two stale bits at the same sites:
`$0854/$096F` for `$04`, `$087C/$0927` for `$05`. At `$0927` the
restore loop's indexed store writes back the untouched startup copy.
No stale path returns to firmware or reads a stale value.

DEF-16 counts 43 constructions for this input, including the successor,
plus one reference. The unrelated loop witness still reaches 42
constructions plus one reference. Both remain above the original
ceiling of 37 attempts.

Each excluded build was strictly relinked with the trial enabled and
with its single offer disabled. The two builds for each setting emitted
identical PRGs and no trial was reported.

| Excluded settings | Complete PRG | SHA-256 |
|---|---:|---|
| PAL/6581 `none` | 2,388 B | `f1a80e5f9254604d27fcdedf81f0e43ab9995cf37e8c83d8fe91b04f633a84ba` |
| PAL/6581 `balanced`, `speed` | 937 B | `761eb2bb4e87fed84d336d3f57a5218e5dbd07797e09f81e5846dcd2bcf5eefc` |
| PAL/6581 bounds-on `size`, other three profiles bounds-off `size` | 916 B | `8e9746e9c8c450cc53719d439d25c40b02b11bea119fa3f188b8ee8b6dca6e9b` |

Serial VICE 3.10 ran the exact 883-byte public image six times. Both
carry values pushed and restored `$34`/`$35` on the normal (quality 0)
and unavailable (quality 2) paths. The returning `RESTORE` before
the status save reached stock `$FE47` and resumed `$0ABC`, quality 0.
After publication it reached the scoped owner and resumed `$0B0F`,
quality 1. Both restored live A/X/Y/P/SP and the original vector at
caller return. The ten initial zero writes were traced in order, and
the distinct quality byte was read back as 2 at `PHP`.

The strict PRG pair also ran twelve matched-clock returning CIA2 NMI
cases on the pinned PAL 6569 setup (`-VICIImodel 6569 -ciamodel 0`,
SID 6581, stock 901227-03 KERNAL). To isolate CPU timing, the monitor
disabled VIC DMA and aligned
both builds to raster line zero before restoring the original entry
bytes and CPU state. From the true scanner entry, the measured
publication/removal clocks were 187/515 for the incumbent and 204/532
for the successor. Each accepted NMI acknowledged CIA2 once and resumed
its own interrupted PC with A/X/Y/P/SP restored. Each pair returned the
same ten raw bytes. The two control and two direction captures stayed
single and ordered, followed by two preparatory and two restoring
direction writes. At caller return the direction canaries were
`$A5/$5A` and the vector was `$FE47` in all twelve cases.

| CIA2 latch | Incumbent owner / resume / quality | Successor owner / resume / quality |
|---:|---|---|
| 175 | `$FE47 / $0B2A / 0` | `$FE47 / $0AFC / 0` |
| 195 | `$0947 / $0B36 / 1` | `$FE47 / $0B09 / 0` |
| 216 | `$0947 / $0B45 / 1` | `$0947 / $0B18 / 1` |
| 503 | `$0947 / $0B6B / 1` | `$0947 / $0B3E / 1` |
| 523 | `$FE47 / $0B75 / 0` | `$0947 / $0B4D / 1` |
| 544 | `$FE47 / $0B87 / 0` | `$FE47 / $0B57 / 0` |

Two paired CIA1 IRQ probes kept the default video setup. With I clear
at `PHP`, the IRQ reached `$FF48` and resumed immediately after `SEI`
at `$0AE9/$0AC8` with pushed P `$24`. With the interrupt armed
immediately after `SEI`, neither image acknowledged before the final
`PLP`; both then reached `$FF48` and resumed the caller at `$0846`.
Both pairs acknowledged once and restored the live CPU state and
original vector. Default-video CIA2 calibration saw an additional
43-clock VIC stall in one observed phase; the raster-aligned table
does not impose a cycle deadline on every PAL video phase.

The callback at `$0947` has one sink-reachable, callback-only NMINV
chain in both images. It saves P before A, clears D for the body,
sets `$DC00` idle before the interruption flag, restores A and P,
and jumps indirectly through the page-safe saved word at
`$0BB1/$0BB2` or `$0B90/$0B91`. X/Y are untouched and no helper or
invocation-private home is required. The wrapper and body together
are 18 emitted bytes and 33 nominal clocks, with a five-byte peak
including the CPU frame. CPU entry and the four-byte ROM stub add
seven clocks each and no output bytes: 47 nominal clocks to the
retained `$FE47` owner. That owner's source-dependent costs and nested
external stack remain unbounded here. The stock handler, not the
callback, acknowledges CIA2 and eventually restores interrupted P
including D through `RTI`. No exclusive or raw NMI variant is emitted.
This follows expert 2.0.4 at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
the interrupt-route completion gate and pinned C64 NMI contract.

The explicit M1 `size` and `none` builds separately passed the frozen
441-frame win trace and BASIC/state restoration. Strict ACME matched
both 6,657-byte PRGs. `size` retains the earlier canonical digest
`ef36392e325fe40ab7568554b88ce4621b02ef1395e6cfd75c3e61ffd3dc851a`;
`none` hashes to
`d78aba55dbc61860bca1f9502291ede5b88741c36deb51acedfdccda0b4df158`.
M1 does not exercise the wrapping successor; its `size` replay is a
separate control. These VICE observations are hardware-unverified.
The unchanged serial anchor run passed 21 cases in
`test/rd08/input-acquisition-nmi.spec.test.ts` and
`test/rd08/optimizer-saved-output.spec.test.ts`, including the retained
NMI routes on all four cooperative profiles and the saved caller's
public endpoints.
The affected compiler slice, `yarn workspace @blend65/compiler vitest
run src/machine/ src/services/ --reporter=dot --silent`, passed all 169
files: 2,687 tests passed and two existing emulator-probe cases skipped.

The wider host acquisition check finds a third protected conflict:
`test/rd08/optimizer-acquisition-output.spec.test.ts:368–373` selects
the first branch in the whole routine as the timer guard. The new
pre-`PHP` back edge is first, so that assertion sees no control reads.
Its preceding normal-path checks pass with fourteen CIA1 reads and
fifteen writes. The other eleven cases in the file and the separate
frozen first-slice budget test pass. The timer check must still see both
control reads in order before the actual availability branch; it
requires exact authority to change where it locates that branch.
An independent strict link of the protected test's actual
`profile-build` manifest and `src/game.blend` placement gives the same
881-byte loaded image and digest. Its linked 19-byte prefix and the
two control reads before the branch after `PHP` match the proposal below.

The candidate-specific protected assertion proposal is limited to
PAL/6581 bounds-off `size`:

| Existing assertion | Exact intended replacement |
|---|---|
| `test/rd08/optimizer-exact-output.impl.test.ts:55–58` acquisition payload and hash | Set the payload to 881 and the digest to `af529aaad73af3aecb0a5314571ecef340d0e5b6fa8301ca95c7a512ad2fb3fb`. Keep every other pin. |
| `test/rd05/input-acquisition-construction.spec.test.ts:68–106` pre-status shape | Keep the 914-byte payload ceiling. Resolve the real routine entry and stored `saved` object through published symbols. Assert its exact 19-byte prefix through `PHP; SEI`: `A9 00 A0 F6 99 <base >base C8 D0 FA A0 07 A9 02 8D <quality >quality 08 78`, where `base = saved - $F6` and `quality = saved + 10`. Check that the branch's fallthrough PC and target lie on the same page. This replaces the unrolled-prefix assertions only. |
| `test/rd08/optimizer-acquisition-output.spec.test.ts:368–373` timer guard locator | On PAL/6581, locate the first conditional branch after the first `PHP`; keep collecting the complete pre-branch prefix from routine entry. The expected two control reads and every other MMIO assertion stay identical. Other profiles still select the first branch from routine entry. |

[AR-P15](00-ambiguity-register.md#ar-p15-runtime--t-145-protected-first-slice-assertions)
approved those three replacements. The independent oracle reviewer
cleared the applied assertions against the exact approval. All 21 affected
integration tests in the five selected files passed, including the
unchanged additive budget and four-profile saved-query controls.
The unchanged M1 `none` test passed under `vitest.vice.config.ts`.
The applied protected file digests are:

| File | SHA-256 |
|---|---|
| `test/rd05/input-acquisition-construction.spec.test.ts` | `a043a11ec35de1788de1852d7a0214fb8aa9973eb26fed54ccdd6f978ecdedbb` |
| `test/rd08/optimizer-exact-output.impl.test.ts` | `323512c68dd725b7d95fabafff6d325bad05d8246308ada3645a4666bb9fee0d` |
| `test/rd08/optimizer-acquisition-output.spec.test.ts` | `9d62dbb907e9048bb5d323b4c6a83fdcf1a8af310b5a1dd924d1739d56977d93` |

The shared worktree's seven compiler files and four test files match
the verified isolate byte-for-byte, including the frozen additive source.
Prettier would rewrap the frozen test's outer `test(...)` call and reindent
its body. The frozen digest takes precedence over that formatting-only
difference. All other touched source, test and plan files pass Prettier.

## Boing Ball — shared palette writes

The existing bounds-off PAL/6581 `size` image emits the same five
palette-register stores in two rotation arms. The equivalent strict
contrast keeps the original condition and per-arm `LDA #1` or `LDA #2`.
It performs the five ordered stores once in a shared body: `$D025`,
`EOR #3`, then `$D027/$D028/$D029/$D02A`. The deferred `LDA #2` at
`$0B9A` reaches `$0B5C` by a known-taken `BNE`; its displacement is in the
same page. The per-arm result values, N/Z, preserved C/V and nominal 29/33
clocks up to the pointer writes match the incumbent. No private RAM load,
startup capture or device effect was dropped. The first tested ordering
cost the default arm an extra cycle and is not the recommended contrast.

| Image | Startup / application / executable | Complete PRG | SHA-256 |
|---|---:|---:|---|
| Current public `size` | 371 / 621 / 992 B | 7,169 B | `25de6c42a32a29e7e9c32e9116fd064e75446b72b16402bdaa2a01cbf37285fc` |
| Ordered shared-color strict contrast | 371 / 603 / 974 B | 7,169 B | `11d3e4b9e04859e5f92f6f91c1a2c30faccfe9806cd4d8903f01a538a09b24fc` |

Each exact PRG independently passed the 100-checkpoint ordered source
replay with both palette states, pointer and coordinate updates and stable
stack. In the scratch driver only the image loader used the strict listing
and symbols; all behavioral assertions were unchanged. This replay is
stock PAL emulator evidence, not the complete late-publication/raster or
retained-route qualification and not a change to the protected workload.
The existing 371-byte startup remains the default under both retained
capture vetoes.

The [frozen host specification](boing-ball-color-join.spec.test.ts.txt) ran
as `test/rd05/boing-ball-color-join.spec.test.ts` under the integration
config. It found ten rotation store sites instead of five and
621 application bytes instead of at most 603. Startup, complete length
and asset placement passed. SHA-256:
`c9a6f6835b380a691f7870241e81a00b9cde266333334eb2a1b5e39dd0986b1d`.
The original protected fallthrough output suite passed **5/5** on the
shared compiler. The new RED is isolated until production qualifies.
See [AR-P7](00-ambiguity-register.md#ar-p7-runtime--t-168-shared-palette-provenance)
for the independently challenged production scope.

### Isolated public palette candidate

The public `buildProject` call on the `85b1f93a` isolate accepts the existing
raster-dispatch publication first and compares the palette rewrite to that
distinct 992-byte executable. The five-file production diff at this checkpoint
has SHA-256 `0aba7c10c815e1dc395413f4ffc3ed8e34d3db0dd91920ca12ed21c89e55296e`.
The original ST-08 source was copied byte-for-byte; reported digests and
verification below are from the execution owner.

| Boundary | Observed result |
|---|---|
| Strict link and load | Independent `acme --strict-segments -f cbm` against the real public listing gives the exact 974 B contrast hash above. It loads 7,167 B in a 7,169 B PRG. Main stays at `$0980`, art at `$2000` and startup at 371 B; fill absorbs all 18 B. Resident 7,247 B, ZP 10 B, generated stack 1 B and scratch 0 B remain equal. No bound is claimed for arbitrary resident interrupt service. |
| Placed code | Seven-byte poll `AD 12 D0 49 FB D0 F9` at `$0A66`, taken retry nine nominal clocks, and `F0 14` at `$0A6F` unchanged. The palette exits at `$0B6D` with the same A, N/Z, preserved C/V and nominal 29/33 clocks including the predicate. The swapped-arm writes move three nominal clocks later under the existing bounded application-timing decision. |
| Version-1 records | `layout/shared-sprite-palette-store`: five records, each with two original `poke` source slices (one for each color) and exactly one linked three-byte store range. `$D025`, `$D027`, `$D028`, `$D029`, `$D02A` link at `$0B5C`, `$0B61`, `$0B64`, `$0B67`, `$0B6A`, respectively. |
| Public host controls | `yarn build` and `yarn typecheck` pass. The exact frozen ST-08 passes 3/3 and `boing-ball-branch-output` passes 4/4 under `vitest.integration.config.ts`. All four excluded mode/settings hashes and strict links match. The existing `boing-ball-fallthrough-production` test differs only at its PAL/6581 bounds-off `size` code count and digest; its other four cases pass. |
| Reached refusals | Ten mutations refuse: both colors, missing and misplaced store provenance, missing volatile effect, changed source predicate labels, each arm's mismatched semantic jump, an extra deferred predecessor and a page-crossing forced branch. Ordinary refusal publishes the exact 992 B incumbent with one ACME invocation. |
| Terminal failures | A reached injected final-layout invariant and a reached serialization failure report `COMPILER_LAYOUT` and `COMPILER_SERIALIZATION`. Neither invokes ACME or changes the earlier publication or its generation directory. |
| Exact-hash serial VICE | VICE 3.10 ran the public `11d3…fc` bytes with stock IRQ and the independent source-order replay. All 100 post-poll stops were on raster 251/252, without duplicate accepted frames or observed skips in that run. Two separate CIA2 one-shots used the retained `$C800` owner. They acknowledged once with `$81`, restored live A/X/Y/status and SP `$F6`, preserved NMINV, and resumed at `$0B64` and `$0B61` before the expected palette exit. |

A separate linked instruction check on both exact PRGs covered all 256
entry status bytes with each of four predicate samples (`$00`, `$01`, `$80`,
`$FF`). All 1,024 cases retained the same join, output A/status, register
write addresses and values, and 29/33 nominal path clocks. Only the swapped
arm's write times moved, by the expected three clocks.

This is `VICE-verified / hardware-unverified`. The physical raster proof bounds
repeat acceptance; it does not promise that arbitrary interrupts cannot delay
an acceptance. The application timing ruling does not guarantee a fixed order
against an unsynchronized resident writer. The prior 442-byte qualified twin
remains the whole-program comparator. This checkpoint narrows the executable
gap to 532 bytes; T-168 remains open.

The user approved the two exact
[AR-P13](00-ambiguity-register.md#ar-p13-runtime--t-168-protected-boing-ball-pins)
pin replacements. Independent review cleared that one hunk. The changed
protected file hashes to
`eaf7804beee98e3d8d4395c7a7446c9ae23586d50c8c7115a11087b0f2cb2d24`;
the additive spec matches its frozen source. The isolated affected checkpoint
passed build, typecheck, Prettier, 2,845 compiler tests (two existing skips),
118 public host tests and six serial VICE tests. `yarn test:changed` selected
compiler layout, machine and services, public Boing Ball output, acquisition
and Room pins, debug evidence, and serial Boing Ball and actor-wrap controls.
The exact-hash palette replay above is separate from those VICE controls.
The five source files and both test files promoted to the shared branch match
the verified isolate byte-for-byte. The combined plan gate remains open.

## Ledge Room — independent control pricing

Keep the 1,189-byte public image and original 1,106-byte parent gate.
The direct `main → finishRoom` probe cannot fit its existing `NOP; JMP`
inside the slot (one byte overlaps the next body). A strict `NOP; BNE`
contrast links at 1,185 bytes, but does not yet prove incoming flags,
unchanged retained-route observations or final runtime. It is not a
production proposal and does not request parent AR-12/29.

A fresh strict link on the unchanged shared compiler confirms the
sole emitted call is `LDA #$05; STA $D020; JSR finishRoom` at `$09D0`;
the terminal entry is at `$0CA0`. The last border write leaves Z
clear and the terminal body starts with a flag-preserving `NOP`.
That supplies the ordinary-path flag premise for the proposed `BNE`.
It does not prove that the linked relocation carries that premise
at every entry or that the stock interrupt route cannot observe the
missing frame. The public incumbent remains 1,189 B, SHA-256
`596269879d3dd106bdcbc491af7b4112e9aa986412877f98d46cdedc3464d477`.

In the separate ordinary `movePlayer` control route, the
`CMP #$1D; BCS` leaves C clear when the increment at `$0AB6` is reached.
`INC` preserves C, so strict ACME accepts `BCC` bytes `90 E3` at `$0AB8`
back to `$0A9D` in place of `JMP`. This pays the same nominal three
clocks and saves one local code byte. The complete file still links at
1,189 bytes with later aligned placement unchanged; this is not a
qualified complete-PRG win. Scratch SHA-256:
`246302981da42b7ebee9e27837c7ddbbed42719d4730a2e73cabd9de97176c4a`.

### Private Boolean transitions — incremental prices

On `20f52c67`, the unchanged PAL/6581 `size` listing reassembled
byte-for-byte with `acme --strict-segments -f cbm`. Each hand edit
was independently assembled after recomputing the earliest minimum-fill
body subset and sprite pointer base. Checked the load header, exact
12-byte BASIC stub and 406-byte startup, all 256 art bytes, total body
length and all 34 relative branches against the PRG. Counts below
include the two-byte load address. Each has zero fill. No new call,
scratch or interrupt route is proposed. All prices keep the incumbent
BSS addresses, so they cannot certify a resident saving.

| Strict link | PRG / loaded / code B | Sheet | Taken branch page crossings | Nominal clocks vs incumbent |
|---|---:|---|---|---|
| Public incumbent | 1,189 / 1,187 / 919 | `$0AC0` | 0 | Baseline |
| Register-only turn, release and collection | 1,186 / 1,184 / 916 | `$0A80` | 3 (`$09ED`, `$0A14`, `$0A19`) | +1 per crossed taken edge |
| `INC` direction, `DEC` release | 1,185 / 1,183 / 915 | `$0AC0` | 0 | Equal |
| Also keep token in X through the checks | 1,184 / 1,182 / 914 | `$0AC0` | 0 | Equal |
| Instead increment both bytes at collection | 1,183 / 1,181 / 913 | `$0AC0` | 0 | +2 after collection |
| Keep token in Y and landing row in X; `TXA` for SID | 1,183 / 1,181 / 913 | `$0AC0` | 0 | Equal; needs two live registers and carry proof |
| Also double the previous row for the erase tile | 1,182 / 1,180 / 912 | `$0AC0` | 0 | Equal; needs a cross-call transition proof |
| `INC` both, double the previous row and `STX` to SID | 1,180 / 1,178 / 910 | `$0AC0` | 0 | SID gate 2 clocks earlier, publication equal |

The independent machine challenge selected the **1,184 B** scope for
the incremental test (`83e3bb6cfd8e2f35ab428da61a3db990ee42932a87d8fb5d54cc2e456ece2f4c`).
The left-turn edge proves direction zero; the following collision load
overwrites A/N/Z. On release the true byte must be exactly one.
`INC` and `DEC` each cost 3 B / 6 clocks absolute instead of the
5 B / 6 clocks of `LDA #imm; STA abs`. Both include an old-value
write. Parent AR-13 requires private ordinary RAM, canonical values,
no raw alias, interrupt sharing, extra entry or intervening writer.
`LDX token; BNE` makes X zero on fallthrough. The intervening column
and feet comparisons preserve it. `INX` costs 1 B / 2 clocks instead
of `LDX #1` at 2 B / 2 clocks. The collection arm still uses the two
original `STX` stores, separated by the erase and SID gate. Failed
guards reach the animation load; `publishActors` and the returning
main loop do not read X. A future proof must follow all continuations,
including the winning path. These are control-flow premises from this
listing, not authority to replace literal matching in other programs.

The smaller challenge actually linked at 1,180 B
(`6fc2cdd6eb6a51ae4acce76c59d6ac8e498140e60564316eb72993530f6251c8`).
It relies on `previousFeet < 17 && feet == 17` implying previous row
16 across **both** calls, reuses the landing comparison for SID, and
changes its write offset. The 1,182 B timing-neutral contrast
(`a8a3ac5b72ea27eda91e84d41d394beaba24fa4cad1709d52d3b5cc9224357fd`)
still needs that implication. Neither follows from the approved Boolean
proof. The three-crossing register contrast has hash
`029f4ccff9b6ef1d6372b8a6dd7b9f544d5d7295d24e8f3fc607bfbdedd68001`.
Fixed placement removes those crossings but differs from the selected
placement rule.

All variants retain the stock cooperative IRQ/RESTORE contract. Actual
interrupt timing, public reclosure, storage and stack certification,
runtime behavior and cadence remain open. The incremental target still
exceeds parent ST-10 by **78 B**; it does not authorize terminal work.

### Private Boolean transitions — frozen checks and comparison price

Two independent authors received only the source and fixture contracts.
The exact off-discovery files were copied into `test/rd06/` under the
isolated root, both with unchanged SHA-256:

| Case | Frozen SHA-256 |
|---|---|
| [Linked price and resource limits](private-boolean-cost.spec.test.ts.txt) | `f06ccf9a0f53faa89ff5eee73c3bff87669ffd36104c778e30835b03ab6ff35e` |
| [Frame behavior and ordered effects](private-boolean-vice.spec.test.ts.txt) | `157f6d99eea1c2ddbcc1e471a9a422b670d80229349236671fde8c65a50f7188` |

`vitest run --root "$proof" --no-cache --testTimeout 120000 --reporter verbose test/rd06/private-boolean-cost.spec.test.ts`
reached the **five intended failures** on the unmodified `20f52c67`
compiler: 1,189 > 1,184 PRG bytes, the left-edge reversal, `DEC` on
release, the X register guard and `INX` collection. Both specifications
typechecked with strict NodeNext under ESM. The serial case collected
once; collection is not execution. Neither source is in shared discovery.
The host file has a formatting-only difference from Prettier; its frozen
bytes take precedence. The serial test observes store order and state.
The linked test separately checks values at the write-only SID control.

The original 1,184-byte price uses `EOR #18`. The frozen left-edge
expectation requires a comparison. A second strict ACME link changed
exactly the opcode at `$0BC9` from `$49` to `$C9` (`CMP #18`), SHA-256
`cafa848c7b7d7000d20e106d4a34c0aad8900720d67a9d73908e589ab7225f3c`.
The 12-byte BASIC stub, 406-byte startup, 256-byte sprite sheet at
`$0AC0`, zero fill and all 34 relative displacements stayed identical.
The only changed opcode is two bytes / two clocks in either form.

| Hand-linked boundary | Linked observation |
|---|---|
| `$0BC0` `moveEnemy` | `$0BC9` `C9 12 D0 03 EE A4 0C` skips or performs the left turn. The two forms take the same edge for all 256 column bytes and either incoming C. `$0BD0` reloads feet, overwriting A/N/Z. |
| `$0C3B` `playFrame` | `JSR moveEnemy` at `$0C47` returns to the note test. `$0C4F` writes `$10` to `$D404`, then decrements `$0CA7`. `$0C57` loads X from `$0CA6`; the taken guard reaches `$0C7F`. |
| `$0C6E` collection | `INX; STX $0CA6`, erase `$068D` with 32, gate `$D404` with `$11`, then `STX $0CA7`. No added device access. |
| `$0BF0` `publishActors` | The new compare changes C. After the left edge, the collision and release paths do not consume it. The `CMP #17` at `$0C64` replaces it on the row check; paths skipping that check reach `ASL` at `$0BF2` before a carry use. |
| `$0C9B` `finishRoom` | The original terminal `JSR` stays in place. The main-loop `BCC` still consumes the result following publication. |

These are linked prices, **not** a public compiler or runtime pass.
The comparison requires proof of carry death through the actual return
and continuation as well as the private-RAM and register proofs above.
Independent machine review confirmed the bounded accounting and linked
shapes. It identified a separate timing boundary: an IRQ can interrupt
the original pair after its immediate load, but cannot split a single
six-clock read-modify-write instruction at that point.
Nominal instruction timing does not cover VIC-II stalls or stock
interrupt service. No custom IRQ, NMI, loader or extra stack demand was
introduced. External service time and stack, load duration and same-hash
cadence remain unknown. The independent [parent byte gate](#workloads-after-the-nested-call-repair)
still fails against **1,106 B** on the 1,189-byte public image.

#### Serial frame checks on incumbent and comparison price

The unchanged frozen runtime test above passed on the 1,189-byte
incumbent with `vitest run --root "$proof" --dir "$proof/test/rd06"
--no-cache --maxWorkers=1 --minWorkers=1 private-boolean-vice.spec.test.ts`.
The basename matters when discovery starts inside `rd06`. A separate
scratch replay loaded the strict 1,184-byte `CMP` contrast with its own
ACME symbols and compared the whole loaded image to the PRG at `$080D`
before running the same frame assertions. It passed on PAL/6581 too.

The nine updates include both enemy turns, approach and missed landings,
collection, one release, the next quiet update and an already-collected
landing. The uninterrupted four-update sequence recorded no store,
`$068D` then `$D404`, `$D404` alone, then neither. The hand contrast is
evidence for the price only. The compiler's corresponding private-state
proof, publication, interrupt boundaries, full win journey and same-wait
cadence remain unqualified. VICE-verified / hardware-unverified.

#### Natural reversal — retained interrupt controls

**Verified partial.** Four freshly reassembled strict PRGs matched
their loaded RAM at `$080D`. In addition to the three hashes above, a
turn-only `INC` with the original `EOR` links at 1,187 PRG B, SHA-256
`90e7c018fd80e35b70b3a8d4e31e51c57278785d01e62d9b7986c1a498199cd8`.
The comparison uses VICE 3.10, PAL/6569, 6581, both CIA models 0,
NMOS 6510, KERNAL 901227-03 and mapping `$06`. No generated hook.

At BASIC `$E136`, before program entry, install a returning external
owner at `$C800` through `$0318/$0319`. Leave joystick 2 neutral. Do
not seed game state. At `moveEnemy` (`$0BC0`) observe the natural
columns 18, 19, 20, 21, 22, 23, 22, 21, 20 and then 19 moving left.
Arm CIA2 Timer A one-shot at this last entry with A/Y/P/S =
`$13/$00/$A0/$F2`. All eight runs read `$1B/$FC` at `$D011/$D012`.
This matches the raster line, not necessarily its phase.

| Strict PRG | X at arm | Latch 10: stacked PC / A / P | Latch 13: stacked PC / A / P |
|---|---|---|---|
| 1,189 incumbent | `$2D` | `$0BCB / $00 / $22` | `$0BCF / $01 / $20` |
| 1,187 turn only | `$2D` | `$0BCB / $00 / $22` | `$0BD0 / $00 / $20` |
| 1,184 composite `EOR` | `$00` | `$0BCB / $00 / $22` | `$0BD0 / $00 / $20` |
| 1,184 composite `CMP` | `$00` | `$0BCB / $12 / $23` | `$0BD0 / $12 / $21` |

At latch 10 all four interrupts precede the direction store. The two
composites differ at one opcode, so the changed A and C come from
`CMP`, not relocation. At latch 13 the incumbent stops between `LDA #1`
and `STA $0CA4`; the alternatives have finished `INC $0CA4`. The
turn-only control reproduces the A difference with identical incoming
registers. Both turn sequences take six nominal clocks, 24 from entry
through the update. The separate incumbent/`CMP` latch-13 pair gave the
same results. This probe does not isolate a release or collection event.

The external owner at `$C800` was:

```text
8D 82 C8 48 8A 48 BA BD 03 01 8D 80 C8 AD 0D DD 8D 81 C8 68 AA 68 40
```

It saves interrupted A to `$C882`, persists stacked P from `$01F0` to
`$C880`, reads `$DD0D` once and stores `$81` at `$C881`. It never reads
direction RAM. Every run reached `$FE43` and `$C800`, restored X/A,
left Y intact, and resumed at its own PC with S and represented status
including D/I restored by `RTI`. At publication (`$0BF2` or `$0BF0`),
the vector still named `$C800`, enemy column/direction were 18/1 and
player column/feet were 4/20. No IRQ entry at `$FF48` or nesting was
seen during the measured interval.

Hardware entry takes 7 clocks, three stack bytes. The four existing ROM
bytes (`SEI; JMP ($0318)`) take 7 clocks. The 13-instruction external
owner takes 23 bytes and 46 clocks: 22 through status capture, 4 for
acknowledgement, 4 to store it, 10 to restore X/A and 6 for `RTI`.
Total **60 nominal clocks**, S `$F2 → $EF → $ED → $F2`, five additional
live stack bytes, three external result bytes, zero added PRG bytes.
No generated callback, variant, chain, saved link, helper, SFA or ZP
allocation. The externally installed vector owns this single event;
no stock-predecessor premise is imposed on the no-hook application.
Other source combinations, total external stack, service completion,
loader time, VIC-II stalls and whole-game cadence are unproved.

The [Room-specific observation decision](../ledge-room-expert-parity/17-byte-step-measurement.md#successor-ambiguity-register)
does not guarantee identical incidental interrupted A/X/P/PC to an
arbitrary resident handler. [Parent AR-13](../ledge-room-expert-parity/00-ambiguity-register.md)
allows private RAM updates only after proving the exclusions there.
Independent semantics and platform reviews agree: this external log
alone does not veto Room. It cannot excuse a change to an actual source
read, startup capture, shared byte, device effect, required retained
service, or joystick cadence. Neither ruling changes another workload's
contract. The price remains 78 B over the parent gate.

VICE-verified / hardware-unverified. Expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`sfa-and-abi.md#interrupt-route-completion-gate`,
`c64-memory-and-runtime.md#revision-pinned-nmi-contracts-and-costs`,
`c64-hardware.md#interrupt-control`,
`c64-game-engineering.md#machine-bound-workload-completion-gate`,
`6502-lowering-casebook.md#equality-and-unsigned-comparison`;
`BLEND65-SPEC-4-038b70e9`, `MOS-PGM-1976`, `CBM-C64-KERNAL-03`,
`MOS-6526-1981`, `ACME-097-R266`, `VICE-310-MANUAL`.

## Same-compiler workload reconciliation

The final source and oracle checkpoint is
`bcca37d098dd5b82ab85042dfc6a27b9d75e5a09`. Both public PAL/6581
bounds-off `size` rebuilds reproduced the previously qualified PRG bytes
under independent strict ACME. Evidence remains bounded by the original
runtime receipts for those exact hashes.

| Workload | Rebuilt artifact | Original remaining target |
|---|---|---|
| Acquisition | 883 PRG / 881 loaded / 929 resident B, 14 ZP / 6 generated stack / 0 scratch; `af529aaad73af3aecb0a5314571ecef340d0e5b6fa8301ca95c7a512ad2fb3fb` | 4 loaded B, 17 resident B and one generated stack byte over the expert. |
| Boing Ball | 7,169 PRG B; 974 executable B including unchanged 371 B startup; `11d3e4b9e04859e5f92f6f91c1a2c30faccfe9806cd4d8903f01a538a09b24fc` | 532 executable B over the qualified 442 B twin. |

Acquisition selected
`5f34a4db3fc088a0adb15563270ff6ddb9a5234d28e587f9a5c43cc2c8e2346a317`
with suffix `c64-pal-prg-kernal-6581:closed:mixed:compact-looped:wrapping-result-clear`.
Boing Ball retained the `canonical` recipe with the qualified late palette
rewrite.

The frozen parent Room gate (source digest
`a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`)
was run byte-identically in scratch on the same checkpoint. It reached
its final length comparison and reproduced `expected 1189 to be less than
or equal to 1106`. The 83-byte gap leaves T-304 and DEF-21 open. The
same-hash cadence gate was not run and the still-failing Room test remains
outside normal discovery.

### Combined gate interruption

Install, build and typecheck completed on the same compiler and oracle
checkpoint. The root host tier passed 6,869 tests across 381 passing files
and stopped at the sole failure in
`test/rd05/vic-sprite-prefix-placement.spec.test.ts:87`.
The runner exits after a failed host tier, so serial VICE did not start.
The byte-identical test (SHA-256
`7dd7e3a7c26b8fe55c59123ace08259ec5b4c1530d2ec64b57281f1ffef64536`)
reproduced that same assertion failure against compiler sources rebuilt
in scratch from `e0e179a0`, the execution baseline.

Independent strict ACME reproduced the 1,189-byte Room PRG and its
`596269879d3dd106bdcbc491af7b4112e9aa986412877f98d46cdedc3464d477`
digest. A disposable public-build probe checked the CIA2 DDRA read and
write at `$0959` and `$0961`, absent restore, 58-byte snapshot, 10-byte
zero-page cost, aligned sheet with all four frames intact, feasible
2,373-loaded-byte incumbent and minimum loaded size. The selected
406-byte entry at `$080D–$09A3` contains the four previously qualified
zero-page initializer stores at `$0985`, `$098E`, `$0995` and `$099C`.
The proposal concerns only the stale entry extent. It does not change
the separate 1,106-byte expert gate.

The user approved that exact assertion change under AR-P16. The applied
file SHA-256 is
`2bb724d2aeaf8639b50d211dc391d6d47928781da170a6db4278cac56b92049e`.
The execution owner verified the exact byte substitution, and the
correctness reviewer independently checked the applied assertion and its
unchanged controls.

The full retry cleared the Room assertion on `bcca37d0`. The root host
tier reported **6,864 passed, 3 timed-out tests and 3 skipped** after a
suite setup hook timed out. The timeout files were
`test/rd05/vic-sprite-cost-reversal.impl.test.ts`,
`test/rd05/vic-sprite-cost-selection.spec.test.ts`,
`test/rd06/frame-register-evidence.impl.test.ts` and
`test/rd08/call-register-retention-composition.spec.test.ts`.
The runner again stopped before VICE. A one-worker replay of those four
files and the Room assertion passed **17 tests across 5 files** under
the existing deadlines. The AR-P16 assertion was committed separately as
`3b89fd0d`; the directed replay does not replace the complete gate.

### Workloads after the nested-call repair

The compiler promoted as `ba7e823d` reproduced the exact acquisition,
Boing Ball and Ledge Room images above under strict ACME. File sizes
remain **883 B**, **7,169 B** and **1,189 B**, respectively. Boing Ball
still uses **974 executable B**. The unchanged frozen Room parity test
was rerun outside normal discovery and again reached the length
comparison, **1,189 B versus 1,106 B**. No acceptance target or
cadence claim changed.

### Complete-run fixed-read VICE failure

The one-worker `ba7e823d` full run passed the workspace and host tiers.
Serial VICE passed **2,637 tests**, skipped **4**, and reported **4**
failures in `test/rd08/unconditional-raw-read-vice.spec.test.ts`.
The new nested-call regression passed all four modes. The fixed-read
failures were only the soft selected-candidate assertion; all sixteen
loop runs retained the independent value, call-frame, stack and
ordered access checks.

The unchanged VICE test (SHA-256
`cea297dbb35bdffd8f30fbbc5c611f7416a72dfd99f869375769df5d966e7a5a`)
reproduced the same four selector-only failures against a fresh
`e0e179a0` compiler. Independent strict ACME matched both optimized
modes for both current input variants. Every selected PRG is 399 B
and every full predecessor remains feasible at 681 loaded B.

| Input declaration | Selected PRG SHA-256 (`balanced` and `size`) |
|---|---|
| Undeclared | `1fe244c6b40c8e95f07a5763a9cbb7e14a55ccfdd0f2beb535f49e9b5f40cfa9` |
| Declared | `7b2fad17ccd25f6f4bde1e2a683d3ccb54a4398b95809fe4d65fbb2f360f3695` |

Both `:closed:original:full:dead-restore` selections match the previously
approved host predicate. The proposed AR-P18 VICE exception applies
that same anchored suffix allowance and leaves every runtime assertion
unchanged.

The user approved AR-P18 and the correctness reviewer independently
cleared the applied predicate. The changed file SHA-256 is
`6b7aec51fcabf1ef8cef72b0874a493a004a09185756dad488061086e6eb388f`.
`vitest.vice.config.ts` ran the complete fixed-address read file: all
four cases passed with all sixteen loop laps under their original
runtime checks. The production compiler remains byte-identical to
`ba7e823d`.

### Complete-run Timer A NMI fixture race

On `ce370da9`, install, build, typecheck and workspace tests passed
(compiler **4,932**, language server **21**, CLI **70**, and VS Code
**18** tests). Host passed **6,870 tests / 382 files**. Serial VICE
passed **2,640**, skipped **4**, and failed **1**. Both the AR-P18 and
T-135 files passed all four cases.

The only failure was the existing Timer A inverse mask-two fixture.
The stacked return PC `$F6BC` was outside the expected
`$0956–$09C8` `main` interval (end exclusive). Both Timer A and Timer B
passed on an immediate run of the unchanged file. The Timer A PRG in
that run was
`651277d99abd9a0a2f03c39132a64ade18f22537d6c7f45734bb4b2ed63cdc35`.
The complete run did not reach the later artifact logging in the failed
case. The earlier Timer B manifestation is tracked by [#213](https://github.com/blendsdk/blend65/issues/213).

A disposable probe programmed CIA1 Timer A to preempt `main` before
the CIA2 Timer A shot. VICE stacked `$FF4B` in the KERNAL IRQ entry;
with `SEI` in `main`, the same forced-overlap probe stacked `$09BB`
in `main`. The ordinary masked Timer A/B probes both stacked `$09C6`.
All four PRGs matched strict ACME, with the expected CIA2 source bit,
one ICR read followed by one Boolean store, restored stock NMI vector,
return to `$E147`, and restored caller I/D and stack. This bounded
probe is VICE-verified / hardware-unverified. It supports the fixture
correction in AR-P19, not a general coexistence or timing guarantee.

### AR-P19 — Mainline timer replay

The user approved one `asm_sei();` before `setNMIExclusive(&handler)`
in `test/rd08/nmi-residual-boolean-masks-vice.spec.test.ts`. An exact
byte comparison against `9b87fd71` verified that single insertion:
SHA-256 `e5a3809f13986c67bb674be8851a94038fda04fa6784fb1d702ff66204c08178`
became `c7972c2e2fc842b4de8f5e1b0561663bcc7a8190805cd2e6388226cef785fd60`.
Independent review cleared the applied exception. The fixture defers
maskable IRQ service before arming CIA2. It adds one byte and two
nominal clocks to `main`, with no new stack or device access.

`BLEND65_TEST_WORKERS=1 yarn vitest run --config vitest.vice.config.ts test/rd08/nmi-residual-boolean-masks-vice.spec.test.ts --reporter=verbose`
passed both [ST-R5 cases](../rd-08-nmi-residual-boolean-masks/07-testing-strategy.md#st-r5--sequential-vice-behavior)
on `c64-pal-prg-kernal-6581`, `none`. The VICE executable and three ROM
digests matched the [runtime pins](../../../../../test/m1/vice-runtime.ts).
Both public images matched the independently linked masked probes above.

| CIA2 one-shot | Published PRG SHA-256 |
|---|---|
| Timer B, `!= 0` | `9223d147bdbae8f728e2e1283468ec6cce9c62a6e945351787d04be7c4642a8a` |
| Timer A, `== 0` | `941a322fc6b8b4a8dfec1a2eaf90cdb5e03eb0866057bfd17348a5cfb38ac2cc` |

Each NMI entered `$0A47` with a stacked PC in `[$0956, $09C9)`.
The source-specific latch check, one consuming `$DD0D` read, one
`$C000` store of 1, register and stack checks, mainline observation at
`$099C`, stock vector, idle timers, ports and caller I/D/SP all passed
through BASIC return at `$E147`. This is VICE-verified / hardware-unverified.

The user stopped the one-worker combined run for a backup checkpoint.
Frozen install, build, typecheck and workspace tests passed (4,932
compiler tests with two skips, 70 CLI, 21 language server and 18 VS Code).
The root host tier was interrupted before completion. The full serial
VICE tier did not start. Task 4.1.4 still requires a complete run.

The resumed `20f52c67` one-worker run passed install, build, typecheck
and the same workspace totals. Root host passed 6,869 of 6,870 across
382 files in 5,335.96 s. Only `test/rd05/vic-sprite-cost-reversal.impl.test.ts`
failed, timing out at the 120 s limit (147.853 s elapsed). The same
file passed in 74.030 s using `BLEND65_TEST_WORKERS=1` and
`vitest run --config vitest.host.config.ts` without a deadline override.
The executable inputs still matched `20f52c67`. The serial tier did
not start; the directed pass cannot close the combined gate.
