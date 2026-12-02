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

## Restored sprite selector (#198)

The first candidate passes the two new artifact cases and both VICE sprite-pixel
cases, plus 217 existing visibility cases and 545 semantic tests. Two independent
reviewers identified the same new false refusal, and the public build reproduced
it. Tighten this repair before a production checkpoint.

| ID | Severity | Candidate evidence | Recommended correction | Ruling |
| --- | --- | --- | --- | --- |
| SM-001 / XOR-RV-001 | Major | A 9,000-byte sheet followed by `poke($C000, ((lo(&sheet / 64) ^ byte(1)) ^ byte(1)) + peek($DC00))` is rejected with E10273. It is an ordinary RAM write. The new general edge reaches the existing runtime-displacement rule, which demands the whole sheet before checking where the value goes. | Recognize the restored pair at the known typed sprite-pointer operand rather than adding a general walk edge. Add a public compile regression for the ordinary-RAM program. | Approved |
| SM-002 | Major, inherited | A helper that publishes the restored byte rejects the 9,000-byte sheet with E10273; plain helper publication builds. The existing crossed-argument fallback demands all bytes when it sees the intermediate XOR. | Keep this as a separate correctness case in the queue. This repair addresses direct typed publication and preserves fallback when passing or storing the intermediate. | Approved as separate open case |

The independently added ordinary-RAM test failed on the first candidate with
E10273; the other two artifact cases passed. The narrowed implementation uses
the restored operand only when looking at the sprite-pointer argument, and
adds no continuation through the expression graph.

The fix-only correctness and semantics reviews cleared SM-001 / XOR-RV-001.
Final build and typecheck passed, along with 545 compiler semantic tests, 220
integration tests and both serialized VICE cases. The new ordinary-RAM program
builds, and both checked sprite rows match at the existing pointer boundary.
SM-002 remains an open, inherited helper-path refusal.

The target review cleared the observed VIC fetch boundary and the emitted-code
review found no correctness issue in the final narrowed repair. MC-001 (minor)
records eight extra executable bytes, ten nominal cycles and eleven resident
bytes compared with equivalent plain publication. It belongs to the optimizer
handoff after correctness and is not qualified as parity.

## Decimal sprite selector (#198)

The independent correctness, semantics and target reviews cleared the inline
selected-6510 proof. It retains the original byte operation and its processor
effects and adds a placement demand only at the typed pointer.

| Finding | Disposition |
| --- | --- |
| TP-001: crossed decimal selectors demand the entire object | Inherited and outside the inline fix. The 9,000-byte sheet builds when published inline or passed to a plain publishing helper. Passing the selector to a helper that applies decimal subtraction by zero still fails E10273, including when that helper only writes to ordinary RAM. Keep this with the existing helper-path correctness work. |
| Duplicate BCD case in use classification | Inherited dead label. The active crossed-path fallback and the unreachable label are both byte-identical to `5e98f87b`; no behavior changed here. |
| Decimal publication cost | The emitted-code reviewer found no correctness regression or cost growth. With the same decimal region retained, direct accumulator publication would save 6 bytes, 8 nominal cycles and one private value byte in the minimal `main`. Existing byte-result forwarding is the follow-up after the correctness gate. |

## Displaced charset field (#201)

The initial candidate fixes the backward glyph witness and passes the affected
checkpoint, but four legal-source public builds that passed on `9065d86e` now
fail E10273. The baseline probes loaded the exact old alignment module with the
rest of the compiler unchanged. The initial candidate was not committed.

| Finding | Evidence | Disposition |
| --- | --- | --- |
| RV-001 / SM-001: field wrap | A seven-slot array's slot 5 at `$3800` produces `$0E`; `+2` writes `$10`, selecting the screen field and a wrapped charset field. The initial candidate incorrectly demands slot 6 from `$4000`. A nine-slot `+14` case asks for object offset `$4000` and also fails. | Major, confirmed. Approved: do not infer forward or wrapped alternatives in this repair. |
| TP-001: non-text consumer | In a five-slot array, a previous `poke($D011, $20)` makes a `$D018` write computed from slot 4 minus eight a bitmap-mode use. It is overwritten before returning. The candidate adds a charset fetch and refuses a program the baseline builds at `$1000`. | Major, confirmed. Approved: require a local standard-text-mode proof. |
| Layout search under pressure | A live automatic 10,000-byte pad puts a two-slot charset at `$3800` before the fix. The forward step needs a different home. The candidate refuses; a disjoint witness with the charset at `$2000` and pad at `$4000` builds. | Major, confirmed. Approved: keep the forward case and its allocator gap open. |
| RV-002: diagnostic origin | The added range records the consuming store's span. Merging uses the first range's span, so a refusal may instead point at the declaration-side capability. | Minor. Recheck the surviving narrowed diagnostic scope. |

The approved one-slot candidate passed all five legal controls, both rendered
glyph cases and the affected checkpoint. A separate public probe found that
the local text-mode write is still insufficient if an earlier processor-port
or CIA2 write changed I/O mapping or the selected bank. A fixed guard at
`$2800` makes the mistaken demand visible as E10273. The proof must also
decline programs that can change the known CPU/VIC address spaces.

| Follow-up | Reproduced witness and correction |
| --- | --- |
| RV-003 / TP-002: incoming hardware access | Direct and conditional processor-port writes, and CIA2 selection of bank 1, all failed with E10273. Decline the new proof when the program can remap CPU/VIC access or enter uncontrolled asynchronous or external code. |
| RV-004: signed alias | A named `sword` reinterpreted as the `$D011` address can overwrite text mode with bitmap mode. Resolve the effective unsigned address after the exact source conversions. |
| RV-005: unchecked indexed store | `guard[peekw($C000)] = $20` can alter `$D011`, so the prior text marker alone did not justify refusing this program. Reuse the existing guarded-ordinal and place-containment proofs and decline where a place can escape its object. |
| RV-006: conversion widths | `word(byte(n))` with signed `n = -1` yields `$00FF`. A following word write reaches `$00FF–$0100`, not `$FFFF` and the processor port. Reuse the existing exact literal resolver; do not treat a signed intermediate as the final address. |

The independent memory-effect oracle failed both cases on the preceding
candidate: E10273 for the unchecked store and `$1800` behind character ROM for
the widening case. Its SHA-256 is
`bc2ae8386f15a526c2b007e3969ff0abdb6c7bd0fb1a7ac0351864a3f00ff922`.
The original positive VICE fixture keeps its same bounded glyph loop.

The fix-only correctness and target reviews cleared the two memory-effect
findings. The emitted-code review found the same device writes and no cost
regression. Its minor parity finding is the retained immediate OR: an
equivalent direct literal load saves two instruction bytes and two nominal
cycles. This stays with the optimizer work after correctness. The diagnostic
origin remains a separate minor finding.

## Decimal selector inside a helper (#198)

The candidate followed the exact byte identity through subsequent uses after
the selector crossed a helper parameter. It passed the two independent oracles,
545 semantic cases, 147 integration cases and all six serial VICE cases in the
affected check. Those cases did not exercise the two paths below. Both later
probes built successfully with ACME on PAL/6581 `none`. The baseline probe
restored the earlier operation classification in memory, leaving the rest of
the public compiler unchanged.

| Finding | Baseline → candidate | Cause and correction |
| --- | --- | --- |
| SM-001: raw RAM read-back | `$2000` → `$1400` | The helper writes `bcd_sub(block, byte(0))` to `$C000` and publishes `peek($C000)` as its pointer. The walk cannot see the value through raw memory, so ending at the write removes the only visibility demand. Keep the fallback unless a proved terminal use cannot be observed by a read that publishes the byte. |
| RV-001: direct and crossed paths merge | `$2000` → `$1440` | A selector first used directly and conditionally re-assigned from a decimal-zero helper reaches the same load on both paths. The later runtime XOR pair restores the selector. The walk memo merges the direct and crossed visits despite their different fallback behavior. Avoid merging incompatible proof states if following both paths, or keep those return and merge routes on the existing fallback. |
| MC-001: accumulator forwarding | 18 bytes / 30 nominal cycles in the candidate typed helper; 12 / 22 with the same ABI and decimal effects | The typed store spills and reloads the result; the ordinary raw store already forwards A. This is inherited output debt. Extend the existing forwarding case after correctness and verify that it keeps the decimal region and publication order. |

Both MAJOR findings are confirmed; neither is waived. The candidate production
diff was withdrawn. The new independently authored RED tests are retained, and
the [scope decision](00-ambiguity-register.md#ar-p4-runtime--decimal-helper-placement-after-review)
owns the correction before a green checkpoint.
