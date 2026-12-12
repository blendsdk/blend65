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
In Phase 1, identify a public source, profile and mode whose linked baseline
actually emits the three-byte `JMP` for the qualifying predicate. Freeze
the positive only after inspecting that bridge; if no such public witness
is found, block this unit. Keep the historical #133 fallthrough as the
no-growth refusal control, alongside alternate incoming paths.
The admissible candidate replaces an exclusively owned, real three-byte
`JMP` with the equivalent result and return. A fallthrough is not an
emitted jump. Prove the return transport, alternate incoming paths,
effects and branch/padding repair; refuse if the complete artifact grows.
This returns to a normal caller. It shares a placement verification
boundary with Room's terminal experiment, not its nonreturning ABI
(AR-02/12; ST-02).

## T-135 — Early argument delivery

Check whether the existing cleanup produces the early store on the
current closed recipe. In Phase 1 choose the viable route before freezing
the shape oracle: early retargeting, or late delivery with the sampled
value held in a register. In either route bind one reference staging pair
to the single candidate store by source occurrence, call/formal identity
and placed home. Verify all other ordered argument and raw/MMIO occurrences.
Prove no intermediate observation or write to that home, including
aliasing arguments and nested or asynchronous calls, and no use of
changed A/N/Z caused by the removed reload. A late store is viable
only if the necessary value and flags survive the actual evaluations.
Prove that a negative with an interim home access or a flag use reaches
the final delivery guard and refuses there. Keep upstream alias and
interrupt refusals as separate controls.
Do not silently expand the generic positional equivalence checks
(AR-04/12; ST-03).

The [reversed-argument case](00-ambiguity-register.md#ar-p20-runtime--t-135-preserve-observable-final-argument-status)
also reaches shared cleanup on the optimized canonical path. Guard the
last surviving flag producer there before qualifying the independent
Closed/Original nested-result change. Keep the two frozen status tests
separate from the six-byte cost target.

For [late nested delivery](00-ambiguity-register.md#ar-p21-runtime--t-135-late-delivery-of-a-nested-byte-result),
require the canonical result demand in the selected original inventory
and its absence from projected requests and homes. Bind each first stage
independently. The physical receiver must overwrite A/N/Z before use
on both sides. Check the [interim raw read](00-ambiguity-register.md#ar-p22-runtime--t-135-later-raw-read-of-an-early-formal)
separately, including canonical fallback. An input read that samples an
early store violates the source contract even when the read count and
order remain correct.

For shared cleanup, prove the complete intervening byte footprint
before moving a formal store, including the actual reserved ranges,
all initial and late demands and any other surviving argument deliveries.
For an unresolved effective address or observer, retain the incumbent
instructions and relevant physical placements. Restoring a symbolic
marshal alone can change a later input. The approved [fixed-address
placement extension](09-proof-unit-evidence.md#ar-p24--applied-fixed-argument-protection)
also requires separated outputs and startup captures. A contradictory
projected proof is terminal; an unsupported source shape keeps ordinary
delivery (AR-P24/27/28).
The [retained-status veto](00-ambiguity-register.md#ar-p23-runtime--t-135-retained-interrupted-status)
separately excludes the optional 130-byte replacement under the current
contract.

The [retained-stage counterexample](00-ambiguity-register.md#ar-p24-runtime--t-135-retained-stages-can-overwrite-raw-inputs)
requires the same physical check for a surviving stage. Check its
actual shared placement after relocation, even if the only intended
change was to preserve flags. Distinguish a known literal collision
from an address chosen at run time. Keep a proved-disjoint incumbent
when a new stage would expose changed state to a retained handler.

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
journey cannot establish this result. Before RED, record the target and
excluded modes and the independent expert costs for each arm on all four
cooperative profiles. Include linked branch/page penalties, wrapper,
entry and return terms in the same scope on both sides. A lower stack
figure for this bounded generated entry does not bound the unrestricted
external aggregate or firmware completion (AR-02/11; ST-04).

Apply the expert interrupt-route completion gate to the packet. `CROSS_JOIN`
uses the callback-only exclusive cooperative NMINV route. Verify actual
variant reachability, generated D-clear entry, complete P/D/PC restoration
by `RTI`, A/X/Y and SFA interference, and the original source acknowledgement
and vector publication/removal contract. Retain banking visibility and
coherent predecessor capture and storage through every live restore or
chain use. The NMOS page-safe pointer rule applies to an indirect chain
jump, not to the exclusive variant's direct restoration of saved vector
bytes. Count hardware acceptance's
seven clocks and three stack bytes (the frame counts once in the bounded
peak). Charge the four existing-ROM bytes and seven clocks of the pinned
`$FE43` stub separately from emitted handler bytes. An ordinary helper
retains its own `JSR`/`RTS` ABI. Any chained or raw variant reached by a shared change keeps
its own complete route proof; the exclusive witness cannot qualify it.

## T-155 — Partial-initializer startup inlining

Prove the public debug lookup finds the actual placed inline stores by source
span, with truthful owner, ranges and availability. Verify the unchanged
reader and validator end to end. Separately reconcile linked interval
bytes and nominal cycles from the assembly; do not duplicate interval
charges or require a new source-indexed cost lookup. Do not invent a
function entry or keep dead bytes for debug attribution.

Only consider existing singleton initializer shapes without additional
storage, helper or effect obligations. Preserve module order, omitted bytes
and effectful-call fallback. Before promotion, prove that removing the
two-byte startup `JSR` frame cannot change contract-visible state or timing
through any relevant stack observer or retained interrupt route. Use a
reached observer-sensitive contrast that retains the call. A final-SP
match alone does not disprove an intermediate observer, and a different
in-flight SP alone is not a failure. Keep the call if the observation proof
is unresolved. If debug attribution requires a new schema or consumer
contract, escalate that concrete need while retaining the incumbent
(AR-02/10/12; ST-05).

**Disposition for this plan:** [AR-P29](00-ambiguity-register.md#ar-p29-runtime--t-155-disposition-before-final-qualification)
accepts a verified refusal for the tested cooperative entry. Check the
real call's source attribution, the retained handler observations and
the fallback and publication controls. The original inline target and
both frozen tests remain with #155; neither test enters shared discovery.
