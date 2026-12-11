# Compiler proof units

> **Parent**: [Index](00-index.md)

Each unit starts at its [live seam](02-current-state.md#live-owners-and-evidence).
Start with the exact source witness and an independent expectation. Identify
the first rejecting consumer before proposing a change. The narrow
producer-to-consumer boundary below is the implementation budget, not
permission to bypass a rejection (AR-02/04/12).

## T-119 — Single-trip completion

Try to retain the selected counter identity through a straight-line result
and teach the existing linked observer that one execution completed. The
proof binds the effective destination, original trip/order and successor,
and proves live flags, registers and any logical exit state. It is not the
existing “first test elided” fact. Follow callers and startup where the
changed state is live. Keep the existing proof refusal for zero or
uncertain counts, extra entries, alias or effect differences. Gap B stays
qualified. Do not retry generic expansion or #210 discharge as a
substitute for the #209 witness (AR-09; ST-01).

## T-133 — Predicate-proved return

Carry the source-derived dominating-edge fact to the **placed** bridge.
The admissible candidate replaces an exclusively owned, real three-byte
`JMP` with the equivalent result and return. A fallthrough is not an
emitted jump. Prove the return transport, alternate incoming paths,
effects and branch/padding repair; refuse if the complete artifact grows.
This returns to a normal caller. It shares a placement verification
boundary with Room's terminal experiment, not its nonreturning ABI
(AR-02/12; ST-02).

## T-135 — Early argument delivery

Check whether the existing cleanup produces the early store on the
current closed recipe. Bind one reference staging pair to one earlier
candidate store by source occurrence, call/formal identity and placed
home. Verify all other ordered argument and raw/MMIO occurrences.
Prove no intermediate observation or write to that home, including
aliasing arguments and nested or asynchronous calls, and no use of
changed A/N/Z caused by the removed reload. A late store is viable
only if the necessary value and flags survive the actual evaluations.
Do not silently expand the generic positional equivalence checks
(AR-04/12; ST-03).

## T-152 — Cross-join NMI

Use the existing retention, stack and entry owners to prove that each
incoming edge consumes the same logical top slot exactly once. The path
without a source load still needs a proved consume. The join must receive
the same unclobbered byte in A, equal remaining slots/depth, and no
reload or second consume. Derive register saves and reached stack peak
from the final body. Keep fallback for extra entries, unequal depth,
clobbers and unproved interference. Preserve the single CIA2 ICR read,
ordered writes and same-image interrupt return, including status and SP.
Use genuine NMI on **both** arms; the existing forced-true RAM-sample
journey cannot establish this result (AR-02/11; ST-04).

## T-155 — Partial-initializer startup inlining

On the current evidence writer/validator, prove the actual placed inline
stores can be found by source span with truthful ownership, ranges and
availability. Do not invent a function entry or keep dead bytes to
satisfy a lookup. Only consider existing singleton initializer shapes
without discovered storage, helper or effect obligations beyond the
approved stores. Preserve module order, omitted bytes and effectful-call
fallback. If truthful ownership requires a new evidence schema or public
consumer contract, escalate that concrete need while retaining the
incumbent (AR-02/10/12; ST-05).
