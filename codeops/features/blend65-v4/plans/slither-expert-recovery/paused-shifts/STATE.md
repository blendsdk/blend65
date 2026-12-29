# Patches 12 to 14: state at the pause, 2026-12-29 20:16

Paths are relative to `R/shifts/`. Nothing is frozen, committed or in the live checkout.

**Patch 12 (constant shifts, 253 net lines), in `tree/`.** Changed: `lower-shift`, `value-bytes` (new), `lower-aggregate-index`, `lower-conversion`, `lower-function`, `lower-scalar`, `lower-state`, `lower-variable-shift`, `machine-types`, `services`, `size-selection`, and three test files. Hashes: `patch12.sha256` (check in `tree/packages/compiler/src`). Compiled copy: `dist-now`.

Compared with patches 10 and 11:
- 673 recorded builds, 90 differ: own bytes `size` -1817, `speed` -659, `balanced` -140; `none` all the same. One worse: `widened-comparison-vice` in `size`, 1165 -> 1171 B (page crossing).
- Units and games, 76 files: the final version equals the measured one. Lander `size` 3811 -> 3472, `speed` 3813 -> 3626 B; `m1` 1558 -> 1548 B. Model 60 runs, 0 different. Planted faults: 14 of 14 noticed.
- Package suite, 623 files: 1 red. `known-values-retry-admission.impl` expects 1606 B and gets 1602; our own test, its other numbers still have to be checked.
- 12 affected host files: 1 red, a FIXED test. `simplified-index-addresses.spec`, three constant offsets, `balanced`: 53 B, at most 51 allowed. Both forms got shorter (696 -> 684 and 682), the one shared by hand by 2 B more.

**Patch 13 (reads in later blocks), in `../later/tree`, compiled `dist-13`, on top of 12.** Units the same, lander `size` -3, Boing Ball `size` -4 B, model 63 runs, 0 different. Recorded programs: 608 of 946 built, in `record13/built.jsonl`. Its own suite and host files have not run.

**Patch 14 (MC-4826), in `../loopvals/tree`, on top of 13.** Builds; units -22 B in `size` and in `speed`. Games in `size` -22 to -32 B with 13, measured before the last two changes. After them only `m1` in `speed` was built. Planted faults: 2 of 12 run, both noticed.

**Open, in this order**
1. The 2 bytes in the fixed test. Proposal: in `block-registers.ts`, copy `lda m; sta n` through X or Y when A holds a value. Not written.
   Then 12 changes: its recorded builds, units, games, suite and host files run again, and so does the run of 13.
2. For 12: the retry test, the 23 emulator files up to the emulator (`tools/dry.sh`), build time, points 3 and 5, the patch file (`tools/patches.sh`), freeze.
3. For 13 and 14: the rest of the measurements, each on its own.

**Continue** the run of 13 as it is now, 338 left (only useful if 12 stays as it is):
`cd codeops/tmp/runtime-a2a0a0db-0fac-4778-9c48-d96aaa672035/shifts && NOW=dist-13 BASE=dist-now KNOWN=../block-regs/record/built.jsonl,record/built.jsonl ALL=1 OUT=record13 tools/seen.sh 240 3`

The patches in this folder apply in the order of their numbers on `develop` with `git apply`. The draft tests on this branch are red on purpose or wait for work that comes later. Nothing here has passed its reviews or the final run.
