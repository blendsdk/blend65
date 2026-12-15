# Arithmetic: Slither expert-cost recovery

## Overview

Replace the hard-coded constant multiply cases with one general method and close the other
arithmetic special cases. Decision: user, 2026-12-14 (general multiply); AR-11 (flag liveness).

## Architecture

### Current Architecture

Lowering special-cases multiplication by 3, 5, 7, 10, 255 and 320; other constants call a helper.
A variable shift ignores a proved `% n` bound; `b ? 1 : 0` materialises a branch; a zero-page byte
local increment uses `LDA; CLC; ADC #1; STA`.

### Proposed Changes

1. **General constant multiply.** For byte and word results, choose the cheapest shift/add/subtract
   sequence for any constant (binary and signed-digit decompositions, bounded search), compared by
   the mode's cost; fall back to the helper only when it is cheaper. The existing special cases are
   deleted and become test witnesses.
2. **Bounded variable shift.** Use a proved range (`x % 8`, masks, comparisons) to select a short
   loop or table without the general guard.
3. **Boolean to byte.** Materialise a comparison result from the carry or zero flag without a branch
   where flag liveness allows.
4. **INC/DEC.** Use `INC`/`DEC` on byte homes when A, C and V are not live afterwards (AR-11).

## Integration Points

`machine/lower-arithmetic.ts`, `machine/lower-variable-shift.ts`, `machine/lower-boolean-branch.ts`,
`machine/lower-scalar.ts`.

## Error Handling

No new diagnostics; unproved ranges keep the general lowering.

## Testing Requirements

ST-17..ST-20.
