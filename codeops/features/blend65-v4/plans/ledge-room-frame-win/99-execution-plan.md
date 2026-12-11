# T-325 — Private frame win result and enemy reversal

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Progress**: 5/5 tasks (100%)
> **Reasoning**: xhigh — private result, placed flag paths, and raster cadence
> **Phase baseline tree**: `f7b22cd169af7001b3f68c151ae85c250d69f745` (`3b93ca33`)

## Objective

Qualify one strictly smaller public Ledge Room `size` entrant without
changing source semantics or placement policy.
[Design and measurement](../ledge-room-expert-parity/47-frame-win-control-design.md)
and [AR-30](../ledge-room-expert-parity/00-ambiguity-register.md) own the
two exact rewrites and oracle limits.

**Smallest viable design:** Close the private frame result and enemy branch
on the existing floor-carry winner, then offer one derived split through
the current size closure. Keep the 1,203 B and 1,209 B comparators.

**Scope:** Strict. Bounded symbolic selection, final size/observer and
storage selection seams, one new public witness and directed controls,
design/qualification records and roadmaps. Existing oracle edits are
restricted to AR-10/30 after qualification.

## Tasks

- [x] T-325.1 [spec-author] Freeze and run the independent public size and column-30 witness RED. ✅ (completed: 2026-12-11 03:17; Public witness RED only at 1203 < 1203; column-30 predecessor passed (1,203 B).)
- [x] T-325.2 Close the exact symbolic changes, private storage result and placed proof. Obtain public GREEN and directed refusal evidence. ✅ (Public witness 2/2; column 30 selects the separate 1,203 B floor recipe. Directed closure 32/32 and storage 38/38; added side-entry controls 3 RED → 3 GREEN.)
- [x] T-325.3 Independently assemble and replay the exact public candidate; verify the artifact matrix and collect four independent reviews. ✅ (1,196 B, exact ACME and serial VICE, 31/32 artifacts unchanged. Correctness and SFA/ABI rechecked RV-001; machine-code and platform reviews clear.)
- [x] T-325.4 Apply only the qualified AR-10/30 oracle edits and run affected host and serial VICE checks. ✅ (Exception review clear; final integration 8/8 and serial actor-wrap 1/1 on the qualified hash.)
- [x] T-325.5 Record the exact result, residual and proof limits; sync both roadmaps and commit locally. ✅ ([Linked result](../ledge-room-expert-parity/48-private-frame-win-result.md); ST-10 unchanged at 1,196 versus 1,106 B. T-304, DEF-21 and final cadence stay open.)

**Verify**: [Parent verification contract](../ledge-room-expert-parity/07-testing-strategy.md#verification),
the [trial qualification](../ledge-room-expert-parity/47-frame-win-control-design.md#before-promotion)
and `test/rd06/private-frame-win-size.spec.test.ts`.
