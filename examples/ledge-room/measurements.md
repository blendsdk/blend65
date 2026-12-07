# Ledge Room: first comparison

Compiler baseline `fad2b9a4848d7054ddb58d69afd729f7c0be06a8`. Public builds use
ACME 0.97 and the `c64-pal-prg-kernal-6581` profile: NTSC timings are outside
the measurement. Replay uses pinned VICE 3.10 `x64sc`, PAL VIC-II 6569,
SID 6581, and the stock KERNAL IRQ. Both programs use VIC bank 0, with I/O
and KERNAL visible during play. They start from PRG and neither loads more
data nor installs an IRQ or NMI. See the [replay command](README.md).

All five artifacts passed the fixed 28-update win trace. The replay checked
the initial VIC bank, display mode, sprite enable and colors, ground and
ledge tiles, four completed raster waits per update, sampled sprite positions
and selected art bytes, token removal, the `$11` and `$10` SID gate stores
on their respective updates, and the green win state.
The assembly twin came from the same behavior contract, independently of
the compiler's emitted instructions. This is a bounded comparison:
`VICE-verified / hardware-unverified`.

| Variant | PRG bytes | Payload without padding or sprite data | Padding | Zero-page bytes | Raster-line distance, observed range |
|---|---:|---:|---:|---:|---:|
| Blend65 `none` | 6,401 | 2,047 | 4,096 | 2 | 12–18 |
| Blend65 `balanced`, `speed`, `size` | 6,401 | 1,960 | 4,183 | 10 | 11–16 |
| Independent ACME assembly | 769 | 500 | 11 | 5 | 2–5 |

All artifacts contain the same 256 sprite bytes. The PRG includes its
two-byte load address. The remaining payload includes code, the BASIC
stub, and non-sprite tables or initialized data. Blend65 reports 6 bytes
of bounded hardware stack in each mode; the expert code has no application
calls or pushes. Stock interrupt stack and aggregate NMI bounds are outside
those figures. This does not measure disk or initialization time.

The timing window starts immediately before the joystick sample and ends at
the write of the second sprite pointer, before the win check on either side.
The two observations yield a line distance modulo 312. It reflects VIC-II bus
steals and any stock IRQ in the window, so identical artifacts can show
different spans. It does not distinguish an additional full frame. An
unwrapped time or cycle trace, a whole-frame budget, alternate playthroughs
such as collision and a locked gate, and physical timing all remain open.

## Gaps to reproduce in smaller programs

1. **Placement dominates the package.** The optimized output removes 87 bytes
   of non-sprite, non-padding payload, but the padding grows by the same
   amount, so the file does not shrink. All three optimized modes emit the
   same PRG. Isolate the sprite placement decision and test whether the
   block can occupy a lower VIC-visible window while some CPU code remains
   above it. This is a packing question, not a reason to copy sprite data
   at runtime.
2. **The hot path still costs markedly more than the expert.** The expert
   holds the player's low pixel coordinate in Y across updates and uses a
   short table for the patrol position and animation phase. The Blend65
   source uses ordinary tile coordinates and typed sprite operations. Compare
   those representations independently; separate avoidable compiler work
   (temporary homes, helper calls and address arithmetic) from the expert's
   game-specific algorithm choices before assigning optimization debt.
3. **Screen setup is a second concrete probe.** The clear loop in Blend65
   expresses ordinary computed writes across screen and Color RAM. The twin
   uses a byte index over four strips. Compare final device state, old values
   seen during visible drawing, setup time, and artifact cost before treating
   the different write order as interchangeable. See [#140](https://github.com/blendsdk/blend65/issues/140)
   for the existing indexed-write debt.

| Artifact | SHA-256 |
|---|---|
| Blend65 `none` | `99e88b3c5c714ee809a09f2ba89396a2e36f8d4a40dd8926a704be78f18d2ecf` |
| Blend65 `balanced`, `speed`, `size` | `b7e8ef12eed3e0eb1b4f710b2a61853c10abb9d5db85bb0d7cba2640d6a773f6` |
| Independent ACME assembly | `35f0aed0e36420137e407d68ddd501895fd81b34359a7a6085df0c33708e86ed` |

Hardware and comparison guidance: [Blend65 expert 2.0.4](../../.agents/skills/blend65-domain-expert/qualification/release.md)
at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, especially
[the frame budget](../../.agents/skills/blend65-domain-expert/references/c64-game-engineering.md#budget-ledger)
(`VIC-BAUER-2024`, `NINE-AKESSON`) and
[evidence boundaries](../../.agents/skills/blend65-domain-expert/references/evidence-parity-and-recovery.md#evidence-ladder)
(`VICE-310-MANUAL` and the ACME tool authority).

## Two bounded compiler repairs

The [ordinary source](src/room.blend) and [assembly twin](twin.asm) are unchanged.
A disposable build with an explicit low sprite address first proved that the
compiler could place code around the sheet. The automatic repair keeps this a
preference: it tries one aligned slot below the VIC character-ROM window if
ordinary cooperative PRG layout places an automatic immutable sprite sheet at
the other end of a large gap. Draft and final allocation use the same slot.
Any rejected preferred layout leaves the ordinary placement available.

The optimized sprite position operation now writes directly to a known sprite
slot even with live coordinates. It updates just that sprite's ninth X bit in
one `$D010` read and one write; it does not allocate the generic mask tables
for this operation. It preserves the original clear carry. The computed-slot
path and direct-mode sprite lowering retain their previous form.

| Metric | Optimized before | Optimized after | Expert assembly |
|---|---:|---:|---:|
| Complete PRG | 6,401 | 2,375 | 769 |
| Padding | 4,183 | 229 | 11 |
| Payload without padding or sprite data | 1,960 | 1,888 | 500 |
| Raster-line distance, observed range | 11–16 | 9–15 | 2–5 |

All three optimized modes emitted the same PRG
(`f9da076f18d0a81951cb205d35fe9a5ebd4732bd45ee75ff983fb0db3622f2d1`).
Direct mode with the placement fix also passed, at 2,335 bytes
(`c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327`).
The placement repair removed the large gap; it does not make `size` beat
`none` on this layout. Neither result reaches expert parity. The fixed-slot
lowering still uses one temporary for a live ninth bit; a carry branch can
avoid it while keeping the register effects. The measured raster ranges are
still modulo 312.

Verification stayed targeted. The public packing check reproduces the gap and
checks that an explicit sprite address still wins. The closure check rejects a
valid-looking packed layout through its observer callback and requires the
ordinary layout to survive. The fixed-slot replay checks position bytes and
both ninth-bit outcomes for slots 0, 1, and 7, preserving the other bits in the
shared register.
The existing M1 placement oracle and the Ledge Room gameplay replay remain
unchanged.
