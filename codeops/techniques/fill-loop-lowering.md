# Technique: recognise fill loops and lower them by exact cost

> **Status**: Proposed · **Studied**: 2026-12-16 (source reading only; Oscar64 1.32.273, LLVM and the
> llvm-mos fork `main` as fetched that day, cc65 2.19)

## Problem

A counted loop that stores one constant into consecutive bytes (`for i < n: buf[i] = 0`) is a fill. A
general loop lowering rebuilds a 16-bit pointer or index on every trip; an expert uses a page loop
(`STA (zp),Y; INY; BNE; INC zp+1`) or `STA abs,Y` with a `DEY/BNE` count, chosen by size and speed.

## Blend65 today

Clear loops over placed arrays and borrowed array parameters compute `base + counter` into a
zero-page pointer and test a word counter every trip; in one routine the `size` form also copies the
counter through two temporaries per trip. `borrowed-fill-loop.ts` recognises one borrowed shape and
is selected only in `none` (task 4.4).

## Comparative evidence

| Compiler | Where | How | Preconditions / limits |
|---|---|---|---|
| Oscar64 | `InterCode.cpp:18511–18576` `ReplaceCopyFill` | A 4-instruction self-loop (store constant through a pointer, step by 1, compare, branch) becomes an internal fill of `end − start` bytes | Constant byte, constant start and end in one memory class; ascending stride 1; no volatile check; index-counter loops only if earlier passes made them pointer walks |
| Oscar64 | `NativeCodeGenerator.cpp:9034–9385` `FillValue` | Lowers a fill by size and address kind: unrolled stores, `DEY/STA abs,Y/BNE`, several `STA abs,Y` per page, or a pre-biased `(zp),Y` page loop with no separate tail (`:9211`, `:9345–9357`) | Unroll limits depend on size/speed options |
| LLVM | `LoopIdiomRecognize.cpp:405–470` `isLegalStore`, `:958–1006`, `:1090–1235` | Affine unconditional byte-splat store with no other access to the range becomes `memset` | Not volatile; constant stride; loop-invariant value; store dominates exits |
| llvm-mos | `MOSLegalizerInfo.cpp:1988–2041` | Small memsets unrolled (6/8/16 B limits), larger ones call a runtime `__memset` | No inline loop form |
| cc65 | `libsrc/common/memset.s:22–91`; `stdfunc.c:613–760` | Runtime memset with a two-half page loop; inline `STA x,Y; DEY; BPL` for constant counts ≤ 256 | No loop recognition |

## Match / applicability

A counted loop whose only memory effect is an unconditional store of a loop-invariant byte to
`base + i` (constant stride 1, or a proved constant stride), exact trip count, `base` a placed object,
a fixed borrowed address, or a borrowed pointer, and no other access to the range inside the loop.

## Blend65 constraints

- Never for MMIO, volatile or interrupt-visible ranges (store order and count are observable).
- The lowered fill's counter and pointer homes are function storage closed by SFA.
- No linked runtime by default: a shared fill routine is only an outlining result
  (`outlining.md`), chosen by whole-program cost.
- Checked indexing keeps its failure order.

## Profitability

Choose by exact bytes/cycles among: unrolled `STA abs` (tiny n), `LDY/STA abs,Y/DEY/BNE` (n ≤ 256),
several `STA abs,Y` per page (constant base), pre-biased `(zp),Y` page loop (any base, no tail). For an
8,000-byte clear this replaces about 20 cycles per byte of word arithmetic with about 7–8.

## Counterexamples

- A loop that also reads the buffer, calls a routine, or stores a value that varies.
- A fill into a device window or a table an IRQ handler writes.
- A trip count not exactly known.

## Witness and oracles

Non-workload program: clear a placed 8,000-byte buffer, a 256-byte table and a borrowed 300-byte
array; plus a loop that also reads a byte (must not change). Behaviour oracle: memory and guard bytes
in serial VICE. Assembly/cost oracle: page-loop shape and measured cycles per byte.

## Owner

Tasks 4.3/4.4 (induction eligibility, per-loop borrowed fill); this card widens 4.4 from one borrowed
shape to the general idiom with costed lowering.
