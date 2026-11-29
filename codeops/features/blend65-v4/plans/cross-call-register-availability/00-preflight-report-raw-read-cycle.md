# Preflight — unconditional raw-read caller loop

**Target:** [the #240/#104 raw-read cycle subsection](99-execution-plan.md#240-and-104-raw-reads-in-the-exact-unconditional-caller-loop).
Reviewed scope after corrections: SHA-256
`0ea6cf9ad517653c1c924eccc1e30c035ec3badd6e80abb27ab50f8617abc0e2`.

**Status:** Five independent cluster reviews and one independent design
challenge completed. The specification-first handoff is ready; no candidate
has been qualified. Indirect access or placement evidence that fails to prove
the final physical trace still rejects a construction.

**Context only:** The exact `test/rd05/input-index-output.spec.test.ts`
fixture; the source associations, raw templates, call sites and typed
footprints in `packages/compiler/src/services/`; the frozen Specification 4.0
intrinsics and cooperative C64 profile. Scope is the unconditional fixed
ordinary-RAM read cycle and the exact placed-input extension. The canonical
oracle and fallback remain unchanged.

| Finding | Severity | Resolved in the execution contract |
| --- | --- | --- |
| PF-001 | Major | Compare a single source-bound, physical sequence: low and high reads, exact returning calls, result store and back edge. Separate lists of raw and call sites do not prove their relative order or resumption. |
| PF-002 | Major | Restrict admission to exact fixed ordinary-RAM reads. Check physical competitors in both layouts, including untagged accesses and page-fix reads, and exclude unsupported application bank/vector routes. For the overlapping witness, prove one whole explicitly placed uninitialized `word` with `entry === null`, not two independently matching addresses or an initialized BSS symbol. |
| PF-003 | Major | Freeze targeted denial controls that prove candidate rejection and its cause, and confirm canonical bytes where fallback is required. Exercise both physical layouts with mutations that cannot be reliably expressed in source. |
| PF-004 | Minor | Pin `balanced` and `size`, PAL/6581, bounds off, actual selection and separate local and whole-PRG costs. Require optimized VICE events and source-derived results across the page crossing. |

All 13 dimensions were assigned across the five clusters: document soundness,
codebase grounding, delivery, risk and testability/scope. The independent
challenge preferred the existing narrow source-to-layout proof seam over
relaxing the guard or adding a general control-flow proof pass. Reconnaissance
confirmed that the disjoint reference and scratch candidate both have an
unconditional body and two ordinary `JSR`/`RTS` sites, with a single low-read,
high-read, result-store and back-edge sequence. The scratch build shows the
683 B / 10 B opportunity; it does not prove physical access equivalence.
