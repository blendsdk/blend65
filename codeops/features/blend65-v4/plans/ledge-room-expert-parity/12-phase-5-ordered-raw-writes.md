# Phase 5 — Ordered screen and Color RAM writes

Baseline: `40f1a952`, complete public `size` PRG 1,729 B, SHA-256
`ede3def72c6235b4debe979b967051a9fa124d7b5ab0964e057bbc88af65e337`.
The 337 B compiled drawing routine reconstructs each raw address through
word addition and the ordinary indirect pointer. The matched expert drawing
region is 145 B, including setup and work outside the three loops.

On the same compiler baseline, returning `size` fixtures for the 40-cell
ground row and the 1,000-cell paired clear select the canonical path at
700 B and 733 B respectively. Their assembled inner loops reload both
pointer bytes on every iteration; a native indexed store alone is not
evidence that the loop avoids full-width address reconstruction.

## Address forms

Independent semantics review found both candidates legal under Specification
4.0 [Chapter 12](../../../../../spec/12-intrinsics.md#31-memory-access)
(lines 174–183) and [Chapter 11](../../../../../spec/11-memory-model.md)
(lines 110–113 and 159–165).
Each runtime store still uses one pointer in the two-pointer candidate. Its
distinct screen and Color RAM address streams may use separate invocation-private
pairs, subject to complete simultaneous SFA allocation and entry capture.
The page-specific form uses fixed page bases and a byte index to enumerate
the same addresses. The source induction remains an unsigned word.

On the PAL NMOS 6510, both encodings must prove the discarded store read
and final write. For the aligned fill bases both address the same
screen byte or Color RAM nibble. A generalized proof based only on the final
write would miss the CIA1 ICR read at `$DC0D` on `STA $DCFF,X` with
`X=$0E`, even though the final store goes to `$DD0D`.

| Disposable ACME 0.97 encoding | Loop bytes | Loop-local pointer bytes |
|---|---:|---:|
| Three absolute-indexed full pages and one absolute-indexed 232-cell tail | 56 B | 0 B |
| Two page-aligned indirect-indexed streams with an 8-bit index and page advance | 37 B | 4 B |

These are assembled loop bodies, including their initialization and terminal
comparison. They exclude caller and startup code, branch changes outside the
loop, final alignment and any change to borrowed-ZP capture. The incumbent has
10 allocated ZP bytes (`[$02,$0C)`), with one general pointer pair overlaid
with unrelated function homes. A second pair is a simultaneous constraint,
so a local 19 B difference does not predict the smaller complete PRG.
The incumbent has only 2 B of fill before its aligned art. If preceding code
shrinks by less than 62 B and nothing else moves, the fill absorbs the entire
change. Compare the row trial independently, then reclose it with the fill
before judging its complete-artifact effect.

Review authority: qualified frozen expert `2.0.4` at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, SFA **Zero-Page Allocation**
and **Final Storage Closure**, IL **Memory Effects and Volatility**, MOS
**Bus-visible accesses** (`MOS-HW-1976`, `VICE-TEST-EF8E8EFE`).

## Closed candidates

| Construction | Complete PRG | `drawRoom` | Pre-art fill | Resident RAM |
|---|---:|---:|---:|---:|
| Phase 4 incumbent | 1,729 B | 337 B | 2 B | 1,816 B |
| Native indexed rows only | 1,729 B | — | — | 1,812 B |
| Native indexed rows and absolute-indexed clear | 1,665 B | 239 B | 36 B | 1,748 B |
| Disposable two-pointer clear with the same rows | 1,665 B | 220 B | 55 B | — |

`size`, `balanced` and `speed` select the 1,665 B absolute construction,
SHA-256 `243ba08dbea56bdd6e8610b1bab7180026236445d41d078981183102acbbfb3a`.
ZP/stack/scratch are unchanged at **10/6/0 B**. `none` is still 2,335 B,
SHA-256 `c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327`;
the earlier optimized, retained-restore and canonical fallback paths stay
available. Whole-path `program.entry-to-return` timing remains unknown.

The pointer probe runs the actual interference, storage, branch and layout
owners on two simultaneous drawing-lifetime pairs. Color lands at `$02–$03`
and screen at `$04–$05`, with an explicit lifetime interference edge. Both
constructions keep the same nine unique borrowed captures, `$03–$0B`, and
the 410 B entry. The final provisional read and effective write envelopes
agree for both pointer streams, each of the three full pages and the tail.
Both tested pointer placements assemble to SHA-256
`37d4c4e7bea66d65cb917fc2372a8bff8d310ddfb5d177eab604dc5b121361d2`.
The 19 B code saving becomes 19 B more fill. Keep the absolute form: it ties
in complete size, needs no pointer homes, and issues fewer nominal foreground
cycles in the clear. The pointer measurement is a disposable closed cost
comparison; it is not an admitted runtime candidate.

## Exact emitted cost

The selected clear at `[$0A3F,$0A77)` is 56 B and **19,462 nominal CPU
clocks**, with no added taken-branch page penalty in its exact placement.
The standalone two-pointer loop is 37 B and **25,058 nominal clocks** under
the same branch assumption. Neither result is elapsed PAL timing; VIC bus
stalls and the retained KERNAL IRQ can intervene.

The two rows each use 22 B for setup and comparison and 19 B for the indexed
store and the retained word update. The 82 B total compares with 20 B in the
expert row pair, a **62 B residual**. The tested word observers keep 40 and
16. The selected Room keeps the low-byte load and word update on both rows;
the expert keeps its counter and the tile byte in registers. This difference
is a bounded input to the later residual measurement, not a phase claim of
local or whole-program parity.

ACME reassembles both production images byte-for-byte. The startup still has
149 instructions in `[$080D,$09A7)`. Across the 410 text bytes only 58
private snapshot and nine global-initializer relocation operands change.
The four identical 64-byte sprite frames move from `[$0DC0,$0EC0)` to
`[$0D80,$0E80)`. No loaded restore reappears. The next earlier art boundary
needs 28 more pre-art bytes recovered from the absolute candidate, or nine
more from the disposable pointer candidate under the measured layout.

## Tests and proof hardening

The two independent, additive ST-09 files freeze at
`4e551aa8e24d644e69023be7e9854ca30ec5fd11c80cc4b3a12d6bf5ca0d6097`
(public) and
`6e829ddbacab2cafe02262dca18d7a979058ff1969893299b3fa714ba0bdd18a`
(native). The required baseline REDs exposed address reconstruction at both
isolated row sites and the clear boundaries. Before freeze the author
calibrated ACME mnemonic width hints and overlapping lexical loops, and
used explicit word bases in the isolated native row stimulus. All 23
native baseline behavior controls passed. The staged public Room witness
failed on the remaining reconstructed clear after the row trial.

The affected checkpoint passed **3,038 compiler** tests with two existing
skips, **89 integration** and **48 serial VICE** cases. The public ST-09
file passed 21/21. The final observer guards were verified separately:
three real-closure mutations distinguish a redirected row LDX, a return
that enters page setup, and a branch that skips the word reset. Build and
typecheck pass; these guards retain the exact 1,665 B output.

The post-fix public slice passed **22/22**, and the final serial VICE slice
passed **28/28**: all 23 ordered raw-write cases plus winning playthroughs
for all four public modes and the unchanged historical twin.
Rebuilding the exact native stimuli identifies `:ordered-screen-fill` at
1, 255, 256, 257, 768 and 1,000 cells; the zero-trip fixture uses canonical
lowering. The live-exit stimulus uses `:raw-ordinal-rows` and produces
40 and 16 in VICE.

## Exact stock and retained-NMI replay

The 1,729 B and 1,665 B public PRGs entered SYS at clock 2,970,597. Under
both stock and CIA2 latch-444 seeds, the paired traces match 122 entry
capture/use events and nine global initializer stores, including state and
elapsed clocks. Stock DDRA reads `$A7` at +456 and writes `$A4` at +466.
The retained NMI writes `$87` at +487; the entry reads `$87` at +507 and
writes `$84` at +517 in both runs of that seed.

Both pairs match 2,164 ordered application effects, including the independent
2,000 interleaved writes and sprite pointers normalized to their verified
64-byte frame contents. Faster initial drawing starts the first four-wait
group earlier: baseline `(158,159,161,162)` and selected `(152,153,154,155)`.
Eight samples each follow four accepted waits and occur in their fourth
frame. The only omitted physical frame is 160. In each trace one stock IRQ
covers its full line-251 observation window, with the same `$09DA` active
poll immediately before and after the IRQ. These observations establish
cadence and entry equivalence, not cycle-identical gameplay or an unrestricted
firmware timing, reentry or aggregate-stack bound.

| Seed      | Phase 4 raw trace SHA-256                                          | Phase 5 raw trace SHA-256                                          |
| --------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Stock     | `7247c90e2b2d519de183384d3af480e69aee1d4a079896301a8ffe55330a5a80` | `36ca8ac82e6cc233c14ed38c279a508bc6e77f5fb51d327cd996fa94ba454f06` |
| Latch 444 | `ca9124de15763d2fdd9c2c7944406cae32a2c66fd65284ba759f97759416b0c8` | `b801af2675f9eb7df7ac92ec95339f14af35411d94601a1d43a04ca18baf0906` |

Evidence is **VICE-verified / hardware-unverified**. The production best is
still **559 complete bytes over** the independent 1,106 B reference.
