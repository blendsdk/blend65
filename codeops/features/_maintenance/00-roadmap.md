# Roadmap: Project maintenance

> **Status**: Done
> **Created**: 2026-10-15
> **Last Updated**: 2026-12-07
> **Progress**: 2/2 tasks (100%)
> **CodeOps Artifact Schema**: 1

<!-- prettier-ignore -->
| ID | Title | Plan | Stage | Status | Depends-on / Blocker |
| --- | --- | --- | --- | --- | --- |
| T-01 | OpenCode-native workflow migration | [Plan](plans/opencode-native-migration/99-execution-plan.md) | Done | ✅ | 6/6 migration tasks; 13 native agents verified and exact legacy files retired. Approved instruction-policy follow-up verified with correctness/security clearance; effort advice is non-blocking and non-secret workflow reads no longer need per-file chat approval. Secret/native/oracle safeguards and compiler progress are unchanged. |
| T-02 | Establish the v4 baseline and start `develop` | [Mini-plan](plans/v4-baseline-and-develop/99-execution-plan.md) | Done | ✅ | 5/5. `main` pins the qualified v4 development build; `develop` integrates measurements. M1 and Boing Ball controls and all five Ledge Room replays passed. npm publication deferred. |
