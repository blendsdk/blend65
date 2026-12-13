# Held-counter snapshot removal (#116)

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: gh:116
> **Baseline**: `613e33cf`
> **Progress**: 4/4 tasks (100%)
> **Reasoning**: xhigh — register lifetime, binary flag state, and final storage proof

## Objective

Deliver the snapshot-free byte addition from [#116](https://github.com/blendsdk/blend65/issues/116)
through public candidate construction and selection. Cover the checked private ordinal,
its single byte truncation and direct unsigned addition in the existing synchronous
scalar-loop envelope. Keep other shapes on the existing path; exact established oracles
and canonical `none` images remain fixed. This is a local optimization under
[R8.3–5, R8.17 and R8.21](../../requirements/RD-08-optimization-and-expert-output.md);
the program still goes through the existing final selection policy.

## Baseline

In the issue's source on PAL/6581, public builds publish 165 PRG bytes in `none`
and `balanced`, 155 in `size` and `speed`. The `size` frontier constructs both
X- and Y-held versions under both direct and closed policies. Those candidates
currently fail the body, storage or lifetime correspondence check. A read-only
probe of the two independently closed sides found:

| Side | Body | Function storage requests |
| --- | --- | --- |
| Reference | `LDA answer; CLC; ADC ordinal; STA answer` | Word ordinal, word update scratch, unread one-byte arithmetic-result request |
| X candidate | `STX snapshot; LDA answer; CLC; ADC snapshot; STA answer` | One byte for the actual ordinal snapshot |

The unused result request has no references in the final lowered program. The new
proof must identify it explicitly if it is absent from the candidate inventory.

## Design decision

**Authority:** AI — delegated by `--auto-design` (policy 1, invocation
`held-counter-add-116`). This changes an internal lowering and proof mechanism.

Keep the single-use low byte in its proved X/Y register through the code-free
cast. Transfer it into A at the arithmetic consumer; give `ADC` the same direct
RAM operand that supplied the reference `LDA`. The peer read shifts only past
the pure transfer and `CLC`, and the ordinary store still delivers the result.
Check the source chain and the complete two-layout instruction forms independently.
Allow only the exact, unreferenced one-byte arithmetic-result request to vanish
in addition to the known private word counter and update temporary. The existing
snapshot proof remains a separate supported form.

Like C with an explicit unsigned conversion and Rust's `wrapping_add`, Blend65
can change the register order without changing the wrapped value or memory
effects. Blend65's own width and source-effect rules govern the optimization.
With binary mode and carry clear, the two operand orders agree in N/Z/C/V at
the store as well.

The independent design challenger confirmed the existing lowering and observer
ownership and warned about an implicit A handoff. Carrying the selected X/Y
value to the exact consumer avoids that handoff. A fused body emitter would
duplicate ordinary load/store lowering and source attribution. **Confidence:
high** for the measured prefix. Reopen if final binding changes the operand,
the bounds or use proof fails, or the real caller can observe a changed register,
status bit or access.

## Tasks

- [x] 1.1.1 Reproduce the issue through the public build and inspect the rejected candidate.
- [x] 1.1.2 Author independent public assembly/resource and runtime specifications; record baseline RED. ✅ (completed: 2026-12-13 12:33)
- [x] 1.1.3 Close the admitted X/Y lowering and observer proof. Verify scope controls and complete costs. ✅ (completed: 2026-12-13 12:41)
- [x] 1.1.4 Run independent reviews and the affected host and serial VICE checkpoint; record evidence and commit locally. ✅ (completed: 2026-12-13 12:59; Affected gate and 28/28 policy-isolated serial VICE cases passed)

**RED:** Both public integration assertions fail at the intended boundary:
the selected body has no transfer from X/Y and the X compact candidates are
rejected. All three independent VICE behavior cases pass on the reference path,
including overflow and unsigned wrap.

**Verify:** `yarn build`, `yarn typecheck`, and `yarn test:changed` including
both new specification files and the existing loop-storage, call-return,
saved/acquisition and inactive-startup cases. See the [checkpoint and serial
replay](05-findings.md#affected-checkpoint) for executed tests and outcomes.

## Specialist agents

Correctness, SFA/ABI, emitted machine code and target-state auditors cover the
existing compiler boundaries; no new role is needed. The specification author is
independent of implementation. Domain baseline: expert `2.0.4`,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, frozen Specification 4.0.
