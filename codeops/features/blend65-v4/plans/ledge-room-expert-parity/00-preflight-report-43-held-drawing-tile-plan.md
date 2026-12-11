# Preflight: held drawing tile and equal-fill placement

> **Status:** Passed with the recorded proof and delivery clarifications.
> **Target:** [43-held-drawing-tile-plan.md](43-held-drawing-tile-plan.md), strict scope.
> **Baseline:** `2fb7e5aa` (`f832b8dc` compiler); user-approved AR-26.
> **Independence:** Same-session plan author; separate read-only auditors.
> Model and effort separation were not independently verified.

The audit covers the plan only. The ambiguity register, previous result
and size-lever design are evidence. The relevant TypeScript boundaries
are the source held-row facts, symbolic lowering, final raw observer,
frame candidate selector, shared C64 placer, and byte-cost evidence.
Neither filesystem input nor a new dependency is introduced.

| Finding | Severity | Codebase evidence | Resolution within AR-26 |
|---|---|---|---|
| PF-001 · A source exit label could stand for the consumer setup itself | Major | `lower-ordered-screen-fill.ts:98–113,132–138`; `size-observer-screen-fill.ts:453–499` | Require the actual producer `BNE` fallthrough as the sole reachable origin of the consumer setup, with only unconditional empty transfers between. Reject entry into the setup or alias chain from anywhere else. |
| PF-002 · Page-refusal or equal-byte pricing could suppress the second trial | Major | `size-frame-delivery.ts:466–499`; `shared-storage.ts:369–398` | Derive both proposals from the closed ordinary layout. Gate all new entrants after reclosure. The early page refusal and its byte tie cannot suppress the single later proposal. |
| PF-003 · Both reclosures could share a candidate ID | Major | `size-selection.ts:1273–1281`; `costs-evidence-validator.ts:440–445` | Add a distinct `later-equal-fill` identity, and retain separate early-refusal and incumbent records. |
| PF-004 · The 1,211 B size comparator is already narrowed and cannot anchor startup proof | Major | `size-frame-delivery.ts:239–246,611–621`; `size-observer-c64-effects.ts:48–65,154–174` | Retain the original pre-narrowing guarded-support anchor and profile. Use 1,211 B only in final byte ranking. |
| PF-005 · First-fit does not promise requested split membership | Major | `size-selection.ts:1273–1306`; `c64-layout.ts:418–428,521–555` | Require the final sheet address, fill and exact physical body order and membership on both sides. A mismatch refuses the trial without another retry. |
| PF-006 · Replay evidence could be read as whole-game qualification | Minor | `22-size-levers-design.md` current held-tile probe; `ordered-screen-fill-vice.spec.test.ts:189–219` | State the 2,071 matching stores and draw-return boundary. Record exact replay hashes separately from rebuilt public journeys. |
| PF-007 · RED and fallback requirements needed explicit active checks | Minor | `vic-sprite-cost-reversal.impl.test.ts:175–202`; AR-10 | Name the independent public spec; distinguish page rejection, the one later result and incumbent feasibility in active checks. |
| PF-008 · A mere X definition cannot authenticate the second row | Major | `size-observer-screen-fill.ts:453–510` | Require exactly one `LDX` of the source initial value, no other setup instruction, and exclude entry through the function prologue. |
| PF-009 · Late service rewrites cannot preserve the lowering receipt | Major | `machine/lower.ts:835–888`; `shared-storage.ts:526–534,596–609` | Perform the edit before storage projection in real lowering. The service only reconstructs its expectation. |
| PF-010 · Winner edits require qualification first | Major | AR-10; `actor-publication-wrap-vice.impl.test.ts:29–38,96` | Run independent ACME, exact-hash runtime and reviews before editing selectors. Then run the affected tests with their authorized selectors. |
| PF-011 · The phase needed explicit named verification gates | Minor | `ordered-screen-fill-vice.spec.test.ts:189–230`; prior result | Name the package and public gates and the unchanged isolated ST-10. |

These are proof and acceptance clarifications of the approved scope.
They add no further trial, timing exception, runtime, or source/oracle
authority. Full parity remains an execution result.

All five clusters covered the thirteen general dimensions. The independent
recheck confirmed the exact producer edge, separate provisional and final
placement decisions, actual linked split check and unique candidate IDs.
