# Task T-168: Audit the remaining boing-ball jumps

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Progress**: 3/3 tasks (100%)
> **Status**: Complete — qualified scratch witness; production replacement pending
> **Reasoning**: high — final NMOS branch timing, fixed placement and retained interrupt resumption
> **Phase baseline tree**: `6c1d18fb59a5a6eaa1c1d2e77ce507d4ff66d0b4` (`da17ac71`, clean)
> **Scope**: strict

## Objective

Find or rule out a next layout-only byte saving in the public bounds-off
`c64-pal-prg-kernal-6581` `size` build of boing-ball. The reference has 995
executable bytes and a 7,169-byte PRG. This is the next probe for row 10,
not authority to publish a change before a winning shape is established.

**Context:** [row 10](../issue-wave-delivery/99-execution-plan.md#session-worklist--run-top-to-bottom-2026-11-21),
[previous branch layout and AR-P4–P6](../boing-ball-parity/99-execution-plan.md#branch-placement-without-changing-the-application-instructions),
and [retained-NMI startup result](../boing-ball-parity/99-execution-plan.md#captured-value-proof-outcome).
The modification set is this plan, its preflight report, and row T-168 in the
[feature roadmap](../../00-roadmap.md#tracker). Temporary assembly,
measurements and scripts use scratch space outside the repository. The audit
does not change the worklist order, compiler, example or frozen oracles.

## Smallest viable design

Fresh-build the compiler from the named tree, use its public build on a
scratch copy, and independently reassemble the published ACME source. Require
995 code bytes, a 7,169-byte PRG and exact baseline digest
`02dcc5d489f0f4623f63b9886a12f010b63f674fbc85856623546a353ae6860a`
before deriving any edge facts. Enumerate all actual unconditional `JMP`
instructions, including branch-repair tails, in `main`.

The bounded trial moves one contiguous group of existing blocks so that one
selected `JMP` can become a fallthrough. Keep the order of instructions in
every block, retain short branch predicates, and permit branch inversion only
to preserve identical effective flag outcomes when substituting a long
branch. Do not create a new bridge, duplicate blocks or move unrelated
groups to recover a failure. Check all remaining branches for reach and page
cost, and all old fallthroughs for legal physical adjacency. Stop at one
qualified smaller witness. If no witness qualifies, give each baseline `JMP`
PC a concrete exclusion within the direct-move class or explicitly mark its
alternate arrangement untested; an untested alternative cannot support a
no-win claim. Ignore same-address aliases when counting work and report
padding separately.

Use the existing branch-only acceptance boundary: same startup, `main` origin,
ordered non-control instructions and effective successor for each outcome; no
slower edge; same seven-byte, nine-nominal-cycle raster retry; at least 63
nominal clocks before another success could reach the poll. Treat unplaced
PCs and the timing of the previously admitted application effects under
AR-P4–P6. Any selected result must still preserve ordered writes, placement and
correct resident NMI service and resumption. A shorter scratch image is
evidence for a future production plan, not a production change.

Use the rules of `packages/compiler/src/machine/branch-order-cost.ts` to
independently compare effective flag outcomes at the final assembled addresses;
its private comparator tries only the shipped order and does not verify the
scratch image. Apply the envelope requirements from
`packages/compiler/src/layout/c64-layout.ts`: no change to load extent,
non-code placement or reserved RAM, and require PRG byte identity outside
the application and reclaimed zero-fill bytes. No new search or release-time
dependency is proposed. The existing correctness, machine-code and
target-platform roles cover the audit; no additional specialist is needed.

## Tasks

- [x] T-168.41 Reproduce the public artifact and classify each remaining `main` JMP with its incoming and outgoing machine edges. Fresh compiler build and exact ACME reproduction passed; see the jump inventory below.
- [x] T-168.42 Measure an admissible smaller layout or report each baseline `JMP` PC's disposition within the direct-move class. ACME and both exact serialized VICE replays qualify the 992-byte scratch witness.
- [x] T-168.43 Verify the unchanged public controls, obtain an independent check of the measured conclusion, and record the disposition and roadmap status. Public tests 4/4, scoped Markdown and independent correctness/platform checks complete on 2026-12-01.

**Verify:** `yarn vitest run --config vitest.integration.config.ts --reporter=dot test/rd05/boing-ball-branch-output.spec.test.ts`;
ACME/PRG and scoped Markdown checks. If a smaller candidate passes structural
checks, replay the exact hashed public and scratch PRGs with the pinned VICE
3.10 launcher in `test/m1/vice-runtime.ts`. For each image, check 250 accepted
updates for source-derived stores and values. Stop on both rightward and
leftward X-update arms and require the source-predicted arm each time. Use
line-251 acceptance and elapsed PAL raster clocks to check at most one
acceptance per frame, and count skipped windows separately. No matched
miss cadence is required. In a separate replay require a real CIA2 one-shot
through retained NMINV with a stacked resume PC inside the moved application
trace in each image. Verify one acknowledgement, exact same-image
A/X/Y/P/SP/PC resumption, and the next correct update. An unavailable pinned
runtime leaves a structural witness runtime-unverified. The complete compiler
checkpoint is required for a later production change, not this audit.

## Assembled result

The public image has 995 code bytes and SHA-256
`02dcc5d489f0f4623f63b9886a12f010b63f674fbc85856623546a353ae6860a`.
Reassembling its emitted `.asm` with ACME 0.97 reproduces the PRG byte for
byte. The published `main` contains these ten physical `JMP` instructions:

| PC → destination | Form and continuation |
| --- | --- |
| `$0A71 → $0BDC` | Long dispatch to the rightward X update; other outcome branches to `$0A74`. Selected. |
| `$0A86 → $0BD2` | Long dispatch to the increasing Y update; other outcome branches to `$0A89`. |
| `$0B31 → $0A66` | Frame tail returns to the raster poll. |
| `$0B86 → $0AD1` | Pointer stores complete; publish coordinates. |
| `$0B9C → $0B5C` | Alternate color stores complete; publish pointers. |
| `$0BAF → $0B45`, `$0BCF → $0B45` | The two rotation-wrap paths continue at the color selection. |
| `$0BD9 → $0A90` | Increasing Y update returns to the boundary checks. |
| `$0BE7 → $0A82` | Long-form carry dispatch skips the high-X increment; other outcome goes to `$0BEA`. |
| `$0BED → $0A82` | High-X increment returns to the Y dispatch. |

Move the two rightward X blocks at `[$0BDC,$0BF0)` after the dispatch at
`$0A6D` and before the old leftward block at `$0A74`. Keep `BEQ` at `$0A6F`,
retarget it to the leftward block's new `$0A85`, and remove its paired
`JMP`. The rightward arm starts at `$0A71` and its carry continuation starts
at `$0A7F`. At `$0A6F`, `F0 03 4C DC 0B` becomes `F0 14`. Let ACME
recompute the block positions within `main` and regenerate the zero fill
to the existing `$2000` asset origin. The remaining jump sites are
inventoried, not claimed excluded.

| Measurement | Public | Scratch |
| --- | ---: | ---: |
| Startup executable bytes | 371 | 371 |
| Application executable bytes | 624 | 621 |
| Total executable bytes | 995 | **992** |
| Rightward dispatch nominal cycles | 5 | **2** |
| Leftward dispatch nominal cycles | 3 | 3 |
| Padding after `main` | 5,136 B | 5,139 B |
| PRG container | 7,169 B | 7,169 B |

The assembled comparison matches 38 instruction-bearing blocks and all 56
effective edges. Except for the rightward dispatch, edge costs are identical.
The same seven-byte poll at `$0A66` retries in nine nominal cycles. The
minimum from its successful branch to the next poll is 221 nominal clocks
in both graphs (219 from the post-branch checkpoint). The entry at `$0980`,
startup, saved-state and other data operands, asset at `$2000` and loaded
extent are unchanged. Outside `[$0980,$0BF0)` the PRGs are byte-identical.
No new memory write, stack use, or storage operand is introduced.

Scratch SHA-256:
`25de6c42a32a29e7e9c32e9116fd064e75446b72b16402bdaa2a01cbf37285fc`.

## Exact PAL replay

Ran VICE 3.10 with the pinned KERNAL 901227-03 ROM and the PAL/6581 fixture
on the two hashes above, one emulator at a time. The stock-IRQ run observed
post-poll `$0A6D`, then stopped at the source-predicted physical X arm
before resuming to the next post-poll checkpoint. It checked the independent
source equations for bounce, sprite position and ninth X bits, rotation,
pointer values, and colors on every update. It checked all traced VIC and
sprite-pointer write addresses in order. A free-running, interrupt-disabled
pair of CIA2 timers measured elapsed clocks between post-poll stops.
Timer B counts Timer A underflows. The confirmation replay reads the entire
four-byte cascade twice at every halted CPU checkpoint, requiring identical
samples. VICE limits the entire run to 100,000,000 clocks, well below a
32-bit wrap. Each gap was within two raster lines of a positive whole number
of 19,656-clock PAL frames. The poll bytes admit only a low raster sample of
251, and the live 9-bit raster at the post-branch stop was 251 or 252. No
acceptance occurred twice in one frame.

| Observation | Public 995 B | Scratch 992 B |
| --- | ---: | ---: |
| Source-checked updates after initialization | 250 | 250 |
| Ordered stores including initialization | 3,400 | 3,400 |
| Physical rightward / leftward arm stops | 114 / 136 | 114 / 136 |
| Skipped PAL windows in confirmation replay | 2, before updates 122 and 187 | 2, before updates 121 and 186 |

The earlier replay also missed two windows per image at different update
indices. The stock IRQ overlap schedule is not a fixed-build invariant.

Separate NMI runs set the resident NMINV owner to `$C800` before startup
and armed CIA2 Timer A as a one-shot with latch 13 at the first `$0A6D`
checkpoint. Each image accepted one real NMI inside the rightward trace:
the public image's stacked PC was the `BCS` at `$0BE5`, and the scratch
image's stacked PC was the `JMP` tail at `$0A7C`. Each read CIA2 ICR `$81`
once and resumed at its stacked PC with A/X/Y=`$66/$2F/$37`,
P masked by `$CF` equal to `$00`, and SP=`$F6`. Both kept the
resident vector and completed the next two source-correct updates with 52
ordered stores including initialization. The timing timer pair was not
used in the NMI runs.

There is no source interrupt callback, generated hook, ordinary helper call,
predecessor chain or saved-link home in this probe. With the cooperative
mapping retained, 901227-03 enters the handler through its existing
`SEI; JMP ($0318)` stub. The page-safe vector continues to point to disjoint
resident RAM, with CIA2 I/O visible. The test-only handler uses 12 B and
two result bytes, preserves A via one `PHA`, leaves X/Y untouched and owns
the final `RTI`. The bounded path costs 27 nominal handler cycles, seven
hardware entry cycles and seven cycles from four existing ROM bytes.
The CPU frame and `PHA` account for four simultaneous bytes for this one
entry. No compiler byte or storage is added; no aggregate stack, repeated
arrival, firmware-completion or delivery-deadline guarantee follows.

The four unchanged public branch/output tests pass. No compiler or frozen
test changed. Production remains 995 B; the 992 B result is scratch
evidence for a later compiler plan. This is directed
**VICE-verified / hardware-unverified** evidence, not a full checkpoint.

Independent correctness review found no major issue; its two documentation
findings were corrected by naming the distinct interrupted instructions,
spelling out the status mask and recording native reviewer routing accurately.
Independent platform review accepted the bounded PAL cadence and retained
NMI after the repeated halted timer samples and complete route accounting.
The CodeOps progress reader counted 3/3 verified; its full-plan schema
check expects a `00-index.md`, which the lightweight plan format omits.

Authority: frozen Specification 4.0, Appendix C64 §§5.1 and 9;
expert `2.0.4` at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`;
`mos-6502-family.md#bus-visible-accesses` and
`c64-memory-and-runtime.md#revision-pinned-nmi-contracts-and-costs`, with
`sfa-and-abi.md#interrupt-route-completion-gate`
(`MOS-PGM-1976`, `MOS-HW-1976`, `CBM-C64-KERNAL-03`).
