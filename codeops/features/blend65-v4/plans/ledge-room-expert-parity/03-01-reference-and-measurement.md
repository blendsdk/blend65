# Equal-work reference and measurement

> **Parent**: [Index](00-index.md) · **Authority**: LR-1–2, AR-1–4

## Independent reference

Create a separate `test/measurements/ledge-room-equivalent.asm` in phase 1. Its assembly author
receives the [room behavior contract](../../../../../examples/ledge-room/README.md#behavior-contract),
the source for exact operation order, frozen language/platform excerpts, and allowed ACME/VICE
interfaces. The author does not receive generated assembly, candidate code or candidate prices.
The behavior oracle author is separate and receives only requirements and fixture interfaces.
The assembly author and its independent reviewers do not implement or approve the compiler
transformation they will measure. Derive required behavior from the frozen contract; preserve
compiler-specific entry actions only where that contract or a proved observation requires them.
Review the reference independently for equivalence **and** realistic expert output. Pin the
smallest independently qualified complete result before the first production edit. A larger
candidate or an incomplete check cannot raise that pin to close a later gap; a newly qualified
better equivalent expert artifact can reopen it. The historical twin remains read-only.

## Observation boundary

| Phase                | Match or prove                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading and entry    | Stock BASIC `SYS` contract, same 6510 mapping and ordering of `$0001` before `$0000`, low CIA2 DDRA fixed-bank selection without a PRA write, binary arithmetic, ordered once-only initializers, no runtime relocation/copy or additional load. Preserve specified entry/capture obligations, live incoming state and memory semantics. A nonreturning room may omit dead restore bytes; no unsupported conclusion about its entry snapshots follows. |
| Drawing              | Every explicit required MMIO access and the ordered screen/Color RAM stores, including the end fence and valid sprite-pointer table. Preserve device-sensitive dummy reads or prove the actual bus change harmless; final screen alone is insufficient.                                                                                                                                                                                               |
| Playing              | Same joystick observation count and cadence, state transitions and visible art; X then Y then one read and one write of `$D010` per selected sprite operation, preserving other bits; correct pointer publication and SID gate on/off order. Different selector values require same fetched art and no non-VIC consumer observing the difference.                                                                                                     |
| Terminal/other cases | Source's explicit `asm_nop()` event in the terminal loop, no further game updates and no return to BASIC. The returning control is separate and must restore caller state. Check storage/address/flag observations and applicable traps; rule out only facts proven unobservable under the frozen contract.                                                                                                                                           |

Run on the same NMOS 6510, PAL VIC-II 6569, SID 6581, VIC bank 0, I/O and KERNAL visible during
play, same pinned 901227-03 ROM and emulator configuration. Neither side installs a handler or
loads more data. Stock IRQ takes the hardware vector and dispatches through `$0314/$0315`:
36 nominal cycles and six stack bytes through dispatch, firmware acknowledges CIA1 and restores
Y/X/A/status with `RTI`. Stock NMI remains the hardware route via the ROM stub and
`$0318/$0319` (14 nominal cycles and three stack bytes to NMINV); the program neither installs
a link nor disables RESTORE. There are zero new
wrapper/link PRG bytes. Full firmware service time, external aggregate stack/reentry and
physical timing are **Unknown**; do not add known local stack and firmware prefixes and call the
sum a global peak. A resident NMI counterexample is a negative proof control, not a promised
finite external model.

For executed entry, ledger each required capture by source address, order, value and use, including
the caller CPU state, processor port/DDR, CIA2, owned device state and actually borrowed ZP. Seed
distinguishing incoming values and a retained-NMI control that changes the caller's byte between
capture and use; a second read must not pass merely because the unperturbed ROM run reads the same
value. Use the same proof whenever a later allocation changes the borrowed-byte set or capture
sequence. Reset history does not give a no-hook program a new `$FE47` predecessor assumption.

## Measurement and pin

1. Rebuild the baseline through the public compiler API and assemble the independent source with
   ACME 0.97. Keep input, source, options, tool identities, raw `.prg`, ACME symbol/report, hashes,
   expected event script and observed logs together as evidence. Count the complete PRG on disk
   (including its two-byte header); reconcile with loaded bytes, code, BASIC/entry/exit, art,
   initialized data, tables/helpers, branch repair and actual padding. Separately count BSS,
   resident RAM, ZP (including firmware borrowed bytes), static homes, scratch and bounded stack.
   Record that the PRG is the only load and label transfer/setup timing separately.
2. Keep behavior and arithmetic/cost oracles independent. Replay the same external input/state
   paths with stock firmware. Measure start-to-first-publication, joystick **read**
   to completed last sprite pointer **write**, wins and returns where relevant, and consecutive
   joystick sample cadence. Resolve each endpoint by semantic site/symbol plus observed access;
   never require a helper label that inlining could remove. Record exact taken paths and code
   placement, nominal instruction cycles, and VICE elapsed clocks as distinct quantities.
   Identify actual accepting `$D012` reads, the first eligible line 251 occurrence after the
   off-line phase, and the room `$DC00` sample rather than firmware reads. Use unwrapped clock and
   raster phase to assign physical PAL frame IDs. Each sample follows its fourth accepting read
   within that frame. Check physical frame IDs within and across each set of four. A gap is
   legal only for a frame where the next poll was already awaiting line 251, the calibrated trace
   brackets the **entire** line with one stock KERNAL IRQ, and the same poll resumes afterward
   without manufacturing a completion. Every other skipped frame, a duplicate, a late wait,
   a missing read, or an unexplained gap fails even with four completed polls. The sample
   interval is exactly four physical frames plus the count of these individually attributed
   misses (AR-7). Compare matched initial states and report attributed misses and exact sample
   clocks separately; this does not relax an applicable hard deadline or approve altered IRQ/NMI
   scheduling. A trace with inadequate clock or event coverage cannot pass.
3. Before trusting timing, use the native VICE
   [monitor stopwatch and checkpoint log](https://vice-emu.sourceforge.io/vice_12.html) with the
   pinned version; calibrate on a bounded instruction sequence and a span longer than a full PAL
   frame to discriminate wrap. Confirm device, clock units, no reset, matched start conditions,
   checkpoint sampling boundary and sequence counts. Use existing VICE helpers for game behavior.
   For exact ordered effects, arm the native monitor before the SYS entry (not after autostart
   returns control), correlate ordered per-address access events and decoded effective addresses
   with the actual store register values or single-step boundaries, and distinguish application
   sites from firmware and debugger reads. A disposable monitor command file/log can carry both
   observations; a range-checkpoint ID alone cannot reconstruct address and value. Calibrate with
   deliberately transposed addresses and an intermediate wrong value later overwritten; the same
   final memory must still fail. For a dummy read, independently decode final bus cycles and
   distinguish the device consequence with a seeded CIA latch in a control fixture (not a debugger
   read that consumes the latch). Record the sampling boundary. If existing tools cannot establish
   either observation on the matched input path, phase 1 stops.
4. Pin the expert PRG hash and full byte count, source hash, matched obligations, sample inputs,
   timing ranges by path and initial state, resource limits and evidence locators in phase 1's
   durable measurement record. Keep the public-build baseline hash/effect ledger alongside the
   independent oracle so later comparisons can identify changed bytes and paths. A single observed
   update is not a worst case: include calibrated hostile phases or report their coverage limits.
   Continue to enforce the platform and application hard limits and report all relevant deltas.
