# Cycle accounting — execution evidence

## Independent freeze

Baseline `8f516331d051b657dbc8ee36cecb2f0f8dfcfed7`, `packages/compiler/src` tree
`b077bc2dfccf758462144da3a13e2e17fba38f9a`. The independent author received
the cases, interface contracts and linked CPU bytes. The execution owner
formatted and ran the tests before changing production. SHA-256:

| Oracle | Digest |
|---|---|
| `packages/compiler/src/services/entry-path-cycles.spec.test.ts` | `6cd08ebcc502bf7ef55875f345af31d6e89c040d1a1aa358e4f49bcd0247a85c` |
| `test/rd08/entry-path-cycles.spec.test.ts` | `6f42f4eff6e57a46745744d92374d7241949e6a12d0781a6d1c6cb2d79b03f36` |
| `test/rd08/entry-path-cycles-vice.spec.test.ts` | `0939e848174792191f539928d028019248cc0acd00f6ef88fdf82b6336119903` |

The directed compiler command in the plan failed 40/46 new tests:
short 2–8, repaired 3–8, all three wrong ranking choices, missing counts,
unsafe seeds and label-dependent shifts. Six new controls and all 24
machine-cost tests passed. `yarn test:integration test/rd08/entry-path-cycles.spec.test.ts`
failed all three optimized modes (225 maximum < 246); `none` passed.
`yarn test:vice test/rd08/entry-path-cycles-vice.spec.test.ts` passed 4/4
on the original images. Strict standalone test typechecking passed; adding
`exactOptionalPropertyTypes` to the root test imports separately exposed
an existing optional joystick argument at `test/m1/vice-runtime.ts:335`.

Keep the new 587-line graph oracle together (300-line signal, no class
limit applicable, zero commits or outside importers). The local placement
fixture (123–143) is shared by branches, counted splits and shifts;
ranking (526–587) consumes the very same short path. Splitting would export
private fixtures. The longest builder (190–356) is mainly typed source
facts; the nested shift assertion (492–522) checks both bounds.

## Implementation decision

Authority: AI — delegated by `--auto-design`. Local arithmetic and traversal
within the approved owner only. The independent challenge confirmed that
one walk with separate repeat, break and return outcomes preserves the
actual edge costs. Multiplying one joined body would repeat abrupt exits;
expanding every trip would break the traversal budget. Extra summary state
is the tradeoff. Use it only at proved loop boundaries. Confidence: high
for structured paths; reopen on an unsupported entry, continuation or
changed selection. As with C and Rust compiled to native code, count
instructions actually executed, including compiler-generated transfers.

## Directed verification

The acyclic branch and ranking filter selected 15/15 passing cases; four
standalone controls returned 6 (RTS), 8 (NOP; RTS), 20 (JSR a NOP/RTS
callee; RTS) and unknown (missing callee). Counted splits then passed
at 76 and 77–80. The combined compiler command, including the adjacent
implementation file, passed 76/76. Both new root files passed 4/4 each.
The initial walker had 554 lines. The 150-block body passed at
315 clocks; 220 blocks failed closed. The shallow control has 2,047
forks plus 2,048 chains of 96 blocks (198,655 before common overhead);
97 blocks per chain exceeds the 200,000-state limit (200,703 before
overhead). Both use the same common update and inverse skip.

## Linked timing

NMOS 6510, PAL KERNAL 6581, checks off, ACME 0.97 strict CBM relink,
VICE 3.10 `x64sc` with PAL 6569, SID 0 and CIA model 0. Expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `MOS-PGM-1976`,
`ACME-097-R266`, [relative branches](../../../../../.agents/skills/blend65-domain-expert/references/acme-and-artifacts.md#relative-branches-and-repair-ownership).
The byte pins and costs are in the public oracle. The separate
`trace exec $080d $08c6` and `trace exec $e147` replay used the strictly
reassembled images; binary-monitor tests watch the eight ordered stores
after initialization through SYS return, with SP restored.

- Optimized `b999e231…`: PHP `$080D` at 5,127,332, RTS `$0877` at
  5,127,572 and `$E147` at 5,127,578. BCC `$085C` at offsets
  113, 125, 137, 149, 161, 173, 185 and 197, deltas 3 × 7 then 2.
  All instruction deltas nominal, both `$0100,X` reads four clocks.
  `100 + 4 + 8×9 + 7×3 + 2 + 47 = 246`, within 246–248.
- Direct `8ea30def…`: independent word arithmetic gives **874**. The
  original strict image ran from 5,366,470 to 5,367,344. Its identical
  corrected-build copy ran from 5,379,818 to 5,380,778 (960 elapsed).
  Two `STA abs` at `$0846` and `$08A2` took 47 instead of 4 clocks,
  raster lines 219 and 227. Excluding the two 43-clock stalls leaves
  874; BCC `$0871` at offsets 180, 264, 348, 432, 516, 643, 727, 811
  and 895 took 3 × 8 then 2. RTS `$08C6` at 5,380,772 took 6. The
  indirect store lacks a disjointness proof in `none`. The 80 optimized
  and 278 direct instruction records matched the respective linked bytes.

VICE-verified / hardware-unverified. Nominal CPU bounds are not deadlines.

## Selection replay

Fresh Node 22 processes loaded either the preserved baseline build or the
rebuilt compiler. Isolated module-load hooks reversed only the base plans
and saved placed blocks, origins, costs, loop/observer facts and the actual
selection before disposal. The hook also saved both return trials and the
late comparisons. No hook ran in the public tests. For each optimized case,
the visited IDs reversed exactly. In both builds the two orders agreed on
the entire decision, reasons, eligibility, ties, incomparable components,
baseline, totals, graphs and strictly relinked PRG. Across builds the graphs,
bytes, resources, admissions and winners matched. B/R below means loaded,
zero page, resident, stack, scratch in bytes. Digests are SHA-256 prefixes.

The final comparison covered 21 fixture/mode combinations: 17 optimized
in both orders and four `none` in normal order. The last fix only changed
the width of `unreachable`. Replayed every affected graph (acquisition,
Room and Boing Ball) after that fix. The other captures have no such
terminator, checked across all retained alternatives. The counted images
matched the traced PRGs byte for byte.

| Witness | Visited / eligible | B/R | Nominal clocks, before → after | PRG |
|---|---|---|---|---|
| Count `size`, `speed`, `balanced` | 42 / 18 each | 119/0/130/3/0 | 223–225 → 246–248 | `b999e2316459` |
| Count `none` | 0 / — | 198/2/216/3/0 | unknown | `8ea30defbde5` |
| Ordinary / displaced completed `size` | 42 / 36 each | 112/0/123/3/0; 86/0/106/3/0 | 153–155; 119–121 | `f155fb9766c1`, `b88c9c60c94c` |
| Nine-byte `speed` / `balanced` | 6 / 2; 6 / 6 | 115/9/136/2/0 | 366–422 → 382–402 | `6e0d9116023b` |
| Nine-byte `none` | 0 / — | 721/9/788/1/0 | 965 | `7a7c8e60ed46` |
| Early scalar return `size` | 6 / 6 | 110/1/115/3/0 | 144–153 → 153–155 | `3e2da0302506` |
| Predicate return `size` | 42 / 6 + late | 235/0/253/3/0 | 706–734 → 761–783 | `ea16f63c24ec` |
| Saved `speed` | 42 / 1 | 701/14/746/5/0 | 657–7073 → unknown | `0dcf3b28e8c7` |
| Saved `size`, `balanced` | 42 / 9 each | 701/14/746/5/0 | 657–7073 → unknown | `0dcf3b28e8c7` |
| Saved `none` | 0 / — | 2159/10/2307/4/0 | unknown | `f40c0fa82e77` |
| Acquisition `speed` | 42 / 1 | 935/14/983/6/0 | 671–7492 → unknown | `761eb2bb4e87` |
| Acquisition `balanced` | 42 / 6 | 935/14/983/6/0 | 671–7492 → unknown | `761eb2bb4e87` |
| Acquisition `size` | 42 / 7 | 881/14/929/6/0 | unknown | `af529aaad73a` |
| Acquisition `none` | 0 / — | 2386/6/2518/5/0 | unknown | `f1a80e5f9254` |
| Room `size` | 2 / 53 including follow-ups | 1182/10/1259/6/0 | unknown | `e65b4f184876` |
| Boing Ball `size` | 2 / 1 | 7167/10/7247/1/0 | unknown | `11d3e4b9e048` |

An independent Python route enumeration used opcode/mode prices, the
post-operand PC, explicit JSR/RTS, source trips checked against the
immediate compares, and nine executions of each X countdown. It priced
every placed alternative in the finite groups above, ignoring the walker's
cycle fields. Comparing the complete vector by ID before and after
publication recovered the winners independently. A one-clock inflation
of losing `direct:original:compact-looped` from 712–714 to 712–715 kept
the speed winner but failed the price comparison.

- Count: 8 compact register alternatives 246–248, four compact original
  712–714, four full register 955, two full original 1,421. Size starts
  at Closed original full. Speed starts at Closed X-first compact-looped;
  both select it by complete tie. Both nine-byte compact-looped entrants
  cost 382–402. Their two captures/restores each use eight repeats and
  one exit. Four full/unrolled startups are refused for speed. Closed
  wins the two-way stable-ID tie.
- The saved and acquisition `speed` incumbents are Closed mixed compact-looped.
  Exactly eight and five startup refusals, respectively, carry semantics
  reasons and no vectors. No peer can win on an unproved bound. The
  placed shift loops include empty low/zero blocks and no independently
  proved width gate in the walker (`ASL; DEX; BNE` at `$095B` and
  `$0977` respectively). Size selects by loaded bytes alone: saved
  701 vs 788 next; acquisition wrapping result clear 881 vs 914 next.
  Preserve the [separate interrupt
  receipts](../optimization-closure/09-proof-unit-evidence.md#ar-p11--applied-startup-admission)
  for these identical hashes: retained `$C800` owner for saved, stock
  `$FE47` predecessor for acquisition. No new all-arrivals claim.
- Room alone reached the early return trials. Both 1,599 and 1,587
  loaded bytes beat the same 1,624-byte incumbent. Each beat the current
  best by bytes, in turn; the second seeded the held-row construction.
  Size ranking began at 2,373 bytes. There was no early cycle or ID
  decision. Room and the raster program have unbounded `$D012` waits
  at `$09BA`/`$09C1` and `$0A66`, respectively. Dispatch,
  palette and original raster vectors were equal including unknown T.
- Predicate: four compact layouts at 761–789 and two full at 1,470–1,496.
  The late 237-byte PRG improves the maximum to 783, with the same
  minimum and physical vector. The local saving is 19 → 8. The baseline
  actually reported 706–739 → 706–734; historical 116–733 → 116–731
  predates sequential addition.
- All four balanced comparisons returned incomparable across B, all four R
  and T, retaining the recorded size-quality incumbent. R8.7 would
  retain feasible `none`: its count time is unknown; nine-byte full
  uses one stack byte instead of two; saved and acquisition `none` each
  use less zero page and stack and have unknown timing. Nine-byte has a genuine
  183-byte 254–256 versus 115-byte 382–402 tradeoff. An isolated
  20-byte/15-clock vs 10-byte/25-clock pair retained whichever baseline
  was supplied. With no feasible baseline and no dominant alternative
  R8.7 requires a tradeoff diagnostic. This policy difference predates
  the repair and did not decide a promotion.
- RV-001 remains separate: before and after, baseline 15 vs A 9–10
  and B 8–11 selected the first challenger in `speed` and `size`;
  `balanced` declined both orders. No measured real reversal above.

## Independent reviews and fixes

Six independent static reviews covered the changed owner and new tests.
The execution owner reproduced and fixed the following findings under
`--auto-design`. Review IDs in this table are local to the reviews, not
the selection replay's RV-001. The counterexamples concern constructed
machine graphs; none demonstrated a changed public winner.

| Findings | Ruling and verification |
|---|---|
| Correctness RV-001, machine MC-001, platform TP-001 | Major. A repeated outer update priced a nonterminating path at 27. Require one unit update with a single unconditional edge to the test. |
| RV-002, MC-002, semantics SM-001 | Major. An external entry bypassed the seed (15–24). Check incoming edges for the header and every member. Reject duplicate mappings; resolve the seed once. The decoy seed previously returned 16. |
| RV-003, MC-003, TP-002, SM-002 | Major. Require the physical seed, step, compare, branch sense and flag producer. Decline an unproved parent-dependent seed, a changed source-only comparison and a stale low-byte flag (30). Validate the original word carry chain. |
| Same induction findings, fix review | Major. `$22FF,X` could hit `$2300` (35 for an infinite loop). Check wrapped write ranges, or a closed data object and locally derived index extent. Disjoint `$2400,X` still costs 35. Decimal mode invalidated 949 clocks. Decline the word proof for an unproved status restore or decimal override; binary control stays 949. |
| RV-004, TP-003, SFA SF-001, MC-004 | Major (machine review: minor). Reject conflicting occupied bytes including skipped bodies (13), branch operands and direct callees (25). Non-overlap still costs 25. Charge no bytes for unused `unreachable` and fallthrough labels, as in `machine/block-layout.ts:27–30`. |
| Host performance | No required findings. Indexed predecessors, shared work/depth and memoized loop contexts avoid per-trip expansion. Occupancy is bounded by the 16-bit address space. |

Five initial mutations and four residual mutations failed as predicted.
The single fix review confirmed the original examples and identified the
remaining indexed, decimal, mapping and skipped-body cases. The execution
owner verified their repairs by RED/GREEN tests. An additional empty-label
control caught a false refusal before the final build. No third review.
No new source restriction, storage, ABI or interrupt contract.

Keep the 726-line walker together (700-line signal). `EntryPathAnalysis`
is 403–715, below the 500-line class rule. Only `evidence.ts:535` consumes
the entry point in production. Arithmetic and edges (14–124), induction
and exit summaries (126–400) and traversal share private loop and path
types. The longest helper is `memoryMatches` (187–264); the nested
member/instruction scan tracks Y within each block. Both historical
commits in the last 90 days touch this same measurement. The 497-line
mutation suite (300-line signal, new) shares placement and counted
fixtures (47–84) across proof mutations and both budget controls.
Splitting either file would export private proof or test machinery.

## Targeted checkpoint

The only production edit is `services/entry-path-cycles.ts`, Git blob
`48b124d65dd0b23be05871617802bf78808613e1`. `evidence.ts:535` supplies
the measurement in every mode. `none` publishes it directly. The replay
covers early size incumbents, the `services.ts:1224–1287` startup filter
and selector, late proofs and the replacement at `evidence.ts:1224–1235`.
The machine-cost tests exercise the comparator separately. The service
suite covers candidate refusal and terminal failures. Integration includes
the public pipeline, platform and resource variants, sprites, optimizer
selection, both input programs, loops, predicate returns and raster output.
The serial cases cover the counted stores and return, completed loops,
input and NMI behavior, predicate return, and separate raster controls.

`yarn install --frozen-lockfile` was up to date. `yarn typecheck` passed
7/7 tasks. Targeted `yarn prettier --check` covers the five TypeScript
files and the changed Markdown. The directed command passed 84/84
(46 frozen, 14 mutations and controls, 24 machine-cost). The selection
preview showed build, compiler services, 16 integration and seven VICE
files. Reproduction from Bash, with the same base before and after commit:

```bash
BASE=8f516331d051b657dbc8ee36cecb2f0f8dfcfed7
yarn workspace @blend65/compiler test src/services/entry-path-cycles.spec.test.ts \
  src/services/entry-path-cycles.impl.test.ts src/machine/optimization-cost.spec.test.ts
files=(
  test/rd08/{entry-path-cycles,entry-path-cycles-vice,finite-loop-single-trip-evidence,finite-loop-invariant-load}.spec.test.ts
  test/rd08/optimizer-exact-output.impl.test.ts
  test/rd08/{optimizer-acquisition-output,predicate-proved-return,finite-loop-single-trip-vice,finite-loop-invariant-load-vice}.spec.test.ts
  test/rd08/{optimizer-saved-output,input-acquisition-nmi,predicate-proved-return-vice,optimizer-selection}.spec.test.ts
  test/rd05/{boing-ball-branch-output,boing-ball-fallthrough-production,boing-ball-contract-vice,profile-pipeline}.spec.test.ts
  test/rd05/{handler-irq-output,input-library-output,vic-sprite-candidate-closure,vic-sprite-cost-selection}.spec.test.ts
  test/m1/pipeline.spec.test.ts test/rd06/qp15.spec.test.ts
)
args=(--base "$BASE")
for file in "${files[@]}"; do args+=(--include "$file"); done
yarn test:changed "${args[@]}" --dry-run
yarn test:changed "${args[@]}"
```

### Results

`packages/compiler/src` tree `a25a39de0584ece956d74ac15be2cc39ce3429da`.
The three staged oracle hashes match the independent freeze. `spec/`
is clean. The selection ran once. One Room case timed out in the
parallel integration tier at 120 s, so the selector stopped before VICE.
The entire affected file passed alone under the identical timeout
(62.507 s for that case). Ran the exact outstanding serial command
from the preview on the same build:

```bash
yarn vitest run --config vitest.integration.config.ts --reporter=dot --silent \
  test/rd05/vic-sprite-cost-selection.spec.test.ts
yarn vitest run --config vitest.vice.config.ts --reporter=dot --silent \
  test/rd05/boing-ball-contract-vice.spec.test.ts test/rd08/entry-path-cycles-vice.spec.test.ts \
  test/rd08/finite-loop-invariant-load-vice.spec.test.ts test/rd08/finite-loop-single-trip-vice.spec.test.ts \
  test/rd08/input-acquisition-nmi.spec.test.ts test/rd08/optimizer-saved-output.spec.test.ts \
  test/rd08/predicate-proved-return-vice.spec.test.ts
```

| Scope | Final result, counting each test once |
|---|---|
| Build | 4/4 tasks |
| Compiler services | 57 files, 1,242 passed. Two native Windows cases skipped on Linux (`vice-profiles.impl.test.ts:28,42`). |
| Machine cost | 24 passed separately in the directed run |
| Integration | 16 files, 169 passed (162 in the other files, 7 on the isolated retry) |
| Serial VICE | 7 files, 37 passed, including all four counted stores/SYS returns, saved endpoints and four acquisition NMI profiles |

**1,472 distinct passes, two platform skips, no unresolved failures.**
All 23 requested root files ran with no skipped witnesses. Targeted
local verification only. The preceding full gate belongs to its own
baseline. T-327 and T-328 track the selector and R8.7 findings separately.
