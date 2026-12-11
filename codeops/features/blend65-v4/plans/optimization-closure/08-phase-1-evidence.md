# Phase 1: baseline and proof inventory

## 1.1.1 — Pinned environment and failure classes

The execution base is `ef0266958142992afd2bf7e3e06a8037d4503f6d` (tree
`a944955700421a2c7d22f881320bc6e57f8ba488`). Its eight plan inputs match the passing
[preflight digest](00-preflight-report.md). The working tree was clean at
entry. The user invoked execution with local automatic commits, delegated
in-scope technical decisions and phase-selected effort. The runtime-wide
effort setting was left unchanged to avoid affecting concurrent sessions.
The ten-owner scope and the existing exact-assertion and terminal-production
authority gates remain binding.

| Environment | Observed |
|---|---|
| Host toolchain | Linux; Node 22.23.1; Yarn 1.22.22; TypeScript 7.0.2 from the pinned manifest |
| Build and typecheck | `yarn build --force` and `yarn typecheck --force`: success with no Turbo cache hits |
| Target tools | ACME 0.97; VICE `x64sc` 3.10; checked suites use their existing explicit tool arguments |
| Public input baseline modes | Explicit `size` on PAL/NTSC × 6581/8580; `none` is the canonical control, and `balanced`/`speed` remain separate |
| Public game baseline modes | Boing Ball bounds-off `size`, PAL/6581; Ledge Room unchanged manifest, explicit `size`, PAL/6581 |
| Active serial suites | `test/rd08/input-acquisition-nmi.spec.test.ts` (acquisition profile matrix), `test/rd08/optimizer-saved-output.spec.test.ts` (saved output and runtime endpoints), `test/rd05/boing-ball-contract-vice.spec.test.ts` (`none`/twin controls), `test/measurements/ledge-room-equivalent-vice.spec.test.ts` (reference/runtime), and `test/rd08/finite-loop-invariant-load-vice.spec.test.ts` (Gap B control). Listing a suite does not count as a run. |

### ST-12: terminal failure and publication preservation

- Compiler workspace: `yarn workspace @blend65/compiler test --reporter=dot src/artifacts/acme.spec.test.ts src/publication/publication.spec.test.ts src/publication/publication.impl.test.ts` — **19 passed**. Covers real strict ACME, tool failure, rejected output identities, publication cancellation and last-good/current preservation.
- Host integration: `yarn vitest run --config vitest.integration.config.ts test/rd09/security.spec.test.ts --reporter=dot` — **3 passed**. Covers path containment, published hash checking and malformed current evidence. An earlier invocation named a nonexistent root test file and ran no tests; the exact file above supplies the evidence.
- The public `buildProject` probe first published a scratch `none` project. A nonexistent explicit ACME path returned `tool-discovery / ACME_DISCOVERY`; a `sourceRoot` leaving that project returned `source / PROJECT_PATH_INVALID`. Both preserved the previous `out/current.json` bytes and exact output-directory entries. No external files were written by either failed operation.
- An ordinary candidate rejection is a selection outcome and leaves feasible alternatives eligible. Internal compiler, assembler and evidence failures are terminal, not a way to try a different recipe after publication preparation. Cancellation and ownership-recovery outcomes are distinct (see `packages/compiler/src/services/services.ts:623–644,1224–1288,1337–1422`).

### Input and oracle custody

Full SHA-256 values below are from the pinned tree. The inventory names the
workload inputs, expert comparators and existing exact pins. It does not grant
permission to change any of them.

```text
30064e058332099791a13452069ebd156201402ae58faf6950c1c7309032cb5a  test/rd05/fixtures/input-caller.blend
e2e9cba81ad8559ec86ff0f96376b6e0d76a0f5ef344e88b8e4461a94e6ef5a3  test/rd05/fixtures/input-saved-caller.blend
90a8c0dcb576ae8496b8d57180dc424dee93c69cc9c93516c91c5d4450f8a7d7  test/rd05/fixtures/input-acquisition-small.a
c59a99952d586fa962315d6845c9b9aaae43743cc1166caef701b21689589597  examples/boing-ball/blend65.json
44046a468e199cd7d85f876ba2416f9a7307c272c425024fd3ee505b2f87e9b6  examples/boing-ball/src/main.blend
ccd6cbb38546b4eea2ba91e417d757450d52ae79a0dfb6d7ef35f43eaeaf4f99  examples/boing-ball/assets/ball.bin
ec3068ac6b947e7d1d6cf677f582e522780b9cbbc9419a56cd7e6603c593ff5c  examples/boing-ball/twin.asm
dd26ea8d5bc64a715871f2087c41d75320c73833319b61fec3a3ff01cca0cb6c  examples/ledge-room/blend65.json
90edfbf5640ee8992ee44b6469a7a50c2476b113b2c6385e152c44a4daa5a4f0  examples/ledge-room/src/room.blend
600121d68ab585ad8ba852fa4476f5ef6ccb441a362fafce71252f4ac2238998  test/measurements/ledge-room-equivalent.asm
77ee20678fb05389eede0674916050b48f0367bf5f203e73f8a597054436bf2d  test/rd08/optimizer-exact-output.impl.test.ts
bc8c99fd651e429ad53c548df160f759021c6c94731be94a502425f57a70a95c  test/rd05/input-acquisition-construction.spec.test.ts
1f2cd4b65d3af8bcb178558bb00b752b837c127551121b6e4d74bdd08b4e680a  test/rd08/nmi-residual-forms.spec.test.ts
a737f64188d7573fca3032ecda1e45ef05273d967bd670db3b9e41efb5240988  test/rd05/boing-ball-fallthrough-production.spec.test.ts
8ec61cf9850d390bb16c79d00c577a9efa50fd05f7e5b0b52dcddfb3ef298b4a  test/rd05/boing-ball-branch-output.spec.test.ts
d3bc10cf7ab26ea55fea0770821bc5065ecf9192b0435c0f4e1c3e8fe5f2fd90  test/rd05/vic-sprite-cost-reversal.impl.test.ts
80a5222a68434fc005fc54b4e9f919bd5461ebb0732d8ee20e618e448baf5b56  packages/compiler/test-support/sprite-suffix-cost-fixture.ts
3530cf620dcb97dba23633fa7a8ef0dd7bf1046fabb42916799b57545045bf8e  test/rd06/actor-publication-wrap-vice.impl.test.ts
3d8ea20ef1d713e0bbf90eb63a7c36d5b94855a51e733cfb7cfd707e1cc374ce  test/rd06/frame-delivery-evidence.impl.test.ts
3bdbb4368e79ba2c3f1c9ed87782a135ef84ba2ff5dcfe290695a5c87f7729b3  test/rd06/frame-register-evidence.impl.test.ts
afdc3fc06491aeb9c64296c25e0e0bd866fb91e6af7ae77ac7db637c404fd5bd  test/rd06/held-drawing-tile-placement.impl.test.ts
a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c  codeops/features/blend65-v4/plans/ledge-room-expert-parity/ledge-room-size-parity.spec.test.ts.txt
```

## 1.1.2 — Four-profile input frontier

The public API built the unchanged saved/acquisition callers in `size` with
both safety checks off. Independent `acme --strict-segments -f cbm` matched
every published PRG byte. The public compiler identity in `.build.json` is
`58104cf2dbc50f1959a2a48139cac80ff896a56033f74d8ce262f0940b9f7b99`.
For each workload the output is byte-identical across its four profiles;
candidate identity still includes the profile and distinct semantic input digest.

| Workload | Payload / complete PRG | Executable / loaded fill | General / ZP / combined resident | Generated stack / scratch | Reported candidates / refused |
|---|---:|---:|---:|---:|---:|
| Saved | 701 / 703 | 689 / 0 | 732 / 14 / 746 | 5 / 0 | 42 / 33 |
| Acquisition | 914 / 916 | 901 / 1 | 948 / 14 / 962 | 6 / 0 | 42 / 36 |
| Qualified small acquisition expert | 877 / 879 | 852 / 13 | 898 / 14 / 912 | 5 base / 0 | — |

| Profile | Saved input SHA-256 | Acquisition input SHA-256 |
|---|---|---|
| PAL/6581 | `7fd92779bd513b1716220b25763e2a015754e6c06ccdf18bbbe306c977c01078` | `5f34a4db3fc088a0adb15563270ff6ddb9a5234d28e57a427cb8c149fb3ea317` |
| PAL/8580 | `08bc4a99028096791de32bc8d5b4df135e90aa2fde38e59785e61fec8c5f0e5f` | `f25fee6f771fcb23b56c8fe6ce239a383ec9e06267e370fe1492c6833b77e989` |
| NTSC/6581 | `096413847f9e2d59b12fe57d1c25830ab18fd269c40d09840a126956610565ed` | `c54bf9fc8c6a66b5d57c7c727428918afffd0b8ec2c8c07e76164dc97279aa77` |
| NTSC/8580 | `615171bbb0cd5ca115713faab67f8753d42459b5eaa60d043362004351eec5b3` | `3961f8b7b438ca09d627100476068e937f79dfe0f3412eeb0d305a238991ed17` |

Read each complete selected ID as `<input SHA-256>:<c64 profile ID>:closed:mixed:compact-looped`.
Saved PRG SHA-256: `0dcf3b28e8c7733734358c463ac9cffa7583a0c3164ad023da53dfc19deca8ec`.
Acquisition PRG SHA-256: `8e9746e9c8c450cc53719d439d25c40b02b11bea119fa3f188b8ee8b6dca6e9b`.
The 21 Direct recipes refuse named borrowing in both callers. Twelve Closed
register/flat-eight variants refuse synchronous scalar-source correspondence
in both; the acquisition's three additional Closed low-byte variants refuse
ambiguous counter-read correspondence. These are selection refusals with a
feasible mixed winner. The public path-cycle ranges are 51–7,070 and 51–7,472
respectively; these conservative report ranges are not path-for-path expert times.

The acquisition body `input-acquisition-small.a` is an include. The strict
expert assembly entry point is `test/rd05/fixtures/input-whole-small.a`
(`a21f6574659c024a8da5e082961aab6f5e65edacc74b6f77e7a323498eaf1250`),
with includes resolved from the repository root. The result is 879 bytes,
SHA-256 `f68adba108bea487b541d607aedaf7c7584f8b29522d599acea67f50df333908`.
The original matched contract covers SYS return, P/SP, CPU port, borrowed RAM,
CIA2 DDRA and zero PRA accesses; one scoped NMI adds a separately bounded
component for a stack total of 10. Its 876-cycle nominal all-high path and
other published paths exclude VIC stalls and external interrupts. The original
[expert receipt](../rd-05-keyboard-input/00-ambiguity-register.md#applied-qualification--2250-cest)
binds runtime authority.

- ST-06: the exact budgets of 725/963 payload, 745/984 general, 759/998
  combined, 14 ZP and 5/10 generated stack all hold. The serialized
  `input-acquisition-nmi.spec.test.ts` and `optimizer-saved-output.spec.test.ts`
  invocation passed **21/21**: genuine returning NMI and live acquisition
  links on four profiles, plus the active PAL/6581 saved endpoint and host
  checks on all four. `VICE-verified / hardware-unverified`.
- The host `test/rd08/optimizer-acquisition-output.spec.test.ts` and
  `test/rd08/optimizer-exact-output.impl.test.ts` passed **15/15**
  together. The separate `input-acquisition-construction.spec.test.ts`
  pin was outside this slice. PAL/6581 `balanced` and `speed` remain 701 payload
  bytes for saved and 935 for acquisition; the acquisition-only `size`
  construction does not change those outputs.
- The compiler `src/services/input-size-frontier.spec.test.ts` suite
  passed **27/27**. Its 12 repeated-site and resource-rejected-reference
  cases also passed in a dedicated serial run after the root VICE cases
  with `-t 'complete size frontier'` (15 cases excluded by that filter,
  present in the complete workspace run).
- ST-07 baseline: the public image still exceeds the equal-contract expert
  by **37 payload bytes, 50 combined resident bytes and one base stack
  byte**. The baseline NMI tests above do not prove later replacement
  status/carry behavior, `RESTORE` at both ownership boundaries, or the
  separate explicit M1 `size` journey.

See the [original guard map](08-def-16-guard-map.md) for what these
measurements establish about DEF-16 and what remains open.

## 1.1.3 — Boing Ball and Ledge Room

Strict independent ACME 0.97 reconciled both published PAL/6581 `size`
images. Safety settings, examples, assets and owned startup/interrupt
contracts are the pinned inputs above. An out-of-tree activation of the exact
frozen Room test reached only its final assertion and failed `expected 1189
to be less than or equal to 1106`. Its source digest matched the frozen copy;
normal test discovery has no active copy.

| Form | Executable bytes | Payload / complete PRG | Resident / ZP / stack / scratch |
|---|---:|---:|---:|
| Boing Ball public bounds-off `size` | 992 (371 startup + 621 application) | 7,167 / 7,169 | 7,247 / 10 / 1 / 0 |
| Boing Ball exact twin, workload and raster control | 442 | 7,167 / 7,169 | Original contract; no whole-tuple optimized-startup equivalence claimed |
| Ledge Room public `size` | 919 (406 startup + 513 application) | 1,187 / 1,189 | 1,264 / 10 / 6 / 0 |
| Ledge Room equivalent expert | Parent byte-gate comparator | 1,104 / 1,106 | Original equivalent machine contract |

Boing Ball's loaded fill is 5,139 bytes before the 1,024-byte asset at `$2000`.
The public candidate is
`ff5b4526f4f4a1187aa60b6617acdd5cad4ab644a645a100117873c80927a8db:c64-pal-prg-kernal-6581:canonical`;
that ID survives the late publication rewrite, so use the actual PRG SHA-256
`25de6c42a32a29e7e9c32e9116fd064e75446b72b16402bdaa2a01cbf37285fc`
to identify the optimized image. The reassembled twin SHA-256 is
`1623eaa9fa6b717623c02d371fe3cfb3adbeb7ff50558c0c691f7b85c00587f2`.
The twin establishes the source store sequence, ball movement, rotation and
raster comparison. Its `codeEnd - start` is 442 bytes. For a successor
the 7-byte/nine nominal taken-cycle raster ceiling, application store trace,
asset obligation and no-hook startup capture contract all apply.

Fresh retained-owner probe on the exact public image and a 963-code-byte
strict-assembled contrast (`15fff8ee9eced23204fee2af8aa85c13c0696fc1075041fe521b70798e24f707`):
the reconstruction uses the earlier loop and returns at the same fixed
application entry; bytes from `$0980` through the asset are identical. In
VICE 3.10 with stock CIA1 retained and KERNAL 901227-03, both images accepted
exactly one one-shot CIA2 NMI, acknowledged `$81`, returned to their stacked
PC and restored interrupted A/X/Y, represented P and SP. NMINV retained its
test owner. The legal intervening writes changed completed captures:

| Retained NMI write | Public resume / completed slot | Shortened resume / completed slot |
|---|---|---|
| Latch 73: `$0B ← $5A`, seeded `$19` | `$0959` / `$2439=$19` | `$0927` / `$2439=$5A` |
| Latch 125: clear `$DD02` bit 5, seeded `$A7` | `$0982` / `$2407=$A7` | `$0924` / `$2407=$87` |

The second case finished with hardware DDRA `$84` in both images. It still
vetoes the alternate. Neither writer touches compiler-owned capture RAM.
This reproduces the [parent captured-value refusal](../boing-ball-parity/99-execution-plan.md#captured-value-proof-outcome)
on the current application, with the original 371-byte startup as the fallback.

Room's `.costs.json` selects this complete recipe ID (also carrying the
input SHA-256 before the first colon):

```text
5056092f84e84225e7928e8b946764d6a8731589992c80a3762ac097cf6b55ff:c64-pal-prg-kernal-6581:direct:original:full:dead-restore:sprite-coordinates:sprite-pointers:raw-ordinal-rows:ordered-screen-fill:two-pointers:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-byte-arguments:guarded-support:sprite-between-bodies
```

Its PRG SHA-256 is
`596269879d3dd106bdcbc491af7b4112e9aa986412877f98d46cdedc3464d477`.
The parent byte gate also verified the pinned expert SHA-256
`4e364c74fee291269a61e569e0161a713160c23c1a0f3e07b8791e3633212fe5`.
The residual is **83 complete PRG bytes**. The baseline alone does not run
the separate native-clock same-wait cadence gate; no cadence or parity
closure follows. Pricing the terminal edge still needs its separate proof.

Verification: the two protected Boing Ball host files passed all **9**
cases. Serialized `boing-ball-contract-vice.spec.test.ts`,
`ledge-room-equivalent-vice.spec.test.ts` and
`finite-loop-invariant-load-vice.spec.test.ts` passed **10/10**. The
Boing Ball `none` and twin journeys and Room expert behavior runs are
controls. The Room `size` host build inside that VICE file verifies
publication only. The two exact-image Boing Ball capture contrasts above
ran separately and are **VICE-verified / hardware-unverified**.

Machine evidence here uses frozen Specification 4.0 and expert skill
`2.0.4` at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, especially
[bus-visible accesses](../../../../../.agents/skills/blend65-domain-expert/references/mos-6502-family.md#bus-visible-accesses)
and [revision-pinned NMI costs](../../../../../.agents/skills/blend65-domain-expert/references/c64-memory-and-runtime.md#revision-pinned-nmi-contracts-and-costs).
Primary keys: `MOS-PGM-1976`, `MOS-HW-1976`, `CBM-C64-KERNAL-03`.

## 1.1.4 — Live prerequisite proof inventory

The proposed write sets below are bounded probes of existing owners.
Spec tests use the named new paths; the existing host and runtime oracles
remain controls. All five units preserve ordinary Blend65 source. For
comparison, C and Rust both let a programmer express a finite fill,
constant-returning branch, ordered sampled-argument sequence (explicit
statements in C), or partially supplied fixed storage without writing
machine-code scheduling. Blend65's specified left-to-right argument
evaluation, distinct omitted-element semantics and cooperative interrupt
contracts remain the authority.

### T-119 — Single trip

PAL/6581 `balanced` public probes for `rows[i] = 7` and a struct member
displaced by nine bytes used the exact `word` induction `0..<1`. Both
reconcile with strict ACME. They emit `LDX #0; LDA #7; STA base,X; INX;
CPX #1; BCC body` and then go into startup restoration. That is 12
physical work bytes before a zero-byte continuation, or 13 with an
ordinary `RTS`. The complete artifacts are 121 and 95 bytes respectively;
the plain `size` build also publishes the same 121 bytes. The one-load,
one-store subclaim already passes. The matched ordinary body cost target
is six bytes (`LDA #7; STA abs; RTS`); a physically adjacent startup
continuation can encode the same work in five. The live producer hands
off an ordinary counter proof (`fixed-loop-selection.ts:733–767`); the
linked observer (`size-observer-selected-loop-layout.ts:108–172`) still
requires all five unchanged role blocks. No new single-trip candidate
was forced here, so this is a reached baseline shape and a traced
proof-contract gap, not a fresh rejection of a substituted candidate.

Proposed owners under `packages/compiler/src/`: `machine/fixed-loop-selection.ts`,
`machine/machine-types.ts` (existing counter evidence, only if a distinct
completion field is needed), `services/size-observer-selected-loop-layout.ts`,
`services/size-observer-selected-loops.ts`, and `services/size-observers.ts`
at the existing producer/observer boundary. Target the existing optimized
selection (`size`, `balanced`, `speed`); `none` is the control. Require
`test/rd08/finite-loop-single-trip.spec.test.ts` and
`test/rd08/finite-loop-single-trip-vice.spec.test.ts` for ordinary and
displaced destinations, fences and continuation/return live-out. Keep the
zero-trip and mutable/MMIO controls and the existing Gap B host (13/13)
and eight-trip serial (1/1) cases. The candidate must prove a *completed*
trip and its live machine state, rather than extend first-test elision to
an unproved new meaning. No protected-pin change is predicted.

### T-133 — Real placed bridge

The [historical discovery source](../whole-input-cost-closure/00-ambiguity-register.md#ar-p67-layout-created-conditional-bridge-association)
has SHA-256 `89147a8388297fa4b5cf146d193d5c48bd75ce2f11e04591bb40e85647bde84a`.
Rebuilt from the exact source in PAL/6581 `size`, the full linked PRG is
237 bytes with SHA-256
`78475ba251caaebb7b19afafbbb57a6900ee607f6d39c652c7dff66ae5361630`.
`seed == 0` branches to `$08C8`, where `other >= 5` exits with zero.
Its false edge falls to `$08CF`, a distinct physical three-byte
`4C 94 08` jumping to the shared compare `seed >= 5` at `$0894`.
Only the dominated predecessor owns this JMP; the target compare also
serves dissimilar entries and must stay. No intervening store changes
`seed`, and carry is clear both before the bridge and after that redundant
compare on the proved edge. `LDA #$02; RTS` restores the same A, N/Z
and return shape for this edge. A strict scratch reassembly edits only
`$08CF–$08D1` to `A9 02 60`, still 237 bytes, SHA-256
`ea16f63c24ec0b3dca9fd8394db2c8c89e95c738f4c2be0452a8c2783ad0d29c`.
The original path from the bridge costs 19 nominal clocks and the
matched substitute costs eight; neither branch crosses a page on that
edge. A scratch serial VICE replay ran the exact published and strict
expert images with `(seed, other)` equal to `(0,3)`, `(0,5)`, `(7,0)`,
`(4,0)`, and `(7,1)`; results were `2,0,0,2,2`, the first case reached
`$08CF`, and both images stored ordinals 0–7. This prices a PRG edit;
the later public candidate still needs its own selection and runtime proof.
The `balanced` and `none` probes also linked successfully; they are
excluded-mode controls for a first `size` admission.
The separate fallthrough control,
`if (seed != 0) { return 0; } if (seed >= 5) { return 0; } return 2;`,
links in a 120-byte PAL/6581 `size` PRG. The seed-zero edge at `$0850` has
no bridge bytes: execution falls straight to the second `LDA seed; CMP #5`.
It supplies a calibrated no-growth control without reusing the historical
261→264-byte trial or its layout.

The initial producer/consumer proposal is
`packages/compiler/src/machine/block-layout.ts` and the existing placement
and successor validation in `packages/compiler/src/layout/c64-layout.ts`;
proof must originate in the checked source and remain bound to the exact
parent fallthrough, never a shared destination block. A material new
provenance channel or file is outside this proposal. Require
`test/rd08/predicate-proved-return.spec.test.ts` and
`test/rd08/predicate-proved-return-vice.spec.test.ts`; set `seed=0, other<5`
in the live image to reach the bridge, and run alternate, mixed-range and
early-zero outcomes. Keep the old #133 fallthrough refusal as a separate
negative and the Boing Ball branch suite (4/4) as the layout control.
This ordinary returning edge is independent of Room's terminal proposal.

### T-135 — Current direct deliveries versus the historical stage

The current public saved **and** acquisition `size` mixed images already
deliver the three raw scalar arguments at evaluation: `LDA $C100; STA $0D`
into `keyState`, and `LDA $C101; STA $04; LDA $C102; STA $03` into
`joystickState`. The later `$C102` read clobbers A. There is no intervening
stage load/store before either `JSR`. The chosen strategy for the named
call is the existing early formal-home delivery; late A-only delivery
cannot keep the first value through the second sample. The final memory
evidence binds the formal identities: key `8273:10819:parameter:8329:8337`,
port `11533:12599:parameter:11594:11612`, control
`11533:12599:parameter:11645:11669` (all spans in the installed
`@blend65/stdlib/c64/input.blend`). The last two can share different
call-disjoint parts of physical overlay intervals. The historical 863→857
byte staging trial and its positional refusal are not reproduced on these
selected calls; charging that saving again would double count.
The exact saved image also replayed in VICE with formal values 2 and 4
at the `joystickState` call. The trace was a `$C101` read, one `$04` store,
the later `$C102` read, one `$03` store; the query calls returned the
source-derived key/joystick answers 0 and 1.

Target the shipped `size` shape on these exact inputs first. `none` and
the other optimized modes remain controls; prove a distinct qualifying
failure before changing any mode. No production write is proposed for
the already-met positive. If a distinct reached unsafe case needs an
existing guard correction, the candidate paths are
`packages/compiler/src/machine/optimization-argument-delivery.ts`,
`packages/compiler/src/services/size-observer-low-byte-occurrences.ts`
and `packages/compiler/src/services/size-observer-low-byte-composition.ts`;
re-admit the exact guard before changing code. Use
`test/rd08/early-raw-argument-delivery.spec.test.ts` and
`test/rd08/early-raw-argument-delivery-vice.spec.test.ts` for the public
formal-store/behavior controls. An interim home/flag observer is a separate
reached refusal obligation; a rejected outer recipe does not prove it.
Preserve the exact saved/acquisition mode pins and construction check
named in the [protected-pin matrix](03-02-workload-closure.md#candidate-packet-and-known-protected-pins).
Acquisition parity can proceed independently from this already-met delivery.

On the `85b1f93a` compiler, a separate nested second argument
`adjust(byte(peek($C102)))` still delivers the first sample directly before
the nested call. A conditional second argument, with `peek($C102) == 0`
choosing a read of `$C103` or `$C104`, exposes a different result: the
681-byte canonical PRG stages the first sample to `$0ADE` and copies it to
the first formal at `$02` after the join. Retargeting only the first store,
removing that copy and replacing the affected code addresses yielded a
strict 675-byte hand contrast
(`3e592a5655021da91a308bd2cc9d258325599f3c6455d8dac062361f7062e6ce`).
All six optimized recipes refused at the upstream raw/control-flow observer
boundary. The hand price establishes a separate staging case, but it does
not reach a final delivery guard or qualify early writes across the join.
Keep T-135 blocked under AR-P1.

### T-152 — Cross-join consume

Fresh `nmi-residual-forms.spec.test.ts`: **77/77**. The four-profile `none`
body is 36 bytes, generated peak 6 and 61 nominal clocks on the longest
generated handler path; `balanced` retains the old peak four ways and
the exact PAL body. The reached body still does `TSX` plus a stack-indexed
sample read on the then arm and a common final `PLA`. The semantic
producer `nmi-register-locals.ts:778–800` only consumes the top slot at
the last return-block load. This is its live missing per-edge fact; the
existing runtime control forces the RAM-sample true arm and cannot prove
the genuine both-arm candidate.

Target the optimized modes, including the protected `balanced` selection;
`none` remains canonical and is excluded from production. Proposed
`packages/compiler/src/` paths: `semantic/nmi-register-locals.ts`,
`semantic/nmi-stack-plan.ts`, `machine/lower-state.ts`,
`machine/lower-function.ts`, and `machine/nmi-entry.ts` (existing wrapper
analysis; preserve it if the new body already produces the exact demand).
Require the new host `test/rd08/cross-join-nmi-consumption.spec.test.ts`
and serial `test/rd08/cross-join-nmi-consumption-vice.spec.test.ts`, both
arms on PAL/NTSC × 6581/8580 through the exclusive cooperative NMINV
route. The existing shape/stack pins listed in the matrix remain binding.
No protected assertion is proposed until both-arm evidence exists.

All 16 public profile/mode builds of this source put the 36-byte wrapper
and body at `$0A47–$0A6A`, with the same PRG SHA-256
`92dfdfa72045e8042df2694be74a580ba56b288f239d274e1bf8ca6911cf251d`.
Strict ACME assembled the 27-byte independent expert at `$0A47` in all
16 comparisons (29 bytes with load address; SHA-256
`7ac838d5f999a3f9721da9db54a2a1b2b2261c8e540655c9cb16521a8109b019`).
The expert saves interrupted A and clears D, reads `$DD0D` once and pushes
the sample. The true arm pops and stores the sample, then jumps to the
join. On the false arm A is already zero: store it first, then pop the
sample. Both arms write the still-live sample to `$0410`, then restore A
and execute `RTI`. No taken branch crosses a page at this placement.

| Route, all four profiles | Emitted bytes | Bounded stack | Generated clocks, then / else | Acceptance to RTI, then / else |
|---|---:|---:|---:|---:|
| Current linked handler | 36 | 6 | 61 / 53 | 75 / 67 |
| Expert at the same origin | 27 | 5 | 43 / 41 | 57 / 55 |

Both totals include the generated wrapper; the last column adds seven
hardware clocks and seven clocks from the four existing ROM bytes at
`$FE43`. The three hardware-frame bytes are included once in each bounded
peak. This prices the reached exclusive entry; it does not qualify vector
handoff, both-arm behavior, external aggregate stack or physical timing
for any future candidate.

### T-155 — Partial initializer

The fresh PAL/6581 `size` ordinary `let values: byte[3] = [9]` probe
publishes 101 bytes, SHA-256
`9bbefb3c9004422b1dbf5b7171d218289f3d28d6aeeed1e1baaeaf0dcd16ce45`,
with `W10140`. Strict ACME matches. The supplied-byte store is still in a
real startup `JSR` target (`LDA #9; STA abs; RTS`), giving the previously
priced 9 B / 18 clocks including the call. Inline target is 5 B / 6 clocks.
The live lowering selects `kind: "call"` for this initializer at
`lower.ts:524–573`. It does not attempt inline and fail `ARTIFACT_EVIDENCE`
on the present public build. The current evidence writer indexes that
physical function; the old error remains historical until an inline
probe reaches it.

Proposed `packages/compiler/src/` paths: `machine/lower.ts` and
`services/evidence-records.ts`. The unchanged version-1 reader and
validator must accept the actual startup store's origin, ranges and
availability. Restrict first admission to the explicit PAL/6581 `size`
startup witness; preserve `none`, other modes and profiles as controls.
Require `test/rd04/partial-initializer-evidence.spec.test.ts` and
`test/rd04/partial-initializer-evidence-vice.spec.test.ts` for exact
source lookup and seeded omitted bytes, and a reached observer-sensitive
retained call. Existing `partial-array-construction.spec.test.ts` is
the language/runtime control. The proof must exclude contract-visible
effects of dropping the startup call frame; a retained observer veto
keeps the call. No schema or protected-oracle change is assumed.
