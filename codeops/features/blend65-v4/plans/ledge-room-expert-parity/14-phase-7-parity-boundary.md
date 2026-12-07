# Phase 7 — Remaining Ledge Room parity gap

The verified public `size` image is **1,626 B**, SHA-256
`68bc88233107c6f3eedf3831da496e532dd0e7453452afef5ad41b94f85f71d3`.
The independently qualified equal-work reference is **1,106 B**, SHA-256
`4e364c74fee291269a61e569e0161a713160c23c1a0f3e07b8791e3633212fe5`.
The unchanged isolated ST-10 (SHA-256
`a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`)
failed only on `expected 1626 to be less than or equal to 1106`. The source,
manifest, ACME version, reference digest and both load headers passed.

| Public mode | Complete PRG | ZP / resident RAM / stack / scratch | Selection |
|---|---:|---|---|
| `size` | 1,626 B | 10 / 1,709 / 6 / 0 B | Complete-byte winner |
| `balanced` | 1,626 B | 10 / 1,709 / 6 / 0 B | Validated baseline; no proved Pareto timing win |
| `speed` | 1,626 B | 10 / 1,709 / 6 / 0 B | Same baseline; no proved timing winner |
| `none` | 2,335 B | 2 / 2,424 / 6 / 0 B | Byte-identical separate control |

`program.entry-to-return` remains `unknown` in all four modes. The historical
769 B twin is a separate regression image. The exact feasibility,
layout, resources and serial startup/cadence evidence are in
[Phase 6](13-phase-6-composition.md).

## Reconciled residuals

These are complete-PRG categories. The expert budgets combine several source
operations and sometimes use different representations. Subroutine totals
and disposable probe wins cannot be added to predict a new artifact.

| Category | Public `size` | Expert | Remaining |
|---|---:|---:|---:|
| Other application code and private tables | 710 B | 317 B | **393 B** |
| Drawing | 224 B | 145 B | **79 B** |
| Executed entry | 410 B | 371 B | **39 B** |
| Loaded fill | 12 B | 3 B | **9 B** |
| PRG header, BASIC stub, sprite sheet | 270 B | 270 B | 0 B |
| **Total** | **1,626 B** | **1,106 B** | **520 B** |

- **Application.** Public `movePlayer` occupies 241 B, `playFrame` 153 B,
  `publishActors` 143 B, `moveEnemy` 76 B, `main` 68 B, `floorAt` 24 B, and
  `finishRoom` 5 B. The expert combines the joystick and support conditions
  with movement, retains the player column in X, uses a patrol phase table,
  and derives token/note and animation state from fewer values. Those
  transfers and representations are not individually drop-in replacements.
- **Drawing.** The 62 B separately measured row-control gap (82 B versus
  20 B) lies within the 79 B drawing gap. The 41 B production clear and
  previously measured 37 B probe tie at complete-PRG scale. Live word-counter
  exits 40/16 stay covered; the wrap-only pointer form also needs exact
  authority to correct the existing shape oracle before it could be selected.
- **Entry and fill.** Entry comparisons preserve exact timed captures and
  include compiler module initialization. The expert counts its once-only
  initialization with the application. The 39 B accounting gap is not a
  measured removable startup block. The 9 B fill gap is placement-dependent.

## Matched predicate measurements

All compiled alternatives were built through the public `size` entry and
independently reproduced by ACME. They were disposable source copies, not
replacements for the unchanged parity input or independent runtime evidence.
The hand references read the same ZP inputs and return the same byte in A.

| Scope | Existing body | Matched comparison | Measured result |
|---|---:|---:|---|
| `floorAt` with arbitrary byte column/feet | 24 B | 22 B hand assembly | Three unsigned bounds tests, 17/20 returned in A. The pinned expert's 17 B carry-result helper uses a different contract. |
| `atGate`: `return hasToken && column == 29 && feet == 20` | 59 B | 22 B explicit return arms and 22 B hand assembly | Preserving the same short-circuit truth and 0/1 A result removes both Boolean merges; complete isolated PRG **814→777 B**. |
| Room `playFrame` with only the final return expression spelled as explicit arms | 153 B | 116 B | Complete disposable PRG **1,626→1,601 B**. The different closed placement absorbs 12 of the 37 local bytes. No production saving is claimed. |

`semantic/cfg.ts` already lowers comparison-only returns through control edges.
Its `isReturnedPredicate` rejects a Boolean name even when it is only a
condition on the left of `&&`. `semantic/lower-control.ts` instead materializes
the selected and bypassed values and merges them for a value expression.
The observed gap is in that existing producer/consumer handoff. A normal
Boolean return needs no source workaround, as with C short-circuit operators.
Blend65 must still preserve any raw Boolean byte on an actually returned
right operand, exactly evaluate effectful leaves once and in source order,
and keep all weaker or unproved cases on ordinary lowering.

## Stop boundary

**Recommended next packet:** use the existing branch CFG for returned `&&`
expressions whose selected tail is provably a canonical comparison result.
The left operand is evaluated only as a guard; the bypass is canonical false.
Retain the existing return convention, all source effects, and ordinary
lowering for a raw returned tail (including `return guard && rawTail`).
The independent challenger confirmed this is narrower and better supported
than changing the cross-call ABI or optimizing the rows first.

Require independent returned-byte and ordered-effects tests for every exit,
including effectful operands and a selected noncanonical raw tail. Rebuild the
unchanged Room below **1,626 B** with storage, layout and serial VICE evidence
before accepting the change. The shared semantic builder is also used by
`none`; a change there must not silently alter the control. If the existing
optimized recipe cannot produce a closed public win while preserving `none`
and the incumbent, stop. The disposable 25 B reduction does not establish a
path to recover all 520 B.

T-304 remains open. Any fundamental change still requires two matched
consumers that expose the same unavailable proof, independent challenge,
explicit approval and fresh preflight. Evidence is **VICE-verified /
hardware-unverified** for the selected machine; no release approval follows.
