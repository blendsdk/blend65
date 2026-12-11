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
