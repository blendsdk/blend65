# Narrow post-capture resident initializer stores (#251 / AR-25)

The verified 1,219 B guarded-support build at `9c4a7a7c` remains an
independently feasible candidate. The [complete ACME probe](35-guarded-support-spike.md#separate-initializer-width-probe-251)
is 1,215 B if the existing subset placement puts `finishRoom` before the
sheet, with the same `$0A80` sheet and no fill. The old partition ties at
1,219 B. No placement rule changes.

## Contract

Only the selected direct, full, unreachable-restore startup can use this
recipe. Inline constant initializers supply the same sequence of values
and writes to the four already-certified byte residents. The predecessor
capture instructions have the same PCs, modes, effects and operands
(with existing authenticated private-data relocation). No new access,
transfer, hardware resource or time-dependent operation belongs in the
initializer tail. After the four one-byte operand shrinkages the same
registers and status enter the same main code, at its new linked PC.

Authenticate the actual final instruction list before comparing costs.
Factor the exact tail-width proof so both existing entry observers consume
the same closed evidence. All other entry recipes keep exact matching.

## Execution

- [x] Independent public size test RED at 1,219 B before production changes
  (`c7f94ed3…`, valid load header; only the strict size assertion failed).
- [x] One lowering and final-tail proof, with refusal cases for wrong
  target, value, width, order, capture window or unproved address.
- [x] Size test GREEN and independent ACME byte identity; 1,219 B incumbent
  feasible; all other example/mode artifacts identical; exact AR-10 edits.
- [x] Serial VICE on the exact winner. Trace stock and latch-444 entry from
  `SYS`: captures match in PC, address, order, clock and value; initializer
  stores match in order and value and `main` receives the same CPU state.
  Run affected public journeys; 7.3.3 remains a final parity gate.
- [x] Independent correctness, ABI, platform and machine-code reviews.
  Verify affected gates, record the [result](39-resident-initializers-result.md)
  and commit.

Authority: AR-8, AR-10, AR-11, AR-13, AR-17, AR-25 and Spec 4.0. Active
expert 2.0.4 `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`; PAL NMOS 6510,
ACME 0.97, stock KERNAL 901227-03 and VICE 3.10.
