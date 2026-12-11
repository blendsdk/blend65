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
| ST-02 | The #133 witness at `seed=0, other=4` → return 2; retain the original behavior for `seed >= 5`, a mixed incoming range and an additional entry. A proved emitted `JMP` may become the equal return with no complete PRG growth. The current zero-byte falling-through bridge cannot take the growth. | T-133, AR-12 |
| ST-03 | Reference raw-byte sample with a later argument that clobbers A → callee receives the sampled byte, every argument and raw/MMIO read occurs in original order, and flags consumed afterward agree. Nested or asynchronous access to the parameter home and an unresolved alias retain ordinary delivery. | T-135, M1–3 |
| ST-04 | `CROSS_JOIN` with a genuine CIA2 NMI, both branch outcomes → one ICR read, the first write receives sample or zero as dictated by the arm, the join writes the same sample, and SP/A/X/Y/status/return state restore under the original route. Linked expert target 27 B / peak 5 using the existing accounting definition. Additional entry, unequal slot depth or A clobber retain the incumbent. | T-152, AR-02/11 |
| ST-05 | `let values: byte[3] = [9]` with seeded omitted bytes → one intended store of 9, no tail writes; public debug/cost lookup names the emitted store with its source origin, without extra emitted initializer code. An ordered effectful initializer keeps its original calls and effects. The comparable inline sequence is 5 B / 6 nominal clocks. | T-155, AR-10 |
| ST-06 | Canonical saved/acquisition witnesses on PAL/NTSC × 6581/8580 → within 725/963 loaded payload B and original resource limits; the saved query issues no fresh input read. No regression in the fixed mixed recipe, effects, and original mode controls. | DEF-16, completed RD-08 contracts |
| ST-07 | Ordinary acquisition with incoming C=0 and C=1, retained NMI before/during installation → pushed/restored P, input data, single reads, device/effect order and return match the established contract. Compare equivalent expert 877 payload B / 912 resident B and preserve the M1 source-derived `RESTORE` journey. | T-145, AR-09 |
| ST-08 | Same public Boing Ball inputs with a retained NMI writing `$0B` or `$DD02` → completed captures match, same-image return restores CPU state, game/VIC effects and raster behavior agree. The short counterexample still fails the captures. Keep the 7-byte/nine nominal taken-cycle raster ceiling and compare the equal-contract artifact including the original startup and art obligations. | T-168, AR-10/11 |
| ST-09 | Unchanged Room source/manifest and pinned expert → entire `size` PRG ≤ 1,106 B. Verify the same behavior on the linked hash with startup canaries, ordered drawing/actor/device effects, both pointer wraps, movement, win and terminal controls. Other modes and applicable predecessor/fallback tests keep their obligations. | T-304 / DEF-21, LR-1–5 |
| ST-10 | Exact public Room parity hash, calibrated native clocks and consecutive groups near the PAL line-251 IRQ window → four actual accepts per sample, both enemy directions, and full stock IRQ coverage for each excused missed window. Partial/late coverage, duplicate accepts and truncated traces fail. | Room AR-7 and parent 7.3.3 |
| ST-11 | Public expected guard refusal keeps the feasible named predecessor; separately inject a real invariant failure → no new publication. Rerank after all admitted tuples using strict linked bytes, not a local byte sum; repeat the required input and workload matrix on the combined checkpoint. | DEF-16, M2/M3/M5 |
| ST-12 | Reuse existing boundary controls: path escapes or tool failures → documented terminal refusal and no partial publication. Resolve input/output under the approved scratch root and use explicit ACME/VICE argument vectors. | M3, AR-07 |

## Test slices and commands

The paths below are existing unless noted; authoring a new file does not
authorize editing the older case. Use the existing Vitest and public
build/ACME/VICE fixtures. If a probe needs a new VICE companion, name its
path and actual checkpoint in the bounded production packet.

| Slice | Existing integration and serial-runtime anchors | Planned new host specification file |
|---|---|---|
| ST-01 | `test/rd08/finite-loop-invariant-load.spec.test.ts`, `test/rd08/finite-loop-invariant-load-vice.spec.test.ts` | `test/rd08/finite-loop-single-trip.spec.test.ts` |
| ST-02 | `test/rd05/boing-ball-branch-output.spec.test.ts` and corresponding affected serial runtime; the new witness must reach the actual predicate edge | `test/rd08/predicate-proved-return.spec.test.ts` |
| ST-03 | `test/rd08/optimizer-acquisition-output.spec.test.ts` and `test/rd08/optimizer-saved-output.spec.test.ts`; add a directed serial operand-order witness if these do not reach the moved store | `test/rd08/early-raw-argument-delivery.spec.test.ts` |
| ST-04 | `test/rd08/nmi-residual-forms.spec.test.ts`, `test/rd08/nmi-residual-forms-vice.spec.test.ts`; new both-arm CIA2 journey required | `test/rd08/cross-join-nmi-consumption.spec.test.ts` |
| ST-05 | Existing partial-array and debug-location suites, plus an active serial startup trace for the changed store sequence | `test/rd04/partial-initializer-evidence.spec.test.ts` |
| ST-06/07/11 | `test/rd05/input-saved-query-output.spec.test.ts`, `test/rd05/input-acquisition-construction.spec.test.ts`, `test/rd08/optimizer-acquisition-output.spec.test.ts`, `test/rd08/optimizer-saved-output.spec.test.ts`, `test/rd08/input-acquisition-nmi.spec.test.ts`; existing M1 acceptance | Add a candidate-specific public case only if the existing anchors cannot discriminate the new route. |
| ST-08 | `test/rd05/boing-ball-fallthrough-production.spec.test.ts`, `test/rd05/boing-ball-contract-vice.spec.test.ts`, and the retained writable capture contrasts in the parent | Same candidate-specific rule. |
| ST-09/10 | `test/rd06/drawing-bias-fill-size.spec.test.ts`, `test/rd06/ordered-screen-fill-vice.spec.test.ts`, `test/rd06/actor-publication-wrap-vice.impl.test.ts`, parent exact-hash replay and frozen ST-10 (`.txt`) | Copy the unchanged ST-10 into isolated discovery; normal discovery only when green per the parent. |
| ST-12 | Existing artifact/input and publication invariant tests plus exact changed-path rejection controls | None; no new host interface. |

**Task verify evidence:** on 2026-12-11, the existing ST-01 and ST-09 host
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
concurrently. Run isolated ST-10 and same-hash cadence explicitly;
neither is implied by a green normal suite.
