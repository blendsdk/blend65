# Current state: Ledge Room parity batch

## Existing implementation

The [linked result](../ledge-room-expert-parity/48-private-frame-win-result.md)
owns the exact comparator costs, digest and residual. The larger probe
numbers in the [prior control design](../ledge-room-expert-parity/47-frame-win-control-design.md)
and [size levers](../ledge-room-expert-parity/22-size-levers-design.md) are
from older images; they only identify experiments.

| Boundary | Current owner and constraint |
|---|---|
| Source-state and effects | [`room.blend`](../../../../../examples/ledge-room/src/room.blend#L124-L227): pre-move support, moved-column gravity, then enemy collision/reset, SID/token, publication and win. Drawing and initialization precede the frame loop. |
| Branch and continuation proofs | [`size-observer-input-guards.ts`](../../../../../packages/compiler/src/services/size-observer-input-guards.ts#L437-L550) checks the selected in-place `INC` and saved fire. [`size-private-frame-win.ts`](../../../../../packages/compiler/src/services/size-private-frame-win.ts#L81-L197) checks the sole carry consumer and exact return/reversal edges. [`size-private-floor-carry.ts`](../../../../../packages/compiler/src/services/size-private-floor-carry.ts#L28-L106) independently checks the two floor consumers. |
| Storage and debug | [`call-register-retention.ts`](../../../../../packages/compiler/src/machine/call-register-retention.ts#L266-L287) handles caller-owned homes, not persistent module registers. [`evidence-records.ts`](../../../../../packages/compiler/src/services/evidence-records.ts#L574-L604) publishes placed globals as direct memory. `notMaterialized` does not preserve an inspectable source value. |
| Placement and candidate cost | [`size-frame-delivery.ts`](../../../../../packages/compiler/src/services/size-frame-delivery.ts#L738-L767) offers the frame recipe after the placed floor winner. [`size-held-drawing-tile.ts`](../../../../../packages/compiler/src/services/size-held-drawing-tile.ts#L79-L124) uses exact realized split, price and branch checks. [`c64-layout.ts`](../../../../../packages/compiler/src/layout/c64-layout.ts#L444-L501) handles marked terminal continuation adjacency. |
| Startup and timing | [`lower-data.ts`](../../../../../packages/compiler/src/machine/lower-data.ts#L28-L81) already reuses equal constants in order. [`size-observer-c64-effects.ts`](../../../../../packages/compiler/src/services/size-observer-c64-effects.ts#L36-L174) authenticates the previous four narrower stores. Its [poll proof](../../../../../packages/compiler/src/services/size-observer-c64-effects.ts#L272-L302) requires the existing linked `LDA`/immediate-`CMP` shape. |
| Drawing and actor publication | [`size-observer-screen-fill.ts`](../../../../../packages/compiler/src/services/size-observer-screen-fill.ts#L500-L550) observes held row setup and exit. [`lower-actor-publication.ts`](../../../../../packages/compiler/src/machine/lower-actor-publication.ts#L244-L312) and [`size-observer-actor-publication.ts`](../../../../../packages/compiler/src/services/size-observer-actor-publication.ts#L100-L174) own coordinate and pointer effects. |
| Public tests | [Actor-width replay](../../../../../test/rd06/actor-publication-vice.spec.test.ts#L176-L225) mutates direct homes on the selected image, including out-of-range bytes. [Actor wrap](../../../../../test/rd06/actor-publication-wrap-vice.impl.test.ts#L60-L132) pins the pointer tail and writes `animationFrame`. [Held-tile placement](../../../../../test/rd06/held-drawing-tile-placement.impl.test.ts#L64-L76) independently checks both trials as well as a positive winner ID. |

## File-size verdicts

The measurement phase changes no existing compiler source or test files.
The table identifies inspection paths, not permission to edit them.
At the production decision, assess the exact existing files proposed for
change using `assess-file-size` in planning mode. Record relevant verdicts
in the approved packet before putting any production edit in scope.

## Dependencies and risks

Use the existing public CLI, ACME 0.97 and pinned PAL 6581 VICE 3.10.
The alignments, independent behavior cases and debug observations are
coupled to the complete image. The [measurement matrix](03-01-measurement.md)
prices those dependencies; it must not carry a saving or proof from a
different linked image into the chosen combination.
