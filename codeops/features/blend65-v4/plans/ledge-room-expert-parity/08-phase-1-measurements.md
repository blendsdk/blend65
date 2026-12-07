# Phase 1: Ledge Room reference evidence

> **Status**: Baseline reproduced; independent expert ceiling not established.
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

**Current baseline:** the best validated public `size` artifact is **2,375 B**. The qualification
gap is **unknown** because neither draft establishes a ceiling. The candidate still needs
qualified startup, effects and timing. There is no Phase 1 pin or ST-10 parity result.
