# S4 hand probes: local forms, fallthrough and actor publication

> **Status**: Probed and spiked; S4a is the `floorAt` comparison, the token
> constant and the fallthrough (1,289 B expected). The publication forms need
> oracle authority.
> **Baseline**: public `size` 1,297 B, SHA-256
> `cdf5c1196b7776b1c3b5a9fc654c69c15075021b42e46ee8b4dd9855efaf3011`.

Each probe edits the exact S2 listing, packs the bodies with the compiler's
remainder rule (`main` first, then the subset that leaves the least fill
before the 64 B-aligned sheet) and is assembled by ACME 0.97. The packer and
a label-derived sprite block both reproduce S2 byte for byte as controls.

## S4a: local forms and `main` falling into `finishRoom`

| Form | Site | Bytes |
|---|---|---:|
| `main` falls into the non-returning `finishRoom`; the halt label stays | `main` | −3 |
| Raster poll holds `#$FB` in A and compares `$D012` against it, one read per iteration as before | `main` | −2 |
| The column is still in A: `CMP #$10; BCS` replaces `LDA #$0F; CMP column; BCC` | `floorAt` | −2 |
| One `LDX #1` serves the `hasToken` and `notePlaying` stores; X is dead | `playFrame` | −2 |
| A still holds the solid character after the first row loop | `drawRoom` | −2 |
| `JMP` becomes `BCC` (C=0 and A < `$1D` before `ADC #1`) | `movePlayer` | −1 |
| `JMP` becomes `BEQ` (Z=1 from the not-taken `BNE`; `STA` keeps flags) | `moveEnemy` | −1 |

Code falls by 13 B and the fill from 1 B to 0 (sheet `$0B80`): **1,283 B**,
SHA-256 prefix `d84666a37a10c856`. A third `JMP` in `drawRoom` could become
`BNE` only with a range fact for the Color RAM pointer (`$D8–$DB`); it is
not included.

Serial VICE 3.10 against S2: fixed win replay passes (largest raster span 9
lines, S2 10); all nine globals identical at the 28 frame entries and the
win; visible screen and Color RAM identical; ordered device, capture and
screen effects identical (2,621 events each); stock and retained latch-444
NMI identical. Two harness notes: a store immediately before an execution
checkpoint may be delivered after the stop, so the halt marker is taken one
instruction later; borrowed zero page bytes are compared exactly at their
startup capture and as plain storage afterwards (AR-13), because the
`floorAt` form skips a reload of the column's parameter home.

The frozen `ledge-room-vice` specification reads the border from the
register at the halt label, which the fallthrough keeps, and finds the
counted raster wait by its label, which the poll form keeps.

### Observed in the compiler

An env-gated spike applied each form as a late machine edit after the
call-first comparisons, in lowering and mirrored in the frame-delivery
service, and read the candidate's rejection reason:

| Form | Bytes | Result |
|---|---:|---|
| `floorAt` comparison | −2 | Passes every observer: 1,294 B |
| Token constant in X | −2 | Passes every observer: 1,294 B; both together 1,292 B |
| `main` falls into `finishRoom` | −3 | "A caller can observe the machine state changed by direct sprite publication": the caller-state walk refuses any edge into another body (`machine/byte-update-continuations.ts:97–104`) |
| `JMP` → `BCC` in `movePlayer` | −1 | "Saved-input guard changes its saved sample, bound, update or branch" |
| `JMP` → `BEQ` in `moveEnemy` | −1 | "Saved-input guard leaves an observable register or status change" |
| Raster poll | −2 | "Raster wait has unproved final poll branches" |
| Drawing reload | −2 | "Held row has no exact X and tile setup" |

On top of the two free forms, the fallthrough reaches 1,289 B and the two
jumps 1,290 B; the raster and drawing forms change nothing after placement.
S4a therefore takes the two free forms plus one acceptance, the fallthrough:
the caller-state walk follows a continuation into a body that cannot return.
The jumps, raster poll and drawing reload each need their own observer
acceptance and are recorded on #248.

## Actor publication (MC-002)

| Form | Bytes |
|---|---:|
| Read `enemyColumn` where `enemyX` is used instead of spilling it to a private home | −6 |
| Read `playerColumn` where `playerX` is used instead of holding it in X | −1 |
| Form the second sprite pointer as the first plus 2 (byte addition wraps), reading `animationFrame` once | −5 |

`publishActors` falls from 90 to 78 B; with the fallthrough the probe is
**1,281 B** (SHA-256 prefix `6b4e25eddef9de33`) and passes the same VICE
checks. Every device access keeps its order and count; only plain reads move
or are skipped (AR-13).

`test/rd06/actor-publication-wrap-vice.impl.test.ts` pins the current form
beyond its winner selector: the 90 B body and exact pointer tail (lines
60–84), `enemyColumn` read before the first VIC store (127–128), and a
modeled writer of `animationFrame` between the pointer stores that the
second pointer must observe (132–139). The program has no such writer, so
AR-13 allows the reuse, but AR-10 authorizes only selector edits there. The
publication forms therefore need exact oracle-edit authority.

## Combined estimates

| Levers | Complete PRG |
|---|---:|
| S4a | 1,283 B |
| S4a and publication | 1,272 B |
| S3 alone ([spike](25-zero-page-spike.md)) | 1,264 B |
| S3, S4a and publication | about 1,239 B |
