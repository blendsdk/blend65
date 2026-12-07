# Phase 2: candidate admission

> **Baseline**: `187ffc33`, tree `2f0547a7e60ecb11eccc3c782f637eebe8b58111`.
> **Reference**: [Qualified 1,106-byte expert PRG](08-phase-1-measurements.md#phase-1-pin).
> **Status**: The candidate failed matched retained-NMI entry validation. The validated
> public `size` remains 2,375 B, 1,269 B above the unchanged ceiling.

## Baseline and separate proof boundaries

The public `size` build emitted 2,375 B and retained the exact canonical fallback.
Before new emission, the unchanged room and the independent minimal pure/mixed test sources
showed the same first rejection for each recipe:

| Recipe | First rejection on the baseline |
|---|---|
| `Direct/Original/full` | Named borrowing needs active Closed recipes and both actual layouts. |
| `Closed/Original/full` | Address transport has no complete named aggregate backing (`&SPRITES`). |

The source `&SPRITES` operation produces a `word` address; the immutable declared backing
is a `byte[4][64]`. Treating the scalar address as a copied aggregate would not prove
the behavior of its only consumer, the pure `vicSpriteBlock` field. In the unchanged room
that field is stored in one private byte and reloaded before the two pointer publications.
The first publication adds the animation bit; the second adds two and the animation bit.
The pure control adds one to the field directly.

A disposable in-memory bypass of the borrowing check, with no public build or publication,
reached the next actual observer. Both pure-control layouts completed with equal loaded
bytes. Both recipes for the unchanged room and mixed control rejected at the existing raw
control-flow/platform boundary. The bypass establishes rejection order only.

A separate geometry-only probe, also without publication, bypassed all final observers.
The unchanged room's direct and closed constructions measured 2,373 and 2,368 loaded
bytes. The sprite payload was `$0F00–$0FFF` in both. The five-byte difference is real
geometry and remains ineligible until the actual observer closes. Neither the pure
control (767 loaded bytes) nor the mixed control (1,151) needs an artificial cost
difference to prove admission. The unchanged room still requires a distinct vector
in the public comparison.

The existing small fixed-loop recognizer produced **zero** facts for the room. Its
exclusive cap is eight, and its update-only block premise does not match these loops'
combined effect and update blocks. The existing guarded-ordinal walker with a raw-alias
callback recovered these upper envelopes without changing the source or any output:

| Site | Recovered envelope |
|---|---|
| Screen clear | `$0400–$07E7` |
| Color RAM clear | `$D800–$DBE7` |
| Ground row | `$0720–$0747` |
| Ledge row | `$06A8–$06B7` (upper bound only; exact lower end is `$06B3`) |

This probe recovers bounds from branch edges. It does not prove a loop's initial
value, update, order, lower end or exact final machine footprint.

## Frozen Phase 2 specification

The independent author's `test/rd05/vic-sprite-candidate-closure.spec.test.ts`
has SHA-256 `bcef86f5b02a3370848d6bd7328aa49a222b4cd26f7b7e525fa34ca00c8342f2`.
The 28 unchanged cases gave **three expected admission failures and 25 passing
controls** on the unchanged compiler. Both added explicit-placement controls
passed in a directed recheck: `$0C00` and `$0F00` deliver `$31` and `$3D` to
sprite zero, identifying the second source frame in each layout. The author
corrected an overly narrow direct-store check before freeze so a matching
store and reload remains legal. The test file stays together: its observations
share one artifact/fixture contract, and the bounded constant-delivery check
is used only by the two placement controls.

Before any emission change, the existing ordered volatile-write VICE witness
`test/rd05/byte-write-forwarding-vice.spec.test.ts` and the existing sprite pointer
witness `test/rd06/vice-sprite-pointer.spec.test.ts` passed **2/2** in serial VICE.
The first covers 257 byte writes and visible machine state; the second covers the
actual pointer store. Neither substitutes for the unchanged-room admission gate.

## Sprite-field admission

The public pure-field recipe is now feasible. Ten focused public checks passed,
including the numeric escape refusal and both placements. Both real `size`
builds selected `Closed/Original/full` in a separate serial VICE probe. The
application `STA $07F8` at `$095B` delivered `$31` for `$0C00` and `$3D` for
`$0F00`, at clock 2,971,050 in both runs. The public tests also reconciled the
64-byte fetched frame with the declared source bytes.

On the unchanged room, both recipes now reach the actual raw control-flow and
platform rejection rather than the address-transport rejection. The public
canonical fallback is still 2,375 B with its Phase 1 SHA-256. Build, typecheck,
and the frozen Phase 2 test digest passed the directed checkpoint.

## Raw and typed effects before new lowering

The two unchanged-room recipes reached the public cost comparison in the working probe. The
word counter proofs keep the existing initialization and updates, including the NMOS
read/old-write/new-write `INC` sequence and its low-byte wrap branch. The second row
proves its own reset, so its effective range is `$06B3–$06B7`, not the original
upper-bound envelope starting at `$06A8`. The Color RAM exception is confined to the
same effective nibble read by the existing zero-indexed indirect store. The typed
observer checks the actual ordered VIC and joystick accesses and both frame-wait poll
branches in each layout; unsupported effect sites still reject the alternate.

| Mode | Complete PRG | Selection | Entry-to-return |
|---|---:|---|---|
| `none` | 2,335 B | Direct control, same Phase 1 digest | Unknown |
| `size` | 2,370 B | `Closed/Original/full` | Unknown |
| `balanced` | 2,370 B | `Closed/Original/full` | Unknown |
| `speed` | 2,370 B | `Closed/Original/full` | Unknown |

Public `size` compared 2,368 loaded bytes for the `Closed` recipe and 2,373 for
`Direct`. The three optimized PRGs share SHA-256
`56bd02e8c69101751f6c00d9cba37f7df1d61f99939a35aecd97f92c0fa61cdf`.
The apparent 5 B reduction is ineligible after the entry probe below. The mixed-device control
passed in all four modes. The unchanged serial
VICE suite passed 5/5 for the four public artifacts and the historical twin.

## Packed failures and selected native evidence

The packed-only invariant test initially failed because the preferred result could
still be returned while an ordinary layout remained feasible. After the typed
handoff, all three packing cases passed: ordinary fallback on rejection, terminal
failure on an injected invariant, and the same terminal failure through public
`buildProject` with no new generation and the previous PRG byte-identical.

The separate stale-selector control replaced the authenticated `$31` immediate
with the valid selector `$3D` for the other placement, leaving the rest of the
closed artifact intact. The original candidate passed; the changed tuple failed
the final producer association before comparison.

An independent review challenged sprite enablement before pointer publication. The
control that enabled sprite 0, waited a frame and then published its pointer was
initially admitted. Requiring publication in the preceding executing block or a
completed straight-line helper made it reject. The temporal and stale-selector
controls both passed, and the four public PRG hashes did not change.

A separate native trace executed the exact 2,370 B public candidate. The first 2,000
stores matched the independent alternating screen/Color RAM addresses and values.
The first player and enemy writes produced `(56,189)` and `(168,189)`, each followed
by one `$D010` read and write. The ensuing `$07F8/$07F9` writes were `$3C/$3E`, selecting
the initial two frames from the placed data. The application joystick sample followed
publication. This focused trace observes one stock startup/neutral path; the broader
interrupted capture and physical-cadence requirements remain final-artifact gates.
Trace SHA-256: `3467aea5b602de58a3b68ba3f139c8190ece324722d799c4b9fd692aad156ba9`.

## Resource and entry requalification

The public closed-cost evidence for the same selected SHA-256 reports nine ZP bytes,
2,461 resident bytes, six generated hardware-stack bytes and zero scratch. The
feasible Direct recipe reports ten ZP bytes, 2,468 resident bytes, six generated
stack bytes and zero scratch. These figures do not bound external NMI or firmware.

| Complete PRG component | Phase 1 public `size` | Phase 2 selected |
|---|---:|---:|
| Header and BASIC stub | 14 | 14 |
| Startup entry | 410 | 405 |
| Application | 1,140 | 1,142 |
| Normal restore | 326 | 321 |
| Sprite data | 256 | 256 |
| Loaded fill | 229 | 232 |
| **Complete PRG** | **2,375** | **2,370** |

The five-byte reduction comes with a changed entry: the selected construction
borrows and snapshots `$03–$0A`; the Phase 1 public and independent reference
snapshot `$03–$0B`. The selected `$02` home has no snapshot. The lost `LDA`/`STA`
pair changes subsequent capture timing. The Phase 1 retained-NMI evidence cannot
be transferred to this artifact. A matched SYS/retained-NMI control is required
under the [entry measurement rule](03-01-reference-and-measurement.md#observation-boundary).

Before the temporal hardening, the affected checkpoint ran `yarn typecheck` and the
[selected gates](07-testing-strategy.md#verification):
1,635 compiler tests passed (two existing skips), 119 public integration tests
passed, and six serial VICE tests passed. After hardening, the build and both
sprite implementation controls passed; the byte-identical frozen ST-06 passed
30/30. These checks did not cover the changed entry-capture window.

### Matched retained-NMI failure

The reference and candidate reached the actual stock BASIC `SYS` at clock **2,970,597**.
In the stock control both captured `$A7` and wrote `$A4`, but the candidate ran the
capture seven clocks earlier. Starting the same one-shot CIA2 Timer A at `SYS`
with latch **444** exposed the difference. The retained handler read and acknowledged
`$DD0D`, cleared bit 5 of `$DD02`, preserved A and returned with `RTI`. Neither
program installed or replaced that handler.

| Artifact | Snapshots | Stock application read → write | Retained NMI: handler write | Retained NMI: application read → write |
|---|---|---|---|---|
| 1,106 B reference | `$03–$0B` | `$A7` @ +456 → `$A4` @ +466 | `$87` @ +487 | `$87` @ +505 → **`$84`** @ +515 |
| 2,375 B committed `size` | `$03–$0B` | `$A7` @ +456 → `$A4` @ +466 | `$87` @ +487 | `$87` @ +505 → **`$84`** @ +515 |
| 2,370 B Closed candidate | `$03–$0A` | `$A7` @ +449 → `$A4` @ +459 | `$87` @ +488 | `$A7` @ +449 → **`$A4`** @ +508 |

Clock offsets are VICE monitor samples relative to the actual `SYS` entry. The
application is preserving the unowned upper bits of its captured DDRA value when
it changes the bank bits. At latch 444 the handler runs before the reference's
read and after the Closed candidate's read. Both execute a single capture with
the expected local instruction order, yet they write different unowned bits.
Application PCs are `$0959/$0961` in the reference and baseline, `$0954/$095C`
in the candidate. The original Phase 1 late-armed control remains valid for the
matching entry pair; arming relative to each artifact's read would hide this fault.

| Retained-NMI trace | SHA-256 |
|---|---|
| Reference, latch 444 | `947745479197a033acc791134c084fa92d3daa678673034a51d453965fe361e4` |
| Committed `size`, latch 444 | `c36efea76752af493b5e310d28124d8987377677f8faf9691f843f28f8d06ef1` |
| Closed candidate, latch 444 | `fba3e96b570e362d10f4392478eff34262b103df030cf58f747518e28f01947f` |

The committed compiler was rebuilt from `187ffc33` in isolation and reproduced the
pinned PRG SHA-256 `f9da076f18d0a81951cb205d35fe9a5ebd4732bd45ee75ff983fb0db3622f2d1`.
To replay, use the [pinned VICE and ROMs](08-phase-1-measurements.md#input-and-tool-identities),
`-console +sound -limitcycles 3050000 -autostartprgmode 1 +autostart-delay-random`,
and arm the monitor before reset with `sidefx off`, `dummy off`, a `$080D` execute
breakpoint, `trace load $dd02`, `trace store $dd02`, `trace exec $fe43`, `trace exec
$c800` and `trace load $03 $0b`. At that breakpoint play back these commands in order:

```text
r A=$12,X=$34,Y=$56,FL=$28
> $03 $11 $22 $33 $44 $55 $66 $77 $88 $99
> $07f8 $61 $62 $63 $64 $65 $66 $67 $68
> $d010 $a4
> $d015 $01
> $d018 $24
> $dd02 $a7
> $0318 $00 $c8
> $c800 $48 $ad $0d $dd $8d $01 $c1 $ad $02 $dd $29 $df $8d $02 $dd $8d $00 $c1 $68 $40
> $dd0e $00
> $dd0d $7f
> $dd04 $bc $01
> $dd0d $81
> $dd0e $19
g
```

For the stock entry control omit the vector, handler and timer commands. This is
VICE-verified / hardware-unverified; external aggregate stack and firmware
completion remain unknown.

### Stop boundary

The best validated `size` remains **2,375 B**. `balanced` and `speed` remain at
2,375 B and the unchanged `none` is a 2,335 B control. The rejected 2,370 B
candidate places the same 256 sprite bytes at `$0F00–$0FFF` as the Direct
construction. Its five-byte cost advantage does not come from moving the sheet.
The existing packing retry targets otherwise distant sheets above character ROM,
so neither layout triggers it. In the Closed candidate, the public memory map
shows contiguous entry and application code from `$080D` through `$0E17`, with
232 bytes of fill before the sheet; that gap cannot hold 256 aligned bytes. A
placement-only win on the validated construction is unproved.

The largest measured category in the incumbent is the **1,140 B application**.
The retained normal restore adds **326 B** and the startup entry adds **410 B**.
These are component sizes, with no additive savings forecast. Phase 3 and the
later lowering tasks remain gated. The plan's early composition exception is for
a correctness-green non-win, so it cannot carry this candidate forward. The
smallest continuation is an equally optimized alternative that preserves the
incumbent's executed prefix, then repeats the latch-444 test before cost comparison.
Any change to capture semantics, interrupt ownership or the general startup
construction requires separate authority.

Independent SFA/ABI and machine-code reviewers confirmed the failure against
the inspected startup and layout code and the reported matched native evidence.
They did not independently replay the artifacts. The startup proof remains
blocked; the packed terminal/fallback review found no issues within its scope.
Expert authority is frozen **2.0.4**, content `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`;
the governing references are the SFA interrupt-route completion gate and C64
interrupt entry/exit contracts (`MOS-6526-1981`, `CBM-C64-KERNAL-03`).

The Phase 2 compiler diff and unchanged frozen ST-06 are preserved in local
stash `c6287f2e2615633915cd57cb3d8f41a0cf057702`, based on `187ffc33`. The
working compiler uses the original committed production code. On that checkout,
`yarn build` and `yarn typecheck` passed, all four public builds reproduced their
Phase 1 PRG hashes, and the unchanged Ledge Room VICE suite passed **5/5** serial
replays, including the historical twin.
