# Held-counter snapshot removal — findings

## Independent review

| Reviewer | Result |
| --- | --- |
| Design challenge | Use the existing held-counter lowering and a separate exact observer case. The public reference-only result allocation must be proved unused. |
| Correctness | No production finding; the only spec changes are two new independent files. RV-001 below. |
| SFA/ABI | No findings. The selected owner needs zero function storage; a new negative control confirms even a reference from startup prevents treating the old result home as unused. |
| Target platform | No findings for the bounded stock PAL/6581 path. Steady state makes one ordinary RAM read and write per iteration; caller restoration remains under the existing startup proof. |
| Machine code | No open finding introduced by #116 after the measured follow-up disposition below. |

| Finding | Disposition |
| --- | --- |
| RV-001 — The additive opcode decoder admits undocumented `$C2` and `$E2` | Minor, report-only. The accepted bytes for the arithmetic sequence are explicit, and the legal output is independently reconciled by ACME. Correcting a hardened oracle requires exact edit authority. |
| MC-001 — Carry is cleared on each trip | Inherited from the original held-counter construction and present in #116's expert prefix. [#253](https://github.com/blendsdk/blend65/issues/253) owns the measured opportunity: clear carry once on first entry and prove the taken branch supplies it on each repeat. |
| MC-002 — The additive public assertion is local, not a complete cost cap | Bounded by the placed ACME comparison, public fixed-fixture resource report and four-profile matrix below. The automated public specification checks the instruction chain and zero function-frame storage without pinning a specific startup, rank or placement. |

## Build and parity evidence

PAL/6581 SUM4 at `size`: **155 → 103 PRG bytes**, 153 → 101 loaded,
161 → 105 resident, 428–430 → 196–198 nominal entry-to-return cycles.
The selected image has three program-stack bytes and no function storage, zero
page, or scratch. Its 101 loaded bytes contain 12 BASIC and 89 program-code bytes.
Both X/Y compact recipe families are feasible. The public `speed` build emits the
same optimized PRG; `none` and `balanced` still publish the same 165-byte image.
Only the selected artifact is claimed as public output.

The local change relative to the historical held snapshot is five bytes and
six nominal cycles per trip at absolute addressing; it also removes the
private snapshot byte. ACME 0.97 assembled the following exact placed variants
at `$083D` with `answer` at `$0866`:

| Form | ACME bytes | Local bytes | Nominal clocks, four trips |
| --- | --- | ---: | ---: |
| Selected X form | `a2008a186d66088d6608e8e00490f3` | 15 | 77 |
| Separately tracked carry-on-entry form | `a200188a6d66088d6608e8e00490f4` | 15 | 71 |

The generated comparison is byte-identical to the selected PRG fragment.
Both branches stay on the same page. This interval runs from index setup through
the final false branch, before the linked continuation. Nominal clocks exclude
VIC stalls and firmware/interrupt service; they are not wall time.

A disposable enumeration filter restricted public ranking to genuine X or Y
recipes plus the original. It did not alter lowering, binding or assembly.
All 16 X/Y × bounds on/off × four KERNAL-profile builds produced 103-byte
ACME-reconciled PRGs with no function frame; changing bounds was byte-identical
on each side. The selected PAL/6581 X hash starts `cb381bdca50c`; Y starts
`35ed9f6ca82f`. Independently bound X/Y tests retain `word` source proof and
check the frame on both bounds settings. The selected-ordinal debug evidence
records a two-byte local of type `word`, the X-held counter specialization,
and no label for a removed RAM home.

A baseline replay loaded the four changed files from `613e33cf` in memory.
Over six ordinary source fixtures at four optimization goals, **22/24 PRG hashes
were unchanged**. Only SUM4 at `size` and `speed` changed. The other fixtures
cover subtraction, multiple counter reads, word addition, a raw caller, and a
status-saving caller. Independently enumerating all 2,048 byte/ordinal pairs
also confirms the two binary operand orders agree in value and N/Z/C/V when C
and D are clear.

## Affected checkpoint

`yarn typecheck` and the `yarn test:changed` build passed. The selector ran
machine and service compiler tests (**2,861 passed, two skipped**), three
integration files (**15 passed**) and four serial VICE files (**64 passed**).
The integration set covered this opt-in, inactive startup, and acquisition size.
VICE exercised this loop's values and flags, saved input, word-loop storage, and
call/return linkage. The existing acquisition and saved size limits were
preserved. The two compiler skips are the existing Windows profile checks.

The separate policy-isolated replay passed **28/28 serial VICE cases**.
PAL/6581 ran bounds 1, 2, 4 and 8 with both register choices and both bounds
settings, including signed overflow and unsigned wrap. The other three KERNAL
profiles ran the exact four-trip fixture with both registers and bounds
settings. Each replay checked the assembled instructions, accumulator and
index registers at every store, N/Z/C/V/D/I, one answer read before each
write, stack balance, caller status, processor port/DDR and CIA2 DDRA at the
real BASIC `SYS` return. **VICE-verified / hardware-unverified.**

Authority: expert `2.0.4`, `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`;
frozen Specification 4.0; `mos-6502-family.md#status-flags-as-dataflow` and
`sfa-and-abi.md#final-storage-closure`; `MOS-PGM-1976`, `ACME-097-R266`,
`VICE-310-SOURCE`.

## Issue closes

| Issue | PR | Commits | Branch | State |
| --- | --- | --- | --- | --- |
| gh:116 | — | e7edfdd634ba91932bc466357c0e2bc89388ef9a | feature/ledge-room-compiler-gaps | awaiting merge |
