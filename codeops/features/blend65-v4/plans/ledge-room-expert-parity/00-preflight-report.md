# Preflight Report: T-304 Ledge Room expert parity

> **Status**: ✅ PREFLIGHT PASSED — all 16 plan findings resolved
> **Iteration**: 3 (targeted recheck after the second scan)
> **Artifact**: The eight plan documents in this directory, excluding this report.
> **Baseline**: `05d871f1` on `feature/ledge-room-compiler-gaps`
> **Initial scan plan SHA-256**: `9ab4b0149a95d49bdb8e3bfad6c4773f1b3e3fcca536188babca16f23ea936fd`
> **Final plan SHA-256**: `3ab5b9cf45ef8b160f0d163b8373cd0c63e5fffaa7fbc85f6752ecdb1ff7e5a4`
> **Independence**: Same-session author synthesis plus fresh read-only reviewers and a separate
> design challenger. Inherited model/effort; no independent model or effort separation was verified.
> **Last Updated**: 2026-12-07

The digest concatenates UTF-8 filenames in sorted order, a zero byte, then each file's raw bytes.
The author's same-session checks are not independent. Seven read-only review packets in the first
scan and challenge provided separated code, delivery, platform and compiler perspectives. Subsequent
checks re-read the changed findings and direct dependencies. Only this plan was reviewed for the
verdict; compiler code, RD-08, example source/twin and existing oracles were context.

## Codebase Context

TypeScript/NodeNext, Node 22, Yarn 1 and Vitest. The public `buildProject` path uses checked
semantic and whole-program facts, symbolic 6510 lowering, a static storage certificate, final
layout and candidate observers. ACME 0.97 reconciles emitted 6510 bytes, and VICE 3.10 exercises
the public PAL/6581 artifact. Relevant code and evidence locations are listed in
[current state](02-current-state.md#live-seams) and cited for findings below. Applied lenses:
compiler/language correctness and source ergonomics, selected C64 platform and IRQ/NMI, function
storage and ABI, complete artifact/mode cost, and serialized evidence compatibility.

## Findings and dispositions

Dimensions scanned: ambiguities (1), assumptions (2), contradictions (3), completeness (4),
dependencies (5), feasibility (6), tests (7), security (8), edge cases (9), scope (10), sequence
(11), consistency (12) and codebase alignment (13). Static links and runnable test names were
checked separately. No independent finding called for a new support system, breaking an existing
oracle, or waiving a contract. The fixes clarify and harden the approved scope in AR-1–6.

| ID     | Severity / dimensions | Refuted first-draft assumption                                                                                                                                                                                                                                                                                    | Disposition in the plan                                                                                                                                                                                                                                                                     |
| ------ | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PF-001 | Major · 2/5/13        | Multi-helper omission on optimized canonical lowering could reuse exact-object proof and skip the retained-vs-omitted effects comparison. The PAL rewrite could also drop helpers when replacing the selected list with one body. `size-observers.ts:664–708`, `lower.ts:575–592`, `services.ts:532–560,586–594`. | Separate retained canonical proof/fallback, selectable full-restore optimized incumbent and distinct restore-free alternate. Keep the singleton gate and require both incumbent/non-win and helper-retention controls. [Design A](03-02-compiler-repairs.md#a-unreachable-restore), ST-04.  |
| PF-002 | Major · 4/5/11/13     | Removing the first `&SPRITES` rejection does not prove raw/platform coexistence, the 1,000-cell loop, or Color RAM/SID windows. `size-observer-borrows.ts:472–483`, `size-observer-effects.ts:1005–1087`. Conditional interleaving did not isolate those proofs.                                                  | Phase 2 proves the actual room using existing emitted effects on authenticated non-identical tuples before any new restore or loop form; bounded refusal stops instead of generalizing the observer. [Design B](03-02-compiler-repairs.md#b-feasible-selection-and-layout), ST-06.          |
| PF-003 | Major · 2/3/8/13      | Boolean preferred results can hide representation, startup, observer or binding/layout instability confined to a losing candidate. A later check of the surviving ordinary layout cannot recover it. `shared-storage.ts:275–289,313–369`; `size-selection.ts:600–648,1047–1092`.                                  | Carry accept, classified rejection and terminal failure through existing handoffs. Test real ordinary fallback and packed-only invariant failure with no new generation. Design B, ST-06.                                                                                                   |
| PF-004 | Major · 1/6/12        | Public `none`, optimized `Direct`, and exact optimized canonical are distinct. Optimization facts alone do not control ZP or observer lowering; adding a candidate to a shared set can change other modes' baseline. `size-selection.ts:367–398,856–875`; `services.ts:586–624`.                                  | Keep `none` as a measured control; use individually closed optimized recipes. Preserve empty-frontier identity guard and `balanced`/`speed` policies. Do not equate unknown `T` or empirical stopwatch with a production speed win. Design B, ST-07.                                        |
| PF-005 | Major · 7/11          | Pinning a baseline byte total does not prove the actual complete-PRG assertion fails for the right reason. Root discovery includes a newly added red test even if untracked. `test/measurements/ledge-room-vice.spec.test.ts:131–136`; `test/test-tiers.ts:36–54`.                                                | Run exact named ST-10 before edits on the pinned baseline, verify controls and isolate any expected RED outside routine discovery. Freeze and rerun the same assertion; activate unchanged when green. ST-10, task 1.3.2.                                                                   |
| PF-006 | Major · 1/7/9         | Four accepted polls and clean game state can still hide a skipped PAL frame. `examples/ledge-room/README.md:48–51`; existing replay `:153–159,214–230`.                                                                                                                                                           | Calibrate unwrapped clocks and enforce four consecutive physical frame IDs with the sample in frame four. Same-count extra-frame trace fails. [Reference](03-01-reference-and-measurement.md#measurement-and-pin), ST-03.                                                                   |
| PF-007 | Major · 7/9           | Late arming or checkpoint IDs alone cannot prove ordered address/value; startup zeroed the old proposed sibling-bit seed. `vice-monitor.ts:351–359,480–507`; `vice-runtime.ts:268–279`; `startup.ts:397–424`.                                                                                                     | Arm before SYS, calibrate address/order/value against deliberately wrong same-final-state traces, decode bus duties and test CIA latch consequence. Seed sprite sibling bits after startup clear. Reference, ST-02.                                                                         |
| PF-008 | Major · 7/9           | Seeded returning witness did not prove executed-entry capture equivalence. A retained NMI can change an ordinary caller byte between captures without changing final device state. [Historical controlled NMI change](../boing-ball-parity/99-execution-plan.md#captured-value-proof-outcome).                    | Exact required capture ledger and distinguishing NMI perturbation before pinning; repeat if physical zero-page borrowing changes. No new firmware entry premise or extension of earlier timing approval. Reference, ST-02/ST-05.                                                            |
| PF-009 | Major · 7             | Synthetic costs alone cannot prove public admission/selection, and one coordinate RED need not exercise separate pointer delivery. `optimizer-selection.spec.test.ts:282–296`; `lower-c64.ts:842–909`.                                                                                                            | Separate public tests for fill reversal with selected IDs and reconciled bytes, and pointer reload RED with preserving observer control. A correct incumbent comparator remains a green control. ST-07–08.                                                                                  |
| PF-010 | Major · 9/13          | The public baseline accepts `$0200`, but the all-literal path emits `ORA #$02` for slot 1, unlike runtime masking of actual bit 8. `lower-c64.ts:734–770,805–829`; independently reproduced with public ACME output.                                                                                              | Keep literal-route correctness separately owned, record the reproduction, and prohibit a new candidate that depends on the literal behavior. Runtime oracle covers column 61; stop if scope must expand. [Current state](02-current-state.md#reconciled-baseline), Design C.                |
| PF-011 | Major · 6/9/13        | An inline nine-bit oracle could pass while both actual private named word locals still materialize. Their ninth bits can overlap in lifetime; one carry cannot hold both. `room.blend:170–179`.                                                                                                                   | Admit exact private one-store/one-read proof cases, verify both unchanged-source sites, preserve evaluation order and declare overlapping bit delivery before SFA. Design C, ST-08.                                                                                                         |
| PF-012 | Major · 5/9/13        | The existing small-loop recognizer cannot prove the room's `<40` and reset/`<=15` use-site facts. `semantic/fixed-loop-facts.ts:227,324–365`; `room.blend:104–113`.                                                                                                                                               | Carry exact `0..39` / `11..15` ranges and observing exit values `40/16` into existing indexed selection without raising the generic cap. Design D, ST-09.                                                                                                                                   |
| PF-013 | Major · 5/6/11        | A locally smaller artifact can turn saved code into fill before `$0F00`; requiring it to win publicly before testing placement blocks discovery of a better composition. `closeSharedStorage` and `optimization-cost.ts:219–225`.                                                                                 | Allow a proof-clean local non-win to retain its incumbent and enter one bounded, non-publishing early placement probe; both phase gates must pass on the composed public winner, with no credit for a losing probe. [Execution gate](99-execution-plan.md#implementation-phases), Design E. |
| PF-014 | Minor · 7/13          | Reference `.asm` can force unknown-path fallback in the selector; some scopes lacked exact commands and one existing guard was listed under the wrong tier directory. `scripts/test-changed.mjs:103–110,132–165`; guard under `test/rd08`.                                                                        | Named direct fixture commands, impact gate and exact controls. Corrected the guard path. [Verification](07-testing-strategy.md#verification).                                                                                                                                               |
| PF-015 | Minor · 4             | An early proof stop might never reach the Phase 7 residual ledger.                                                                                                                                                                                                                                                | Record the valid artifact, gap or missing ceiling, and largest demonstrated blocked proof at the point of stopping. Execution gate.                                                                                                                                                         |
| PF-016 | Minor · 13            | The fixed-loop fact link pointed into `machine/`; the fact belongs to `semantic/`.                                                                                                                                                                                                                                | Verified producer and machine consumer links. Current state.                                                                                                                                                                                                                                |

## Independent challenge and rechecks

The major finding batch went to a distinct design challenger. Confirmed: discrete proof-only
admission before transform, retaining the incumbent, failure outcome separation, an isolated
baseline ceiling assertion and calibrated traces. The challenge rejected adding public `none`
to this task's candidate set: the expert `size` requirement does not require that policy change.
The final recheck cleared selectable incumbent identity and the path from a proof-clean local
non-win to a bounded composed comparison. It also checked the corrected existing test path. The
platform recheck cleared cadence, capture and trace gates. The machine-code recheck cleared the
literal-route boundary, private-local delivery and both actual row ranges; the last composition
finding was closed by the final targeted recheck. No technical finding was waived.

## Verification and limits

- Plan structure and source/test links: eight documents, 37 executable tasks, six resolved AR
  entries. The progress helper reads 0/37 completed. Formatting and scope are checked on the
  exact plan files.
- Baseline command in [Verification](07-testing-strategy.md#verification): **10 public
  integration cases passed**, covering returning/nonreturning startup and automatic/pinned
  sprite placement. A separate disposable public assemble reproduced PF-010. No full-suite run
  was needed for writing the plan. The previous parent audit's two serial runtime cases are
  baseline evidence, not qualification of these proposed changes.
- Expert baseline is [qualified 2.0.4](../../../../../.agents/skills/blend65-domain-expert/qualification/release.md#current-204-release)
  at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`. No matched expert byte ceiling, calibrated
  startup/ordered-effect trace, or compiler parity result has been produced in the planning
  turn. Phase 1 must establish those before production edits. The recorded historical replay
  is VICE-verified / hardware-unverified for its bounded path only.
