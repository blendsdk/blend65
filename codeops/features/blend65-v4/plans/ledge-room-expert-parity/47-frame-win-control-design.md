# Ledge Room control-flow design

> **Status:** Design evidence complete. AR-30 approves one `size` trial and
> the exact post-qualification oracle edit. See the [linked result](48-private-frame-win-result.md).
> **Baseline:** `2d213606`, verified public `size` 1,203 B. The [1,209 B
> held-tile comparison](44-held-drawing-tile-result.md) remains separately feasible.

## Measured result

Rebuilt the byte-identical public baseline from an unchanged source and manifest
in a disposable project. Strict ACME assembly of the unedited listing reproduced
its [pinned hash](46-private-floor-carry-result.md). The following hand probes
change the emitted listing only. The fixed split keeps the incumbent's body
partition; the derived split applies the existing earliest minimum-fill rule to
the new body lengths. Both include the load header, BASIC stub, sprite sheet and
fill. Page crossings come from the assembled bytes, using the PC after the
branch operand.

| Probe                                                                            | Code saved | Fixed split: PRG / crossings | Derived split: PRG / crossings |
| -------------------------------------------------------------------------------- | ---------: | ---------------------------: | -----------------------------: |
| Terminal fallthrough                                                             |        3 B |          Art overlaps by 1 B |                    1,200 B / 1 |
| Hold line 251 in A across both raster polls                                      |        2 B |                  1,203 B / 0 |                    1,201 B / 2 |
| Player right-update jump to `BCC`                                                |        1 B |                  1,203 B / 0 |                    1,203 B / 1 |
| Load player column once in X for both direction checks                           |        2 B |                  1,203 B / 0 |                    1,201 B / 1 |
| Keep the canonical frame result in A with `CMP; LDA #0; ROL`                     |        1 B |                  1,202 B / 0 |                    1,202 B / 1 |
| Enemy right-reversal jump to `BEQ`                                               |        1 B |                  1,202 B / 0 |                    1,202 B / 0 |
| Terminal fallthrough and hold sprite enable in X                                 |        5 B |                  1,199 B / 0 |                    1,198 B / 1 |
| Terminal fallthrough, raster polling and enemy reversal                          |        6 B |                  1,198 B / 0 |                    1,197 B / 1 |
| Private frame win result in carry                                                |        6 B |                  1,197 B / 0 |                    1,197 B / 3 |
| **Private frame win result and enemy reversal**                                  |    **7 B** |              **1,196 B / 0** |                **1,196 B / 0** |
| Terminal fallthrough, held enable and a carry result with an explicit false exit |       10 B |                  1,194 B / 0 |                    1,193 B / 3 |

The recommended pair is the only priced 7 B reduction that satisfies the
existing placement rule and adds no taken-page penalty. The frame-only form
is one byte larger at the incumbent split, but the current rule picks `$0A80`
with three page crossings. Keeping that split at `$0B00` for the frame-only
form would require separate placement authority. The isolated enemy form is a
valid 1 B hand reduction; it leaves the 6 B frame result saving unused.
The 1,194 B fixed-split form also needs a different placement decision,
physical terminal adjacency and a live X value across initial publication.
The raster form changes the polling interval from 9 to 7 nominal clocks and
fails the current poll shape check. The prior
[player `BCC` proof refusal](40-right-update-branch-plan.md) also remains open.

The **1,196 B** hand probe is
`760be70562c7d3ffc12366dc5671e7e3a107cf63c27aa2d31bfc1f4c1d994397`:
926 B code, 2 B header, 12 B BASIC, 256 B sprite art and zero fill. The
derived `$0B00` split retains `main`, `drawRoom`, `movePlayer` and `publishActors`
before the sheet; all 34 relative branches stay on page. The 10 B reserved
zero page, 6 B peak generated stack and zero scratch are unchanged. This
hand image holds the incumbent's absolute RAM homes fixed; the loaded extent
shrinks by 7 B while the highest reserved address stays the same. Production
reclosure can place those homes differently. Its hash, debugger locations
and full resident RAM cost must come from the public build. The probe leaves
**90 B** to the frozen 1,106 B ceiling.

## Proposed single trial

1. Match the private frame's post-publication Boolean tail and its sole direct
   consumer, `main`'s conditional branch immediately after `JSR`. Use
   [`directCallSites`](../../../../../packages/compiler/src/machine/call-site-facts.ts#L109)
   including startup and all entries; decline on an address escape, unknown
   transfer, other result use or activation domain. Keep all calls, the
   border write and the terminal body.
2. Authenticate the three underlying ordinary byte homes and every writer.
   The token is seeded false and only set true; prove its actual encodings
   are 0 and 1. Column starts and resets in range, left movement cannot
   decrement below the lower limit, and right movement cannot exceed the
   win column. Reuse the [row induction and writer
   census](../../../../../packages/compiler/src/machine/private-floor-state.ts#L158)
   through the existing symbolic floor proof: carry its exact feet home and
   proved maximum forward from before the floor rewrite. The frame must
   compare that home with a threshold at least as high as the maximum.
   Derive both thresholds from the matched program. Exclude escape, aliases,
   raw overlap and asynchronous observers again over the bound homes.
3. After the same publication, keep the same short-circuit read order:
   `LDA token; LSR A; BCC return`, `LDA column; CMP #gate; BCC return`,
   then `LDA feet; CMP #ground; RTS`. Both early edges and the row test
   share that `RTS`. Check the placed predecessors of both comparison
   blocks and the shared return so no other edge can bypass the tests
   or supply stale carry. The early edges arrive with C clear. C is set
   on the last comparison exactly at ground under the proved upper bound.
   Change the caller's `BEQ` to `BCC` with the same loop and win successors.
   Prove changed A/N/Z/C dead or equivalent after the new branch; X/Y,
   V/D/I and the call stack are unchanged. Both C and Rust permit private
   predicates to feed control directly under as-if semantics. Blend65's
   ordinary Boolean return convention still applies outside this proved call.
4. At the single right reversal, replace `JMP` with `BEQ` to its original
   destination. The matching `EOR` sets Z, the intervening `BNE` falls through
   only with Z set, and `STA` preserves Z. Prove no other entry reaches the
   branch. Give the impossible false edge one empty unreachable block in
   the same body, at the exact post-operand PC when linked. The taken branch
   saves 1 B at the same three nominal cycles; its discarded fetch stays in
   resident RAM. After placement proves the impossible edge, only the
   continuation walk treats it as the taken destination; it still checks
   the branch's Z use. A bridge or failed retained continuation check
   declines the trial. Keep the left reversal, collision path and their
   effect checks.
5. Add one candidate after the feasible 1,203 B recipe. Carry the exact
   private result and its single consumer through storage selection before
   binding; the ordinary A receipt would be false. Keep the independent
   two-call floor receipt. Extend only the matched
   [comparison-tail proof](../../../../../packages/compiler/src/services/size-observer-comparison-return.ts#L139)
   and [frame closure](../../../../../packages/compiler/src/services/size-frame-delivery.ts#L447)
   to verify the exact symbolic successor and its placed returns, polarity,
   continuations and effects. The placed proof for this one frame replaces
   both the old comparison-edge matcher and its canonical A/N/Z exit check;
   absent proof declines the trial. All other comparison and frame proofs
   still apply. Reuse one existing earliest minimum-fill split; require the realized
   split, independently smaller complete bytes and zero taken-page crossings.
   A missing proof declines the entrant. Malformed shared invariants remain
   terminal. Keep the 1,203 B and 1,209 B recipes ranked independently.

From the first win-test load through `RTS`, the two early exits remain 15
and 22 nominal clocks. The final row exit is 28 → 26 clocks when airborne
and 29 → 26 when grounded and winning. The hardware accesses and raster poll
instructions preserve their order. Production qualification still needs the
exact linked path and interrupt-phase evidence.

## Design verification and limits

- The source Boolean and the carry expression agree for all 448 combinations
  in the conservative envelope `token=0..1`, `column=2..29`, `feet=13..20`.
  Invalid controls distinguish them: `token=$02`, `column=30` and `feet=21`.
  This is a truth-table check, separate from the machine writer proofs.
- The pinned VICE 3.10 runtime ran both exact hand images sequentially.
  The independent 28-update inputs and expected positions in the
  [equivalent reference replay](../../../../../test/measurements/ledge-room-equivalent-vice.spec.test.ts#L347)
  matched. The observed token-cell erase and SID gate/ungate precede actor
  publication, the win border write follows it, and six stock IRQ entries
  return to the terminal loop without another sample or tracked device write.
- A separate stock neutral trace from `SYS` clock 2,970,597 matched all
  102 line-251 accept continuations, 25 `$DC00` samples, 26 final pointer
  writes including startup, five enemy reversals and 125 traced IRQ
  entry/exit pairs at identical clocks. A second trace of the 1,196 B
  image brackets the two misses in the same active `$09C1` poll, with
  no acceptance or joystick sample in either bracket:

  | PAL frame | Poll reads before/after IRQ | Line 251 window          | Stock IRQ entry / `RTI` start |
  | --------- | --------------------------- | ------------------------ | ----------------------------- |
  | 160       | 3,160,684 / 3,160,912       | `[3,160,773, 3,160,836)` | 3,160,696 / 3,160,902         |
  | 226       | 4,458,020 / 4,458,257       | `[4,458,069, 4,458,132)` | 4,458,036 / 4,458,242         |

  The earlier clock calibration used this pinned emulator. Gate 7.3.3 still
  requires fresh calibration and replay on the eventual final public image.

- A disposable source initialized `playerColumn` to 30 while leaving the
  win test at 29. It still published the 1,203 B private floor recipe.
  Widening the movement guard instead produced 1,525 B and never reached
  that predecessor, so it cannot isolate the new trial's refusal.
- **Independent challenge:** supported the pair under the same placement
  rule. It identified the complete writer census, narrow observer/receipt
  changes and the additional winner assertion as gates. The challenger
  inspected source and closure code and relied on the supplied ACME
  measurements. Production closure and hardware behavior remain unverified.

Evidence context: PAL NMOS 6510, VIC-II 6569, SID 6581, stock 901227-03 KERNAL,
ACME 0.97, VICE 3.10 (`f148b33869c634964a75bcf3055f7415a6e87ef5984b66ecd486541a51c3fd74`).
Spec 4.0 and expert 2.0.4 at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`.
The machine proof uses _Status flags as dataflow_, _Page and branch alignment_
and _Relative Branches and Repair Ownership_ (`MOS-PGM-1976`, `ACME-097-R266`).
Design evidence is **VICE-verified / hardware-unverified** for the measured
hand paths only.

## Before promotion

- Preflight the one trial. Author a new implementation-blind public witness
  and run it RED before changes. Exercise each early return, the airborne
  and winning row exits, both enemy reversals and the terminal path. Require
  the column-30 initializer control to reach and decline the new proof with
  the previous carry recipe still feasible. Make the row control disagree with
  the predecessor's proved maximum at the frame equality, without changing
  the floor proof, and require each focused mutation to reach its intended
  guard. Check token production, an extra return consumer, and an enemy
  alternate predecessor or flag clobber; the earlier floor `feet=21` control
  alone cannot prove refusal of this new trial.
- Require build/typecheck, directed host and serial VICE checks, the 32-artifact
  identity matrix, independent ACME byte equality on the public candidate,
  exact stock/retained-NMI startup and ordered gameplay traces, and calibrated
  active-poll cadence. Preserve all unaffected modes byte for byte. Obtain
  correctness, SFA/ABI, platform and machine-code reviews of the same
  linked artifact. If the measured price or proof does not close, retain
  the incumbent and report the blocker.
- AR-10 allows one cost-fixture entrant and its four winner checks after
  qualification. Use a distinct regex for the new entrant, retaining the
  old regex for the separately feasible 1,203 B carry entrant. AR-30
  approves changing only the positive selector in
  [`held-drawing-tile-placement.impl.test.ts`](../../../../../test/rd06/held-drawing-tile-placement.impl.test.ts#L65)
  by inserting `:frame-win-carry:enemy-reversal-branch` after
  `:private-floor-carry`. Keep both held-tile trials, their timing refusal
  and exact count, the different-tile fallback and frozen ST-10. Rerun the
  affected host checks and the serial actor-wrap test after the edits; record
  that its native assertions ran against the same candidate hash.
