# T-330: Count fully interfering storage requests without searching

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-330
> **Progress**: 3/3 tasks (100%)
> **Reasoning**: high — finish the compiler check while retaining the exact storage peak
> **Baseline**: `becf49e2ea166736045dba8d6cbb2a19b160667f`

## Objective

Finish public checking and building for the unchanged Slither round-state
witness. A C or Rust programmer would expect a small sequence of normal
record updates to compile without changing the source. Keep Blend65's
[static-allocation contract](../../../../../spec/11-memory-model.md#34-frame-coloring)
and report the same exact peak for every already completing graph.

**Smallest viable design:** A request that interferes with every other
request in its region can be included in any mutually interfering set.
All weights are nonnegative. Add those weights once and use the existing
exact search on the other requests. Do this in the peak calculation after
placement. Keep interference, final homes, call/interrupt proofs and the
certificate format unchanged. Reordering the same search can help one
graph but does not remove a branch known to be unnecessary.

## Tasks

- [x] 1.1.1 Reproduce the delay with the unchanged Slither state fixture and capture the graph. The public check did not finish in 90 seconds; the captured RAM graph has 193 requests, 177 of which interfere with every other RAM request.
- [x] 1.1.2 Count those requests directly. Independent subset counts confirm 297 RAM bytes and 88 zero-page bytes. The score and combined-rule PRG, assembly, memory and cost reports match `becf49e2` byte for byte.
- [x] 1.1.3 Build, typecheck, formatting, 124 compiler storage tests, eight public CIA2 tests and five serial VICE storage tests pass. Independent correctness, storage/ABI and host performance reviews report no findings. The unchanged Slither score/state suite adds 26 passing serial VICE tests.

**Verify:** `yarn build`, `yarn typecheck`, targeted Prettier, the affected
compiler test selection, an affected public storage case and serialized
VICE. Check/build the unchanged Slither round-state body. Compare the PRG,
assembly and memory/cost reports from the earlier successful Slither score
and combined-rule builds. Preserve the test bodies and limits.

## Measured result

| Witness | Baseline | Candidate |
|---|---|---|
| Slither state wrapper `bc3469a7…ccc0` | Public check exceeds 90 s | Checks in 7.0 s and builds in 16.2 s |
| State compiler peak in RAM | 193 requests | 177 fully adjacent requests contribute 291 bytes. Exhaustive evaluation of the other 16 gives 6 bytes. Total: 297. |
| State compiler peak in zero page | 48 requests | 43 fully adjacent requests contribute 86 bytes. Exhaustive evaluation of the other five gives 2 bytes. Total: 88. |
| Slither score and combined-rule controls | Both build | Same PRGs, assembly, memory reports and cost reports |

The state build uses ACME 0.97, PAL/8580 KERNAL PRG, optimization `none`,
and disabled bounds and division checks. Its PRG SHA-256 is
`8ee1fa7f0c46290a8ce8218a2ce6fd3dc627b1fccc9e405cc9ed38b1a95fcbe6`.
The peak counts are certificate values. They are separate from physical
residency or the application plan's expert cost limits.

The affected test command was `yarn test:changed --include
test/rd05/cia2-storage.spec.test.ts --include test/rd04/shared-storage.impl.test.ts`.
The storage suite includes 1,024 small weighted graphs compared with direct
subset enumeration. The separate Slither VICE 3.10 run used a disposable
fixture copy that admits one exact `W10172` warning in each of the byte-identified
score and state wrappers. Inputs, programs and expected observations were
identical. This is VICE verification; physical hardware was not tested.

On a complete graph the peak no longer recurses after adjacency construction.
On the Slither RAM graph only 16 of 193 requests enter the search. An expensive
residual graph can still take exponential time. The actual generated program
and its resources are unchanged for the matching controls, so this is a
compiler-time improvement, with no claimed machine-code saving.

The Slither branch still uses `becf49e2`. This result is ready for its next
approved pin review. The byte limit and the separate borrowed-array store
follow-up remain open.
