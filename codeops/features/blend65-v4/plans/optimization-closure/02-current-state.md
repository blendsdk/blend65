# Current state: optimization closure

> **Parent**: [Index](00-index.md)
> **Planning baseline**: `e122b78e`; compiler checkpoint `be89f943`

## Live owners and evidence

The following are starting observations, not proof that a historical
prototype still reaches its old rejection. Fresh measurements belong to
the first execution phase (AR-03/04).

| Unit | Live seam | Recorded evidence |
|---|---|---|
| T-119 | `packages/compiler/src/machine/fixed-loop-selection.ts:733–767`; `services/size-observer-selected-loop-layout.ts:108–172`; `services/size-observers.ts:467–479` | Prior one-trip expansion lost the counter proof. The linked observer still expects role blocks missing from a straight-line result. The Gap B host suite runs and its current single-trip case checks one read/store rather than a digest. |
| T-133 | `packages/compiler/src/machine/block-layout.ts:317–398,427–479` | A real branch is different from a zero-byte fallthrough. The reverted trial grew 261→264 B; the earlier cycle result is not size admission. |
| T-135 | `packages/compiler/src/machine/optimization-argument-delivery.ts:73–134`; `services/size-observer-low-byte-occurrences.ts:828–904` | Cleanup already has an early-store producer. The old 863→857 B hand price predates the current mixed recipe; recheck first refusal. |
| T-152 | `packages/compiler/src/semantic/nmi-register-locals.ts:778–800`; `semantic/nmi-stack-plan.ts:155–194`; `machine/lower-state.ts:860–889`; `machine/nmi-entry.ts:34–53,81–104` | 36 B / peak 6 versus expert 27 B / peak 5. Existing retention identifies a last load in one return block, not a pop and A value on every incoming edge. |
| T-155 | `packages/compiler/src/machine/lower.ts:524–591`; `services/evidence-records.ts:263–323`; `artifacts/debug-evidence-records.ts:514–553` | 9 B / 18 clocks versus 5 B / 6 clocks. Removing the initializer entry failed artifact evidence. Existing schema ownership and actual emitted ranges need checking before selecting the shorter form. |
| T-145 | `packages/compiler/src/machine/lower-aggregate-members.ts:265–365`; [acquisition receipt](../acquisition-size-gap/99-execution-plan.md) | 914 B payload / 916 B PRG / 962 B resident; 37 B payload and 50 B resident remain. Earlier 898 B contrast changed carry at `PHP`. |
| T-168 | `packages/compiler/src/layout/startup.ts:291–361,518–600`; [fallthrough receipt](../boing-ball-fallthrough-production/99-execution-plan.md) | 992 code B / 7,169 B PRG on public PAL/6581 bounds-off `size`; 371 startup B unchanged. The 966-code-byte contrast changed completed captures under retained NMI. |
| T-304 / DEF-21 | `packages/compiler/src/machine/sole-continuation.ts:123–152`; `layout/c64-layout.ts:444–503`; `services/size-frame-delivery.ts` | 1,189 complete B vs 1,106 B, gap 83 B; 50 B in player/frame/control. Code for placing an already marked continuation exists. The producer for the ordinary nonreturning tail is absent in the recorded case. The 1,166 B probe fails actor behavior and is still over the ceiling. |
| DEF-16 | `packages/compiler/src/services/size-selection.ts:869–925`; [RD-08 completed gates](../rd-08-optimizer/99-execution-plan.md); [original closure contract](../whole-input-cost-closure/03-03-closure-and-modes.md#finite-alternatives-and-termination) | RD-08 qualified saved/acquisition at 709/725 and 943/963 payload B across the four profiles. Later PAL pins report 701/914. Those are different contracts from unrestricted mixture admission and T-145's matched expert. |

Paths abbreviated to `machine/`, `layout/`, `semantic/`, `services/` or
`artifacts/` inside a row are relative to `packages/compiler/src/`.
`balanced` and `speed` may start from the validated size selection
(`packages/compiler/src/services/services.ts:1113–1135`); check identities
on the actual modes, not from assumptions about flags.

## File-size verdicts

The roadmap was the only pre-existing planning edit and is excluded as
documentation by the size checker. The code above is a read-only candidate
inventory; exact production paths depend on the qualified probe. The
planning assessment does not request a split or preauthorize edits.

| Candidate owner | Lines | Verdict when scoping the first probe |
|---|---:|---|
| `machine/fixed-loop-selection.ts` | 855 | Keep together for the current counter/occurrence handoff; extension proof belongs with the existing observer. |
| `semantic/nmi-register-locals.ts` | 803 | Keep together for now; source producer and consumer reasoning shares use, dominator and clobber facts. The final stack plan already has its own owner. |
| `services/size-observer-low-byte-composition.ts` | 1,143 | Keep the composed observer together; evaluate any narrow correspondence in its existing occurrence owner without exporting the full comparison state. |
| `services/size-selection.ts` | 1,588 | Keep the current finite selection transaction together; a new search is outside AR-04. Reassess strictly when naming a production edit, given the growth since its registry entry. |
| `services/size-observer-effects.ts`, `services/evidence-records.ts`, `machine/lower.ts`, `services/size-frame-delivery.ts` | 1,594 / 1,107 / 1,037 / 813 | Existing keep-whole rationale applies to the shared transaction or evidence owner. Reassess only the selected path. |

Apply the file-size check to each exact production set, including any
approved existing test path. No speculative registry write or
source movement follows from the inventory.
