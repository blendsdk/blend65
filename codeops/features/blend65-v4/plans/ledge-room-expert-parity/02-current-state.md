# Current state: Ledge Room expert parity

> **Parent**: [Index](00-index.md)
> **Baseline**: `05d871f1`, `feature/ledge-room-compiler-gaps` off `develop`; 2026-12-07

## Reconciled baseline

Public build, ACME 0.97, `c64-pal-prg-kernal-6581`, checks off per the unchanged
[manifest](../../../../../examples/ledge-room/blend65.json). The expert twin is a workload
comparison only. Numbers come from the parent audit's assembled byte/map census and unchanged
[measurement record](../../../../../examples/ledge-room/measurements.md#two-bounded-compiler-repairs).

| Component                         |    `none` | Optimized modes | Historical twin |
| --------------------------------- | --------: | --------------: | --------------: |
| Header and BASIC stub             |        14 |              14 |              14 |
| Startup entry                     |       370 |             410 |              23 |
| Startup restore                   |       286 |             326 |               0 |
| Application and non-sprite tables |     1,379 |           1,140 |             465 |
| Sprites                           |       256 |             256 |             256 |
| Padding                           |        30 |             229 |              11 |
| **Complete PRG**                  | **2,335** |       **2,375** |         **769** |

- `none` SHA-256 `c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327`;
  all optimized modes `f9da076f18d0a81951cb205d35fe9a5ebd4732bd45ee75ff983fb0db3622f2d1`;
  twin `35f0aed0e36420137e407d68ddd501895fd81b34359a7a6085df0c33708e86ed`.
- Optimized code attribution: `main` 71, `floorAt` 24, `drawRoom` 337, `movePlayer` 241,
  `moveEnemy` 76, `publishActors` 233, `playFrame` 153, and `finishRoom` 5 bytes. The 410-byte
  startup entry also performs language initialization, so the 23-byte twin entry is not an
  equivalent entry-cost target. Metrics: optimized ZP 10/resident RAM 2,473/bounded stack 6;
  `none` 2/2,424/6; twin 5 application ZP bytes and no application calls or pushes.
- `$09EB` jumps to the final `$1000–$1145` restore. Closed `main` and `finishRoom` are nonreturning.
  The selected `main` machine graph cannot reach `$09EB` even when every direct call is assumed to
  return. The 326 bytes are an attribution, not an assembled improvement.
- Detached probes: forced `$0C00` PRG 2,234 B vs automatic `$0F00` 2,375 B; a 9-byte/14-cycle
  arithmetic projection vs 58 B/88 cycles at each X site before register delivery; a 49-byte/21,526
  nominal-cycle same-order clear vs 102 B/118,047 cycles, with a second two-byte ZP pair. No
  combined result or production equivalence was established. A geometry-only alternate raised by
  independent review is four sequential absolute-indexed bodies, which remove the pointer pair
  cost but duplicate code; its cost needs an assembled probe.
- [Existing replay](../../../../../test/measurements/ledge-room-vice.spec.test.ts) verified the
  fixed 28-update path in VICE 3.10. Raster distances 9–15 vs 2–5 are modulo 312; exact path timing
  and equal-work parity are **Unknown**. `size` and twin were replayed in the parent audit. No
  physical result.
- Separate correctness discrepancy reproduced in preflight: a disposable public `size` build
  accepted fixed-slot literal X values `$01FF`, `$0200`, `$0300`, plus a runtime `peekw` value.
  At slot 1 all three literal sites emit `ORA #$02` after reading `$D010`. The runtime site
  masks bit 0 of the high byte, then updates the selected `$D010` bit. `$0200` distinguishes
  the two routes. This is emitted-code evidence only; it is outside the pinned room's runtime
  coordinate domain. Do not copy the literal predicate into the new path or fold a controlled
  runtime input into it. An upstream fix needs its own specification witness and repair owner.

## Live seams

| Boundary           | Code and observed consequence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entry/restore      | [`omitUnreachableRestore`](../../../../../packages/compiler/src/machine/lower-startup.ts#L36) requires one body, no `JSR` and a sprite-publication proof. [`lower.ts`](../../../../../packages/compiler/src/machine/lower.ts#L571) hands `restoreRequired` to construction; [`startup.ts`](../../../../../packages/compiler/src/layout/startup.ts#L273) can omit the restore without shortening entry.                                                                                                                                                                                                                                                              |
| Candidate frontier | [`buildFresh`](../../../../../packages/compiler/src/services/services.ts#L377) compares optimized recipes against an equally cleaned reference and checks exact canonical identity only after an empty frontier. `.costs.json` rejects Closed `&SPRITES` backing and rejects Direct for lack of the Closed borrow prerequisites, then selects the sole remaining canonical result. [`validateNamedBorrows`](../../../../../packages/compiler/src/services/size-observer-borrows.ts#L472) and the [residual effects check](../../../../../packages/compiler/src/services/size-observer-effects.ts#L1005) are separate gates; a first fix may expose another refusal. |
| Scalar and calls   | [`lower-function.ts`](../../../../../packages/compiler/src/machine/lower-function.ts#L262) has symbolic field inputs and per-body facts; [`lower-scalar.ts`](../../../../../packages/compiler/src/machine/lower-scalar.ts#L536) materializes word shifts; [`lower-c64.ts`](../../../../../packages/compiler/src/machine/lower-c64.ts#L779) uses only nine bits here. The existing all-exit byte/flag lowering is a candidate to remeasure once Closed reaches selection. Two `floorAt` calls are not redundant: a step from column 11 to 10 on row 17 changes the floor.                                                                                            |
| Loops              | [`lower-arithmetic.ts`](../../../../../packages/compiler/src/machine/lower-arithmetic.ts#L31) already handles selected byte-ordinal addresses. The [`fixed-loop-facts.ts` producer](../../../../../packages/compiler/src/semantic/fixed-loop-facts.ts#L227) and [`lower-function.ts` consumer](../../../../../packages/compiler/src/machine/lower-function.ts#L375) share a small-loop contract; the two rows and 1,000-cell clear need exact facts, not truncation or a global cap change. [`lowerMemoryWrite`](../../../../../packages/compiler/src/machine/lower-memory.ts#L431) retains the ordinary indirect fallback.                                         |
| Final layout       | [`closeSharedStorage`](../../../../../packages/compiler/src/services/shared-storage.ts#L253) has an ordinary layout plus one optional sprite reservation. Its [draft/reclosure/rebind](../../../../../packages/compiler/src/services/shared-storage.ts#L297) is required before observers compare final candidates. [`validateFinalRepresentation`](../../../../../packages/compiler/src/services/final-representation-proof.ts#L456) and [`validateSizeObservers`](../../../../../packages/compiler/src/services/size-observers.ts#L664) are distinct.                                                                                                             |

## Technique review

Use publicly documented compiler techniques as design evidence, not language or hardware authority.

| Technique                                           | Relevant precedent                                                                                                                                                                                                                                                                      | Blend65 disposition                                                                                                                                                                                                               |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backward demanded bits, known bits                  | [LLVM DemandedBits](https://llvm.org/docs/doxygen/DemandedBits_8cpp_source.html) keeps side-effect roots and propagates width from consumers.                                                                                                                                           | Use the existing exact use/producer facts for a bounded low-nine-bit consumer. LLVM does not prove live 6510 flags, interrupt effects or placement for us.                                                                        |
| Narrow induction index and affine base              | [LLVM-MOS code generation](https://llvm-mos.org/wiki/Code_generation_overview) and its [EuroLLVM presentation](https://llvm.org/devmtg/2022-05/slides/2022EuroLLVM-LLVM-MOS-6502Backend.pdf) show a wide base plus a narrow index; explicit flags and scarce registers drive selection. | Compare page-and-tail alternatives inside current loop/closure contracts; include the NMOS bus sequence. An ordinary computed pointer does not acquire a new source restriction.                                                  |
| Closed reachability, register delivery and inlining | LLVM-MOS uses whole-program static frames for non-reentrant calls; [cc65's documented C ABI](https://cc65.github.io/doc/cc65-intern.html#s2) normally stages additional arguments on a C stack. Ordinary C and Blend65 both permit computed addresses and helper calls.                 | Reuse Blend65's closed graph and static-frame rules. Retarget existing A/X/Y or flags only where observed clobbers and IRQ/NMI permits; do not import a software stack, mandatory inlining, a new IR or an unproved C alias rule. |

Authority: [expert 2.0.4 frozen release](../../../../../.agents/skills/blend65-domain-expert/qualification/release.md#current-204-release),
content `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, Specification `BLEND65-SPEC-4-038b70e906c48ad9649793fce39602886fbbf21e3b0f9bdec3b7faaa63fd538b`.
Normative headings: equivalent-work accounting, storage closure, interrupt entry and exit, frame
budget and volatile device memory; source keys `MOS-PGM-1976`, `MOS-HW-1976`, `CBM-C64-KERNAL-03`,
`VIC-BAUER-2024`, `ACME-097-R266`, `VICE-310-MANUAL`.

## File-size verdicts

Planning-time measurements at `05d871f1`; 700 lines is a signal, not a file maximum. Keep
production changes in the bounded owners below instead of expanding an existing long routine.
No split is a prerequisite. Recheck any added modification path before a phase.

| Existing file                                                                             | Lines / commits (90 days / total)             | Verdict for planned change                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `machine/lower.ts`                                                                        | 745 / 45 / 45                                 | Keep source-to-machine orchestration together; retain the proof in `lower-startup.ts` and keep any integration at the existing startup handoff.                                                                                                                               |
| `machine/lower-function.ts`, `machine/lower-c64.ts`                                       | 1,354 / 45 / 45; 932 / 20 / 20                | Keep the function state's construction and the platform dispatcher intact in this task; put selection logic beside the existing facts/selected case, requiring no broad dispatcher split. Reject a design that needs to export private dispatch state just to separate files. |
| `services/services.ts`, `services/size-selection.ts`, `services/size-observer-borrows.ts` | 1,060 / 39 / 39; 1,104 / 28 / 28; 780 / 5 / 5 | Keep exact pipeline orchestration, tuple validation and borrow walk within their separate existing owners. A change at one admission or comparison boundary is not authority to extract unrelated build/run or proof subroutines.                                             |
| `layout/startup.ts`, `layout/c64-layout.ts`                                               | 938 / 14 / 14; 1,111 / 33 / 33                | Existing restore and placement consumers are compatibility checks. Reuse rather than change them if their existing contracts suffice; no file-size refactor is scheduled.                                                                                                     |

`lower-startup.ts`, `lower-arithmetic.ts`, `shared-storage.ts`, and the existing Ledge replay
are below the signal. Measure new files and confirm final verdicts once the exact producer/consumer
diff is available; no existing test is modified.
