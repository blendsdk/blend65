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

**Status:** Resolved. The user rejected runtime checks and approved the
compile-time warning and residual-risk rule with “LGTM” on 2026-12-03.
[T-302](../raw-write-ownership-warning/99-execution-plan.md) owns delivery;
[AR-P6](#ar-p6-runtime--authority-for-the-new-raw-write-warning) gates the
new public warning identity.

Ordinary computed `poke` and `pokew` must remain legal. The VICE result in the
[correctness queue](07-correctness-queue.md#follow-up-observations-on-126d2142)
shows the same program works with a disjoint destination and loses its proved
target when the destination reaches private storage. Rejecting on possible
overlap would reject both. Moving a home does not protect it from an address
that can name any byte, including code or stack.

**Decision:** Preserve each raw write and add no runtime instructions. Warn at a
`poke` or `pokew` when the selected final layout proves that the access will
overlap compiler-private storage in zero page or ordinary RAM. An exact literal
or a wholly covered proved range can establish that fact. A possible collision,
an unproved destination, user-owned storage and ordinary MMIO do not trigger this
warning. Existing proved-correctness errors, including E10277 and E10273, retain
their authority.

For npm v1.0, an unproved computed destination remains legal and the raw write
executes as written. The programmer is responsible for keeping such writes out
of private storage. The release claim does not promise that execution survives
an actual collision the compiler could not prove. This is the new release ruling
for this scope, separate from the earlier temporary risk acceptance.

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

## AR-P6 (runtime) — Authority for the new raw-write warning

**Status:** Resolved. The user explicitly approved this diagnostic-only
freeze exception on 2026-12-03, after the separate AR-P3 policy approval.

[Chapter 14 §1](../../../../../spec/14-diagnostics.md#1-authority-and-ownership)
is the sole authority for public diagnostic identities. Its active warning
registry ends at W10212; no current warning describes a proved raw write to
private storage. Reusing an unrelated code changes its meaning, and an
unregistered source warning bypasses the registry. The earlier
[E10280/E10281 ruling](../rd-04-language-completion/00-ambiguity-register.md#ar-p27--missing-diagnostic-identities-not-missing-language-rules-runtime)
required an explicit diagnostic-only exception.

**Decision:** Authorize W10213, `Raw memory write overlaps compiler-private
storage at <address_or_ranges>`, at the `poke` or `pokew` expression. Amend only
`spec/12-intrinsics.md` (the proved trigger and absence of runtime checks),
`spec/14-diagnostics.md` (the warning entry), and
`spec/00-normative-inventory.md` (the resulting identity). Permit the matching
identity in `packages/compiler/src/build-info.ts` and the single added coverage
row and updated identity in `test/rd04/normative-coverage.json`.

The exact protected-test exception is limited to the public identity and
two-file normative delta in `test/foundation.spec.test.ts`, and the one-warning
count and identity in `test/rd04/normative-coverage.spec.test.ts`.
`test/rd04/normative-coverage.impl.test.ts` needs only the new identity. Preserve
the previous byte-exact authority assertions as historical checks and keep the
active qualified expert release unchanged. No existing warning predicate,
runtime behavior, language feature, or other protected test is part of this
request.

## AR-P7 (runtime) — Forward one-slot charset placement

**Status:** Approved by the user on 2026-12-04 (“I approve”). AR-P1
remains the separate approval for the backward case.

The [current public recheck](07-correctness-queue.md#current-201-residuals-after-trailing-bss-retry)
on PAL/6581 puts the first slot at `$3800` even after a source write of
standard text mode. The arithmetic advances the positioned charset field
from `$0E` to `$10`, selecting the charset at `$0000`. Naming both slots
instead puts them at `$2000` and `$2800`, with the live pad at `$3000`.
The trailing BSS retry makes that arrangement feasible without a pin.

**Decision:** Attempt placement for a one-slot forward step inside the
same automatic array after proved standard text mode. Use the existing
retry to select a valid layout for both slots. Preserve the source byte
arithmetic and write order. If no such layout is feasible, keep the
current acceptance behavior. Wrapped or non-text forms and the
stock-mode-only witness remain separate. Existing oracles stay frozen.

## AR-P8 (runtime) — Incoming VIC horizontal mode in the forward charset proof

**Status:** Approved by the user on 2026-12-06 (“I approve”). The AR-P7
public witness writes `$D011 = $1B` and
does not write `$D016`. The former selects text addressing with bitmap
and extended-color modes off; it does not determine the incoming
multicolor bit in `$D016`. Both ordinary and multicolor text use the same
positioned charset field and 2 KiB slot. The KERNAL PRG entry contract does
not promise a reset value for `$D016`.

**Decision:** Apply the approved forward placement to this exact
source form when text addressing is proved, even if the incoming `$D016`
multicolor bit is unknown. The attempt must preserve the reserved `$0400`
screen, decline source writes that can enable multicolor or bitmap mode,
and keep the original layout if the complete preferred layout cannot be
used. This does not authorize assuming stock text mode when source omits
the `$D011` proof, or supplying any extra register writes.

Requiring an explicit `$D016` write instead would narrow the already
approved public witness. It would also require separate, exact approval
to add the mode write to the new host oracle. The PAL VICE oracle already
clears `$D016` before observing both glyphs.

## AR-P9 (runtime) — Stock-mode-only charset arithmetic in v1.0

**Status:** Approved by the user on 2026-12-07 (“I approve”). The
[post-commit VICE recheck](07-correctness-queue.md#landed-compiler-checkpoint)
confirms that the stock-mode-only backward step draws from character ROM.
The same PRG also runs with incoming bitmap mode. In that case `$D018=$16`
selects bitmap `$0000`; moving the pair to `$2000/$2800` would produce `$18`
and change the bitmap base to `$2000`. The cooperative profile does not
establish `$D011`, and there is no legal visible pair below `$2000` in the
current resident layout.

**Decision:** Qualify the explicit text-mode repair and keep the
unproved-mode case as a documented v1.0 limitation of raw `$D018`
arithmetic. Text-mode source can pass the intended slot directly to
`vicCharsetSelect`. The qualified arithmetic example writes `$D011=$1B`
immediately before publishing to `$D018` in the same block, with startup
bank and I/O mapping intact. Preserve existing
acceptance and register effects when the mode is unproved. Keep #201 open
for broader scope; no new startup side effect, warning, or refusal is
authorized by this disposition.

## AR-P10 (release) — Exact v1.0.0 package identity

**Status:** Approved by the user on 2026-12-07 (“I approve”). The baseline
compiler and CLI manifests, build evidence, and `blendc --version` report `0.1.0`.
Bumping only the tarball manifests would make the installed tool report
the wrong version. Yarn classic also needs the workspace consumers to
depend on the versions being built locally.

**Decision:** Set `@blend65/compiler` and `@blend65/cli` to `1.0.0`,
including their existing runtime version constants and the corresponding
compiler/CLI dependency pins in the consuming workspace manifests.
Keep the language server and VS Code package versions at `0.1.0`. In
`packages/vscode/src/extension.spec.test.ts`, change only the expected
`@blend65/cli` dependency string on line 48 from `"0.1.0"` to `"1.0.0"`.
Synchronize the same dependency string in `extension.impl.test.ts`;
all other assertions remain unchanged. Qualify those exact source-tree
versions with the complete checkpoint and a clean install of the two
local npm tarballs. No publication or push is part of this gate.

## AR-P11 (release) — Make the Timer A NMI oracle's foreground premise explicit

**Status:** Approved by the user on 2026-12-07 (“I approve AP-P11”).

The [serial VICE retry](99-execution-plan.md#4-qualify-the-exact-npm-candidate)
failed one existing case in `test/rd08/nmi-residual-source-reads-vice.spec.test.ts`.
The NMI frame saved `$F6AE`, inside the pinned KERNAL's clock update,
while the fixture expects the return address inside `main`. The same
unchanged case passed in the first full run and in isolation. The fixture
leaves the stock IRQ enabled, so its foreground-only assertion depends
on the IRQ and NMI phases. The real CIA2 NMI is still required.

**Decision:** Add only `    asm_sei();` in the shared Blend65
fixture in `test/rd08/nmi-residual-source-reads-vice.spec.test.ts`, immediately
before `    configureTimerA(timerLoad | timerOneShot | timerStart);`.
Maskable IRQ stays closed during the foreground witness; `SEI` does not
mask NMI. The exact foreground frame, CIA2 pending bits, one consuming
read, one store, register/stack restoration, and return to BASIC remain
asserted, including restoration of the caller's interrupt and decimal
bits. Both cases passed in a disposable copy with that one source
insertion. Leave all assertions, the production compiler, and the test
runner unchanged.
