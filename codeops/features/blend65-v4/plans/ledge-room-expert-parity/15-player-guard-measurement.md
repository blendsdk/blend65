# Ledge Room player guards: measured composition

The public checkpoint at `722b510f` remains **1,525 B**. An independently
assembled probe reached **1,461 B** without changing the source, startup
instructions, drawing routines, sprite bytes, or frame loop. The probe
is evidence for the next compiler slice; it is not a public compiler
candidate. The frozen **1,106 B** ceiling remains open.

## What contributes to the complete file

The current `movePlayer` occupies 241 B. It materializes the active-low
left and right predicates as separate Boolean values, and stages the
result of `floorAt` before comparing against an earlier capture of
`feet`. The current prefix ends at `$0C7A`; its sprite sheet starts at
`$0C80`. It takes 58 B of prefix reduction to reach `$0C40`.

| Independently assembled replacement | `movePlayer` | Complete PRG | Fill before art |
|---|---:|---:|---:|
| Current compiler output | 241 B | 1,525 B | 6 B |
| Two mutually exclusive direction guards | 204 B | 1,525 B | 43 B |
| Direction guards and direct fire branch | 196 B | 1,525 B | 51 B |
| Two direction guards and direct support comparison of the original captured byte | **181 B** | **1,461 B** | **2 B** |
| Two direction guards and support comparison that rereads `feet` after `floorAt` | 175 B | 1,461 B | 8 B |
| Direction guards, fire branch, and direct fall comparison | 182 B | 1,461 B | 1 B |

The 181 B form keeps both original reads of `feet`, argument delivery,
and the first `floorAt` call in order. It reads the already captured
byte after the call and compares directly against the returned A.
`supported` still materializes as a Boolean, and the fire value and
the later fall comparison retain their ordinary lowering. The 175 B
form adds a call-stability premise but delivers the same file size.

The direction proof has two consumers on one by-value sample: left
alone is `(sample & $0C) == $08`, right alone is
`(sample & $0C) == $04`. Both predicates were reconciled for all 256
sample bytes. Neither accepts simultaneous left and right. The
source spelling does not have to expose active-low masks. The selected
branch still tests the correct column limit and updates that column
only on this path. As in Rust, the second operand of `&&` remains
conditional; keep Blend65's checked evaluation order across calls.

A disposable source spelling could not compose these savings through
the public compiler. Masking the two directions built a 213 B routine;
spelling out the support guard made it 200 B; sharing the source mask
made it 205 B. All assembled to 1,601 B because the public build picked
different recipes. None supersedes the 1,525 B checkpoint.

## Paired behavior and layout

The captured-byte probe SHA-256 is
`07149c4f8679174cb561dd516c5992e5a9767266c8730dc917869c82735f098b`.
ACME 0.97 produced exact loaded interval `[$0801,$0DB4)`. It moves the
256 B art to `[$0C40,$0D40)` and the existing 116 B suffix to
`[$0D40,$0DB4)`. The probe retains incumbent storage addresses, including
the original capture and parameter homes. A compiler trial still needs
to close storage, code and placement together.

Serial PAL VICE 3.10 replay matched the separate 28-update win and
seven-update left/opposite-direction/held-fire expectations. Those
cases checked player state, published coordinates, the ninth X bit,
sprite selectors, token and SID writes, and the device-effect order.
The stock and latch-444 runs matched 122 timed captures, nine initializer
stores, 2,164 ordered application effects including all 45 row stores,
and eight groups of four accepted waits with input sampled in the fourth
frame. Frame 160 was the sole physical miss: one traced stock KERNAL
IRQ covered the entire line-251 read window with the same poll active
before and after.

| Replay | 1,525 B incumbent trace SHA-256 | 1,461 B captured-byte probe trace SHA-256 |
|---|---|---|
| Stock | `0a50da6efd5b3de71d901dfd377e7a091ae135defe8ab44395ce8f41b0c9e2bb` | `46b517eabbaf88bc35fc53a315efe367e096b36b53a8ec0e5ce3091b61d49649` |
| Latch 444 | `aab6276bec7356c82604112193827f3b6a2512d05bb9d339f10759ebc2a3ff14` | `37704e16ca9863e6e5fa8b66ecd1c61303094fd6399e641de08be1b2d0075845` |

**VICE-verified / hardware-unverified** for the measured probe. Whole
program timing remains unknown. Evidence authority: Spec 4.0, qualified
expert 2.0.4 / `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, PAL
6510/6569/6581 and stock KERNAL 901227-03.

## Independent challenge

The challenger recommended the 181 B form because it is the smallest
measured slice to make a complete-file gain while retaining the
original capture, call, and fire value. Only two bytes of extra
placed code fit at `$0C40`. A necessary state repair or branch widening
can remove the gain.

The call must stay before movement. At column 11 and feet row 17, a
fresh fire press and a left move launch a jump: support was true before
moving onto column 10. Testing it after movement would turn the jump
into a fall. An effectful callee can also mutate the original source
binding. Reading the original caller-owned snapshot avoids that
substitution, provided its actual certified home survives the call.
The existing scalar ABI supplies the returned byte in A, but the
comparison-tail scheduler and branch-only Boolean-call selection do
not cover this consumer. The final proof must check the saved sample,
the exact capture and call, canonical Boolean delivery, both placed
continuations, and any observable transient machine state.

The challenge did not find a need for a new ABI, allocator or global
dataflow pass. If the bounded window cannot close through existing
lowering, storage and placement, stop before a wider redesign.
