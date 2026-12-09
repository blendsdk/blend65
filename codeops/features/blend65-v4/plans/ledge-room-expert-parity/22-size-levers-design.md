# Ledge Room remaining size levers: design

> **Status**: Draft for independent challenge and preflight. No production code
> until the user approves the design (AR-5, AR-12).
> **Baseline**: public `size` 1,333 B at `3190fa3c`, SHA-256
> `17f07c15fded04d896828bb0a8dc82e1caf813a17c6b6bc4b9fa677ed2e972e2`. Expert
> reference 1,106 B. Gap **227 B**.
> **Authority**: Specification 4.0 (Chapter 04 effect order, Chapter 11 memory
> model, Chapter 12 volatile intrinsics); AR-1–AR-13; expert 2.0.4
> `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`.

## Where the 227 B are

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
(`$0AC0`). After removing 10, 20 or 40 B from `movePlayer`, a zero-fill subset
still exists. Choosing the subset after final body sizes therefore lets rows
1–6 count byte for byte.

## Sequencing

| Step | Content | Witness | Expected |
|---|---|---|---:|
| S1 | Placement by subset sum, plus row 1 | `< 1333` | about 1,322 B |
| S2 | Row 3, zero page residency of hot globals | `< S1` | about 1,280 B |
| S3 | Rows 4 and 5 under AR-13 | `< S2` | about 1,245 B |
| S4 | Row 2 contracts, re-measured after S3 | `< S3` | about 1,230 B |
| S5 | Row 6, separately designed and approved | `< S4` | about 1,200 B |
| S6 | Measure row 7 and bring the closure decision | ST-10 | — |

Every step ships as a new size candidate beside a byte-identical incumbent,
keeps `none`, `balanced` and `speed` byte-identical, and follows the standing
oracle authority (AR-10) and review access (AR-11).

## Seams

### S1 placement

Paths are under `packages/compiler/src/`.

| Fact | Evidence |
|---|---|
| Body order is the `MachineProgram.functions` array; no candidate-supplied order exists. The only reorder is the frame/actor swap. | `machine/machine-types.ts:771`; `machine/frame-prefix.ts:269–278` |
| The sheet becomes an occupied reservation before code placement; ordinary bodies are placed first-fit around it, `main` first, startup falling into `main`. | `layout/c64-layout.ts:319–424,517–552` |
| Today's trial proposes one boundary: the latest function origin whose aligned address precedes the sheet. | `services/shared-storage.ts:251–326` |
| The suffix trial reuses lowering and re-closes storage, layout and observers; it then requires every body before the suffix to keep its origins. | `services/size-selection.ts:1206–1254` |
| Sheet visibility and alignment are checked per fetch range and object. | `layout/c64-layout-placement.ts:8–71`; `layout/c64-layout.ts:772–808` |
| Fill is the gap between loaded intervals and counts toward `programBytes`. | `layout/c64-layout.ts:923–930`; `services/evidence.ts:487–531` |

Proposed shape: after the ordinary closure of a candidate, read the final body
sizes, enumerate the subsets that contain `main` (at most 2^7 here), and keep
the smallest fill. Ties prefer fewer taken-branch page crossings in loops,
then the existing order. Emit one reordered function array (chosen subset in
existing relative order, then the rest) and one reservation at the aligned
address, then close that single trial through the existing shared-layout
transaction. Its own validator replaces the suffix trial's protected-prefix
check: every body keeps its internal block offsets, and every fixed body keeps
its address. Only the top choice is closed, to keep closure count flat; the
existing ordinary and suffix placements remain the feasible incumbents.

### S2 zero page residency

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
not address-taken in a way that needs an absolute operand. Initializers emit
zero page stores; the startup authentication accepts them by the same
initializer facts; byte unit updates and other absolute-only matchers either
accept zero page operands or decline that global. Growing the borrowed set is
a separate, later choice because it changes capture timing.

Expected for Ledge Room: `feet`, `playerColumn`, `enemyColumn` and `jumpSteps`
into `$06/$07/$09/$0B`, 42 accesses, about −42 B (initializer stores included).

### S3 plain RAM under AR-13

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
  same eligible globals (and, after S2, their zero page homes). It saves
  4 B absolute or 3 B zero page per site. The behavior oracle is the source's
  wrapping byte result and final N/Z; the changed A/X/C/V must be dead, as
  today. The RAM trace check becomes value and state equality (AR-13).
- **Call-first comparison:** for `g == f(…)` or `g < f(…)` where `g` is a
  plain byte global, the callee's transitive effect summary does not write
  `g`, is not `opaque` and no interrupt domain writes `g`, evaluate the call
  first and compare against `g` with the mirrored predicate. This removes
  the pre-call copy and its temporary (MC-001, about −16 B).
- **Lazy Boolean:** a local Boolean of pure plain-RAM reads and calls with no
  write effects, used once as the last operand of `&&`, is evaluated at that
  use. This removes the `supported` home and its stores (G5).

### S4 private call contracts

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

### S5 state across calls

Retention across calls exists only for caller-owned, non-persistent homes
(`machine/call-register-retention.ts:217–350`); globals always lower as labels
(`machine/lower-state.ts:602–624`). Holding a global in X across a frame is a
new whole-program register allocation and gets its own design and approval.
