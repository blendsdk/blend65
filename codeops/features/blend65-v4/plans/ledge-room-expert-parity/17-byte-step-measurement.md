# Ledge Room byte-update measurement

The public `size` build at `f7841dce` independently reassembled to **1,409 B**.
Five exact byte updates and an earlier art placement produced a disposable **1,397 B**
PRG. The ordinary placement still costs 1,409 B: ten fewer instruction bytes
become ten more fill bytes. The packed probe would leave 291 B to the unchanged
1,106 B reference; the public gap stays 303 B.

## Exact images

| Image | PRG | Fill | Art start | Frame update | SHA-256 |
|---|---:|---:|---:|---:|---|
| Public incumbent | 1,409 B | 3 B | `$0C80` | `$0C04` | `959aa65ee3ccf36268d0861b6be61ca1a6f017858b510cd7bf371ed25cc07d36` |
| Ordinary probe | 1,409 B | 13 B | `$0C80` | `$0BFA` | `9b83aea2afd485fae24542f91342fa633ae4ba12b78e4ba973749d7cdea20bc2` |
| Packed probe, original RAM addresses | 1,397 B | 1 B | `$0C00` | `$0D00` | `5c3cca9402de9e3c1775bd3d4c9ef0dd47fc1075a5a23e68ceece1f5baf65e7b` |
| Packed probe, rebased RAM | 1,397 B | 1 B | `$0C00` | `$0D00` | `9289f25dfe410990bfa12ed4f02f2e8abbbbab59299d275b73de015a29740894` |

Use the public `.asm` from a build of the unchanged Room. Replace the five absolute
`LDA; CLC; ADC #1; STA` or `LDA; SEC; SBC #1; STA` windows below with
`LDX; INX/DEX; STX`, retaining both operands. Rebase the following blocks across
each two-byte reduction. For the packed image, place the five-byte `finishRoom`
at `$0BFA`, one fill byte at `$0BFF`, the 256 art bytes at `$0C00`, and the
116-byte `playFrame` at `$0D00`. Set the placed sprite base in the actor body
to `$30`. The first packed probe keeps the original RAM addresses. For the
rebased probe, move globals and startup state twelve bytes earlier, to
`$0D74` and `$0D7D`. Keep their existing labels and rebase the ten numeric
operands into the two private storage intervals by the same amount.
Assemble with ACME 0.97 `--strict-segments -f cbm`.

| Source update | Incumbent → packed start | Next observation on normal generated paths |
|---|---|---|
| Falling `feet + 1` | `$0B2C → $0B2C` | Returns to `playFrame`; the next call enters `moveEnemy` with `LDA enemyMovingRight`. |
| Jumping `feet - 1` | `$0B49 → $0B47` | The next step reloads X. The old second `LDA` cannot be used to prove A dead in the combined graph. |
| Jumping `jumpSteps - 1` | `$0B52 → $0B4E` | Same-body jump to the same return as the fall. |
| Left patrol `enemyColumn - 1` | `$0B63 → $0B5D` | Fresh `LDA enemyColumn`, then `EOR #18` and `BNE`; the reload overwrites A/N/Z. |
| Right patrol `enemyColumn + 1` | `$0B92 → $0B8A` | Fresh `LDA enemyColumn`, then `EOR #23` and `BNE`; the reload overwrites A/N/Z. |

Each window goes from **9 B / 12 nominal clocks to 7 B / 10 nominal clocks**.
Binary arithmetic produces the same wrapping byte and final N/Z, with the same
one data read and one data write. A, X, C and V can differ. Y, D, I and the
hardware stack pointer are unchanged. NMOS memory `INC/DEC` would add an
old-value write and is outside this comparison. Whole-program timing is unknown.

The placed mainline continuations overwrite the remaining differences before use.
`moveEnemy`'s entry load replaces A, both patrol arms load X before `INX/DEX`,
and the collision and token branches consume only their new flags. The token
path's carry branch has a preceding `CMP`. On both token paths, the called
publication body overwrites X at entry and C/V by its first binary `ADC`, with
explicit `CLC` before that addition. Proof must use the combined transformed
graph and the actual counted return sites. The function-local byte query
rejects live differences at `JSR`; the placed actor caller walk already checks
this kind of exact call and declines unproved interior transfers.

## Runtime and admission boundary

Serial VICE 3.10 replayed the fixed 28-update win for the exact public and both
packed hashes. Three separate directed replays injected `$FF` at each increment
and `$00` at each decrement, one site at a time. At each of the five sites
the monitor observed a load followed by a store, the expected wrapping byte
and N/Z, unchanged Y/D/I/SP, and the expected A/X ownership. The index sequence
preserved incoming C/V. The monitor restored the normal result after each
injection and all three runs reached the win. **VICE-verified / hardware-unverified**
for these cases. No matched stock/latch-444 trace or complete compiler
candidate reclosure has been run for this probe.

The independent design challenge checked the combined placed continuations
from the five windows and preferred this bounded candidate to changing actor
publication again. It also identified the limit of the no-hook interrupt
evidence: a returning resident NMI handler can inspect transient registers or
saved status. A replay under stock firmware cannot establish equivalence for
such a handler. The probe adds no vector write or stock-NMINV entry premise.

Before publication, close the optional `size` alternative from the actual
T-308 incumbent, prove ordinary RAM, live machine state and the selected entry
contract, and retry the existing suffix placement. Independent assembly and
matched serial VICE must cover the exact selected image, including startup,
ordered effects, both actor pointer reads, row bus accesses, word exits 40/16
and the four-wait cadence. The separately feasible public incumbent, control
modes, all other contenders and frozen ST-10 remain pinned.

## Successor ambiguity register

- **AR-P1 (runtime), open:** Does qualification include returning resident NMI
  code whose effects depend on incidental interrupted A/X/P/PC? Recommend
  preserving all source and profile observations and required retained-path
  checks, without extending them to that incidental state. Keep the no-hook
  entry contract, the original source RAM access order and count, and the
  matched stock/latch-444 qualification. If state-dependent external effects
  are in scope, decline this contender; the changed registers already supply
  a counterexample.
- **AR-P2 (exact oracle authority), open:** Add only the independently closed
  packed entrant to the cost fixture. In the cost reversal test, update
  public byte equality and candidate ID, add the strict complete-file comparison
  with the 1,409 B incumbent, and retain all seven older entrants and reversal
  checks. In the actor wrap test, update the selected ID and resolve the actor
  body's end from its own placed extent. `playFrame` moves across the art, so it
  no longer marks that boundary. Keep the 90-byte body, exact relocated pointer
  tail, debug and VICE assertions.

Authority: Specification 4.0, Chapters 04 and 15; Blend65 Expert 2.0.4,
content `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`mos-6502-family.md#status-flags-as-dataflow` (MOS-PGM-1976) and
`6502-lowering-casebook.md` (byte arithmetic). PAL 6510/6569/6581, VIC bank 0,
CIA model 0, stock KERNAL 901227-03 for the measured runs.
