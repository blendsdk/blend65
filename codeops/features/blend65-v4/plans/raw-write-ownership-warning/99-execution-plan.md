# T-302: Warn on proved raw writes into compiler-private storage

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-302
> **Baseline**: `1375a00d`
> **Progress**: 5/5 tasks (100%)

## Approved behavior

Honor [AR-P3](../v1-release-baseline/00-ambiguity-register.md#ar-p3-runtime--computed-writes-that-hit-compiler-owned-storage):
`poke` and `pokew` retain their volatile effects and incur no runtime check.
Warn at the source write only when every admitted destination of that write
hits at least one byte of compiler-private storage. Report the affected byte
or intervals. A possible collision on one alternative is insufficient. The
rule covers proved ownership in zero page and ordinary RAM. User-declared
storage and ordinary MMIO are not privately owned. The existing E10277
callable proof and E10273 final-layout refusal remain errors.

An unproved destination is legal. The compiler makes no claim that an
arbitrary address supplied by the program avoids its private workspace.
The release boundary accepts this residual risk with documented ownership
responsibility, while preserving the explicit write. This follows the
observable raw store model of expert assembly and C volatile memory access.
Blend65 adds a source diagnostic where its own placement proves the collision.

## Smallest viable design

Reuse `rawAccessFootprint` and its literal and ordinal queries to derive the
possible **starting** addresses. For a word write, each possible start must
hit a private byte either at the start or one byte later, including 16-bit
wraparound. Testing only whether the union of written bytes intersects an
owned interval would confuse a possible collision with a definite one.

Use the selected build's final layout and re-closed storage. The existing
terminal check in `packages/compiler/src/services/final-representation-proof.ts`
already distinguishes generated data and SFA from source globals and assets.
Prove CPU visibility against the selected target mapping where it matters;
do not infer storage from a numerically matching device address or claim an
entire stack region from a capacity value. Report warnings only for the
representation actually checked or published, including the late layout
choice in `packages/compiler/src/services/services.ts`. Keep warning evidence
out of candidate selection, allocation and emitted code.

## Tasks

- [x] Record the approved diagnostic policy and the accepted release risk.
- [x] Authorize the narrow [AR-P6](../v1-release-baseline/00-ambiguity-register.md#ar-p6-runtime--authority-for-the-new-raw-write-warning) diagnostic erratum for W10213, with exact identity and oracle bookkeeping. User approved on 2026-12-03.
- [x] Independently author and run a failing [public oracle](../../../../../test/rd04/raw-write-ownership-warning.spec.test.ts). On `95007c3e`, all four overlap cases were red solely for absent W10213 on both public routes; all five controls passed.
- [x] Implement and independently review the final layout warning. Preserve existing errors, candidate selection, raw effects and resource costs. See the [review dispositions](05-findings.md#review-dispositions).
- [x] Run the scoped host and serial VICE checks, record identities and update the release roadmap. [Final verification](05-findings.md#physical-placement-and-output): 92 focused tests, including 11 serial VICE-tier cases, and 48 exact four-mode artifact comparisons.

**Task verify:** Build and typecheck; run the independent public warning oracle,
existing final callable and terminal RAM checks, and directed compiler service
and CLI diagnostics checks. Compare accepted PRG and assembly bytes, placement
and resource reports with the unmodified compiler in every mode exercised.
Run only disjoint accepted runtime controls in serial VICE. Maintain the
authority checks and prior byte-exact specification and expert history when
binding any approved diagnostic-only successor. The full npm gate remains
owned by T-300.
