# S3b plan: promote hot globals into dead borrowed bytes

> **Authority**: AR-17 (shape), AR-23 (order), AR-10 (one entrant), AR-22
> (actor-wrap length). Spike: [30](30-s3b-promotion-spike.md).
> **Target**: public Room `size` 1,280 → about 1,247 B.

## Decisions

Three decisions were challenged independently; none changes the AR-17 shape.

| # | Decision | Basis |
|---|---|---|
| D1 | **Release by authenticated replacement.** A home is released only when it is a one-byte private mainline local, the transformation that removed its materialization recorded that, nothing in the final program accesses it (`machineStorageAccesses`), and no other proof still needs it. `right` qualifies through the saved-guard rewrite (`input-guard-shape.ts:351–367`). `fire`, the frame `sample` and `remaining` qualify through the frame transformations. The release is bound to the base winner's home and to the resident global that takes the byte. No general dead-request sweep. | challenge |
| D2 | **Borrowed set, not order.** The two candidate checks in `size-selection.ts` compare the borrowed addresses as a set. The producer and the capture sequence stay unchanged. | challenge |
| D3 | **Choice.** The bytes are the base winner's released homes. The globals are plain module bytes ranked by static access count, one per byte, and each is re-proved at its resident address with `plainModuleBytes(program, placedAt)`. | spike |
| D4 | **Narrowing link.** One link at the end of lowering, after the held-value forms, makes every absolute access to a resident a zero-page access. The mirrors and the rebuild-and-compare observers key residency on the plan's residents, not on the source flag. | spike |
| D5 | **Unreachable restore only.** Promotion requires `omitDeadRestore` with restoration proved unreachable. Returning programs are filed as an issue with the evidence they need (a handback observer, a returning VICE canary, interrupt and STOP+RESTORE probes). | challenge |
| D6 | **One entrant.** One chain step after the current winner (`:zero-page-residents`). The 1,280 B winner stays a strict incumbent. | AR-10 |

## Phase A — Residency (0 B)

- [ ] A1 Release evidence. The saved-guard, frame-register and frame-sample transformations record releasable homes. Projection omits a plan-selected home only with that record and no access.
- [ ] A2 Residents. The plan's residents become zero-page data at fixed addresses in lowering; the SFA window excludes them at reservation.
- [ ] A3 Observers. A common release check in `validateSizeObservers`: released homes are absent from the certificate, each byte is owned by its resident, and the borrowed set matches the base. Saved-input and frame delivery accept "home present or authenticated release".
- [ ] A4 Borrowed-set comparison (D2).
- [ ] A5 Debug evidence keeps `notMaterialized` symbols for released homes.
- [ ] A6 Chain step (D3, D5, D6), mirrored in the candidate chain.
- [ ] A7 Impl tests with refusal controls: missing or stale witness, effect-only access, overlapping retained home, word-counter obligation, lost debug symbol, returning program. Mutation checks.

## Phase B — Narrowing (about −33 B)

- [ ] B1 The narrowing link in lowering (D4).
- [ ] B2 Publication form and frame mirror keyed on residents.
- [ ] B3 Implementation-blind spec witness for the public Room's size; cost-fixture entrant (AR-10); winner selectors; actor-wrap length (AR-22).
- [ ] B4 Any other moved pin: resource totals, `notMaterialized` root tests. Anything not covered by an AR goes to the user.
- [ ] B5 32 example rows (only Room `size` may move); ACME byte-identical; serial VICE Room journeys; homes read by symbol.

## Phase C — Close

- [ ] C1 Four reviews (correctness, SFA/ABI, platform, machine code).
- [ ] C2 Result doc, roadmap, design ledger; issue for returning programs (D5).
