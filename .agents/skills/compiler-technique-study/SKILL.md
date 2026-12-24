---
name: compiler-technique-study
description: Study how established compilers (Oscar64, cc65, llvm-mos, KickC, Prog8, GCC/LLVM) solve one general Blend65 code-generation or optimization problem by reading their source code, then record a technique card that maps the technique onto Blend65 with a non-witness test. Use for "how do other compilers do X", "compiler technique study", "are we reinventing the wheel", or before planning an optimization. Other compilers may be built and run in the git-ignored scratch directory. Not for changing the frozen blend65-domain-expert skill.
---

# Compiler technique study

Learn from established compilers without building a compiler for one program. This skill produces
**technique cards**; it does not change compiler code, plans or the frozen `blend65-domain-expert`
skill by itself.

## Hard rules

1. **Building and running is allowed, in scratch only.** Read the source first. When running helps,
   build the compiler from its official source at a recorded tag, or use an official release, and
   compile ports of Blend65 programs with it. Never install it system-wide. Third-party compilers
   and programs are for internal use only: never change or redistribute them.
2. **Techniques, not code.** Restate the idea in your own words. Copying another compiler's code is
   a licensing decision owned by the user.
3. **Scratch only.** Put downloaded source, builds and ports in the git-ignored session scratch directory
   (`$CODEOPS_TMPDIR`), in its own new empty directory per compiler; never in tracked paths.
4. **General problems only.** A workload (Slither, Boing Ball, Ledge Room, a tool) is a _witness_,
   never the target. A card must state the problem without naming the witness.
5. **Expert assembly stays the benchmark.** Other compilers show _how_; they never set the target
   and their output is not a parity oracle. Before comparing sizes or cycles, run both programs on
   the same inputs, compare their results, and name every rule the other compiler does not follow
   (volatile order, store order, zero-page limits). Frozen authority order is unchanged: specification,
   product decisions, `blend65-domain-expert`, primary hardware evidence.

## Where to look

| Compiler | Typical places |
|---|---|
| Oscar64 | `oscar64/GlobalOptimizer.cpp` (aggregate splitting, parameter constants, unused/constant returns), `GlobalAnalyzer.cpp` (auto-inline, zero-page, fastcall frames), `InterCode.cpp`, `NativeCodeGenerator.cpp`, `NativeCodeOutliner.cpp` |
| cc65 | `src/cc65/codeopt.c` and `coptind.c`/`coptstop.c` (peephole catalogue), `src/cc65/codegen.c`, `libsrc/runtime/` (helper ABI) |
| llvm-mos | `llvm/lib/Target/MOS/` (zero-page allocation, static stack, instruction selection) plus upstream LLVM passes (SROA, GVN, LoopStrengthReduce, MergedLoadStoreMotion, BranchFolding tail merging) |
| KickC | `src/main/java/dk/camelot64/kickc/passes/`, `src/main/fragment/` |
| Prog8 | `compiler/`, `codeGenCpu6502/` |

## Procedure

1. **State the general problem** in one paragraph, with the Blend65 source shape that shows it and
   the measured Blend65 cost (bytes/cycles per mode) against the expert idiom. Check
   `codeops/techniques/expert-rewrite-trials.md` for a trial that already answers the question.
2. **Find it in the source.** For each relevant compiler, locate where it solves the problem
   (file:line and function), and read its preconditions, limits, pass order and failure behaviour.
3. **Name the technique** and the facts it relies on (no aliasing, read-only parameter, closed call
   graph, proved range, flag liveness).
4. **Map it to Blend65.** Where it would live (semantic, SFA closure, lowering, machine
   optimization, layout), which Blend65 rules constrain it (SFA closure, interrupt domains, MMIO
   order and count, no undefined behaviour, proved call targets), and which plan task owns it. If
   none does, propose one.
5. **Define the tests**: an independent non-witness program that shows the problem, the cases where
   the technique must not apply, and the expected assembly/cost shape. Both oracles from the expert
   skill apply (behaviour from language/CPU/platform semantics; assembly/cost expectation).
6. **Write the card** and report it. Implementation then goes through the normal plan, spec-first
   tests, review and verification gates.

## Technique card

Cards live in `codeops/techniques/<kebab-name>.md`, one technique per card. Fields follow the
expert skill's Pass Rule Packet so a card can become a plan task directly:

| Field | Content |
|---|---|
| Problem | General statement, no witness name |
| Blend65 today | Source shape, generated code, measured cost, expert idiom |
| Comparative evidence | Per compiler: file:line, how it works, preconditions, limits (versions/tags recorded) |
| Match / applicability | Exact pattern, types, constants, liveness, alias/effect and range conditions |
| Blend65 constraints | SFA, interrupts, MMIO, ABI, evaluation order |
| Profitability | Byte/cycle/storage effect and when it loses |
| Counterexamples | Smallest inputs where the technique must not apply |
| Witness and oracles | Non-witness program, behaviour oracle, assembly/cost oracle |
| Owner | Plan task, or the proposed new task |
| Status | Proposed, planned, implemented, qualified |

## Feeding the expert skill

Only techniques that are implemented and qualified in Blend65 may later enter
`blend65-domain-expert`, through that skill's own version bump and qualification. This skill never
edits it.
