# Storage sharing: Slither expert-cost recovery

## Overview

Give optimized candidates and the optimized proof reference the same value-scoped temporaries and
covered locals that published canonical builds already have (T-339), so optimized private storage
is never larger than `none`'s. Decisions: AR-10; carried finding "optimized builds keep
whole-function lifetimes".

## Architecture

### Current Architecture

`storage/selection.ts` narrows only when `narrowLifetimes` is set (published canonical builds); size
candidates narrow temporaries after `coveredBindingRequests`; the proof reference keeps declared
lifetimes because observers assumed one owner per home. Narrowing the reference before AR-10 made
143 observer tests reject and grew a size payload 701 → 1,855 bytes.

### Proposed Changes

1. Repair the storage gaps 2.1's witnesses demonstrate, candidate-first against the unchanged proof
   reference. Narrow the reference only for a named witness that needs it (measured 2026-12-16: narrowing
   it alone or with candidates gains nothing on Slither and regresses an input-library program).
2. Keep every T-339 proof obligation: value-scoped occupancy with derived values, calls at every
   occupied position, no address-forming access, accesses executing in their attributed source
   block (`storage/lifetime-narrowing.ts`).
3. Remove the empty-frontier rebuild in `services.ts` once the reference itself is narrowed; keep
   `betterCanonical` only if a second form is still produced.
4. Address-formed locals. Today any address-forming access keeps a local's declared (whole-function)
   lifetime, so two such locals never share a byte even when the first is dead before the second is
   defined. Narrow such a local when every formed address is consumed by a raw access or a call
   argument before the local's last use and is never stored, returned or captured. Its occupancy then
   covers those uses (AR-19: the address finds the object while it is live). Any other address flow
   keeps the declared lifetime. Witness: ST-23.

## Integration Points

`storage/selection.ts`, `services/size-selection.ts` `closeCanonicalStorage`, `services/services.ts`
fallback.

## Error Handling

Unchanged: a narrowing that cannot be proved keeps the declared lifetime.

## Testing Requirements

ST-7, ST-8; size-observer suite unchanged in outcome; `optimizer-exact-output` sizes no larger.
