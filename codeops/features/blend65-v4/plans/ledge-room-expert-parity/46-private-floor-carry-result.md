# Private floor carry: Ledge Room size result

The public `size` build is **1,203 B**, down from the separately feasible
**1,209 B** incumbent. Independent ACME 0.97 assembly reproduces the public
PRG byte for byte and matches the approved hand probe:
`51bc863e5678ee9c8188cc4890e98ee2c9667324347711c90487806a3d01a4aa`.
The 1,209 B comparator remains
`96eb9f63b12e1088b6fc337af047b2a86a869c4e0d9d2bc8b7225d18dcc98436`.

| Complete cost | Incumbent → successor |
|---|---:|
| PRG | 1,209 → 1,203 B |
| Code | 939 → 933 B |
| Load header / BASIC stub / sprite sheet / fill | 2 / 12 / 256 / 0 B each |
| Resident RAM | 1,284 → 1,278 B |
| Reserved zero page / generated stack / scratch | 10 / 6 / 0 B each |

The leaf is 19 → 18 B. The support site removes its 2 B `CMP`; gravity
removes the 3 B `CLC; SBC`. Both `JSR`s stay. The one earliest minimum-fill
split puts `main`, `drawRoom`, `movePlayer` and `publishActors` ahead of
the `$0B00` sprite sheet. `floorAt`, `moveEnemy`, `playFrame` and
`finishRoom` follow the sheet. An independent decode of the ACME bytes
finds 34 relative branches and no taken page crossings, measured from
the PC after each operand. The incumbent's two held-tile trials
still report the earliest timing refusal and the later feasible split.

The original floor result is never less than the current row on the
proved range of 13–20. At the ledge row the leaf uses the equal `CMP`'s carry to
subtract the column lower bound, then compares the unsigned distance
with the ledge width. At every other row, `ground - 1 >= feet` answers
the same question. Both returns define C without touching X or Y.
The branch at the pre-movement call uses C clear for launch; the
post-movement call uses C set for the gravity increment. The final proof
compares both branch destinations and checks changed flags and A through
their continuations. The old leaf's internal comparison starts are
replaced by the whole-leaf proof; the rest of the frame proofs still run.
The inventory certifies the two-site private predicate in place of the old
byte-in-A result. Other result rows and the reserved parameter homes
remain intact.

At `$0A79` the `JSR` resumes at `$0A7C` (`BCS` skips launch); at `$0A99`
it resumes at `$0A9C` (`BCC` skips increment). A binary-mode decode
checks all 2,048 column/row pairs for each caller against the source
predicates. Including the call, return and branch, support costs
27–38 → 27–29 nominal clocks, and gravity costs 29–40 → 27–29.
Eleven support pairs (columns 0–10 at row 17) take one clock longer (28 → 29); other
support pairs and all gravity pairs are no slower.

## Exact artifact replay

| Observation | Stock | Retained NMI, latch 444 |
|---|---:|---:|
| `SYS` clock in both PRGs | 2,970,597 | 2,970,597 |
| Matched capture-prefix instructions / initializer writes | 134 / 9 | 134 / 9 |
| `SYS` to `main` in both PRGs | 546 clocks | 595 clocks |
| `SYS` to drawing return in both PRGs | 28,501 clocks | 28,550 clocks |
| Matched ordered screen, color and device stores, with DDRA compared separately | 2,071 | 2,071 |

Native VICE 3.10 used PAL NMOS 6510, VIC-II 6569, SID 6581 and stock
KERNAL 901227-03. Stock leaves DDRA `$A4`. With latch 444 the retained NMI
enters at `SYS+466`, reads ICR `$81` once and performs the same DDRA
transition `$A7 → $87 → $84`. Candidate trace hashes:
`c03833f05916d155c30f1635b0b8626151cd88db2054e9ef703cbcf10633aacb`
and `78af834ac4d38a084c1fb507ca902d0a76f872e0e1085e5c06bcc14e863ed2dd`.

Calibration measured 22,043 native clocks across a loop longer than a
19,656-clock PAL frame. Both PRGs complete 25 groups of four accepted
line-251 reads and one `$DC00` sample, with one additional accepted read
in the partial tail. The physical update windows match. Absolute clocks
differ by at most eight for accepting reads and seven for input samples;
the sample follows the fourth accepting read by 18 clocks in both.
Five enemy reversals and two airborne decrements execute in both runs.
Stock IRQ fully covers the only missed windows:

| Physical frame | Line 251 window | Stock IRQ `$FF48` → `$EA86` |
|---|---|---|
| 160 | `[3,160,773, 3,160,836)` | 3,160,697 → 3,160,903 |
| 226 | `[4,458,069, 4,458,132)` | 4,458,033 → 4,458,239 |

Both misses interrupt the same active `$D012` poll at `$09C1`. The
candidate's nearest reads before and after each IRQ are 3,160,685 /
3,160,913 (raster 249:38 / 253:14), and 4,458,024 / 4,458,252
(250:18 / 253:57). There is no acceptance or joystick sample between
the bracketing reads.

Candidate cadence trace SHA-256:
`7a61c17ef4c2aadf227ed943a56761050015a1f9fa3d1f49844dd2cbba763b01`.
VICE-verified / hardware-unverified. Task 7.3.3 still requires the eventual
parity artifact.

Both exact PRGs also reach actor publication with the source-predicted
world state in all seven seeded cases. The state order is column, feet,
remaining rise steps, and previous fire:

| Stimulus | Observed state | Floor calls |
|---|---|---:|
| Fresh fire, left off the ledge | `10, 16, 3, 1` | 1 |
| Fresh fire, right onto the ledge | `11, 17, 0, 1` | 2 |
| Released fire, left off the ledge | `10, 18, 0, 0` | 1 |
| Held fire | `11, 17, 0, 1` | 1 |
| Already rising | `11, 16, 1, 1` | 0 |
| Fire released on the ledge | `11, 17, 0, 0` | 1 |
| Ground jump under the ledge | `11, 19, 3, 1` | 1 |

In the same seven runs, the two PRGs match all ten publication accesses
through the caller's resumption: store `$D000/$D001`, read and write
`$D010`, store `$D002/$D003`, read and write `$D010`, then store
`$07F8/$07F9`. The position registers, high-X register and both pointers
match after publication in every case. The three ledge-crossing cases
publish player Y values 157, 165 and 173, respectively.

## Remaining parity gap

Isolated frozen ST-10 fails only at `1203 <= 1106`. The unchanged ceiling
is still **97 B** away. The exact linked body sizes and the existing
equal-work comparison give these disjoint costs:

| Bucket | Public / expert | Gap |
|---|---:|---:|
| Player, frame and `main`/terminal control | 240 / 184 B | 56 B |
| Game-state initialization | 35 / 21 B | 14 B |
| Drawing | 143 / 133 B | 10 B |
| Actor publication | 75 / 64 B | 11 B |
| Enemy movement, including reference tables | 51 / 43 B | 8 B |
| Floor helper | 18 / 17 B | 1 B |
| Loaded fill | 0 / 3 B | −3 B |
| **Total gap** | | **97 B** |

The existing 1,197 B probes would still leave 91 B. The combined
control-flow probe has a taken-page penalty; the token/audio probe lacks
a truthful debugger location. Neither is qualified for production.
The machine-code review found a same-size off-ledge alternative:
`EOR #$FF; CMP #$EC` would reuse the live row in A, remove one plain RAM
read and save one nominal clock while keeping `C/N/Z` equal. It is
outside the qualified 1,203 B artifact and does not reduce the byte gap.

## Verification and review

- The unchanged public witness passed only after the carry candidate became
  the selected complete PRG. A disposable public source starting at
  `feet = 21` declined carry and published the separate 1,209 B held-tile
  recipe; the unchanged Room source still starts at ground.
- `yarn -s build` and `yarn -s typecheck` passed after the receipt change.
  The final receipt and storage selection checks passed 37/37; the three
  predecessor sets cover guarded support, private byte arguments and Y lifetimes.
- The final 32-artifact example/mode matrix matches 31 artifacts from
  `6a0c6328` byte for byte. Only Ledge Room `size` changes; its primary
  artifact still matches the independently assembled and replayed PRG.
- The serial VICE checks passed 111/111 across nine files: 110 before the
  winner edits, plus the active actor-wrap check after its approved selector
  moved. The public 28-update size journey executed the exact `51bc863e…`
  artifact.
- The final host check passed 7/7 across the ACME cost-reversal test, the
  held-tile placement controls, both frame-evidence files and the unchanged
  carry-size witness.
- The affected-test selector dry run selected the full suite for a shared or
  unknown path. The direct host and serial VICE slices bound this change to
  the selected Room recipe, the retained fallbacks and the storage receipt.
  The full suite remains a release gate.
- The independent SFA/ABI review found a stale result row claiming A. The
  selected certificate now lists the private predicate and both sites;
  fix-only review cleared it. Correctness/SFA withdrew the proposed terminal
  failure demotion after checking the frozen packed-only invariant contract.
  Missing proofs decline the entrant; a malformed invariant stays terminal.
  Four directed terminal and no-publication controls passed. Platform
  review cleared the exact ledge and active-poll witnesses; the machine-code
  review confirmed the bounded size win and kept whole-program parity open.
- After qualification, AR-10 appended one independently assembled entrant
  and advanced the cost-reversal, actor-wrap and two frame winner checks.
  AR-28 moved only the positive winner assertion in the held-tile placement
  test. The 1,209 B entrant, two held-tile trials and different-tile fallback
  remain asserted. Correctness review cleared the exact edited hunks.

Authority: AR-27/28, Spec 4.0, active expert 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`. The NMOS comparison and branch
rules use `mos-6502-family.md#status-flags-as-dataflow` and
`6502-lowering-casebook.md#equality-and-unsigned-comparison` (`MOS-PGM-1976`).
