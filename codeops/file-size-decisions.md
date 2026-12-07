# File-size decisions

> Written only by the `assess-file-size` skill. One row per file; the newest verdict wins.
> **CodeOps Artifact Schema**: 1

| Path | Verdict | Reason | Lines | Date |
|------|---------|--------|-------|------|
| packages/compiler/src/machine/lower-function.ts | keep-whole | One function-lowering transaction shares current block, exact source sites and SFA demands. Sprite proof and emission already live in focused modules outside the driver. | 1366 | 2026-12-07 |
| packages/compiler/src/machine/lower.ts | keep-whole | The selected call graph, initializer sequence and discovered SFA requests share one lowering transaction. The new walk is already extracted and the driver change is only its handoff. | 751 | 2026-12-07 |
| packages/compiler/src/semantic/block-index-consumers.ts | keep-whole | One selector-consumer walk shares per-body value state and call paths. Terminal-consumer checks already have a separate module; splitting the walk would expose its private state. | 779 | 2026-12-02 |
| packages/compiler/src/semantic/block-index-terminal.ts | keep-whole | Terminal selector proofs share consumer checks, raw observer windows, and Boolean call facts with the final-layout replay. Splitting would export private proof machinery across those boundaries. | 705 | 2026-12-03 |
| packages/compiler/src/semantic/interrupt-context-proof.ts | keep-whole | One ordered vector and invocation walk shares its worklist, returns, path guards and observer facts. Existing argument, link and invocation helpers isolate independent concerns. | 773 | 2026-12-02 |
| packages/compiler/src/semantic/raw-write-kills.ts | keep-whole | One byte-kill proof shares its place ranges, index bounds, interval math and CFG transfer. Keeping the module avoids exporting internals across its existing consumers. | 734 | 2026-12-02 |
| packages/compiler/src/services/services.ts | keep-whole | The public drivers share the checked snapshot, cancellation and generation lifetime; isolating the new comparison from its build state would expose private publication inputs. | 1072 | 2026-12-07 |
| packages/compiler/src/services/size-observer-borrows.ts | keep-whole | One address-transport closure shares source sites, layout homes, ABI lifetimes and asynchronous guards. Its sprite-field proof is separate; splitting the closure would export private proof state. | 811 | 2026-12-07 |
| packages/compiler/src/services/size-observer-effects.ts | keep-whole | Raw induction, site classification and coverage use one observer packet. Independent typed-device, raw-layout and retained-cycle proofs are separate; splitting the packet would widen its interface. | 1432 | 2026-12-07 |
| packages/compiler/src/services/size-observer-raw-layout.ts | keep-whole | One physical raw-layout proof binds source sites to actual instruction and bus envelopes. The bounds, certified homes and checked intervals are private to the same walk. | 742 | 2026-12-07 |
| packages/compiler/src/services/size-observers.ts | keep-whole | One final gate authenticates the reference, certificate, source effects, and typed footprints. Specialized checks are already delegated; splitting this gate would export its private evidence. | 719 | 2026-12-07 |
| packages/compiler/src/services/size-selection.ts | keep-whole | Canonical, Direct and placement competitors share the exact lowering, closure, failure and cost owners. Splitting this repair would expose the private placement handoff. | 1216 | 2026-12-07 |
| test/rd05/multi-helper-dead-restore-vice.spec.test.ts | keep-whole | One serial SYS-to-return or terminal witness shares authentic caller setup, checkpoints and cleanup. Splitting would duplicate that calibration or export test-only state. | 307 | 2026-12-07 |
| test/rd05/sprite-coordinate-demand-vice.spec.test.ts | keep-whole | One serial sprite behavior fixture shares the real SYS monitor, status-save and device-effect helpers. Splitting would duplicate calibration or expose private test state. | 315 | 2026-12-07 |
| test/rd05/vic-sprite-candidate-closure.spec.test.ts | keep-whole | One candidate-admission suite; pointer evidence is used by only two cases and shares the same project, frame bytes and artifact guards. A split would duplicate these fixtures or export test internals. | 371 | 2026-12-07 |
