# Split callable frame proof: review and evidence

## Candidate findings

| Finding | Disposition and discriminating check |
|---|---|
| An emitted handler or address-taken body may never execute. A nonreturning call may also cut off a later caller edge. | Start the final observer from executable roots. Masked versus active, retained versus reached, and dead-suffix host controls check the exact homes without executing rejected programs. |
| Stack-budget joins can combine one handler with another path’s IRQ mask. Installation alternatives can also share a source span. | Leave stack budgeting as it was. Reuse the ordered vector walk with exact operation identities, separate vector/mask alternatives, and the actual predecessor link. Tests distinguish a dormant IRQ, a real chained IRQ, a conditional install and a mixed IRQ/NMI route. |
| A raw write to the final parameter home changes a fact used for branch selection. Whole-body CFG union can then join a dirty prefix to an unrelated clean branch. | Update known bytes at their selected parameter home. A full literal write establishes an unknown scalar; a partial write needs known untouched bytes. Captured values survive. Carry byte facts beside guard facts through the ordered walk; only diagnostics are merged. |
| An indirect call can select one target arm from a finite superset. | Track its evaluated function address through the actual merge edge. Use it only within the prior closed set when observing execution. The false and true choices exercise different variants. |
| An indexed aggregate copy can lose its source byte facts; an unknown merge arm, signed conversion or negative unchecked ordinal can narrow the checked bytes incorrectly. | Retain copies through a typed store, preserve an unknown arm in bounds, and apply signed ordinal offsets inside the same root. Use any actual evaluated ordinal from the same path. A selected definite store restores just the written fields. A proved failing bounds check has no successor; unchecked accesses do not take that exit. |
| A note can point at a later write or name more bytes than were written. | Record contributing write origins on the ordered path. A high-byte-only store names that byte; a later covering write does not appear on the earlier call. |

Two immutable public oracles retain their original SHA-256 values in the
[execution plan](99-execution-plan.md). The implementation tests are separate:
`test/rd04/variant-callable-reachability.impl.test.ts` and
`test/rd04/variant-callable-correlation.impl.test.ts`.

The direct expression `hooks[byte(NEG)]`, with `const NEG: sbyte = -1` and a
256-element array, was refused by machine lowering before final validation
(`COMPILER_LOWERING`, “Aggregate index constant is outside the address domain”).
This is a distinct constant-index lowering refusal. The final-proof control
passes the same exact signed value as an actual argument and checks element
255 after the conversion. It does not claim that the direct constant form builds.

## Accepted output

The baseline compiler was rebuilt from `411f7bc6` in an isolated directory.
Twelve accepted artifact pairs matched byte for byte, including the complete
PRG, assembly, labels, memory, cost and debug reports:

| PAL/6581 cooperative PRG | `none` | `balanced`, `speed`, `size` (each) |
|---|---:|---:|
| Host disjoint control | 815 B | 821 B |
| Runtime disjoint control | 824 B | 830 B |
| Disjoint control with typed restoration | 835 B | 841 B |

The PAL/6581 VICE 3.10 control is the 824-byte image, SHA-256
`5ce522c95c15e22fc8d02bdb30cc42d7269b7027f0fa3b15513eaad2d8a651ef`.
Its main callable uses `$0B6E–$0B6F`; its IRQ callable uses `$0B70–$0B71`.
The generated chain jumps through the saved CINV word at `$0B6A`. The bounded
generated-program-and-IRQ peak is 11 stack bytes. All six monitor cells are
outside the artifact’s occupied CPU intervals.

At `startup.restore`, VICE observed foreground result 37, IRQ result 11,
`$C100–$C101` cleared, and the original CINV restored. This endpoint precedes
the startup return tail. It establishes neither each store’s count nor a
completed BASIC return for that fixture. `VICE-verified / hardware-unverified`.

The sample has no resource or instruction delta. This comparison does not
requalify the IRQ firmware paths, prove a timing bound, or establish new
expert-assembly parity. The active frozen authority is `2.0.4`,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, SFA *Final Storage Closure* and
*Interrupt-route completion gate*, with `MOS-PGM-1976` and `CBM-C64-KERNAL-03`.
