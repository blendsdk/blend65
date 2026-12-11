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
explicit M1 `size` journey.

The [frozen host specification](input-acquisition-resident-parity.spec.test.ts.txt)
ran as `test/rd05/input-acquisition-resident-parity.spec.test.ts` under the
integration config. Loaded 914 exceeded 877 and resident 962 exceeded 912;
the profile/link and bounded-resource controls passed. SHA-256:
`67620740d0943bb1f6bc40d64b85550f1dae4d2540bddfb9eef2c4e03ce3e1d6`.
The original protected counts, digest and unrolled-construction
assertions are unchanged. See [AR-P8](00-ambiguity-register.md#ar-p8-runtime--t-145-first-acquisition-slice)
for the independently challenged first-slice production scope.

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
