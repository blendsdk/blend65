# Private `floorAt` call (AR-19)

The 1,247 B public `size` build at `5e8a9a15` passes two zero-page globals
through two static parameter homes at both calls to `floorAt`. The approved
specialization reads those same globals in the private helper. The source,
return convention, calls and branch conditions remain the same.

## Measured spike

The incumbent assembly reproduced SHA-256 `5aba119d58c3…` with ACME 0.97.
Replacing `floorAt`'s `LDA $02` and `CMP $03` with `LDA playerColumn` and
`CMP feet` (both zero page), then removing the four argument instructions
at each call site, assembled to **1,231 complete PRG bytes** (`455a4cb27c24…`).
All 16 bytes survived layout: the changed caller is after the unchanged
sprite sheet at `$0A80`, with zero fill. Each call saves 12 nominal cycles
before branch-page effects. The helper is still 19 B; stack, capture and
reserved zero page are unchanged in the spike. The spike is an assembly and
cost witness; the compiler's public build and runtime are separate gates.

## Admission and verification

- [x] Independently author the public size/resource witness before
  implementation. RED on the incumbent only at `1247 < 1247`.
- [x] Rebuild the private call only when the source and selected machine
  agree on one ordinary private leaf, mainline entry, two byte parameters,
  a complete direct-call census and the same two ordinary resident byte
  arguments at every call. Refuse any additional parameter access,
  intervening work, or an entry that can see the old incoming A/N/Z.
- [x] Keep the obsolete reservations and startup captures; mark the two
  parameter homes `notMaterialized`. Prove the existing frame, register and
  resident obligations after the rewrite and final layout.
- [x] Reclose placement and verify strictly lower complete cost alongside the
  unchanged incumbent. Exercise refusal controls and mutations; verify the
  public witness GREEN, resource and branch costs, independent ACME
  equality, 32 example/mode rows and affected serial VICE journeys.
- [x] Independent correctness, ABI, platform and machine-code reviews.
  Update only the authorized selectors and add one cost-fixture entrant;
  record the [result](34-private-floor-call-result.md) and update the feature roadmap.

Authority: AR-10, AR-11, AR-13, AR-14, AR-19; Spec 4.0; active expert 2.0.4,
content `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `sfa-and-abi#call-graph-roots-and-escape`,
`il-and-optimization#calls-helpers-and-clobbers` and CPU facts (`MOS-PGM-1976`).
Selected context: NMOS 6510, PAL `c64-pal-prg-kernal-6581`, ACME 0.97, VICE 3.10.
