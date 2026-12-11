# Reuse the drawing tile with one equal-fill layout trial (#247 / #248)

**Approved scope:** AR-26. Unchanged public Ledge Room `size` at `f832b8dc`
is 1,211 B. The [paired ACME probes](22-size-levers-design.md#after-the-paired-column-updates-105-b)
save two bytes from one repeated `LDA` in `drawRoom`. Only the later 1,209 B
layout has no taken-branch page penalties. In stock PAL VICE the later
probe matches all 2,071 ordered stores from `SYS` through drawing and
returns two elapsed clocks earlier. Whole-game qualification is separate.

## Exact construction

1. Reuse `counterByteWrites` and the existing held-row facts. Admit exactly
   two non-empty held rows in one function when the first row's exit is
   the second row's setup and both store the same immediate tile. Drop
   the second load in real lowering after the existing frame and held-row
   rewrites, before storage projection and attestation. Reconstruct the same symbolic edit when
   validating the entrant. No other symbolic instruction changes.
2. Authenticate the final program in `validateHeldRawRows`. Require the
   first setup and both indexed stores, increments, comparisons, back
   edges and exit shapes to match the existing observer. Follow the
   reachable incoming edges backwards from the second setup. The only
   allowed origin is the first row body's authenticated `BNE` fallthrough,
   through instruction-free unconditional transfers. Reject side entry
   into either the second setup or that chain, including a direct
   function entry. Require exactly one `LDX` with the source initial
   ordinal in the second setup and no other instruction; unconditional empty transfers
   reach its first store. The store uses A/X; `INX` redefines N/Z before
   any flag consumer. Keep the existing discarded reads and effective
   writes with exact ranges, order and values. This is the ordinary
   register reuse an expert expects from a C or Rust compiler.
3. Keep the existing earliest minimum-fill reservation. Only for the new
   recipe, derive **one** later candidate: try the next aligned slot at
   exactly the same fill. A bounded subset search keyed by the required
   byte total keeps one ordered subset per reachable total and never
   explores above that total. Derive the reservations from the semantically
   closed ordinary layout, without treating it or a suffix layout as an
   entrant. Neither provisional result can suppress the equal-fill trial.
   No held-tile output can rank without the placed page proof.
   The later trial is derived from the earliest reservation's metadata
   even when the earliest closure fails the page proof. Its distinct
   recipe ID includes `later-equal-fill`; keep the early refusal and
   incumbents under their own IDs. Check the full sheet extent before
   searching. Derive the address and body identities entirely from the
   closed layout and alignment facts. Reuse
   `tryBodySpriteCandidate`, full storage closure and all final observers.
   Check the linked sheet address, fill and exact physical body membership
   and order on both sides. A successful first-fit closure alone does not
   establish that it realized the requested split. Keep the existing
   pre-narrowing guarded-support startup anchor and profile when
   validating startup. The 1,211 B artifact is the size comparator,
   not a replacement startup anchor.
   The proof requires the placed candidate's relative taken edges to
   stay on-page, comparing the PC after the operand with the target.
   Refuse a long branch, unresolved address or new overflow. Count only
   complete loaded bytes through existing ranking; if neither proved
   placement strictly beats the incumbent, retain it. Propagate terminal
   compiler or host failures through the existing result contract. Do not retry more
   slots or add a new cost policy to any existing recipe. The current-rule
   layout is a negative control.

## Execution and acceptance

- [x] Implementation-blind immutable public witness
  `test/rd06/held-drawing-tile-size.spec.test.ts`: valid complete PRG
  strictly below 1,211 B, RED only at `1211 < 1211` before production
  changes (`b0c7369d…`). Run the same oracle GREEN after implementation.
- [x] Exact symbolic and final row proof; controls for another tile,
  side entry, intervening clobber and wrong flag or access shape.
- [x] Existing layout unchanged for all earlier recipes. One later
  equal-fill closure at most. An active implementation control must
  distinguish the early page-penalty refusal from later qualification,
  and show that a missing or unproved later choice leaves the incumbent
  eligible. Reject any differently priced or unproved later candidate.
- [x] Build/typecheck, directed row and layout controls, the new public
  specification, independent ACME equality and other example/mode byte
  comparison. Run frozen ST-10 unchanged in isolation.
- [x] Exact hash in serial stock and retained-NMI entry replay and
  ordered drawing/playback before editing old oracles. Compare ordered screen writes and
  both row ends; repeat calibrated AR-7 with both enemy directions,
  airborne cases and the near-line-251 IRQ. Exact final cadence task
  remains open while the size ceiling fails. Record the loaded hash for
  disposable exact-artifact replays and separate results for named rebuilt
  public journeys; never count a skipped or inactive case.
- [x] After exact ACME, serial replay and independent review, apply the
  exact AR-10 winner edits and keep the separate 1,211 B feasibility
  assertion. Run cost reversal, both frame-evidence files, actor-wrap and
  the affected rebuilt VICE journeys, including ordered screen fill.
  Commit locally.

See the [verified result](44-held-drawing-tile-result.md).

Context: [parity plan](99-execution-plan.md), [AR register](00-ambiguity-register.md),
[prior result](42-guarded-column-updates-result.md). Active expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, Spec 4.0, PAL NMOS 6510, stock
KERNAL 901227-03 and ACME 0.97.
