# Phase 6 — Closed drawing and sprite placement

Baseline: `aeffcd81`, complete public `size` PRG **1,665 B**, SHA-256
`243ba08dbea56bdd6e8610b1bab7180026236445d41d078981183102acbbfb3a`.
Selected PAL 6510/6569/6581, CIA model 0, stock KERNAL 901227-03,
ACME 0.97 and VICE 3.10. Authority: Specification 4.0 and expert `2.0.4`
at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`.

## One bounded composition probe

The incumbent uses 36 B of fill and has no earlier 64-byte alignment in its
pre-art gap. In the exact incumbent layout, the last whole, movable function
boundary with an earlier aligned address is `$0CBE`; alignment gives
`$0CC0`. The probe reserves the art there through the existing shared
allocator, which places movable helper code around the art. No search over
multiple placements or functions is performed. The current public output
remains the incumbent until a production construction and verification
close.

| Clear and art placement | Complete PRG | `drawRoom` | Fill code | Loaded fill |
|---|---:|---:|---:|---:|
| Absolute, incumbent | 1,665 B | 239 B | 56 B | 36 B |
| Two pointers, ordinary and preferred Phase 5 placement | 1,665 B | 220 B | 37 B | 55 B |
| Absolute, earlier reservation | **1,631 B** | 239 B | 56 B | 2 B |
| Two pointers, same earlier reservation | **1,626 B** | 220 B | 37 B | 16 B |

With the earlier reservation, 19 B less drawing code costs 14 B additional
fill, for a 5 B net improvement. Both forms use the same nine unique
borrowed captures (`$03–$0B`). The pointer trial uses two simultaneously live
pairs, at `$02–$03` and `$04–$05`, with an interference edge in the actual
closed inventory. The absolute earlier placement passed the existing final
source and storage observers. The geometrically closed pointer probe passed
exact ACME and serial native checks; its production observer remains to be
implemented before it may enter public selection.

| Earlier probe | PRG SHA-256 |
|---|---|
| Absolute | `3e66a4cd95446731d395733e0a0a7f9ad6a2fce0e62606fcc9b6102d650a1c8a` |
| Two pointers | `4e2a82319e2a4fad0666dc93e4b9d55c9197229da4f3d0d91eb7aa6ccb4d76c4` |

## Exact probe behavior

Both relocated images preserve the 149 entry instructions at the same PCs,
410 B. Only the 58 private snapshot and nine global initialization target
operands relocate. The art moves from `[$0D80,$0E80)` to `[$0CC0,$0DC0)`,
byte-identical. Both stock and latch-444 runs compare at the same SYS clock,
2,970,597. Each matches 122 exact startup capture/use events, nine initializer
stores and 2,164 ordered application effects against the 1,665 B incumbent.
Those include exactly 2,000 interleaved clear writes and pointers resolving
to the same sprite frame bytes. Both observe the same eight four-wait groups
and miss only physical frame 160, with full-window IRQ coverage and the same
foreground polling site active before and after the IRQ.

| Probe | Seed | Incumbent trace SHA-256 | Probe trace SHA-256 |
|---|---|---|---|
| Absolute | Stock | `8da1f23257948330acec8068c06f2922c9b9adcdf375b009c073609e2829d975` | `a12bae52044878b07c3e34c2bb0e085be8a01026c9b1939c3d08aa485c8659c9` |
| Absolute | Latch 444 | `00f86a634b3fcdc0f4570ad5f9011fde8114abbdc2fad95d5baa6df06dcb97df` | `578387f7d4f970016e21228fff26d3a611d3720a669b06f536e40d1f5778dcd8` |
| Two pointers | Stock | `d8a4ea20399a5821e0044431c8a099ba00d65391ed503d0ee8ec5d16a53c1006` | `73dc0097c41060b1e31f4caeeada7ea4b8a698418ad8078d6b440e4075e990e8` |
| Two pointers | Latch 444 | `0bf0be9a838e2f7cb7d026119319cd4aabfc7d1754c86df334890b95856196c7` | `5562b87cdf533a2b52b5d32571e346158a61728de4f73e78459e088a5fe6e82a` |

These are **VICE-verified / hardware-unverified** disposable comparisons.
The 1,626 B result is still **520 B above** the qualified 1,106 B reference.
Measured neutral replay does not settle the public whole-path timing term.

## Public candidate

The production pointer loop seeds both page bytes before its first store and
jumps back from a separate wrap block. Its page-byte stores are outside the
per-cell back edges. This preserves the existing indexed-loop oracle. The
final version is four bytes larger than the disposable loop and uses four
fewer loaded fill bytes at the same reservation, so the complete size is
unchanged. The public decisions report payload lengths; the independent ACME
file comparison includes the two-byte load address.

| Public contender | Complete PRG | `drawRoom` | Fill code | Loaded fill |
|---|---:|---:|---:|---:|
| Absolute, incumbent | 1,665 B | 239 B | 56 B | 36 B |
| Two pointers, ordinary | 1,665 B | 224 B | 41 B | 51 B |
| Absolute, earlier reservation | 1,631 B | 239 B | 56 B | 2 B |
| Two pointers, earlier reservation | **1,626 B** | 224 B | 41 B | 12 B |

`size` selects the last row. `balanced` and `speed` retain the same validated
baseline with `program.entry-to-return` unknown; no timing win or tie is
claimed. Their three PRGs are byte-identical:
`68bc88233107c6f3eedf3831da496e532dd0e7453452afef5ad41b94f85f71d3`.
`none` remains **2,335 B**,
`c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327`,
outside the optimized comparison.

The final load interval is `[$0801,$0E59)`. The preceding protected code
and `finishRoom` fit before art at `[$0CC0,$0DC0)`; `playFrame` is the 153 B
relocated helper at `[$0DC0,$0E59)`. CPU globals occupy `[$0E59,$0E62)`,
the 58 B snapshot `[$0E62,$0E9C)`, and function RAM `[$0E9C,$0EA4)`.
The Color RAM pair is `$02–$03`; screen is `$04–$05`. Both are closed before
emission, have a simultaneous interference edge and overlay only dead
function homes. The nine unique borrowed bytes `$03–$0B` and 410 B entry
are unchanged. Reported ZP / resident RAM / stack / scratch are
**10 / 1,709 / 6 / 0 B** (previously **10 / 1,748 / 6 / 0 B**).

The exact 41 B clear has three relative branches. Their post-operand PCs and
taken targets are `$0A58→$0AB5`, `$0A5C→$0A4D`, and `$0A60→$0A4D`. All stay
on page `$0A`. The instruction cost is **25,060 nominal cycles**, including the
three wrap JMPs, versus **19,462** for the Phase 5 absolute loop. These counts
exclude the surrounding row work, VIC bus arbitration, and interrupts.

## Verification of the exact public bytes

Independent ACME 0.97 reproduces both public binaries. The final startup
still executes the same 149 instructions at the same PCs. Exactly 58 private
snapshot and nine initializer operands relocate, and the 256 art bytes match.
The stock and latch-444 public VICE pairs match 122 timed startup
captures/use events, nine initializer stores, 2,164 ordered application effects,
and eight four-wait groups from the same SYS clock. Frame 160 is the only
miss, covered by one traced stock IRQ with the same poll active on both sides.
The frame's line-251 read window is cycles 3,160,773–3,160,836; the selected
stock IRQ spans 3,160,697–3,160,903 and the latch-444 IRQ spans
3,160,696–3,160,902. The foreground poll on either side is `$09DA` in both runs.

| Seed | 1,665 B public trace SHA-256 | 1,626 B public trace SHA-256 |
|---|---|---|
| Stock | `54c0e7973ad3418d2746ef954bb2325b9b3ed77cbcb90c604fd611ce75d1f9b7` | `5423f42e3fbb49552f9fe4fb5b2dfa8d2d9d612e1985f82b26adb7817ecfb7c6` |
| Latch 444 | `4826703c5430601219e1986ff5c60b697edd98c590293dc6aa86e2f28a72e3ec` | `f0142d934812a7197748563c5512a170ae9a660dcdb45a94f1e872c2909292c6` |

The additive independent public ST-07 file has SHA-256
`2b6b6a9e986c556830e6c9488d27da3b9e27d7f7a1aab6a42cecec12a1882491`.
It checks minimum complete bytes, independent assembly, fresh-build identity,
mode attribution, fixed placement and source-attributed selector escape.
An implementation mutation that increments the Color RAM pointer low byte
in place of its high byte is rejected by the final observer.
The [integration cost reversal](../../../../../test/rd05/vic-sprite-cost-reversal.impl.test.ts)
independently assembles three real contenders. The ordinary pointer body has
15 B fewer instructions than the earlier absolute body, but 49 B more fill,
so its PRG is 34 B larger. The composed pointer body has 10 B more fill than
the earlier absolute body but wins by 5 B. The test reconciles all three with
the public candidate vectors and compares the selected bytes with ACME.
Dropping only the composed entrant from a disposable compiler publishes
1,631 B and fails that equality, after all three assembler checks pass.

The bounded checkpoint passed build, typecheck, 2,495 compiler tests (two
existing skips), 166 integration tests, the separate integration companion,
and 69 serial VICE tests. The combined command reached its time limit after
five VICE files passed. The other three files passed in a separate serial
run; no completed group was repeated. The integration companion runs directly
because the selector treats its test-support path as unknown; the production
changes were already classified and exercised by the affected checkpoint.
It does not change the runner or introduce a production dependency.
