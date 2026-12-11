# Held drawing tile and equal-fill placement (#247 / #248): result

The public Ledge Room `size` build is **1,209 B**, down from the separately
feasible 1,211 B incumbent and **103 B above** the frozen 1,106 B ceiling.
Independent ACME 0.97 assembly of the closed candidate reproduces the
complete public PRG:
`96eb9f63b12e1088b6fc337af047b2a86a869c4e0d9d2bc8b7225d18dcc98436`.

| Complete cost | Incumbent → successor |
|---|---:|
| PRG | 1,211 → 1,209 B |
| Code | 941 → 939 B |
| Header / BASIC stub / sprite sheet / fill | 2 / 12 / 256 / 0 B each |
| Resident RAM | 1,286 → 1,284 B |
| Reserved zero page / generated stack / scratch | 10 / 6 / 0 B each |

The first row finishes with `$A0` in A. Only its non-taken `BNE` reaches
the second setup; the final observer rejects other routes into it. The
second setup keeps `LDX #$0B` and drops `LDA #$A0`. `STA abs,X` does not
read N/Z and `INX` overwrites both before the comparison. The 45 writes
and 45 indexed discarded reads remain at the same effective addresses.
The two rows cost 24 → 22 B and 546 → 544 nominal NMOS clocks.

The earliest zero-fill split at `$0AC0` is rejected for five taken
page-crossing sites. The sole later trial derives `$0B00` from the sprite
alignment and exact closed body sizes. The linked sheet, fill, physical
partition and all relative targets are checked. The selected split has
no taken crossings. It removes the incumbent enemy edge's penalty
(`$0BFE` to `$0BE5`, with the PC after the operand at `$0C00`): one
nominal clock saved each time that branch is taken. Both splits have
separate evidence IDs.

## Exact artifact replay

| Observation | Stock | Retained NMI, latch 444 |
|---|---:|---:|
| `SYS` clock in both PRGs | 2,970,597 | 2,970,597 |
| Matched capture-prefix instructions / initializer writes | 134 / 9 | 134 / 9 |
| `SYS` to `main`, both PRGs | 546 clocks | 595 clocks |
| `SYS` to drawing return | 28,503 → 28,501 clocks | 28,552 → 28,550 clocks |
| Matched screen, color and device stores, with DDRA compared separately | 2,071 | 2,071 |

The four native runs used the pinned PAL NMOS 6510, VIC-II 6569,
SID 6581, stock KERNAL 901227-03 and VICE 3.10. Only the authenticated
private relocations were normalized: five byte globals (`$0CBA → $0CB8`
start) and the 58 B snapshot (`$0CBF → $0CBD`). Both PRGs reach `main`
with A/X/Y/P/SP = `$00/$2F/$37/$22/$F6`. Stock leaves DDRA `$A4`.
The retained handler enters at `SYS+466`, consumes ICR `$81` once and
performs the same `$A7 → $87 → $84` DDRA transition. Both row endpoints
and all 40 + 5 stores of `$A0` match. Candidate trace SHA-256:
`7d0db8de53152f987e04c5dba00c913d51d185db2983a8eb4aba71477574aa31`
and `070d457e4a1338b18f7171bd05d90cb4595c80c08eb20aae0f7daed3f6e557cb`.
VICE-verified / hardware-unverified.

Native calibration measured 22,043 clocks across a loop longer than a
19,656-clock PAL frame. With the seed at each linked `playFrame`
(`$0C51 → $0C4B`), both PRGs complete 25 groups with 100 accepting
`$D012` reads and 25 foreground `$DC00` samples on the same physical
frames, plus one accepting read in the partial tail. The accepting
reads and samples differ by up to eight absolute clocks between PRGs;
each sample follows its fourth accepted read by 18 clocks.
Five enemy reversals in both directions and two airborne decrements
execute. Stock IRQ fully covers the only missed line-251 observation
windows:

| Physical frame | Line 251 window | Stock IRQ `$FF48` → `$EA86` |
|---|---|---|
| 160 | `[3,160,773, 3,160,836)` | 3,160,697 → 3,160,903 |
| 226 | `[4,458,069, 4,458,132)` | 4,458,033 → 4,458,239 |

Trace SHA-256, incumbent → successor:
`2ab1388c61a698037693031e3a0d8037fdc3aa161235af0ea36f713ef819553f` →
`ad9379cb11f71d56777f7be6797215c17f9b7f280e1a4e4333c4ce01ec2043b3`.
Task 7.3.3 still requires replay on the eventual parity artifact.

## Acceptance evidence

| Check | Result |
|---|---|
| Independent public specification | Same `b0c7369d…` witness RED solely at `1211 < 1211`, then GREEN at 1,209 B. |
| Build and typecheck | `yarn -s build` and `yarn -s typecheck` pass. |
| Compiler controls | 14/14 directed held-tile and held-row cases. The same-tile variant without the drawing SID frequency write fails the first split for page timing; it has no later equal-fill slot and keeps its 1,199 loaded byte incumbent. |
| Public placement controls | 2/2: early page refusal, one later winner, separately feasible incumbent and different-tile fallback. |
| Public host checks under AR-10 | 4/4: ACME cost reversal and both frame-evidence files. |
| Serial VICE | 111/111 across nine files: ordered screen fill, actor publication and wrap, guarded support, sprite pointer, captured port, CIA2 startup, and both Ledge Room journeys. The size win path rebuilt and executed the exact `96eb9f63…` hash. |
| Artifact matrix | 31/32 artifacts byte-identical to `2fb7e5aa` across eight examples and four modes. Only Ledge Room `size` changes. |
| Frozen isolated ST-10 | Fails solely at `1209 <= 1106`. |

One [ACME fixture entrant](../../../../../packages/compiler/test-support/sprite-suffix-cost-fixture.ts)
was appended. Winner selection moved in cost reversal, actor-wrap and
the two frame-evidence files. Cost reversal still assembles and certifies
the 1,211 B entrant separately. The actor body size and pointer tail,
all other existing assertions, Spec 4.0, example source and manifest,
both assembly twins and frozen ST-10 are unchanged.

Independent correctness, SFA/ABI, platform and machine-code reviews found
no introduced implementation defects. The missing-later control addresses
the correctness and platform review finding. The inherited drawing and
whole-PRG gaps remain tracked in #247/#248 and DEF-21.

Authority: AR-26 and AR-10, Spec 4.0, active expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`. The size proof uses the
pre-narrowing guarded-support startup anchor and retains the independently
assembled 1,211 B comparator `f2bae79e67abde56a8778c3a7f315eaeb9afcef39ba05e083e8e8317f016a7f7`.
