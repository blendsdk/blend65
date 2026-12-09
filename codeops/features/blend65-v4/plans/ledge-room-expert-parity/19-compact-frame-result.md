# Compact frame prefix: compiler checkpoint

The unchanged public Ledge Room `size` build is **1,371 B**, down **26 B** from
the feasible `f655ab9f` incumbent. The independently qualified expert PRG
is **1,106 B**. T-304 is still **36/37**; the exact, frozen ST-10 fails only
at `1371 <= 1106`. DEF-21 remains open at **265 B**.

## Selected artifact

| Construction | Ordinary PRG / fill | Earlier sheet PRG / fill |
|---|---:|---:|
| Retained byte-update incumbent | 1,409 B / 13 B | 1,397 B / 1 B |
| Sample in Y, original function order | 1,409 B / 17 B | 1,393 B / 1 B |
| Compact instructions, original function order | 1,409 B / 38 B | 1,393 B / 22 B |
| Compact instructions, frame and actor bodies swapped | 1,409 B / 38 B | **1,371 B / 0 B** |

The selected recipe ends in
`:byte-unit-updates:frame-compact-prefix:sprite-before-suffix`. An independent
ACME 0.97 assembly is byte-equal to the exact public image (SHA-256
`43ba0e9568efe57f920adf443cc2c364ebfe9cf6b5994c099bc2402d06f8d45c`).
The complete file has 1,101 instruction bytes, a 12-byte BASIC stub, 256 art
bytes, and a two-byte load header. There is no fill. The independently
assembled 1,397 B incumbent has 1,126 instruction bytes and one fill byte.
The image is 25 instruction bytes smaller with one less fill byte. Zero
page, resident RAM, generated stack, and scratch are **10 / 1,450 / 6 / 0 B**.
The unused sample stage keeps its original certified zero-page home; the
debug sidecar identifies its exact source value as unavailable there.

| Linked extent | Actual range |
|---|---|
| Frame update, 112 B | `$0B8B–$0BFA` |
| Terminal loop | `$0BFB–$0BFF` |
| Unchanged sprite sheet, 256 B | `$0C00–$0CFF` |
| Actor publication, 90 B | `$0D00–$0D59` |
| Module globals | `$0D5A–$0D62` |

The independent decode verifies `LDY $DC00; LDA $0D5B; STA $0A; STY $08`,
followed by the original calls, now at `$0A9A/$0B47`. The one input read and
the argument write are on their original sides of the feet capture. The
pointer tail keeps both reads of `$0D62`, then stores `$30/$31` and `$32/$33`
to the stock screen pointer table in bank zero. The startup instructions
are unchanged except for 67 low operand bytes relocated by −26. Differences
in taken branch page penalties are bounded: seven affected machine
addresses in the incumbent vs. five in the selected image. Each adds one
cycle when that branch is taken. Whole-program timing is **Unknown**.

The C and Rust comparison is the same unsigned `byte > 0` predicate as
`byte != 0`. On NMOS 6510, `LDA` followed by `BNE` consumes only Z; it no
longer sets C like `CMP`. The proof checks A/N/C through continuations,
including calls and returns, and rechecks every earlier T-309 window after
the final placement. Reusing an EOR equality result leaves both collision
stores in their original order. The four-instruction store path becomes
three instructions, **10→8 B** and **12→10 nominal CPU clocks** (excluding
the branch). The zero-load merge carries each original one-byte device
association and keeps the separate producer positions of a word template.
The pointer observer proves the one incoming zero-producing edge to `TAY`
and still checks both actual NMOS bus addresses.

## Exact runtime

Serial stock and latch-444 VICE traces of the exact incumbent and public
winner match **122 timed captures, nine initializer stores, 2,164 ordered
device effects, eight input handoffs, and 108 actor events**. The actor
events include both phase reads on all nine publications. Each of the
eight samples follows four accepted line-251 waits and occurs in the
fourth frame. In both runs, one traced stock IRQ covers the missed physical
frame 160 from before clock 3160773 through after 3160835. The same poll
remains active on both sides, satisfying AR-7. The retained NMI enters at
SYS +466, writes DDRA `$87` at +487, and the resumed compiler entry
captures `$87` at +505 and writes `$84` at +515. Separate dummy-access
runs confirm **45 read/store pairs** with X exiting at **40/16**; the live
word-exit witnesses are also green in `none` and `size`.

The 28-update win passes in the selected build. In separate directed
incumbent/winner runs, 16 right inputs produce ordinary movement; update
17 resets the column to 4, then clears the jump step before publication.
With a subsequent `$80` jump count, neutral input gives column/feet/jump
**4/19/127**. The actor-wrap VICE test still changes the phase between the
two reads and checks both pointer bytes and their order.

| Exact winner trace | SHA-256 |
|---|---|
| Stock | `d08d15c843fca87add7fca2530b7e575fc327ac5b6123ca3e7dd506eb2242d04` |
| Latch 444 | `52dc7b2e0637f19554c715e6e89da9f5f141bc47dbccc9acf4bb8526cc1fa2b3` |
| Row bus | `f8978d8a3f8a2ff3befce2a6a34f8bf3731a3689542cd4fb1992a118c29d9b9d` |

**VICE-verified / hardware-unverified.** Physical timing, unrestricted
external interrupt completion, and aggregate hardware stack bounds remain
unknown. `none`, `balanced`, `speed` and the historical twin retain their
exact prior bytes. Spec 4.0, example source and manifest, and ST-10 stay frozen.

## Verification and approvals

The independent public spec failed first only at `1397 < 1397`. The exact
oracle approval, “yes, you may, make it shine,” applied to appending one
independently closed successor to the cost fixture, retaining all eight
existing contestants, and changing the public winner assertions in the
cost and actor-wrap tests. The 1,397 B incumbent keeps its entry and the
new winner must strictly beat it. This approval has been used.

Independent correctness, SFA/ABI, platform and emitted-code reviews examined
the bounded changes. The fixes cover conflicting word producer positions,
the exact unavailable debug stage, profile-owned joystick address, and
carry surviving a saved-guard return and a second call. The reviewed
artifact remains the 1,371 B binary; exact ACME reproduction after review
fixes ties the runtime evidence to that result.

**Task verify:** `yarn build`, `yarn typecheck`, targeted Prettier, compiler
continuation / frame / actor / screen / saved-input / guarded-use tests,
public frame-size and debug witnesses, sprite cost and coordinate tests,
byte-update / screen / player / actor integration tests, and serial Room,
reference, actor wrap, and screen/player VICE tests. This uses exact affected
paths: the default selector classifies the shared test fixture as unknown;
its two importers, sprite coordinate demand and sprite cost reversal, are
both exercised. The frozen isolated parity result is recorded separately.

The bounded checkpoint covers 79 distinct compiler cases, 41 distinct
integration cases, 41 serial suite cases, two directed collision controls
and six trace runs. Final public checks and independent assembly reproduce
the exact replayed bytes.

Authority: Spec 4.0 chapters 04, 06 and 15; Expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, `mos-6502-family.md#status-flags-as-dataflow`,
MOS-PGM-1976 and CBM-C64-KERNAL-03. PAL 6510/6569/6581, CIA model 0, stock
KERNAL 901227-03, ACME 0.97 and VICE 3.10.
