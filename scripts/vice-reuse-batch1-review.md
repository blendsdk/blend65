# Development VICE reuse: first review batch

This is an admission review, not runtime qualification of the reviewed files.
The batch is the first 50 entries of `filesForTier("vice")` in
`test/test-tiers.ts`. One file is added; 49 remain excluded. Rejection means
“not approved for reuse”, never “remove this test from verification”.

## Normalization boundary

The three allowlisted files explicitly approve
`unobserved-publication-and-measurements-v1`. Their callbacks and active helper
paths do not assert publication locators, publication hashes or host measurements.
`withLibraryVice` uses the publication directory only to locate the loaded PRG;
the complete loaded bytes are independently captured before launch.
`readProfileArtifacts` captures every sidecar byte and the complete parsed result.
Neither helper supplies host build measurements to the emulator.

The service measurement fields are host wall time and resident memory, not
emulated cycles or target memory (`packages/compiler/src/services/types.ts:16`
and `packages/compiler/src/services/services.ts:137`). The normalization helper
documents each replaced field. Publication hashes are verified before replacement.
Unknown paths, timestamps, diagnostics, debug records, machine costs and other
artifact bytes remain significant. Raw compiler-result digests are retained.

The reviewed closure includes the dedicated config, reporter, selection,
capture, normalization and lifecycle helpers. The exact current pins live in
`test/m1/vice-reuse-allowlist.json`; stale pins disable reuse.

## File-by-file disposition

Direct launchers lack the lifecycle-owned preparation/capture boundary. Their
callbacks are not admitted by syntax analysis, even if they look independent.
Files needing deeper callback review also remain excluded conservatively.

| # | File | Disposition and reason |
| --- | --- | --- |
| 1 | `test/m1/vice-fingerprint.impl.test.ts` | Reject: fingerprint infrastructure fixtures; no real independent emulator journey. |
| 2 | `test/m1/vice-gate-preparation.impl.test.ts` | Reject: mocked lifecycle and deliberate preparation controls; not a live baseline. |
| 3 | `test/m1/vice-gate-process.impl.test.ts` | Reject: mocked process/preparation guards and invalid-launch checks; not a live baseline. |
| 4 | `test/m1/vice-gate-source-safety.impl.test.ts` | Reject: synthetic source/dependency and selection fixtures; no live journey. |
| 5 | `test/m1/vice.spec.test.ts` | Reject: `qualifyM1WithVice` owns a separate launcher/driver, outside the captured lifecycle. |
| 6 | `test/measurements/ledge-room-equivalent-vice.spec.test.ts` | Reject: direct launcher, custom cleanup and suite-shared build/label state. |
| 7 | `test/measurements/ledge-room-vice.spec.test.ts` | Reject: direct launcher and external ACME/filesystem preparation. |
| 8 | `test/rd04/aggregate-abi.spec.test.ts` | Reject: direct `startVice` lifecycle and uncaptured local artifact reads. |
| 9 | `test/rd04/aggregate-copy.impl.test.ts` | Reject: direct `startVice` lifecycle and uncaptured local artifact reads. |
| 10 | `test/rd04/aggregate-review.impl.test.ts` | Reject: direct `startVice` lifecycle and uncaptured local artifact reads. |
| 11 | `test/rd04/aggregate-runtime.spec.test.ts` | Reject: direct `startVice` lifecycle and uncaptured local artifact reads. |
| 12 | `test/rd04/array-fill.spec.test.ts` | Reject: helper owns a direct launcher and separate artifact preparation. |
| 13 | `test/rd04/borrowed-fill-loop-fallback-vice.spec.test.ts` | Reject: direct launcher and uncaptured local PRG reads. |
| 14 | `test/rd04/borrowed-fill-loop-vice.spec.test.ts` | Reject: direct launcher and uncaptured local PRG reads. |
| 15 | `test/rd04/borrowed-fill-placement-vice.spec.test.ts` | Reject: direct launcher and uncaptured local PRG reads. |
| 16 | `test/rd04/borrowed-word-index-vice.spec.test.ts` | Reject: direct launcher without captured artifact-reader/journey closure. |
| 17 | `test/rd04/bounds.impl.test.ts` | Reject: direct launchers and uncaptured local artifact reads. |
| 18 | `test/rd04/byte-load-forwarding.spec.test.ts` | Reject: direct launcher and separate filesystem build helpers. |
| 19 | `test/rd04/callable-field-helper-vice.spec.test.ts` | Reject: direct launcher and separate filesystem build helper. |
| 20 | `test/rd04/checked-bounds-stop-vice.spec.test.ts` | Reject: bespoke direct launcher/checkpoint lifecycle. |
| 21 | `test/rd04/checked-division-stop-vice.spec.test.ts` | Reject: bespoke direct launcher/checkpoint lifecycle. |
| 22 | `test/rd04/constant-element-address.spec.test.ts` | Reject: bespoke direct launcher/checkpoint lifecycle. |
| 23 | `test/rd04/embedded-reads.impl.test.ts` | Reject: direct launcher and separate filesystem preparation. |
| 24 | `test/rd04/expert-calls.impl.test.ts` | Reject: direct launcher and separate filesystem preparation. |
| 25 | `test/rd04/expert-intrinsics.impl.test.ts` | Reject: runtime helper owns a direct launcher. |
| 26 | `test/rd04/function-pointer-arithmetic-vice.spec.test.ts` | Reject: runtime helper owns a direct launcher. |
| 27 | `test/rd04/function-values.spec.test.ts` | Reject: runtime helper owns a direct launcher. |
| 28 | `test/rd04/impossible-mask-fold-vice.spec.test.ts` | Reject: direct launcher and separate filesystem build helper. |
| 29 | `test/rd04/interrupt-selection.impl.test.ts` | Reject: direct launcher and separate filesystem preparation. |
| 30 | `test/rd04/intrinsics-runtime.spec.test.ts` | Reject: runtime helper owns a direct launcher and extra filesystem reads. |
| 31 | `test/rd04/narrowed-call-storage.impl.test.ts` | **Add**: fresh project/build and one lifecycle-owned journey per parameterized test. Fixed seed bytes are read, never mutated by monitor writes; the monitor copies them into its request. Handles remain local. Only built-in assertions consume emulator data. No outer writes, custom predicates, returned emulator values or transient-field consumers. |
| 32 | `test/rd04/oracle-integrity.spec.test.ts` | Reject: direct launcher and bespoke observation helpers. |
| 33 | `test/rd04/ordinal-write-straight-line-vice.spec.test.ts` | Reject: direct launcher and separate filesystem build helper. |
| 34 | `test/rd04/partial-array-construction.spec.test.ts` | Reject: runtime helper owns a direct launcher. |
| 35 | `test/rd04/scalars-arithmetic-runtime.spec.test.ts` | Reject: runtime helper owns a direct launcher. |
| 36 | `test/rd04/scalars-runtime.spec.test.ts` | Reject: direct launcher and local checkpoint lifecycle. |
| 37 | `test/rd04/shared-storage.impl.test.ts` | Reject: runtime helper owns a direct launcher. |
| 38 | `test/rd04/stable-byte-classifier-vice.spec.test.ts` | Reject: direct launcher and separate filesystem build helper. |
| 39 | `test/rd04/stack-startup-pressure.spec.test.ts` | Reject: uncaptured filesystem/report helper outside the approved preparation closure. |
| 40 | `test/rd04/stack-startup-stored-status-behavior.spec.test.ts` | Reject: direct launcher and custom stack-observation helpers. |
| 41 | `test/rd04/stack-startup-visibility.impl.test.ts` | Reject: uncaptured `readdir` assertion; mixed host-only and emulator cases. |
| 42 | `test/rd04/temporary-storage-lifetime.spec.test.ts` | Reject conservatively: nested `expectExecution`/`observe` helpers return and consume emulator-derived trace arrays. Deeper helper-level admission is not established by this batch. |
| 43 | `test/rd04/unreachable-continuations-vice.spec.test.ts` | Reject: direct launcher without the captured journey boundary. |
| 44 | `test/rd04/variable-shift-zero-count-vice.spec.test.ts` | Reject: direct launcher and separate filesystem build helper. |
| 45 | `test/rd04/vice.spec.test.ts` | Reject: direct launcher with a custom multi-stop restoration loop. |
| 46 | `test/rd04/word-bitmap-stride-consumers.impl.test.ts` | Reject: direct launcher without the captured journey boundary. |
| 47 | `test/rd04/word-bitmap-stride.spec.test.ts` | Reject: direct launcher and timing/interrupt-sensitive observation helpers. |
| 48 | `test/rd05/block-index-borrowed-byte-vice.spec.test.ts` | Reject conservatively: callback-defined `isSpriteStore` predicates and custom rendered-pixel assertion helper. |
| 49 | `test/rd05/block-index-borrowed-store-vice.spec.test.ts` | Reject conservatively: callback-defined `isSpriteStore` predicates and custom rendered-pixel assertion helper. |
| 50 | `test/rd05/block-index-bounded-cpu-write-vice.spec.test.ts` | Reject conservatively: custom filtering predicates consume emulator checkpoint-hit data. |

The two existing seeds, `test/rd08/local-choice-retention-vice.spec.test.ts` and
`test/rd08/nonreturning-loop-selection-vice.spec.test.ts`, were rechecked for the
normalization policy. Each test still owns one fresh journey, keeps protocol
handles local, uses fixed inputs and built-in assertions, and does not export
emulator observations or consume the normalized transient fields.

This review does not change `test:vice` or `test:full`. No rejected test is
deleted, skipped or weakened. Further admissions wait for independent review.

## Verification and handoff

| Check | Result |
| --- | --- |
| Initial normalization tests | RED: the normalized digest did not exist. |
| Host command, scratch unset | `vitest run test/m1 --exclude test/m1/vice.spec.test.ts`: **212/212**, 31 files. Includes all seven compiler-capture regressions and four normalization tests. No emulator launched. |
| Static checks | Scoped strict TypeScript check, touched-harness formatting, script syntax and all three closure pins pass. |
| Release isolation | Existing release commands remain separate from the development gate. No release suite or `yarn build` was executed. |
| Sole serial pilot | Idle check found zero `x64sc` processes. `narrowed-call-storage.impl.test.ts` freshly passed both tests. A second independent preparation reused that exact native full-pass baseline and launched no second live file run. |
| Real key comparison | Preparation and live build raw compiler digests differ; normalized compiler digests and complete file keys match. |
| Timing coverage | Three allowlisted files out of 221. Only three files have saved current-schema timings; full-tier time share remains unknown. |

Pilot baseline: `execute-376f4d6b-741f-4444-8620-d14f377ebf1a`.
The runtime claim is **VICE-verified / hardware-unverified**, limited to the two
pilot cases. Preparation is never a new pass.

Changes in this batch cover the normalization/capture helpers, artifact input
capture, reporter/selection and allowlist policy, additive implementation tests,
the gate's ineligibility summary, and these development documents. The cumulative
development entry point also includes `vitest.vice-changed.config.ts`.
Compiler sources, frozen specification files and specification-test expectations
were not edited. No commit, push or child agent was launched.

Verification logs under `$CODEOPS_TMPDIR` are retained for independent review:
`vice-gate-batch1-normalization-red.log`, `vice-gate-batch1-final-host.log`,
`vice-gate-batch1-final-types.log`, `vice-gate-batch1-final-format.log`,
`vice-gate-batch1-integrity.log`, `vice-gate-batch1-release-paths.log`,
`vice-gate-batch1-pilot.log`, `vice-gate-batch1-pilot-keys.log`, and
`vice-reuse-batch1-coverage.log`. The integrity log's initial release-command
assertion used an incorrect assumed spelling; the separate release-path check
verified the actual existing commands without changing them.

Batch 1 is ready for independent review. Batch 2 has not started.
