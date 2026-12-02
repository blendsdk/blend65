# T-145: Compact the acquisition snapshot without changing saved status

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Scope**: strict
> **Baseline**: `25a26fec`
> **Progress**: 5/5 tasks (100%)

## Contract

The public `size` build of the [ordinary caller](../../../../../test/rd05/fixtures/input-caller.blend)
starts at 935 payload bytes. Work on the actual winning Closed construction.
Preserve the installed library source, packed snapshot contents, increasing
store order, exact status saved by `PHP` and restored by `PLP`, prior/scoped
NMI routes, and normal caller return. Leave the `none`, `balanced`, and `speed`
identities unchanged for this caller. The expert's 877 payload bytes remain the
wider comparison target, not a prerequisite for this independently useful unit.

The [previous measurement](08-closeout.md#where-the-bytes-remain) rejected the
898-byte explicit fill: terminal `CPY` incorrectly changes incoming clear
carry before `PHP`. Do not change the source to a fill or relax that observer.
The [frozen intrinsic contract](../../../../../spec/12-intrinsics.md#22-complete-reference)
governs the explicit status operations.

## Bounded design

Reuse `appendConstantConstruction` for the nested, complete constant byte
array of an already selected fixed result. Keep the existing pointer setup
and each original `STA (pointer),Y` in increasing order. One initial
`LDA #0; LDY #0` supplies the first store; seven `INY` instructions supply
the remaining indexes. At each store and at the end of the sequence A/Y
and N/Z agree; X and the other flags are untouched. No new CPU register,
storage request, call, branch, status operation or device access is needed.
Transient N/Z changes inside the source aggregate are not new source
observations; retain the exact interrupt frame within each executing image.
Require the existing storage, effect and final artifact checks to accept
the same whole candidate.

Admit only optimized `size` where the existing selected returned-local
recipe names the fixed destination, the child is a complete fresh literal
byte array, and the actual machine instructions form a non-wrapping
ascending run of equal immediate loads and identical indexed store
operands. Keep A/Y tracking inside that child. No installed-library names,
addresses, changed storage selection, generalized pass, or new runtime.

The allowed source change is limited to the existing construction emitter
and its lowering handoff. The new independently authored output test may
pin the intended result. The existing nested-constant implementation
suite exercises the byte and Boolean boundaries on real Closed candidates
before cost ranking. Existing `*.spec.test.ts` files and all behavioral
assertions stay frozen. `test/rd08/optimizer-exact-output.impl.test.ts` is
the measured optimizer output identity record: only its acquisition
`size` count and digest can move to the independently measured production
image; unchanged controls still have to pass.

## Tasks

- [x] T-145.1 Reproduce the baseline and qualify the private shape. The fresh public result is 935 bytes. A scratch compiler using the same library/source and the existing candidate validator assembles 914 payload bytes, with no `CPY` in the compacted clear.
- [x] T-145.2 Validate the scope and independently author the output oracle. Fresh RED found 935 versus the 914-byte ceiling and repeated loads instead of the seven `INY` steps. Oracle SHA-256 `bc8c99fd651e429ad53c548df160f759021c6c94731be94a502425f57a70a95c`.
- [x] T-145.3 Implement and verify the bounded construction selection. Four-profile output gates pass 5/5, candidate controls pass 12/12, and the final compiler's exact production image passes all four directed scenarios.
- [x] T-145.4 Acquisition reviews cleared. The approved #191 fixture passed 16/16 and the final full gate passed. Retain issue #145 for the residual.
- [x] T-145.5 The separate ordinary-source game build and exact VICE replay passed on the final compiler. Record the results in the local checkpoint.

**Task verify:** `yarn workspace @blend65/compiler build`, public
construction/identity/acquisition-output cases, and directed acquisition
VICE replay. Check C=0/1 at the explicit `PHP`, actual stack byte and
restored P, timer-unavailable and normal returns, and returning RESTORE
before and during scoped installation. Use the existing pinned VICE and
GDB input paths on the exact built images.

**Verify (gate):** `yarn install --frozen-lockfile`, `yarn build`,
`yarn typecheck`, `yarn test:changed --host`, and `yarn test:full` with
serialized VICE.

## Artifact and independent workload evidence

| Surface | Evidence |
| --- | --- |
| Acquisition baseline | PAL/6581 `size`, 935 payload bytes, 937-byte PRG, SHA-256 `761eb2bb4e87fed84d336d3f57a5218e5dbd07797e09f81e5846dcd2bcf5eefc`. |
| Branch-free private alternate | 914 payload bytes, 916-byte PRG, SHA-256 `8e9746e9c8c450cc53719d439d25c40b02b11bea119fa3f188b8ee8b6dca6e9b`. The assembled clear window drops from 56 to 35 code bytes and 90 to 76 nominal clocks including pointer setup. Production and emulator evidence are separate. |
| Acquisition production artifact | PAL/6581 `size` matches the entire alternate PRG. Executable code 922 → 901 bytes; total resident 983 → 962 bytes; zero page 14, generated stack 6 and scratch 0 unchanged. For the same caller, `balanced`, `speed` and `none` retain their exact prior PRG identities. |
| [M1](../../../../../examples/m1/src/game.blend) public build | Independent sprite game with motion, collision, projectile and win paths. PAL/6581 code is 3,153 bytes at `none`, 2,954 at each optimized goal. All four payloads remain 6,655 bytes in a 6,657-byte PRG. ZP 4 → 10 and combined resident bytes 6,790 → 6,795; generated stack 6 and scratch 0 for each mode. Optimized PRG SHA-256 `1921494fc5e3cc2203ddcf3f57ae7b51bd7a38f2b9b86852fbf8a17b8c059188`. |
| M1 `size` replay | VICE 3.10, 441 source-oracle frames, won and returned to BASIC with CPU and machine state restored. 28,665 device events exactly match the expert run, as do all 439 comparable rendered frames; the existing oracle excludes display-transition frames 430 and 440. Rebuilt on the final tree, exactly the same digest and results. The optimizer removed 199 code bytes in a second game workload, but its fixed sprite placement keeps the file length unchanged. |

## Directed acquisition runtime

The original and production PRGs above were run serially through the
[pinned VICE/GDB input helper](../../../../../test/rd05/gdb-vice-fixture.ts),
PAL/6581 and KERNAL 901227-03. Both images start with the stock `$FE47`
NMI owner. At the acquisition entry, a private emulator-only trampoline
seeds I and the selected carry before restoring the original entry bytes.
Sentinels at the certified caller destination verify each successive write:
eight row bytes, two joystick bytes, then quality `UNAVAILABLE`. Read the
actual pushed status after `PHP`, check it again before the reached `PLP`,
and observe restored status and stack depth at the caller return.

| Input schedule | Saved P, both images | Completed snapshot, both images | Baseline / production NMI resume |
| --- | --- | --- | --- |
| Timer output makes acquisition unavailable | `$34` (C=0) | 10 × `$00`, quality `$02` | — |
| Released contacts, ordinary scan | `$35` (C=1) | 10 × `$FF`, quality `$00` | — |
| RESTORE during the fourth row initialization, before `PHP` | `$34` (C=0) | 10 × `$FF`, quality `$00` | `$0AD5` / `$0ACC` |
| RESTORE after the initial `$DC00 = $FF` store under the scoped owner | `$35` (C=1) | 9 × `$FF`, joystick 2 `$7F`, quality `$01` | `$0B4B` / `$0B36` |

The scoped callback sets PA to `$7F` before the interrupted program's
joystick 2 read. Both interrupt cases resume their own image at the
hardware-stacked PC, with A/X/Y, represented P and SP restored. The caller
sees the prior stock vector after the function returns. This measures one
returning event per interrupted run; it adds no external nesting, firmware
deadline, or physical hardware claim.

On the production PRG, the sole reached callback at `$0947` saves A and
P, clears D before its body and leaves X/Y untouched. It runs without a
helper and returns A/P to the stock owner via `JMP ($0BB1)`. Publication
captures both predecessor bytes and changes only the high byte of NMINV;
removal restores the prior high byte. The low byte stays `$47` throughout,
and the saved link stays page-safe at `$0BB1/$0BB2`. The callback does not
read CIA2 ICR. The stock owner retains acknowledgement and return; this
replay does not independently trace ICR traffic.

The callback is 18 emitted bytes and 33 nominal cycles to the jump.
Hardware entry adds seven cycles and three incremental stack bytes; the
four existing KERNAL bytes at `$FE43` add seven cycles and no stack bytes.
Through entry to the predecessor this is 47 cycles and five incremental
stack bytes at peak, with only the hardware frame left when chaining.

## Independent execution review

| Lens | Disposition |
| --- | --- |
| Correctness and oracle integrity | No findings. The implementation-only identity pin follows the measured change; existing specification tests stay unchanged. |
| Emitted machine code | No findings. The compared child uses a separate constructed pointer, so it cannot change the legacy hidden-pointer path. |
| SFA/ABI | One minor boundary finding: the initial width-only check also admitted Boolean arrays. The final guard requires the source type `byte`. A real Closed-candidate control failed with seven `INY` for Boolean before the correction; both controls and the rest of the implementation suite pass (12/12) after it. |
| C64 platform and NMI | No findings against the bounded contract. The exact output preserves the matched-low publication/removal, callback-to-stock handoff and same-image resumption. |

## Final-tree checkpoint

The frozen install, build, typecheck and changed-host checks passed.
The first full run passed compiler 4,717 (two skipped), CLI 70, editor
21 + 18, and 6,438 root host tests. Serialized VICE reported 2,516 passed,
four skipped, and one failure: PAL/6581 “only sprite 7 overlaps foreground”
left the wait-loop exhaustion marker at 1 instead of 0. This is the
tracked [#191](https://github.com/blendsdk/blend65/issues/191) case; the
fixture builds `none` and is outside this optimization. The retry retains
the same suite, assertions and timeouts.

The failing PAL/6581 fixture was byte-identical to the baseline: 905
PRG bytes, SHA-256
`d8499876f986096e07af85c369b591301145df0edd59177d67b46c475ca3413e`.
It passed in isolation. The complete retry again finished with 2,516
VICE passes, four skips and one failure at the same assertion, this time
on PAL/8580. Neither run qualifies as a green full checkpoint.

The PAL/8580 fixture also matched the same 905-byte baseline PRG and
passed in isolation. The assembled `none` polling loop takes 80 nominal
CPU cycles between missed `$D012` reads, longer than a 63-clock PAL or
65-clock NTSC raster line. The one-line equality test can therefore
miss line 180. A scratch-only copy waits to leave `>= 180`, then enters
that window again by waiting while `< 180`. The copy passed all 16
collision cases on each of two sequential runs, with the original
assertions and timeouts. This probe does not replace a full gate.

Independent platform review confirmed that the low raster byte stays
below 180 from physical line 256 through the next frame's line 179.
On the short disable-to-wait handoff, the next entry to the window
therefore follows a complete disabled sweep of the sprites' Y=80–100
range. This is the collision-test obligation; no exact elapsed-frame
clock count is claimed. The sticky exhaustion marker alone cannot say
which wait or phase failed in either full run.

On 2026-12-02 the user approved the exact exception for
`test/rd05/vic-collision-vice.spec.test.ts`, original SHA-256
`cedb1606ca978c59b4985ec896cb933bcff2a7f3f39b980d0573e9a3daf10e56`:
change `== 180` to `>= 180` and `!= 180` to `< 180` inside `waitFrame`
and update its explanatory comment. Every collision, IRQ, state,
exhaustion, and timeout assertion stays intact. The approved narrow
scope is applied, SHA-256
`26bc03b606302324a5f10086ed4adb07c35f46145a08cd4f9385d5579a6dcd5f`.
An exact source comparison found only the approved edit. The repository
fixture passed 16/16 across four profiles, and the unfiltered
`TURBO_CONCURRENCY=1 yarn test:full` passed: compiler 4,717 (two skipped),
CLI 70, language server 21, VS Code 18, root host 6,438, and serialized
VICE 2,517 (four skipped). The final run reused unchanged workspace test
results from the prior final-tree checkpoint; root host and VICE ran
again. The Boing Ball regression remains in the full gate.

The delivered `size` optimization leaves a 37-byte payload gap and a
50-byte resident-memory gap to the 877-byte / 912-resident-byte expert
artifact. Keep #145 open for that work. The separate M1 replay qualifies
the recorded win trace for this compiler output.

Authority: frozen Specification 4.0, expert `2.0.4` at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `MOS-PGM-1976`,
`MOS-6526-1981` and `CBM-C64-KERNAL-03`. Emulator evidence is
**VICE-verified / hardware-unverified**.
