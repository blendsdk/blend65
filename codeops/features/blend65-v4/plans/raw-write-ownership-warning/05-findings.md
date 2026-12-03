# T-302 verification and review

## Authority and independent regressions

AR-P6 approved the diagnostic trigger, the W10213 registry entry and the
matching identity and test bookkeeping. The normative digest is
`1cec4a1ac4e90f7c81f892d532035a5b77b9400947cd31c751f01bcd9a3f6160`.
The foundation test binds the exact two normative changes and non-normative
inventory update and still checks the prior raw bytes and complete expert release.
The expert release remains `2.0.4` at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`.

| Independent public oracle | Before the fix | Expected distinction |
| --- | --- | --- |
| `test/rd04/raw-write-ownership-warning.spec.test.ts` | Four red, five green on `95007c3e` | Warn on private zero page, ordinary RAM, second-byte overlap and entirely covered starts. Preserve disjoint, mixed, unknown, user-owned and MMIO writes. |
| `test/rd04/raw-write-ownership-reachability.spec.test.ts` | One red, one green on the first candidate | A call after a nonreturning predecessor cannot reach the write. A returning predecessor can. |
| `test/rd04/raw-write-ownership-guard.spec.test.ts` | One red, two green on the second candidate | A sole literal `false` argument cannot reach the write. A `true` or runtime argument can. |
| `test/rd04/raw-write-ownership-indirect-guard.spec.test.ts` | Two red, two green on the third candidate; the split-byte case was independently red on the fourth | Cold address-taking and a sole resolved `false` call are silent; a `true` call or raw publication, including split bytes, still warns. |

Both `check` and `build` reproduce the failures and pass the corrected oracles.
The CLI JSON probe returned one warning on each route, with the exact source
span and no error status. `check` uses its direct, closed placement for the
advisory. If no such placement is available it preserves its pre-layout result.

## Review dispositions

- Correctness RV-001: the reviewer withdrew the separate-commit request after
  distinguishing the exact AR-P6 authority review from the implementation
  diff. Both bind atomically in one green commit.
- Correctness RV-002, SFA SF-001 and the semantics follow-up: reproduced the dead-path variants.
  Reused the same source-entry traversal, bounded Boolean arguments and
  nonreturning-call proof as the terminal-layout check. The terminal checks
  keep their existing roots and match writes to the original call sites. The
  warning follows typed calls and interrupt installations from reached operations
  and reports each source write once. Resolved indirect calls receive their
  copied Boolean arguments; raw callable publication remains conservative.
  The fix-only review cleared the split-byte case; it does not claim general
  provenance through opaque machine code. RV-003's documentation correction
  is included.
- The platform, SFA and emitted-code reviews separately traced CPU write
  visibility, final certified occupancy, layout selection and zero target cost.
  The platform and SFA agents reviewed the worktree; their native reader did not
  allow the temporary baseline diff. The primary verified the bounded Git diff
  and ran the exact baseline comparison.

## Physical placement and output

- The 12 compile-only writes exercised four optimization modes on the PAL/6581
  cooperative target. All 48 builds match `95007c3e` byte-for-byte in PRG, ASM,
  `.memory.json` and `.costs.json`. The cases include word starts covered by
  different byte positions, mixed word starts and the `$FFFF` wrap control.
- A compile-only copy of Boing Ball replaced `poke($D021, 14)` with
  `poke($0DAB, 14)`. `check` and `none` warn; the `none` publication places
  `$0DAB` inside restore code `[$0CFE,$0E17)`. `size` publishes padding
  `[$0DAB,$2000)` and emits no warning. The late raster path only admits
  fixed sprite/display stores, whose addresses are outside the changed
  code range. The existing late serializer-refusal test remains green.
- With a placed live byte ending at `$9FFF`, startup state begins at `$A000`.
  Both routes warn on a store to that RAM beneath BASIC ROM, and neither warns
  on the same program's `$D021` device write. This is compile-only evidence.
- The serial VICE cases observe the disjoint dynamic word store and wraparound,
  the foreground/IRQ disjoint case returning 37 and 11 and restoring CINV,
  and one decimal helper RAM store followed by caller and stack restoration.
  This is VICE-verified / hardware-unverified. No overlapping probe was run.

The final revision passed `yarn build`, `yarn typecheck`, 50 authority and
warning tests, 31 existing public E10277/E10273 cases, and 11 serial VICE-tier
cases. Earlier scoped runs also passed 89 compiler service and selection cases,
12 CLI cases, and 101 additional callable placement cases. The selector rejects
any worktree `spec/` change by design; this authorized exception used the
plan's directed checks. The immutable history tests and current coverage passed.
