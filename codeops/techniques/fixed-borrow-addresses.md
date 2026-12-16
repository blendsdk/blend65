# Technique: fixed addresses for borrowed parameters and result destinations

> **Status**: Proposed · **Studied**: 2026-12-16 (source reading only; Oscar64 1.32.273, LLVM/llvm-mos
> `main` as fetched that day, cc65 2.19)

## Problem

A record or array parameter is a zero-copy borrow, and a record result goes to a caller-owned
destination. Both reach the callee as 2-byte addresses that the callee loads into a zero-page pointer
and uses through `(zp),Y`. When every caller passes the same statically placed object (a placed
global, or a local in a non-recursive caller's static frame), the address is a compile-time constant:
the pointer setup, the `LDY #n` per field and the indirect accesses are pure overhead. An expert
writes `LDA object+1` directly.

## Blend65 today

Witness (not from any workload): `stepped(p: const Point, heading: byte): Point` with four
direction branches, called once from `main` with locals `start` and `next`.

| Mode | `stepped` code bytes | PRG | Function storage |
|---|---:|---:|---:|
| `none`, `balanced` | 273 | 1,032 | 30 |
| `speed`, `size` | 266 | 1,028 | 28 |

Each branch reloads the parameter home into `$02/$03`, reads fields with `LDY #k; LDA ($02),Y`, and
writes the result with `LDY #k; STA ($04),Y` through the destination pointer.

A narrow form already exists: optimized candidates use a placed global array's label for a borrowed
array parameter (for example `LDA #<bitmap`). It does not cover records in a caller's static frame or
result destinations, and the existing form adds a counter copy through two temporaries per loop trip
(a measured `size` regression against `none` in one routine: 434 B against 359 B).

## Comparative evidence

| Compiler | Where | How | Preconditions / limits |
|---|---|---|---|
| Oscar64 | `GlobalOptimizer.cpp:843–871` `ReplaceParamConst`, facts `:1496–1540`, used `:1039–1049` | If every call site passes the same constant, the parameter is replaced by the constant and the body is folded; otherwise a value range may be recorded | Simple types only (integers, enums, pointers); address of the parameter not taken; not virtual or called through a function variable |
| Oscar64 | `InterCodeGenerator.cpp:4738–4778`, `4910–4927` | When inlined, `return` writes straight into the caller's destination and the pointer parameter becomes the caller's address | Inlining heuristics (not read) |
| llvm-mos | `MOSStaticStackAlloc.cpp` (static frames), LTO internalisation | Non-reentrant functions get static frames, so locals have link-time addresses | Address-taken or externally visible functions and anything reachable from an interrupt are treated as reentrant (`MOSNonReentrant.cpp:68–133`) |
| cc65 | — | No equivalent | — |

## Match / applicability

- A borrowed parameter (or the hidden result destination) whose value at **every** call site,
  including calls from interrupt handlers, is the same statically placed object, with a fixed offset.
- Several distinct objects: keep the pointer, or specialise per object (one body per object) only
  when the byte/cycle frontier says so; never by default.

## Blend65 constraints

- Recursion is forbidden, so caller frames are static (FN-6); the address is final after SFA closure,
  so the rewrite must happen where SFA homes are known, or carry a symbolic home reference.
- Zero-copy borrow semantics (FN-3) are unchanged: the callee still reads the caller's object, only
  the addressing mode changes; MMIO order and count are unaffected.
- Interrupt domains: a routine reachable from main and a handler must agree across both domains.

## Profitability

Saves the pointer setup per entry (about 10 B / 12 cycles) and turns each `(zp),Y` access (5–6
cycles, plus `LDY`) into absolute (4) or zero-page (3) access. Specialisation for several objects
duplicates the body and can lose on bytes.

## Counterexamples

- Two callers passing different objects: no constant.
- A call through a function value: the call sites are not all known.
- A parameter whose address is formed and passed on: the pointer itself is observable.

## Witness and oracles

Non-workload program: two routines each borrowing a placed record, one called with one object, one
with two objects. Behaviour oracle: field results and untouched neighbours in serial VICE. Assembly
oracle: the single-object routine uses absolute field operands and no pointer setup; the two-object
routine keeps `(zp),Y`.

## Owner

No current task. Proposed: a Phase 4 task beside direct construction (4.2).
