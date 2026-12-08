# Ledge Room: deliver sprite coordinates directly to the VIC

The public compiler at `66dae1dc` produces **1,461 B**. An independently
assembled replacement for `publishActors` reaches **1,397 B**, leaving
**291 B** over the frozen 1,106 B reference. The smaller image is an
assembly measurement. The compiler still selects the 1,461 B incumbent.

## What buys a complete-file win

| Construction | `publishActors` body | Complete PRG | Art base / loaded fill |
|---|---:|---:|---|
| Current compiler | 143 B | 1,461 B | `$0C40` / 2 B |
| Capture all coordinate inputs before the first VIC write, in source order | 84 B | 1,461 B | `$0C40` / 61 B |
| Read stable ordinary RAM at delivery, keep art at its current address | 79 B | 1,461 B | `$0C40` / 66 B |
| Read stable ordinary RAM at delivery, pack art one block earlier | 79 B | 1,397 B | `$0C00` / 2 B |
| Also assume animation phase is 0 or 1 | 78 B | 1,397 B | `$0C00` / 3 B |
| **Capture the enemy column before any VIC write; clear carry in the high-bit update** | **79 B** | **1,397 B** | `$0C00` / 2 B |
| Clear carry in the high-bit update, with a late enemy read | 78 B | 1,397 B | `$0C00` / 3 B |
| Original coordinate read order with a hardware-stack spill | 81 B | 1,397 B | `$0C00` / 0 B |
| Frozen expert, which receives the player column in X and patrol phase in Y | 64 B | 1,106 B | `$0B00` |

ACME 0.97 rejected the 84 B routine at `$0C00` because the prefix overlaps
the art. As placed, the prefix needs **62 B** of reduction and that
routine saves 59 B. The selected measurement keeps the enemy read before
both VIC transactions, uses no table, stack slot, or new RAM home, and
clears the alignment with two bytes to spare. The exact-order stack probe
shows the cost of achieving the same size with an additional pushed
value; it would need a new stack obligation for the same PRG. The loaded end
moves from `$0DB4` to `$0D74`; the 116 B frame-update suffix starts at
`$0D00`. The probe leaves all globals and SFA homes at their incumbent
addresses, which isolates the code and asset change from allocation.
The four intact 64-byte frames stay in VIC bank 0, below character ROM.

The two matched consumers are the existing fixed sprite-position calls
for slots 0 and 1. Both start from an ordinary byte column in memory and
compute `(24 + 8 * column) & $1FF`. The original projection saves a
two-byte result, then reloads its low byte and materializes its high bit
through another scratch home. In the probe, `CLC; ADC #3; ASL; ASL; ASL`
supplies the low byte in A and bit 8 in carry. The first update inserts
carry with `ADC #0` after clearing bit 0. After the second update
clears bit 1, carry clear skips an `ADC #1`, and carry set makes it add
exactly two. The masked value is at most 253, so this also guarantees
clear carry on both paths for the pointer arithmetic. Y holds the
byte-scaled player height. X captures the enemy column after the
player shift without changing carry, and `STY` leaves carry alone
as it writes the player's Y. Each publication still
writes X, writes Y, reads `$D010` once and writes it once. The two
screen-pointer writes follow in order. Their arithmetic does not require
a phase range and it uses the relocated symbolic sprite block.

The 143 B body costs 199 nominal CPU clocks through `RTS`; the 79 B
body costs 111 clocks with enemy high X clear or 112 with it set.
These counts exclude the identical `JSR`, VIC bus stalls and IRQ/NMI
time. The 64 B expert body costs 89 nominal clocks on its own input
contract and uses a separate 10 B pixel table. It also exploits the
patrol range to clear enemy high X without testing it. That is a
whole-program reference, not a local ratio against a routine that
accepts all byte column values and ordinary-memory inputs.

## Evidence from the exact images

| Image or trace | SHA-256 |
|---|---|
| Incumbent PRG | `2f6cd0f4951c06ab25233d1843c7262a27c2629f38563135976b0b0b7abeec69` |
| Original late-read 1,397 B probe | `0e330c6c9a8032dc211c802210f7654c128630fd85b1aee1a9f866c730ec8150` |
| Recommended early-capture 1,397 B probe | `a862683a34b9ba8c4de525ca5fadfef36f6238d2d2119bf73f27ccc95d928bc7` |
| Qualified expert PRG | `4e364c74fee291269a61e569e0161a713160c23c1a0f3e07b8791e3633212fe5` |
| Incumbent stock trace | `e87e5de96e54ebc350138fb9a58d17954e7a455fd268bcc83979be3ff412ed66` |
| Original late-read probe stock trace | `b552cd3a6bd4eb2f0917cd7bb966e91509ebaa37033bbb2d14262ea3adee893c` |
| Early-capture probe stock trace | `a24baf63060e940672ad75527696b257be0f03fbe1a4e57b849c0093a3be0639` |
| Incumbent latch-444 trace | `8a7004239ce3ea1a948f7ada210f982bf4949dc15faae823663af9878b96278b` |
| Original late-read probe latch-444 trace | `0d5670557ac869f92ac7d8bc1d9d5d7bf0ebe20cd9763b894915cf6913cd9268` |
| Early-capture probe latch-444 trace | `cafe341cbe2a42178a325edc242861a4458318f83fb79dd8023512aa2087e5ca` |
| Early-capture probe row-bus trace | `2c7884ffbfc1eab9c985855996bf5a52dbaf08cdf090e5aae7e7db2ae7047e87` |

- The incumbent and both probed schedules passed the fixed 28-update
  win, including the token, SID, exact frame data and four actual wait
  checkpoints per update.
- The directed pair seeded sibling `$D010` bits and tested both sprite
  slots with columns 28/29, 60/61 and 253/255, both animation frames and
  a wrapping Y value. All ten ordered VIC and pointer events and the
  independently calculated results matched in each image.
- Independent arithmetic enumeration covered all 256 column values
  per slot, all shared-register bytes and both ninth bits, and both
  art bases with all 256 animation bytes. This establishes arithmetic
  identity, not asset validity outside the two actual frames.
- Stock and latch-444 matched 122 timed captures, nine initializer
  stores, and 2,164 ordered application effects including 45 row stores.
  The two row loops' machine bytes are identical. With dummy accesses
  enabled, both images produced the same 45 read/store pairs. Sprite
  pointers were compared by the exact frame bytes they select.
  Eight groups of four accepted waits matched. The sole missed physical
  frame, 160, had the same active poll immediately before and after the
  one stock KERNAL IRQ spanning the entire line-251 read window.
- The target is PAL `c64-pal-prg-kernal-6581`: NMOS 6510, VIC-II 6569,
  SID 6581, CIA model 0, KERNAL 901227-03 and cooperative bank 0. The
  probe inherits the incumbent's BASIC SYS entry, loader, startup and
  interrupt routes; it installs no handler. VICE 3.10 `x64sc` verified
  these cases. Physical hardware and whole-program timing remain
  unverified. The winning journey's coarse raster spans did not improve
  on every update: the early-capture probe's largest observed span
  was 11 lines versus nine for the incumbent.

## Compiler proof and oracle decision

The independent design challenger proposed retaining the enemy read
ahead of either VIC write. The refined result swaps only the feet and
player-column RAM loads, and reuses the animation byte across a pointer
write. Correct source lowering must prove that those bytes are
insensitive to the moved work, including animation aliasing to the
pointer write and reachable asynchronous writes. The source rule still
evaluates left before right where that order is observable.
A C or LLVM-MOS optimizer may similarly move
ordinary loads only when it can discharge intervening alias and
volatile effects; Blend65 uses its own checked effects and layout.

Prefer the existing sprite-coordinate projection, fixed-slot lowering,
and final effect and layout checks. Prove the exact admitted RAM
bindings, unobservable removed stores, carry and X/Y lifetimes, retained
device transactions and visible art in both layouts. The current public
winner clobbers neither X nor Y in this routine. The replacement needs
a clobber proof at its callers; differing carry/overflow on an unrestricted
animation byte is another reason to check machine-state observers.
Intentionally unsafe or unproved variants keep the independent
incumbent. No new representation or general scheduling pass is needed
to justify the measured opportunity.

The existing cost-reversal test pins the 1,461 B public bytes and exact
candidate identity. The next publication requires a new exact oracle
decision: append one independently assembled contender in
`packages/compiler/test-support/sprite-suffix-cost-fixture.ts`, then
change only the public-winner assertions and entrant list in
`test/rd05/vic-sprite-cost-reversal.impl.test.ts`. Require the actual new
bytes and candidate ID and a strict complete-file win over 1,461 B.
Keep all six existing contenders, their feasibility and costs, every
reversal assertion, and frozen ST-10.

A second exact decision concerns only the two Room-coordinate shape
cases in `test/rd05/sprite-coordinate-demand.spec.test.ts`. Retarget
their original assertions to the separately closed 1,461 B saved-guard
incumbent, with the same coordinate windows, read order, stores and
high-byte projection checks. The measured winner swaps the two ordinary
RAM reads and uses `STY` for player height, so those original assertions
cannot describe it. Keep the public Room pointer and complete cost
checks, isolated volatile-order checks, and native status tests on their
current paths. Add independent public success and refusal tests
separately. All seven existing coordinate-demand cases passed on the
unmodified compiler. No existing oracle was changed in this measurement.

Authority: frozen Specification 4.0, Expert 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, *VIC-II sprites*,
*Addition and subtraction* and *Equivalent-Work Accounting*; source
keys `VIC-BAUER-2024`, `MOS-PGM-1976`, `CBM-C64-KERNAL-03`,
`ACME-097-R266` and `VICE-310-SOURCE`.
