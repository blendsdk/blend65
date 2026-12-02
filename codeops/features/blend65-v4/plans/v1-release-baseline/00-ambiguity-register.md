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
