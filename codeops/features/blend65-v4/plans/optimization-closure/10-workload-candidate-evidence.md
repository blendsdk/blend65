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
| `$0C3B` `playFrame` | `JSR moveEnemy` at `$0C47` returns to the note test. `$0C4F` loads `$10`; `$0C51` stores it to `$D404`; `$0C54` decrements `$0CA7`. `$0C57` loads X from `$0CA6`; the taken guard reaches `$0C7F`. |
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

### Isolated Room successor — actual linked result

**Verified partial, AR-P25.** In a separate proof tree based on `78874d17`
the public `buildProject` call with the original project and
`optimization: "size"` selected a **1,184 B** PRG. This is a 5 B improvement over the
drawing incumbent. The unchanged parent ST-10 case, copied byte-for-byte
to isolated `test/measurements/ledge-room-size-parity.spec.test.ts`, reached
its final comparison at line 89: **1,184 > 1,106 B**. T-304 and DEF-21
still need 78 B. No promotion or terminal change.

| Input or output | SHA-256 |
|---|---|
| `examples/ledge-room/blend65.json` | `dd26ea8d5bc64a715871f2087c41d75320c73833319b61fec3a3ff01cca0cb6c` |
| `src/room.blend` | `90edfbf5640ee8992ee44b6469a7a50c2476b113b2c6385e152c44a4daa5a4f0` |
| `test/measurements/ledge-room-equivalent.asm` | `600121d68ab585ad8ba852fa4476f5ef6ccb441a362fafce71252f4ac2238998` |
| Parent ST-10 | `a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c` |
| Public PRG and separate `acme --strict-segments -f cbm` link | `e65b4f18487686c11693bc13b3524abde6428132dd8c84117e492da30dd4b25b` |

Selected ID, including source identity:

```text
24bbde608070dc59049be5e64fa464767257ef094c3502396c7a3e6254dc9650:c64-pal-prg-kernal-6581:direct:original:full:dead-restore:sprite-coordinates:sprite-pointers:raw-ordinal-rows:ordered-screen-fill:two-pointers:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-boolean-transitions:private-byte-arguments:guarded-support:sprite-between-bodies
```

The drawing ordinary/split pair costs 1,215/1,187 loaded B; the new
pair costs 1,215/1,182. The ordinary placement absorbs the five saved
bytes in fill. Only the earliest better split enters ranking. Both
`node --no-opt` traversal probes reversed the two base plans relative to
one another. The reverse process wrote its strict link and receipt before
the forward receipt existed; a separate comparison of those saved results
passed for reversed visits, bytes, digest, entire decision, totals and
call counts. The new winner was feasible entrant 53 in both orders.
Removing only that entrant reproduces all 54 prior rows. Precise coverage
recorded 32 `closeSizeCandidate`, 64 `finishSizeCandidate`, one reference,
65 `closeCanonicalReference` and 68 internal `closeSharedLayout` calls.
**65 attempts versus 37**; 55 reported rows omit nine constructions.

| Linked inclusive interval | Bytes | Owner |
|---|---:|---|
| `$0801–080C` | 12 | BASIC (two more bytes in the file for load address) |
| `$080D–0ABF` | 691 | 406 startup, 285 application |
| `$0AC0–0BBF` | 256 | Four sprite blocks, VIC bank 0, no fill |
| `$0BC0–0C9E` | 223 | Remaining application, including terminal loop |
| `$0C9F–0CA3` | 5 | Direction, previous fire, token, note, animation |
| `$0CA4–0CDD` | 58 | Startup captures |
| `$0CDE–0CE1` | 4 | Two two-byte static frame overlays |

Loaded 1,182 B; executable 914 B; resident 1,259 B including ten
zero-page bytes `$02–0B`. `$02–05` are shared overlays; player/feet
`$06/$07`, sample parameter `$08`, enemy `$09`, previous feet `$0A`
and jump count `$0B`. The closed previous-feet request is
`src/room.blend:5935:6524:local:src/room.blend:6017:6047`. Six generated
stack bytes and zero scratch. Entry-to-return clocks remain `unknown`.

A fresh strict link with the final storage certificate captured on the
split produced identical costs, homes and PRG. Inventory hash
`079a5142cbe37b9372aa20eaf748a2466db31fcb6989b899f391e086e55db641`,
graph hash `5026867cd7a13bdb4245b581aea521ba9500a8f00230742c3d47d906499a466c`.
The closed certificate has 16 homes, 43 interference edges and no helper
calls. Its six zero-page and four ordinary RAM bytes exclude globals.
The previous-feet byte has eleven call-overlap edges: two floor parameters,
two player stages, two player locals, the `$08` sample and four actor locals.
The sole `5935:6524` result in the main domain is a `private-frame-predicate`
for `function:src/room.blend:6681:7156:b6:while-end` (`BCC` at `$09CE`).
Three return addresses on `main → playFrame → movePlayer → floorAt`
account for the generated peak.

The 77 differences from the 1,184 B `increment-cmp` price are all low
address operands moved five bytes earlier. All 34 relative branches stay
on page. The following bytes are from the compiler image, not the price:

```text
09A3 20ea09a9038d27d0a9028d28d020f00ba9038d15d0a004ad12d0c9fbf0f9ad12d0c9fbd0f988d0ef203b0c90e8a9058d20d0209b0c
09D8 a507c911d007a506e90bc90560a913c50760
0A72 a000a5082910d013c8ada00cd00da50bd00920d809b004a904850ba508290cc908d017a506c9039002c6068ca00ca50bd01720d8099002e60760c904d0eda506c91db0e7e6064c9d0ac607c60b60
0BC0 ad9f0cd01ec609a509c912d003ee9f0ca5074914d00ca5064509d006a2048606850b60e609a5094917d0e58d9f0cf0e0
0BF0 a5070a0a0a18691da8a5061869030a0a0a8d00d08c01d0ad10d029fe69008d10d0a50969030a0a0a8d02d0a9bd8d03d0ad10d029fd900269018d10d0a92b6da30c8df8071869028df90760
0C3B ac00dca507850a840820720a20c00bada20cf008a9108d04d4cea20caea10cd023a506490dd01da50ac911b017a5074911d011e88ea10ca9208d8d06a9118d04d48ea20cada30c49018da30c20f00bada10c4a900aa506c91d9004a507c91460ea4c9b0c
```

The winning arm reaches the unchanged terminal loop without using X.
On a miss, the return through `$09CE` and the next poll, player and floor
paths do not read X. Enemy contact loads its own 4 before storing X;
otherwise `$0C57` overwrites X before `INX` or either `STX`. Thus the
new X need not be restored on a miss. This claim concerns foreground
uses. For each relative branch in the ACME report, the two bytes at
`PC−$07FF` in the PRG match the listing and the target has the same
high byte as `PC+2`:

```text
09BF:F0F9→09BA 09C6:D0F9→09C1 09C9:D0EF→09BA 09CE:90E8→09B8 09DC:D007→09E5
0A2B:F0F0→0A1D 0A2F:D0F1→0A22 0A33:D0ED→0A22 0A3F:D0F8→0A39 0A47:D0F8→0A41
0A78:D013→0A8D 0A7E:D00D→0A8D 0A82:D009→0A8D 0A87:B004→0A8D 0A93:D017→0AAC
0A99:9002→0A9D 0AA2:D017→0ABB 0AA7:9002→0AAB 0AAE:D0ED→0A9D 0AB4:B0E7→0A9D
0BC3:D01E→0BE3 0BCB:D003→0BD0 0BD4:D00C→0BE2 0BDA:D006→0BE2 0BE9:D0E5→0BD0
0BEE:F0E0→0BD0 0C25:9002→0C29 0C4D:F008→0C57 0C5A:D023→0C7F 0C60:D01D→0C7F
0C66:B017→0C7F 0C6C:D011→0C7F 0C8E:900A→0C9A 0C94:9004→0C9A
```

#### Proof boundaries and reached controls

Only the following isolated files under `packages/compiler/src/` differ
from the shared compiler. Ranges refer to the isolated files.

| Owner | SHA-256 |
|---|---|
| `machine/machine-types.ts` | `976216905e23fdc65dc783c95356ed22fc4f4cc3517619299b3cc8799959a374` |
| `machine/lower.ts` | `46b30245a6fbc9534320c3938bf56c0a7582270b8c886fe27b20f73cea6569f9` |
| `machine/private-frame-win.ts` | `04d97b33bbb0d403bd344917816a06d10ac711732f6de62501fbbe4211782f2e` |
| `services/size-private-frame-win.ts` | `f83493bcb45ea8edace3db974eed5b52cbd9949d111a7cdbbed7d8c06711adfa` |
| `services/size-frame-delivery.ts` | `f8b1e5bb4cfcdf951543015f57ea1eb4c885a7fd32ba8b80b02cdf5b4ba3e0fe` |
| New `machine/private-boolean-transitions.impl.test.ts` | `9885ad206fb04d6f0cb6b766a958d01633d1e03616a3501d8f5af0d052c3b246` |

`machine-types.ts:183–184` adds `readonly privateBooleanTransitions?: true`.
`lower.ts:893` supplies `input.sourceFacts.privateBooleanTransitions === true`
to `selectPrivateFrameWin` before drawing combination and storage projection.
The default is false. `private-frame-win.ts:601–604` requests the extra
proof **after** `winStateCloses` verifies the original literal token store.
A requested but unproved transition does not supply a frame proof.

| Isolated producer | Required facts before replacement |
|---|---|
| `private-frame-win.ts:199–257` | `exclusiveArm` takes only the specified branch polarity, non-entry destination, one reachable predecessor equal to the branch. `privateAccess` adds absolute mode and empty memory to `directByte`. `constantWrite` requires immediate `LDA` without memory then absolute `STA` with exactly one volatile, width-one absolute write to the operand. `initializedWriters` counts every labelled writer with `writesTo`, requires one startup first-block absolute `STA` from `storedLiteral` and all remaining writers by instruction identity. |
| `:264–301` | Enemy entry `LDA direction; BNE right` (one load under existing `enemyReversal`). Left is `DEC column; LDA column; EOR #limit; BEQ turn`. Distinct column/direction, no memory effects on step or read. Turn is `LDA #1; STA direction; JMP`; the right equality still has the original `STA direction`. Direction seed 1 and just those two writers. |
| `:303–359` | Frame entry ends in `LDA note; BNE release`. Release has one constant write, `LDA #0; STA note; JMP guard`. Guard is `LDA token; BEQ` followed on success by exactly three two-instruction checks: `LDA zp; EOR #; BEQ`, `LDA storage+0; CMP #; BCC`, `LDA zp; EOR #; BEQ`. No observed loads, all misses through the same empty transfer to the join. Collection is `LDX #1; STX token`, two constant writes, `STX note; JMP join`. Note seed 0, only release and collection write it. |
| `:360–429` | Three distinct, private, module scalar Booleans without placement, zero-page, VIC fetch or address-taking in any function or global. Replace only `EOR` on the left with `CMP` of the same immediate, the literal turn with `INC`, the clear with `DEC`, guard load with `LDX`, and collection producer with `INX`. Preserve source spans, all device instructions and both `STX` stores. Keep labels and the exact snapshot request. |
| `:689–716` | Recount placed direction, note and token writers, including startup values 1, 0, 0. Match the actual turn, clear, release and collection instructions. |

`size-private-frame-win.ts:76–186,305–315` checks distinct symbolic
endpoints, two-byte physical branches with actual adjacent fallthrough,
`branchTo` with either polarity, and the same exclusive guard-chain inputs.
Original jumps must physically fall through to the same endpoint.
Instruction arrays compare exactly except the four bound prefix operations
and first previous-row load. That load must itself be `LDA zp`, absolute
operand, no memory effects or observer origins. The existing proof-only
graph removes just the impossible right-turn edge. The new continuation
starts on that graph are:

```ts
return continuationsIgnoreState(view, [
  { block: left, index: left.instructions.length, changed: a | n | c },
  { block: turn, index: turn.instructions.length, changed: a },
  { block: release, index: release.instructions.length, changed: a },
  { block: guard, index: guard.instructions.length, changed: a },
  { block: join, index: 0, changed: x },
]);
```

Z is equal after the comparison, both private updates preserve the literal
N/Z results, and the token loads agree on N/Z. The exact X-preserving
comparisons reach `INX` with zero; X may differ on the miss paths.
The pre-existing carry-result proof still checks both main successors.
`size-frame-delivery.ts:222,314–315,451–482,526,843–892` retains all
earlier results. Only after a complete drawing winner, PAL/6581, both
requested and effective `size`, and no source status save, it replays
from the same floor proof, inserts the marker after `:drawing-bias-fill:`
and calls `closeHeldDrawingTileCandidates(successor, undefined, winner.value, validate)`.
The startup anchor is still `initializerIncumbent`. The mirror selects
the new proof only for the marked trial. In each placement it requires
the same transition receipt, snapshot request and bound `LDA` address.
Each of the three byte intervals must occur once, be single-byte `bss`
at a safe integer in `$0801..residentEnd`, and intersect no other
interval. Existing original-sprite, raw and typed effect, frame prefix,
required-storage, register, caller and ABI checks still apply.

The isolated compiler built with `tsc --build`. The adjacent Vitest
run passed **29/29**. An earlier mutation replaced the bound snapshot
load by `LDX`; the physical continuation helper had accepted it even
though the frame owner checked the bound operand. The explicit `LDA`
check now rejects it. Further mutations cover noncanonical seeds, extra
writers and predecessors, X clobbers, all four stores, moved blocks,
live A/flags/X, missing raw associations and exported globals.

Process-only faults in the public build reached the ordinary guard and
the split note interval (redirected to direction) once each. Both
published the strict **1,189 B** incumbent with identical selection,
totals and all 54 old rows plus one semantics rejection. Injecting a
lowering error and final invariant on the marked trial instead produced
`COMPILER_INCOMPLETE` and `COMPILER_LAYOUT` respectively. The full
last-good output tree, including file names and SHA-256s, survived each.

Three further public pairs, six strict links, tested the guard boundary.
Explicit `boundsCheck: true` reproduces both original PRG hashes and all
54 earlier rows, plus the same selected successor. Containment is proved
at the use, independent of the requested bounds setting. Replacing only
the release `poke(SID_VOICE_1_CONTROL, TRIANGLE);` with `poke($0CA2, 2);`
on the original project produced the same 2,375 B canonical image on both
compilers (`8c134b8190a2d1d6968d78e8b014002f34784800c38b5837cac1abf9b95940d4`).
This is an upstream refusal, not a reached Boolean guard. The disjoint
`poke($C302, 2);` still selects the new form, 1,189 → 1,184 B
(`a32e366a4cae0df915bc2684243d684a8cbe052af70e930a6cac2e167ea7dd9e` →
`8e06ecbaf8f70d7ae6c6d42f475a74f13118875519b304178694e37120fc4fce`).
`size-observer-raw-layout.ts:475–502` checks actual owned intervals on
both layouts; `size-observers.ts:448–464` requires each typed access
to stay inside its source object. Callable and interrupt roots are
excluded before selection.

#### Serial behavior

Both [frozen incremental tests](#private-boolean-transitions--frozen-checks-and-comparison-price)
ran unchanged in isolation. The linked test passed in 38.196 s alone
at its original 60 s deadline after timing out during concurrent builds.
The serial `size` run used the project's 180 s VICE default, one worker
and `--no-file-parallelism`. The earlier launch with a 5 s generic
default timed out. The final five-file run passed the ordered screen
fill, 28-update win, nine-update transition specification, guarded fresh
fire and direct PRG probe. The public win reported the hash above.
Its stopped raster spans reached eight; stopped spans are not evidence
for uninterrupted cadence. The unmodified actor publication case
separately passed both ninth-bit updates, sibling bits, art and pointers.

The direct probe compared loaded memory at SYS with the entire payload,
seeded all nine mutable homes to `$AA`, and applied the
[parent canaries and nine ST-5 stimuli](../ledge-room-parity-batch/08-batch-measurement.md#exact-probe-behavior-and-timing).
At drawing return it verified the exact 1,000 screen bytes, 1,000
color nibbles, both guards and eight pointer canaries. At first
publication the globals were `4,20,18,1,0,0,0,0,0`. Each stimulus checked
the ten ordered accesses, both X/Y pairs, `$D010` including siblings,
the two pointer bytes and six untouched slots. Wrap results were
`00 02` and `FE 00`. All four seeded variables were restored before resuming.

The [natural reversal probe](#natural-reversal--retained-interrupt-controls)
also ran against the actual 1,184 B compiler image. Only the image,
digest and relocated homes changed. Latches 10 and 13 reached exactly
the `CMP` row above: X=0, stacked PC/A/P `$0BCB/12/23` before the
direction write and `$0BD0/12/21` after it. Both acknowledged `$81`
once, returned via `RTI` and reached `$0BF0` with the expected state.

#### Seeded capture replay

The 406 startup bytes differ at exactly 63 absolute store low operands,
one for each of the 58 captures and five non-ZP initializer destinations.
Each moved five bytes earlier. Startup SHA-256:
`70bf14877dfdfb51ed8e5868ffcf824c976b02ceb512fc6372276a54fff58a9e` →
`184f900e09130b6220464ae2ac051cdb351af2b07b40aee5c759f097bb8c993b`.

Six additional serial monitor runs stopped at the 2,971,800-clock limit.
Seed at `$080D` with A/X/Y=`$53/$31/$24`, `$03–0B` =
`17 21 32 41 52 61 72 83 94`, the eight pointer canaries above,
`$D010/$D017` = `$A4/$55`, `$D01B–1D` = `33 42 1A`, `$D027–2E` =
`01 02 03 04 05 06 07 08` and `$DD02=$A7`. Retained runs also use
the startup owner below. The first execution tracepoint precedes the
monitor seed; the first three stored bytes verify the seeded registers.

Check all 150 execution records through `main` against the loaded bytes
at successive PCs. Check 53 loads and 78 stores against the expected
122 capture/use events and nine global stores, including the final
store delivered with `main` entry. The first five captures are
`53 31 24 30 F6`; the processor port changes from `$2F/$37` to
`$2F/$36`. Compare the entire sequence including registers, status,
SP and clocks, pairing private addresses by offset. All three pairs
matched: 281 records each without NMI, 287 each with the six external
events. Each retained run included exactly one `$DD0D` read of `$81`.
Offsets below are from SYS, for this 51-clock owner.

| Seeded schedule | Foreground `$DD02` read → write | Owner write | Incumbent / selected trace SHA-256 |
|---|---|---|---|
| Stock IRQ only | `$A7` +456 → `$A4` +466 | — | `fc9a66a4e0a14904916d1b683aa0e9a72cdd6dd597ef391a6b9f7afd020e6f0b` / `35e6c78b934ee72c522d318181f03a77165403cb7751e3a8c781a4464045a568` |
| Latch 444 | `$87` +507 → `$84` +517 | `$87` +487 | `07cd9af8954a971c2a0ad03a7456c530ec3ee391a16d13e77ca45063ea4eae16` / `1b22acaa5a7c16c6950f37bff27600096347c2dc14c1ff3346d9c136be16b0d3` |
| Latch 454 | `$A7` +456 → `$A4` +517 | `$87` +495 | `93307608863dbc599cbfaf1b3f02c7fc2dd4d01609b649082bec2d7ce3c832bb` / `6fe7b953876194dd4ce350a95f688027dbc15a1586f674455b0880d2ff07628b` |

#### Uninterrupted cadence and startup on the compiler image

The forward strict link and the 1,189 B incumbent were replayed
serially under the [parent monitor and calibration protocol](../ledge-room-parity-batch/08-batch-measurement.md#exact-probe-behavior-and-timing).
VICE 3.10 `x64sc` SHA-256
`f148b33869c634964a75bcf3055f7415a6e87ef5984b66ecd486541a51c3fd74`
and all three ROM pins matched. Append execution tracepoints for
`$09A3,$09A6,$0BC5,$0BE3` (incumbent right arm `$0BE5`), store `$07F8`,
load `$DD0D`, execution `$C813` and store `$0CAB` (incumbent `$0CB0`)
before `x`. Each run ended at the intended cycle limit. Every trace
record from SYS parsed, in nondecreasing clock order, with
`clock mod 19656 = line × 63 + phase`. Calibration gave
2,991,190 − 2,970,613 = 20,577 clocks.

| Trace | SHA-256 |
|---|---|
| Calibration | `6fa9a6c445686e265a479124d3b99da68118ddeadfbea9143ec83229a1944fd3` |
| Selected, stock | `3d8253dfd35fce526041ea9135a36e3d3d79705e1349f1a68df11935b6fb6914` |
| Selected, latch 444 | `310564df8d66c1142df53551305b9682f8c119ea1eea8d7ce19cc20d7c3ae196` |
| Selected, latch 454 | `79a2f6fd9d28bc34fb7dbe08199fad0b683c67e6fcf10f8dca01d41235bd3791` |
| Incumbent, stock | `453d3352081880f1e8a2960fe9aebeddd98f8baf1a5db975aa78078eb5610dcb` |
| Incumbent, latch 444 | `ab4158f3658240de24c2ff4fa9d06a6a943a2573719af62e5aac2fb3ac7ed968` |
| Incumbent, latch 454 | `86c4de5e5563ab66cd41c88d9acb52393100132fd386aa65a8f9dfccc2171ff7` |

| Both images | SYS / main / drawing return | `$DD02` read / captured / written | First / last sample |
|---|---|---|---|
| Stock | 2970597 / 2971143 / 2999096 | `$3F / 3F / 3C` | 3062512 / 4988807 |
| Latch 444 | 2970597 / 2971194 / 2999145 | `$87 / 87 / 84` | 3062516 / 4988803 |
| Latch 454 | 2970597 / 2971194 / 2999145 | `$A7 / A7 / A4` | 3062516 / 4988803 |

The `$095C` store trace was stamped 2971057, 2971108 and 2971064
respectively. The first parser assumed the same 51-clock delay for
both retained stores. At latch 454 the monitor reports that store with
the `$FE43` entry timestamp. The corrected parser checks the actual
PC, register value, paired stamp and subsequent `$0961` write. These
are monitor timestamps, not the physical write cycle. The startup
external owner is distinct from the turn probe. Its 20 bytes at `$C800`
save A, read `$DD0D` once (`$81`), store it, clear bit 5 of `$DD02`,
increment `$C100`, restore A and return. X/Y are untouched. This costs
37 nominal clocks plus 7 hardware and 7 for the four ROM bytes at
`$FE43`, four live stack bytes including the CPU frame, two external
data bytes, no generated code or scratch. No generated interrupt sink,
variant or saved link. This probe uses a single external CIA2 event,
mapping `$06` at the capture and no nesting there.

All six traces matched 2,047 expected drawing writes in order. The
2,282 tracked foreground stores, including 2,071 before drawing return
and excluding the separately checked DDRA and capture, agreed by
address, value and timestamp within each pair. The two retained cases
also agree on all acceptance, sample and stock IRQ times. Each run
recorded 15 right and 10 left updates. Exactly 102 distinct accepted
`$09C1` reads at line 251 reached `$09C8` four clocks later, with Y
cycling 4,3,2,1. All 25 foreground `$DC00` samples (`$0C3B`, formerly
`$0C3D`) followed the fourth read by 18 clocks in the same frame.
The last two accepts form the expected tail at the limit. The only
misses, after accepts 8 and 73, satisfy the same-wait rule: same
`$09C1` poll and Y on both sides, no intervening accept or sample,
one complete stock IRQ spanning the entire window.

| Run | Frame / line-251 window | Poll before / after | `$FF48 / $EA31 / $EA86` |
|---|---|---|---|
| Stock | 160 / `[3160773,3160836)` | 3160698 / 3160919 | 3160698 / 3160727 / 3160904 |
| Stock | 226 / `[4458069,4458132)` | 4458036 / 4458257 | 4458036 / 4458065 / 4458242 |
| Both retained | 160 / `[3160773,3160836)` | 3160686 / 3160914 | 3160695 / 3160724 / 3160901 |
| Both retained | 226 / `[4458069,4458132)` | 4458033 / 4458254 | 4458033 / 4458062 / 4458239 |

The following lossless clock record covers both images. Use stock `S`
or either retained run `R`. Each accept digit is the phase in physical
frames 152 through 255, omitting 160 and 226. For frame `f` the monitor
stamp is `19656 × f + 251 × 63 + phase`; add 18 to every fourth stamp
for the 25 samples. For zero-based IRQ index `i`, the entry stamp is
`2980056 + 16422 × i + offset[i]`. Each letter indexes the listed
dispatch/RTI deltas from entry, starting at A. For any stamp `t` the
raster position is `floor(t / 63) mod 312`, phase `t mod 63`.

```text
S accepts 483191236429294815268375429723458615486159411594726118377294159537268372194872948375594826155372264859
R accepts 837545679753537248613729864267893837618372644837159442611537483194835948761548594831159472611837729415
S offsets 0,-1,-2,-3,-3,-1,0,-3,11,0,-2,0,-3,1,-2,0,-1,-3,0,-2,12,-3,-2,0,-1,-3,-1,-3,-3,-2,-2,-3,12,-2,1,-2,-2,-2,0,-2,-2,-1,-3,-3,14,-1,-2,-1,-3,-3,-2,-3,1,-1,0,-2,12,-3,1,-3,-1,-1,-3,-2,-2,-2,-3,-2,12,-2,-1,-3,-1,-1,-3,-2,-3,-3,1,-3,12,-3,-1,-2,0,-3,1,-2,-2,-2,0,-2,14,-1,-3,-2,0,-1,-2,-3,0,-2,-2,-2,13,-2,-1,-1,-2,-2,-2,-3,0,-2,-1,-3,13,-2,-3,-3,-3,-2,-2,-1,-2
R offsets 0,-1,-2,1,-1,-1,-3,-1,15,-3,-3,-3,-1,-3,-1,-1,-2,0,-1,-2,15,-2,-2,-1,-3,-1,-2,-1,-1,-3,-2,1,14,-2,-2,-3,-3,-3,-3,-2,0,-2,1,-3,12,-2,-2,-2,-3,-3,-2,-1,-1,1,-2,-2,15,0,-3,-2,-3,-3,-2,-1,1,-1,-2,-2,15,-2,-2,0,-3,-3,0,1,0,-2,-3,-2,12,1,0,-2,-3,-1,-2,-1,-3,-2,-3,-1,11,-2,1,-1,-3,0,1,-2,-2,-1,1,-1,11,-1,-3,-3,-2,-1,1,-2,-2,1,-1,-2,11,-1,0,-2,0,-1,1,-3,-2
S deltas 29/206 29/226 29/227 29/247 29/248 29/249 34/225 34/269 36/284 72/249 72/259 72/263 79/277
R deltas 29/206 29/226 29/227 29/247 29/249 34/225 34/269 36/277 72/249 72/259 72/263 78/276 79/277
S routes AJAAAAIAAAAABJAAAAHAAFAAGKAAAAFAAFAAAJAAAAFAAFAAAJAAAAEAAFAAAJAAAAFAAFAAALAAAADBAFAAAMAAAAACAFAAAMAAFAACAFAAAJAAFAAAAFAAAJAAF
R routes AIAAAAHAAAAAFIAAAAGAAEAABJAAAAEAAEAAAIAAAADAAEAAAIAAAAEAAEAAAIAAAAEAAEAAAKAAAAECAEAAAMAAAAACAEAAALAAEAACAEAAAIAAEAAAAEAAAIAAE
```

The KERNAL's existing 16-byte IRQ entry saves A/X/Y after hardware
entry, six stack bytes through dispatch. The stock handler owns CIA1
acknowledgement and the six-byte restore tail ending at `$EA86`.
No extra PRG bytes. Firmware path costs, external aggregate stack,
load time and untested arrivals remain unknown. No added loader.
The same-hash measurement is **VICE-verified / hardware-unverified**
for this intermediate image. It cannot certify a later parity image.

#### Unaffected profiles and verification scope

The six matched public builds on each compiler used the same project
bytes per pair. All twelve strict links matched. The paired PRGs,
complete decisions and totals were identical, with no transition marker.

| Target / optimization | PRG / resident B | ZP / generated stack / scratch B | PRG SHA-256 |
|---|---:|---|---|
| PAL/6581 `none` | 2,335 / 2,424 | 2 / 6 / 0 | `c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327` |
| PAL/6581 `speed`, `balanced` | 1,589 / 1,670 | 10 / 6 / 0 | `cc599d2cab102975d92eb79613131a08ad98b28e47e7c3db210a40967f2c5ccc` |
| PAL/8580, NTSC/6581 and NTSC/8580 `size` | 2,375 / 2,473 | 10 / 6 / 0 | `f9da076f18d0a81951cb205d35fe9a5ebd4732bd45ee75ff983fb0db3622f2d1` |

Use the isolated root as `$proof`. Separate directed runs used
`node_modules/.bin/vitest run --root "$proof" --no-cache --maxWorkers=1 --minWorkers=1 --no-file-parallelism`
with the following paths. Serial runs used `--testTimeout 180000` when
needed for the VICE tier default. Explicit case deadlines take precedence.

| Check | Path or invocation |
|---|---|
| Build, mutation suite | `node_modules/.bin/tsc --build "$proof/packages/compiler"`; `packages/compiler/src/machine/private-boolean-transitions.impl.test.ts` |
| Unchanged linked cases | `test/rd06/private-boolean-cost.spec.test.ts`; separately `test/measurements/ledge-room-size-parity.spec.test.ts` (parent RED) |
| Actor publication | `test/rd06/actor-publication-vice.spec.test.ts -t 'publishes both Room actors'` |
| Fifth file, startup and both pointer wraps | `test/rd06/placed.probe.test.ts -t 'checks actual relocated startup stores and both independent pointer wraps'` (separate exact-hash replay: 1/1 in 1.883 s, PRG `e65b4f18…`; disposable probe SHA-256 `7f18907ed45026361dff1ed5dccd0428163969352c21148e8477b9c153e79b9f`) |
| Reversal interrupt | `test/rd06/placed-nmi.probe.test.ts` (2/2; disposable probe SHA-256 `b2d5e902637b990233b0f3868c1c99e43f5b876d2691f1a95db5086a628fb1c7`) |
| Winning, guarded and transition cases | `test/measurements/ledge-room-vice.spec.test.ts test/rd06/{ordered-screen-fill-vice.spec,private-boolean-vice.spec,guarded-room-support-vice.impl}.test.ts -t 'fixed winning playthrough in size\|executes the unchanged example in size\|preserves Room turns\|guards support on fresh fire'` |

The separate standalone `tsc --noEmit --ignoreConfig --strict` probe
with ES2023, NodeNext, Node types, `--skipLibCheck --noUnusedLocals
--noUnusedParameters` failed identically on the shared
`private-frame-win.impl.test.ts` and isolated new test. Both diagnostics
refer to `sprite-suffix-cost-fixture.ts:61–62`: `.find` on `Iterable`
and its implicit-any callback. With `--exactOptionalPropertyTypes` both
produce the same 15 diagnostics, all in that shared fixture. These
are pre-existing standalone failures, not a passing test typecheck.

**File size.** The proof tree has no Git metadata. The size helper
therefore reports `not a git repository` there. Its shared `78874d17`
measurements, history and the isolated source counts are separate:

| Source under `packages/compiler/src/` | Shared → isolated lines | Commits in 90 days / total | Disposition |
|---|---:|---|---|
| `machine/lower.ts` | 1,037 → 1,038 | 65 / 65 | Current keep-whole. One argument in the existing lowering transaction at 893. |
| `machine/machine-types.ts` | 956 → 958 | 69 / 69 | Current keep-whole. One documented optional selection field at 183–184. |
| `services/size-frame-delivery.ts` | 813 → 892 | 17 / 17 | Current keep-whole. The experiment shares the same trial, mirror, incumbent and validation state in `tryFrameDeliveryCandidates` (60–892). |
| `machine/private-frame-win.ts` | 449 → 716 | 1 / 1 | Shared file below 700. Reassess the actual candidate in Git before promotion. |

For the last file the sole baseline change was `d9730df3`. The isolated
producer `selectPrivateFrameWin` (448–684, longest function) consumes
the optional transition proof (199–429) in the same replacement map.
Its placed replay (690–716) shares the direct-writer inventory (46–70,
241–257). Maximum nested control depth is two, including conditional
expressions at 97, 103, 339 and 342. Lowering and the frame mirror use
the same selector; the placed checker consumes its exact receipt and
writer check. Moving the optional step alone would expose private
matcher helpers and the mutable replacement map. No split or registry
change in this isolated checkpoint. Neither the 316-line placed checker
nor the 271-line adjacent test crosses its threshold (700 / 300).

### AR-P26 — Shared Room checkpoint

The shared `size` build on `cc5018a6` plus the approved Room changes
reproduced the exact [compiler-selected image](#isolated-room-successor--actual-linked-result)
with independent strict ACME: **1,184 PRG / 1,182 loaded / 1,259 resident B**,
10 ZP / six generated stack / zero scratch B, SHA-256
`e65b4f18487686c11693bc13b3524abde6428132dd8c84117e492da30dd4b25b`.
All 55 rows are present. Independent assembly of both feasible entrants
checks the 1,189 B predecessor and the selected 1,184 B successor. The
six protected files match the [approved transformations](00-ambiguity-register.md#ar-p26-runtime--room-selected-recipe-and-predecessor-pins)
of the baseline. Both new specifications match their frozen copies,
including the host specification's original line wrapping.

The five production files and adjacent test match the qualified trial
apart from the JSDoc correction in `size-frame-delivery.ts` (final SHA-256
`7bd8202395b6717a882c6a2e26cb3d2eda32d2780f9d27e74ea045bed97760bb`)
and the additional carry-only mutation in `private-boolean-transitions.impl.test.ts`
(`846ac67eb156d646626be082ea06836445470d68982d883f455e21c7635fab75`).
That mutation passed separately. Removing only carry from the affected
mask in isolation made the same assertion fail (`true` instead of `false`).
The shared 716-line `private-frame-win.ts` assessment retains one matcher
and its shared writer proof.

`yarn build` and `yarn typecheck` passed. `yarn test:changed --dry-run`
selected the complete gate. The approved direct slice used one worker,
original deadlines and the following files (names omit `.test.ts`):

| Runner | Paths | Passed |
|---|---|---:|
| `yarn workspace @blend65/compiler test` | `src/machine/{private-frame-win,private-boolean-transitions}.impl`, `src/services/size-observer-screen-fill.impl` | 48 |
| `yarn vitest run --config vitest.integration.config.ts` | `test/rd05/{vic-sprite-cost-reversal.impl,vic-sprite-cost-selection.spec}`, `test/rd06/{private-boolean-cost.spec,frame-register-evidence.impl,frame-delivery-evidence.impl,held-drawing-tile-placement.impl,drawing-bias-fill-size.spec}` | 16 |
| `yarn vitest run --config vitest.vice.config.ts` | `test/rd06/{private-boolean-vice.spec,ordered-screen-fill-vice.spec,guarded-room-support-vice.impl,actor-publication-vice.spec,actor-publication-wrap-vice.impl}`, `test/measurements/ledge-room-vice.spec` | 33 |

The sprite-cost reversal ran in 87.676 s at its 120 s deadline. These
checks cover actual selection, both earlier placement and new transition
evidence, guarded support, actor publication and wrap, drawing and win.
The [applied reviews](05-findings.md#phase-3--bounded-workload-reviews)
bind the earlier startup, reversal and native cadence observations to
the identical shared image. **VICE-verified / hardware-unverified.**
The original byte gate remains 78 B short; 65 constructions exceed
the original 37. The combined gate and final reconciliation are due
on the final compiler.

## Same-compiler workload reconciliation

The earlier source and oracle checkpoint was
`bcca37d098dd5b82ab85042dfc6a27b9d75e5a09`. Both public PAL/6581
bounds-off `size` rebuilds reproduced the previously qualified PRG bytes
under independent strict ACME. Evidence remains bounded by the original
runtime receipts for those exact hashes.

| Workload | Rebuilt artifact | Original remaining target |
|---|---|---|
| Acquisition | 883 PRG / 881 loaded / 929 resident B, 14 ZP / 6 generated stack / 0 scratch; `af529aaad73af3aecb0a5314571ecef340d0e5b6fa8301ca95c7a512ad2fb3fb` | 4 loaded B, 17 resident B and one generated stack byte over the expert. |
| Boing Ball | 7,169 PRG B; 974 executable B including unchanged 371 B startup; `11d3e4b9e04859e5f92f6f91c1a2c30faccfe9806cd4d8903f01a538a09b24fc` | 532 executable B over the qualified 442 B twin. |

Acquisition selected the suffix
`c64-pal-prg-kernal-6581:closed:mixed:compact-looped:wrapping-result-clear`.
The historical transcription of its input prefix had 67 hex digits,
so it cannot establish a SHA-256 identity. Use the [new measured ID](#final-pal6581-selections)
with its specified manifest for reproduction.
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

## Combined compiler 17570472

**Verified partial — fact.** The compiler and oracle checkpoint is
`17570472e66559e667519350e80a7a2c1389957f`, `packages/compiler/src`
tree `39221d818303c6ef5ee75bf7ecf1f5600e5affb9`. Rebuilds used the public
`buildProject` entry, `optimization: "size"`, both safety checks off and
the cooperative C64 KERNAL PRG target. The original source files, art
and expert fixtures match the [baseline inventory](08-phase-1-evidence.md#input-and-oracle-custody).
The following comparisons bind the published bytes after late layout.
The [attempt receipt](08-def-16-guard-map.md#combined-compiler-replay)
records the independent links, both traversal orders and ranking data.

### Input and oracle custody at the barrier

Of the 22 inventory entries, 12 retain their original SHA-256. For each
of the ten changes, the parent of the named commit has the baseline bytes
and the current file equals that commit's version:

| Authorized revision | Count | Inventory entries |
|---|---:|---|
| `85b1f93a` | 1 | NMI residual forms |
| `a6b50e87` | 1 | Boing Ball fallthrough production |
| `bcca37d0` | 2 | Optimizer exact output and acquisition construction |
| `ce75867c` | 6 | Sprite cost reversal and suffix fixture, actor wrap, frame delivery, frame register and held tile |

SHA-256 of the current inventory, sorted by path, one UTF-8 line
`<lowercase digest>  <path>` including final LF:
`000f31d5b1fef7cac6b9e76a58d74b27cdf035ea75176c9f80dedc60d6a67538`.
Separate comparisons matched the acquisition output test to `bcca37d0`,
sprite prefix to `3b89fd0d`, fixed read to `ce370da9`, timer masks to
`20f52c67` and single-trip VICE to `fa1b699c`. The actual root classifier
found 50 fast, 337 integration and 190 serial files. Seven integration
and eight serial files match this plan's frozen `.txt` files byte for
byte. Discovery alone does not count as a run. The nested cost,
acquisition parity and two initializer specifications remain outside
shared discovery, as does the separate parent Room test.

### Final PAL/6581 selections

For each ID join the digest, `c64-pal-prg-kernal-6581` and suffix with
colons. The exact Room ID is [recorded above](#isolated-room-successor--actual-linked-result).
The local-loop input is [the second declaration](08-def-16-guard-map.md#loop-identity-reconciliation).
Full only uses `module Game; function main(): void { poke($C100, peek($D011)); }`
without a trailing LF. It and both input callers use `src/game.blend`
and the `profile-build` manifest with both safety fields explicitly false,
SHA-256
`c4b7d3e7cda8af827045d1cbfe30add248475c181c726b1d93945310a7566bd1`.
Use the unmodified example manifests for Boing Ball and Room. Serialized
manifest bytes affect candidate IDs even for identical machine code.

| Source | ID prefix | Suffix |
|---|---|---|
| Local loop | `e9f16b97bb125cc8c167cdbc26d3d97305e2bff7f925b2e64789521412da92fa` | `closed:original:compact-looped` |
| Saved | `b72411930e2b0dc1dd7ee1c89172066902411c5eaf9bd614b6c056d43c1f0542` | `closed:mixed:compact-looped` |
| Acquisition | `1e158db17cf3c22244d6a2c351f77eb891b7b162c6a5bbb7485a135d1f4ec2ce` | `closed:mixed:compact-looped:wrapping-result-clear` |
| Full only | `d0c7cb448e7a3e099de294aa552b51c0353ec74d7831e67a9b7cc6e6b75e96c4` | `closed:original:full` |
| Boing Ball | `4419aa01c47208155b07de305659ac1cb8b545eca85a8a811e80f7b146102688` | `canonical` |

The file includes its two-byte load word. Loaded bytes comprise the
12-byte BASIC stub, executable bytes, data and fill. Resident RAM sums
non-reservation CPU intervals once, including zero page. Stack is the
generated charge. All six report zero scratch.

| Source | PRG / loaded / resident B | Executable / data / fill B | ZP / stack B | PRG SHA-256 |
|---|---:|---:|---:|---|
| Local loop | 157 / 155 / 170 | 143 / 0 / 0 | 0 / 2 | `4f7a4027c1fb9d272bde6fd1e705b524b57afd53e0d69bc26bfaa1c35f06204c` |
| Saved | 703 / 701 / 746 | 689 / 0 / 0 | 14 / 5 | `0dcf3b28e8c7733734358c463ac9cffa7583a0c3164ad023da53dfc19deca8ec` |
| Acquisition | 883 / 881 / 929 | 868 / 0 / 1 | 14 / 6 | `af529aaad73af3aecb0a5314571ecef340d0e5b6fa8301ca95c7a512ad2fb3fb` |
| Full only | 630 / 628 / 677 | 616 / 0 / 0 | 0 / 1 | `d561aad8b88e6f6392b389536af73b29845424ad49599d7beb42aa6feb2ff30b` |
| Boing Ball | 7,169 / 7,167 / 7,247 | 974 / 1,024 / 5,157 | 10 / 1 | `11d3e4b9e04859e5f92f6f91c1a2c30faccfe9806cd4d8903f01a538a09b24fc` |
| Ledge Room | 1,184 / 1,182 / 1,259 | 914 / 256 / 0 | 10 / 6 | `e65b4f18487686c11693bc13b3524abde6428132dd8c84117e492da30dd4b25b` |

### Four-profile input checks

Six additional strict links covered the other three targets, using
`c64-<video>-prg-kernal-<chip>` and the same explicit manifest settings.
Append the profile and `closed:mixed:compact-looped` to each prefix below.

| Target | Saved prefix | Acquisition prefix |
|---|---|---|
| PAL/8580 | `dc80408a90634dfecbeff0bb4a29c9222c5b3fce07e1192d7f00075eea2bd102` | `6627ab583f5e1a5d593f91e81ca35f4895bf51a8d18f7e0ca8e165f6a81e67c6` |
| NTSC/6581 | `db45bb35d59575b692afc1075549142c38be0c1db1e5ae3d3d4548bb1b2983b2` | `4b62add1968db293f1b074f06fbb48e71952b97a084a80071dc6c697f324bacb` |
| NTSC/8580 | `11fe40809c7fe00c9bd6287c727213424a7e59c7d2eb51a75b1ae2e71f1b7e73` | `9d67c00cded5e2a7e88f99b3d046e5743815793358f9204ea8c4161322dc650c` |

For each caller, comparison by recipe suffix found identical feasibility
records, including costs and refusals, for all 42 common candidates on
every profile. The 21 Direct variants refuse named borrowing. Twelve
Closed register and flat-eight variants lack the required scalar loop
proof. Acquisition also refuses the three Closed low-byte variants for
ambiguous counter reads. Only PAL/6581 adds the 881-byte clear successor.

All four saved PRGs are identical. The three other acquisition PRGs
retain `8e9746e9c8c450cc53719d439d25c40b02b11bea119fa3f188b8ee8b6dca6e9b`,
916 file / 914 loaded / 962 resident B, 14 ZP / six generated stack /
zero scratch B, reported 657–7,478 clocks. General RAM excluding ZP
is 732 B for saved and 915 or 948 B for acquisition. All satisfy the
original [ST-06 limits](08-phase-1-evidence.md#112--four-profile-input-frontier).
The [applied tests](09-proof-unit-evidence.md#applied-verification) include
the four live acquisition NMI cases and the saved endpoint. The original
attempt limit and expert parity are independent gates.

### Workload comparisons at the barrier

**Acquisition.** The current strict assembly of `input-whole-small.a`
repeats the [879-byte expert digest](08-phase-1-evidence.md#112--four-profile-input-frontier).
Against 877 loaded, 912 resident and five generated stack bytes the
published deficits are **4 / 17 / 1 B**. The first slice still has the
[qualified acquisition hash](#ar-p14--separately-ranked-public-first-slice).
Its carry, `RESTORE`, scoped-interrupt and input receipts apply to these
bytes. M1 remains a separate control. The full entry-to-return cost
is `unknown`.

After the [isolated setup timeout](09-proof-unit-evidence.md#combined-proof-unit-replay),
the unchanged `input-acquisition-resident-parity.spec.test.ts` ran
alone with the same options and original 90 s hook limit. In 83.16 s of
tests both profile/link and resource controls passed. Only `:51:59`
and `:55:67` failed: **881 > 877** and **929 > 912**. The resource
control's stack limit is ten, distinct from the five-byte expert target.

**Boing Ball.** The selected canonical ID includes the late palette
rewrite. The five `layout` / `shared-sprite-palette-store` records each
link both source writes to a single three-byte store at `$0B5C`, `$0B61`,
`$0B64`, `$0B67` and `$0B6A`. The poll at `$0A66` is still
`AD 12 D0 49 FB D0 F9` (7 B, nine nominal clocks on retry), followed
at `$0A6F` by `F0 14`. Startup is 371 B, application 603 B and the
original art occupies `$2000` onward. The [100 checkpoints and both
retained interruptions](#isolated-public-palette-candidate) cover this
exact published PRG. Strict ACME on `examples/boing-ball/twin.asm`
reproduced 7,169 B, SHA-256
`1623eaa9fa6b717623c02d371fe3cfb3adbeb7ff50558c0c691f7b85c00587f2`.
`codeEnd − start = $09C7 − $080D = 442` executable bytes. Equal file
sizes still leave **532 executable B**. The retained `$0B` and `$DD02`
observations still veto the smaller startup.

**Room byte gate.** Strict ACME on the unchanged expert produced 1,106 B,
SHA-256 `4e364c74fee291269a61e569e0161a713160c23c1a0f3e07b8791e3633212fe5`.
The original test and assembly match the [parent pins](#isolated-room-successor--actual-linked-result).
An isolated invocation using Vitest's 5 s default timed out. With the
existing integration limit (`--testTimeout 120000`, one worker, no file
parallelism or cache), the test reached `ledge-room-size-parity.spec.test.ts:89:30`
in 52.348 s: **1,184 > 1,106 B**. The 78 B gap remains. The public
assembly, labels, memory, costs and debug records are byte-identical to
both the qualified isolated and promoted Room outputs.

**Room timing.** Repeated the [native cadence](#uninterrupted-cadence-and-startup-on-the-compiler-image)
and [seeded capture](#seeded-capture-replay) protocols in a fresh directory
using the final strict PRG and the 1,189 B predecessor. Calibration again
gave 20,577 clocks. Each of six cadence traces recorded 102 unique accepts,
25 samples after four accepts each and two final accepts, with 125 stock
IRQ routes. Both missed windows, frames 160 and 226, satisfied the full
same-wait IRQ rule. Six seeded entry replays matched the qualified
observations. Raw logs vary before SYS and in playback paths. All 54,224
two-line VICE trace events from execution at `$080D` matched the respective
earlier traces exactly. Joining those events with LF, no trailing LF,
gives `1aba4315d6801299c9055c55cf1e23d4c028cc35565ec193bcca5f922894236e`
(cadence base then trial at stock, 444, 454; calibration; seeded entry in
the same order). This qualifies the intermediate image only. A future
parity image needs its own parent review and cadence.

Runtime claims are VICE-verified / hardware-unverified. The
[pinned authority](00-index.md#specialist-agents) and the original
workload-specific banking, entry and interrupt contracts apply.

## Reopened barrier — reduced lowering input

The first one-worker gate on `17570472` stopped in the compiler
workspace. The [metadata correction](09-proof-unit-evidence.md#reduced-lowering-input)
is the sole change to compiler or test inputs. The corrected checkpoint
is `e8d0772219095ff499796d09750889ef5660a60c`, `packages/compiler/src`
tree `b077bc2dfccf758462144da3a13e2e17fba38f9a`. Replacing just that
file's digest in the 15-file applied manifest gives SHA-256
`f1dbfe8950fb58fd36e7cf1b6eba91c94427629f67202f2bd2dd10c1fb4361db`.
The 22-entry inventory still hashes to `000f31d5b1fef7cac6b9e76a58d74b27cdf035ea75176c9f80dedc60d6a67538`.

The [six forward/reverse pairs](08-def-16-guard-map.md#combined-compiler-replay)
matched all twelve earlier PRGs and all sixty assembly, label, memory,
cost and debug files byte for byte. Checked the primary debug digest,
disjoint resident CPU intervals, zero-page addresses and generated
stack domains. In Room, four of the ten zero-page bytes are classified
as `bss` (`$06`, `$07`, `$09`, `$0B`). Counting only `zeroPage`
intervals would miss them. No proof input, protected assertion or
published image changed. The [workload comparisons and runtime evidence](#workload-comparisons-at-the-barrier)
therefore apply to the corrected images, including the 1,184 B Room
cadence and the Boing Ball palette output.

The unchanged isolated Room test, SHA-256
`a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`,
again reached only the original comparison at `:89:30` in 39.235 s
with the corrected compiler: **1,184 > 1,106 B**. It remains outside
shared discovery. The 120 s integration deadline was unchanged.

All 15 [original-manifest builds](09-proof-unit-evidence.md#original-test-manifest)
were repeated on the corrected compiler. Each independently assembled
PRG and its `.asm`, `.labels`, `.memory.json`, `.costs.json` and
`.debug.json` matched `17570472` byte for byte, without normalizing IDs.
For each witness in the linked table order, hash the `sha256sum` lines
for `strict.prg` and those five files in the order above. Use
`<witness>-<profile>/<filename>` and a final LF. The 90 lines hash to
`23c6cb3c405e4d10869a225365417d82809a4024a0371ca6fcf9408c067c2f46`.

Two more strict links reproduced the [441-frame M1 control images](#ar-p14--separately-ranked-public-first-slice).
The original PAL/6581 manifest, source and sprites were unchanged.
`size` selected `df3201ce1d216028b6542d8011984341d4564381a10f31e36cbb84d523b5c27c:c64-pal-prg-kernal-6581:canonical`;
`none` has no selection record. Both PRGs are 6,657 B with 6,655 B
loaded, including 24 initialized data and 512 sprite bytes. Code
including the stub / fill is 2,919 / 3,200 B for `size` and
3,165 / 2,954 B for `none`. Resident RAM / ZP is 6,795 / 10 B
and 6,790 / 4 B respectively. Both charge six generated stack
bytes and zero scratch, with unknown entry-to-return time. This
revalidates image identity; the earlier runtime receipt applies to
the same images.
