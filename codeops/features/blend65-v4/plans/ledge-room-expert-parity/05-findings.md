# Execution review findings

Phase 2 findings and dispositions are recorded in [the admission evidence](09-phase-2-admission.md).

## Phase 3 — Dead restore

| Finding | Disposition | Recheck |
|---|---|---|
| An instruction-list relative branch could bypass a proved terminal call and reach a restore edge. | Reject reachable relative-mode instructions and the same unsupported transfer in inline initializers. | The `BNE` bypass mutation failed before the guard; directed machine tests pass 26/26 and independent ABI fix review is clear. |
| RV-001: The exported omission comment still described all candidates as call-free. | Describe the singleton source proof and separate multi-helper selected proof. | Independent fix-only correctness review is clear. |

The independent machine-code and platform reviewers closed their bounded scopes
against the selected 1,857 B artifact and its [ACME and serial VICE evidence](10-phase-3-dead-restore.md).
The correctness reviewer independently inspected the source fixes. Diff scope
and frozen oracle hashes were verified by the execution owner.

The omitted Phase 2 test exposed an oracle conflict after the scoped checkpoint.
[AR-9](00-ambiguity-register.md) records the exact user-approved correction.
Independent correctness review cleared the two-site oracle edit and confirmed
that the separate retained-code test inspects the actual feasible candidate.

## Phase 4 — Sprite coordinates and pointer delivery

| Finding | Disposition | Recheck |
|---|---|---|
| RV-001 / SF-003 / TP-001: the native sweep exercised fallback. | Retain the frozen controls and qualify the exact public-selected coordinate artifact with monitor-seeded values and status. | 512 candidate-active VICE executions cover both sites, all byte inputs and both incoming carry states. All three reviews close the same evidence gap. |
| MC-001: the carry materialization took two avoidable clocks per coordinate. | Use `LDA #0; ADC #0` with the carry from the third shift. The high byte and C/V/N/Z match at the same width. | Exact ACME bytes and post-change serial evidence clear the output review. |

The [phase evidence](11-phase-4-sprite-delivery.md) binds the source, artifact,
storage, device and cadence checks to the production hash. Pointer proof concerns
the exact stores and return transaction; it makes no inherited-DMA claim.

## Phase 5 — Ordered screen and Color RAM writes

| Finding | Disposition | Recheck |
|---|---|---|
| RV-001 / SF-002: another path could enter page setup or skip a reset. | Validate ordinary successors even in a fill-only body and require both reset bytes before the first preheader branch. | Real-closure mutations distinguish return-to-setup and a reset-bypass branch; independent follow-up clears both. |
| SF-001: the row template alone did not bind the final index to the word's low byte. | Require final LDX of offset zero in the unique certified two-byte home of that exact source counter. | A real high-byte retarget is rejected. Independent follow-up clears the physical index proof. |
| RV-002: an environment-triggered stderr trace was noticed in the pre-existing raw layout. | Outside this phase delta; existing producer and refusal behavior continues. | Baseline presence established; finding withdrawn from this phase. |
| MC-002: the ZP pointer alternative had only been priced locally. | Close the disposable equivalent pair through SFA, ordinary and packed layout and ACME. | Independent comparison clears: 19 B less code, 19 B more fill, same 1,665 B full image. The absolute loop is the production selection. |
| MC-001: drawing still has a measured row-control cost gap. | Carry the exact 82 B versus 20 B row pair into design E's residual measurement. Word exit controls retain 40 and 16. | The residual is 62 B before layout and is separate from the 559 B complete-PRG parity gate. |

[Phase evidence](12-phase-5-ordered-raw-writes.md) binds both reviewed
endpoint traces, source guards and final costs to the 1,665 B artifact.

## Phase 6 — Closed composition and placement

| Finding | Disposition | Recheck |
|---|---|---|
| RV-001 / MC-002: minimum reported cost and a synthetic reversal did not independently verify the live alternatives. | Add a real ACME integration comparison of three closed layouts and identify each in the unchanged public build. | 1/1 green. In an isolated compiler copy, removing just the composed entrant publishes 1,631 B and fails the unchanged regression's 1,626 B equality. |
| RV-002: the corrective test belongs in integration because it builds publicly and runs ACME. | Move the test to the root integration tier. Keep the fixture in package test support; it only closes and serializes the real layouts. | Independent tier recheck is clear. No frozen specification test, public API or runner changes. |
| TP-001: equal probe length did not bind native evidence to the public bytes. | Reassemble and replay the exact 1,626 B publication against the Phase 5 incumbent, stock and latch 444. | Platform recheck clears the exact hash, timed entry, sprite frames, 2,164 effects and AR-7 cadence. |
| MC-001: the indexed-loop shape oracle rejects the expert's wrap-only pointer writes. | Keep the local output and oracle limitation as owned debt. The measured 37 B alternative replaces four code bytes with four fill bytes, tying the 41 B form at 1,626 B. A still shorter 36 B variant is unqualified. | Machine recheck confirms the current exact 25,060-cycle instruction count and no branch page crossings. No demonstrated complete-image benefit is blocked; any oracle edit needs separate exact approval. |

The independent storage review cleared both pointer homes, interference
closure, private RMW accesses and final operand use. The semantics review
cleared exact ordered effects and ordinary source acceptance separately.
The [Phase 6 evidence](13-phase-6-composition.md) binds both reviews to the
exact public artifact rather than the earlier equal-length probe.
