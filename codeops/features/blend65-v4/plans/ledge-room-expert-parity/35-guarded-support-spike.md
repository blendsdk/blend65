# Guarded `supported`: measured store-order decision

The public incumbent is **1,231 B** (`88c727f4`). All three ACME 0.97
probes read `supported` only when the saved joystick sample has fresh fire
and `jumpSteps` is zero. They read support before any horizontal movement,
so both left-edge cases use the column they started on. Each probe retains
the second, gravity call after horizontal movement.

| Complete PRG | Change | Store order | SHA-256 prefix |
|---|---:|---|---|
| 1,219 B | −12 B | Apply the jump before horizontal movement | `fe44470d9107…` |
| 1,225 B | −6 B | Retain fire and launch in Y through movement, then apply the jump | `dee8acf620e3…` |
| 1,225 B | −6 B | Retain launch in X through movement, then apply the jump | `5807290cee8e…` |

These are complete hand-assembled images with the same sprite slot and
zero fill. They are pricing evidence, not compiler or runtime results.

The approved guarded-evaluation design moves and may skip a **read-only
test**. The first probe also moves the persistent `jumpSteps = 4` write
across the possible `playerColumn` write. The independent challenge
confirmed that this is a material extension under AR-5 and AR-14, even
if it can be proved equivalent for the Room. AR-20 approves the exact
debug assertion about `supported`; it does not cover that store move.

**Recommendation:** approve the first probe's bounded early store when
both crossed paths are proved free of any intervening read, alias, raw
access, ordered effect or interrupt observer of the affected bytes. It
saves six more complete bytes and avoids holding a second decision across
motion. If source store order is retained, the held-Y probe has the same
size as the held-X probe without touching another register. It still
needs a proof through the actual motion paths and the final Y store.

Discriminating behavior checks, derived from `room.blend`:

- Fresh fire at feet 17: column 11 → 10 **jumps**; 10 → 11 **does not**.
- Held fire sets `previousFire` without launching. An active jump also
  bypasses the support computation.
- Refuse when either moved read sees a writer; when a skipped operation
  can trap, not terminate or produce an effect; or when any observer can
  see the proposed store reordering. The checked `floorAt` body is a
  finite, non-trapping leaf with branches, so its proof is narrower than
  a general pure-call elision rule.

Context: PAL `c64-pal-prg-kernal-6581`, NMOS 6510, Spec 4.0, ACME 0.97,
expert 2.0.4 `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`. No exact-artifact
VICE or hardware claim from the spike.

## Separate initializer width probe (#251)

Four `STA abs` initializer stores become four `STA zp`, saving four
instructions' operand bytes and four nominal cycles after the captures.
In the existing partition, those bytes turn into four bytes of sprite
alignment fill: the complete PRG stays **1,231 B** (`9c2a027eb746…`).
The existing subset-placement rule has a zero-fill alternative with the
4 B `finishRoom` body before the sheet. That hand probe assembles to
**1,227 B** (`db50cb175e4c…`), with the sheet still at `$0A80`.

The current startup observers require exact instruction equality and do
not yet admit the narrower tail. This separate lever needs a proof of
identical pre-initializer execution and capture sites, identical stores
in order and value, and matched stock and retained-NMI entry replay on
the selected artifact. The probe does not establish those runtime facts.

Repriced on the compiled 1,219 B guarded-support artifact: 1,219 B with
the old partition and **1,215 B** (`686954a4d772…`) with `finishRoom`
before the sheet. The same four bytes survive complete-PRG layout.
