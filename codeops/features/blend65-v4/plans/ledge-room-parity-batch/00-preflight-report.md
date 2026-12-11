# Preflight: Ledge Room parity batch

> **Status**: ✅ PREFLIGHT PASSED — all 15 findings resolved
> **Target**: The eight authored documents in this plan directory.
> **Initial SHA-256**: `b02b177cd5a51b9c6214ffaff8038dfe52591a1b2fb40452dfd03acc5a989251`
> **Rechecked SHA-256**: `43fa34845bc6feb126e44060cc849bb54c94fcb1e10ae9d5de91fe4aef1ccb3e`
> **Digest convention**: hash the ordered eight `sha256sum` records for AR, index, requirements, current state, measurement, production, testing and execution, using repository-relative paths.
> **Baseline**: `d9730df3` · strict scope · 2026-12-11

Same-session author reconciliation with separate read-only reviewer
sessions, one independent challenger for the major batch and one
fix-only recheck. Reviewers report GPT-6.2 Sol Fast; effective effort
and model separation are unverified. Only this plan is the audit
target. The parent plans, source and public tests are context.
The delivery recheck found no remaining issue. Phase 1 can start; task
1.3.2 still owns the required production decision.

## Codebase context

Node 22.23.1 / Yarn 1.22.22, TypeScript, public CLI, ACME 0.97 and
VICE 3.10. The [current-state inventory](02-current-state.md#existing-implementation)
maps checked input, machine proof, final storage/layout, publication,
debug evidence and independent controls. The baseline authority is
Spec 4.0, expert 2.0.4 at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`MOS-PGM-1976`, `ACME-097-R266` and `VICE-310-MANUAL`.

The CodeOps parser enumerated 14 tasks with no schema or ordering
problems. Targeted integration smoke passed 1/1
(`test/rd06/frame-delivery-evidence.impl.test.ts`); the selector dry
run separated real builds from serial VICE. These verify the command
paths, not a new linked PRG.

## Coverage

| Cluster | Dimensions |
|---|---|
| Soundness | 1 ambiguities, 3 contradictions, 12 consistency |
| Grounding | 2 assumptions, 13 codebase alignment including producer, consumer, dependency and test impact |
| Delivery | 4 completeness, 5 dependencies, 11 ordering |
| Risk | 6 feasibility, 8 security, 9 edge cases |
| Fit | 7 testability, 10 scope |
| Domain | Compiler proof-to-binding and serialized artifact/debug compatibility, corroborated against the real placement, evidence and publication owners |

## Findings and corrections

All corrections enforce the already selected measurement, compatibility and
qualification rules. They grant no production or frozen-oracle authority.

| ID | Severity | Finding and correction |
|---|---|---|
| PF-001 | Major | Split probe and public evidence. Actor tests build and pin the incumbent before VICE, so use direct exact-hash replay for the probe and pin-free public qualification before any approved edit. ST-7 compiler fallback/matrix and protected test runs are public-only. |
| PF-002 | Major | A probe hash alone cannot reproduce a measurement. Keep the exact delta, placement, tool and monitor inputs, and decisive evidence; reconstruct and replay in fresh scratch. |
| PF-003 | Major | Restore all final parity obligations: parent 7.3.1 independent final-hash reviews, fresh 7.3.3, and byte-identical normal discovery of ST-10 only once isolated GREEN. |
| PF-004 | Major | A hand split is not a legal compiler placement. Require the changed recipe's ordinary closure, strict fill improvement, exact order/shape and every encoded branch page; terminal needs proven adjacency in that closure. |
| PF-005 | Major | Compare each promoted operation to its equal-work expert path, including partial whole-PRG wins. |
| PF-006 | Major | Identify and reconcile any hand/public representation, location, resource and timing difference. Independently reassemble and replay the actual public hash; a material departure goes through the same authority gate. |
| PF-007 | Major | Require the selected entrant on the positive case and require each negative to reach its named guard. Keep invariant failure/no publication separate from fallback. |
| PF-008 | Major | Require the token revisit after ungating and observe the erase and SID writes; the standard win alone cannot distinguish duplicate collection. |
| PF-009 | Major | Observe the value at the advertised debug location at collection, ungate, turns, movement and collision boundaries, rather than only testing metadata or publication. |
| PF-010 | Minor | An absent approval or no viable promotion blocks at the measured gate; no implementation is counted. An expected size-only RED records the residual. |
| PF-011 | Minor | Distinguish first-pointer overflow/carry isolation from the additive second-pointer wrap check. |
| PF-012 | Minor | Require four source-derived win exits for the relevant frame/state changes. |
| PF-013 | Minor | Validate paths opened by manifest, assembly and monitor directives as well as command arguments before launch. |
| PF-014 | Minor | Bind all eight active-low combinations to actual sampled `$DC00` bits and a single foreground read per directed update. |
| PF-015 | Minor | B1 keeps initializer store order; grouped, reordered stores would require separate scope. |

**Evidence boundaries:** The plan promises no unmeasured savings. Tool
identities and witnesses for newly assembled combinations will be verified
during execution. Physical hardware and final public parity remain open.
