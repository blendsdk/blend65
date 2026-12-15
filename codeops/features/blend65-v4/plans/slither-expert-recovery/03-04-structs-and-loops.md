# Structs and loops: Slither expert-cost recovery

## Overview

Build nested literals and returned aggregates in their final destination when that is provably
safe, and generalise pointer induction and borrowed fill. Decisions: AR-12, AR-13.

## Architecture

### Current Architecture

Direct construction exists for restricted returned locals
(`semantic/returned-local-destination.ts:126–447`); other literals are built in temporaries and
copied. Pointer induction admits one loop shape with a byte counter and no wrap
(`lower-induction.ts:139–420`); borrowed fill is selected only in `none` and all-or-nothing
(`borrowed-fill-loop.ts:160–537`).

### Proposed Changes

1. **Direct construction (AR-12).** Write fields straight into the destination when the
   destination is disjoint from every source read of the literal, not IRQ/NMI-visible, and
   evaluation order and partial-initialisation behaviour are unchanged; otherwise stage as today.
2. **Eligibility matrix (AR-13).** Extend induction to word counters (with page carry), `break`/
   `continue`, early exits and nonzero base offsets; zero-trip loops keep their guard; checked-index
   failures keep their order. Each loop is validated and falls back on its own.
3. **Borrowed fill** in optimized modes per loop, not per program.

## Integration Points

`machine/lower-aggregate*.ts`, `semantic/returned-local-destination.ts`, `machine/lower-induction.ts`,
`machine/borrowed-fill-loop.ts`.

## Error Handling

Ineligible shapes use the existing lowering; no new diagnostics.

## Testing Requirements

ST-13..ST-16.
