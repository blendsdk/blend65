# Technique: outline repeated code into one routine, including parameterised copies

> **Status**: Proposed · **Studied**: 2026-12-16 (source reading only; Oscar64 1.32.273, LLVM and the
> llvm-mos fork `main` as fetched that day)

## Problem

The same instruction sequence appears in several places, often differing only in an address or count
(three clear loops over three buffers, identical field-copy runs). An expert writes it once as a
subroutine and calls it with a pointer or count in zero page or X/Y. Exact-match outlining only
helps identical copies; the expert form needs the differing operand lifted into a parameter.

## Blend65 today

No outlining. A test harness that clears three placed buffers emits three loops; an expert reference
uses one `clear` routine for those and for a later board reset (`08-gap-attribution.md`).

## Comparative evidence

| Compiler | Where | How | Preconditions / limits |
|---|---|---|---|
| Oscar64 | `NativeCodeOutliner.cpp:87–241` (suffix tree, `LongestMatch`); driver `NativeCodeGenerator.cpp:72641–72866`; gate `CompilerTypes.h:17,58` | Suffix tree over final machine code per block; best `(size − 3)·(count − 1)`; outlines whole identical self-loops (`:72706–72757`); trailing JSR becomes a tail JMP | Exact operands only; same section; blocks with relative branches skipped; interrupt procedures excluded; no cycle term; **off by default** (not in `-Os`) |
| Oscar64 | `GlobalAnalyzer.cpp:179–260` `AutoInline` | The inverse decision, by a source-complexity heuristic | Separate cost model from outlining |
| LLVM | `MachineOutliner.cpp:259–375`, `:770–872`, `:1220–1290`; legality `TargetInstrInfo.cpp:2517–2592` | Module-wide suffix tree after register allocation; benefit = occurrences × size − (call overheads + size + frame overhead); greedy by ratio | Exact operands; stack-pointer and IP-relative code illegal (X86 example); bytes only |
| llvm-mos | `llvm/lib/Target/MOS/` (89 files) | No outlining hooks: the outliner is not implemented for MOS | — |

Neither outliner parameterises a differing operand: a place where Blend65 can match the expert.

## Match / applicability

- Exact: two or more identical runs of final instructions inside basic blocks (or whole identical
  self-loops), same bank/segment, not in interrupt-domain code.
- Parameterised: runs identical except for one or two absolute operands (or immediate counts), where
  each call site can load the differing values into a parameter home or X/Y before `JSR`.

## Blend65 constraints

- Runs on final placed code; the outlined routine's parameter homes and any scratch are function
  storage and must be closed by SFA (an outlining decision taken after closure must reuse existing
  closed homes or rerun closure).
- JSR/RTS preserve A, X, Y and flags, but the hardware stack grows by 2: check the stack bound and any
  PHA/PLA/TSX/TXS in the run.
- No relative branch may leave the run; no MMIO reordering (the run moves as a whole).
- Raster-timed or cycle-exact code (declared timing contracts) must not be outlined.
- Not a runtime library: routines exist only when chosen for a given program by cost.

## Profitability

Exact: saves `(size − 3)·(count − 1) − 1` bytes (RTS) and costs 12 cycles per executed occurrence;
weight by the cycle-path costs the selection already uses, so `speed` rejects hot outlining.
Parameterised: add the per-site parameter loads to the call overhead.

## Counterexamples

- Runs inside an interrupt handler, or one copy in a handler and one in main.
- A run that contains `TSX` or depends on the stack depth.
- A run in a loop on the worst-case cycle path under `speed`.
- A run whose copies differ in an operand that is the same object at different times (no proof).

## Witness and oracles

Non-workload program: three clear loops over three placed buffers of different sizes, plus two
identical field-copy runs. Behaviour oracle: memory and stack balance in serial VICE. Assembly/cost
oracle: `size` emits one routine and three calls with pointer/count setup; `speed` keeps inline loops
when the call overhead lands on the worst path.

## Owner

Task 6.1b (`99-execution-plan.md`).
