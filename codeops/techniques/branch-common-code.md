# Technique: hoist and sink code shared by every branch arm

> **Status**: Proposed · **Studied**: 2026-12-16 (source reading only; Oscar64 1.32.273, LLVM `main`
> as fetched that day, cc65 2.19)

## Problem

When every arm of a multi-way branch starts with the same loads or ends with the same stores, the
compiler emits that code once per arm. A routine that returns a slightly changed copy of a record is
the common case: every arm copies the unchanged fields and writes the whole result. An expert copies
once before the dispatch, then changes one field per arm, and shares one exit.

## Blend65 today

Same witness as `fixed-borrow-addresses.md`: 266–273 B for a four-way `stepped`. Each of the four arms
repeats the pointer setup, three field reads into temporaries and three field writes, then `RTS`.

## Comparative evidence

| Compiler | Where | How | Preconditions / limits |
|---|---|---|---|
| Oscar64 | `InterCode.cpp:15674–15746` `MergeCommonPathInstructions` (hoist), `:15748–15780` (sink); move checks `:15631`, `CanSwapInstructions` `:1347` | Moves an identical instruction from both single-entry arms above the branch, or from all plain-jump predecessors into the join | Alias and volatile checks; no calls, copies or returns moved; one instruction per iteration |
| Oscar64 | `NativeCodeGenerator.cpp:30723` `JoinTailCodeSequences`, `HasTailSTA` `:27480`, `SplitMatchingTails` `:28345`; single exit block `:68732` | Every return jumps to one exit; identical trailing instructions, and stores to the same address even when not last, sink into the join; a sub-join serves a matching subset | Register and flag (Z, C, A/X) liveness at the join |
| Oscar64 | `NativeCodeGenerator.cpp:32972` `JoinCommonBranchCodeSequences`, `:42545` `HoistCommonLoads` | Hoists identical leading runs or first loads from both arms | Not volatile; register and Z liveness |
| LLVM | `SimplifyCFG.cpp:1824` `hoistCommonCodeFromSuccessors`, `:2378` `sinkCommonCodeFromPredecessors`; `MergedLoadStoreMotion.cpp:301`; `BranchFolding.cpp:1094` `TailMergeBlocks` | Lockstep hoist/sink with one merge value per differing operand; machine tail merge with a minimum of 3 instructions | No store over a load, no memory access over a side effect; limits on skipped instructions and merge values; store motion needs a diamond (fails on a 4-way chain) |
| cc65 | `coptind.c:624–708` `OptJumpTarget1` | Cross-jump of one instruction against the fall-through tail | One instruction per step; no general hoist/sink |

## Match / applicability

Identical instructions (same opcode, mode and operand, or the same final home) at the head of all arms
of a branch, or at the tail of all predecessors of a join, where moving them preserves memory order,
MMIO order and count, flags and registers live at the destination.

## Blend65 constraints

- Runs after SFA closure on final homes (identical operands are only known then) or on symbolic homes
  that SFA later binds identically; must not invent function storage.
- Volatile/MMIO accesses never move across each other or across calls.
- Flag liveness (N, Z, C, V) at the join and at the branch must be explicit; the branch condition's
  own flags must survive a hoist.
- Interrupt-visible stores keep their order relative to other interrupt-visible accesses.

## Profitability

Removes `(arms − 1) × shared length` bytes; cycles are unchanged on each path or improve when a
sink removes a `JMP`. Hoisting a load above a branch that skips it on some path costs cycles on that
path; only hoist what every arm executes.

## Counterexamples

- An arm that writes a field another arm only reads: the read cannot move above the write.
- An MMIO read in each arm: two reads must not become one.
- A store whose value is in A on one arm and X on another: identical text, different meaning unless
  liveness says the register is the same value.

## Witness and oracles

Non-workload program: a four-way dispatch that copies a placed record and changes one field per arm.
Behaviour oracle: results for all four selectors in serial VICE, plus an MMIO-reading variant that
must keep one read per arm. Assembly oracle: one shared copy of the unchanged fields and one `RTS`.

## Owner

Partly Phase 3 (3.3 allocation-aware cleanup removes copies but does not move code between blocks)
and Phase 6 (size transforms). Proposed: an explicit task in Phase 6 (6.2) or Phase 3.
