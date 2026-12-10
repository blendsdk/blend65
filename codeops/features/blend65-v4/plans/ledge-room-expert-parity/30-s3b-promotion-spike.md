# S3b spike: promoting hot globals into dead borrowed bytes

> **Status**: Spike complete. The approved AR-17 shape works on the public
> Room. Scratch code was reverted; nothing here is committed compiler behavior.
> **Baseline**: public `size` 1,280 B at `35d928d8`, SHA-256 `03457ecb…`.

## Dead bytes in the current winner

The 1,280 B winner borrows `$02–$0B` and captures `$03–$0B` at entry, as in
the earlier spike. Four homes are never accessed by program code. Startup only
captures them:

| Byte | Request | Why it is dead |
|---|---|---|
| `$06` | `movePlayer` local `right` | declared, never accessed |
| `$07` | `movePlayer` local `fire` | recorded unmaterialized |
| `$09` | `playFrame` local `sample` (the frame stage) | recorded unmaterialized |
| `$0B` | `main` local `remaining` | recorded unmaterialized |

## Two steps

The spike split S3b in two. Each step was measured on the winner's own recipe
tuple only, after every recipe ran with absolute RAM operands.

### 1. Residency (0 B)

`feet`, `playerColumn`, `enemyColumn` and `jumpSteps` move to `$06/$07/$09/$0B`.
Every access stays absolute (`LDA $0006`).

| Result | Value |
|---|---|
| PRG | 1,280 B; new SHA, because the operands now point into zero page |
| Live SFA homes | unchanged at `$02–$05`, `$08`, `$0A` |
| Startup | the same captures `$03…$0B` in the same order; initializer stores after them |
| Serial VICE | player guards, actor publication: 4/4 pass |

What had to change, in the order the rejections appeared:

| Seam | Owner | What residency needs |
|---|---|---|
| Release | `storage/selection.ts` (`projectMachineStorage`) | Omit exactly the four dead requests. Releasing every unmaterialized request is wrong: it also drops a 2-byte counter home that the original-induction observer requires. |
| Resident data | `machine/lower-data.ts` | The global's data object becomes zero-page data at a fixed address. Lowering's mode choice keys on the source `zeropage` flag (`lower-state.ts:621`), so operands stay absolute. This must be a lowering input: provenance forbids editing the lowered program afterwards (`shared-storage.ts` `SharedEvidence`). |
| SFA window | `services/zero-page-globals.ts` | Carve the resident bytes out of the window at reservation, so every closure of the tuple sees it, including the placement re-closures. |
| Saved-input observer | `size-observer-input-guards.ts:324` | Accept a released `right` home. |
| Startup reuse | `size-selection.ts` `validateApplicationCandidateStartup` | `borrowedZeroPage` lists SFA homes, then zero-page data, and is compared with deep equality. Resident bytes change the order but not the set; the spike sorted it. |
| Frame delivery | `size-frame-delivery.ts` | Accept a released stage home and leave released ids out of the expected `requiredStorage`. |

### 2. Narrowing (−33 B)

A final link in lowering, after the held-value forms, rewrites every absolute
access to a resident's label as a zero-page access. Startup initializer stores
stay `STA abs` (#251).

| Result | Value |
|---|---|
| PRG | **1,247 B** (−33 B), `…:held-value-forms:sprite-between-bodies` |
| Sheet before the suffix | 1,258 B |
| Same tuple, no sheet move | 1,281 B: the shrink shows only when the sheet moves |
| Serial VICE | player guards, actor publication, ordered screen fill: 27/27 pass |

Only three further seams appeared, far fewer than the ~30 absolute-only pins a
grep suggests. The link runs after every recipe matcher:

| Seam | Owner | What narrowing needs |
|---|---|---|
| Publication form | `machine/actor-publication-shape.ts` | `zeroPageInputs` must include residents, so the rebuild-and-compare observer expects their zero-page reads. |
| Frame mirror | `size-frame-delivery.ts` | The mirror applies the same link to its expected functions, to the `LDA feet` it compares, and to the unit-update sites it proves. |
| Placement re-closures | `size-selection.ts` `trySuffixSpriteCandidate`, `tryBodySpriteCandidate` | They re-close the same lowering, so they must see the residents and the carved window too. |

## Not yet covered

- **Debug evidence.** Released requests have no inventory entry. AR-17 requires
  their `notMaterialized` symbols to stay, and two root tests pin them.
- **Selection.** The spike pinned names and addresses by hand. The real step
  must choose them: dead homes from the base winner's own certificate, and
  globals that are plain module bytes (`plainModuleBytes`), ranked by access
  count. The rank must be checked with every resident at its placed address.
- **Borrowed order.** Decided by independent challenge: compare the borrowed
  addresses as a set at the two candidate checks in `size-selection.ts` and
  leave the producer unchanged. Captures already come from the deduplicated,
  sorted `borrowedBasicBytes` (`layout/startup.ts:110–114`), so the array's
  enumeration order never reaches execution. The array must not be sorted
  after shared evidence is sealed, because machine fingerprints observe it.
- **Restore.** The Room proves restoration unreachable. A returning program
  restores borrowed bytes after its globals are dead; this needs its own canary
  or an explicit restriction to programs without restore.
- **Pins that will move.** The resource totals, the two `notMaterialized` root
  tests, and the actor-wrap body length (AR-22 covers only that one).
