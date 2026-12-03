# File-size decisions

> Written only by the `assess-file-size` skill. One row per file; the newest verdict wins.
> **CodeOps Artifact Schema**: 1

| Path | Verdict | Reason | Lines | Date |
|------|---------|--------|-------|------|
| packages/compiler/src/semantic/block-index-consumers.ts | keep-whole | One selector-consumer walk shares per-body value state and call paths. Terminal-consumer checks already have a separate module; splitting the walk would expose its private state. | 779 | 2026-12-02 |
| packages/compiler/src/semantic/block-index-terminal.ts | keep-whole | Terminal selector proofs share consumer checks, raw observer windows, and Boolean call facts with the final-layout replay. Splitting would export private proof machinery across those boundaries. | 705 | 2026-12-03 |
| packages/compiler/src/semantic/interrupt-context-proof.ts | keep-whole | One ordered vector and invocation walk shares its worklist, returns, path guards and observer facts. Existing argument, link and invocation helpers isolate independent concerns. | 773 | 2026-12-02 |
| packages/compiler/src/semantic/raw-write-kills.ts | keep-whole | One byte-kill proof shares its place ranges, index bounds, interval math and CFG transfer. Keeping the module avoids exporting internals across its existing consumers. | 734 | 2026-12-02 |
