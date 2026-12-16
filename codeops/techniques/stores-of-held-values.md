# Technique: skip stores of a value memory provably already holds

> **Status**: Proposed · **Studied**: 2026-12-16 (source reading only; LLVM `main` as fetched that day,
> Oscar64 1.32.273, cc65 2.19)

## Problem

A program fills a buffer with a constant (typically zero) and later stores that same constant into
some of its bytes, for example the high bytes of 16-bit values that fit in one byte. With no write in
between that can change those bytes, the later stores are redundant. The same holds for `LDA x; STA x`
with no possible write to `x` in between. An expert simply does not write these stores.

## Blend65 today

A test harness pattern (clear a 512-byte buffer, then store 26 word results whose high byte is zero)
emits `LDA #0; STA buffer+2k+1` for every word: about 130 B in one routine. Nothing tracks the fill's
contents after the loop.

## Comparative evidence

| Compiler | Where | How | Preconditions / limits |
|---|---|---|---|
| LLVM | `DeadStoreElimination.cpp:2429–2486` `eliminateRedundantStoresOfExistingValues`; `:2332–2404` `storeIsNoop` | Removes a store equal to the earlier write when that write is an identical store or a `memset` fully covering it with the same byte; also a store of a value just loaded from the same place | No read clobber in between; not volatile/atomic; **only the single nearest write is examined** (`:2446–2451`), so a second store into the region defeats it |
| LLVM | `EarlyCSE.cpp:1606–1629` | Removes a store of a value loaded from the same pointer in the same memory generation | Any write in between ends it |
| Oscar64 | `InterCode.cpp:18511–18569` `ReplaceCopyFill`; `:14571–15135` `LoadStoreForwarding` | Recognises a byte-fill self-loop; uses the fill fact to fold later loads to constants; deletes a store of a value just loaded | Fill facts serve loads only; any overlapping store discards the whole fill fact (`:1247–1256`); memory-mapped stores flush everything |
| Oscar64 | `NativeCodeGenerator.cpp:4619–4625` | `STA zp` dropped when the zero-page cell already holds A's value | Zero page only; absolute contents not tracked |
| cc65 | `coptind.c:1135–1331` `OptDupLoads`; `reginfo.h:59–68` | Drops `STA zp` into a few compiler registers that already hold the value | No general memory, no fill facts, no facts across loops |

None removes later constant stores into a buffer cleared by a loop: a place for Blend65 to beat them.

## Match / applicability

A store of constant `v` (or of a value loaded from the same address) to byte `b`, where every path
from the last write to `b` reaches the store without any write that may change `b`, and that last
write stored `v` (a counted fill with exact range and value, or an earlier identical store).

## Blend65 constraints

- Keep a per-byte known-value fact for an exactly known fill range; a later write removes only the
  bytes it may change (not the whole region).
- Never for MMIO, volatile or device-visible memory, or bytes an interrupt handler may write (handler
  write sets come from whole-program effects); a call kills the bytes its effects may write.
- Facts entering a loop survive only for bytes the loop body cannot change.
- Runs on final placed addresses or proved symbolic places; it removes instructions only, then flags
  and register liveness must still hold where the removed `LDA` value was used.

## Profitability

Each removed `LDA #v; STA abs` saves 5 B / 6 cycles (3 B / 4 cycles if A already holds `v`). Never
increases cost.

## Counterexamples

- A raw `poke` or a pointer store into the buffer between the fill and the store (may-alias).
- The buffer is an MMIO window or written by an IRQ handler.
- A call whose effects may write the buffer.
- A fill whose trip count is not exactly known.

## Witness and oracles

Non-workload program: clear a placed 256-byte table, store word results with zero high bytes into it,
plus variants with an intervening `poke` into one slot and with an IRQ handler writing the table.
Behaviour oracle: final table contents in serial VICE, including the handler variant. Assembly oracle:
no high-byte stores in the plain variant; the store kept for the poked slot and for the handler case.

## Owner

Task 3.4b (`99-execution-plan.md`).
