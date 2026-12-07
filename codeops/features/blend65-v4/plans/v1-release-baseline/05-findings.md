# v1.0 release baseline — findings

## Affected-test selector

The independent review found five major coverage gaps and one minor documentation-input
gap. The first selector revision passed the 19 contract tests and the two real directed
runs. Those runs do not establish coverage for the following paths. Do not adopt the
selector or run the major checkpoint before addressing the major findings.

| ID | Severity | Evidence | Approved correction |
| --- | --- | --- | --- |
| RV-001 | Major | `test/rd09/formatter.spec.test.ts:2` runs in the fast tier and imports the built frontend. | Prepare build output before any selected root test, irrespective of test tier. |
| RV-002 | Major | `packages/compiler/src/frontend/expressions.ts:348` controls operator precedence, but frontend-only changes do not require a runtime witness. | Require an affected public build and VICE witness for runtime-affecting frontend changes. Keep diagnostic-only changes narrow; use the existing `frontend/diagnostics.ts` path for that selector fixture. |
| RV-003 | Major | `test/rd07/d64-vice.spec.test.ts:170` skips its whole suite unless `RD07_VICE=1`. | Reject an inactive opt-in suite as a required witness. Keep the opt-in and require a VICE observation that actually ran in directed evidence. |
| RV-004 | Major | `scripts/run-root-tests.mjs:5–11` replaces host and VICE with the foundation configuration when `BLEND65_FOUNDATION_CI=1` or on Windows. | Refuse to report a complete local checkpoint in foundation mode; give an actionable error. |
| RV-005 | Major | `packages/language-server/src/server.ts:304` loads a compiler project; `test/rd09/cli-evidence.spec.test.ts:51` exercises the CLI after a real build. | Select project frontend consumers and the CLI build journey from their known owning paths. |
| RV-006 | Minor | `test/m1/behavior.spec.test.ts:134–147` checks the qualification README. | Select the owning test when its README changes, and do not send deleted paths to Prettier. |

The user approved all six corrections. The exact edit to the current selector oracle
is limited to changing `FRONTEND_SOURCE`
in `test/test-changed.spec.test.ts` from the generic `frontend/fixture.ts` to the real
diagnostic-only `frontend/diagnostics.ts` path. Preserve the existing narrow-run
assertions and add independent cases for the runtime-affecting path and other findings.
No existing compiler-specification oracle is in the modification set.

The independent fix re-review cleared RV-001, RV-002, RV-004 and RV-005.
The parent reproduced and resolved both surviving routes: explicit `--full` and
the shared-change fallback reject a changed inactive D64 test, and a README-only
edit selects both its behavior test and Prettier. The re-review also identified
an out-of-scope test-title change (RV-007). The original title was restored; the
approved path change and eight new cases remain. Final selector and tier tests
passed 30/30.

## Restored sprite selector (#198)

The first candidate passes the two new artifact cases and both VICE sprite-pixel
cases, plus 217 existing visibility cases and 545 semantic tests. Two independent
reviewers identified the same new false refusal, and the public build reproduced
it. Tighten this repair before a production checkpoint.

| ID | Severity | Candidate evidence | Recommended correction | Ruling |
| --- | --- | --- | --- | --- |
| SM-001 / XOR-RV-001 | Major | A 9,000-byte sheet followed by `poke($C000, ((lo(&sheet / 64) ^ byte(1)) ^ byte(1)) + peek($DC00))` is rejected with E10273. It is an ordinary RAM write. The new general edge reaches the existing runtime-displacement rule, which demands the whole sheet before checking where the value goes. | Recognize the restored pair at the known typed sprite-pointer operand rather than adding a general walk edge. Add a public compile regression for the ordinary-RAM program. | Approved |
| SM-002 | Major, inherited | A helper that publishes the restored byte rejects the 9,000-byte sheet with E10273; plain helper publication builds. The existing crossed-argument fallback demands all bytes when it sees the intermediate XOR. | Keep this as a separate correctness case in the queue. This repair addresses direct typed publication and preserves fallback when passing or storing the intermediate. | Approved as separate open case |

The independently added ordinary-RAM test failed on the first candidate with
E10273; the other two artifact cases passed. The narrowed implementation uses
the restored operand only when looking at the sprite-pointer argument, and
adds no continuation through the expression graph.

The fix-only correctness and semantics reviews cleared SM-001 / XOR-RV-001.
Final build and typecheck passed, along with 545 compiler semantic tests, 220
integration tests and both serialized VICE cases. The new ordinary-RAM program
builds, and both checked sprite rows match at the existing pointer boundary.
SM-002 remains an open, inherited helper-path refusal.

The target review cleared the observed VIC fetch boundary and the emitted-code
review found no correctness issue in the final narrowed repair. MC-001 (minor)
records eight extra executable bytes, ten nominal cycles and eleven resident
bytes compared with equivalent plain publication. It belongs to the optimizer
handoff after correctness and is not qualified as parity.

## Decimal sprite selector (#198)

The independent correctness, semantics and target reviews cleared the inline
selected-6510 proof. It retains the original byte operation and its processor
effects and adds a placement demand only at the typed pointer.

| Finding | Disposition |
| --- | --- |
| TP-001: crossed decimal selectors demand the entire object | Inherited and outside the inline fix. The 9,000-byte sheet builds when published inline or passed to a plain publishing helper. Passing the selector to a helper that applies decimal subtraction by zero still fails E10273, including when that helper only writes to ordinary RAM. Keep this with the existing helper-path correctness work. |
| Duplicate BCD case in use classification | Inherited dead label. The active crossed-path fallback and the unreachable label are both byte-identical to `5e98f87b`; no behavior changed here. |
| Decimal publication cost | The emitted-code reviewer found no correctness regression or cost growth. With the same decimal region retained, direct accumulator publication would save 6 bytes, 8 nominal cycles and one private value byte in the minimal `main`. Existing byte-result forwarding is the follow-up after the correctness gate. |

## Displaced charset field (#201)

The initial candidate fixes the backward glyph witness and passes the affected
checkpoint, but four legal-source public builds that passed on `9065d86e` now
fail E10273. The baseline probes loaded the exact old alignment module with the
rest of the compiler unchanged. The initial candidate was not committed.

| Finding | Evidence | Disposition |
| --- | --- | --- |
| RV-001 / SM-001: field wrap | A seven-slot array's slot 5 at `$3800` produces `$0E`; `+2` writes `$10`, selecting the screen field and a wrapped charset field. The initial candidate incorrectly demands slot 6 from `$4000`. A nine-slot `+14` case asks for object offset `$4000` and also fails. | Major, confirmed. Approved: do not infer forward or wrapped alternatives in this repair. |
| TP-001: non-text consumer | In a five-slot array, a previous `poke($D011, $20)` makes a `$D018` write computed from slot 4 minus eight a bitmap-mode use. It is overwritten before returning. The candidate adds a charset fetch and refuses a program the baseline builds at `$1000`. | Major, confirmed. Approved: require a local standard-text-mode proof. |
| Layout search under pressure | A live automatic 10,000-byte pad puts a two-slot charset at `$3800` before the fix. The forward step needs a different home. The candidate refuses; a disjoint witness with the charset at `$2000` and pad at `$4000` builds. | Major, confirmed. Approved: keep the forward case and its allocator gap open. |
| RV-002: diagnostic origin | The added range records the consuming store's span. Merging uses the first range's span, so a refusal may instead point at the declaration-side capability. | Minor. Recheck the surviving narrowed diagnostic scope. |

The approved one-slot candidate passed all five legal controls, both rendered
glyph cases and the affected checkpoint. A separate public probe found that
the local text-mode write is still insufficient if an earlier processor-port
or CIA2 write changed I/O mapping or the selected bank. A fixed guard at
`$2800` makes the mistaken demand visible as E10273. The proof must also
decline programs that can change the known CPU/VIC address spaces.

| Follow-up | Reproduced witness and correction |
| --- | --- |
| RV-003 / TP-002: incoming hardware access | Direct and conditional processor-port writes, and CIA2 selection of bank 1, all failed with E10273. Decline the new proof when the program can remap CPU/VIC access or enter uncontrolled asynchronous or external code. |
| RV-004: signed alias | A named `sword` reinterpreted as the `$D011` address can overwrite text mode with bitmap mode. Resolve the effective unsigned address after the exact source conversions. |
| RV-005: unchecked indexed store | `guard[peekw($C000)] = $20` can alter `$D011`, so the prior text marker alone did not justify refusing this program. Reuse the existing guarded-ordinal and place-containment proofs and decline where a place can escape its object. |
| RV-006: conversion widths | `word(byte(n))` with signed `n = -1` yields `$00FF`. A following word write reaches `$00FF–$0100`, not `$FFFF` and the processor port. Reuse the existing exact literal resolver; do not treat a signed intermediate as the final address. |

The independent memory-effect oracle failed both cases on the preceding
candidate: E10273 for the unchecked store and `$1800` behind character ROM for
the widening case. Its SHA-256 is
`bc2ae8386f15a526c2b007e3969ff0abdb6c7bd0fb1a7ac0351864a3f00ff922`.
The original positive VICE fixture keeps its same bounded glyph loop.

The fix-only correctness and target reviews cleared the two memory-effect
findings. The emitted-code review found the same device writes and no cost
regression. Its minor parity finding is the retained immediate OR: an
equivalent direct literal load saves two instruction bytes and two nominal
cycles. This stays with the optimizer work after correctness. The diagnostic
origin remains a separate minor finding.

## Decimal selector inside a helper (#198)

The candidate followed the exact byte identity through subsequent uses after
the selector crossed a helper parameter. It passed the two independent oracles,
545 semantic cases, 147 integration cases and all six serial VICE cases in the
affected check. Those cases did not exercise the two paths below. Both later
probes built successfully with ACME on PAL/6581 `none`. The baseline probe
restored the earlier operation classification in memory, leaving the rest of
the public compiler unchanged.

| Finding | Baseline → candidate | Cause and correction |
| --- | --- | --- |
| SM-001: raw RAM read-back | `$2000` → `$1400` | The helper writes `bcd_sub(block, byte(0))` to `$C000` and publishes `peek($C000)` as its pointer. The walk cannot see the value through raw memory, so ending at the write removes the only visibility demand. Keep the fallback unless a proved terminal use cannot be observed by a read that publishes the byte. |
| RV-001: direct and crossed paths merge | `$2000` → `$1440` | A selector first used directly and conditionally re-assigned from a decimal-zero helper reaches the same load on both paths. The later runtime XOR pair restores the selector. The walk memo merges the direct and crossed visits despite their different fallback behavior. Avoid merging incompatible proof states if following both paths, or keep those return and merge routes on the existing fallback. |
| MC-001: accumulator forwarding | 18 bytes / 30 nominal cycles in the candidate typed helper; 12 / 22 with the same ABI and decimal effects | The typed store spills and reloads the result; the ordinary raw store already forwards A. This is inherited output debt. Extend the existing forwarding case after correctness and verify that it keeps the decimal region and publication order. |

Both MAJOR findings are confirmed; neither is waived. The candidate production
diff was withdrawn. The new independently authored RED tests are retained, and
the [scope decision](00-ambiguity-register.md#ar-p4-runtime--decimal-helper-placement-after-review)
owns the correction before a green checkpoint.

### Review of the approved terminal-use correction

The terminal-use correction removes the new forward edge. Both preservation
cases pass. Fix review also found that the existing sprite consumer does not
give a fixed run to a negated selector. Requiring a positive selector state
before dropping the fallback cleared that finding. The 64-byte negation
probe changed from `$1400` to `$2000` with the guard. VICE observed one
`$80` pointer store to `$07F8` and clear D before restoration. The scoped
checkpoint passed build, typecheck, 545 semantic cases, 150 integration cases
and six serial VICE cases. All three new oracle hashes matched RED.

**TP-001 (MAJOR):** The whole-source terminal proof does not see the generated
restore code. In PAL/6581 `none` the 9,000-byte CPU helper with `poke($C000, …)`
places startup state at `$3728–$3759`. The actual restore loads `$3751` and
then stores to `$07F8`. Changing only the literal `$C000` to `$3751` leaves
the state at the same address and the build succeeds. VICE seeded `$35` at
`$07F8` before startup; the disjoint case saved and restored `$35`, while the
overlapping case restored `$50`, the selector byte from the helper. Both
observations stop just after the emitted restore store. Source-only proof
cannot justify the CPU-only exception for this representation. The typed
terminal arm passed its bounded platform review.

The source-only candidate was withheld. The evidence and [scope decision](00-ambiguity-register.md)
do not authorize changing an existing oracle or weakening caller restoration.

### Final-layout review

The approved check rejects the observed saved-pointer collision with a
source E10273 at the exact raw store in all four PAL/6581 modes. The
corresponding disjoint and typed PRGs match their source-only candidate
hashes. The check adds no emitted code, RAM, zero page, scratch, or stack.

| Finding | Reproduction and correction |
| --- | --- |
| RV-001 / SF-001 | An uncalled routine and a local assigned only on another branch can falsely associate a selector with an ordinary helper call. Require the exact direct argument and unchanged parameter. Reuse one consistent Boolean choice in the caller and writer, and forward an unchanged guard with the actual call. An unrelated branch does not discard an established argument value. Other writer guard shapes keep the prior placement fallback. |
| TP-002 | Identical helpers with either a returning call or an infinite loop before the raw store both reported E10273 against the fixed PRG stub. An infinite loop in a module initializer likewise leaves `main` unexecuted. Reuse the closed nonreturning-call proof and visit only the reachable startup prefix. |
| RV-002 | The raw destination can overlap the automatically placed `pad[0]`, which the caller reads by name after the helper. The public alias and control both placed the sprite sheet at `$1400`. Retain the prior visibility fallback for typed reads of objects without known disjoint addresses. A pinned disjoint control keeps its CPU-only placement. |
| RV-003 | The preferred stored-status startup briefly treated malformed startup state as an ordinary candidate rejection. Restore the earlier terminal behavior for that error while allowing the preference to be withdrawn on the new overlap check. |
| TP-003 | A typed read of `pad[0]` removed the overlap check for a subsequent call that wrote `$080D`, the fixed first machine startup byte. `$080C`, the last BASIC stub byte, still rejected. Neither can hold a module variable; keep the overlap check at both addresses. |

The independent correctness, SFA/ABI, and platform fix reviews cleared these
bounded findings. The machine-code review found no new cost and retained
MC-001 as parity debt: the CPU store runs in 12 body bytes and 22 nominal
cycles; the typed store still takes 18 bytes and 30 cycles. The typed store
can forward the live byte in A, then drop the private home if storage closure
proves that no use remains. Correctness verification does not count this as an
optimization win.

## Computed CPU RAM write (#199)

| Finding | Evidence and correction |
| --- | --- |
| RV-001 / TP-001: relocated screen relay | The first draft accepted an aligned sheet at `$1000` and a screen at `$3400` even though `screen[1016]` published the RAM readback. The independent host oracle failed on this draft. The final proof retains the placement fallback when source can select another screen or bank, including mirrored register writes and typed screen selection. Separately placed resident assets also retain the fallback. Correctness and target fix reviews cleared this boundary. |
| SF-001: unsigned offset warning | Placement knew a widened byte's range but the warning required an explicit mask. The independent oracle failed both unmasked cases through both public APIs. Sharing the bound keeps the final-layout ownership and every-start checks intact. Both fix reviews cleared the change; the final host and artifact checks passed. |
| MC-001: inherited indirect store cost | A bounded CPU-only byte store still builds a full pointer and consumes scratch. The [measured comparison](07-correctness-queue.md#computed-cpu-ram-write-199) records the equivalent indexed byte and ordered word paths. The correction changes placement only; follow the existing [#140](https://github.com/blendsdk/blend65/issues/140) address-selection work for parity. |

AR-P3 still governs possible overlap with generated saves or frames; the
source placement proof does not certify those bytes as disjoint. The exact
terminal-store check under AR-P5 remains separate.

## Bare module byte crossings (#188)

| Finding | Evidence and correction |
| --- | --- |
| TP-001: bus readback | Reads from expansion I/O or the undriven Color RAM high nibble can expose the VIC's bus value. Both compile-only cases failed on PAL/6581 and NTSC/8580 when the draft accepted them. The selected proof keeps the fallback across those complete read footprints. This is placement evidence; the phase-specific hardware path was not executed. |
| MC-001: readable VIC registers | A split palette relay and a sprite-X relay both accepted a sheet at `$1800`: the displaced block fetched at `$2000`, but the relayed base was behind character ROM. The `$D040` mirror had the same layout. The final proof declines readback across all 16 VIC register mirrors except the low raster counter, which reports the current scan line. The four independent host cases went red before the guard and pass with it. |

Correctness, source semantics, storage, machine and platform reviews cleared
the bounded proof and its follow-ups. For the live slot, the absolute load
and pointer store match the local expert sequence. Whole-program parity is
unproved. If the selected representation proves the helper's final slot
value, immediate forwarding can save one byte and two cycles. If adjacent
readers share an unchanged accumulator value, dropping the second load
saves three bytes and four cycles. [#244](https://github.com/blendsdk/blend65/issues/244)
tracks the latter witness. Both require effect and interrupt proof.

## Borrowed byte reader (#194)

**SF-001 — stack readback.** A typed pointer store leaves the selector's
sign bit in processor status. A subsequent `PHP` can expose that bit to
a raw read from page one. The candidate built the aligned 9,000-byte
sheet for both borrowed and module-byte routes. All four independent
host cases failed on that draft. The final shared proof covers every
page-one byte, including the second byte of a word read crossing from
zero page. It retains the whole-sheet fallback without assuming a
specific stack pointer or changing the emitted behavior.

**MC-001 — discarded stack read.** A blanket page-one veto refused four
legal controls, where the source discards the read and has no status save.
The final proof still checks all data uses and source status saves. The
four controls now build, and the four saved-status cases still refuse.
Across PAL/6581 and NTSC/8580 and all four modes, 16 discarded controls
retain one `$0100` load directly after pointer publication. The 16
saved-status builds still report `E10273`. The final host and serial
VICE checks passed. These guard artifacts do not establish timed stack
readback.

The write-through follow-up found one initializer false refusal. The
declaration's literal is constructed in the fresh local, and the synthetic
completion store has no separate root type. Two new literal controls failed
on the draft. The final proof admits only the exact completion store after
checking its sole use, same whole root and declared type. The original
multiple-call test now uses a typed second load with an unrestricted
displacement, so raw address escape cannot independently mask the
call-site guard. Fix-only reviews and final host/VICE checks cleared both
boundaries. The caller-side accumulator forwarding witness also belongs
to [#245](https://github.com/blendsdk/blend65/issues/245); forwarding
starts at the caller's load after the call.

## Forward charset placement (#201)

The candidate applies [AR-P7](00-ambiguity-register.md#ar-p7-runtime--forward-one-slot-charset-placement)
using the existing VIC-first trailing BSS attempt. The additional range
is a preference through final layout and validation. The original ranges
still decide acceptance if the preferred layout fails.

| Finding | Disposition |
| --- | --- |
| TP-001: `$D011` does not prove standard text when incoming `$D016` is unknown. | Both text modes use the same 2 KiB slot. [AR-P8](00-ambiguity-register.md#ar-p8-runtime--incoming-vic-horizontal-mode-in-the-forward-charset-proof) approves the incoming-mode boundary. The proof excludes source writes that can enable multicolor or bitmap mode. |
| TP-002: `$0E + 2` can carry into the screen nibble, including at a second publication that did not request placement. | Check every source `$D018` publication, including mirrors and either byte of a word write. The reserved `$0400` screen absorbs the carry; an alternate or unproved selection preserves the original layout. In the mixed case, the first draft wrote `$1A/$2A` and selected `$0800` at the second write. The final artifact preserves `$10/$30` and screens `$0400/$0C00`. The two-default-screen control still relocates and writes `$1A` twice. |
| TP-003: a later bitmap switch can reuse the changed bit 3. | Decline possible source bitmap enables, including mirrored byte writes and the relevant byte of a word write. The late-bitmap and mirror artifacts match the baseline. |
| Two consecutive indexed glyph writes lost the loop bound after the first store. | For the forward proof only, a store proved contained in its object retains bounds on otherwise unexposed locals. Unchecked writes still abort the preference. The VICE oracle stayed unchanged and now renders both patterns. |
| SF-001 / RV-001: the preferred layout can hide saved startup state beneath BASIC ROM. | Both build and check now require startup visibility before accepting the preference, including the implicit startup policy. The final PAL fallback matches the original artifact, returns through `$E147`, and restores SP and port state. The separate artifact-only raw-write witness reports the same `W10213` at `$9C00` in both public paths and all four modes. The SFA fix review cleared the finding. |
| MC-001: the final field OR is still emitted after its inputs are known. | Inherited #201 optimizer debt. Actual baseline stores are `$1E`, then `$10`; the candidate stores `$18`, then `$1A`. Both use 17 code bytes and 20 nominal cycles for `$D011` and the two `$D018` stores. An equivalent immediate `$1A` saves two bytes and two cycles with the same effects. Keep this witness with the backward immediate-OR case for the optimizer checkpoint. |

Review authority: Specification 4.0, C64 appendix §§7.2, 9.3 and
12.3.1, and expert `2.0.4` / `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`,
*VIC-II register contract*, *Display modes*, *VIC view and placement*,
and *Final Storage Closure* (`CBM-C64-PRG-1982`, `CSG-6567-318014`,
`VIC-BAUER-2024`).

## npm v1.0.0 candidate

The independent review confirmed [AR-P10](00-ambiguity-register.md#ar-p10-release--exact-v100-package-identity)'s
single approved oracle change and the matching workspace versions. It found
that a general instruction to set text mode could imply that a write in a
helper or earlier block would satisfy the charset placement proof. The
README now recommends naming the intended slot directly. AR-P9 retains
the qualified same-block example. The README ownership assertion passed,
the package inputs are unchanged, and the fix-only review cleared the finding.
