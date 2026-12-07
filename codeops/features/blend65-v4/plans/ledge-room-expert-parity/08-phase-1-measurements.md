# Phase 1: Ledge Room reference evidence

> **Status**: Phase 1 evidence complete; independent 1,106 B ceiling pinned.
> **Baseline**: `6cf53dbf` (compiler implementation unchanged from `05d871f1`).

## Input and tool identities

| Input                                | SHA-256                                                            |
| ------------------------------------ | ------------------------------------------------------------------ |
| `examples/ledge-room/src/room.blend` | `90edfbf5640ee8992ee44b6469a7a50c2476b113b2c6385e152c44a4daa5a4f0` |
| `examples/ledge-room/blend65.json`   | `dd26ea8d5bc64a715871f2087c41d75320c73833319b61fec3a3ff01cca0cb6c` |
| `examples/ledge-room/twin.asm`       | `14384a72ea92dd5899cdb120f6432df0cc73b580e6885d809ddef243e21527f5` |
| ACME 0.97                            | `19485b0605ddae23897d07cde5fd05c7e0c40eea530668db0b86e68e9f45c4f8` |
| VICE 3.10 `x64sc`                    | `f148b33869c634964a75bcf3055f7415a6e87ef5984b66ecd486541a51c3fd74` |
| KERNAL 901227-03                     | `83c60d47047d7beab8e5b7bf6f67f80daa088b7a6a27de0d7e016f6484042721` |
| BASIC 901226-01                      | `89878cea0a268734696de11c4bae593eaaa506465d2029d619c0e0cbccdfa62d` |
| CHARGEN 901225-01                    | `fd0d53b8480e86163ac98998976c72cc58d5dd8eb824ed7b829774e74213b420` |

Cooperative `c64-pal-prg-kernal-6581`, NMOS 6510, PAL VIC-II 6569, SID 6581, CIA model 0,
VIC bank 0, stock KERNAL. Node 22.23.1. The four compiler builds used the copied manifest and
unchanged source with only the public `optimization` option varied.

## Public baseline

Command:

```sh
yarn vitest run --config vitest.vice.config.ts test/measurements/ledge-room-vice.spec.test.ts
```

Result: **5 tests passed**, one serial VICE replay per artifact, including the complete 28-update
win path. Each raster distance below is the historical observation **modulo 312 lines**; it is
neither an unwrapped elapsed time nor a proof that no physical frame was missed.

| Artifact        | PRG bytes |      Resident RAM |                ZP |   Generated stack |           Scratch | Replay raster lines |
| --------------- | --------: | ----------------: | ----------------: | ----------------: | ----------------: | ------------------: |
| `none`          |     2,335 |             2,424 |                 2 |                 6 |                 0 |               12–18 |
| `size`          |     2,375 |             2,473 |                10 |                 6 |                 0 |                9–15 |
| `balanced`      |     2,375 |             2,473 |                10 |                 6 |                 0 |                9–15 |
| `speed`         |     2,375 |             2,473 |                10 |                 6 |                 0 |                9–15 |
| Historical twin |       769 | Not measured here | Not measured here | Not measured here | Not measured here |                 2–5 |

| Artifact                  | PRG SHA-256                                                        |
| ------------------------- | ------------------------------------------------------------------ |
| `none`                    | `c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327` |
| All three optimized modes | `f9da076f18d0a81951cb205d35fe9a5ebd4732bd45ee75ff983fb0db3622f2d1` |
| Historical twin           | `35f0aed0e36420137e407d68ddd501895fd81b34359a7a6085df0c33708e86ed` |

| PRG component                 |    `none` | Optimized modes | Historical twin |
| ----------------------------- | --------: | --------------: | --------------: |
| Container header + BASIC stub |        14 |              14 |              14 |
| Code                          |     2,011 |           1,876 |             488 |
| Sprite art                    |       256 |             256 |             256 |
| Fixed/indexed bit tables      |        24 |               0 |               0 |
| Filled gaps                   |        30 |             229 |              11 |
| **Complete PRG**              | **2,335** |       **2,375** |         **769** |

The public `.costs.json` `size.whole-program` decision at `postLayout` selects
`24bbde608070dc59049be5e64fa464767257ef094c3502396c7a3e6254dc9650:c64-pal-prg-kernal-6581:canonical`.
`closed:original:full` rejects the sprite-selector address at source bytes 5618–5626:
“Address transport has no complete named aggregate backing.” `direct:original:full` rejects:
“Named borrowing needs active Closed recipes and both actual layouts.” All four modes report
`program.entry-to-return` timing as unknown. The reported generated stack is six bytes; external
NMI aggregate stack, firmware completion and finite deadline are explicitly unbounded in
`.memory.json`. The historical twin is VICE-verified / hardware-unverified for this replay; its
byte count is not an expert parity ceiling.

## VICE monitor calibration

The native trace was armed with `-moncommands` before CPU reset and stock BASIC `SYS`. The
command file used `sidefx off`, `dummy on`, and `trace exec/load/store` at fixed probe sites
and over `$0400–$0401`. The trace prints the **actual** accessed address even for a range
checkpoint, the responsible instruction and registers, the raster position, and the unwrapped
CPU stopwatch. Firmware accesses are distinguishable by PC; a checkpoint condition on its
own was not used to exclude them. Register values for stores come from the register named
by the instruction, not always A. The measured clock is the monitor's instruction sampling
boundary: the dummy load and final store of one indexed instruction can share a timestamp.

| Control                                                       | Expected                                                                    | Observed                                                                            |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Execute checkpoints around two NOPs                           | 4 clocks at an unstalled location                                           | 5,122,057 – 5,122,053 = **4**; second run also 4                                    |
| 16 × 256 countdown loop                                       | 20,577 nominal CPU cycles, longer than 19,656 clocks per physical PAL frame | **21,824** and **21,652** elapsed clocks in two raster phases, including VIC stalls |
| Absolute `STA $0400`; `STX $D800`; `STA $0401`                | Ordered effective addresses and values                                      | `($0400,$20), ($D800,$01), ($0401,$20)`                                             |
| Move the color write first; store `$2A` then `$20` at `$0400` | Same final state fails exact trace equivalence                              | `($D800,$01), ($0400,$2A), ($0400,$20), ($0401,$20)`                                |
| Seed CIA1 Timer A pending; `STA $DD0D`; CPU `LDA $DC0D`       | No consuming dummy read; Timer A bit retained until CPU tests it            | Stored `$01` at `$C100`                                                             |
| Same seed; `STA $DCFF,X` with X=`$0E`; CPU `LDA $DC0D`        | Same `$DD0D` write plus dummy read `$DC0D` consumes Timer A bit             | Trace shows both accesses; CPU stored `$00` at `$C100`                              |

These are disposable calibration controls. They do not establish cadence or entry equivalence
of a complete game artifact.

## Initial independent reference candidate

Strict ACME 0.97 assembly of `test/measurements/ledge-room-equivalent.asm` produced **756 PRG
bytes**, hash `1cde919a89ae942e60303ff122f3a1991764750af156eba84679268c41fd7595`.
Its source hash is `38e18ce4d861fbf720d459fbf718ebf2f7db2530aaabd6419f610e394d876a8c`.
The 756 bytes comprise 14 header/stub, 475 executable, 10 patrol-table, 1 pad, and 256 sprite
bytes. The art occupies `$0900–$09FF`, with no relocation or additional load. The candidate uses
five zero-page bytes, one additional RAM byte beyond the loaded image, and a two-byte application
stack peak above its SYS entry. It uses a fresh load for each run because startup patches two
store operands in RAM. The preliminary byte delta to the public baseline is 1,619 bytes.
Do not treat this delta as the qualified residual until startup, device effects and timing pass
independent review and the retained-NMI control.

The additive `ledge-room-equivalent-vice.spec.test.ts` passed **6 tests** in serial VICE: the public
PRG envelope, win/terminal, enemy collision, no-token gate, post-setup `$D010` sibling bits, and
held versus renewed fire. It has no exact startup or physical-frame oracle. In native VICE the
public baseline also matched all 2,000 source-order screen/color clear stores by address and value.

## Physical PAL cadence fails in both artifacts

The native monitor was armed before `SYS`. It traced the actual accepting branch continuation
(`$09E1` for the public PRG; `reach_raster + 5` for the reference), the room's `$DC00` loads,
the final `$07F9` store, and the stock IRQ at `$EA31` and `$EA81`. An additional baseline trace
of `$D012` reads confirmed the gap was not a lost branch-continuation log entry. The observed
frame ID was `(clock − 63 × rasterLine − rasterCycle) / 19656`; each sampled load matched its
fourth successful poll. The fixture used neutral input and runs were serial. The cycle limit
ended both runs. These are bounded observations, with different loader and entry phases.

| Artifact           | Four-poll groups | Physical frames between samples | First failed group     | SYS to first `$07F9` | Idle `$DC00` to `$07F9` |
| ------------------ | ---------------: | ------------------------------- | ---------------------- | -------------------: | ----------------------: |
| Public `size`      |               53 | 4 or 5                          | 550, **552**, 553, 554 |       131,154 clocks |          594–931 clocks |
| 756-byte reference |              105 | 4 or 5                          | 482, 483, 484, **486** |        32,970 clocks |          182–422 clocks |

| Missed frame        | IRQ entry `$EA31`                    | IRQ exit path `$EA81`                |
| ------------------- | ------------------------------------ | ------------------------------------ |
| Public frame 551    | Line 250, cycle 14; clock 10,846,220 | Line 252, cycle 49; clock 10,846,381 |
| Reference frame 485 | Line 249, cycle 35; clock 9,548,882  | Line 252, cycle 7; clock 9,549,043   |

Both IRQ intervals cover the entire line-251 observation window. Public gaps also recur at
616→618 and 682→684. Reference gaps also recur at 550→552, 616→618. Ordinary shorter instruction
forms cannot execute a foreground read while firmware owns the CPU. The baseline runtime and
reference gameplay checks did not detect this failure because they counted completed waits.
The timing ranges above characterize the idle path only; they do not prove a deadline, a cycle
win, or physical hardware behavior.

An independent design challenge checked frame 551 against the PAL clock origin: line 251 ran
from clock 10,846,269 inclusive to 10,846,332 exclusive. The observed ROM entry and restore
tail bracket that entire interval. It found no existing lowering or layout change that can
meet the strict foreground-read condition while preserving stock interrupt service. Its
recommended ruling is to qualify the existing four observed waits, with an explicit attributed
miss only when the calibrated trace proves the IRQ covered the observation window. Four
polls alone still cannot pass. The alternative retains the strict physical deadline and needs
a separately approved execution-window contract for both IRQ and NMI.

Reproduction: pinned `x64sc` with the tool identities above, `-default -model c64 -pal -VICIImodel
6569 -sidmodel 0 -ciamodel 0`, `-console +sound -warp +autostart-warp +autostart-delay-random
-controlport2device 37 -limitcycles 15000000` and native `-moncommands` / `-monlog`.
The command file sets `sidefx off`, `dummy off`, execute traces at the entry, accepting
continuation and IRQ sites above, `trace load $dc00`, `trace store $07f9`, then `x`.
Native log fingerprints from these runs:

- Public: `4d6550184e198b523a6ea2c33c97dd1c860bd5eb8a139aa0ffa6d04876b39480` (179,955 bytes).
- Reference: `390508d20af99db2b36e47876061cb31e804682bbee68681dccfe8b9a9ac24de` (233,955 bytes).

## Independent startup review

The initial reference's capture and interrupt state do not qualify. Its port and DDRA reads
occur earlier, and it executes `CLI` even though the public full startup preserves incoming I.
A retained NMI between DDR samples can change an unowned bit while preserving CPU registers.
Changing bit 5 from `$2F` to `$0F` between samples would make the two mapping writes differ.
That counterexample is derived from the instruction sequences; it has not been run on this
pair. The original source's `drawRoom` also follows a separate compiler startup VIC transaction:
the public artifact writes `$D018=$14` before clearing `$D015`; the reference disables sprites
before selecting the matrix. A live incoming sprite can see the difference. Matching the final
room cannot discharge either obligation.

The public image has one startup `$D010` read and then two initial actor read/modify/write pairs.
There is no standalone startup clear. The separate initial-publication control must seed
`$FF` after setup but before the first source X write; after X and Y, each sprite performs
one `$D010` read and write, producing `$FE` then `$FC`. The existing independent replay's
post-setup seed covers subsequent gameplay publication only.

### Revised fixture

The independent author restored the full ordered startup transaction in the fixture, including
the incoming CPU snapshots, ordered device snapshots, startup VIC writes separate from the
source writes, binary arithmetic, and preservation of incoming I. The 6510 port readbacks and
CIA2 DDRA drive the actual mapping writes. It still uses five free ZP bytes. Its own snapshots
and one gameplay byte occupy 50 bytes of RAM outside the loaded image. The author did not
inspect compiler output.

Strict ACME assembled **884 PRG bytes**: 14 header/stub, 594 executable, 19 table, 1 pad,
and 256 art. Source SHA-256: `f1b98c24320c5830ec9e83a77d8180322967697c8f9dde60bfb258a7e5b72181`.
PRG SHA-256: `ce9087291d586d922d3677e37f78de83fb8ba0c6a4555b1a2a5262c45b185b8d`.
The code remains a candidate: the ordered capture sequence is assembled, but equivalence
of capture phase and values under a retained NMI is still unproved. The revised fixture
exports `first_publication` for the separate initial `$D010` control.

The candidate's nominal `$00` and `$01` capture cycles are 34 and 41 after the entry opcode
fetch is counted as cycle 1. Its ordered VIC setup captures occupy cycles 55–215; the
position, color and pointer captures run through cycle 726. The actual mapping writes are
at 748 and 757, and `$DD02` is sampled at 761 and written at 771. These are isolated CPU
instruction counts. Firmware and VIC stalls can change the elapsed phase.

The revised fixture passed **7/7** scoped tests, including the initial-publication control
(`$FF` seed, `$FE` after sprite 0, `$FC` after sprite 1). `yarn build` and `yarn typecheck`
also passed. A separate serial native run of the revised PRG completed 100 four-poll groups,
with physical sample intervals of four or five frames. It missed frames 485, 551, 617, and 683. In frame 485, stock IRQ entered at line 249/cycle 38 (clock 9,548,885) and reached its
restore tail at line 252/cycle 10 (clock 9,549,046). This confirms that the correction did
not remove the physical cadence blocker. Native log SHA-256:
`447d4156d4799ea68ac24f0cfe3ff7effc81396322f1946315f1bfc0e8051f1f` (228,435 bytes).

The behavior oracle was written independently from the room contract. Its initial pass
characterizes the hand-written fixture, as specified by the test strategy. It is not the
compiler size RED. The monitor mutations and actual cadence misses supply separate
negative evidence; ST-10 remains blocked until there is an independently qualified pin.

Independent checkpoint review and its focused recheck cleared the fixture's test cleanup,
exact token-store count and terminal evidence wording. The serial suite passed 7/7 again
after those changes. The terminal case establishes no re-entry into the named sampler;
it does not certify every possible `$DC00` access after the win.

## Cadence ruling and recheck

The strict gate failed on the traces above. [AR-7](00-ambiguity-register.md) authorizes
the four actual waits with a narrow exception for proven stock IRQ obstruction.
Independent platform review cleared the amended gate, including paired IRQ checkpoints,
the active poll on both sides, the interval calculation and the negative controls.
The historical traces explain the ruling; applying the amended predicate to complete traces
is a separate qualification step.

The diagnostic initially traced `$EA31` as the IRQ start. The public frame-683 miss exposed
why this is insufficient: `$EA31` is already past ROM dispatch and appeared on line 251,
cycle 35. The pinned KERNAL IRQ vector is `$FF48`, and its final `RTI` opcode is `$EA86`.
Use those endpoints for the actual elapsed span, with `$EA31` confirming stock dispatch.
Trace the last foreground polling read before entry and the first after return. Do not
deduct nominal IRQ cycles from an observed timestamp.

A separate public-entry control armed a one-shot CIA2 timer just after the program's `$DD02`
read. The room captured `$A7`, the diagnostic NMI wrote `$87` while preserving the interrupted
registers and status, and the room still wrote `$A4`, the original capture masked for bank 0.
With the timer latch one clock later the room write happened first, and the NMI then wrote
`$84`. The diagnostic did not alter the program PRG. This calibrates the control on the public
artifact before its matched reference run; it is not evidence that the reference matches.

## Phase-matched expert candidate

The independent author matched the baseline's actual capture and setup schedule through the
last early VIC write, while using separate private snapshot storage. The author then applied
an independently reviewed byte reduction: the support helper returns the carry predicate
used by both callers, and a pre-scaled ten-byte enemy X table removes arithmetic after the
art placement boundary. The 1,114 B predecessor was the first same-schedule form; the final
smaller candidate is **1,106 complete bytes**.

| Component                          |     Bytes |
| ---------------------------------- | --------: |
| PRG header and BASIC stub          |        14 |
| Required entry and early VIC setup |       371 |
| Room code and procedures           |       442 |
| Enemy patrol and pixel tables      |        20 |
| VIC alignment fill                 |         3 |
| Four 64-byte sprite frames         |       256 |
| **Complete PRG**                   | **1,106** |

- Source SHA-256: `600121d68ab585ad8ba852fa4476f5ef6ccb441a362fafce71252f4ac2238998`.
- PRG SHA-256: `4e364c74fee291269a61e569e0161a713160c23c1a0f3e07b8791e3633212fe5`.
- One contiguous load at `$0801`; art at `$0B00–$0BFF` in VIC bank 0, selectors `$2C–$2F`.
  The loaded image is 1,104 B. Trailing private RAM is 59 B including 58 startup snapshots.
  Resident contiguous RAM is 1,163 B, plus nine borrowed ZP bytes. Four are scratch pointers
  during drawing and five hold gameplay state. Foreground stack use peaks at two bytes above
  SYS entry; external aggregate bounds are not claimed.

### Matched native play and AR-7

Pinned serial VICE launched both PRGs from BASIC `SYS` at absolute clock **2,970,597**,
line 40/cycle 21, using direct autostart injection to remove unequal virtual transfer time.
The existing binary monitor injected the same active-low values before the corresponding
room sample, while the native monitor traced before SYS. The whole-program loader control
is the separate five-case replay above. All four paired paths matched exact ordered
application address/value effects, with sprite pointers normalized to their selected
64-byte art blocks. Each calibrated skipped frame had an already-active poll, an IRQ bracket
with stock `$FF48 → $EA31 → $EA86`, and the same foreground poll afterward. The native
execution trace starts at the first ROM instruction; the CPU's seven-cycle hardware entry
is a lower bound before that point, not an elapsed-time guess. Partial spans, late waits
and contradictory accepting reads were tested as negatives.

| Matched input path            | Updates per artifact | Effects per artifact | Attributed missed frames (public / expert) | `$DC00` to last pointer, public / expert |
| ----------------------------- | -------------------: | -------------------: | ------------------------------------------ | ---------------------------------------- |
| Win and terminal              |                   28 |                2,369 | 160, 226 / 160, 226                        | 585–936 / 182–223 clocks                 |
| Enemy collision               |                   17 |                2,255 | 160, 226 / 160                             | 711–931 / 203–211 clocks                 |
| Gate without token, then left |                   30 |                2,385 | 160, 226 / 160, 226                        | 601–931 / 179–215 clocks                 |
| Hold, release and press fire  |                   12 |                2,205 | 160 / 160                                  | 584–803 / 174–211 clocks                 |

SYS to the initial last pointer store: 131,704 / 28,575 clocks. The 8,000 compared startup
clear stores across the four paired paths were in exact address and value order per artifact.
Each `$DC00` timestamp follows the fourth accepting read in its physical frame. Only proven
firmware-covered misses account for five-frame intervals; a candidate's slower foreground
path cannot use this exception. The 28-update win trace includes six stock IRQ observations
after the green border with no further room sample or publication. These measurements do
not provide a global stack bound, exact worst-case paths, physical hardware timing, or
equivalence for short wall-clock input pulses between paired sample boundaries.

The win trace additionally calibrated the sampling boundary on the exact final artifacts.
All 28 `LDA $DC00` and all 29 `STA $07F9` clock stamps matched the next opcode boundary
in each artifact. Both are absolute NMOS four-cycle instructions whose effective bus
access is the final cycle. The first update's load/store stamps were
3,200,122 / 3,200,834 (public) and 3,062,504 / 3,062,708 (expert).

### Matched entry and retained NMI

The final ACME image retained the public prefix's 134 instructions and all non-snapshot
operands through the last startup VIC write. The `size` snapshot range is `$114F–$1188`;
the expert snapshot range is `$0C51–$0C8A`. Paired VICE at that same SYS clock seeded distinct
incoming registers, status, borrowed ZP, sprite pointers and device values. A first trial left
the pointer table unseeded and exposed an initial **`$07FE` difference** from autoload history;
it was rejected as a mismatched initial state before running the saved-value comparison.
Matching the pointer inputs made the whole capture ledger comparable.

All **122** application entry events matched by address, value and elapsed clock, with the
58 private snapshot destinations mapped by the independently reconciled capture pairs.
This passed with stock firmware and a separate retained-NMI perturbation. In both images
the room read `$DD02=$A7` at +456 clocks and in the stock control wrote `$A4` at +466.
The diagnostic retained handler acknowledged `$81` at +487, wrote `$87` at +497, and
returned with the interrupted A/X/Y/status restored. Both room images wrote the original
captured value masked to `$A4` at +517. Reloading after the perturbation would use `$87`
and write `$84`. The diagnostic did not change either measured PRG.
Both handler entries sampled A/X/Y/S=`A4/2F/37/F3` with I set and D clear; the
resuming foreground store sampled `A4/2F/37/F6` with I and D clear and N preserved.

The final reference suite passed **7/7** scoped cases in serial VICE, including
the `$FF → $FE → $FC` initial-publication control and the bounded post-win terminal probe.
Combined with the four paired native paths, this is **VICE-verified / hardware-unverified**
for the selected profile and seeded states. It is not a finite retained-NMI completion
or stack bound.

### Raw evidence identities

The [native evidence archive](phase-1-native-evidence.tar.zst) retains the original logs
and the final ACME report and symbols. Its SHA-256 is
`1f8cbc8b408f4fb26a14c61ef214cecccf8358e865f6040140d6ec99caf32a6e`.
Use `tar --zstd -tf phase-1-native-evidence.tar.zst` to list members and
`tar --zstd -xOf phase-1-native-evidence.tar.zst <member>` to read one. The member
names start with `baseline-` or `expert-`: gameplay uses
`{win,collision,noToken,hold}.native.log` and seeded entry uses `{stock,late}.entry.log`.
Each hash identifies a single bounded run.

| Trace              | Public SHA-256                                                     | Expert SHA-256                                                     |
| ------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Win                | `121e26d7a1df30c171d20bd521e7b6ed346b5f3720bb9c9b3af1b4183f6f4dce` | `5af8879169075586ce8cb7cb1da8fb4eaebad2a1a786552c74a2a35f2fa5d6f5` |
| Collision          | `ec7a81879edbb8f7f6554ed305b9545b78320d25dddbb2cbc98cdf7d7f7a57a6` | `ab10f1cd72e79840920135fe85da8583982b491d55e416899c06ab82b1b4d769` |
| Gate without token | `7cd0d2f1f7e646cbaaf599eaa65cdd9fa99c8904f2a8d4c08592dd4dd8c67713` | `d44b8a0dbc96a5ef9c65a0fca96fd11890c0bc936d62fca347164ef554d15e25` |
| Fire hold          | `096f6b0577cab92a6f85b1056678a07e61474d72892af9357802d932ae918095` | `269c11b3aa33df297184670eb30b9d3fa654d36b0107999917ba4369f0dbc5a7` |
| Seeded stock entry | `acf6a35d556a689730be119b943c101013f37670f110fcd5b0885bee1db20780` | `d330b1e2d39945a803c3fa868e662eacad0588596b1abb33ab524eadcde2e5f5` |
| Seeded NMI entry   | `b6a3a9fd13d59080ba2d077ce797edaf68d4c830e42b288aceb0e79b79c3fbcb` | `fc4288441e2e05ab145b990e4258d129ed677e17510e58a80e6f11fe9c9ac8ea` |

| ACME member     | SHA-256                                                            |
| --------------- | ------------------------------------------------------------------ |
| `expert.report` | `e34fc1a775af025953605cf66e1bd86d698504b5241e2e185f6af443d604869c` |
| `expert.sym`    | `d0cea2c0196f44ac7441c14cd844d155c985bb9bd5026046226701a48645c7f1` |

### Isolated whole-PRG assertion

The independent author's exact [ST-10 source](ledge-room-size-parity.spec.test.ts.txt)
was copied unchanged to `test/measurements/ledge-room-size-parity.spec.test.ts` in a disposable
proof tree. Source SHA-256 is `a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`.
The proof tree used the current tracked `vitest.integration.config.ts`, its named helpers,
the exact tracked source/manifest and ACME fixture, and the unchanged compiler build.

```sh
yarn vitest run --config vitest.integration.config.ts test/measurements/ledge-room-size-parity.spec.test.ts
```

Result: **one expected RED**, `expected 2375 to be less than or equal to 1106`. Both public
and ACME builds and all digest/header checks passed; the only failure was the complete-file
comparison. This is a **1,269 B** gap. Keep this assertion outside ordinary test discovery
until the same file passes unchanged.

## Phase 1 pin

Independent semantic, storage/ABI, platform and machine-output reviews established the bounded
comparison for the final **1,106 B** artifact under expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, and Specification 4.0. The output reviewer
found and the author measured the eight-byte improvement over 1,114 B. The platform recheck
closed both final-hash attribution and bus sampling findings using the attached entry and
win traces. The correctness recheck closed the evidence-custody finding after all 14
archive members were compared byte-for-byte to the originals. The old 769 B twin and the
756 B and 884 B drafts do not qualify.

| Complete PRG accounting      | Public `size` | Pinned expert | Difference |
| ---------------------------- | ------------: | ------------: | ---------: |
| Header and BASIC stub        |            14 |            14 |          0 |
| Executed entry region        |           410 |           371 |         39 |
| Normal restore region        |           326 |             0 |        326 |
| Room code and private tables |         1,140 |           462 |        678 |
| Art                          |           256 |           256 |          0 |
| Loaded fill                  |           229 |             3 |        226 |
| **Complete PRG**             |     **2,375** |     **1,106** |  **1,269** |

These are reconciled layout categories, not individually additive transformation estimates.
The generated entry total includes module initialization; the expert accounting places
its once-only private initialization with the room code. The active application spans and
firmware times are recorded above. The production compiler's entry-to-return cost remains
unknown in every mode; calibrated paths do not change that cost field.
