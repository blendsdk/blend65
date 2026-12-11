# Testing strategy: optimization closure

> **Parent**: [Index](00-index.md)
> **Authority**: [Ten-row closure map](01-requirements.md#closure-map), M1–M5, AR-02/05/07/09–12

## 🚨 Specification Test Cases

The independent author receives source/CPU/platform contracts, allowed
inputs and observable assertions, plus public interface signatures. The
packet excludes prototype code, proposed internal representations and
the changed compiler paths. Additive public and runtime cases precede
production; record the intended RED separately from already-passing
behavior controls. An independently priced assembly target is a separate
cost expectation, not the behavior oracle.

| Case | Input → expected result | Authority |
|---|---|---|
| ST-01 | A one-trip `rows[i] = 7` and a displaced variant → one load of the stored value and one store to the original element; untouched neighbors and correct observable exit. Zero trips produce no store. A mutable/MMIO value still follows original read order on multiple trips. The comparable single-trip body reaches the 6-byte target where its obligations match. | T-119/#209, Gap B existing tests, M1–3 |
| ST-02 | A public positive must show the qualifying three-byte `JMP` in the linked baseline. Freeze a separate shape assertion: on the same reached edge the candidate returns the constant directly (`LDA #$02; RTS` for return 2) with no bridge `JMP`. Separately assert the defined result, original outcomes for `seed >= 5`, mixed ranges and extra entries, and no complete PRG growth. Keep the historical #133 zero-byte fallthrough as a refusal. No positive placed bridge means no production unit. | T-133, AR-12 |
| ST-03 | A raw-byte sample followed by a later argument that clobbers A still reaches the callee in source argument order, with raw/MMIO order and live flags preserved. The current saved and acquisition calls already store directly to the formal homes; that linked shape and its VICE replay are passing controls. Any further RED requires a distinct public call that demonstrably retains unnecessary staging; its separate linked cost must improve on the fresh incumbent. Freeze an observable fallback and, after implementing a distinct remedy, prove that interim home access or a flag use reaches and refuses at that final delivery guard. Upstream alias or interrupt rejection is a control only. | T-135, M1–3; AR-P1 |
| ST-04 | On PAL/NTSC × 6581/8580, genuine CIA2 NMI on both arms of `CROSS_JOIN` → one ICR read, ordered sample-or-zero and join writes, and same-image SP/A/X/Y/status/return restoration. Before RED pin the targeted modes and excluded controls; price 27 B / peak 5 at the bounded generated entry and independent then/else linked cycles with branch/page and wrapper terms. Keep the existing 61-clock `none` path-max control and `balanced` pins unless exactly approved. Extra entry, unequal slot depth or A clobber retains the incumbent. | T-152, AR-02/11 and parent cross-join cost gate |
| ST-05 | Optimized `let values: byte[3] = [9]` with seeded omitted bytes → one store of 9 and no tail writes. Resolve that store through public debug evidence with its truthful source, range, owner and availability; verify unchanged reader and validator. Separately reconcile interval accounting with the 5 B / 6 nominal clock inline sequence. Retain the call for an effectful initializer or unproved contract-visible stack/interrupt observation; run a reached frame-observer contrast. | T-155, AR-10 |
| ST-06 | Canonical saved/acquisition witnesses on PAL/NTSC × 6581/8580 → within 725/963 loaded payload B and original resource limits; the saved query issues no fresh input read. No regression in the fixed mixed recipe, effects, and original mode controls. | DEF-16, completed RD-08 contracts |
| ST-07 | Actual acquisition candidate: incoming C=0 and C=1 and retained NMI before/during scoped installation, including returning `RESTORE`, preserve the pushed/restored P, input data, single reads, device/effect order and return. Compare equivalent expert 877 payload B / 912 resident B. Separately replay the M1 source oracle on an explicit `size` build and retain the existing M1 `none` journey as a control. | T-145, AR-09 |
| ST-08 | On the actual bounds-off Boing Ball `size` winner, record whether late publication ran or refused; replay its published bytes for game/VIC effects and raster behavior. For changed startup prove every affected observable capture boundary. The `$0B` and `$DD02` retained-NMI schedules independently veto changed completed values under same-image return; the shorter contrast still fails. Keep the 7-byte/nine nominal taken-cycle raster ceiling and original art obligations. | T-168, AR-10/11 |
| Room byte gate — parent ST-10 | Unchanged Room source/manifest and pinned expert → entire `size` PRG ≤ 1,106 B. On that same linked hash qualify startup canaries, ordered drawing/actor/device effects, both pointer wraps, movement, win and terminal controls separately. Retain all other mode and applicable predecessor obligations. | T-304 / DEF-21, LR-1–5 and parent 7.3.1 |
| Room cadence — parent 7.3.3/AR-7 | Calibrated native clocks on the same public hash: consecutive groups in both enemy directions need four actual accepts per source `$DC00` sample, which occurs in the fourth accepted frame. A miss is excused only when one stock KERNAL IRQ spans the entire line-251 window, the same wait was already active and resumes afterward. Check gaps within and between groups; late waits, partial coverage, duplicate accepts and truncated traces fail. | Parent 7.3.3/AR-7 |
| ST-11 | Public expected guard refusal keeps the feasible named predecessor; separately inject a real invariant failure → no new publication. Rerank after all admitted tuples using strict linked bytes, not a local byte sum; repeat the required input and workload matrix on the combined checkpoint. | DEF-16, M2/M3/M5 |
| ST-12 | Reuse existing boundary controls: path escapes or tool failures → documented terminal refusal and no partial publication. Resolve input/output under the approved scratch root and use explicit ACME/VICE argument vectors. | M3, AR-07 |

## Test slices and commands

The paths below are existing unless noted; authoring a new file does not
authorize editing the older case. Use the existing Vitest and public
build/ACME/VICE fixtures. Name each required candidate-active serial
witness and its path in the bounded packet before implementation. At
verification record the reached path, mode, profile and published PRG hash.

| Slice | Existing integration and serial-runtime anchors | Planned new host specification file |
|---|---|---|
| ST-01 | Gap B controls: `test/rd08/finite-loop-invariant-load.spec.test.ts` and the eight-trip `test/rd08/finite-loop-invariant-load-vice.spec.test.ts`. Require serial positive witnesses for the selected ordinary and displaced single-trip routes, destination fences and live exit. Verify the complete linked path cost and truthful debug attribution under AR-P9. | `test/rd08/finite-loop-single-trip.spec.test.ts`, `test/rd08/finite-loop-single-trip-evidence.spec.test.ts` |
| ST-02 | `test/rd05/boing-ball-branch-output.spec.test.ts` is a branch-layout control. Require a public linked positive and serial witness exercising the qualifying predicate edge. | `test/rd08/predicate-proved-return.spec.test.ts` |
| ST-03 | `test/rd08/optimizer-acquisition-output.spec.test.ts` and `test/rd08/optimizer-saved-output.spec.test.ts` are frontier controls. Require a reached serial operand-order witness for the selected call and linked output assertions at the actual formal store. | `test/rd08/early-raw-argument-delivery.spec.test.ts` |
| ST-04 | `test/rd08/nmi-residual-forms.spec.test.ts` and `test/rd08/nmi-residual-forms-vice.spec.test.ts` are controls. Require genuine both-arm CIA2 journeys and linked costs in the target modes on all four profiles. | `test/rd08/cross-join-nmi-consumption.spec.test.ts` |
| ST-05 | `test/rd04/partial-array-construction.spec.test.ts` and existing debug suites are controls. Require a candidate-active serial startup trace with seeded omitted-byte canaries and a reached observer-sensitive contrast retaining the call. | `test/rd04/partial-initializer-evidence.spec.test.ts` |
| ST-06/07/11 | `test/rd05/input-saved-query-output.spec.test.ts`, `test/rd05/input-acquisition-construction.spec.test.ts`, `test/rd08/optimizer-exact-output.impl.test.ts`, `test/rd08/optimizer-acquisition-output.spec.test.ts`, `test/rd08/optimizer-saved-output.spec.test.ts`, `test/rd08/input-acquisition-nmi.spec.test.ts` and `packages/compiler/src/services/input-size-frontier.spec.test.ts`. Keep `test/m1/vice.spec.test.ts` as the M1 `none` control and use separate acquisition `RESTORE` and explicit M1 `size` replay receipts. | Add a candidate-specific public case if the existing anchors cannot discriminate the new route. |
| ST-08 | `test/rd05/boing-ball-fallthrough-production.spec.test.ts` and `test/rd05/boing-ball-branch-output.spec.test.ts` are protected output checks. `test/rd05/boing-ball-contract-vice.spec.test.ts` controls `none` and the twin. Require serial application replay of the actual bounds-off `size` winner and both retained capture contrasts for changed startup. | Same candidate-specific rule. |
| Room byte gate and behavior | `test/rd06/drawing-bias-fill-size.spec.test.ts`, `test/rd05/vic-sprite-cost-reversal.impl.test.ts`, `test/rd06/ordered-screen-fill-vice.spec.test.ts`, `test/rd06/actor-publication-wrap-vice.impl.test.ts` and the other protected Room selectors named in the admission matrix. | Copy the unchanged parent byte test into isolated discovery; normal discovery only after its gate is green and parent admission is satisfied. |
| Room cadence | Exact-hash parent replay per 7.3.3/AR-7; independent machine, platform, ABI and semantics reviews sign the same artifact under 7.3.1. | Separate native receipt; no discovery change for the cadence gate. |
| ST-12 | Existing artifact/input and publication invariant tests plus exact changed-path rejection controls | None; no new host interface. |

## Frozen RED isolation

When a deliberately failing additive case must outlive a unit, retain its
unchanged source and digest outside shared discovery and run that exact case
in an isolated proof tree. Record the command, intended failure and passing
controls. Verify that shared discovery does not pick it up while the unit is
blocked. Activate the same bytes at the planned path once green and verify
they are discovered and pass. An uninterrupted RED → GREEN run may use the
shared tree if it leaves no failing test behind. No skips or selector changes.
If an unpromoted compiler candidate can leave an existing pin failing or
awaits exact approval, keep the candidate and any provisional test activation
in the proof tree, with independent work continuing from the last green
shared tree. This also applies if a complete gate fails after provisional
Room byte test activation: requalify before activating again, and never
remove, skip or weaken an already committed test.

**Task verify evidence:** on 2026-12-11, the existing ST-01 and Room byte host
anchors ran together under `vitest.integration.config.ts`: **15 passed
in 2 files**. `yarn test:changed --dry-run` with the finite-loop,
Boing Ball, Room and saved/acquisition anchors selected the build, host
integration and serial VICE tiers, including the saved-output test in
VICE. This is authoring baseline evidence only; it is not RED/GREEN
evidence for any new unit.

**Verify (gate):** from the root, run `yarn build`, `yarn typecheck`,
and `yarn prettier --check <touched files>`. For each scoped production
checkpoint, use `yarn test:changed --dry-run` then `yarn test:changed`
with `--include` for its new spec files, named integration anchors and
active, affected VICE witnesses. A validated direct slice may replace
an overbroad selector; name its exact tests and prove they reach the
changed path. A skipped VICE case does not count. Use strict independent
`acme --strict-segments -f cbm` against the real public listing; record
same-hash reconciliation before reading timing results. Run the major
combined gate once with `yarn install --frozen-lockfile`, `yarn build`,
`yarn typecheck`, then `yarn test:full`. Do not run VICE instances
concurrently. Run the isolated Room byte gate and same-hash cadence explicitly;
neither is implied by a green normal suite.
