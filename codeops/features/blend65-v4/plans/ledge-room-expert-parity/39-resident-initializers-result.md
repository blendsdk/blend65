# Resident initializer stores (#251 / AR-25): result

The public Ledge Room `size` build is **1,215 B**, 4 B below the separately
feasible 1,219 B guarded-support incumbent and **109 B above** the frozen
1,106 B expert PRG. Independent ACME 0.97 assembly matches the public bytes:
`766fe8e9874ae9a026805966c345576cd8383f60890c69028da312c81989bf83`.

| Cost | Incumbent → successor |
|---|---:|
| Complete PRG | 1,219 → 1,215 B |
| Code | 949 → 945 B |
| Header / BASIC stub / sprite sheet / fill | 2 / 12 / 256 / 0 B each |
| Resident RAM | 1,294 → 1,290 B |
| Reserved zero page / generated stack / scratch | 10 / 6 / 0 B each |

Only four `STA abs` instructions in the inline initializer tail at `$0980`
become `STA zp`. Their address/value pairs in order are
`($09,$12), ($07,$14), ($0B,$00), ($06,$04)`. The narrower opcodes preserve
A, flags and every written byte, like instruction selection for a known
ordinary object in a C compiler targeting 6502. The old partition absorbs
the four saved bytes as fill. The existing subset rule moves the 4 B
`finishRoom` body ahead of the same `$0A80` sheet, with zero fill.

The final observer checks the actual placed instruction sequence against
both the canonical reference and the guarded incumbent. It permits only
the four narrowed stores to the certified borrowed bytes. The capture
prefix retains every PC, form and source address. The ordinary layout
moves five private globals and the private snapshot object four bytes
earlier. Their addresses are matched by object and offset. In particular,
the encoded prefix has 58 relocated `platform.startup-state` operands;
it is byte-identical after accounting for those operands.

## Serial native entry replay

| Observation | Stock entry | Retained NMI, latch 444 |
|---|---:|---:|
| `SYS` clock in both artifacts | 2,970,597 | 2,970,597 |
| Matched prefix instruction observations | 134 | 134 |
| Matched ordered initializer writes | 9 | 9 |
| Final CIA2 DDRA | `$A4` | `$84` |
| `SYS` to `main`, elapsed CPU clocks | 550 → 546 | 599 → 595 |

Replay used the [documented seed](09-phase-2-admission.md#matched-retained-nmi-failure)
at `$080D`, the pinned PAL 6569/6581 and stock KERNAL 901227-03 in VICE 3.10.
Each trace records the entire entry through `main` and the selected CIA2 and
NMI events. The retained path enters `$FE43` at `SYS+459` and `$C800` at
`SYS+466`, consumes ICR `$81` once, writes DDRA `$87`, and returns before
the resumed startup writes `$84`. The CPU enters `main` at `$09A7 → $09A3`
with A/X/Y/P/SP = `$00/$2F/$37/$22/$F6` in all four traces. VICE-verified /
hardware-unverified. Exact physical-frame cadence remains a separate
7.3.3 gate for the final parity artifact.

Trace SHA-256, incumbent → successor: stock `03e33d83… → a64eed88…`,
latch-444 `ae65db37… → a1f79cf6…`.

## Interim cadence on the 1,215 B PRG

The native stopwatch measured **21,781 clocks** for the calibration loop
with 20,577 nominal cycles, longer than the 19,656-clock PAL frame. On the
exact 1,215 B PRG, the following traces agree with and without extra execute
checkpoints inside the poll. Use `sidefx off`, `dummy off`, trace `$D012`
and `$DC00` loads, and record `$09C8`, `$FF48`, `$EA31` and `$EA86`.
At the first `$0C55`, seed column 11, feet 18 and two jump steps. The
run spans 24 consecutive complete update groups: 96 accepting `$D012`
reads and 24 foreground `$DC00` loads, all on line 251. Each sample
follows its fourth accepted read by 18 clocks. Two rising paths and
four enemy direction reversals execute.

| Missed frame | Line 251 clock window | Stock IRQ `$FF48` → `$EA86` | Foreground resumes |
|---|---|---|---|
| 160 | `[3,160,773, 3,160,836)` | 3,160,695 → 3,160,901 | `$09C4` at 3,160,907 |
| 226 | `[4,458,069, 4,458,132)` | 4,458,036 → 4,458,242 | `$09C4` at 4,458,248 |

Both misses are covered for the entire active observation window. No
other physical frame is skipped in these groups. The resume trace SHA-256
is `6880c61acceefe1f6aacd44c00252f381cd9fbdf344095f0c5b98449f6d6808e`.
This is bounded current-artifact evidence. Task 7.3.3 still requires the
same check on the final parity artifact.

## Other checks

| Check | Result |
|---|---|
| Public witness `test/rd06/resident-initializer-size.spec.test.ts` | Independent RED at `1219 < 1219`, format-only `c7f94ed3… → e5e40608…`, GREEN at 1,215 B |
| Build and typecheck | `yarn -s build` and `yarn -s typecheck` pass |
| Directed compiler | 17/17 for resident initializer and zero-page resident observers; guard tests cover capture prefix, final address, initializer value and order, and wrong encoding |
| Directed host | 5/5 for ACME cost reversal, both frame-evidence files and the public witness |
| Eight examples × four modes | 31/32 artifacts byte-identical to `9c4a7a7c`; only Ledge Room `size` changes |
| Serial VICE 3.10 | 43/43 in nine files, including the 28-update win on the exact 1,215 B PRG, both fresh-fire ledge edges and the snapshot control |
| Frozen isolated ST-10 | Fails solely at `1215 <= 1106` |
| Oracle authority | New cost-fixture entrant; 1,219 B incumbent retained. The win checks move in cost reversal, actor-wrap and two frame tests under AR-10. The guarded-support VICE assertion still selects the same guarded ancestry. |

Independent correctness, SFA/ABI, platform and machine-code reviews found
no new defects in the bounded change. The machine review confirms the
4 B / 4 nominal-cycle gain is the local expert form. The remaining enemy
page penalty stays on [#247](https://github.com/blendsdk/blend65/issues/247).

Authority: Spec 4.0, AR-25 and expert 2.0.4, immutable content
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`. `spec/`, Ledge Room source and
manifest, both assembly twins and the frozen ST-10 are unchanged.
