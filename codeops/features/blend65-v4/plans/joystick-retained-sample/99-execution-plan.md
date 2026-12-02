# T-95: Retain a single joystick sample across two stores

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Scope**: strict
> **Baseline**: `349f6e3c`
> **Progress**: 5/5 tasks (100%)

## Contract

Deliver the first retained-sample slice of [#95](https://github.com/blendsdk/blend65/issues/95)
for `size`. An ordinary caller stores the byte from one joystick sample to two
fixed screen addresses. Preserve the full port byte, one CIA read, the two ordered
stores, and the original transfer to platform restoration. Use a source- and
machine-proved private capture window. Leave the other optimization modes, the
library source, Specification 4.0, and existing specification tests unchanged.
Predicate branches and escaping Booleans remain separate work.

The selection applies to one complete `main` block on the four cooperative PRG
profiles. Writes must address fixed screen-matrix bytes below the sprite-pointer
table and outside every legal storage window. Exclude source asynchronous
interleaving and other callable code. An initializer may read the border color
and store its own unplaced value, but may not alter a firmware pointer, vector,
or device configuration. Both volatile write associations stay in the existing
fixed-address format without their redundant setup instructions.

The [independent expert target](../rd-05-joystick-library/08-closeout.md#output-costs-and-rd-08-targets)
is `LDA port; STA first; STA second; JMP restore`, 12 bytes and 15 nominal
cycles including the transfer. Each store leaves A and status unchanged.
The first placed artifact still emits a private store and two reloads between
the volatile read and the two writes. The 32 fresh ACME builds cover both ports
and all four modes on PAL/NTSC × 6581/8580. The optimized baseline main is
18 bytes / 24 cycles, payload 647, resident 698, ZP 1, generated stack 2,
scratch 0. `none` is 21 bytes / 27 cycles and payload 650. Preserve
the exact full bytes of the modes outside this task.

Retain an honest debug location if the private store disappears: the old home
no longer contains the value simply because the allocator reserved it. Check
space usage separately from code and cycles. A deliberate keep of the
allocation must remain visible in the complete resource totals.

## Tasks

- [x] Reproduce the baseline and identify the selected instructions and governing contracts.
- [x] Independently authored output oracle failed all eight byte comparisons on the unchanged compiler with the three private accesses present. The separate volatile-read control passed.
- [x] Implement the bounded selection. The output and debug suites pass 17/17, including refusals for other platform reads, D64, raw writes to vectors and firmware workspace, and overlapping allocation windows.
- [x] Verify device access, source values and caller restoration on the exact assembled images in VICE. The final guard revision reproduces all 32 PRG and debug identities, including the eight directed images.
- [x] Independent reviews cleared. Isolated cases, changed-host checks, and the full serialized checkpoint passed on the final tree.

**Task verify:** `yarn workspace @blend65/compiler build`, directed public output and
VICE replays, and `yarn test:changed --host`. Finish with `TURBO_CONCURRENCY=1 yarn test:full`
using serialized VICE.

## Public measurement

| Port | `size` SHA-256, all four profiles | Main bytes, with jump to restoration |
|---|---|---|
| 1 | `53d4368f0fccc354bb40a53cca6ef1171ffd3392dfca6f383e8857d1af10f704` | `AD 01 DC 8D 00 04 8D 01 04 4C 69 09` |
| 2 | `fd08979398a0864a4e0e95894eb7ba5213745592ae2cbb82bd22fd01a665f6ad` | `AD 00 DC 8D 00 04 8D 01 04 4C 69 09` |

The public PRG shrinks 649 → 643 bytes, payload 647 → 641, and resident
RAM 698 → 692. The main routine matches 12 bytes and 15 nominal cycles.
ZP 1, generated stack 2, and scratch 0 are unchanged. The reserved ZP byte
is residual parity debt: eliminating it requires an explicitly proved
storage projection that preserves debug identity and final layout. #95
already owns the zero-byte target and remaining branch and Boolean costs.
All 24 `none`, `balanced`, and `speed` images matched the baseline bytes.

The independent output oracle had eight actual byte mismatches and one
passing control on the baseline. Its assertion logic did not change.
After formatting, the oracle's SHA-256 is
`5b465770970751432523ffb962b99254e4983be3b3cd4aa38df5eca75e4c7a22`.
The original lowering draft admitted a store to `$0318`; a focused
debug-location control failed before the screen destination guard and
passed afterward. A VIC collision-latch read also failed its scope
control before the exact joystick-capability guard and passed afterward.
The refused cases still build and report the original memory-backed
location. The earlier initializer-only reproductions also fail closed
for an incomplete reachable-domain census; their passing tests alone
are not evidence that the initializer allowlist is load-bearing.

The baseline and the first verified production pair passed all eight profile/port
VICE cases each. With stock interrupts and simulated external switches, each
replay read the selected CIA port once, then wrote `$0400` and `$0401` in order.
The stored byte matched the independently observed pins (`$0E`/`$15`), with A
and N/Z correct at restoration entry. A/X/Y/P/SP, processor-port mapping,
selected VIC state and CIA directions were restored at caller return; BASIC
reached its ready address. Qualification is for the exact PRGs and selected
schedules. It does not establish a raster-clock deadline or physical timing.

## Final-tree verification and review

The final firmware guard reproduced all 32 artifact, resource, and debug
records, including the eight exact VICE images. Frozen install, build,
typecheck, and 17 directed tests passed on this tree.

An earlier overlapping changed-host run timed out in four 10-second
setup hooks in the call and no-call register-retention composition
suites. The first final-tree run reported 6,449 passing root host tests
and two setup timeouts in the no-call suite, stopping before VICE.
The two affected files passed 12/12 in isolation. With
`BLEND65_TEST_WORKERS=1 TURBO_CONCURRENCY=1`, both `yarn test:changed --host`
and `yarn test:full` passed: compiler 4,717 (two skipped), CLI 70,
language server 21, VS Code 18, root host 6,455, and serialized VICE
2,517 (four skipped). The tests and timeouts stayed unchanged.

| Review boundary | Disposition |
|---|---|
| Approved scope and encoded output | The major findings closed after admission was restricted to the two joystick port reads and two screen-matrix stores on cooperative PRGs. D64 and a differently shaped VIC read keep their memory sequence. |
| Storage and firmware-mediated aliasing | The storage re-review cleared the complete guard: no additional reachable function, placed global, raw initializer write, or arbitrary initializer read is admitted. No new entry condition or storage reservation is introduced. |
| Platform paths | The STOP-vector witness disproved the earlier vector-only guard. Re-review cleared the complete initializer allowlist: checked source cannot publish a STOP hook or call it between the two stores. No directed RESTORE result is claimed. |
| Independent output oracle | It resolves the actual destination of the restoration jump via ACME's generated label. A label-only rename could require test maintenance; the separate minor finding does not weaken the byte or behavior requirements. |

Authority: frozen Specification 4.0; expert `2.0.4` at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `mos-6502-family.md#instruction-effects`,
`c64-hardware.md#ports-and-data-direction`, `sfa-and-abi.md#lifetime-model`,
`MOS-PGM-1976`, `MOS-6526-1981`, `CBM-C64-PRG-1982`. Tools: ACME 0.97
and pinned VICE 3.10; hardware qualification remains separate.
