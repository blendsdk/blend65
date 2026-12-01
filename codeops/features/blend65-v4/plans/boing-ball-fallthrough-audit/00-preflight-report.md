# Preflight: Boing-ball fallthrough audit

> **Status**: ✅ PREFLIGHT PASSED — all 7 findings resolved
> **Artifact**: [Lightweight execution plan](99-execution-plan.md)
> **Audited plan blobs**: `231afe8d54b212ecfc9bfd247c672a391afdf5fc` → `022b498db4a47b3c80f33ac60b51af6c0d7a5206`
> **Independence**: Separate read-only reviewers using native role defaults; model diversity unverified
> **Last updated**: 2026-12-01

The plan was authored in this session. Five independent clusters covered all
13 dimensions; a separate machine-code auditor challenged the compiler and
language lens and the bounded move. The target is only the one-group
boing-ball layout audit; the parent branch proof and roadmap are context.
The native dispatch tool permits explicit model overrides only on a user
request for a particular model or variant. This run used the default
dispatch; the effective models and effort variants were not independently
attested.

## Codebase context

Blend65 uses TypeScript 7 and ACME 0.97. `repairMachineBranches` resolves
aliases, keeps physical fallthroughs and adds relative-branch repair tails
in `packages/compiler/src/machine/block-layout.ts:229–431`. The final
comparison in `packages/compiler/src/machine/branch-order-cost.ts:56–195`
checks logical destinations and physical edge costs and protects the
same-line PAL lower bound. `packages/compiler/src/layout/c64-layout.ts:1071–1100`
limits the shipped trial to the existing envelope. None of those ordinary
paths runs the proposed scratch order. The public integration test checks the
published budget and exact startup and `none` oracles; the pinned
`test/m1/vice-runtime.ts` launcher accepts an exact PRG path for separate
scratch observations.

## Coverage and resolutions

| Dimensions | Results |
| --- | --- |
| 1 Ambiguities, 3 Contradictions, 12 Consistency | PF-001; no surviving contradiction or consistency issue. |
| 2 Assumptions, 13 Codebase alignment | PF-001, PF-004, PF-005. Reviewed branch repair, binding, envelope, public artifact boundary, test resolution and compatibility. |
| 4 Completeness, 5 Dependencies, 11 Ordering | PF-001, PF-002, PF-003. The fresh exact artifact precedes edge comparison; VICE uses exact file inputs. |
| 6 Feasibility, 8 Security, 9 Edge cases | PF-006. Ordinary build and pinned launcher, no new input/process API or dependency. |
| 7 Testability, 10 Scope creep | PF-003, PF-006, PF-007. Scratch-only, one relocation, no persistent support code. |
| Compiler and language lens | PF-006. Specialist separately checked both logical flag outcomes, NMOS page costs, fixed resources, proof scope and interrupt observability. No serialized schema or format change. |

| Finding | Severity | Resolution within the requested audit |
| --- | --- | --- |
| PF-001: One losing trial could be mistaken for an exhaustive refusal. | Major | Limit the trial to moving one existing contiguous group. Stop at a qualified witness. Otherwise record each physical JMP PC as excluded for a stated constraint or untested; an untested alternative cannot support a no-win conclusion. |
| PF-002: A passing budget is not exact baseline identity. | Minor | Fresh compiler build, public generation, exact byte count and hash, then independent ACME byte reproduction before the table. |
| PF-003: Neither existing public test injects the exact scratch PRG. | Minor | Replay both hashed PRGs through the pinned VICE launcher using logical events. An unavailable runtime leaves the witness structural only. |
| PF-004: The private production comparator cannot verify a new scratch ordering. | Minor | Independently decode and compare every final effective edge, from actual ACME bytes and relocated labels. |
| PF-005: Worklist order and status have different owners. | Minor | Update the T-168 feature roadmap row; preserve the worklist order and file. |
| PF-006: An abbreviated replay or an NMI in the unchanged prefix could pass without testing the move. | Major | Require 250 source-derived updates per image, stops at both physical arms, no duplicate acceptance in a physical PAL frame, separately counted misses, and verified one-shot service/resumption inside the exact moved trace. |
| PF-007: Keeping addresses alone would miss corrupted asset or stub bytes. | Minor | Require exact physical contents outside the changed code and reclaimed bytes, including unchanged zero fill and the sprite asset. |

These are verification and scope clarifications within the requested
read-only compiler audit. They use the existing AR-P4–P6 entry and observer
contract; no new user-owned behavior ruling, oracle edit, support surface,
or production exception is needed.

The specialist re-review confirmed the strengthened runtime criteria,
unchanged non-code byte requirement, and the bounded nature of the
structural claim. This verdict admits the scratch audit. It does not certify
a compiler change or the runtime result.
