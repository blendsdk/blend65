# Register-held frame state: compiler checkpoint

The unchanged public Ledge Room `size` build is **1,345 B**, down **26 B** from
the 1,371 B `b5667c10` incumbent. The independently qualified expert PRG is
**1,106 B**. T-304 stays at **36/37**; the frozen ST-10 fails only at
`1345 <= 1106`. DEF-21 remains open at **239 B**.

## Why 26 bytes count

In source function order the ordinary layout put the 64-byte-aligned sprite
sheet at `$0C80` after 38 fill bytes. Any 26 B removed before the sheet moves
it to `$0C40`. The incumbent's tighter swapped layout had no fill, so savings
there would only have become fill. The new recipe saves 31 instruction bytes;
5 bytes of fill remain before `$0C40`.

| Construction | Ordinary PRG / fill | Earlier sheet PRG / fill |
|---|---:|---:|
| Compact prefix, source order | 1,409 B / 38 B | 1,393 B / 22 B |
| Compact prefix, frame and actor swapped (incumbent) | 1,409 B / 38 B | 1,371 B / 0 B |
| **Register-held frame state, source order** | **1,345 B / 5 B** | not offered |

A hand-edited assembly probe of the same five changes measured 1,345 B /
5 B fill and passed the 28-update win in VICE before compiler work began.

## Selected artifact

The selected recipe ends in `:byte-unit-updates:frame-register-state`.
Independent ACME 0.97 assembly reproduces the public image, SHA-256
`57ad3ee97c6a99895494662122162e7d5a58154183477738980a0a95022932be`.

| Linked extent | Range |
|---|---|
| `main` | `$09A7–$09DB` |
| `floorAt` | `$09DC–$09F1` |
| `drawRoom` | `$09F2–$0A88` |
| `movePlayer` | `$0A89–$0B28` |
| `moveEnemy` | `$0B29–$0B6C` |
| Actor publication, 90 B | `$0B6D–$0BC6` |
| Frame update, 112 B | `$0BC7–$0C36` |
| Terminal loop | `$0C37–$0C3A` |
| Fill | `$0C3B–$0C3F` |
| Unchanged sprite sheet, 256 B | `$0C40–$0D3F` |

| Change | Bytes | Proof |
|---|---:|---|
| Wait counter in Y: `LDY #4` … `DEY; BNE`; the first test of the constant 4 is skipped | 47→32 | The private counter has exactly four references. The poll blocks neither read nor write Y and make no call. Differences at the body and exit die before use. |
| `supported` built in Y across the `floorAt` call, stored by `STY` | 8→5 | The whole callee graph leaves Y alone. No block in the lifetime has an outside entry. |
| `fire` built in Y, read by `TYA` and `STY previousFire` | 23→15 | Same lifetime proof. The Y difference after the last use is followed call-site-precisely through `floorAt`, then by the interprocedural walk. |
| `floorAt` ledge return reuses A=17 | −2 | The only incoming edge is `LDA #$11; CMP $03; BCS`. N/Z differences die in both callers. |
| Jump-step tail returns directly | −2 | Kept only where the real block placer reports fewer bytes. The fall path still falls into the shared `RTS`. |
| Unreachable `RTS` after the endless `finishRoom` loop | −1 | No reachable predecessor. |

The sheet now starts in block `$31`, so the actor tail stores `$31/$32` and
`$33/$34`. It still reads `animationFrame` once per pointer. The `remaining`
and `fire` homes remain reserved; the debug sidecar reports both as
`notMaterialized`. `supported` is reported as unavailable before its `STY`
and available afterwards.

| Public mode | Complete PRG | ZP / resident RAM / stack / scratch |
|---|---:|---|
| `size`, register-held frame state | 1,345 B | 10 / 1,424 / 6 / 0 B |
| `size`, `b5667c10` incumbent | 1,371 B | 10 / 1,450 / 6 / 0 B |
| `balanced` and `speed`, unchanged | 1,589 B | 10 / 1,670 / 6 / 0 B |
| `none`, unchanged | 2,335 B | 2 / 2,424 / 6 / 0 B |

Resident RAM falls by exactly the 26 PRG bytes. No zero-page, stack or
scratch byte is added; the two reserved homes keep zero page at 10 B.

## Exact runtime

Serial stock and latch-444 VICE traces of the exact incumbent and winner
match **122 clock-exact startup captures, nine initializer stores, 2,164
ordered device effects, and eight groups of four accepted line-251 waits**,
with the joystick read in the fourth accepted frame. **229 game-RAM loads and
stores are identical in order and value**, so every source RAM access keeps
its order and count. In both runs one traced stock IRQ covers the missed
physical frame 160, with the same poll active on both sides (AR-7). Separate
dummy-access runs confirm **45 read/store pairs** and X exits **40/16**.

| Trace | Incumbent SHA-256 | Winner SHA-256 |
|---|---|---|
| Stock | `735253b911855d34022250862f9a2704736867c6a6d91497c870626a4dc8fa84` | `3bdc30c29e17fcdf7e353c9eeaf2b31c6e29f573225a12806637d425586ce9d7` |
| Latch 444 | `53587fa92d24e104ffbf0c1c930ee9dcd4efc2448a18d86fc022952169ff0a44` | `14b8b66bdb3a1a027bcb32df8e46f34cc669e3df47293a799fd23cbb14fd118f` |
| Row bus | `f8978d8a3f8a2ff3befce2a6a34f8bf3731a3689542cd4fb1992a118c29d9b9d` | `fe0c9eb42657bf78e4c0ca595c795963c3f1e205cbf4060f25502d8a59a20ccd` |

The frame-160 stock IRQ spans clocks 3,160,728–3,160,889 (incumbent) and
3,160,725–3,160,886 (winner) without the latch, and 3,160,724–3,160,885 and
3,160,725–3,160,886 with it. The 256 sheet bytes at winner `$0C40–$0D3F`
equal the incumbent's `$0C00–$0CFF` (SHA-256
`4575cecfb09c6b75bc507d372ac1395ce6b84df34dcd9159957a3a45f68e401f`), and the
loaded image ends exactly at `$0D3F`.

Directed controls pass on both images. Seventeen right inputs end in the
ordered collision writes, then publication. A `$80` jump count gives
**4/19/127**. Support comes from before a leftward move. The fall test uses
the value captured before a monitor write. Held fire does not jump again.

**VICE-verified / hardware-unverified.** Y-held values rely on the ordinary
interrupt contract that a handler restores the registers it changes; the
stock IRQ and the retained latch-444 NMI both do. Physical timing,
unrestricted external interrupt completion and aggregate stack bounds remain
unknown. `none`, `balanced`, `speed` and the historical twin keep their exact
prior bytes. Spec 4.0, example source and manifest, and ST-10 stay frozen.

## Verification and approvals

- **AR-P3 (exact oracle authority), approved:** On 2026-12-09 the user replied
  "proceed" to appending one independently qualified successor to the
  [cost fixture](../../../../../packages/compiler/test-support/sprite-suffix-cost-fixture.ts),
  retaining all nine existing contenders, and updating only the public-winner
  pins in the [cost reversal](../../../../../test/rd05/vic-sprite-cost-reversal.impl.test.ts)
  and [actor wrap](../../../../../test/rd06/actor-publication-wrap-vice.impl.test.ts)
  tests. The 1,371 B entrant stays pinned at its exact length and the winner
  must be strictly smaller. This approval has been used.
- **Disclosed implementation-test edit:** the selected-recipe precondition in
  [`frame-delivery-evidence.impl.test.ts`](../../../../../test/rd06/frame-delivery-evidence.impl.test.ts),
  written in the previous checkpoint, now accepts either frame recipe. Its
  debug assertion is unchanged.
- The independent public witness
  [`frame-registers-size.spec.test.ts`](../../../../../test/rd06/frame-registers-size.spec.test.ts)
  failed first only at `1371 < 1371` and now passes.

The independent SFA/ABI audit found that the call-state summary names only
the stack pointer, so a reload after `JSR` could have trusted a stale A
(SF-001, critical, not present in the selected image). The reload rule now
refuses any call or control instruction after the producing load; its exact
regression fails without the guard. The Y-difference walk also refuses raw
control instructions (SF-002). The public image stayed byte-identical.

**Task verify:** `yarn build`, `yarn typecheck`, targeted Prettier; 103
compiler cases, then 106 on the final tree, including carry, re-entry,
shared-callee, return and reload controls; 44 integration cases in one
parallel run on the final tree; 41 serial VICE cases plus a final-tree serial
subset; a post-commit sweep of every remaining Room consumer (6 compiler,
32 integration and 32 serial VICE cases); six exact trace runs; eight directed controls; frozen ST-10 in
isolation. A declined control whose loop body reads the counter still
publishes without the recipe. The cost-reversal case took 54.4 s against its
60 s limit in the final parallel run (29.6 s alone); an earlier, busier
parallel run timed out. Its timeout is oracle-owned and unchanged.

The independent correctness review closed RV-001 (the same reload defect),
RV-003 to RV-007 (re-entry guard, recursion guard, matcher preconditions,
one shared immediate helper, documentation) and RV-002 after the green
parallel run. RV-008, running return tightening and reload removal for every
program rather than only this recipe, is
[blend65#246](https://github.com/blendsdk/blend65/issues/246). The platform
audit had no findings; the sheet bytes and incumbent traces it asked for are
recorded above. The SFA/ABI audit closed SF-001 and SF-002. The emitted-code
audit found no defect in this change: code falls from 691 to 660 B and every
path is equal or faster in instruction count. Its remaining gaps predate the
change and are tracked: choosing the bodies before the sheet by subset sum
would reach **1,340 B** now and let later savings count
([blend65#247](https://github.com/blendsdk/blend65/issues/247)); the call
sites, `floorAt`, terminal tail and wait loop still trail the expert form
([blend65#248](https://github.com/blendsdk/blend65/issues/248)). Reloading
`feet` after the call would change the source RAM access order that this
qualification preserves, so it needs its own decision.

Authority: Spec 4.0 chapters 04, 06 and 15; Expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`; MOS-PGM-1976 and
CBM-C64-KERNAL-03. PAL 6510/6569/6581, CIA model 0, stock KERNAL 901227-03,
ACME 0.97 and VICE 3.10.
