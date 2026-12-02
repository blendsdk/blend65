# v1.0 release baseline — findings

## Affected-test selector

The independent review found five major coverage gaps and one minor documentation-input
gap. The first selector revision passed the 19 contract tests and the two real directed
runs. Those runs do not establish coverage for the following paths. Do not adopt the
selector or run the major checkpoint before addressing the major findings.

| ID | Severity | Evidence | Approved correction |
| --- | --- | --- | --- |
| RV-001 | Major | `test/rd09/formatter.spec.test.ts:2` runs in the fast tier and imports the built frontend. | Prepare build output before any selected root test, irrespective of test tier. |
| RV-002 | Major | `packages/compiler/src/frontend/expressions.ts:348` controls operator precedence, but frontend-only changes do not require a runtime witness. | Require an affected public build and VICE witness for runtime-affecting frontend changes. Keep diagnostic-only changes narrow; use the existing `frontend/diagnostics.ts` path for that selector fixture. |
| RV-003 | Major | `test/rd07/d64-vice.spec.test.ts:170` skips its whole suite unless `RD07_VICE=1`. | Reject an inactive opt-in suite as a required witness. Keep the opt-in and require a VICE observation that actually ran in directed evidence. |
| RV-004 | Major | `scripts/run-root-tests.mjs:5–11` replaces host and VICE with the foundation configuration when `BLEND65_FOUNDATION_CI=1` or on Windows. | Refuse to report a complete local checkpoint in foundation mode; give an actionable error. |
| RV-005 | Major | `packages/language-server/src/server.ts:304` loads a compiler project; `test/rd09/cli-evidence.spec.test.ts:51` exercises the CLI after a real build. | Select project frontend consumers and the CLI build journey from their known owning paths. |
| RV-006 | Minor | `test/m1/behavior.spec.test.ts:134–147` checks the qualification README. | Select the owning test when its README changes, and do not send deleted paths to Prettier. |

The user approved all six corrections. The exact edit to the current selector oracle
is limited to changing `FRONTEND_SOURCE`
in `test/test-changed.spec.test.ts` from the generic `frontend/fixture.ts` to the real
diagnostic-only `frontend/diagnostics.ts` path. Preserve the existing narrow-run
assertions and add independent cases for the runtime-affecting path and other findings.
No existing compiler-specification oracle is in the modification set.

The independent fix re-review cleared RV-001, RV-002, RV-004 and RV-005.
The parent reproduced and resolved both surviving routes: explicit `--full` and
the shared-change fallback reject a changed inactive D64 test, and a README-only
edit selects both its behavior test and Prettier. The re-review also identified
an out-of-scope test-title change (RV-007). The original title was restored; the
approved path change and eight new cases remain. Final selector and tier tests
passed 30/30.
