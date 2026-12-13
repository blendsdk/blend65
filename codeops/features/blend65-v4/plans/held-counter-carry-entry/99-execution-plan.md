# Clear carry once for held-counter addition (#253)

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: gh:253
> **Baseline**: `1f40404d`
> **Progress**: 3/3 tasks (100%)
> **Reasoning**: xhigh — two carry-producing edges and the emitted branch must agree

## Objective

Move the existing carry clear for the closed X/Y `answer += byte(i)` loop
to its first entry. The existing taken `BCC` supplies clear carry on repeats.
Keep the `CLC` in the body whenever the existing first-test-elision and exact
body conditions do not establish this proof. No public setting or new optimizer
pass is needed.

The [prior ACME contrast](../held-counter-add/05-findings.md#build-and-parity-evidence)
measured a 15-byte, 77-clock SUM4 fragment against a 15-byte, 71-clock
equivalent at the same placed addresses. Confirm the whole linked artifact
and a real page-crossing back edge, including the first trip, overflow/wrap,
and a declined alternate-entry shape.

In C (with an explicit unsigned conversion) and Rust (`wrapping_add`), the
source operation describes the same wrapped byte without prescribing a carry
instruction. Blend65's own width, evaluation order and machine-observer
rules govern the rewrite.

## Exact oracle authority

The user confirmed “I approve, make it shine” in response to replacing the
loop-local carry expectation in `test/rd08/held-counter-add.spec.test.ts`
with carry clear on loop entry. Only the instruction-window assertions needed
to distinguish first entry and the actual backward branch may change. The
same-memory `ADC` and `STA`, direct held ordinal, no snapshot, no function
frame and candidate-feasibility expectations stay in force. The serial runtime
oracle and all other existing specification files are unchanged.

## Smallest viable design

Reuse the exact held-counter addition and the existing proved first-test
elision. When the two ingress edges are known, move the same `CLC` from the
body to the end of the initializing block. Authenticate it independently in
the selected-loop observer before treating carry at the selected body entry
as settled. The original layout, physical checks, and caller proof still run;
a page boundary changes only the placed cost of a taken branch.

The independent design challenge agreed with moving `CLC` after final
symbolic edge rewrites, not in arithmetic lowering: the mixed schedule may
still replace `BCC` with `BNE`, which does not establish carry. A producer
marker would not replace the independently placed edge proof. The producer
uses the arithmetic prefix because cleanup can still remove a private result
delivery after this point. The observer sees the complete cleanup result.
Neither stage needs a new proof record. Keep the existing body clear for a
single trip with nothing to save and for profiles outside the qualifying
cooperative PRGs. **Confidence: high** within that envelope.

## Tasks

- [x] 1.1.1 Update the approved assembly expectation and report baseline RED. ✅ (completed: 2026-12-13 15:07; One intended RED at loop-local CLC; independent feasibility control passed)
- [x] 1.1.2 Implement the bounded producer and placed proof. Verify refusal and real branch costs. ✅ (completed: 2026-12-13 15:18; 181 directed cases passed; ACME matched 15-byte SUM4 and page-crossing cost)
- [x] 1.1.3 Run independent review and affected verification, including serial X/Y runtime replay. Record and commit the green checkpoint. ✅ (completed: 2026-12-13 15:29; Affected gate: 2,879 passed, two Windows skips; separate serial X/Y replay 31/31)

**Verify:** `yarn build`, `yarn typecheck`, targeted formatting and `yarn
test:changed` including the assembly oracle, runtime oracle, counted entry
paths and inactive startup. See [verification](05-findings.md#verification)
for the executed checkpoint and separate policy-isolated serial VICE replay.

## Specialist agents

Correctness, machine-code and target-platform specialists cover the bounded
flag, placement and timing change under expert `2.0.4`,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, frozen Specification 4.0,
and the NMOS carry rules in `MOS-PGM-1976`. There is no new storage owner or
ABI contract.
