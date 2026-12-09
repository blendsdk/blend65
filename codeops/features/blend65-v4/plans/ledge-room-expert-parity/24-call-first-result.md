# S2: call-first comparisons

The unchanged public Ledge Room `size` build is **1,297 B**, down **17 B**
from the 1,314 B `3deda89b` incumbent. The independently qualified expert PRG
is **1,106 B**. T-304 stays at **36/37**; the frozen ST-10 fails only at
`1297 <= 1106`. DEF-21 remains open at **191 B**.

## What changed

Both `floorAt` calls in `movePlayer` compare the call's result against the
player's `feet`. Source order copies `feet` to a private home before the
arguments and the call, then compares against the copy. Nothing in between
can write `feet`: the arguments are plain loads and stores to parameter homes,
`floorAt`'s transitive effects neither write `feet` nor touch volatile memory,
and the program installs no interrupt handler. Under AR-13 the comparison
therefore reads `feet` itself after the call.

| Site | Before | After | Bytes |
|---|---|---|---:|
| `feet == floorAt(…)` | `LDA feet; STA copy; …; JSR; CMP copy` | `…; JSR; CMP feet` | −6 |
| `feet < floorAt(…)` | `LDA feet; STA copy; …; JSR; STA r; LDA copy; CMP r; BCS skip` | `…; JSR; CLC; SBC feet; BCC skip` | −11 |

With the result in A, the carry after `CLC; SBC feet` is set exactly when
the result exceeds `feet`, the opposite of the original carry, so the branch
flips. A, N, Z, C and V are proved dead at both successors. The copy homes
stop receiving values and the machine-created result home is released.
Resident RAM falls from 1,393 to 1,376 B, exactly the 17 code bytes: the
released home does not change the closed RAM total.

New candidate: `…:tight-bodies:memory-unit-updates:call-first-comparisons:sprite-between-bodies`.
The 1,314 B S1 winner stays feasible and pinned, as do all earlier entrants.

## Selected artifact

Independent ACME 0.97 assembly reproduces the public image, SHA-256
`cdf5c1196b7776b1c3b5a9fc654c69c15075021b42e46ee8b4dd9855efaf3011`.
The layout matches S1 except after `movePlayer`:

| Linked extent | Range |
|---|---|
| `main` … `finishRoom`, fill | `$09A7–$0ABF` (unchanged) |
| Sprite sheet, 256 B | `$0AC0–$0BBF` (unchanged) |
| `drawRoom` | `$0BC0–$0C50` |
| `movePlayer` | `$0C51–$0CD3` |
| `moveEnemy` | `$0CD4–$0D0F` |
| Globals, startup state | `$0D10–$0D52` |

Zero page, resident RAM, generated stack and scratch are **10 / 1,376 / 6 /
0 B**. `none` 2,335 B `c89bd57c…`, `balanced` and `speed` 1,589 B
`cc599d2c…` are byte-identical.

## Timing

No path gains nominal cycles. The equality site saves 8 cycles and the
strict comparison 14 when executed; `movePlayer` paths save 0, 8 or 22. All
`movePlayer` branches stay inside page `$0C`. `moveEnemy` moves down 17 B but
keeps exactly the incumbent's two crossing branches, the raster poll keeps
its addresses, and `drawRoom` is unchanged.

## Exact runtime

Serial VICE 3.10 on the exact image:

| Run | Result |
|---|---|
| Fixed 28-update win, incumbent and selected | Both pass; largest raster span 10 lines in both |
| Ordered effect differential | Every device, capture, screen and Color RAM event identical in order; plain game RAM events 1,050 → 904 (the removed copies, AR-13) |
| Plain RAM values, 1,333 B baseline, S1 and selected | All nine globals identical at each of the 30 frame entries and at the win; visible screen and Color RAM identical; sprite pointers differ only by the sheet move (`$2f/$31` → `$2b/$2d`) |
| Matched entry, stock and retained latch-444 NMI | Identical: stock DDRA `$A4`; latch-444 handled once, application `$84`, handler `$87`, ICR `$81` |

The status is **VICE-verified / hardware-unverified**.

## Verification and approvals

An implementation-blind specification witness,
[`call-first-size.spec.test.ts`](../../../../../test/rd06/call-first-size.spec.test.ts)
(SHA-256 `70ecd0745334216cba8a479767c02e5ee216ae0474859951272cc97703384c2e`),
was RED at 1,314 B before the change and passes now.

New implementation tests cover both rewrites, an exhaustive branch
equivalence for `CLC; SBC`, refusals (callee writes the byte, opaque callee,
a writer reached through a function value, an argument call writes it, the copy read elsewhere, a persistent home, an
interrupt route) and the Y carry moved across the shortened call block with a
Y-clobbering callee as its negative. The saved-input observer accepts the
call-first block only after recomputing the same source proof.

Under the standing authority (AR-10) the cost fixture gains one entrant; the
cost reversal pins the 1,314 B winner as a retained incumbent with a strict
comparison and moves its selected ID; the actor wrap and both frame evidence
selectors accept the new winner.

Independent reviews: the correctness review and the SFA/ABI audit each found
that the matcher admitted a crossed region that consumes the A the removed
load supplied (`LDA g; STA copy; STA p; …`). No Ledge Room site has that
shape, but the rewrite now requires the arguments to reload A first, with two
refusal tests and a mutation check (RV-001 and SF-001, closed on recheck).
The platform audit found no issues. The emitted-code audit found no
correctness issue, confirmed 17 B and 22 cycles when both sites run and a
1 B minimum fill, and re-ranked the remaining 191 B (now in the design).

After the commit, a function-value control found that effect summaries
follow direct calls only: a callee that calls through a parameter or a
stored function value summarized as writing nothing. The proof now walks the
whole-program call graph, which lists every proved target of such a call and
refuses an unresolved one. Ledge Room has no function values, so its bytes
are unchanged. A source-level test with a mutation check covers a writer
reached through a parameter and through a stored value, with a plain leaf
and a no-op target as accepting controls. The other consumers of the
summaries already walk proved indirect targets themselves. Every VICE-tier
file that builds Ledge Room is among the seven suites run above.

Earlier in this checkpoint, the host gate exposed two pre-existing failures,
fixed with exact approvals in `9cd2dbed`: the rd08 raw-read spec's selected-ID
suffix (AR-15) and three stale 30 s build budgets (AR-16).

**Task verify (`bbc99e0c`):** `yarn build`, `yarn typecheck`, targeted
Prettier; 18 directed compiler files (168 cases); the 17-file Room
integration set (79); serial public VICE suites 41/41 on the exact image,
including the changing-helper snapshot control; the complete host checkpoint
`yarn test` once on that tree (7/7 workspace tasks, compiler 4,799 passed;
root host tier 366 files, 6,825 tests); every other example's `size` bytes
unchanged; frozen ST-10 once in isolation, failing only at `1297 <= 1106`.

**Post-commit fix verify:** `yarn build`, `yarn typecheck`, targeted
Prettier; the complete compiler package suite (297 files, 4,800 passed); every
example's `size` bytes and Ledge Room's `none`, `balanced` and `speed` bytes
unchanged from `bbc99e0c`; the call-first and player-guard specification
witnesses. The fix only narrows the proof and changes no selected image, so
the `bbc99e0c` root host and VICE results stand for the images. The serial
VICE value comparison above ran on the 1,333 B, 1,314 B and 1,297 B images.

Authority: frozen Specification 4.0; AR-10, AR-11, AR-13, AR-14; expert 2.0.4
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`; PAL 6510/6569/6581, VIC bank 0,
CIA model 0, KERNAL 901227-03, ACME 0.97, VICE 3.10.
