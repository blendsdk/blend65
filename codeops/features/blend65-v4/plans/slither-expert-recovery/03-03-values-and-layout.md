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

> Revised 2026-12-23: item 1 is one general rule, "deliver a value to its only destination", inside the
> existing copy forwarding on the symbolic program, for locals, record fields, results, operands and
> parameters. It replaces a separate argument mechanism at lowering. See task 3.2.

1. **Direct operands.** Lower a binary operation whose operands are side-effect-free reads (fixed
   addresses, homes, constants) straight from the sources, without parking them; argument values go
   straight into the callee's parameter homes when no later argument evaluation can clobber them.
   Storage conditions (SFA design check 2026-12-22, SF-321..SF-323). An argument may be written early only
   when its parameter storage is protected from the first byte written until the call:
   - the store uses the storage copy that the consuming call selects, also per interrupt root and depth;
   - the callee keeps owning the parameter; the caller adds an occupancy for it that names the call, the
     bytes, the writes and the region, and that survives and is validated in every storage closure;
   - conflicts cover the operation's own operands, other pending arguments, other caller storage used in the
     region, and everything reachable from calls in it, helpers included;
   - a call that reaches the same callee, a join or back-edge inside the region, and a multi-target indirect
     call keep the temporary;
   - the closed result is compared by the mode's rule, and the version with temporaries stays available.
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
