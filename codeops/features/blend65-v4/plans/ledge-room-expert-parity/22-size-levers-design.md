# Ledge Room remaining size levers: design

> **Status**: Approved (AR-14); revised after independent challenge and
> preflight (PA-001–PA-006 applied). S1 done (1,314 B) and S2 call-first
> comparisons done (1,297 B); estimates below are re-priced from the S2
> emitted-code audit.
> **Baseline**: public `size` 1,333 B at `3190fa3c`, SHA-256
> `17f07c15fded04d896828bb0a8dc82e1caf813a17c6b6bc4b9fa677ed2e972e2`. Expert
> reference 1,106 B. Gap **227 B**.
> **Authority**: Specification 4.0 (Chapter 04 effect order, Chapter 11 memory
> model, Chapter 12 volatile intrinsics); AR-1–AR-13; expert 2.0.4
> `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`.

## After the held drawing tile: 103 B

The [public result](44-held-drawing-tile-result.md) is **1,209 B**, with
zero fill and no taken relative branch crossing a page. Drawing is now
143 / 133 B; the other [disjoint residuals below](#after-the-paired-column-updates-105-b)
are unchanged. Player/frame/terminal control still accounts for 60 B.

The hand probes below start from the exact selected listing; the untouched
control reassembles byte for byte. Prices include the header and fill. The
body-position column refers to byte order around the same 256 B sprite
sheet, with `main` always first. These are ACME 0.97 prices, not compiler
or runtime qualification. They make no change to the approved placer.

| Probe | Current partition | Best observed complete PRG | Taken page-crossing sites in best |
|---|---:|---:|---:|
| Share the two private token/audio state bytes after startup | 1,203 B | 1,203 B | 0 in the retained split |
| Private `floorAt` carry result at both direct calls | 1,209 B | 1,203 B | 0 with a different split |
| `main` falls into `finishRoom` after its final border write | 1,269 B | 1,206 B | 1 |
| Signed five-tile row exit, different X/N at row end | 1,209 B | 1,207 B | 5 |
| Hold `#$FB` at the raster compare | 1,209 B | 1,207 B | 3 |
| Enemy reversal branch instead of a jump | 1,209 B | 1,209 B | 0 in the retained split |
| Carry, terminal fallthrough, enemy branch and raster compare | 1,205 B | 1,197 B | 1 |
| Private token/audio state plus carry | 1,203 B | 1,197 B | 0 with a different split |

The token/audio probe keeps the original startup capture, initializer
writes and BSS reservations. During frames, the existing token byte
encodes `(hasToken, notePlaying)` as `$00` for `(false, false)`, `$11` for
`(true, true)` and `$10` for `(true, false)`. It still erases the screen
cell before the SID gate write, ungates on the next update, and treats
either acquired state as true at the win test. It uses no new address,
entry or call convention. The 1,203 B probe in the existing split is
`89eb5546fe27c834e1dd656893ac43bb7bbd7762fa1856e0a8a752a720710afe`.
Before any implementation, prove those three states close over every
read and write, with no alias, raw observation or interrupt observer.
The independent check parked it at the debug contract: current global
locations advertise ordinary memory, so the initialized but no longer
updated `notePlaying` byte would read false while the note is gated.
Pointing `notePlaying` at the token byte would read true after ungating.
A new projection through the actual debugger, or a separately priced
truthful RAM mirror, would be needed. Neither is included in 1,203 B.

The carry-only 1,203 B probe
(`51bc863e5678ee9c8188cc4890e98ee2c9667324347711c90487806a3d01a4aa`)
puts `drawRoom`, `movePlayer` and `publishActors` ahead of the same
`$0B00` sheet. It needs a private flag-return proof and a separate
placement decision. At `feet = 21`, equality to the floor and being
strictly below it can both be false; a one-bit complement is valid only
with a proved invariant. The fresh-fire call still needs the old column,
and gravity needs the updated one.

A separate finite source-state model starts at column 4, feet 20, zero
jump steps and released fire. It allows all eight combinations of the
three decoded joystick bits and overapproximates collision as an
optional reset at any ground position. The 541 reachable frame states
and 4,328 state/input combinations keep `2 ≤ column ≤ 29` and
`13 ≤ feet ≤ 20`. The support predicate matches the complement of carry
on all 177 reachable pre-movement `(column, feet)` pairs sampled on
fresh fire with no remaining jump. The gravity predicate matches carry
on all 187 sampled post-movement pairs. The `feet = 21` negative
control distinguishes source support from that complement. This model
does not authenticate linked readers/writers, the SFA receipt, the
machine flags at the call sites, or the exact successor's cadence.

The bounded next decision is whether to qualify **one private carry
contract plus one existing-rule placement**. Both counted calls must
consume the same certified carry before a flag clobber, and every
returning path must define it. Decline on an unproved bound, outside or
indirect caller, alias or asynchronous writer, different source sample
point, new page penalty or non-winning complete PRG. The separately
feasible 1,209 B incumbent remains the fallback.

## After the paired column updates: 105 B

The [public result](42-guarded-column-updates-result.md) is **1,211 B**.
The right-update `BCC` [failed the unchanged saved-fire lifetime check](40-right-update-branch-plan.md);
the paired ordinary-memory updates retain all edges.

After both column updates, removing the drawing reload still gives two
zero-fill **1,209 B** hand placements. The current smallest-sheet rule
selects `$0AC0` (`abdc792b…`), with three new taken player crossings and
two fill-loop crossings. The `$0B00` alternative (`bf94ed0d…`) has no
taken-page crossings. It puts
`floorAt`, `drawRoom`, `movePlayer` and `moveEnemy` before the sheet.
The current subset search discards it before ranking because it keeps
only one total for each remainder. Selecting it needs a separate
placement decision under AR-5/14 and #247. Do not pin the address in a
production rule.
Stock PAL VICE replay of the exact 1,209 B `$0B00` probe matches all
2,071 ordered screen, color and device stores through drawing. Its
return is two clocks earlier (28,503 → 28,501). This checks the
drawing effect, not whole-game or final cadence qualification.

The probe with both column updates and all remaining local/ABI forms
assembles at **1,196 B** (`e71ba6dc…`). That is still 90 B above the
expert ceiling, before proving the new timing, placement and private ABI
shapes. The exact final-artifact cadence gate remains open.

| Disjoint code or fill bucket | Public / expert | Remaining gap |
|---|---:|---:|
| Player, frame and `main`/terminal control | 245 / 185 B | 60 B |
| Game-state initialization | 35 / 21 B | 14 B |
| Drawing | 145 / 133 B | 12 B |
| Actor publication | 75 / 64 B | 11 B |
| Enemy movement, including reference tables | 51 / 43 B | 8 B |
| Floor helper | 19 / 17 B | 2 B |
| Loaded fill | 0 / 2 B | −2 B |
| **Total gap** | | **105 B** |

These are the existing equal-work buckets, recomputed from the 1,211 B
linked bodies. The matched capture prefix, sprite sheet, header and BASIC
stub contribute no difference.

## After narrowing the initializer stores: 109 B

The [public result](39-resident-initializers-result.md) is **1,215 B**.
The following hand ACME probes start from its exact listing. Repacking the
unmodified control reproduces the public PRG byte for byte. They retain
the incumbent's private RAM addresses; the costs include every loaded byte.

| Probe on the 1,215 B build | Code saved | Fill | Complete PRG |
|---|---:|---:|---:|
| Reuse the tile in A across the two held drawing rows | 2 B | 0 B | 1,213 B |
| `movePlayer` right-update jump → proved `BCC` | 1 B | 0 B | 1,214 B |
| `moveEnemy` reversal jump → proved `BEQ` | 1 B | 0 B | 1,214 B |
| Both jumps, same sheet | 2 B | 0 B | 1,213 B |
| Drawing and both jumps | 4 B | 2 B | 1,213 B |
| Hold `#$FB` in A at the raster poll | 2 B | 0 B | 1,213 B |
| Drawing, jumps and raster poll | 6 B | 0 B | 1,209 B |
| `main` falls into non-returning `finishRoom` | 3 B | 0 B | 1,212 B |
| Private `floorAt` carry result and both consumers | 6 B | 0 B | 1,209 B |
| All of the above | 15 B | 0 B | 1,200 B |

These are size probes. Neither the raster read cadence nor the carry
return's whole-program `feet <= 20` invariant is certified by assembly.
The carry result and terminal fallthrough still need their own designs
and decisions under AR-5/AR-12. The two jump probes need a proof that the
branch has no possible fallthrough; layout still owes a page-crossing check.
The equal-size adjacent `publishActors` / `moveEnemy` swap also assembles
at 1,215 B (`acd76316…`); #247 owns its extra placement proof.

For the drawing reload alone, the current earliest-sheet tie rule selects
`$0AC0` (`01766c58…`): three taken edges in `movePlayer` and two in the
screen fill cross a page. The other zero-fill subset puts the sheet at
`$0B40` (`e920d908…`), keeps `drawRoom`, `movePlayer`, `moveEnemy`,
`publishActors` and `finishRoom` before the sheet, and has no taken-page
crossings. Both are 1,213 B. The incumbent's only crossing is in
`moveEnemy`. This makes the drawing proof and the placement tie separate
decisions; removing the load alone does not justify the earliest placement.
The `$0B40` hand probe matches all 2,071 ordered screen, color and device
stores from `SYS` through the return from `drawRoom` in stock PAL VICE.
That return is two elapsed clocks earlier (28,503 → 28,501).

The player `BCC` alone keeps the original partition and adds no crossing.
The enemy `BEQ` at `$0C07 → $0BE9` adds one cycle when that formerly
unconditional jump reverses direction. With both rewrites the same edge
relocates to `$0C06 → $0BE8`. No production recipe has changed for these probes.

Another ordinary-RAM probe replaces the two proved player-column
unit stores with NMOS `DEC zp` and `INC zp`. Either by itself assembles at
1,213 B but moves the sheet to `$0A40` and adds three crossings in the
player. Together they assemble at 1,211 B (`bdab7f91…`) with the original
partition and one equated enemy crossing; the right-to-left crossing
starts at `$0BFE` and lands at `$0BE5`. These change the bus writes to
the private column and may change A and V. Their separate final observer
proof is still open; they are not part of the 1,200 B combined probe.

## After guarded support: 113 B

The approved early-store guard saves 12 complete bytes after the private
`floorAt` call, to **1,219 B** ([result](37-guarded-support-result.md)).
Narrowing four initializer stores (#251) hand-assembles to **1,215 B**
with a zero-fill partition. Its startup proof and matched entry replay
remain separate from the byte price.

## After the private floor call: 125 B

The private `floorAt` call saves the full 16 B after S3b and lands at
1,231 B ([result](34-private-floor-call-result.md)). Guarded `supported`
(AR-20) and zero-page initializer stores (#251) remain next. The existing
placement issue #247 includes an equal-size ACME contrast that removes
three taken `moveEnemy` page penalties.

## After S3b: 141 B

S3b landed exactly as priced: 1,247 B, with publication at 75 B
([result](32-s3b-result.md)). The attribution below is from 1,280 B. The
residents took their 33 B from player, frame, enemy and publication code.
Remaining queue: the private `floorAt` specialization (AR-19, about −16 B,
about 1,231 B), guarded `supported` (AR-20, about −9 B, about 1,222 B), and
zero-page initializer stores (#251, about −4 code bytes). About 116 B would
remain.

## Where the 174 B are after the publication reads

Disjoint attribution of the 1,280 B image against the equal-work reference,
by the emitted-code audit of the [publication reads](28-publication-reads-result.md).
Call boundaries and state representations differ, so reference routines are
not drop-in replacements. The matched startup prefix, sprite data, BASIC stub
and header contribute nothing.

| Attribution | Generated / reference | Gap |
|---|---:|---:|
| Player, frame and `main`/terminal control | 298 / 185 | +113 |
| Game-state initialization | 39 / 21 | +18 |
| Enemy movement, including reference tables | 60 / 43 | +17 |
| Actor publication | 78 / 64 | +14 |
| Drawing | 145 / 133 | +12 |
| Floor helper | 19 / 17 | +2 |
| Padding | 0 / 2 | −2 |
| **Total** | | **174** |

Analytical re-pricing from 1,280 B: hot globals in zero page (S3, 33 operand
bytes) about 1,247 B, which also takes publication to 75 B; the private
`floorAt` specialization −16 B after S3 (about 1,231 B); guarded `supported`
about −9 B (about 1,222 B). About 116 B would remain.

## Where the 227 B were at the baseline

Function sizes in the selected image against the corresponding parts of the
[equal-work reference](../../../../../test/measurements/ledge-room-equivalent.asm):

| Generated body | Bytes | Reference part | Bytes | Difference |
|---|---:|---|---:|---:|
| `movePlayer` | 160 | joystick, horizontal and vertical movement | 72 | +88 |
| `playFrame` | 112 | token update and frame control | 46–66 | about +50 |
| `moveEnemy` | 68 | patrol plus its 20 B table | 43 | +25 |
| `publishActors` | 90 | publication plus frame selection | 86 | +4 |
| `floorAt` | 21 | `floor_at` | 17 | +4 |
| `drawRoom` | 145 | `draw_room` | 145 | 0 |

Both programs borrow the same zero page range, `$02–$0B`, and capture
`$03–$0B` at entry. The reference keeps five game bytes there. The generated
program keeps function locals there and its nine globals at `$0D34` and up,
so all 62 global accesses use three-byte operands. Four borrowed bytes are now
unused after the late register recipes: `$06` (`right`), `$07` (`fire`), `$09`
(the removed frame input stage) and `$0B` (`remaining`). They are still
reserved and still captured.

## Levers by cause

Estimates are analytical (Inference) until assembled.

| # | Cause | Estimate | Needs |
|---|---|---:|---|
| 1 | Local forms: token constant in a free register, `floorAt` upper bound kept in A, drawing reload, operand-swapped raster poll, two `JMP`→branch edges | about −11 B | Standing authority only |
| 2 | Private call contracts: `floorAt` returns comparison flags; `main` falls into the non-returning `finishRoom` | about −18 B | Design approval |
| 3 | Hot globals in already-borrowed, already-captured zero page: `feet` 14, `playerColumn` 12, `enemyColumn` 9, `jumpSteps` 7 accesses | about −42 B | Design approval; no access-order change |
| 4 | NMOS `INC`/`DEC` on plain RAM, five sites | about −15 to −20 B | AR-13 |
| 5 | Reordered or skipped plain-RAM reads: call first, then `CMP feet`; evaluate `supported` only on a fire edge; reuse a held argument | about −16 to −25 B | AR-13 |
| 6 | Plain state held in registers across calls (the column in X) | about −20 to −30 B | AR-13 and a separate design |
| 7 | State re-encoding: enemy phase table, merged token state, raw joystick edge | the remainder | Not derivable from the frozen source |
| — | Placement of bodies around the sheet (#247) | 0 B today | Makes every saving before the sheet count |

Rows overlap: zero-page operands make rows 4 and 5 smaller, and rows 2 and 5
both target the two `floorAt` call sites. Rows 1–3 stay inside today's rules
and are expected near **1,260 B**; rows 4–6 near **1,195 B**. Row 7 is
measured after rows 1–6. If it keeps the gap open, the closure criterion
(AR-1) returns to the user with that measurement.

## Why placement comes first

Code before the 64-byte-aligned sheet must total 25 (mod 64) bytes from
`$09A7` for zero fill. Today it does, so any saving in `main`, `floorAt`,
`drawRoom`, `movePlayer`, `moveEnemy` or `publishActors` becomes fill. Over
all 256 subsets of the eight bodies, 7 give zero fill today, for example
`{floorAt, finishRoom}` (sheet at `$09C0`) or `{main, movePlayer, moveEnemy}`
(`$0AC0`). After removing 10, 20 or 40 B from `movePlayer` alone, a zero-fill subset
still exists. Zero fill is not guaranteed in general: after S1's expected
−12 B in `movePlayer` and −8 B in `moveEnemy`, the best subset with `main`
leaves 1 B of fill (Inference). Placement therefore selects the minimum fill
after final body sizes, and savings count byte for byte up to that residual.

## Sequencing

Revised after the independent challenge (see the reconciliation below).

| Step | Content | Witness | Expected |
|---|---|---|---:|
| S1 | Placement by subset sum, plus NMOS `INC`/`DEC` for the five unit updates | `< 1333` | about 1,314 B |
| S2 | Call-first comparison: done, −17 B. Guarded evaluation of `supported` (about −9 B) waits for its debug-oracle authority (PA-004) | `< S1` | 1,297 B |
| S3 | Zero page residency of hot globals in already-borrowed bytes (33 non-initializer accesses: `feet` 11, `playerColumn` 11, `enemyColumn` 6, `jumpSteps` 5). Hand probe 1,264 B, VICE-identical; the compiler shape trips the stop rule and awaits a user decision ([spike](25-zero-page-spike.md)) | `< S2` | 1,264 B probed |
| S4 | S4a done: held comparison and shared constant, −5 B to 1,292 B ([result](27-held-value-forms-result.md)). Actor publication reads done (AR-18, AR-21), −12 B to 1,280 B ([result](28-publication-reads-result.md)). The fallthrough, proved-flag jumps, raster poll and drawing reload each need an observer acceptance ([probes](26-s4-probes.md)) | `< S2` | 1,280 B |
| S5 | Private call contracts, re-measured after S4: a guarded private specialization of `floorAt` that reads the globals both callers pass (MC-003, about −16 B after S3), then flag returns if still worthwhile | `< S4` | measured then |
| S6 | Plain state held in registers across calls, separately designed | `< S5` | about 1,205 B |
| S7 | Measure row 7 and bring the closure decision | ST-10 | — |

Every step ships as a new size candidate beside a byte-identical incumbent,
keeps `none`, `balanced` and `speed` byte-identical, and follows the standing
oracle authority (AR-10) and review access (AR-11).

## S1 verification packet

| Gate | Content |
|---|---|
| Specification RED | `test/rd06/body-placement-size.spec.test.ts` (SHA-256 `fb06fa5faba71a7660d45252e5bc8d1e836bae3e8ee6afc2366150264d64417f`), implementation-blind, RED at 1,333 B and 1,412 B resident RAM before any code. |
| Behavior oracle | Spec 4.0 wrapping byte arithmetic: for every input byte 0–255, `x + 1` and `x − 1` give the wrapped result and N/Z of that result; A, C and V differences are dead at each continuation. |
| Assembly and cost | Each site becomes exactly `INC m` / `DEC m` (3 B absolute, 6 cycles) in place of `LDX m; INX/DEX; STX m` (7 B, 10 cycles); the access model shows one read and two writes (old, new). |
| Negative controls | Live A or C after the update keeps the old form; MMIO, `peek`/`poke` and interrupt-reachable bytes keep the old form; a fixed-placement body is never reordered; a refused placement keeps the incumbent; any closure failure publishes nothing. |
| Placement | Minimum-fill subset with `main` anchored; sheet inside VIC bank 0 below character ROM; only the top proposal is closed; closure count and the cost-reversal duration are recorded. |
| Directed tests | New implementation tests for the rewrite and the subset choice; existing byte-update, frame and layout tests. |
| Integration | The 15-file Room integration set, run once in parallel on the final tree. |
| Serial VICE | Ledge Room win replay, actor wrap, player guard and snapshot, ordered fill, equivalent reference; matched stock and latch-444 entry replay (entry bytes may relocate); value and state differential under AR-13. |
| Identity | `none` 2,335 B `c89bd57c…`, `balanced` and `speed` 1,589 B `cc599d2c…` unchanged; the 1,333 B incumbent stays feasible and pinned. |
| Frozen | ST-10 run once in isolation; `spec/`, source and twin untouched. |

## Challenge reconciliation

| Finding | Disposition |
|---|---|
| Placement alone saves nothing today; pair it with the largest low-risk saving. | Adopted: S1 is placement plus `INC`/`DEC` (4 B per site, five sites, all before the sheet). |
| Use general, proof-gated capabilities rather than Ledge-Room-shaped matchers. | Adopted for the rewrite code. Candidate gates stay as they are; widening them is tracked separately, like #246. |
| Naive lazy evaluation of `supported` is wrong: it reads the column before horizontal movement, and its use follows that movement. | Adopted: guarded evaluation tests the fire edge first, then computes support before movement, as the reference does. Required controls: fresh fire moving 11→10 and 10→11 at feet 17. |
| An unmaterialized home is not a free byte. | Adopted: promoted globals own their bytes permanently before SFA closes again and never overlay a certified local home. Capture addresses, order and clocks stay identical; latch-444 replay is required. |
| Keep absolute initializer stores at first; extend startup authentication narrowly. | Adopted for S3's first cut. |
| The reference's 17 B `floor_at` uses a different contract (carry result, global feet, register column). | Noted: no direct 4 B there. Flag returns move to S5 and are re-measured. |
| `main` falling into a non-returning callee extends the existing tail-transfer machinery; a non-adjacent `JMP` saves nothing. | Adopted for S4, with packing priced. |

## Seams

### Placement

Paths are under `packages/compiler/src/`.

| Fact | Evidence |
|---|---|
| Body order is the `MachineProgram.functions` array; no candidate-supplied order exists. The only reorder is the frame/actor swap. | `machine/machine-types.ts:771`; `machine/frame-prefix.ts:269–278` |
| The sheet becomes an occupied reservation before code placement; ordinary bodies are placed first-fit around it, `main` first, startup falling into `main`. | `layout/c64-layout.ts:319–424,517–552` |
| Today's trial proposes one boundary: the latest function origin whose aligned address precedes the sheet. | `services/shared-storage.ts:251–326` |
| The suffix trial reuses lowering and re-closes storage, layout and observers; it then requires every body before the suffix to keep its origins. | `services/size-selection.ts:1206–1254` |
| Sheet visibility and alignment are checked per fetch range and object. | `layout/c64-layout-placement.ts:8–71`; `layout/c64-layout.ts:772–808` |
| Fill is the gap between loaded intervals and counts toward `programBytes`. | `layout/c64-layout.ts:923–930`; `services/evidence.ts:487–531` |

Implemented shape: after the ordinary closure of a candidate, read the final
body sizes and search the subsets of movable bodies that follow `main`. Fill
depends only on the remainder of their total, so the search keeps the smallest
total for each remainder; among equal fills the earliest sheet wins.
Page-crossing tie breaks are deferred and tracked on #247; the platform and
emitted-code audits check the actual winner's taken branches. The reservation
carries the chosen bodies, and layout offers them the space after `main`
first; the lowered function array is unchanged. One trial is closed through
the existing shared-layout transaction, and only when its predicted size beats
every placement already priced. Its own guard replaces the suffix trial's
protected-prefix check: every body keeps its size and internal block offsets,
and `main` and every fixed body keep their origins. The ordinary and suffix
placements remain the feasible incumbents.

### Zero page residency

| Fact | Evidence |
|---|---|
| Spec 4.0 already has `zeropage { … }` module variables with first allocation priority; no path promotes an ordinary global automatically. | `spec/03-variables.md:91–108`; `spec/11-memory-model.md:232–244`; `services/zero-page-globals.ts:18–84` |
| The profile's allocatable window is `$02–$8F`; `platform.cpu-low` intervals only describe uncovered gaps. | `target/profile.ts:220–234`; `services/evidence.ts:803–831` |
| Startup captures every borrowed byte in `$03–$8F`, ascending, one `LDA zp; STA state+n` (5 B) each. | `layout/startup.ts:105–114,162–173,358–361` |
| Late recipes run before storage projection; projection omits only specifically proved unaccessed requests, so the dead `$06/$07/$09/$0B` homes stay allocated and captured. | `machine/lower.ts:741–789`; `storage/selection.ts:540–547,745–783` |
| Constant initializers emit absolute `STA label+n` even for ZP globals, and startup authentication requires absolute operands at `$0200` or above. | `machine/lower-data.ts:35–76`; `services/size-observer-c64-effects.ts:20–65,179` |
| Byte unit updates exclude ZP globals. | `machine/byte-unit-updates.ts:19–60` |

Releasing the four dead homes alone would drop four captures (−20 B) but move
the later `$DD02` capture earlier, which is the exact retained-NMI failure
recorded under AR-8. The proposed rule keeps the borrowed set, and therefore
the capture sequence, unchanged: **promote ordinary module globals into zero
page bytes the program already borrows, highest access count first, without
growing the borrowed set.** Each promoted access saves one byte and one cycle;
the capture is already paid.

Shape: omit homes the late recipes proved unmaterialized at projection; close
SFA; take the incumbent's borrowed set; assign the hottest eligible globals to
its free bytes; re-close through the existing shared transaction. Eligible
globals are ordinary, non-`zeropage`, not fixed by `place(...)`, one byte, and
not address-taken in a way that needs an absolute operand. First cut: initializer
stores stay absolute (`STA $00nn`), so the startup authentication changes
only to accept a certified zero page destination; byte unit updates and other absolute-only matchers either
accept zero page operands or decline that global. Growing the borrowed set is
a separate, later choice because it changes capture timing.

Expected for Ledge Room: `feet`, `playerColumn`, `enemyColumn` and `jumpSteps`
into `$06/$07/$09/$0B`, about −38 B from 38 non-initializer accesses
(initializer stores stay absolute in the first cut), less any accesses
already removed by S1 and S2.

### Plain RAM under AR-13

| Fact | Evidence |
|---|---|
| Byte unit updates replace `LDA; CLC/SEC; ADC/SBC #1; STA` with `LDX; INX/DEX; STX` under a "read once, write once" invariant; eligible globals are private, unplaced, non-ZP, not VIC-fetched, with no possible asynchronous writer. | `machine/byte-unit-updates.ts:19–117`; `machine/fixed-loop-selection.ts:68–85` |
| CPU facts admit `INC`/`DEC` in zp, zp,X, abs and abs,X; access modelling records the old-value write. Private-home RMW already exists for shift folding. | `target/nmos6510.ts:141–146,201–205`; `machine/nmos6510-access.ts:48–49,264–266`; `machine/optimization-shift-home.ts:94–124` |
| The single-access, no-RMW discipline applies to raw (`peek`/`poke`) accesses and admitted device windows, not to typed globals. No general order/count validator exists for typed global accesses. | `services/size-observer-raw-layout.ts:701–769`; `services/size-observer-effects.ts:1333–1414`; `services/size-observers.ts:418–605` |
| Specific typed read elision is already admitted by template. | `services/size-observer-byte-windows.ts:475–498` |
| Per-global interrupt-domain reads and writes are computed; selection today uses the broader "any asynchronous writer" predicate. | `semantic/interrupt-domains.ts:187–279`; `machine/byte-unit-updates.ts:49` |
| Effect summaries give transitive may-read and may-write sets per call; raw effects set `opaque`. | `frontend/semantic-analysis-types.ts:90–111`; `frontend/effects.ts:95–160,361–440` |

Shape:

- **`INC`/`DEC`:** a byte-update variant emits memory `INC`/`DEC` for the
  same eligible globals (and, after S3, their zero page homes). It saves
  4 B absolute or 3 B zero page per site. The behavior oracle is the source's
  wrapping byte result and final N/Z; the changed A/X/C/V must be dead, as
  today. The RAM trace check becomes value and state equality (AR-13).
- **Call-first comparison:** for `g == f(…)` or `g < f(…)` where `g` is a
  plain byte global, move the read of `g` past the whole crossed region (all
  argument evaluation and the call) only when no operation in that region
  may write `g`: the transitive effects of the callee **and** of every
  argument expression, no `opaque` effect, no alias, and no interrupt domain
  writing `g`. Compare with the mirrored predicate. This removes the
  pre-call copy and its temporary (MC-001, about −16 B). Refusal controls:
  callee writes `g`, an argument expression writes `g` (`g == f(h())`), an
  opaque call, and the existing changing-`feet` helper keeping its snapshot.
- **Guarded Boolean:** a local Boolean used once as the last operand of an
  `&&` whose earlier operands do not depend on it is computed only when those
  operands hold. The skipped computation must be non-`opaque`, free of side
  effects, unable to trap (no checked division or other safety stop) and
  terminating (straight-line callees only); the moved demand test must read
  the same values at its new position. The computation stays at its original
  point relative to every write of the values it reads. This removes the
  `supported` home and its stores (G5). Controls: fresh fire moving 11→10 and
  10→11 at feet 17, a checked-division operand, and an effectful demand test.
  **Stop boundary (PA-004):** `test/rd06/frame-register-evidence.impl.test.ts`
  asserts an available debug location for `supported` after its store.
  Removing the store needs exact authority for that assertion, or a truthful
  debug form that keeps it, before implementation.

### Private call contracts

No register-argument or flag-return ABI exists; every scalar argument is
stored to its parameter home before `JSR` (`machine/lower-call.ts:154–163,
322–379`). A flag return needs a private-callee contract (all direct callers
known, no address taken, no interrupt entry) that both callers consume, with
the comparison flags proved live from each `RTS` to the caller's branch.
`main` falling into the non-returning `finishRoom` needs the placer's
existing terminal-continuation fallthrough (`layout/c64-layout.ts:439–499`)
plus a proof that the callee never returns; the spec oracle's `finishRoom`
label survives. Both are re-measured after S3 because the call-first
comparison overlaps the flag return.

### State across calls

Retention across calls exists only for caller-owned, non-persistent homes
(`machine/call-register-retention.ts:217–350`); globals always lower as labels
(`machine/lower-state.ts:602–624`). Holding a global in X across a frame is a
new whole-program register allocation and gets its own design and approval.
