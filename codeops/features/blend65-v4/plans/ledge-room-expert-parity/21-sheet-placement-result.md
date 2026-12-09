# Earlier sprite sheet: compiler checkpoint

The unchanged public Ledge Room `size` build is **1,333 B**, down **12 B** from
the 1,345 B `331f5ae0` incumbent. The independently qualified expert PRG is
**1,106 B**. T-304 stays at **36/37**; the frozen ST-10 fails only at
`1333 <= 1106`. DEF-21 remains open at **227 B**.

## Why 7 bytes buy 12

The existing suffix reservation moves the 64-byte-aligned sheet ahead of the
last movable body when the aligned slot costs less than the current fill. In
the incumbent, `playFrame` started at `$0BC7`; aligning it to `$0C00` would
cost 57 B against 5 B of fill, so the sheet stayed at `$0C40`. Seven bytes
saved ahead of `playFrame` put it at `$0BC0`. The sheet then takes
`$0BC0–$0CBF`, and `playFrame` and `finishRoom` follow it without fill. The 7
instruction bytes and the 5 fill bytes both disappear.

| Construction | Ordinary PRG / fill | Earlier sheet PRG / fill |
|---|---:|---:|
| Register-held frame state (incumbent) | 1,345 B / 5 B | not offered |
| **Register-held state, tight bodies** | 1,345 B / 12 B | **1,333 B / 0 B** |

A hand-edited assembly probe of the same changes measured 1,333 B / 0 B fill
and passed the 28-update win in VICE before compiler work began. The compiler
image equals that probe except for 128 operand bytes: globals, startup state
and overlay temporaries now start 12 B lower, right after the shorter image.

## Changes

| Change | Bytes | Proof |
|---|---:|---|
| Drop `cell = 0` from its private home before the screen clear | −6 | The pointer clear never reads the counter home, and no instruction anywhere names it. The slot stays reserved; debug already reports `cell` as `notMaterialized`. |
| `floorAt` ground return falls into the shared `RTS` | −1 | Both paths execute the same RTS. Kept only because the real block placer reports one byte fewer. |

The effects observer still requires every other screen clear to write its
counter reset. It exempts a reset only when its fill is paged, the counter has
no access outside the loop, the function reports the home unmaterialized and
no instruction in the final program names it.

## Selected artifact

The selected recipe ends in
`:frame-register-state:tight-bodies:sprite-before-suffix`. Independent ACME
0.97 assembly reproduces the public image, SHA-256
`17f07c15fded04d896828bb0a8dc82e1caf813a17c6b6bc4b9fa677ed2e972e2`.

| Linked extent | Range |
|---|---|
| `main` | `$09A7–$09DB` |
| `floorAt` | `$09DC–$09F0` |
| `drawRoom` | `$09F1–$0A81` |
| `movePlayer` | `$0A82–$0B21` |
| `moveEnemy` | `$0B22–$0B65` |
| Actor publication, 90 B | `$0B66–$0BBF` |
| Unchanged sprite sheet, 256 B | `$0BC0–$0CBF` |
| Frame update, 112 B | `$0CC0–$0D2F` |
| Terminal loop | `$0D30–$0D33` |

| Public mode | Complete PRG | ZP / resident RAM / stack / scratch |
|---|---:|---|
| `size`, earlier sheet | 1,333 B | 10 / 1,412 / 6 / 0 B |
| `size`, `331f5ae0` incumbent | 1,345 B | 10 / 1,424 / 6 / 0 B |
| `balanced` and `speed`, unchanged | 1,589 B | 10 / 1,670 / 6 / 0 B |
| `none`, unchanged | 2,335 B | 2 / 2,424 / 6 / 0 B |

## Exact runtime

Serial VICE 3.10 runs of the exact public image pass **40/40**: the
28-update win in every mode, the equivalent reference, the ordered screen
fill with live word exits **40/16**, both player-guard suites and actor
publication.

A rebuilt ordered-effect trace compares the incumbent and the winner from SYS
through the full win with the stock seed. It records every VIC, SID and CIA2
register, zero page `$00–$0B`, both sprite pointers, the nine globals, the 58
startup-state slots and the overlay temporaries by symbol, plus screen and
Color RAM stores in order. Raster polls and CIA1 are excluded because stock
IRQ timing interleaves with them. The incumbent records **8,433** events and
the winner **8,431**. Without drawRoom's two dropped private stores, the
sequences are identical except where stock IRQ housekeeping of the CPU port
`$01` falls between them. Excluding `$01`, **8,021 events match exactly**,
including 58 startup-state stores, 846 global accesses, 297 device accesses,
2,048 screen and Color RAM stores and all **112 accepted waits**.

The 410-byte entry differs only in **67 absolute operands**, each 12 lower:
58 startup snapshot cells and nine global initializer destinations. Every
instruction keeps its address, width and mode, so capture timing is
unchanged.

The documented retained-NMI seed was replayed on both images from the actual
SYS entry: the same register snapshots, the `$C800` handler through `$0318`,
and CIA2 Timer A one-shot with latch 444. In both, the handler runs once,
records ICR `$81` and writes DDRA `$87`; the application then reads `$87` and
leaves **`$84`**, the reference outcome. The stock controls leave `$A4`. A
capture that moved earlier would leave `$A4` under the seed, as the rejected
Closed candidate did. The CPU register seed was not applied; it changes only
captured values, not timing.

The trace does not compare raw sprite-pointer values: they change from
`$31–$34` to `$2F–$32` with the sheet. The win replay instead checks that each
pointer fetches the expected 64-byte frame.

The status is **VICE-verified / hardware-unverified**.

## Verification and approvals

- **AR-P4 (exact oracle authority), approved:** On 2026-12-09 the user chose
  "Approve all five" for: appending one entrant to the
  [cost fixture](../../../../../packages/compiler/test-support/sprite-suffix-cost-fixture.ts);
  in the [cost reversal test](../../../../../test/rd05/vic-sprite-cost-reversal.impl.test.ts),
  keeping all ten entrants, pinning the 1,345 B register-state entrant as a
  retained incumbent with a strict comparison, updating the public equality and
  selected ID, and raising that test's timeout from 60 s to 120 s (33.9 s alone,
  61 s under the parallel tier); updating only the selected ID in the
  [actor wrap test](../../../../../test/rd06/actor-publication-wrap-vice.impl.test.ts);
  letting the [frame delivery evidence](../../../../../test/rd06/frame-delivery-evidence.impl.test.ts)
  precondition accept the new winner; and updating only the winner pattern in
  the [frame register evidence](../../../../../test/rd06/frame-register-evidence.impl.test.ts).
- **Reviewer read access, approved:** the same day the user approved read-only
  access to the frozen expert skill files for this review round.

An implementation-blind specification witness,
[`sheet-placement-size.spec.test.ts`](../../../../../test/rd06/sheet-placement-size.spec.test.ts)
(SHA-256 `634f3309e106916d5f8a3bd8f40450d2bd9fbd34b720fc24dc5a354fe96c77a5`),
was RED at 1,345 B and 1,424 B resident RAM before the change and passes now.

The independent correctness review found that the first observer proof
scanned bound instructions, whose homes had already become addresses
(RV-001). The proof now reads the symbolic candidate. A regression on a real
bound pointer clear rejects the omission while the symbolic body still names
the home, and fails if the old scan is restored. The SFA/ABI audit found no
issues: the slot stays reserved and storage closure is not reopened. The
platform audit found no issues and refuted a suspected `playFrame` page-cross
cost. One `movePlayer` branch is now one cycle faster. The emitted-code audit
found no regression on any path; this image is **1.205** times the reference.

Its next findings count byte for byte after the sheet: keeping the token value
`1` in X (−2 B) and inlining the terminal loop as `NOP; BNE` on the proved
nonzero flag (−4 B) would give about **1,327 B**. Plain inlining with `JMP`
would grow `main` by one byte and push the sheet back to `$0C00`. Savings
ahead of the sheet, such as the `floorAt` comparison and a repeated `LDA #$A0`
in drawing, now only become fill unless the bodies are packed differently.
