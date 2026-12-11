# Proof-unit execution evidence

## Specification freeze

The independent authors used the public source, platform behavior, cost
requirements and test helper interfaces. They did not inspect compiler
implementation. The following cases were run before production changes to
their units.

| Unit | Directed integration RED | Directed serial behavior controls |
|---|---|---|
| T-119 | `test/rd08/finite-loop-single-trip.spec.test.ts`: all four `size`/`balanced` plain/displaced cases failed on emitted work bytes. Each retained X initialization, an indexed store, increment, comparison and backward branch. | `test/rd08/finite-loop-single-trip-vice.spec.test.ts`: **5/5**. Ordinary, displaced, `none`, zero-trip and three ordered raster read/store pairs reached their live endpoints. |
| T-133 | `test/rd08/predicate-proved-return.spec.test.ts`: exact edge is `4C 94 08`, expected `A9 02 60`. The positive 237-byte and separate 120-byte fallthrough ceilings passed. | `test/rd08/predicate-proved-return-vice.spec.test.ts`: **4/4**. Five `size` inputs reached distinct return paths and the shared comparison; the three other modes passed their caller-visible control. |
| T-152 | `test/rd08/cross-join-nmi-consumption.spec.test.ts`: **12 intended RED** across `size`/`balanced`/`speed` and all four profiles; **4/4 `none` controls**. Incumbent 36 emitted B, peak 6, 75/67 complete route clocks versus 27 B, peak 5 and 57/55 clocks. | `test/rd08/cross-join-nmi-consumption-vice.spec.test.ts`: **16/16** over two disjoint serial invocations, first PAL/6581 and then the other three profiles. Each image executed both Timer A NMI arms through `$FE43` and the installed vector. Each checked hardware-stacked status and PC, one ICR read followed by both stores, and caller and vector restoration. |
| T-155 | `test/rd04/partial-initializer-evidence.spec.test.ts`: **2 intended RED** on initializer ownership and missing startup bytes, and **6/6** retained-call controls. Validators accepted the published sidecars before the targeted failures. | `test/rd04/partial-initializer-evidence-vice.spec.test.ts`: **2/2** baseline behavior controls. Both omitted tail bytes survive and the effectful initializer reads once before the store through a reached startup call. |

Commands used `yarn vitest run --config vitest.integration.config.ts
<host file>` and one serialized `yarn vitest run --config
vitest.vice.config.ts <two runtime files>` in the repository. The pre-change
PRG and bridge comparator identities are in [Phase 1 evidence](08-phase-1-evidence.md).

| Specification | SHA-256 at freeze |
|---|---|
| `test/rd08/finite-loop-single-trip.spec.test.ts` | `d56d0c5995646f52cc3177264581819f228035644824d5d2dad207e3d1b28fc1` |
| `test/rd08/finite-loop-single-trip-vice.spec.test.ts` | `c05ebeb9af637f91591dd40fa97f10fa3d50af962ed882079ab9c2f8e220a6fb` |
| [Predicate host](predicate-proved-return.spec.test.ts.txt) | `c133d0822d328c0cde3d2d292faddacc4e76667fa35a5f592075d89764e87c88` |
| [Predicate runtime](predicate-proved-return-vice.spec.test.ts.txt) | `9cafbfc865eb0543dc146ffd7961556ba2d4f94d5bfa2a990f2eddddfd68ae40` |
| [Cross-join host](cross-join-nmi-consumption.spec.test.ts.txt) | `d36da126723ceab867dbafc84f32af42a952ae8a089bb28b7d5163a27e0a8315` |
| [Cross-join runtime](cross-join-nmi-consumption-vice.spec.test.ts.txt) | `8ae99e404f3a27ef25dff19ef9c8f26afc0e988ef6640acbba924cc260b4fab5` |
| [Partial initializer host](partial-initializer-evidence.spec.test.ts.txt) | `c4a02347fea0bd15b9c8ea3c53208eda84a5e2ba4ac4c05f6dd732e0b795a97c` |
| [Partial initializer runtime](partial-initializer-evidence-vice.spec.test.ts.txt) | `ed3801dbe4577cee79fa60b71abbb3222f400577e9e14ed5bacebc0fa4b738ba` |

The predicate, cross-join and initializer files are retained unchanged outside automatic
discovery until their public candidates pass the frozen tests. The cross-join
baseline confirms reachable behavior. It does not qualify equal incoming
stack depths, absence of alternate entry, or preserved A across a transformed
join; those still need reached negative proof tests.

The initializer's effectful control proves I/O order and the physical call.
It is a single-module case and does not qualify retained-interrupt frame
observation.

## Partial-initializer frame contrast

The strict ACME replay of the public, 101-byte PAL/6581 `size` PRG uses
the original Phase 1 hash. The equally strict 97-byte inline contrast
has SHA-256 `25b3506eaca94f36691e061caaf3780a771b84a56d9395dc0ee93314c8b02f95`.
It removes the `JSR`/`RTS`, moves the same two initializer instructions
into startup and re-places following code. Neither review nor test changes
were needed to produce the contrast.

On both images, a retained `$0318` owner receives a genuine one-shot CIA2
Timer A NMI through `$FE43` immediately after the supplied byte's store.
The hardware stacks `$0849` (call) or `$0835` (inline) and the same
represented status. The handler acknowledges `$DD0D` once, persists the
hardware-entry stack pointer to ordinary RAM, and restores A/X/Y/P/SP
on its own RTI. Main sees the same `[9, $BB, $CC]` in both cases. The
captured byte differs: `$F0` with the call versus `$F2` with inlining.
Matching final CPU state and initializer data do not recover that effect.
The cooperative entry offers no proof that an installed predecessor cannot
observe the dropped frame. Keep the public call under this contract.

## Single-trip trial

The `mixed` candidate retains the counted X-first and Y-first constructions.
Before the zero-page correction, the candidate passed build/typecheck,
182 directed implementation tests and 17 linked integration cases. The
five live cases in the frozen VICE suite were 3/5; the two optimized single
trips failed only the trace event list at restoration entry. The existing
eight-trip Gap B serial test passed. The ordinary candidate PRG is
114 bytes, SHA-256 `f155fb9766c1f4cc464d3b5cc6628b3b1e4b781140fed5a6f22ad2b1c4d1b105`;
strict ACME matches. The selected body at `$0852` is five bytes and
falls through to `$0857`. At `$0857` the written byte is `7` and the two
adjacent sentinels are unchanged. A stopping store checkpoint reported
the expected trace at `$0857`; under a non-stopping tracepoint, it appeared
after the `SEI`. The proposed exact observation-only change passed **5/5**
in scratch after the zero-page correction. The frozen test remains
unchanged; see [AR-P4](00-ambiguity-register.md#ar-p4-runtime--t-119-vice-observation-point).

The zero-page correction binds `STA zp` at two bytes and three clocks.
The carry observer inserts `LDA #0; ADC #0` on the real caller continuation:
the `LDA` kills A dependence but not C. The focused case passes with the
full exit-state mask and fails when only its C bit is removed. The production
draft and both unchanged tests are preserved in local worktree
`optimization-single-trip-proof` at `2125b3eb`. The worktree patch was
compared byte for byte before removing the draft from shared discovery.

The final isolated worktree passed the frozen offline install, build,
typecheck, **184/184** directed implementation tests and **17/17**
integration tests. A separate public zero-page probe linked
`A9 07 85 02` in all three optimized modes; strict ACME matched the
157-byte PRG, SHA-256
`86e6c5a115a3450d050d4ca90f96d89af96ab688c2c56635408ae074354392bf`.
A PAL/6581 VICE replay reached the four-byte body at `$085B`, observed
one store to `$02` and two preserved neighbors, and reached the restore
entry at `$085F`. The separate `none` control reconciled at 254 bytes.
After the user approved AR-P4, the isolated runtime spec matched the
approved successor digest and passed **5/5** on the pre-reporting-fix
compiler. Only the two optimized single-trip cases advance through
the initial restore `SEI` before reading the trace.

The independent correctness reviewer received the complete zero-context
diff inline against `3af2c117` (seven tracked files and both new specs).
The isolated checkout's diff SHA-256 is
`297c000b1a1a1fe5c9796d956de145d4c6df41a7e39255401ea8601b88fafad6`.
The existing implementation suite gained 109 lines with no deletions;
the two specification hashes match the freeze above. A read-only
`git apply --check --reverse --unidiff-zero` accepted the packet
against all nine paths in the isolated checkout.

The reviewer cleared the additive tests and found two publication defects.
Rebuilding the original PAL/6581 `size` witness in the isolated checkout
reproduced the exact 114-byte hash above, with strict ACME byte equality.
An independent decode of the actual straight-line instructions from
`$080D` through `RTS` gives 100 nominal clocks for startup entry, six
for the direct store body, and 47 for restoration: **153 nominal clocks**,
excluding external interrupt and VIC stalls. Both linked indexed loads use
page-aligned bases. `.costs.json` instead reports **100–101 clocks** for
`program.entry-to-return`, and `.debug.json` contains the rule
`fixed-counter:x` even though the body has no counter. See
[AR-P9](00-ambiguity-register.md#ar-p9-runtime--t-119-published-evidence-after-completion).

The new independently authored `test/rd08/finite-loop-single-trip-evidence.spec.test.ts`
failed both intended assertions before AR-P9 (SHA-256
`457f1af68026db62421bd3da65831065ffd22d010a4ee9c9d95865b326c7b891`).
After AR-P9, debug passed and the cost assertion still failed at the
100-clock lower bound. The public image still has the same 114-byte
hash. The reported range is now 100–155.

A read-only load-time contrast in the isolated build replaced the
alternative-path combination on unconditional edges with a sequential
sum. The exact same single-trip bytes then report 153–155. On a
separate `function main(): void { poke($C000, 7); }` `size` build the
same contrast changes the report from 66–121 to 122–124 on identical
PRG bytes, SHA-256
`612cc054966586e331a220cecb26eac05bc8a8350965790bca77582dc84e7b76`.
The isolated draft does not contain the contrast. See
[AR-P10](00-ambiguity-register.md#ar-p10-runtime--t-119-sequential-cycle-accounting).

## Cross-join physical placement contrast

The independent design review identified eager shared-tail placement as a
separate requirement from the edge-consume and wrapper proof. All three
strict complete PRG contrasts link to 892 bytes at the same PAL/6581
addresses and emit 27 handler bytes. From the actual linked branches, the
current eager order costs 40/44 or 44/40 generated clocks; keeping the
then jump and placing the else arm just before the join costs 43/41.
No compared branch crosses a page. See
[AR-P6](00-ambiguity-register.md#ar-p6-runtime--t-152-placed-join-order).

The latter exact PRG has SHA-256
`37fa8ac7f26e3a376f098a501ae48245026c55a3a00d63e87e2f3b0dbcddf79e`.
It reached the real installed NMINV at `$0A47` on both arms on all four
VICE profiles, eight serial executions (one arm per emulator session).
At `$FE43` the stacked resume was `$096E` with P `$22`; KERNAL dispatch
preserved the hardware-frame depth. Each run saw one `$DD0D` load, then
the branch-specific `$C001` store followed by `$0410`, same-image CPU
restoration and live NMINV removal back to `$FE47`. This verifies the
strict contrast, not compiler selection, the published peak or the
no-effect boundary for other handlers and arrival schedules.
