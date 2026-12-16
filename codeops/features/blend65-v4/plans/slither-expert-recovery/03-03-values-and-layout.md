# Values and layout: Slither expert-cost recovery

## Overview

Remove copies that the expert would never write, and lay loops out with the body on the
fall-through path. Decisions: AR-11; carried finding "value oracle".

## Architecture

### Current Architecture

Copy forwarding runs on the symbolic draft before storage projection
(`optimization-cleanup.ts:1034–1079`). Copies whose two ends only meet after allocation
(`LDA $08E6; STA $08E6`) survive. Operands are parked in temporaries before use (`peekw` results).
Loop bodies follow the tail and are entered by `bcs; jmp`.

### Proposed Changes

1. **Direct operands.** Lower a binary operation whose operands are side-effect-free reads (fixed
   addresses, homes, constants) straight from the sources, without parking them; argument values go
   straight into the callee's parameter homes when no later argument evaluation can clobber them.
2. **Allocation-aware cleanup (AR-11).** One step after binding and before final layout removes
   self-copies and dead store/reload pairs, with explicit A/X/Y/N/Z/C/V liveness, volatile and
   interrupt preconditions. It only removes instructions; layout, branch costs and proofs are
   recomputed once after it. Witness (machine-code audit MC-902): the two-record known-Y program's
   `main` emits `LDA $C300; STA tmp; LDA tmp; STA object` for each field initialiser; expected
   `LDA $C300; STA object` (saves 6 B / 8 cycles with an absolute `tmp`, 4 B / 6 cycles in zero page).
3. **Loop layout.** Place the loop test at the bottom with the body on the fall-through path
   (rotated loop), using the existing block-layout and branch-repair passes; keep the guard for
   zero-trip loops.

## Integration Points

`machine/lower-arithmetic.ts`, `machine/lower-call.ts`, `machine/bind.ts`/`services/shared-storage.ts`,
`machine/block-layout.ts`.

## Error Handling

A removal whose preconditions are not proved is skipped; nothing is terminal.

## Testing Requirements

ST-9..ST-12, including both RED value oracles becoming GREEN.
