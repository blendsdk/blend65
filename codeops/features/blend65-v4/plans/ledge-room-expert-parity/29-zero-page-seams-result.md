# Zero-page seams (S3a)

The unchanged public Ledge Room `size` build stays **1,280 B**, SHA
`03457ecb…`. The independently qualified expert PRG is **1,106 B**. DEF-21
remains open at **174 B**. S3a changes no committed artifact. It makes size
rewrites accept a module byte declared in a source `zeropage` block when that is
provably as safe as plain RAM. #249 stays open (AR-23).

## What changed

Size rewrites and their final observers previously admitted only module bytes
in plain RAM (absolute operands, `$0400–$CFFF`). A program that moved its hot
bytes into a `zeropage` block therefore lost every one of those rewrites and
built larger than the plain program (#249). S3a adds one shared predicate and
widens startup authentication plus four consumers (AR-17).

| Seam | Owner | Change |
|---|---|---|
| Plain-byte predicate | `machine/plain-module-bytes.ts` | A private, unexported scalar `byte` that the video chip does not fetch, either unplaced or in a `zeropage` block, whatever placement constraint the block's byte carries. A byte whose address lies in zero page qualifies only if the program never takes its address and no constant-address raw read or write (all `width` bytes, functions and module initializers) reaches it. A `zeropage` byte whose address is still unknown fails closed. The set is necessary, not sufficient: a rewrite also relies on the absence of asynchronous writers and on the raw-access observer for addresses known only at run time. |
| Startup authentication | `size-observer-c64-effects.ts` | A startup initializer store may target the lent zero-page window (`$02–$8F` on the C64 profile) when no later startup instruction's access envelope touches that byte. Startup captures every borrowed byte first. Loads and bytes outside the window stay refused. |
| Unit updates | `byte-unit-updates.ts`, `size-byte-unit-updates.ts` | Scope comes from the predicate; the matcher accepts zero-page operands; an owner may reside in the lent zero page. The fold reuses the store's mode, so a zero-page byte becomes `INC zp`/`DEC zp`. |
| Call-first comparisons | `call-first-comparisons.ts` | The byte load may be zero page; the rewritten `CMP`/`SBC` keeps the load's mode. |
| Direct sprite publication | `actor-publication-shape.ts`, `lower-actor-publication.ts`, `size-observer-actor-publication.ts` | Inputs come from the predicate. The recipe reads a `zeropage` input in zero-page mode. The observer checks each layout's input at the home that layout placed it in. |
| Saved-input guards | `size-observer-input-guards.ts` | The column may sit in the lent zero page when it is plain at its placed address. |

Lowering receives the program in which `zeropage` bytes already have their
addresses (`reserveZeroPageGlobals`). The candidate-chain mirrors previously read
the checked program, where an automatic `zeropage` byte has no address. They now
read `base.pipeline.program`, the same program lowering saw. The observers pass
the final layout's homes (`placedGlobals`), so the alias check uses the address
each layout actually chose.

## Measurements

| Build | Size | Note |
|---|---:|---|
| 8 examples × 4 modes vs `40dd351a` | identical | 32/32 PRG/D64 byte-identical; no example declares `zeropage` |
| Room, four hot bytes in `zeropage` (V3), committed compiler | 2,395 B | every size recipe refused at startup authentication |
| V3 with S3a | 1,537 B | `…:comparison-tail-return:held-raw-rows` |
| V3 with S3a and a temporary held-rows/saved-guard fallback (not committed) | 1,397 B | saved-input guards 1,471 → publication 1,407 → unit updates 1,395 (payload + 2) |
| Plain Room | 1,280 B | public winner |

Without that fallback, no real build reaches the publication, saved-input or
unit-update seams for a `zeropage` program. The held-rows and saved-guard
stages adopt a successor only through a sprite-suffix placement, and V3 has no
room for the suffix (`suffixSpriteReservation`). The fallback is a
selection-policy change (AR-14) and was not approved. Beyond it, about 30
frame and observer matchers across about 25 files still accept only absolute
operands. One example is frame-sample delivery's `LDA feet`. The S3a tests
therefore drive these seams by closing a candidate directly, past the
selection gates.

A constant raw access into zero page refuses the whole size chain at the
raw-access observer. The check is "Raw access needs a device, bank, stack or
hardware-publication proof". A V3 variant with `poke($06, 0)`, a byte no
variable uses, built only the 2,393 B canonical program. The predicate's
alias check is therefore defense in depth today. It becomes the active proof
once that observer admits zero-page raw access.

## Verification

| Check | Result |
|---|---|
| Predicate tests | 10, including fail-closed unknown address, placed address, the same answer before and after reservation for a region- or address-constrained byte, poke/peek/word-width/initializer aliases, address taken, and RAM above `$FF` left to the raw proofs |
| Consumer tests | 7, with bytes and cycles: `INC zp`/`DEC zp` (2 B, 5 cycles) and their alias refusal; `CMP zp` and `CLC; SBC zp` (2 B, 3 cycles) after the call, and the alias refusal; publication `LDA zp` per input mode and `ADC zp` for a zero-page frame |
| Observer, startup and chain tests | 14: startup store accepted, later access/load/outside-window refused; publication and saved-input accept a lent home, refuse an aliased or out-of-window home, check each layout's own placement; a run-time-address poke refuses the candidate ("Raw address has no proved ordinary-RAM envelope"); publication and unit-update candidates close from a `zeropage` Room |
| Mutation checks | 26/26 caught, each by its intended test |
| Existing zero-page VICE case | `test/rd05/multi-helper-dead-restore-vice.spec.test.ts` builds all six controls byte-identically with and without S3a, so it is not a witness for this change |
| Not exercised | the four `size-frame-delivery.ts` mirror swaps; zero-page programs stop at frame-sample delivery before them |
| Host gate (`yarn test`) | 7/7 workspace tasks (compiler 302 files, 4,844 tests); root 368 files, 6,827 tests |
| After the RV-002 fix | rebuilt; 32/32 example rows still identical; the 3 new package files (31 tests) and the 13 non-VICE root files that declare `zeropage` (267 tests) pass |
| Serial VICE | `test/rd06/zero-page-room-vice.impl.test.ts`: builds the Room with its four hot bytes in `zeropage` for `size`, confirms from the labels that they live in zero page and that a direct recipe was selected, then plays the player-guard journey (29 updates, token pickup, jumps, falls) on PAL `x64sc`. It passes, and fails when the startup seam alone is reverted. VICE-verified / hardware-unverified |

The S3a witness, `zero-page-globals-size.spec.test.ts`, is parked
byte-identically in this directory as
[`zero-page-globals-size.spec.test.ts.txt`](zero-page-globals-size.spec.test.ts.txt)
(SHA `5492bb3b…`). It is still RED at 1,537 B against the plain 1,280 B, so it
stays out of `test/` until #249 closes.

## Open for S3b

The SFA audit lists these as S3b prerequisites, not S3a defects:

- The recipes and publication authentication pick zero-page mode from the
  source `zeropage` flag. A promotion link must authenticate its own mode
  changes and recompute sizes, layout and costs.
- Unit-update residency relies on eligibility proved at the reserved address.
  A promoted byte must be proved again at its final address, through the
  predicate's `placedAt`. The predicate prefers a fixed `placement.at` over
  `placedAt`, so promotion must never move a byte with a fixed address.
- Startup captures and restores borrowed bytes from the source-flag inventory
  (`layout/startup.ts`). Promotion must keep or regenerate that exact set and
  reclose the storage reservations.
- Startup initializer stores into zero-page bytes stay `STA abs` (3 B, 4
  cycles) where `STA zp` (2 B, 3 cycles) suffices: #251.

## Reviews

| Reviewer | Verdict | Findings and disposition |
|---|---|---|
| Correctness | block | RV-001 (major): no VICE case ran the changed zero-page output. Fixed with `test/rd06/zero-page-room-vice.impl.test.ts` (below). RV-002 (minor): reservation erases a `zeropage` byte's `region`, so the checked and reserved programs could disagree. Fixed: a region no longer affects eligibility (the address and aliases decide), with a regression test. RV-003 (minor): the predicate's contract overstated what it proves alone. Fixed: it now states it is necessary, not sufficient. |
| SFA/ABI | no S3a findings | SFA/helper overlap, address and raw aliases, indexed/indirect access, call-first and startup lifetimes are closed by the composed pipeline. A run-time-address alias witness was added. S3b prerequisites are listed above. |
| Target platform | no findings | `$02–$8F` is unused by the stock KERNAL IRQ and returning NMI while the program runs; KERNAL workspace starts at `$90`. `$02` is free and not captured; `$03–$8F` are captured before initialization and restored at exit. Any constant zero-page raw access refuses the size chain. |
| Machine code | verified partial | No selection defect. MC-001: the 3-byte initializer stores are filed as #251. MC-002: `DEC zp`, `SBC zp`, `ADC zp` and cycle costs are now pinned. |
