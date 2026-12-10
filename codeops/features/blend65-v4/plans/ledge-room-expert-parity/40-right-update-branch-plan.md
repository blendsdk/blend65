# Narrow the proved right-update transfer (#248)

> **Stopped at the existing register proof.** The 1,214 B hand form has
> an impossible fallthrough into the active-jump return. The unchanged
> `yCarriesHold` check on the placed graph passes on the incumbent and
> rejects the two-edge form because that path bypasses `STY previousFire`.
> No production change was made. The independent public witness failed
> solely at `1215 < 1215`; it moves byte-identically to the
> [paired column updates](41-guarded-column-updates-plan.md), whose
> public acceptance bound is the same.

From the 1,215 B initializer winner, the exact right-update `BCC` hand
probe is **1,214 B** (`57927761…`) with the same `$0A80` sheet, zero fill
and no additional taken-page penalty. The independent challenge selects
this local trial under the approved size-lever design. Keep the 1,215 B
incumbent feasible.

The only reachable entry executes a checked unsigned bound: the column
in A is smaller than the byte limit, with carry clear. The selected binary
`ADC #1` cannot set carry, and the sole following `STA` preserves it.
A same-page `BCC` to the original destination costs 2 B / 3 cycles,
compared with 3 B / 3 cycles for `JMP`. Carry-dependent instruction
selection with a proved input range is ordinary compiler behavior, as in
C. The emitted branch retains both successors in the compiler's graph;
all existing continuation proofs must still close on that graph.

## Execution

- [x] Independent public witness fails only at the 1,215 B bound before
  the change.
- [!] Select the exact site and recheck the bound, incoming edge,
  instructions, target and final page in the saved-input observer.
  Refuse any additional entry, clobber, unknown range or page penalty.
  Stop if this requires changing shared continuation analysis or the
  machine branch representation.
- [ ] Public size and independent ACME byte checks pass; exact AR-10
  changes only, other example/mode artifacts byte-identical.
- [ ] Verify directed guards and affected public gameplay serially in
  VICE, with both horizontal bounds, held/released fire and the original
  capture proof. Independently review and commit.

Authority: AR-5, AR-10, AR-11, AR-13, AR-14; Spec 4.0; expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, PAL NMOS 6510, stock KERNAL
901227-03 and ACME 0.97.
