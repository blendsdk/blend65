# v1.0 release baseline — ambiguity register

## AR-P1 (runtime) — Charset placement at a raw VIC register write

**Status:** Resolved. The user approved the narrower repair and exact oracle
edit on 2026-12-02. Only the approved, verified scope is eligible to land.

The candidate fixes the visible-glyph witness but introduces legal-source
refusals. The baseline and candidate public builds reproduce these [review
findings](05-findings.md#displaced-charset-field-201). A byte write to `$D018`
alone does not prove a text-mode fetch. In addition, the actual byte can wrap a
charset field into screen bits, and the current layout search cannot move a
preceding automatic object out of a valid charset's way.

**Decision:** Limit this repair to a backward one-slot displacement
within the same automatically placed module array, at a `$D018` byte write
after a locally proved standard text-mode write. Unknown modes do not add a
demand. Keep the existing forward, wrap and non-text arithmetic accepted and
leave the remaining placement cases in the correctness queue.

The approved exact edit to the new artifact oracle is one `poke($D011, $1B);`
before the `$D018` write in the shared fixture in
`test/rd04/vic-charset-displacement.spec.test.ts`. Existing assertions and the
VICE oracle remain unchanged; add separately authored public controls for the
new refusals. The unqualified text-mode artifact case still matters: the
baseline displays it incorrectly under the stock PAL/6581 VICE setup. A
limited repair is not authority to mark it resolved.

## AR-P2 (runtime) — Proved callable overlap in a helper with multiple homes

**Status:** Resolved. The user replied “I approve, proceed” to the bounded
per-variant constant-overlap repair. The
[standalone plan](../variant-callable-placement/99-execution-plan.md) owns
implementation and verification.

The final placement proof can associate only one address with a source binding.
A helper invoked from both main and IRQ can have different callable homes. Passing
both addresses into the source-wide analysis would confuse writes, reads, and
restores from different invocations.

**Decision:** Reuse the final callable proof and its byte-kill transfer
with the actual home and control flow of each reachable execution variant. When a
proved same-body constant write reaches the call target and no typed store restores
it, reject that representation at the call with E10277. Retain the current
publication and candidate-selection rules. Do not extend the check to unknown
addresses, writes in other bodies, or interrupt interference.

The alternative is to reserve the constant destination and re-close storage.
That better preserves source acceptance when another home is available, but
requires proving that the new placement meets layout, ABI and resource constraints
and rechecking it before publication. The release plan has not approved that
allocation change.

## AR-P3 (runtime) — Computed writes that hit compiler-owned storage

**Status:** Open for #164. The prior temporary risk acceptance does not apply
to npm v1.0.

Ordinary computed `poke` and `pokew` must remain legal. The VICE result in the
[correctness queue](07-correctness-queue.md#follow-up-observations-on-126d2142)
shows the same program works with a disjoint destination and loses its proved
target when the destination reaches private storage. Rejecting on possible
overlap would reject both. Moving a home does not protect it from an address
that can name any byte, including code or stack.

**Recommendation:** Keep this as a release blocker. Preserve the typed dispatch
without changing the write where there is a bounded proof that the representation
survives it. If the proof cannot cover unrestricted destinations, the product
decision is what an actual collision means. Neither the finite-target rule nor
the volatile-write rule supplies a defined collision outcome on its own.

## AR-P4 (runtime) — Decimal helper placement after review

**Status:** Resolved. The user approved the bounded correction on 2026-12-02.
The first #198 helper candidate was withdrawn after two
[confirmed wrong-placement findings](05-findings.md#decimal-selector-inside-a-helper-198).

**Decision:** Keep the existing consumer walk and limit the new
proof to directly proved terminal uses of a byte restored by the selected 6510.
Allow the typed sprite store and a demonstrably unobserved ordinary RAM store.
If the byte is returned, merged, read back, or otherwise can reach an unproved
consumer, keep the current visibility fallback. Reuse existing raw access and
place containment queries for the observation check. Add independent controls
for both regressions without changing the existing new oracles. No new runtime
code, data-flow solver, or general raw-memory forwarding is needed for this slice.

## AR-P5 (runtime) — A raw terminal write overlaps generated restore state

**Status:** Resolved. The user approved the final-layout scope and overlap
diagnostic on 2026-12-02. The source-only candidate reproduced TP-001 at the
generated restore boundary. See [the review evidence](05-findings.md#review-of-the-approved-terminal-use-correction).

The disjoint ordinary RAM helper is legal and must keep building. A literal
store proved to hit a live generated save byte must not silently change the
caller state. The semantic placement walk runs before those bytes have
addresses. The directive to preserve source effects and caller restoration
still applies; no change to the meaning of raw memory access is authorized.

**Decision:** Make only the raw-RAM exemption provisional. Carry the
exact byte address and source span into the existing final representation
validation. Permit the disjoint case and reject a proved overlap with
compiler-owned storage at the write with E10273. Check the actual layout on every path
that publishes a representation. No relocation, retry, runtime check, new
public API or change to a frozen oracle is included.

The independent challenger found this one private handoff justified. The
literal is already known, but startup save offsets depend on the selected
construction and the base address is only known after layout. The existing
final validation boundary in
`packages/compiler/src/services/size-selection.ts` checks the selected
representation; before this repair it checked callable placement only. A source
address cutoff has no guarantee that it misses the save area, and a
reservation or retry changes layout policy. Removing the raw exemption
would lose the already verified disjoint RAM case.
