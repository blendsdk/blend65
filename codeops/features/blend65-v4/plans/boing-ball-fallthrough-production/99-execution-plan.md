# T-168: Publish the verified boing-ball fallthrough layout

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Progress**: 5/5 tasks (100%)
> **Reasoning**: high — final NMOS branch timing, physical layout, source ranges and resident NMI
> **Phase baseline tree**: `9dfc6913ebebf80439f1a7d233f7366ed393ed60` (`0178b814`, clean)
> **Scope**: strict

## Objective and authority

The public `buildProject` PAL/6581 `size` build with bounds checks off must
publish the exact [992-byte fallthrough witness](../boing-ball-fallthrough-audit/99-execution-plan.md#assembled-result).
It must keep the 371-byte startup, `main` at `$0980`, 7,169-byte PRG, the
same placed code/data obligations, the nine-cycle raster retry, silent
fallback on a refused optional move, and all ordered source effects.
`balanced`, `speed`, and `none` retain their existing boing-ball artifacts.
The [AR-P4–P6 rulings](../boing-ball-parity/99-execution-plan.md#branch-placement-without-changing-the-application-instructions)
cover the previously proved class's unplaced internal PC and application
write timing. Preserve valid resident NMI service, acknowledgement and
same-image resumption. The startup-specific AR-P7 is not needed.

The user authorized production delivery on 2026-12-01. The bounded
modification set is `machine/branch-order-cost.ts`, `machine/block-layout.ts`
and its existing branch-order implementation tests; the existing
`layout/c64-layout.ts`, `services/shared-storage.ts` and `services/services.ts`
publication seam, and a directed late-refusal service implementation test (all under
`packages/compiler/src/`); the new `test/rd05/boing-ball-fallthrough-production.spec.test.ts`;
this plan, its preflight report, and the feature roadmap. Existing
specification tests, authority, example, and worklist order are frozen.

## Smallest viable design

Keep the original validated FIFO/LIFO and recipe decisions. The fresh
baseline confirms that boing-ball publishes the exact canonical fallback,
not a reconstructed recipe. Only after that same canonical pair has been
selected and accepted, try one move inside its final envelope at the
existing publication seam. Gate it by the actual manifest mode `size`
with bounds checks off and the existing PAL/6581, sole-main, nonreturning
and checked raster/source-observer admission. No new pass, search, or
runtime.

In the placed main, examine the long branch immediately on raster success.
Its old `JMP` target must be an isolated, contiguous two-block trace: the
first has a long branch to the physically following second block or a shared
join; the second has an unconditional jump back to that same join. Require
both blocks to carry instructions and be adjacent in the placed array.
Decline a trace starting after a zero-byte alias or any predecessor that
requires physical adjacency. The only incoming branches to the selected
two blocks must come from the dispatch and the first block of the trace.
Other same-address aliases stay with their existing owners. Move the pair
before the other dispatch arm, retain the original branch predicate,
shorten its encoding and let the moved trace be its untaken fallthrough.
Keep every other block, source association and non-control instruction
intact. Do not select by program name, numeric PCs, local names or
generated label suffixes.

Reuse block-origin assignment without re-running the existing block
scheduler on the already ordered graph. Require physical adjacency on every
fallthrough, legal relative displacements, ordinary-RAM dummy accesses, the
same effective flag outcomes and per-edge costs no worse against the current
layout. Both layouts must retain the 63-clock minimum raster return proof.
Decline non-CFG references from startup or main to any internal block
label, including labels of untouched blocks that would shift. Retain the
original raster poll PC. Require entry
identity, a three-byte reduction, unchanged non-code reservations and load
extent. Revalidate the whole candidate before rebuilding code/fill.

The original canonical tuple and its pure serialization stay intact. The
shared-storage owner attests the alternate using the same closed certificate
and bound program. Require an identical published cost vector (same payload,
resources and nonreturning path), the canonical observer prechecks against
the new physical addresses, valid final callable proof and successful pure
serialization before replacing the output. A refusal of the alternate
keeps the original tuple and serialization without a new diagnostic.
Process cancellation, ACME and I/O/publication errors retain their existing
handling; there is no alternate assembly or publication retry.

The existing machine-code, target-platform, ABI and correctness roles cover
the applicable domains; no new specialist or infrastructure is needed.
Authority: frozen Specification 4.0, Appendix C64 §§5.1 and 9;
expert `2.0.4` at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`mos-6502-family.md#bus-visible-accesses` and
`c64-memory-and-runtime.md#revision-pinned-nmi-contracts-and-costs`.

## Tasks

- [x] T-168.44 Preflight the exact production design. Independent oracle and fresh build give one RED (995, baseline hash and `F0 03`) with eight passing controls. The setup path was corrected before the meaningful RED run; no expected value changed.
- [x] T-168.45 Implement and verify the bounded move. Fresh public output is 992 code B and matches the scratch digest exactly; nine public tests passed, including the unchanged existing controls.
- [x] T-168.46 Qualify fallbacks and evidence consumers. The production digest passed directed VICE (250 updates and a separate in-trace NMI); byte ranges, padding, reservations, resources and all 276 public debugger ranges match. Thirteen directed implementation checks pass, including the physical page penalty, stranded alias and late refusal with one ACME invocation.
- [x] T-168.47 Complete independent review, fresh install/build/typecheck, changed-host checks and the full serialized VICE gate. All passed; retry details below.
- [x] T-168.48 Record the verified result in the plan and feature roadmap as part of the local checkpoint. #168 remains open for wider parity.

**Task verify:** `yarn workspace @blend65/compiler build`, then
`yarn vitest run --config vitest.integration.config.ts test/rd05/boing-ball-{branch-output,fallthrough-production}.spec.test.ts`
and directed compiler branch-order tests. The new specification is
`test/rd05/boing-ball-fallthrough-production.spec.test.ts`.

**Verify (gate):** `yarn install --frozen-lockfile`, `yarn build`,
`yarn typecheck`, `yarn test:changed --host`, and `yarn test:full`.
Run directed PAL replays serially and do not claim physical hardware proof.
The direct replay uses the existing `test/m1/vice-runtime.ts` launcher on the
public generation file; source checks use the bounce, rotation and ordered
store equations from the existing Boing Ball VICE contract. Observe the
post-poll and both arm entry points, CIA2 cascaded halted clocks bounded by
100 million cycles, and the same `$C800` resident owner and one-shot as
the scratch audit. Preserve hash-bound results for both distinct runs here.

## Production evidence

| Surface | Verified result |
| --- | --- |
| Public PAL/6581 `size`, bounds off | 992 code B, exact qualified SHA-256 `25de6c42a32a29e7e9c32e9116fd064e75446b72b16402bdaa2a01cbf37285fc`. |
| Dispatch | At `$0A6F`, `F0 03 4C DC 0B` → `F0 14`. The rightward edge drops from five to two nominal clocks; the leftward edge remains at three and the other 55 effective edges do not slow. |
| Layout and costs | Startup 371 B; `main` 624 → 621 B, entry `$0980`. PRG still 7,169 B, payload 7,167 B. Fill 5,136 → 5,139 B; non-code intervals, 10 ZP B, 7,247 resident B, one program stack B and zero scratch unchanged. |
| Debug evidence | All 276 `main` ranges match baseline source origins, owners and contexts after remapping. The dispatch range is three bytes shorter; its source association is unchanged. |
| Excluded controls | Exact `none`, `balanced`, `speed`, bounds-on `size`, and PAL/8580 `size` baselines preserved. New oracle and frozen public tests pass 9/9. |
| PAL VICE replay | 250 source-derived updates, 3,400 ordered stores, 114 rightward and 136 leftward arm stops, raster lines 251/252, no duplicate in a frame. Three skipped windows before updates 117/182/247 in this sample. |
| Resident NMI | One CIA2 acknowledgement `$81`; stacked resume `$0A7C` inside the rightward trace. Exact A/X/Y=`$66/$2F/$37`, represented P masked by `$CF`=`$00`, SP=`$F6`; two correct subsequent updates and 52 ordered stores including initialization. |
| Late refusal | Only the optional pure serialization was forced to refuse; public fallback retained the exact 995 executable B in a 7,169 B PRG and baseline assembly, produced no diagnostic and ran ACME once. |

Directed runtime evidence uses VICE 3.10, PAL/6581 and KERNAL 901227-03:
**VICE-verified / hardware-unverified**. The unchanged test-only resident
route, nominal cost and bounded interrupt proof are recorded in the
[scratch audit](../boing-ball-fallthrough-audit/99-execution-plan.md#exact-pal-replay).

## Independent execution review

| Role | Result |
| --- | --- |
| Correctness | No findings. Confirmed late refusal, exact scope and oracle integrity. |
| Machine code | No findings. The branch and fallthrough match the audited expert sequence; executable size improves while PRG and resident costs are unchanged. |
| Static Frame Allocation and ABI | No implementation findings. Corrected the evidence row to distinguish fallback executable bytes from PRG length. |
| Target platform | No findings. Confirmed the pinned PAL raster, VIC asset placement and bounded resident NMI evidence against the emitted-layout checks. |

The new public oracle used the same SHA-256
`a737f64188d7573fca3032ecda1e45ef05273d967bd670db3b9e41efb5240988`
for the meaningful RED and GREEN runs. The existing public branch oracle
remained at `8ec61cf9850d390bb16c79d00c577a9efa50fd05f7e5b0b52dcddfb3ef298b4a`.

## Complete checkpoint

| Gate | Result |
| --- | --- |
| `yarn install --frozen-lockfile`, `yarn build`, `yarn typecheck` | Passed. Package builds ran with no cache hits. |
| `yarn test:changed --host` | Passed, including 6,437 root host tests. |
| `TURBO_CONCURRENCY=1 yarn test:full` | Passed: compiler 4,715 (two skipped), CLI 70, language server 21, VS Code 18, root host 6,437, serialized VICE 2,517 (four skipped). |

The first full run stopped at the CLI's five-second timeout for the relative
project path and relative `outDir` test (`none`). That case passed in 2.198 s
in the isolated CLI file (9/9). The full retry serialized workspace tasks and
used the same assertions, timeouts and test selection.
