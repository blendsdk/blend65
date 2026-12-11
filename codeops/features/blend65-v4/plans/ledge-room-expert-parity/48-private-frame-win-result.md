# Private frame win and enemy reversal: Ledge Room size result

The public `size` build is **1,196 B**, down from **1,203 B**. Independent
ACME 0.97 assembly reproduces the complete public PRG with SHA-256
`dba5ea73b61d9e4e85418064fe731a3d701917717b3265de36a072ac546b30b6`.
The 1,203 B floor-carry recipe and the 1,209 B held-tile recipe remain
separately feasible.

| Complete cost | 1,209 B recipe | 1,203 B recipe | New recipe |
|---|---:|---:|---:|
| Loaded bytes | 1,207 | 1,201 | 1,194 |
| Resident RAM | 1,284 | 1,278 | 1,271 |
| Reserved zero page / generated stack / scratch | 10 / 6 / 0 | 10 / 6 / 0 | 10 / 6 / 0 |

The new PRG has 926 B of code, 256 B of sprite art, 12 B of BASIC stub,
2 B of load header and zero fill. The existing earliest minimum-fill
rule keeps `main`, `drawRoom`, `movePlayer` and `publishActors` ahead of
the sprite sheet at `$0B00`. All 34 relative branches stay on page when
decoded from the byte after the operand. The public hash differs from the
[hand probe](47-frame-win-control-design.md#measured-result) because the
linked resident homes move with the shorter image.

After publication, the frame still reads token, column and feet in
short-circuit order. Private writer and floor proofs let the frame return
the result directly in C. The sole consumer at `$09CE` goes back to the
wait on `BCC`. The tail at `$0C96` uses one `RTS`; the two early exits
remain 15 and 22 nominal clocks, and the airborne and winning exits
change from 28 and 29 to 26. The distinct carry receipt records only
this caller. The two floor call sites and all reserved private parameter
homes remain certified independently.

The enemy right reversal at `$0C42` replaces a 3 B jump with a 2 B
taken `BEQ` at the same three nominal clocks. The preceding equality
and flag-preserving store establish Z, and the discarded fetch at
`$0C44` stays in resident RAM. The placed proof excludes only the
impossible false edge from continuation checks and still accounts for
the branch's Z read. Assembly, cost and debug evidence use the real
graph.

## Exact artifact replay

VICE 3.10, PAL NMOS 6510, VIC-II 6569, SID 6581 and stock 901227-03
KERNAL. Native trace calibration measured 20,577 clocks
(2,970,609–2,991,186) across a known loop longer than one PAL frame.

| Both linked PRGs | Stock | Retained NMI, latch 444 |
|---|---:|---:|
| `SYS` clock | 2,970,597 | 2,970,597 |
| `SYS` to `main` / drawing return | 546 / 28,501 | 595 / 28,550 |
| Ordered screen, color and device stores, excluding separately compared DDRA | 2,071 | 2,071 |

The 149 startup trace records match in the retained run. In the stock
run, the only register difference is the unseeded incoming `$07FA` byte
(`$FF` versus `$7F`) as it is captured at `$08FF` and still in A before
the next load at `$0902`. Stock DDRA follows `$3F → $3C`. The retained
ROM entry starts at `SYS+459`, reaches the handler at `SYS+466`, and
DDRA follows `$A7 → $87 → $84`; the paired load and store clocks match.
Candidate trace SHA-256:
`c69eb1d19b1bf12868739161105908f529db02352462a1b3ca5864be04d0ee2f`
(stock) and `1e5c9cf28465b8317e892fb30969c1b869991e9320d3a0882be24814770f18a8`
(retained NMI).

Both exact PRGs match four source-predicted exits (no token, wrong column,
airborne at the gate and grounded at the gate) and a 28-update win.
The token erase and SID gate/ungate, ten ordered actor accesses, and
final border write match. Six stock IRQ entries after the win cause no
additional tracked effect.

The stock neutral traces have identical clock and raster positions for
102 accepting `$D012` reads, 25 `$DC00` samples and 125 traced IRQ
entry/exit pairs. Each sample follows the fourth accepting read by 18
clocks. The 26 final sprite-pointer stores (including initial
publication) match in value and clock. Two left and three right reversals
execute. Each complete group takes the next four accepted frames in
order:

| Update groups | Accepted PAL frames |
|---|---|
| 1–2 | 152–159 |
| 3–18 | 161–224 |
| 19 | 225, 227, 228, 229 |
| 20–25 | 230–253 |
| Partial tail | 254, 255 |

Each missed window is fully inside stock IRQ, with the same `$09C1`
poll active on both sides and no acceptance or sample between the
bracketing reads:

| PAL frame | Poll reads before/after IRQ | Line 251 window | Stock IRQ entry / `RTI` start |
|---|---|---|---|
| 160 | 3,160,684 / 3,160,912 | `[3,160,773, 3,160,836)` | 3,160,696 / 3,160,902 |
| 226 | 4,458,020 / 4,458,257 | `[4,458,069, 4,458,132)` | 4,458,036 / 4,458,242 |

This image is **VICE-verified / hardware-unverified** on the measured
paths. The generated stack cost excludes external interrupt stack use.
Whole-path cycles remain `Unknown`. Task 7.3.3 stays open for the
eventual parity artifact.

## Verification

- The independent public witness went RED only at `1203 < 1203` and
  passed both cases after the change. The disposable column-30 build
  selected the 1,203 B floor recipe and did not admit a frame entrant.
- The 32 directed machine/service tests and 38 storage tests passed.
  Controls preserve the floor predecessor while rejecting a lower frame equality threshold, a
  noncanonical token writer, an extra frame consumer, an enemy flag
  clobber and a displaced linked false edge. The independent
  correctness review found an unchecked entry into the shared
  `RTS`. The symbolic and linked checks now require the exact
  incoming edges. All three linked side-entry mutations went RED
  before the fix and green after it. Correctness and SFA/ABI rechecked
  the fix, and strict ACME reproduced the same replayed PRG.
- `yarn build` and `yarn typecheck` passed. In the 32-artifact example
  matrix only Ledge Room `size` changed. Room `none` is still 2,335 B;
  `balanced` and `speed` are still 1,589 B each and byte-identical to
  their own pre-change builds.
- The public `size` journey and seven affected VICE controls passed
  before the winner edits. After review, AR-10 adds the independently
  assembled cost entrant and advances the cost, actor and two frame
  winner checks. AR-30 changes only the positive held-tile winner
  selector. Independent correctness review cleared the exact edits.
  The five-file host integration passed 8/8, including the ACME cost
  ranking, both held-tile cases and the frozen public trial witness.
  The serial actor-wrap test passed on the same recorded public hash.
  The complete release gate was not run for this bounded checkpoint.

## Remaining parity gap

Frozen [ST-10](ledge-room-size-parity.spec.test.ts.txt) was run unchanged
in isolation. It fails only at `1196 <= 1106`. The **90 B** residual is:

| Bucket | Public / expert | Gap |
|---|---:|---:|
| Player, frame and `main`/terminal control | 234 / 184 B | 50 B |
| Game-state initialization | 35 / 21 B | 14 B |
| Drawing | 143 / 133 B | 10 B |
| Actor publication | 75 / 64 B | 11 B |
| Enemy movement, including reference tables | 50 / 43 B | 7 B |
| Floor helper | 18 / 17 B | 1 B |
| Loaded fill | 0 / 3 B | −3 B |
| **Total gap** | | **90 B** |

Authority: AR-7/10/11/13/30, Spec 4.0, active expert 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`. The NMOS comparison and
branch rules follow _Status flags as dataflow_ and _Relative Branches
and Repair Ownership_ (`MOS-PGM-1976`, `ACME-097-R266`). The timed
replay is bounded by `VICE-310-MANUAL` and `CBM-C64-KERNAL-03`.
