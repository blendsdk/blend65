# Development VICE gate

Run from the repository root with the current runtime's `CODEOPS_TMPDIR` set:

```sh
yarn test:vice:changed
```

This first runs the normal cached `yarn build`, then the package and host tests.
The build refreshes the public package output imported by root tests. A build
failure stops the gate before any tests or discovery.
Then it prepares the VICE files, compares their newly captured inputs against
their last recorded full pass, and runs every selected file serially.
An optional list of exact repository test paths narrows the VICE scope only.
Existing `test:vice` and `test:full` commands always run their complete VICE tier.

The private fingerprint store under the runtime scratch directory holds:

- Fresh pre-launch keys: program, sidecars, test/helper code, gate infrastructure,
  emulator and ROM contents, launch settings and the permitted environment.
- Diagnostic monitor-request keys, which never replace prepared inputs.
- Per-file full-pass provenance: run ID, date, complete test/journey inventory.
- A file-wide runtime digest of every public compiler result, cached helper
  result and complete artifact object. Unsupported results, unobserved API
  routes, unfinished calls or builds without complete artifact reads prevent reuse.
- Latest live-attempt and bounded runtime-variance history. Failed or interrupted
  attempts cannot qualify as a new pass.

Preparation returns from `withLibraryVice` without starting VICE or calling its
inspection callback. Completed discovery is marked **prepared, not verified**;
Vitest shows skipped tests rather than passes. Discovery failures, blocked direct
launches, missing records, new/missing journeys and changed inputs select the file.
Preparation permits direct ACME invocations only; arbitrary subprocesses fail
closed rather than risk starting an uncovered emulator.

Reuse additionally requires membership in `test/m1/vice-reuse-allowlist.json`.
Every entry records the independence review and pins the exact test/helper
closure. Only independent journeys without shared mutable callback state, custom
matchers/predicates or exported emulator data may be listed. All compiler calls
must use the observed public bindings or captured harness helpers. Unlisted or
changed files always run. Module-control bypasses such as `vi.importActual`,
unmocking or spying disable reuse at runtime. Dependency/host diagnostics may add
exclusions; they never establish compiler completeness or journey independence.

Raw compiler-result digests retain every field. An entry may separately approve
`unobserved-publication-and-measurements-v1` after its source/helper review proves
that assertions and observations do not consume publication locators or host
measurements. This policy changes only:

- `generation.directory` and `generation.generationId`: complete artifact-content identities.
- `generation.buildJsonSha256`: verified raw manifest hash, recomputed after token replacement.
- `measurements.durationMilliseconds` and `measurements.peakRssBytes`: unobserved host metrics.
- Artifact `result.build.generationId` and the top-level `generationId` string
  inside `files[.build.json]`: the same publication-content identity.

All semantic fields and exact file bytes remain significant, including cycles,
diagnostics, debug records, whitespace and unknown paths/timestamps. The raw
digests remain available. No policy approval, stale review, failed content proof
or unavailable normalized candidate means no normalized reuse.

Known timing-sensitive and unproved runtime-feedback journeys are not reusable.
Runtime-request variance across any live attempts with the same pre-launch key,
including failed attempts, disables reuse. No variance is silently called harmless.

The final report separates fresh execution, reliance on previous passes,
ineligible evidence and failures. Missing live-file evidence fails the gate even
when the runner exits successfully. An empty selection never invokes Vitest.
Unavailable scratch or corrupt/incomplete run evidence fails closed.

Keep the same private store to reuse its passes. A fresh runtime store simply has
no baselines and selects every file. This is a development check, not release or
physical-hardware qualification.

For a bounded baseline or diagnostic preparation:

```sh
VICE_FINGERPRINT_RUN_ID=my-baseline yarn vitest run \
  --config vitest.vice-changed.config.ts test/area/example.spec.test.ts
VICE_PREPARE_ONLY=1 VICE_FINGERPRINT_RUN_ID=my-preparation yarn vitest run \
  --config vitest.vice-changed.config.ts test/area/example.spec.test.ts
node scripts/vice-select-changed.mjs my-preparation
```

Use the same invocation/environment for comparable runs. Unknown environment
differences remain significant; only documented bookkeeping names and proved
empty-of-emulator Yarn PATH shims are excluded.

`node --experimental-strip-types scripts/vice-reuse-coverage.mjs` reports the
allowlisted file count and its share of each file's latest recorded live run.
It reports a full-tier time share only when every current VICE file has timing
evidence. A partial set of pilots is not a full-suite timing measurement.
