# Guarded player column updates (#248): result

The public Ledge Room `size` build is **1,211 B**, 4 B smaller than the
separately feasible 1,215 B initializer winner and **105 B above** the
frozen 1,106 B expert PRG. Independent ACME 0.97 assembly matches the
public PRG:
`f2bae79e67abde56a8778c3a7f315eaeb9afcef39ba05e083e8e8317f016a7f7`.

| Cost | Incumbent → successor |
|---|---:|
| Complete PRG | 1,215 → 1,211 B |
| Code | 945 → 941 B |
| Header / BASIC stub / sprite sheet / fill | 2 / 12 / 256 / 0 B each |
| Resident RAM | 1,290 → 1,286 B |
| Reserved zero page / generated stack / scratch | 10 / 6 / 0 B each |

`DEC $06` and `INC $06` replace the two guarded `SBC/ADC #1; STA $06`
pairs, at the same five nominal cycles per update. Each plain byte is
proved to belong to the game and has no crossed writer. The final
observer checks the original bounds, entry edges, updates and rejoin;
the existing continuation proof rejects a live A or V difference.
Carry, N/Z, Y and the order of the saved-fire store are preserved.

The sheet stays at `$0A80`; `movePlayer` still starts at `$0B80`. Its
4 B shortening moves `moveEnemy`, `publishActors` and `playFrame` four
bytes earlier. The one taken-page penalty is still the same enemy
edge, `$0C02 → $0BE9` becoming `$0BFE → $0BE5` (the post-branch PC
is `$0C00`). #247 still owns that placement gap.

| Check | Result |
|---|---|
| Independent public witness | RED only `1215 < 1215`, format-only `eb5e681b… → a9199136…`, GREEN at 1,211 B |
| Build and typecheck | `yarn -s build` and `yarn -s typecheck` pass |
| Directed compiler | 25/25 across four files. The six new cases use the actual placed observer and distinguish a different byte/bound, missing resident proof and live A/V. |
| Directed host | 5/5 for ACME cost reversal, both frame-evidence files and the public witness |
| Eight examples × four modes | 31/32 artifacts byte-identical to `35c62ff2`; only Ledge Room `size` changes |
| Serial VICE | 43/43 in nine files, including the 28-update win and fresh/held-fire tests. A separate exact-artifact replay matches five seeded left/right bound and simultaneous-input cases on both PRGs. |
| Frozen isolated ST-10 | Fails solely at `1211 <= 1106` |
| Oracle authority | One new cost-fixture entrant; 1,215 B incumbent stays feasible. Four winner checks move under AR-10. No other assertion in a pre-existing oracle changes. |

The stock and latch-444 native runs match all 134 capture-prefix observations
and nine initializer values in order, normalizing the private BSS operands
that moved down four bytes. Both handoff states match through `main`: 546
clocks after `SYS` stock, and 595 interrupted. The retained handler enters
at `SYS+466`, consumes `$81` once and makes the same DDRA transition
`$A7 → $87 → $84`; the stock entry still leaves `$A4`. Successor trace
SHA-256 prefixes: `8a476754…` stock, `e3cfb267…` latch-444.
VICE-verified / hardware-unverified.

The [calibrated cadence replay](39-resident-initializers-result.md#interim-cadence-on-the-1215-b-prg)
was repeated on the exact 1,211 B PRG, with the seed at its linked
`playFrame` (`$0C51`). It matches the earlier 96 accepting `$D012`
reads and 24 `$DC00` sample clocks. Both enemy directions and two airborne
updates execute. Stock IRQ fully covers the only two missed line-251
windows (frames 160 and 226); foreground resumes at `$09C4` in both
cases. Trace SHA-256 `04488c0f12bb1b41398206e6ec796f449dd3971713105f0949734067938bbb73`.
The 7.3.3 gate remains open for the final parity artifact.

Independent correctness, SFA/ABI, platform and machine-code reviews found
no new defects in the bounded rewrite. Remaining whole-program debt is
tracked by DEF-21, with the code placement and observer work on #247/#248.

Spec 4.0, Ledge Room source and manifest, both assembly twins and the
frozen ST-10 remain unchanged. AR-13/14, expert 2.0.4 with content
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, PAL NMOS 6510, stock KERNAL
901227-03 and VICE 3.10.
