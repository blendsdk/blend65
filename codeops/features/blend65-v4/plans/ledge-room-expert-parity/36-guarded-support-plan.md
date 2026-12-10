# Guard Room support on fresh fire (AR-20 / AR-24)

The incumbent is the unchanged public 1,231 B `size` build at `88c727f4`.
The [ACME probe](35-guarded-support-spike.md) shows 1,219 B with the approved
early store. Preserve the 1,231 B construction independently.

## Contract

Read fire from the already saved sample. If it is pressed, read the old
`previousFire`; only a fresh press with zero `jumpSteps` needs the support
call. That call must still see the column before movement. On true support,
store the same jump count before the horizontal decisions; those decisions
read the same saved sample and ordinary column, not jump state. Kept in Y,
fire still reaches the original `previousFire` store on every path.
Gravity uses the original call and the column after movement.

Admit only the already-proved saved-input, resident-byte and private-call
construction. Check the exact source and machine edge shape, distinct
unaliased data, and a finite leaf of ordinary loads and comparisons. No
call, raw effect, device access or jump-state observation between the old and
new store. Refuse an independent interrupt or entry path. Keep the old
support reservation, mark its debug value `notMaterialized`, and keep the
startup captures. Prove Y and changed status through the final graph.

## Execution

- [x] Independent public size test, RED before production code only at
  `1231 < 1231`.
- [x] Source and machine admission, exact guarded placement, existing guards
  and carry/continuation proofs reclosed. Negative controls and mutations.
- [x] Public size test GREEN, independent ACME to complete bytes, other-mode
  identity, incumbent, final layout and serial VICE on actual candidate.
  Include fresh fire at feet 17 crossing the edge in both directions,
  active jump, held fire, and the existing snapshot control.
- [x] Independently review semantics, correctness, ABI, platform and emitted
  code. Update only the AR-10 selectors and the exact AR-20 debug assertion.
  Record the [result](37-guarded-support-result.md) and commit.

Authority: AR-10, AR-11, AR-13, AR-14, AR-20, AR-24, Spec 4.0, expert
2.0.4 `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`. PAL NMOS 6510, ACME
0.97, VICE 3.10.
