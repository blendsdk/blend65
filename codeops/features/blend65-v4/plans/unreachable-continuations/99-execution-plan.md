# T-329: Ignore calls that can never run

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-329
> **Progress**: 3/3 tasks (100%)
> **Reasoning**: high — the compiler must agree on which paths are reachable before choosing code or storage
> **Baseline**: `c4c7160d`; compiler source tree `1d5375765b7b0dc265440b6a980e91093c8e1dd5`

## Objective

Accept legal programs with calls after a path that cannot reach the next
statement. The unchanged Slither rules control is the public reproducer:
`while (true) {}` is followed by a call that must never run. The same
compiler refusal affects `for (;;)`, a loop with only unreachable breaks,
an early return in a `do` body, and a switch where every arm returns.

The [language rules](../../../../../spec/05-statements-control-flow.md#52-rules)
define when a loop can exit. Like C and Rust, the compiler should accept
the program and preserve the live loop; a call on an actual exit still runs.
On the 6510, the reachable loop needs only its body and back edge. No call,
code, data, or function storage is needed for a helper that only unreachable
code references.

**Smallest viable design:** after selecting the program's functions, use the
existing reachability proof to discard disconnected blocks only in callers
with a direct call to an omitted function in one of those blocks. Storage and
code generation consume the same result. Keep the original root census,
reachable exits, and merge inputs. Keep the original source for the two proofs
that still need it: raw interrupt address retention and call-target verification
after final memory placement. Keep the emitted-target check intact.

## Tasks

- [x] 1.1.1 Independently author public compile and serial VICE tests. The old compiler refused all 26 unreachable-call checks and builds as expected; all eight reachable controls passed.
- [x] 1.1.2 Remove the disconnected continuation before allocating storage or emitting instructions. The unchanged 872-byte Slither fixture checks and builds without its completion routine. The public controls confirm that the three review findings are fixed.
- [x] 1.1.3 Compare emitted code, storage, and live behavior. The affected gate passed 551 semantic, 165 public integration, and four serial VICE tests. Independent correctness, semantics, storage, machine-code and platform reviews completed their assigned checks. The inherited loop cost is tracked separately in [#254](https://github.com/blendsdk/blend65/issues/254).

**Verify:** `yarn build`, `yarn typecheck`, targeted formatting, public
integration and serial VICE for the two new `unreachable-continuations`
specifications, and an affected checkpoint covering existing non-returning
calls, representative interrupt and storage paths, and the changed compiler
unit. Use exact before/after artifact controls to bound impact.

## Review findings

| Finding | Evidence against the first candidate | Repair |
|---|---|---|
| RV-001 | In a public build, an interrupt handler kept by a raw address disappeared when its owning helper also had the disconnected call. The regression test caught the lost dependency. | Scan original blocks for raw address dependencies. Use selected blocks for execution and generated code. |
| SM-001 | An unrelated byte write made final placement rerun the target proof. The first candidate rejected the legal program with `COMPILER_LAYOUT: Final placement widened a closed call target set`. The regression test caught the changed proof. | Keep the original source bodies in both target proofs. Keep the final checks and use selected blocks to decide which calls need them. |
| SM-002 | The next candidate restored the source facts but lost the chosen address of an adjacent zero-page byte. The public control rejected with `E10277`; the same program with a disconnected call incorrectly built. | Keep the chosen global records in the final target proof while using the original function bodies. Test both sides of the comparison. |

## Final evidence

| Witness | Result |
|---|---|
| Slither compiler control | Exact 877-byte wrapper `4e890771…2744` and identical manifest. Public check and build succeed. The 872-byte PRG `e5d721ef…ebae` has no completion routine. PAL/8580 VICE reached the self-jump at `$0996` three times with the same registers and result RAM. This checks the compiler control directly; Slither's pinned test runner has not been refreshed. |
| Empty loop | Closed-loop control and repaired case have identical 60-byte PRGs and resources. `JMP $0838` is three bytes and three nominal cycles per trip, with no loop-local storage. This matches the expert loop; it does not claim a whole-program win. |
| Real loop exit | In VICE, a projected caller repeated twice and then took the run-time exit, executed its live call, and returned to BASIC. The linked back branch stays on one page. Earlier `none` and `balanced` output already saved and reloaded the sampled byte; `size` and `speed` avoid that work. [#254](https://github.com/blendsdk/blend65/issues/254) tracks the measured six bytes and eight cycles of extra work in `balanced`. |
| Call and address safety | The raw-handler pair has identical 868-byte PRGs and retains the handler. The legal placed-call control builds with the proof facts preserved. The real adjacent overwrite rejects with `E10277` whether or not a disconnected call follows the loop. |
| D64 and other existing programs | The discarded-load disk has just a boot entry and no load state; the reached-load disk keeps one unit and one load state. Both remain 174,848 bytes. Six complete Boing Ball, Ledge Room, M1 and D64 example builds match the baseline bytes. |

Build, typecheck, targeted formatting and diff checks passed. The scoped
checkpoint includes earlier non-returning calls, switch and stack behavior,
IRQ/NMI reference and retained paths, the native NMI unwind, and public D64
publication and evidence. Runtime evidence is `VICE-verified / hardware-unverified`
with VICE 3.10; this was not a release gate. The machine comparison used the
active frozen expert 2.0.4 at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
the lowering casebook's *Loops and induction* and `MOS-PGM-1976`, with frozen
Specification 4.0.
