# Boing-ball equal-contract parity — execution plan

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Owner**: issue [#168](https://github.com/blendsdk/blend65/issues/168).
> **Progress**: 8/8 tasks (100%)
> **Status**: Complete — first bounded unit; #168 remains open
> **Reasoning**: high — volatile reads, machine startup and independently qualified assembly costs
> **Baseline**: clean local `c0201e86`; no push.

## Objective

Deliver the issue's preserved boing-ball behavior, decreasing compiler costs and a raster poll no
larger than seven bytes / nine nominal taken-loop cycles. Whole-program parity must compare the
same startup, source-order hardware effects, state, storage and timing obligations. The original
402-byte twin is not an equivalent-contract total and must not be used to claim a parity win.

**Planning target:** #168's first bounded unit: qualify the benchmark and remove the adjacent
volatile-byte comparison's private capture/reload. Later allocation or control-flow changes need
their own grounded unit before implementation; this unit alone does not close whole-program debt.

**Context:** the existing boing-ball example, twin and tests; the issue-wave delivery plan;
machine register forwarding, capture observers, comparison and retention; selected C64 profile.

**Modification set:** this task's artifacts and derived roadmap summaries; new specification and
implementation tests; the existing forwarding/retention seam; the exact user-approved twin repair
and twin-cost-pin correction below. No existing behavior assertion, `spec/`, frozen expert skill,
expressiveness ledger, source program behavior, or optimization-mode contract may change.

## Smallest viable design

1. Repair the expert twin against the frozen selected-profile and source contract, not against
   current compiler inefficiencies. Preserve source-order writes, initialize all sprite pointers
   before enable, and remove the nonreturning `JSR pointers` path. Account for startup, borrowed
   zero page, stack and asset/padding costs separately.
2. Add source-derived motion/state and startup/write-order expectations using the existing
   ACME/VICE fixtures. Keep the old sampled-state comparison unchanged.
3. Extend existing adjacent A forwarding only for a fixed-address, unsigned byte read whose
   sole use is an adjacent byte-constant equality/inequality consumed by the terminal branch.
   Domain and storage-closure protections exist, but the existing named-capture observer predicate
   does not admit this anonymous sample in a sprite-publishing program. The approved standalone
   publication proof now supplies the narrow handoff; independent review and the actual complete
   checkpoint pass, closing PF-001 within that bounded class. Keep EOR: it meets the poll
   byte/cycle floor without introducing CMP's different A/N/C contract. Zero-flag reuse stays
   separately proved. Wider, signed, dynamic, materialized, multi-use and effect-barrier cases
   retain the general lowering.
4. Retain manifest `optimization: "none"` in every canonical measurement. Optional mode probes
   must be separately labelled and never replace it. No new pass, framework, dependency, runtime,
   blanket private-memory observer waiver or game-specific source rewrite.

## Decisions and findings

| ID     | Finding / decision                                                                                                                                     | Authority and disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MC-001 | Twin omits selected-profile startup, including binary arithmetic and cooperative mapping.                                                              | Independent machine-code audit. Correct under Appendix A §5.1; do not charge unreachable restoration automatically.                                                                                                                                                                                                                                                                                                                                                                                     |
| MC-002 | Twin enables before pointer initialization, duplicates initial positions, changes X-coordinate write order, and leaves a two-byte return address live. | Independent machine-code audit plus independent design challenge; source `main.blend:78–102,161–164`, twin `68–73,195–214,238–243`. Preserve source order; no semantic relaxation.                                                                                                                                                                                                                                                                                                                      |
| MC-003 | Endpoint comparison alone is not independent behavior/trace or complete cost proof.                                                                    | Add independent expectations; preserve all existing assertions.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| AR-P1  | Exact benchmark-oracle repair.                                                                                                                         | User selected **Approve correction (Recommended)** on 2026-11-16: correct `examples/boing-ball/twin.asm` for source hardware-write order, selected-profile startup and the nonreturning JSR defect; update **only twin cost pins** in `test/rd05/boing-ball-parity-cost.impl.test.ts` to freshly verified values; add independent behavior/startup/trace tests; keep existing behavior assertions and `none` mode unchanged. Original 402 is recorded as non-equivalent, not a relaxed compiler target. |
| AR-P2  | First compiler unit keeps EOR and forwards only A.                                                                                                     | Independent challenge recommends this existing-seam correction: six bytes / eight nominal cycles saved at the poll; no user-owned semantic choice. Compiler output pins may decrease only after measured implementation evidence; AR-P1 alone authorizes no compiler-pin change.                                                                                                                                                                                                                        |
| PF-001 | Existing observer proof rejects boing-ball's sprite publications and its adapter requires a source-backed store.                                       | Resolved, not waived: the specifically approved standalone publication proof passed preflight, independent reviews and actual `yarn test:full`. The anonymous consumer has a mandatory identity-bound certificate; named-source protections and observation rules remain unchanged.                                                                                                                                                                                                                     |
| AR-P3  | Bounded asset-relative publication proof support.                                                                                                      | User selected **Approve proof (Recommended)** on 2026-11-16 for the exact reserved complexity packet in the preflight report. A standalone feasibility-grounded plan and passing preflight precede support implementation. No general hardware analyser, observer relaxation, runtime/framework, `none` policy change or broader analysis is authorized.                                                                                                                                                |

## Specialist Agents

**New specialist check: None.** Existing machine-code, SFA/ABI and target-platform auditors own
all affected contracts (`codeops/agent-routing.md:52–59`); dynamic bounded packets suffice.
Base correctness review remains required. Specification authors remain implementation-blind.
Read-only native-charter restrictions are binding; provide parent-authorized normative excerpts
where a role cannot read a hidden authority path. No permission bypass.

Expert lineage: `2.0.4`, immutable content `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`;
`6502-lowering-casebook.md#loads-stores-and-moves`, `#equality-and-unsigned-comparison`;
`mos-6502-family.md#instruction-effects`; `evidence-parity-and-recovery.md#equivalent-work-accounting`;
`c64-memory-and-runtime.md#startup-contracts`. Governing keys: `BLEND65-SPEC-4-038b70e9`,
`MOS-PGM-1976`, `CBM-C64-PRG-1982`. PAL NMOS 6510, cooperative KERNAL 6581 PRG, ACME 0.97,
VICE 3.10. Physical status remains `VICE-verified / hardware-unverified` only after runtime proof.

## Tasks

- [x] T-168.1 Independently audit twin equivalence and challenge the first lowering unit; obtain exact oracle-edit authority for surviving benchmark defects.
- [x] T-168.2 Preflight this bounded plan; independently author new behavior/startup/trace and seven-byte poll specifications; record meaningful RED before edits. Preflight completed with PF-001 open, not passed for compiler execution. Poll 9/9 RED at the unexpected capture STA; twin startup/order RED; compiled startup and 100-checkpoint trace positive controls pass. New oracle freeze and commands: [evidence](08-evidence.md).
- [x] T-168.3 Repair and assemble the twin; verify the new contract tests, unchanged frame comparison and freshly measured twin costs. Directed VICE 5/5 and cost 1/1 pass; three independent bounded reviews find no findings. Twin 442 code bytes, 7,167 payload, 12 ZP, zero retained / two transient mainline stack bytes. This task-level proof is not a full checkpoint or #168 closeout.
- [x] T-168.4 Implement the bounded adjacent volatile-read forwarding; verify the poll oracle and unchanged boing-ball behavior. Child proof tasks 1.2.1–1.2.3 pass; public 41/41 and serialized VICE 5/5 pass. Canonical code 1,599→1,593, poll 7 bytes / 9 nominal cycles. No observer guard is waived.
- [x] T-168.5 Add implementation controls for uses, adjacency, flags, observers and storage closure; measure code/resources without changing the canonical mode. Child hardening and necessary fixes pass 79 directed compiler / 42 output-cost checks. Canonical costs remain 1,593 code / 7,167 payload / 0 ZP.
- [x] T-168.6 Independently review correctness, semantics, SFA/ABI, target-platform, emitted-code costs and affected host scaling; resolve and re-verify findings. All six lenses clear; child TP-001 and PE-001/002 fixed and independently fix-reviewed without scope expansion. Complete checkpoint pending.
- [x] T-168.7 Run the required install/build/typecheck, changed/host checks and complete serialized VICE checkpoint; document any failure honestly and do not claim a green run from a rerun alone. Actual sequential `yarn test` and `yarn test:full` both exit zero; full gate 5,101.66 s, host 246/5,153, VICE 130 files/2,379 passed with existing skips. This is a green complete run, not an isolated rerun substituted for one.
- [x] T-168.8 Record measured closeout, deferral-expiry result and remaining whole-program gap; synchronize roadmaps and make a coherent green local commit using the git-commit skill. First bounded unit closes at 1,593 compiler code bytes versus equivalent twin 442; 1,151-byte gap and steady-state cycle parity remain #168-owned. Scoped deferral assessment is recorded; next dead-teardown unit is preflighted at 0/7 and waits for this local checkpoint commit. No push or issue closure.

**Verify:** targeted new contract/poll tests first; unchanged boing-ball VICE frame comparison
after each executable slice; relevant compiler forwarding/capture tests; `yarn test:changed --host`
then `yarn test` before a commit; `yarn install --frozen-lockfile`, `yarn build`, `yarn typecheck`
and `yarn test:full` at closeout. VICE executions are serialized. Markdown-only maintenance
uses targeted formatting/link/source-key checks rather than the compiler suite.

## Current row 10 baseline

Built the unmodified example from `c464ce8b` via `buildProject`, on
`c64-pal-prg-kernal-6581` with bounds checks off, and assembled the existing
twin with ACME 0.97. Code is the compiler's published `code` component or the
twin's assembled `start`–`codeEnd` range. Payload excludes the load-address word.

| Artifact | Code | Gap to twin | Payload | Padding | ZP | Reported resident RAM |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Compiler, `none` | 1,100 B | 658 B | 7,167 B | 5,031 B | 0 B | 7,238 B |
| Compiler, `balanced` / `size` | 1,016 B | 574 B | 7,167 B | 5,115 B | 10 B | 7,247 B |
| Hand-written twin | 442 B | — | 7,167 B | — | — | — |

This reproduces T-43's code counts. The compiler's two optimizing goals emit
identical PRGs and select the canonical construction. Each compiler build
reports a one-byte stack peak and no scratch. The 84 B optimized code saving
becomes padding; it does not reduce the shipped payload.

### Code by region

| Region | `none` | `balanced` / `size` | Twin | Optimized gap |
| --- | ---: | ---: | ---: | ---: |
| Cooperative entry to application entry | 326 B | 371 B | 36 B | 335 B |
| Application entry to first raster poll | 279 B | 236 B | 84 B | 152 B |
| Raster poll | 7 B | 7 B | 7 B | 0 B |
| Remaining frame code, including shared helpers counted once | 488 B | 402 B | 315 B | 87 B |
| **Total** | **1,100 B** | **1,016 B** | **442 B** | **574 B** |

The startup-to-main boundaries are `$080D` to `$0953` / `$0980` / `$0831`,
respectively. The compiler emits register, device and port captures on entry,
plus borrowed zero-page snapshots in the optimized artifact. The twin
establishes the runtime machine state without a restore snapshot. The 335 B
entry difference measures those shipped designs; deleting that entire range is
not an established safe saving. The twin's 315 B frame region includes 103 B
for `pointers` and `positions`, also called by its initialization.

### PAL frame timing in VICE

Built and assembled without changing the source or twin. VICE 3.10 used its
pinned ROMs, MOS6569R3 (312 lines, 63 clocks per line), SID 6581 and the
cooperative `$06` mapping. The BASIC SYS stub is 12 B and firmware owns loading;
the 1,024-byte asset is loaded at `$2000` in VIC bank 0. No generated interrupt
wrapper or handler runs. Stock CIA1 Timer A service uses the KERNAL `$FF48`
entry and `$EA86` `RTI`; no NMI entry was observed and none was injected.
Autostart transfer time, interrupt-independent startup cycles, and physical
timing remain unmeasured.

Collect the first 251 successful poll exits and the first 250 final back-edge
jumps with VICE non-stopping execute tracepoints and `stopwatch`. Check the
PCs against the assembled PRGs. Active update starts at the instruction after
the successful poll and ends immediately before the final `JMP` back to the
poll. The next interval includes that three-cycle nominal jump, all raster
waiting, and the next successful poll. All table times are elapsed VICE
machine clocks; they include any IRQ time and VIC stalls unless filtered.

| Artifact | Poll exit / final `JMP` PC | Active (mean; range) | Jump + wait (range) | Poll exit to next (range) | Missed windows |
| --- | --- | ---: | ---: | ---: | ---: |
| `none` | `$0A71` / `$0B5A` | 340.0; 248–635 | 19,023–39,046 | 19,601–39,320 | 2 / 250 |
| `balanced` / `size` | `$0A73` / `$0B3A` | 293.7; 217–577 | 19,077–39,091 | 19,604–39,317 | 2 / 250 |
| Twin | `$088C` / `$095D` | 244.1; 184–508 | 19,149–39,126 | 19,603–39,314 | 3 / 250 |

Without a traced IRQ during the active window, non-rotation / rotation
updates are 248–267 / 399–457 clocks at `none`, 217–234 / 340–387 optimized,
and 184–198 / 287–316 for the twin. The rotation counts include color swaps,
and the sample covers X bounces at updates 98 and 234 and Y bounces at 49,
118 and 187. A separate trace reads VIC coordinates and ninth-X bits before
the back edge; all 250 samples per artifact match motion calculated from the
source's initial state and bounds.

One PAL frame is 19,656 clocks. Every observed two-frame interval coincided
with stock IRQ service spanning the *entire* 63-clock line-251 acceptance
window. Repeat runs shifted the affected update numbers (and the optimized
count was two or three). This is a limitation of the shared exact-line poll:
the measurements do not establish one update per video frame or show that
one artifact has better cadence.

The existing cost pin passed (1/1). The three serialized VICE files for frame
state, source store order and startup passed 5/5. These results and the trace
are VICE-verified / hardware-unverified.

### Smallest next code unit

Reuse A across consecutive fixed VIC sprite-color stores of the same
immediate. At `main.blend:68–72` and in each color branch at `:136–148`,
`$D027`–`$D02A` get one color in source order. The emitted code reloads the
same immediate before each store; the twin uses one load and four stores.
The three redundant two-byte loads in each sequence expose 18 code bytes
and six nominal CPU cycles on each executed sequence. This is an assembled
window estimate, not a measured compiler reduction.

Start with the existing optimized machine cleanup and prove the same
immediate, unchanged A/N/Z, and the exact same four ordered bus writes. Do not
broaden the first unit to computed-value reuse, bank-affecting stores, or
startup snapshot ownership. Retain the `none` comparison, and qualify emitted
bytes and VICE write order independently before claiming a saving.

### Row 10 constant-color unit

The 2026-11-29 continuation selects the bounded optimization above after
the verified #241 checkpoint. Compare `LDA #v; STA color1; LDA #v; STA color2`
with the expert's `LDA #v; STA color1; STA color2`. A fixed byte store to a
VIC sprite-color register changes neither A nor N/Z, and the repeated load
would only restate them. Keep all stores distinct and in source order.

Use the existing optimized raw-memory lowering. Fixed raw operations own
their instructions' observer positions, including the leading load, so a
late dead-instruction deletion would leave a stale origin. Instead use
the last emitted direct `STA` and its exact constant-byte raw-write
origin when building the next raw operation. Both writes must target the
selected profile's sprite-color range in the same emitted block; a
changed literal, unrelated instruction, other address or unresolved
store keeps the load. The observer receives the actual shorter sequence
through its existing producer. No cross-block propagation or new pass.

- [x] Independently author the output/cost oracle and run it RED. On `e87dfb15`, four assertions failed on the extra immediate loads and all three controls passed.
- [x] Remove only the repeated loads; verify the public witness and barriers. All seven cases passed, including changed color, intervening border write, and `none` controls.
- [x] Remeasure the example, verify the ordered VIC writes in VICE, and obtain independent correctness and machine/platform review. Costs and 241 optimized checkpoints verified; all three bounded reviews reported no findings.
- [x] Run the local checkpoint and update the board with measured costs. Build, typecheck, `test:changed --host` and `test` passed; the three serialized VICE suites passed 5/5.

**Task verify:** build, typecheck, directed output and serialized VICE;
`yarn test:changed --host` followed by `yarn test` at the local checkpoint.

The unmodified boing-ball source now emits **998 B of code** in both
optimizing modes, down 18 B from 1,016 B and 556 B above the 442 B twin.
Initialization and each of the two color branches lose three loads (6 B
per sequence and six nominal CPU cycles when executed). The 7,167 B
payload does not shrink; the 18 B becomes padding. Both modes still
select the canonical construction and produce identical PRGs. There are
10 B of zero-page storage, 7,247 B of reported resident RAM, a one-byte
generated stack peak, and no scratch. `none` is byte-identical at 1,100 B.
ACME places `LDA #$02` followed by `STA $D027/$D028/$D029/$D02A`
at `$09C9` and `$0B6F`, and the `$01` form at `$0BE2`. Both are 14 B
and 18 nominal cycles. Public build controls retain a new load after
`pokew($D027,$0102)` and when `$12` changes to `$82` even though the
VIC displays the same low nibble.

Using the shared optimized PAL/6581 PRG, VICE observed initialization
plus 240 completed updates. All 241 checkpoints matched the exact count
and order of the source's VIC and pointer writes, source-derived colors,
positions and sprite pointers, and the entry stack depth. This includes
bounces and both directions of color inversion. The clock table above
remains the pre-change timing baseline; the window's nominal saving is
not an updated whole-frame timing or hardware claim.

The local checkpoint includes 276 compiler files with 4,673 passes and two
existing skips, 299 root host files with 6,391 passes, and the passing editor
and CLI workspaces. The full serialized VICE gate was not run for this bounded
unit. #168 remains open for the remaining 556 B optimized gap and parity.

### Row 10 timing after color reuse

On 2026-11-29 the three distinct PRGs were replayed serially in VICE 3.10
with pinned PAL/6581 ROM and chip settings. VICE injected the PRG (`-autostartprgmode 1`)
and ran the BASIC stub; the measurements exclude loading and end at the same
boundaries as the earlier stopwatch trace. `balanced` and `size` have the same
SHA-256 (`1466955712fdafa80fe2cc80333be189846cbfa8f405fa5757c10cc24fa57f43`).
Actual PRG opcodes locate the seven-byte poll and its back edge. Tracepoints
recorded 251 poll exits, 250 pre-back-edge samples, KERNAL IRQ entry and exit,
and stock NMI entry. All 250 poll deltas per image also matched their VIC raster
coordinates modulo 19,656 clocks.

| Artifact | Active endpoints | Active clocks (mean; range) | Jump + wait range | Poll-exit cadence range | Missed windows |
| --- | --- | ---: | ---: | ---: | ---: |
| `none` | `$0A71` / `$0B5A` | 340.9; 248–671 | 18,987–39,046 | 19,648–39,311 | 3 |
| `balanced` / `size` | `$0A6D` / `$0B34` | 291.6; 217–571 | 19,086–39,091 | 19,443–39,312 | 1 |
| Twin | `$088C` / `$095D` | 243.2; 184–525 | 19,131–39,127 | 19,440–39,313 | 2 |

Updates without IRQ service in the active interval took 248–267 / 399–457
clocks (`none`), 217–234 / 334–381 (optimized), and 184–198 / 287–316 (twin)
on non-rotation / rotation updates. In this replay, stock IRQ service spans the
entire waiting line on five of six observed misses, including every optimized
and twin miss. The remaining `none` miss did not have a full-line IRQ overlap;
its cause is not established. No stock NMI entry was observed in the sampled
windows. This is VICE-verified / hardware-unverified. The cadence distribution
does not prove that one implementation misses less often.

| Optimized region | Actual bytes | Twin bytes | Gap |
| --- | ---: | ---: | ---: |
| Cooperative entry | 371 | 36 | 335 |
| Application setup | 230 | 84 | 146 |
| Raster poll | 7 | 7 | 0 |
| Frame and shared helpers | 390 | 315 | 75 |
| **Total** | **998** | **442** | **556** |

The largest code opportunity is cooperative entry. The frozen startup
contract still requires the port readbacks and ordered mapping writes, binary
mode, live device setup, and stock interrupt behavior. A smaller startup must
distinguish those duties, needed on every path, from saving state only for a
normal return. The earlier dead-restoration unit preserved all entry captures
and its canonical public snapshot oracle. The 335 B gap is a measurement, not
a safe-removal estimate.

### Candidate: omit snapshots used only on return

A scratch compiler build left the live cooperative setup unchanged and skipped
return-only saves for the existing call-free, source-and-machine-proved
nonreturning class. The shipped `none` reference remained byte-identical. Both
optimizing modes built 679 code bytes, down 319 from 998, with a 52-byte entry
instead of 371 bytes and the same 7,167-byte payload. The prototype left the
old snapshot reservation in the memory map; this measurement credits no RAM
or stack saving. There is no runtime or selection-corpus result for the
prototype. The independent challenge found it removed one observable write:
`PHP` writes page one, and the existing nonreturnability proof permits a
literal source read from that page. The 679 B experiment is therefore not
the acceptance shape.

Use the existing nonreturnability proof and cooperative constructor. Keep
both `$0000/$0001` readbacks and the ordered latch/direction writes, CIA2
direction read/modify/write, VIC initialization, binary arithmetic and the
incoming interrupt mask. Retain `PHP; PLA` and its one-byte transient stack
charge. Keep the save reservation for this unit; `restoreRequired: false`
alone retains its current meaning. Prove the discarded VIC reads are
non-consuming and that no permitted source, debugger or firmware observer
needs the removed captures. Retained external NMI firmware and aggregate
timing remain unproved; this change cannot assume a stock NMINV predecessor
for a program that never installs one. `none`, returning variants, and
unproved cases keep the current entry contract. Its preflight, independent
source and cost tests, and new VICE evidence are outstanding.

A second scratch build kept `PHP; PLA; CLD`, held the two processor-port
readbacks in the same registers as before, and emitted **55 B of entry
code**. Both optimizing goals produced identical **682 B** code images
versus 998 B today; the `none` hash, payload (7,167 B), zero page (10 B),
resident RAM (7,247 B) and transient stack (1 B) were unchanged. The
remaining code gap on this experimental image would be 240 B.

In two PAL/6581 VICE runs, a decimal-mode bootstrap entered startup with
IRQ masked. The shipped optimized image and the stack-preserving candidate
matched all 14 tracked port, CIA2 and VIC events. Both had the required
mapping, bank readback, vector state, display setup, D/I and SP on entry to
the program. Immediately after the candidate's `PHP`, VICE observed the
exact incoming status byte with the push flags set at the expected page-one
address. The monitor sample extends one source `LDA #imm` past the entry
boundary to collect the last startup store; that instruction writes no
memory. These are bounded startup probes with a test bootstrap, not
candidate runtime, timing or full-gate qualification of the compiler.

A separate unmodified-image stopwatch run with ordinary stock IRQ service
measured **502 → 77 clocks** from `$080D` to `main` for the baseline and
scratch image. Over 250 updates each, IRQ-free active intervals were
identical: **217–234 / 334–381 clocks** on non-rotation / rotation updates.
The active means were 289.8 and 291.6 clocks, and the images missed two and
three poll windows respectively in this replay. The prototype therefore
targets entry cost; it did not reduce the measured frame gap to the twin.

- [!] Preflight the optimized nonreturning full-entry variant. Blocked: the retained no-hook NMI route can observe omitted snapshots, and the current proof does not cover all startup timing observations.
- [ ] Carry only the existing source and machine nonreturnability proof through the full-entry constructor and startup rebinding; preserve the canonical path and snapshot reservation.
- [ ] Verify the new startup, all returning and observation barriers, actual abbreviated ACME bytes, ordered boing-ball behavior, and complete-frame timing in serialized VICE.
- [ ] Obtain independent correctness and SFA/platform/machine review, run both host gates, and verify against current rather than scratch costs.

The [scoped capture preflight](00-preflight-report-startup-captures.md) blocks
implementation of that omission: neither source nonreturnability nor the
masked VICE probe closes observations by a retained no-hook NMI predecessor.
The compiler continues to generate the full captures. The correction path
for code and frame parity stays at the existing effect contract; investigate
smaller code that preserves the saves or reduces application setup and frame
costs. A later startup/layout change still needs the complete gate:
`yarn install --frozen-lockfile`, `yarn build`, `yarn typecheck`, then
`yarn test:full`.

### Application costs with the existing startup contract

The current optimized ACME output still has the following independent
opportunities. These are measurements of emitted windows, not proofs for new
lowerings or an additive estimate of the complete program.

| Location | Current output | Expert comparison and proof needed |
| --- | --- | --- |
| `tick = tick + 1` and forward `frame = frame + 1` | Each starts `LDA zp; CLC; ADC #1; STA zp` (7 B / 10 cycles), then reloads the same byte for its comparison. | `INC zp` costs 2 B / 5 cycles. Verify the home is a compiler-private byte, the NMOS old-value write is unobserved, and A/C/V are replaced before each use. Keep the comparison and its flags. |
| Setup and frame Y pairs | A second load repeats the same private Y before the second adjacent fixed VIC store. The lower pair recomputes `y + 21` twice in each region. | Keep A across the existing ordered stores where all memory, register and status obligations close. This needs paired behavior and assembled budgets; no change to the store sequence. |
| X positions | Word locals `x` and `xr` occupy `$243A–$243D`. Four absolute loads deliver alternating low bytes to the VIC in both regions. | First check the SFA zero-page choice and the expert's A/X alternating spelling. An optimization must preserve independently observable coordinates and charge all four bytes and any changed storage budget. |
| `swapped = !swapped` on both wrap branches | `LDA zp; CMP #1; LDA #0; ADC #0; EOR #1; STA zp`. | The direct `EOR #1` depends on a proved 0/1 representation and on the discarded status being dead. A typed name alone cannot discharge a raw or asynchronous overwrite. |

Prioritize an exact private-byte unit step. The current load/add/store
window is present in both hot paths, and the existing optimizer already
checks single-home read-modify-write folds for shifts. Compare the two
updated-byte uses and continuations before widening anything. Recalculate
the assembled path and serialized VICE clocks after every delivered unit.

A scratch compiler recognized both exact increment windows using the existing
continuation query for A, carry and overflow. It assembled **988 B** versus
998 B with the same 7,167 B payload, 7,247 B resident RAM, 10 B zero page
and one stack byte. Each replaced window saves five nominal cycles every
time it executes; the comparison reload remains. This confirms the
opportunity only. The scratch fold did not establish home privacy, the
extra NMOS write, or the native frame trace. These remain the preflight and
qualification obligations for the bounded unit.

#### Private byte increment qualification

For the first unit keep the existing cooperative entry and use the existing
no-return publication certificate only to prove that no source access or
generated asynchronous path can observe the compiler-private local. Require
one declared one-byte local request, a nonpersistent mainline lifetime, and
an exact same-home `LDA; CLC; ADC #1; STA` with no volatile or typed
observation attached. Compare the real byte and final N/Z. Verify that A, C
and V are unobserved using the existing continuation query, and that startup
and the admitted body maintain binary mode. This is a new same-home case at
the existing optimized shift-fold boundary, before storage projection. It
adds no storage request or new register assignment. Preserve `none`, all
snapshot captures and reservations, and observable carry/status paths. Keep
the distinct two-step and decrement cases outside this first unit.

- [!] Preflight this exact rule. Blocked: the current privacy and synchronous liveness proofs do not close observations by a retained no-hook NMI route.
- [ ] If that boundary closes, freeze independent assembled and VICE expectations and reproduce RED. Confirm the exact final homes and borrowed-byte set, unchanged startup and `none`, and every optimized goal that runs the fold.
- [ ] Run the ordered VICE trace and frame timing, independent review, both host gates and the complete phase gate.

The scoped preflight found that the publication proof excludes ordinary
source access to the private home and generated asynchronous owners, but
does not exclude a retained NMI handler from observing interrupted status.
It also does not exclude literal reads of page one. `INC` gives the same
final byte and N/Z in binary mode; it changes which A/C/V state can be
observed at an interrupt boundary and adds an NMOS old-value write. Masking
IRQ or observing only the stock route in VICE does not establish the
missing fact. Retain both original windows under the existing profile.
Reopen only when the exact bound byte and interrupted state are proved
private under the supported entry contract. Do not add an entry
precondition. The 988 B result remains scratch evidence.

The next smaller candidate is reuse between the adjacent fixed coordinate
writes, where reloading the exact same private byte after `STA` would
restate the same A and N/Z and no additional data write is introduced.
Compare that case separately from `y + 21`, whose repeated arithmetic
requires its own proof.

#### Adjacent Y-coordinate writes

The two identical top-row windows are `LDA y; STA $D001; LDA y; STA $D003`
with `y` at `$03`. The second load takes 2 B / 3 cycles. A scratch build
using the existing preceding-write context emitted **991 B** in all three
optimized goals versus 998 B in the checked compiler. Four bytes are the
two removed loads. The other three come from shortening `BCC; JMP` to
`BCS` at the `tick >= 2` branch. The assembled entry is byte-identical
at 371 B, and payload, resident RAM, zero page, stack and scratch are
unchanged in the scratch result.

Check only adjacent direct ordered byte stores to the first two Y registers,
using the profile's sprite-position base, and the exact same loaded local
byte. Independently establish that there is no raw or escaped writer to the
home and that the first store preserves its value and all CPU flags. Both
stores retain distinct source origins and original absolute operands. This
removes no source access, adds no read-modify-write, introduces no new
A/flag state, and does not change the startup captures or entry condition.
Keep repeated arithmetic for the lower two sprites outside this unit.

- [!] Preflight the same private byte and two-store window. Blocked: the current proof does not establish that the exact bound home stays unchanged across retained NMI.
- [ ] Recheck emitted size and branch layout, all three optimizing goals, the independent PAL trace and frame clocks, and the unchanged `none` image.

The risk review found a counterexample distinct from `INC`: a retained
NMINV predecessor could change the memory holding `y` while restoring A.
The independent ABI challenge excluded a separate suggested counterexample,
an NMI that returns with the live A clobbered. Even an ABI-correct return
does not establish that the exact borrowed RAM byte remained unchanged.
The second `LDA` stays pending that proof. A stock PAL run does not establish
that fact for arbitrary retained no-hook NMI. The 991 B result is scratch only.
The branch/layout win can be evaluated independently: look for a tighter
branch placement that changes no register definition or data access.

#### Branch placement without changing the application instructions

A scratch layout experiment kept both coordinate loads and tried only the
order of deferred branch targets. Taking the most recently deferred target
first put the rotation entry within range of `BCS` and assembled **995 B**
instead of 998 B. A different experiment made rotation the first
fallthrough and grew to 1,004 B, so changing that single edge is not a
general win. Both measurements use the `size` public build through
ACME. Neither experiment changes the shipped compiler.

The bounded next check is one additional ordering for the current
optimized, call-free, nonreturning cooperative main whose existing
startup proof already excludes code-address observers. Use the same
block-order and branch-repair machinery and compete with the current
ordering only after computing the real branch sizes. Check all successors
and exact fallthroughs from the final placement, and charge both branch
paths, page-cross penalties, and any changed bridge. Keep the reference
ordering when the second ordering does not meet the cost and behavior
obligations. No instruction may be substituted, no block duplicated, and
no startup snapshot or source memory event changed.

- [x] Finish technical preflight for the one-ordering alternative. The final FIFO envelope, 63-clock lower bound and exact observer rulings close the three major findings.
- [x] Transfer the frozen output oracle and reproduce its three optimized RED results and one `none` control in the main tree before production edits. `yarn vitest run --config vitest.integration.config.ts test/rd05/boing-ball-branch-output.spec.test.ts` reproduced all four expected results.
- [x] Implement the single fixed-envelope trial after validated FIFO closure. Nine compiler controls pass, including the exact raster return boundary and rejected polling and device effects.
- [x] Verify assembled output and bound edges, replay the exact produced PAL image with independent ordered stores and full-frame active/wait clocks, and run the unchanged VICE controls. Four frozen output cases pass; the production replay and directed results are below.
- [x] Obtain correctness, machine-code and platform reviews, run both host gates and the complete serialized VICE checkpoint, and update the board and roadmaps. The fix-only reviews cleared both platform findings and the correctness finding; the complete checkpoint passed on the final tree.

Grounding review kept the current ordering. The source proof screens
direct resident-code reads, but does not screen reads of PC bytes left by
an interrupt on page one or observations inside a retained NMI handler.
Exact boing-ball source has no page-one read, which does not establish the
external case. The review also showed that a new order must start from
the same pre-repair graph and survive entry sizing, final placement and
re-repair after VIC operand resolution. If the observer boundary closes,
compare the actual matched edge costs before choosing the new order, and
use one optimized-only marker on the already-proved main for both the
canonical fallback and reconstructed layouts. The 995 B scratch result
alone cannot prove either publication coherence or frame timing.

After the PC ruling, the ACME probe reached the last placement pass for both
orders. The actual application had 38 instruction-bearing blocks in both
layouts; the FIFO body runs from `$0980` to `$0BF3`, and the LIFO body runs
from `$0980` to `$0BF0`. Resolving free aliases and charging taken-page and
bridge costs found only one changed edge pair: the `tick >= 2` decision.
Continue/skipped rotation goes from 3 to 2 nominal cycles. Taken rotation
goes from 5 to 4 because the short branch still crosses a page. This is
assembled scratch evidence, with no PAL timing conclusion yet.

**Delegated technical decision (auto-design policy 1, row 10):** Keep FIFO
through draft/final storage closure and its geometry equality check.
After normal VIC rebinding, FIFO compaction and that equality check,
try one LIFO reorder at the same main origin within the final FIFO
envelope, before minting provenance. Join the exact final instruction
lists by their original labels to the pre-repair terminators; missing,
ambiguous, or instruction-bearing new labels decline. A scratch probe
assembled those two steps to the exact same 995 B variant as the original
whole-layout experiment, SHA-256 `02dcc5d4…`. No payload or resident RAM
saving: the 3 B become padding before the same asset. The independent
challenge found this smaller than adding a second placement transaction,
which can shift first-fit objects and cannot claim a smaller PRG here.
Confidence is high on the scratch code/placement result, conditional on
the paired edge proof and running timing and source-event oracles on the
actual production build. Reopen if the join, placement or timing changes.

Limit the first candidate to PAL/6581 and an optimized, unplaced main
already proved call-free and nonreturning by `omitUnreachableRestore`.
Require the only raw read
to be the fixed raster wait, with its exact terminal equality and no
other use or retry-edge effect. The existing sprite proof permits literal
page-one reads that this variant must decline.

Before choosing LIFO, match each instruction-bearing block by its original
logical label, including bound modes/operands, and match both effective
flag outcomes at their final physical PCs. Follow only valid same-PC aliases
and costed empty bridges. Include the same startup and entry address, then
every resolved branch, fallthrough and jump; any more expensive edge keeps
FIFO. Independently validate the reordered machine and rebuild code/fill
inside the same envelope. Require unchanged load extent and non-code
reservations; a failed alternate check returns the existing final FIFO
program and intervals together. A draft and final choice cannot diverge.
Qualify the baseline hashes, exact store trace, actual branch PCs and
serialized PAL timing separately from this comparison.

Scratch VICE 3.10, PAL/6581, deterministic autostart: 250 updates per
artifact. Both validated all 3,400 ordered application stores and values
against motion and rotation calculated from the source. The eight traced
startup VIC writes and the startup machine bytes matched. At seeds 6502,
6510 and 168 the same application entry and first poll clocks were observed.
FIFO/LIFO active means were 291.568 / 288.816 clocks; IRQ-free ranges were
217–234 / 216–233 on non-rotation updates and 334–381 / 333–380 on
rotation updates. FIFO missed frames 9, 74 and 139; LIFO missed 9 and 74.
The default IRQ spanned the waiting line on both common misses. With
randomized startup delay each missed three times at different updates.
No stock NMI entry was observed. These results validate the exact scratch
image, not IRQ deadlines or physical hardware.

Timing acceptance is an unchanged seven-byte/9-cycle polling retry,
the physical tick paths at most 2/4 nominal cycles, a source-correct
ordered update after each accepted PAL poll without twice accepting line 251
in one frame, and narrower IRQ-free
active work on both rotation outcomes in the controlled sample. Record
misses and IRQ overlap separately; the stock-service miss index or
cadence distribution is not invariant. A lost update, wrong raster
sample, new application write, or higher IRQ-free cost rejects the
candidate.

The same-line bound is part of candidate admission. Require the exact
bound `$D012` byte-sample, compare with 251 and 3-cycle retry in both
layouts. From the successful edge, inspect all bound paths that could get back to the read
in fewer than 63 nominal CPU clocks, including paths through empty
bridges. If any can return that early, retain FIFO. DMA and interrupt
service may add time; the proof makes no finite upper-bound claim. Raster
low value 251 occurs once per 312-line PAL frame. The fixed-envelope
scratch build with these checks still produces the same 995 B image.

The independent artifact oracle froze at `8ec61cf9850d…`. Baseline through
the public build gave the three expected optimized failures at 998 > 995 B
and `BCC` instead of the short `BCS`. The exact `none` PRG hash, startup
hash, poll, payload and resource controls passed. This test was frozen
before a production edit; the PAL write/timing qualification remains
separate.

Production review found two necessary containment checks. **TP-001**:
the old order also needs the exact same-page retry; a synthetic layout
with that poll at `$20F9` reproduced a false admission before the fix.
**TP-002 / RV-001**: admit only the declared single-byte sprite and
display writes, including the pointer table; a VIC interrupt-mask or
acknowledge write can change a pending event, beyond the timing ruling.
Both review counterexamples failed the new guards before the fixes.
Tests distinguish 61- and 63-clock returns, VIC mirrors and multi-byte
writes. The minor poll-cost oracle note is covered separately by
decoding the real ACME poll at `$0A66`: the retry from `$0A6D` is on the
same page. The frozen oracle is preserved byte-for-byte.
Prettier proposes line wrapping in that oracle; the exact frozen
bytes were kept. The directed and full suites ran the frozen file.

Production `balanced`, `size` and `speed` built the same ACME image
(`02dcc5d489f0f4623f63b9886a12f010b63f674fbc85856623546a353ae6860a`).
Code is **998 → 995 B** and the tick edges are **3/5 → 2/4** nominal
cycles. The payload remains 7,167 B (7,169 B including the load address),
reported resident RAM 7,247 B, zero page 10 B, stack 1 B and scratch 0.
The observer contract remains that of AR-P4/P5/P6. Against a build
with the trial disabled, nine actual fallback PRGs were byte-identical:
the three other cooperative profiles, a page-one read, VIC acknowledgement,
mask, raster retarget, a mirrored register and a word write. The permitted
PAL control emitted the shorter code.
All 371 startup bytes (`$080D–$097F`) and 1,024 sprite bytes
(`$2000–$23FF`) match the original FIFO image exactly. The startup
SHA-256 is `ee3e3456480b4a844d317e3d6d1792e4800be33f0a740410517bc955fdff2c9d`.

The production PAL/6581 VICE replay checked 3,400 ordered application
stores against an independent source calculation, including initialization
and 250 updates. It saw the same first application entry and no duplicate
accepted raster line within a frame. The active mean was **288.816**
clocks (FIFO **291.568** under the same seed). Without an overlapping IRQ,
the ranges were 216–233 and 333–380 clocks (FIFO 217–234 and 334–381).
There were two missed windows (FIFO three); no NMI occurred in this trace.
A separate PAL VICE probe installed an existing resident NMINV handler
in disjoint RAM before SYS. Each image preserved that vector through
startup, serviced one triggered CIA2 event, and resumed at its own
stacked PC with A/X/Y, status and SP restored. Both reached the next
update. The addresses differed as permitted by AR-P4. The same serialized
run passed 53 unchanged VICE cases across the affected row 9 and row 10
suites, including startup and the expert-twin comparison. This is
VICE-verified / hardware-unverified and does not establish a stock-service
deadline.

The branch slice leaves a **553 B** code difference to the 442 B twin,
of which the existing cooperative entry accounts for 335 B. The startup
capture omission, byte increment, and Y-coordinate changes remain
unproved under the retained observer contract.

Final `yarn install --frozen-lockfile`, `yarn build`, `yarn typecheck`,
`yarn test:changed --host` and `yarn test:full` passed. Both host checks
passed 6,432 tests; the complete serialized VICE tier passed 2,517
with four skips. The branch slice did not remove any reason for the
remaining deferrals: startup captures, NMOS old-value writes, and
the Y-coordinate home's availability across resident NMI still need
their own proofs. #168 remains open.

**AR-P4 (runtime, resolved 2026-11-29): external observation of unplaced interrupted PCs.**
The independent challenge distinguished ABI correctness from address
observability. A returning NMI route preserves live A/X/Y, status and
resumption; an A-clobbering return is not a valid transparent interrupt
handler. That still leaves a valid handler that records the stacked PC.
Spec 4.0 does not promise cross-build stability for an unplaced internal PC,
but it does not explicitly exclude that retained observer. Boing-ball has
no source read of page one; its raster sample remains subject to actual
timing. The recommended ruling is to treat an unplaced numeric PC as
build-specific while preserving correct resumption, explicit placement,
named service behavior and source-visible effects. This does not add a
stock-NMINV entry condition or permit dropping startup captures. The user
selected **Allow internal PCs to move (Recommended)** for branch layout.
Use the ruling only for unplaced internal numeric PCs. Keep every explicit
placement, actual resumption, named service, startup capture and
source-visible effect, and verify real PAL raster behavior. The startup
capture, increment and coordinate-home findings are independent.

**AR-P5 (runtime, resolved 2026-11-29): retained NMI observing VIC writes at fixed times.**
The branch-only change advances later instructions by one nominal CPU
cycle. An ABI-correct resident NMI could read a VIC register at a time
when one layout has performed its write and the other has not. This
counterexample requires no stacked-PC read and is outside AR-P4. VICE
observed no resident-NMI route in the sampled runs; a stock run does not
disprove the counterexample. The smallest contract needed for the branch
unit treats the absolute timing of these writes as build-specific,
while keeping their exact order and values, correct resumption, both
interrupt routes and all startup captures. The PAL wait remains a real
hardware-dependent read per evaluation. The comparison must also
exclude a second accepted line-251 window in the same frame. The user
selected **Allow write timing to vary (Recommended)** for the optimized
boing-ball branch change. This leaves startup captures and the current NMI
entry contract in force. Keep FIFO unless the physical raster bound and
the fixed-envelope checks pass.

**AR-P6 (runtime, resolved 2026-11-29): timing of the remaining ordered application writes.**
The rotation path also advances sprite-pointer RAM writes to `$07F8–$07FB`
and writes to its local state. A resident NMI can read the sprite-pointer
table directly. The VIC-register ruling did not explicitly include RAM.
The optimization needs the same build-specific timing rule for application
execution within this proved PAL sprite-publishing class. Every source
value, write and read order, placed address, startup capture, interrupt
entry and correct return remain required. This does not authorize a
different startup or a new entry condition. The user selected **Allow
application timing (Recommended)** for this bounded PAL sprite-publishing
path, including sprite-pointer RAM and local state. The ordered machine
effects and measured PAL raster acceptance remain independent gates.

## Ordered borrowed-byte capture probe

**Checkpoint:** Reproduced the current public `size` build at `65368687`
with ACME 0.97. On cooperative PAL/6581 it emits **995 code bytes**,
**371 startup code bytes** at `$080D–$097F`, and a 7,169-byte PRG. The
startup snapshot is 58 bytes at `$2400`, including nine borrowed BASIC
bytes from `$03–$0B` stored in ascending order at `$2431–$2439`.

- [x] Reproduce the public baseline and isolate the smallest profitable capture run.
- [x] Assemble the smaller entry, check all captures and game effects in VICE, and challenge the retained NMI observation boundary.
- [x] Record the conditional timing ruling and test captured-value equivalence against a resident NMI that writes caller or device state.
- [!] Publish a smaller `size` startup. Blocked: the proposed loop changes a completed capture under a retained NMI, outside AR-P7's exact approval.
- [ ] Independently qualify the authorized production shape, fallback controls and complete checkpoint.

The scratch assembly replaces the existing 45-byte straight-line borrowed
capture sequence with one 13-byte sequence. It does not omit a capture,
reorder a capture, change any snapshot address, or use the hardware stack:

```asm
        LDX #$F7
again:  LDA $0C,X
        STA $233A,X
        INX
        BNE again
        LDX $2405
```

Zero-page wrapping selects `$03–$0B`, and the absolute indexed store selects
`$2431–$2439`. `INX` and `BNE` preserve carry. The terminal `LDX` restores
the originally captured DDR for the ordered mapping transaction; the captured
port still lives in Y. On this exact layout the extra NMOS indexed accesses are
ordinary RAM at `$0C` and `$2331–$2339`, not device reads. The capture run
takes 131 versus 63 nominal CPU cycles. A three-byte `JMP` after the
unchanged startup writes keeps application entry at `$0980`: assembled
startup is **342 B** and complete code **966 B**. Every byte outside the
old startup extent, including the raster code and sprite asset, is identical.
The PRG remains 7,169 B. This is a scratch assembly, without a compiler
selection, layout certificate, or complete checkpoint.

### Direct VICE evidence

VICE 3.10 used the selected PAL 6510/CIA/VIC machine with KERNAL 901227-03,
normal `$06` mapping and the stock IRQ service during the application replays.
Both exact PRGs separately passed a source-derived state and ordered-address
oracle for initialization and 250 updates: **3,400 application stores each**,
accepted raster checkpoints on line 251 or immediately after it, and all
58 startup captures and eight startup VIC writes in sequence. The checkpoint
for startup is one unchanged register-only instruction into `main`, so it
does not suppress the last startup write notification.

A separate IRQ-quiet probe retained an ABI-correct test NMINV owner at
`$C800`, disjoint from the application and startup homes. It armed CIA2 Timer A
as a one-shot with latch 73 at the common borrowed-capture boundary `$0920`. The source
byte at `$0B` was `$19`; the initial destination at `$2439` was `$E0`. The
handler acknowledged CIA2 once and logged a read of the ninth capture into
its own RAM. It writes no compiler storage. Both layouts serviced
exactly one genuine NMI and restored A/X/Y, saved status and SP at their own
stacked PCs. Both then had all 58 correct snapshots and completed the next
two game updates.

| Same timer and observer | Read by retained handler at `$2439` | Interrupted A/X/Y and pushed P | Stacked resume PC | CIA2 ICR | Value at application entry |
| --- | --- | --- | --- | --- | --- |
| Public 995 B image | `$19` — capture already stored | `$FF/$FF/$B7`, `$A0` | `$0959` | `$81` | `$19` |
| Scratch 966 B image | `$E0` — capture still pending | `$56/$FC/$B7`, `$20` | `$0927` | `$81` | `$19` |

The probe handler is 26 B plus three owned result bytes, with a six-byte
component including the CPU frame and a 71-cycle nominal acceptance-to-`RTI`
path including hardware entry and the existing seven-cycle KERNAL stub.
It is test-only; no generated hook, IRQ owner change, or aggregate interrupt
stack claim. **VICE-verified / hardware-unverified.**

Production PRG SHA-256:
`02dcc5d489f0f4623f63b9886a12f010b63f674fbc85856623546a353ae6860a`.
Scratch PRG SHA-256:
`f1292bc0d59eae6ed1ea65332013a3a7eff242470130259905232bae70197f18`.
For the frozen `$080D–$097F` interval, the public and scratch hashes are
`ee3e3456480b4a844d317e3d6d1792e4800be33f0a740410517bc955fdff2c9d`
and `ae70701efff244589af3c230ecc977bb1fd8ef14e77e9b7304ad873b76fbb92a`.
The four unchanged branch/output oracle cases pass on production.

### AR-P7 (runtime, conditionally approved): intermediate startup captures and exact oracle

This difference does not depend on a numeric PC. AR-P5 and AR-P6 permit
application effects to move in time for their bounded branch rewrite; they
expressly keep startup separate. The prior
[capture preflight](00-preflight-report-startup-captures.md) treats
observations of capture homes by retained no-hook NMI as in scope. The
present observer reads the same address in both builds and records a
different value even though both arrive at the identical completed
snapshot. The current byte-exact optimized startup assertion is also
binding in [boing-ball-branch-output.spec.test.ts](../../../../../test/rd05/boing-ball-branch-output.spec.test.ts#L126).

The independent challenge confirmed both gates, the extra dummy reads, and
the register visibility. It found no legal NMOS form shorter than the
existing direct pairs at the same capture times. The subsequent VICE
replay measured the changed A, X and N at the same timer setting, separately
from their exact restoration within each image.

**Decision (2026-11-30):** The user replied, “do it, if you think it is not a
shortcut and it would help the compiler to proceed”. This conditionally admits
variation in when the nine borrowed BASIC captures complete, and the resulting
shift in the later startup operations, for the proved PAL/6581 `size` path.
This includes build-specific observations of in-progress snapshots and interrupted
temporary A/X/N/Z. Keep every capture read, captured value, destination and
order, all mapping and device effects, fixed placement and resident NMI
service/resumption. A production proof must also justify the stability of
the captured DDR at `$2405` before reloading it, without a new NMINV entry
condition, or avoid the reload while preserving the same contract. The goal is
strictly fewer than 995 executable code bytes in the public bounds-off PAL/6581
`size` build. Only its case of the optimized startup hash assertion may be
replaced, with an exact new image check and independent capture and resumption
coverage. The original test file SHA-256 is
`8ec61cf9850d390bb16c79d00c577a9efa50fd05f7e5b0b52dcddfb3ef298b4a`.
Keep `balanced`, `speed`, and `none` assertions and all application, raster,
and bounds limits.

#### Captured-value proof outcome

The independent challenge found a stronger counterexample than the read-only
handler above. Before mapping banks BASIC out, the source of the ninth capture
is caller BASIC workspace (`$0B`, [Appendix C64 §3.1](../../../../../spec/appendix-c64.md#31-available-range)).
The sprite publication proof describes the program's effects; it cannot prove
that an existing NMINV owner has no writes to the caller's workspace. A single
genuine timer NMI can update `$0B` after the straight-line entry reads it and
before the loop reads it. Restoring interrupted registers and flags does not
undo an intentional write to the caller's RAM.

Rebuilt the exact public `size` PRG at `a42540ae` and reconstructed the
byte-identical 966 B scratch PRG identified above. Both were replayed on pinned
VICE 3.10 PAL/6581. The handler at `$C800` uses `PHA`, reads `$DD0D` once,
records `$81` and one entry to disjoint test RAM, performs the action below,
then uses `PLA; RTI`. X and Y are untouched. The probe checks exact interrupted
A/X/Y, represented P, SP and the stacked resume PC, and checks that NMINV is
unchanged. CIA2 Timer A is armed at the common `$0920` boundary. All six
image/action pairs repeat with stock CIA1 service enabled and with CIA1
interrupts suppressed as a diagnostic control.

| Resident action | Public 995 B | Scratch 966 B |
| --- | --- | --- |
| Latch 73: `LDA #$5A; STA $0B`; incoming `$0B=$19` | Resumes at `$0959`; completed `$2439=$19` | Resumes at `$0927`; completed `$2439=$5A` |
| Latch 42: diagnostic `LDA #$B7; STA $2405`; initially captured DDR `$FF` | Resumes at `$0943`; mapping DDR is `$FF` from X | Resumes at `$0924`; mapping DDR is `$B7` from the overwritten slot |
| Latch 125: `LDA $DD02; AND #$DF; STA $DD02`; incoming `$DD02=$A7` | Resumes at `$0982`, after the startup sample; completed `$2407=$A7` | Resumes at `$092D`, before the startup sample; completed `$2407=$87` |

The first and third actions do not write compiler-owned storage. The third
changes only CIA2 direction bit 5, outside the two VIC bank bits; the final
hardware direction is `$84` in both cases. Separate execute checkpoints
immediately before the compiler's two `STA $DD02` sites observed A=`$A4` at
`$0961` and A=`$84` at `$0941`, as required by `captured_dd02 & $FC`. The second
action deliberately aliases compiler-owned RAM; it isolates the DDR reload's
extra dependency rather than establishing an allowed writer to that slot.

The original nine pairs have no cycle slack between samples: the prior store
takes four cycles and the next zero-page load takes three. Indexing and the
loop back edge add work between samples. A stack save instead of the DDR
reload would change the NMI frame position and still leave the late-sampling
counterexamples. No smaller encoding that meets the approved contract was
established. Keep the public startup and frozen test unchanged; all four
unchanged branch/output tests pass. The size target remains open. Directed
VICE evidence only, not a new complete checkpoint or physical-machine claim.

Independent correctness review of the documentation and decision found no
critical or major issue. Its minor finding was resolved by including the
temporary A/X/N/Z allowance in the roadmap summary.

Authority: Specification 4.0; expert `2.0.4`,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`;
[NMOS bus-visible accesses](../../../../../.agents/skills/blend65-domain-expert/references/mos-6502-family.md#bus-visible-accesses),
[C64 NMI entry](../../../../../.agents/skills/blend65-domain-expert/references/c64-memory-and-runtime.md#revision-pinned-nmi-contracts-and-costs).
Primary source keys: `MOS-PGM-1976`, `MOS-HW-1976`, `CBM-C64-KERNAL-03`.
