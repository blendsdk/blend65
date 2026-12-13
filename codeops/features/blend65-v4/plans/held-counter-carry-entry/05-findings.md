# Held-counter carry on entry — evidence

## Assembly and cost

The approved assembly assertion failed once on the final #116 baseline because
its selected loop still ran `CLC` before each `ADC`. Candidate feasibility
passed. After the change both assertions passed; the same-address access,
no-snapshot, zero-frame and X/Y candidate checks remain in the test.

An in-memory baseline replay used `1f40404d` for the five changed compiler
modules and the same public build inputs as the candidate. ACME 0.97 reconciled
both builds. On PAL/6581, SUM4's loop at `$083D` is still 15 bytes:

| Construction | Exact bytes | Work clocks through the false branch |
| --- | --- | ---: |
| Body clear | `a2008a186d66088d6608e8e00490f3` | 77 |
| Entry clear | `a200188a6d66088d6608e8e00490f4` | 71 |

Both `size` and `speed` produce a **103-byte PRG**, 101 loaded and 105
resident bytes, three program-stack bytes, and no function storage, zero page
or scratch. Full linked nominal path costs:

| Witness | PRG bytes | Baseline cycles | Candidate cycles |
| --- | ---: | ---: | ---: |
| SUM4, `size` and `speed` | 103 | 196–198 | 190–192 |
| Signed overflow (127, two trips) | 103 | 158–160 | 156–158 |
| Unsigned wrap (250, eight trips) | 103 | 272–274 | 258–260 |
| Four trips with a real page-crossing back edge | 291 | 425–427 | 419–421 |
| Single trip, byte-identical | 103 | 139–141 | 139–141 |
| Conditional body, byte-identical | 173 | 464–518 | 464–518 |

The crossing branch ends at `$0908` and moves its target from `$08FB` to
`$08FC`; the taken-edge page penalty still applies on all three repeats. Every
paired cost vector kept the same resources. SUM4 `none` and `balanced` still
publish the same byte-identical 165-byte image. Counts are nominal CPU clocks,
excluding VIC stalls, interrupt service and firmware time.

The existing loop-body clear is a normal supported form for a single trip
with nothing to save. The focused implementation controls reject a substituted
`SEC`, a `BNE` repeat edge, and an update edge that enters the body without
the comparison. They mutate only placed evidence, leaving symbolic source
correspondence intact.

## Verification

`yarn build`, `yarn typecheck`, targeted formatting and the affected
`yarn test:changed` checkpoint passed. The checkpoint ran **2,865 compiler
tests** (two existing Windows-only skips), **7 public integration tests** and
**7 serial VICE tests**. The unchanged runtime specifications cover all four
optimization goals for counted output and SUM4, signed overflow and unsigned
wrap for the held-counter addition.

A separate replay ran **31/31 serial VICE 3.10 cases** across PAL/NTSC ×
6581/8580. A measurement-only filter chose the existing X or Y recipe without
changing its lowering, binding or assembly. The matrix exercised bounds on
and off, the first trip, one trip, wrap and overflow, a genuine crossing back
edge, and a conditional loop that keeps the fallback. In two additional
first-entry cases the source executed `padding += 1` from 255 before the call
to `work`; VICE observed C set at the assembled entry for both X and Y and
observed the correct first sum and flags.

The replay checked the assembled loop bytes, answer values and ordered
read/write pairs, registers and binary arithmetic flags at every store, and
the genuine BASIC return with restored status, stack, processor port/DDR and
CIA2 DDRA. **VICE-verified / hardware-unverified.**

## Independent review

| Reviewer | Result |
| --- | --- |
| Design challenge | Move the existing `CLC` after symbolic edge rewrites, then authenticate both ingress edges in the placed observer. Keep the existing body-clear form. |
| Correctness | No production finding. The exact-authority review verified that the other specification expectations are unchanged. RV-001's approved first-entry check now anchors the instruction window to the assembled function entry. |
| Emitted machine code | No change-induced finding. The linked same-page and crossing cases match the expected equal-byte improvement. Single-trip control removal remains separate; [#209](https://github.com/blendsdk/blend65/issues/209) documents the one-trip proof precedent and [#210](https://github.com/blendsdk/blend65/issues/210) owns general expansion discharge. |
| Target platform | No static finding for cooperative KERNAL PRGs. There is no new interrupt, device access, bank switch, or stack contract. Existing returning 901227-03 firmware restores A/X/Y and the interrupted status through `RTI`; the proof does not claim externally bounded interrupt latency or aggregate stack. |

Authority: frozen Specification 4.0; expert `2.0.4`,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
`mos-6502-family.md#status-flags-as-dataflow` (`MOS-PGM-1976`),
`c64-memory-and-runtime.md#interrupt-entry-and-exit-contracts`
(`CBM-C64-KERNAL-03`), `ACME-097-R266`, `VICE-310-SOURCE`.

## Issue closes

| Issue | PR | Commits | Branch | State |
| --- | --- | --- | --- | --- |
| gh:253 | — | 712b304e4da189b9b5729bc5a227828a585f3783 | feature/ledge-room-compiler-gaps | awaiting merge |
