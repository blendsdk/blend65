# T-336: Shorten the C64 bitmap stride multiplication

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-336
> **Progress**: 3/3 tasks (100%)
> **Reasoning**: high — prove fixed-width arithmetic and the final machine cost.
> **Baseline**: `f730d498`

## Objective

Reduce the code for a word multiplied by 320, the C64 bitmap row stride,
without changing the original Blend65 source or its arithmetic. This is
the first arithmetic slice of Slither DEF-7.

The five source files, exact combined wrapper
`70af33cb897dead1a41feb05a5ccfc56ecc46cec50673f8258a15f273903ea06`,
and all four frozen tests matched their recorded hashes. The local
compiler still builds a 4,103-byte PRG in `none` and `balanced`
(`2c78404724be68daf2fc632fb16ef4a47181586b560029f920ee6089d13f2105`),
and 3,858 bytes in `speed` and `size`
(`dd11c1a98a61c8ff4315a9c4f2336bb3356be85ee2ffca6ca4b84740abe6694b`).
The approved Slither compiler remains `becf49e2`. This replay builds the
unchanged inputs with the local compiler for diagnosis.

| Linked code contribution | `none` | `size` | Frozen expert account |
|---|---:|---:|---:|
| Combined local code | 3,152 | 2,887 | 790 |
| Witness caller `Game.main` | 1,334 | 1,161 | 268 |
| `SlitherBoard.nextPosition` | 333 | 326 | 71 |
| `SlitherBoard.resetBoard` | 359 | 348 | 156 including clear and edge helpers |
| `SlitherBoard.pixelByteOffset` + `pixelBit` | 314 | 282 | 69 for the expert's shared address and mask helper |
| `SlitherScore.incrementScore` | 175 | 151 | 47 |
| `SlitherState.startRound` | 144 | 144 | 30 including common initialization |

These are linked byte accounts; the helper comparison uses a different
internal boundary, so it only directs inspection. The largest application
routine gap is `nextPosition`: in `size` each arm stages the position
fields and rebuilds the borrowed address, while the expert copies the
position into its disjoint caller-owned destination and then changes one
coordinate. Taking that larger step needs a separate alias, order, and
bus-access proof. The stride multiply is a separable straight-line cost in
the address helper and does not change call delivery.

## Smallest viable design

Use the existing constant-multiply selection and storage-request boundary.
For a word operand and constant 320, split `320*x` into `(x << 8) + (x << 6)`.
The low byte of `x << 8` is zero, so there is no low-to-high carry. The
result low byte is `(x & 3) << 6`. The result high byte is the low byte of
`x + (x >> 2)`. The middle six input bits and two bits from the high input
byte form the shifted term. A proved byte-to-word extension needs no high
byte read or cross-byte rotate. Handle either constant operand position
and all 16-bit input patterns. Keep one source evaluation and the same
arithmetic advisory. NMI retains the original lowering: changing which
registers it uses can increase its interrupt-entry stack cost.
No lookup table or helper call is needed. This is the fixed-width arithmetic
also available in C (an explicitly unsigned wide product narrowed to
`uint16_t`) or Rust (`wrapping_mul`).

## Tasks

- [x] Independently establish the cost and behavior oracle and record a failing baseline.
- [x] Emit the shorter multiply and verify the linked leaf, wrapping inputs, and unchanged Slither witness.
- [x] Complete specialist reviews and the affected gate; record exact output and remaining routine gaps.

**Task verify:** `yarn typecheck` and `yarn test:changed --include test/rd04/word-bitmap-stride.spec.test.ts --include test/rd04/word-bitmap-stride-consumers.impl.test.ts --include test/rd04/scalars-arithmetic-runtime.spec.test.ts --include test/rd04/scalars-arithmetic-warnings.spec.test.ts --include test/rd04/diagnostics-warning-records.spec.test.ts --include test/rd08/nmi-source-read.spec.test.ts --include test/rd08/nmi-bounded-retention-vice.spec.test.ts`. Replay the unchanged combined Slither wrapper from an owned project, directly through the VICE monitor. Compare against the frozen expected values and limits without admitting new warnings through the qualification fixture.

On `f730d498` the new linked test reports 116 bytes, 192 nominal cycles and
four scratch bytes for each operand order. The VICE test passes for 16
inputs in both orders. ACME independently assembles the reference leaf
from `$3000` to `$3023`: 35 bytes and 58 nominal cycles through `RTS`,
including one read per parameter lane and two absolute RAM scratch bytes.

The candidate links the ordinary word-return leaf at `$0983..$09A5`
in 34 bytes and 58 nominal cycles, with one scratch byte and the original
two parameter bytes. The emitted code reuses the scratch byte for the
original low byte after the shifted value is already in A.
No call, table, zero-page byte or additional hardware-stack byte. The
standalone warning reports 52 cycles, excluding `RTS`. The linked test and
serial VICE case pass in both operand orders. An additional native witness
checks signed wrapping, widening a byte, exact warning sites, ordered raw
reads and a product that must survive evaluation of a later call argument.
The byte identity also agrees with the 16-bit product for all 65,536 inputs
in a host arithmetic check.

| Linked account | `none` / `balanced` | `speed` / `size` |
|---|---:|---:|
| Slither local code | 3,152 → 3,068 | 2,887 → 2,806 |
| PRG | 4,103 → 4,019 | 3,858 → 3,777 |
| Shared `pixelByteOffset` | 279 → 195 | 247 → 166 |
| `Game.main` | 1,334 unchanged | 1,161 unchanged |
| `nextPosition` | 333 unchanged | 326 unchanged |
| `resetBoard` | 359 unchanged | 348 unchanged |
| Startup/restore code | 937 unchanged | 957 unchanged |
| BASIC stub / PRG header | 12 / 2 unchanged | 12 / 2 unchanged |
| Function homes | 146 → 144 | 144 final |
| Function zero page | 34 unchanged | 36 unchanged |
| Reported generated stack peak | 4 unchanged | 4 unchanged |

The machine-code review found that Slither's widened operand was already
captured in private RAM. The final linked multiply at that site takes 17
bytes and 28 nominal cycles with no new scratch before result delivery:
both `LDA` and `ADC` read the same captured byte at `$1849`. The initial
candidate took 20 bytes and 32 cycles at this site.

Linked PRG SHA-256: `2afc146f2c92251733fcc53c9540375debc158ef67832b38b0cd0e88d51b5bda`
(`none`/`balanced`) and `fe96b8e4d4ec152ca3ba7efe583e274cd6111e9c391c08283008c076f234383a`
(`speed`/`size`). There are no linked compiler tables in this witness.
The frozen table expression also includes CPU reservation rows, currently
16,236 bytes in `none`. Those rows describe unavailable addresses, rather
than data loaded by the PRG. The combined code cap is reached first in the
frozen assertion order.

For `none`, the exact combined wrapper and independent ACME PRG matched
all 256 expected words, all 8,000 bitmap bytes, and all 512 input bytes in
two separate serial VICE 3.10 runs. CPU ports were `$2F/$36` at ready and
completion, D stayed clear, and SP was `$F4` at both checkpoints. The
comparison is diagnostic: nine function byte ceilings and the 790-byte
combined ceiling are still exceeded. The five application sources and
all four frozen test hashes matched, including the output test
`a897328f0f5677b0c390c95d15189cfc1e9da8fd5b6e74708c523304de5deb72`.
`W10172:src/board.blend:915:958` and the approved `becf49e2` pin stay in place.

Build and typecheck passed. The final affected run passed 1,616 machine
tests, 31 linked integration tests and 11 tests in the serial VICE tier
(10 emulator runs): 1,658 passed, none skipped. This includes the genuine
CIA2 NMI retention control as well as the arithmetic and diagnostic cases.
Both new tests also passed a direct strict TypeScript check. The replay
against the frozen Slither results used two additional serial VICE runs.
Correctness, semantics, storage/ABI and machine-code reviews found no
remaining issue in this slice. Follow-ups verified the exact warning
sites, staged and signed operands, temporary reuse, and unchanged NMI
register-save selection.

The next movement diagnostic used an ordinary three-byte `Position`
(`x: word; y: byte`), four direction returns, one private source object
initialized from fixed raw reads, and a distinct result immediately read
back to fixed addresses. The `move(p: const Position, direction: byte)`
leaf linked at 333 bytes in `none` and 215 in `size`. The optimized leaf
removes all 12 static indirect source-load sites and all 16 zero-page
pointer setup stores. Both variants still have 12 static indirect stores
through the caller's result pointer. The equivalent Slither routine is
326 bytes in `size`; compare why its larger program keeps the source
pointer before changing the aggregate return ABI. This probe measures code
only; the combined VICE observation above still uses the frozen wrapper.

C64 PAL/8580 KERNAL PRG, NMOS 6510, ACME 0.97, VICE 3.10, bounds and
division checks off for the Slither witness. Expert 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `MOS-PGM-1976` for the
nominal arithmetic cost and the expert casebook's _Shifts and rotates_.
The controlled witness installs no game interrupt handler. Stock firmware
time, VIC stalls, transfer time and physical timing are outside the nominal
CPU count. The linked observations are VICE-verified / hardware-unverified.
