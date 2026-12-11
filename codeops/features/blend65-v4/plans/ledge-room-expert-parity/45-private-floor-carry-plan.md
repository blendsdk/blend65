# Private floor carry result (AR-27)

**Baseline:** `6a0c6328`, public `size` 1,209 B. One hand-assembled
candidate is 1,203 B, zero fill and no taken page crossings. See the
[reprice and independent state model](22-size-levers-design.md#after-the-held-drawing-tile-103-b).
Use PAL NMOS 6510, KERNAL 901227-03, ACME 0.97, VICE 3.10, Spec 4.0
and qualified expert 2.0.4 (`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`).

## Exact change

1. Reuse the guarded-support and resident-byte proofs and start from the
   exact current symbolic construction. Count two direct uses in the
   same ordinary private caller, and refuse other entries, escaping
   addresses or observers of the returned value. Identify independently
   the original equality call before movement and the original unsigned
   gravity comparison after it. Match the current leaf's range tests
   and constant returns. Derive the ledge bounds and ground from those
   instructions, not symbol spellings or linked addresses.
2. Prove the private `feet` and step-byte induction from the authenticated
   initializer and complete writer census. Launch only on equality to
   one of the returned rows with zero remaining steps; every rising update
   decrements feet and the remaining count once, with no side entry. At
   complete step boundaries `feet ≥ ledge − launchCount + steps`, and
   during the two writes neither decrement can wrap. The gravity
   increment only happens strictly below the returned floor; a different
   body may only clear the steps. Verify the horizontal/state path contains
   no hidden writer or route around the proved vertical choice. Reject
   unknown writers or operands and reuse the placed raw/resident proofs.
3. Use carry set for `feet < floor`; under the induction its complement
   is support equality. On the exact ledge row subtract the lower column
   bound with carry supplied by the equal comparison, and compare the
   unsigned distance to the width. Otherwise compare `ground−1` with
   feet. Keep X/Y and the two `JSR`s; rewrite only their now-redundant
   comparisons and branch conditions. Preserve both targets including
   the pre-/post-movement column sampling. Prove changed A/N/Z/C/V dead
   or equal beyond the new branches, and keep the existing saved-fire
   and whole-frame observers. Perform the symbolic edit before storage
   projection. Recheck the actual linked call/return paths and source
   ownership through the existing bind/placement/observer chain.
4. Close at most one body split through the existing earliest minimum-fill
   rule. Require the exact split, price and no taken page crossing from
   the PC after the operand. The 1,209 B held-drawing recipe still ranks
   independently and remains the fallback if any optional proof, closure
   or strict byte improvement fails.

## Acceptance

- [x] Implementation-blind `test/rd06/private-floor-carry-size.spec.test.ts`
  RED only at `1209 < 1209`. The [byte-identical witness](private-floor-carry-size.spec.test.ts.txt)
  is outside normal discovery while blocked; restore it unchanged for
  GREEN (`4c8d5c48baf43dcafdd79eda0ad828a640c7dc2af01bd54ef1721498c0ddac86`).
- [ ] Check the two calls, no-wrap invariant and all refusal paths,
  including the `feet = 21` non-complement control and a side entry.
- [ ] Build/typecheck and directed checks, exact public/ACME bytes, frozen
  isolated ST-10, and the 32-artifact example/mode matrix.
- [ ] Exact-hash stock and retained-NMI entry replay and native gameplay,
  including crossing into and out of the ledge on fresh fire, gravity
  after movement, and calibrated raster cadence. Obtain independent
  correctness, SFA/ABI, platform and machine-code reviews.
- [ ] Under AR-10 append one entrant and move only the four winner
  selectors after qualification, keeping the 1,209 B comparison. Update
  the roadmap and commit locally.

## Preflight

| Finding | Disposition |
|---|---|
| PA-001: existing support and frame checks require the old `JSR; CMP` and symbolic graph. | Resolved in the design. Reconstruct the exact successor in the frame comparison and extend only the selected carry case of the placed input observer. Require C clear on the support launch edge and C set on the gravity increment edge, including branch inversion by placement. Prove carry is defined on all returns before any terminal binding stage. |
| PA-002: the unchanged held-drawing placement test pins the old winner outside the four AR-10 selectors. | **Blocked on AR-28.** A distinct successor fails the positive `selectedCandidateId` check. Giving it the old ID loses independent cost ranking; putting it inside `:held-drawing-tile:` also fails the exact two-trial count. Request only the positive winner assertion change, with a separate carry ID and all existing feasibility and failure controls retained. |

The independent preflight traced both findings in the current code. It
did not qualify production carry emission or replay. The hand price and
source-state induction stand; the committed 1,209 B build stays selected
pending the exact oracle decision.
