# Phase 3 — Unreachable cooperative restoration

Baseline: `cc222603`, tree `1002719280e35a73f5ad1ae6db8d6b349f0aacda`.
Authority: Specification 4.0, Appendix C64, and expert `2.0.4` at
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`. Both artifacts use
`c64-pal-prg-kernal-6581`: NMOS 6510, PAL VIC-II 6569, SID 6581, CIA model 0,
KERNAL 901227-03 and bank 0. Tools: ACME 0.97 and serial VICE 3.10 `x64sc`.

The first Phase 3 checkpoint omitted the frozen Phase 2
`vic-sprite-prefix-placement` test. The original test passes on `cc222603`
and fails on `a64185fc` at `code.startup.restore`. The user approved the
exact selected-restore assertion change in [AR-9](00-ambiguity-register.md).
The approved oracle expects no restore interval in the selected PRG and
preserves the executed-entry, layout and cost checks. A separate test checks
nonempty restore instructions in the loaded extent of the actual feasible
earlier-sprite candidate returned during normal build selection.

## What changed

An optional full-entry trial combines source nonreturnability with an independent
walk of the selected instructions and block edges. A helper `RTS` resumes the
caller. Only a proved terminal callee cuts its continuation. The proof checks
initializer actions in startup order and declines unmodelled transfers or external
callable and interrupt roots. Only dead edges to the restore partition are removed;
all seven Ledge Room helpers and the existing singleton path survive.

The canonical build remains the proof reference and fallback. The full-restore
optimized artifact remains feasible under its own ID. Public closure checks the
trial independently and compares its final size and resources under the existing
objectives. A typed two-helper control wins when the removed bytes shorten the
load extent. With live data fixed at `$1800`, both forms still load through `$1801`;
the 4,099 B full-restore incumbent wins the tie. Returning, raw-observer, installed
IRQ/NMI and startup-call fallback controls retain full restore. A trial-only
startup-state fault returns `COMPILER_LAYOUT`, keeps the prior PRG and publishes
no generation.

## Public artifacts and closed costs

| Mode | PRG | Loaded image | Resident RAM | ZP | Generated stack | Scratch | Selected form |
|---|---:|---:|---:|---:|---:|---:|---|
| `none` | 2,335 B | 2,333 B | 2,424 B | 2 B | 6 B | 0 B | Direct control, unchanged |
| `size` | 1,857 B | 1,855 B | 1,950 B | 10 B | 6 B | 0 B | `Direct/Original/full:dead-restore` |
| `balanced` | 1,857 B | 1,855 B | 1,950 B | 10 B | 6 B | 0 B | Same size-quality baseline |
| `speed` | 1,857 B | 1,855 B | 1,950 B | 10 B | 6 B | 0 B | Same size-quality baseline |

SHA-256: `none` `c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327`;
all three optimized modes `3dd61be42651466b8dcb0244321fdbb2a1549587fecd0fb4873b60e3899b6262`.
The 2,375 B ordinary Direct and 2,183 B earlier-sprite full-restore forms remain
separately feasible. Closed still declines at the executed startup comparison.
`program.entry-to-return` remains `unknown` in all modes; no timing win is claimed.
The best production size remains **751 B above the 1,106 B ceiling**.

### Exact change versus the 2,183 B incumbent

Both public assembly files reassemble byte-for-byte under ACME strict segments.
The full-restore incumbent has PRG SHA-256
`4de39926a6046390af400a11f35e32b37b323458cd74e4e7965396251a0edf60`.
Ranges below are half-open.

| Component | Retained | Omitted | Change |
|---|---|---|---:|
| Startup entry | `$080D–$09A7` | `$080D–$09A7` | 0 B |
| `main` | `$09A7–$09EE` | `$09A7–$09EB` | −3 B |
| Seven helpers | `$09EE–$0E1B` | `$09EB–$0E18` | 0 B |
| Loaded fill | `$0E1B–$0E40` | `$0E18–$0E40` | +3 B |
| Sprite art | `$0E40–$0F40` | `$0E40–$0F40` | 0 B |
| Restore | `$0F40–$1086` | absent | −326 B |
| Nine initialized globals (written by startup) | `$1086–$108F` | `$0F40–$0F49` | 0 B |
| Platform snapshots | `$108F–$10C9` | `$0F49–$0F83` | 0 B |

The dead `4C 40 0F` at `$09EB` was a `JMP` to restore. The same 149
startup instructions occupy 410 bytes. Only the targets of the 58 private
snapshot cells and the nine one-byte global initializers change, retaining the
same symbol/offset pairs and operand widths. All nine affected application JSRs
still target their corresponding helpers. The 105 changed numeric application
storage operands resolve to the same storage interval IDs and offsets. All
relative branch encodings match; the taken branches at `$09F2→$09EF` and
`$09F8→$09F5` lose a page penalty, and the one at `$09FE→$09FB` gains one.
The local expert shape incurs zero loaded restore bytes and zero executed restore
cycles. The whole-program gap remains open.

## Serial native evidence

The two exact public images entered `SYS` at clock 2,970,597. In both stock and
retained-NMI (CIA2 timer latch 444) runs, 122 startup events match in order, register
and status state, address and value (private snapshot slots paired by offset), and
elapsed clocks. Stock DDRA observed `$A7→$A4` at +456/+466 clocks. The retained
handler wrote `$87` at +487; the compiler then observed `$87→$84` at +505/+515.

Each pair matched 2,164 ordered neutral application effects, including the 2,000
independently expected source-order screen/color writes. Both sprite art
selections retain the same address and bytes. Eight joystick samples each follow
four observed waits and occur in the fourth accepted frame. Only frame 160 was
missed. Its line-251 observation window was `[3160773,3160836)`. Stock entry/tail
clocks were 3160697/3160903 with the same `$09DA` foreground poll at 3160681/3160918;
under the retained-NMI seed they were 3160699/3160905, with the same poll at
3160683/3160920. The traced `$FF48 → $EA31 → $EA86` stock IRQ covers the whole
window in each artifact and run. The later samples can shift by up to seven
clocks within their accepted frame. External firmware timing/stack and physical
hardware remain unverified.

| Seed | Retained raw trace SHA-256 | Omitted raw trace SHA-256 |
|---|---|---|
| Stock | `2bc743946fe1a1610c2c341348aca5f59f221f25425f9cc863395f20f5f84db6` | `b489f29bf1c3f37d9251cc78241f4621424a60a29b847e300622866398c8e3ed` |
| Latch 444 | `697737d1d67e6fb16356c0497a514d00ada4ab12afd6caff5cdd26a5098aafe6` | `cf5cfe0e7a38fa09abb9cb5fa31e2db25923c4d28a50dfe79efe7ac279f07607` |

## Tests and review

- Independent, frozen ST-04 SHA-256
  `edfcb8668cea70fbbd7d0948bc17dfcefecedbb53774d9648790ef18fbf42cd4`:
  three restore/admission failures and 27 controls passed on the baseline;
  final 30/30.
- Independent, frozen ST-05 SHA-256
  `a131e7ec88031d61071b2132d36d8574fcf995da275c5d2f6ce3f1d66a7b9204`:
  one restore-presence failure after runtime checks and six controls passed on
  the baseline; final serial 7/7.
- `yarn test:changed` with both frozen files, the Restore slice and
  `test/measurements/ledge-room-vice.spec.test.ts`: 2,489 compiler passes (two
  existing skips), 41 integration and 16 serial VICE passes. The latter covers
  all four public winning playthroughs and the historical twin. After the review
  guard and terminal-fault test, both directed machine files passed 26/26, all
  five optional packed layout tests passed, and build/typecheck passed.
- The unchanged RD-08 acquisition and exact-output pins passed 15/15 after
  the guard. The saved-output suite also passed 17/17 with serial VICE.
- The approved Phase 2 oracle, SHA-256
  `7dd7e3a7c26b8fe55c59123ace08259ec5b4c1530d2ec64b57281f1ffef64536`,
  fails on the retained-restore baseline with one interval where zero are
  required. It passes with both the 30-case sprite admission suite and the
  30-case dead-restore public suite on the current compiler (61/61).
  All six packed-layout implementation cases pass, including the new
  retained-code check. Serial VICE passed 12/12, including the caller and
  firmware controls and unchanged hashes for all four public winning
  playthroughs and the historical twin. No compiler code changed in this
  correction. Independent review cleared the oracle scope and retained-code
  check.
- The ABI review challenged a synthetic inline `BNE` bypassing a terminal call
  to a restore edge. The mutation failed on the pre-fix walk. The fix declines
  inline relative transfers before analyzing calls; fix-only review cleared
  the graph and incumbent handoff. The correctness review found stale JSDoc
  on the singleton-only restriction and the documentation was corrected.
