# T-331: Add a wide index directly to a borrowed byte-array base

> **Type**: Task (lightweight) · **Feature**: blend65-v4 · **CodeOps Artifact Schema**: 1
> **Implements**: blend65-v4/T-331
> **Progress**: 3/3 tasks (100%)
> **Reasoning**: high — hold the high bytes and carry until the same indexed access
> **Baseline**: `de7d7913`

## Objective

Remove the redundant copies in a normal word-indexed access to a borrowed
byte array. Like a C or Rust programmer, the Slither author can use a full
16-bit ordinal and the same buffer can start at different addresses. The
[memory model](../../../../../spec/11-memory-model.md#33-frame-size-per-type)
already gives the borrower a base address.

The reduced clear loop calls the same function for byte arrays at `$4801` and
`$4A03`. The baseline `none` body forms an indirect pointer by copying both
the base and the word index before adding them. The 43-byte, 62-cycle body can
do the same work in 23 bytes and 34 nominal cycles when both inputs are in
absolute RAM and the pointer is in zero page. The baseline routine is 77 bytes
including the loop control.

**Smallest viable design:** For one stride-one access with a borrowed base,
an array large enough to have a valid index above 255, zero initial offset
and a full unsigned word already in stable storage,
load the low base byte, add the low index and write the low pointer byte.
Use that carry for the high-byte addition and then write the high pointer
byte. Preserve the final access and any source checks. Keep the existing
fallback for scaled offsets, retained addresses, registers and narrow indices.
The existing effective pointer already writes its low byte before the high
part of the base and index are read. Check the bound homes are disjoint, and
preserve the existing typed read/write behavior, clobbers and timing.

## Tasks

- [x] 1.1.1 Independently authored cost and VICE tests. Baseline `Game.clear` links at 77 bytes against the 57-byte budget. VICE clears the right buffer on both input selections, including the high indices.
- [x] 1.1.2 Form the pointer directly. The clear routine shrinks from 77 to 57 bytes in every mode; both runtime buffer selections pass. The checked probe writes at 255, 256, and 299 and stops at 300 before writing. The genuine Slither combined witness retains its expected words and bitmap; the output bound still fails at 3,152 versus 790 bytes.
- [x] 1.1.3 Correctness, storage/ABI, and machine-code reviews clear the bounded change. The affected gate passed 1,610 machine tests, 35 public builds and two native tests. A follow-up serial run passed 40 wide-load cases across the four PAL/NTSC and SID profiles. The remaining fill-loop cost is recorded in [#255](https://github.com/blendsdk/blend65/issues/255).

**Verify:** `yarn build`, `yarn typecheck`, targeted Prettier, affected machine
and storage cases, the new linked-output and serialized VICE cases, and the
same Slither combined-rule witness. Compare previously successful controls.
Keep frozen expected outputs, both array placements and all limits intact.

## Measured output

| Artifact or resource | Baseline | Candidate |
|---|---:|---:|
| Reduced clear routine, checks off | 77 bytes | 57 bytes |
| Reduced clear routine, checks on (`none`) | 97 bytes | 77 bytes |
| Address and store inside the bitmap clear | 43 bytes / 62 nominal cycles | 23 bytes / 34 nominal cycles |
| Slither rule witness, local code | 3,292 bytes | 3,152 bytes |
| Slither rule witness, complete PRG | 4,243 bytes | 4,103 bytes |
| Slither board reset routine | 459 bytes | 359 bytes |
| Slither function homes | 148 bytes | 146 bytes |
| Slither zero page / hardware stack | 34 / 4 bytes | 34 / 4 bytes |

Twelve complete builds that exercise a byte index, word stride, or nonzero
field offset remain byte-identical across four modes. The combined Slither
PRG SHA-256 is
`2c78404724be68daf2fc632fb16ef4a47181586b560029f920ee6089d13f2105`.
The 8,000-byte clear saves 224,000 nominal instruction cycles in the store
body before branch placement, interrupts or bus stalls are counted. The
actual clear body at `$10AB–$10C1` has linked bytes
`ad8018186d78188502ad81186d79188503a000a9009102`. Its base is at
`$1880/$1881`, its index is at `$1878/$1879`, and its final pointer is at
`$02/$03`. The execution test checks values and store ranges independently
of these selected addresses. The
assembly comparison uses expert 2.0.4 at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `MOS-PGM-1976`, and ACME 0.97.
The branch, RAM write value, page crossings and sentinels are VICE 3.10
verified on PAL/8580. Physical hardware was not tested.

The linked address-add part meets the local 17-byte, 24-cycle expert form.
The store tail can still save one byte with `TYA` if the emitter has just
set Y to zero; on one proved carry-clear predecessor there is another
possible one-byte and two-cycle saving. [#255](https://github.com/blendsdk/blend65/issues/255)
records those refinements and the larger gain from retaining the effective
pointer across a proved fill loop. Its 32-byte expert loop for the synthetic
300-byte fill was assembled; its 3,419 cycles are instruction-derived,
not a completed native comparison. The pixel read and mark also retain
separate byte staging after the address is formed. A linked-code review
measured the occupancy read and mask at 13 bytes / 19 cycles against
7 / 11, and the mark read/OR/store at 23 / 35 against 9 / 17.
That adjacency work remains outside this address change.

The borrowed-load review used the existing
`source-library-proved-ordinal-native.spec.test.ts` wide and changed-ordinal
cases, including mutated and aliased inputs. Forty selected cases passed;
32 narrow cases outside that run were filtered. The two new test files
match the independently authored bytes and pass direct strict TypeScript.
The original Slither cost assertion still fails at 3,152 versus 790;
this commit qualifies the compiler change, not the full game or a
whole-program win.
