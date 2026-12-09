# Ledge Room application and packing measurement

The public `size` build at `f655ab9f` is **1,397 B**. The unchanged and
independently qualified reference is **1,106 B**. The public gap is **291 B**.
The best assembly probe below is **1,329 B**, leaving **223 B**; it has not
been admitted through compiler lowering or storage closure.

## Complete-file measurements

All probes are disposable changes to the exact public `.asm`. ACME 0.97 with
`--strict-segments -f cbm` reproduced the public artifact and assembled the
alternatives. They keep the old module and private-RAM addresses. A compiler
candidate must reclose these addresses, without assuming that its final
resource costs or PRG digest will be the same as the probe.

| Construction | Complete PRG | Art | Loaded fill | SHA-256 |
|---|---:|---:|---:|---|
| Public incumbent | 1,397 B | `$0C00` | 1 B | `9289f25dfe410990bfa12ed4f02f2e8abbbbab59299d275b73de015a29740894` |
| Joystick handed directly to the existing parameter | 1,393 B | `$0C00` | 1 B | `77dfae0c083be4974dbbc50bb8308ce8b05bd8ee75640a56debed11ace35c00d` |
| Paired floor comparisons and canonical support, same placement | 1,397 B | `$0C00` | 20 B | `7469bed57412a722564a90fc9717b90c22fd7589c75827a38364374562791835` |
| Paired floor comparisons, support and fire in registers, same placement | 1,397 B | `$0C00` | 27 B | `532de20f65232c26b0fb1d2a6ed38c16caafa0edc22ba6019636ef17a249f9d5` |
| Local simplifications and earlier frame function | **1,371 B** | `$0C00` | 0 B | `f4156d0aa477c422016538b935e0d1e931d1df80b164d1a9048bc3d7c9f1bc2d` |
| Paired floor comparisons, fire, sample and earlier frame function | **1,371 B** | `$0C00` | 5 B | `15ec1472f7f664387bb1a30a250efd49457abe7b62de1b992bde210ed4ff95ff` |
| Larger composition with register-held wait | **1,329 B** | `$0BC0` | 1 B | `b289caaa74f2a51ce386567ccaafeca02bfabfea0092b27dabb9f452b14c0e79` |

### Smaller delivery path

The sample-only probe replaces the six-instruction opening of `playFrame`
with `LDY $DC00`, the original `LDA feet; STA previousFeet`, and `STY` at the
original `movePlayer` argument write. The calls and read order stay exact.
The two private staging accesses disappear. The ordinary parameter stays in
its selected SFA home. Verify Y survives the capture window and that no live
A, Y or arithmetic flag from the original argument delivery is consumed
before its replacement is established.

The **1,371 B** local probe uses that same opening. Before the art it removes
seven repeated `LDA #0` instructions from `drawRoom` and changes the following
`LDY #0` to `TAY` from the proved zero (15 B). The zero-valued device and RAM
stores remain in order. It reads `jumpSteps` directly before
the unsigned nonzero branch (2 B). In `moveEnemy`, it reuses A=0 on the
right-turn store and the collision path (4 B): collision writes the start
column from X first, then clears the jump step from A in the original order.
The two patrol reloads are still present. These are local changes with no
new calling convention or storage kind.

The 21 B prefix reduction permits **112 B** of `playFrame` at `$0B8B` and
the terminal routine at `$0BFB`, ending exactly at the unchanged `$0C00`
art alignment. The **90 B** actor routine is the only post-art code, beginning
at `$0D00`. The whole-file win is 25 fewer instruction bytes plus one fewer
fill byte. There is no spare prefix room. A compiler trial needs the actual
closed sizes, protected entry, exact control edges, ordinary placement and
one independently closed alternative function order through the existing
first-fit placer and suffix reservation.

### Larger composition

The floor experiment keeps the separate early support capture and later fall
capture. Each uses X to save its own original `feet` read before the two
original argument reads. Both counted calls still return the same floor
byte (17 or 20) in A. The private callee also executes `CPX #floor` at its
actual return. Its Z answers support equality; its C answers the unsigned
fall comparison. Support stays canonical 0/1 using Y, and the fire path can
reuse Y after committing support. No actor module reads or parameter reads
are removed by this probe.

This comparison contract is stronger than the existing validator's
all-return flag availability. The compiler must prove both exact incoming
captures and every return's relation between A, X, Z and C. Count entry
aliases, reject additional, indirect or interior callers, and preserve the
ordinary call ABI for ineligible shapes. The smaller `1,371 B` local route
does not need this proof. A floor-plus-sample swap without the fire change
was **two prefix bytes too large** to fit at `$0C00`.

The **1,329 B** probe composes the 26 B floor/support/fire changes, the 21 B
local prefix changes, a 17 B smaller four-wait controller, and the 4 B
sample delivery. The earlier alignment keeps the original function order:
the last prefix byte is at `$0BBE`, one fill byte is at `$0BBF`, art moves
to `$0BC0–$0CBF`, and `playFrame` starts at `$0CC0`. The art fits in the same
VIC bank and only the placed sprite block changes in publication. This is
68 fewer instruction bytes with the same loaded fill. It is not approval for
a general call-convention change or a new placement algorithm.

## Independent runtime observations

All five serial VICE cases passed the fixed 28-update win: the public image,
sample-only, both 1,371 B constructions, and the 1,329 B composition. Four
additional cases compared the public and 1,329 B images with the monitor
changing module `feet` only **after** the selected call's capture and argument
staging:

| Selected caller | Stimulus | Observed column / feet / jump steps on both images |
|---|---|---|
| Pre-movement support | Start column 11, feet 17. Left plus fresh fire. On the first `floorAt` entry, write feet 18 while the staged pair remains 11/17. | **10 / 17 / 3** |
| Post-movement fall | Start column 10, feet 17. Move right. On the second `floorAt` entry, write feet 16 while the staged pair is 11/17. | **11 / 16 / 0** |

The early result distinguishes a support reread and checking after movement.
The late result distinguishes computing fall from the modified global instead
of the original captured byte. At both selected calls in the 1,329 B image,
the monitor independently observed X=17 before injecting the write.

For the exact **1,371 B local** and **1,329 B** images, serial neutral stock
and latch-444 traces matched the public incumbent's **122 timed captures,
nine initializer stores, 2,164 ordered device/input effects, and eight groups
of four accepted waits**. The joystick load occurred in the fourth accepted
frame. The same poll was active before and after the sole missed physical
frame 160 in each replay; one traced stock KERNAL IRQ covered the full
line-251 observation window. The latch-444 resident NMI entered at SYS +466;
its DDRA write `$87` at +487, the application's capture `$87` at +505 and
its write `$84` at +515 are unchanged. Separate dummy-access replays matched
all 45 row read/store pairs and X exits 40/16.

| Image | Stock trace SHA-256 | Latch-444 trace SHA-256 | Row-bus trace SHA-256 |
|---|---|---|---|
| 1,371 B local | `61c92202b739061e1c6ad88ebf986596659187f401a3b3cee01eecb8bcb86466` | `e39c9670554017e0fa725c34331dc102ae9e2f94fed121a96ae4ec2e77674263` | `43d544673c589a5cbd2063b48100606ae0035014ded4c35ac61857f63c88b7bb` |
| 1,329 B composition | `c4229661e2462be0a7b8e9381b3dec96c763d02aae8bdb7b84f5096bc1fe96c7` | `69883c05b289d8f9dda0a9109d3d00ff6fcc8770311911c5e103a6ab194b3cf4` | `f9874c860c5c8e7d5576449310ef8896f403bdab877242efc62c16d92ff256d6` |

These are **VICE-verified / hardware-unverified** observations for the named
assembly images. Whole-program timing, unrestricted external completion and
aggregate hardware stack use remain unknown. Compiler admission still needs
exact assembly and replay of the actual selected image, including the live
word-exit and intervening actor-read controls.

## Next compiler checkpoint

The independent challenger recommended starting with the 1,393 B argument
handoff, because it closes without a new function order. It identified
1,371 B as the strongest next gain without private floor flags, and flagged
the zero-byte prefix margin. Qualify the argument handoff first within the
packet, then try the 1,371 B local composition and ordinary order against the
same independently feasible incumbent. Select the strictly smaller complete
file after all proofs; keep the narrow handoff if placement cannot close.
The larger floor/raster construction is a separate proof step.

**Exact existing-oracle approval pending.** In
[`sprite-suffix-cost-fixture.ts`](../../../../../packages/compiler/test-support/sprite-suffix-cost-fixture.ts),
append just the independently closed selected successor. In
[`vic-sprite-cost-reversal.impl.test.ts`](../../../../../test/rd05/vic-sprite-cost-reversal.impl.test.ts),
retain all eight existing entrants and reversals, including the 1,397 B
incumbent; add the strict complete-file comparison and update the public byte
equality and winning candidate ID. In
[`actor-publication-wrap-vice.impl.test.ts`](../../../../../test/rd06/actor-publication-wrap-vice.impl.test.ts),
update only the selected candidate ID: the existing 90 B extent check,
relocated pointer bytes, debug and runtime assertions already follow the
linked actor body. The frozen ST-10, source, manifest, historical twin and
other modes retain their current authority.

Authority: frozen Specification 4.0, Chapters 04, 06 and 15; current qualified
Expert 2.0.4, `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, MOS-PGM-1976 and
CBM-C64-KERNAL-03. PAL 6510/6569/6581, VIC bank 0, CIA model 0, KERNAL
901227-03, ACME 0.97 and VICE 3.10.
