# Ambiguity register: Ledge Room parity batch

> **Status**: ✅ GATE PASSED — six planning decisions resolved
> **Last Updated**: 2026-12-11 08:24
> **CodeOps Artifact Schema**: 1

**Planning target:** T-304 / DEF-21, Ledge Room complete-PRG parity.
**Context:** [T-304 requirements](../ledge-room-expert-parity/01-requirements.md),
its decisions and measurement records, current compiler owners, unchanged
Room and expert sources, and their tests. **Modification set:** this plan
and its roadmap links during authoring. Execution authority follows the
gates below.

| ID | Category | Decision | Authority | Status |
|---|---|---|---|---|
| AR-1 | Scope and sequencing | Use one CodeOps plan for the complete three-batch candidate list, then independently preflight it, then execute it. Price individual and compatible combined candidates in one measurement pass; use green batch checkpoints. | User: “use the list above to create a plan first with codeops, then we preflight the plan, then we execute the plan.” | ✅ Resolved |
| AR-2 | Acceptance and compatibility | Apply LR-1–5. Measure the complete unchanged public `size` PRG against the frozen 1,106 B reference. Keep 1,196 B and its 1,203 B and 1,209 B feasible predecessors; other modes remain byte-identical. Partial gains do not close parity. | [Parent AR-1–6](../ledge-room-expert-parity/00-ambiguity-register.md) and accepted list. | ✅ Resolved |
| AR-3 | Technical scope and approval | Price the listed control, drawing, publication, initialization and private-state ideas with disposable artifacts. Submit one production-scope decision with exact files, proof, complete costs, qualified probe hashes and requested authority. Only an independently assembled linked combination that passes the affected behavior and calibrated cadence gates may be recommended for promotion. Show all other experiments as price-only or declined. | Accepted list ends in one approval for exact implementation and oracle boundaries; parent AR-5. | ✅ Resolved |
| AR-4 | Frozen oracles and debug evidence | Preserve the specification, Room source and manifest, both assembly twins, frozen ST-10 and existing assertions. Parent AR-10/22/30 show the distinction between winner, body-length and exact one-time edits; this batch grants none automatically. Name every requested assertion change and its independent replacement coverage in the one production packet. Preserve inspectability and truthful locations unless exact authority and coverage are later established. | [Parent AR-10/11/13/20/22/30](../ledge-room-expert-parity/00-ambiguity-register.md) and accepted list. | ✅ Resolved |
| AR-5 | Platform and observable effects | Keep the current startup capture, source sampling points, ordered device accesses, terminal semantics and stock IRQ/retained NMI ownership. Group four real PAL line-251 acceptances per sample. Only a stock IRQ covering the full active observation window excuses a miss. | [Parent AR-4/7/13/24/25](../ledge-room-expert-parity/00-ambiguity-register.md). | ✅ Resolved |
| AR-6 | Verification and guard failure | Use current build/typecheck, scoped host and serial VICE checks, strict independent ACME, a before/after artifact matrix and four relevant reviews. Refuse unproved variants and keep incumbents; real compiler/inventory invariants still fail. Close parity only on the final qualified artifact with ST-10 and fresh cadence. | Accepted list; [parent verification](../ledge-room-expert-parity/07-testing-strategy.md#verification) and LR-3–5. | ✅ Resolved |

The approved list has these three batches. Keep one measured, incompatible,
or parked-with-reason disposition for every listed technique:

1. Player and frame control: one saved left/right decision, held column,
   narrowed right transfer and private frame transfers, including publication
   carry. Terminal adjacency and held sprite enable. Held raster compare.
2. Initializer constant reuse, then drawing with a biased carried index
   and signed exit/fill contrasts, then actor coordinate/carry delivery.
3. Token/note sharing, patrol phase and animation parity, and a column
   held across calls. Price the floor-helper byte only in a compatible
   combination.

The inherited constraints distinguish a measurement from a promotion decision.
Token/note, patrol and column representations can invalidate the existing
frame proof; price a replacement of the affected proof rather than add old
savings. A faster raster retry interval stays a probe until the exact alternate
observer and timing contract are approved. Preserving an incumbent does not
retarget a test that actually builds the selected public candidate. Check those
tests on the real selection, record any exact requested change in the one
production packet, and preserve the original assertions until authorized.

Current code, rather than an older hand image, decides the proof inventory:
the right update now uses `INC`, terminal fallthrough requires physical
adjacency, and the initializer observer certifies only the prior four store
width changes. A retained column must reflect its distinct pre-movement,
post-movement and post-collision values. A proposal that wins only when
composed goes into the production decision as that exact combination.

## Coverage Map

> **Coverage**: 4/4 clusters · 12/12 categories examined · 8 consolidated material candidates · Effort: high/xhigh → runtime unverified · Independence: separate reviewer sessions, model/effort separation unverified
> **Freshness**: 2026-12-11; baseline `d9730df3`, current Room and expert evidence, compiler proof sites and directly affected tests

| Cluster | Area | Examined | Not examined / limit | Candidates | Notes / limit | Confidence |
|---|---|---|---|---|---|---|
| C1 | Product and scope | Candidate inventory, phase boundaries, inspectable state | No new artifact replay | CV-001/002 | List above and AR-4 | High |
| C2 | Behavior and edges | Carry proof interactions, actor mutation controls, poll timing and terminal behavior | Combined image not yet built | CV-002/003/005 | AR-3–6 | High |
| C3 | Technical and data | Token/phase replacement, right/terminal transfers, raster, column lifetimes and startup writer proof | Exact prices and composed proof not yet measured | CV-003–007 | AR-3/5; retain the current proof unless the whole replacement closes | High |
| C4 | Risk and stakeholders | Name exact oracle edits, link approval to independently measured image, tool input and scope boundaries | No runtime claim | CV-002/008 | AR-3/4/6 | High |

**Source note:** CV-001 inventory → AR-1; CV-002 oracle/debug → AR-4;
CV-003 private representation compatibility → AR-3/5; CV-004 right and
terminal placement → AR-3; CV-005 raster → AR-3/5; CV-006 column lifetime →
AR-3/5; CV-007 initializer → AR-3/5; CV-008 hash-bound admission → AR-3/6.
All eight clarify inherited or explicitly selected boundaries; the exact
future production choice is a named execution gate owned by the user.

## Execution decision

| ID | Owner | Question | Status |
|---|---|---|---|
| AR-P1 | User | Approve the [B2-only tuple and exact oracle edits](08-batch-measurement.md#measured-production-decision) for the 1,189 B linked hand probe? The compiler still needs public reclosure. The measured candidate is 83 B over the frozen limit. | Approved: “I approv” in direct response to the single recommended scope. Exact oracle edits remain post-qualification. |
| AR-P2 (runtime) | User | Approve the [additional ordered-fill oracle correction](08-batch-measurement.md#ordered-fill-oracle-decision) in `test/rd06/ordered-screen-fill.spec.test.ts` only? AR-P1 did not cover this test. | Approved: “I approve” in direct response to the Room-only correction and its negative controls. |
