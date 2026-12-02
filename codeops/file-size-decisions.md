# File-size decisions

> Written only by the `assess-file-size` skill. One row per file; the newest verdict wins.
> **CodeOps Artifact Schema**: 1

| Path | Verdict | Reason | Lines | Date |
|------|---------|--------|-------|------|
| packages/compiler/src/semantic/block-index-consumers.ts | keep-whole | One selector-consumer walk shares per-body value state and call paths. Terminal-consumer checks already have a separate module; splitting the walk would expose its private state. | 779 | 2026-12-02 |
