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
