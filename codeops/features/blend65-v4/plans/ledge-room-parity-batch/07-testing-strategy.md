# Testing strategy

The [parent testing strategy](../ledge-room-expert-parity/07-testing-strategy.md)
owns the frozen inputs and named controls. Tests for a production batch are
selected after its exact scope is approved. The independent specification
author receives these input/output obligations, scope and public interfaces,
without candidate code, implementation plans or internal CFG descriptions.

## 🚨 Specification Test Cases

| Case | Input → expected result | Authority |
|---|---|---|
| ST-1 | Unchanged public Room `size` and frozen expert input → reassemble correct control digests and complete lengths. A promoted public image is strictly smaller than its predecessor with separately feasible retained recipes. Eventual frozen ST-10 demands at most 1,106 B, counting header and fill. | LR-1/3/4; AR-2/6 |
| ST-2 | Feed `$1F/$1B/$17/$13/$0F/$0B/$07/$03` at joystick port 2; check the sampled direction/fire bits and exactly one foreground `$DC00` read per directed update. Opposite directions cancel, either bound prevents further movement, and held fire never re-launches. Fresh fire moving from 11 to 10 at row 17 uses pre-move support; from 10 to 11 does not jump before reaching the ledge. Gravity uses the updated column. | Room source 124–149; parent ST-01/02; AR-5 |
| ST-3 | Fixed 28-update win → token erased and SID gated on collection, SID ungated on next update. For C1, fork after collection on update 12: neutral on 13, fresh fire on 14, then neutral. Column stays 13 and feet on 14–21 are `16,15,14,13,14,15,16,17`. Trace one erase then `$D404 ← $11` on 12 and `$D404 ← $10` on 13; no second erase or SID-control write through 21. Four seeded controls distinguish no token, token at wrong column, token while airborne at the gate and grounded win. Seventeen right updates with no fire exercise collision reset against the moved enemy; neutral play observes both turns and animation order. After the winning border write no further foreground sample or device effect occurs during the terminal loop. | Parent ST-01/02, earlier four-exit replay; Room source 124–227; AR-5 |
| ST-4 | Known startup/canary state, with stock entry and a retained latch-444 NMI → capture source and order preserved, all nine initial world values correct at first publication and retained NMI acknowledged/routed as before. Drawing → exactly 1,000 ordered screen/color pairs, 40 ground and 5 ledge stores, preserved canaries, and live row counter controls 40/16. | Parent ST-02/09; AR-5 |
| ST-5 | Actor byte-coordinate controls at 28/29, 60/61 and 253/255, and seeded sibling bits → exact modulo coordinates and ordered X/Y and `$D010` accesses for both slots with siblings preserved. Separately seed `animationFrame = 256 − spriteBlock`: first pointer wraps to zero and the second is 2. If pointer arithmetic changes, also seed `$FE − spriteBlock` to distinguish second-pointer overflow (`$FE/$00`). Existing debug availability and mutation coverage follow AR-4. | Parent ST-08; `test/rd06/actor-publication-vice.spec.test.ts` and `actor-publication-wrap-vice.impl.test.ts`; AR-4/5 |
| ST-6 | A calibrated native trace on the proposed linked image → four distinct accepting line-251 reads before each foreground `$DC00` sample in the fourth accepted frame. Fully covered active-wait stock IRQ can excuse only its own missed window; duplicate accepts, partial coverage, unexplained gaps within or between groups, or truncated inputs fail. | Parent ST-03, AR-7 and 7.3.3; AR-5/6 |
| ST-7 | Eight example inputs × the four existing modes → all outputs except Room `size` byte-identical after production. A variant invalidating a selected proof passes earlier prerequisites, reaches the intended refusal, and publishes the named feasible fallback. A separate injected invariant failure publishes nothing. Independently assembled cost and public PRG agree. | Parent ST-06/07/10; AR-2/6 |
| ST-8 | Affected private values at source-visible points → resolve the actual advertised location and obtain the source values after token collection and ungate, at both enemy turns, and for player column immediately before and after the collision reset on update 17 (`21 → 4`). Check validity over the advertised ranges, not just at publication. A hand probe checks its proposed mapping, not compiler debug output. | AR-4/5; Room source 124–200; current [debug evidence owner](02-current-state.md#existing-implementation) |

## Test slices and commands

| Slice | Task tier | Acceptance |
|---|---|---|
| Controls and pricing (ST-1/7) | Public CLI builds and strict independent ACME 0.97, with decoded relative targets and complete files. Use `acme --strict-segments -f cbm -o <prg> -r <report> -l <symbols> <listing>` with literal argument boundaries. | Existing cost-reversal and private-frame-size integration checks, 32-output matrix, isolated unchanged ST-10. |
| Frame and drawing (ST-2–4) | Existing source-derived inputs and serial exact-hash controls; new RED case for each selected, separable public behavior/cost path. | Public Room `size` journey and affected input/row/startup VICE controls. Probe-specific verification uses the parent native protocol. |
| Actor and cadence (ST-5/6) | Pin-free direct replay of the exact probe hash, then the actual public candidate independently before any winner edit. | Stock and retained entry plus [calibrated native traces](../ledge-room-expert-parity/03-01-reference-and-measurement.md#measurement-and-pin); protected actor tests after exact approved edits; fresh final-artifact run for 7.3.3. |
| Private evidence (ST-8) | Source-timed reads of the proposed probe mapping or mirror; existing debug validation on the public hash. | Read the locations advertised by the selected public candidate and compare with the independent values. Decline an unsupported projection. |

**Verify (gate):** Apply [parent verification](../ledge-room-expert-parity/07-testing-strategy.md#verification):
`yarn build`, `yarn typecheck`, targeted Prettier, and
`yarn test:changed --dry-run` followed by the affected gate with named
integration, specification and serial VICE files. Direct validated suites
may replace an overbroad selector for the bounded case. If implementation
impact is major or unbounded, run the full project gate `yarn test:full`
once after install/build/typecheck. Do not count skips as observations.

On future promotion, freeze additive `*.spec.test.ts` before production
changes. Require intended RED and independent passing controls. New
`*.impl.test.ts` may cover broken writer, alias, side-entry, layout,
interrupt and certificate cases after public GREEN. Include affected
existing validators; avoid broad rewrites to discover or accommodate tests.

For wrap qualification before oracle edits use the same ST-5 input and
access-order expectations via the existing binary monitor helpers, bound
to the new exact public hash with no incumbent selector/body pin. After
qualification, run the full protected actor cases and verify their native
assertions actually ran on the selected hash. Keep the four-exit cases
active for A2/C1/C3. A public refusal control is non-vacuous only if the
intended guard rejects it; do not count an earlier refusal as that control.
When the guard does not expose a cost rejection row, pair the public
fallback with a directed existing-tier implementation control that
demonstrates guard reach and refusal. Keep invariant failure separate.
Use separate traces for debugger stops and calibrated cadence.

## Tool and evidence boundaries

Run ACME/VICE with explicit argument vectors against contained temporary
inputs. Only trace the defined emulator/fixture devices. Exclude stale
or hidden output aliases; validate tool exit and expected control digests
before interpreting symptoms. Verify no partial or published candidate
on a real invariant failure. There are no new service, network,
authentication, data persistence or infrastructure surfaces.
