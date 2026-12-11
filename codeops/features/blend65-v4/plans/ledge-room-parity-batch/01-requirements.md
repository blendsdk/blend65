# Requirements delta: Ledge Room parity batch

> **Source**: [RD-08](../../requirements/RD-08-optimization-and-expert-output.md)
> **Acceptance owner**: [LR-1–5](../ledge-room-expert-parity/01-requirements.md#acceptance-for-t-304)

| ID | Delta | Acceptance |
|---|---|---|
| PB-1 | Assess the complete three-batch candidate inventory in one measurement pass. | One durable disposition per item, a reproducible baseline, prices for compatible combinations and a reconciled residual (AR-1/2). |
| PB-2 | Keep measurement and compiler promotion distinct. | One decision packet with [admission evidence](03-02-production.md#one-production-decision). No production change before that gate; no hand image published as compiler output (AR-3). |
| PB-3 | Protect compiler users and the artifact comparison. | Existing modes, public source/manifest, specification, both assembly twins, frozen ST-10, debug and platform obligations follow AR-2/4/5. Proven refusals retain previously feasible recipes; invariant failures follow LR-3. |
| PB-4 | Verify each promoted batch and the eventual combined image. | [Testing strategy](07-testing-strategy.md) under AR-6. Close T-304 and DEF-21 only under [final admission](03-02-production.md#batch-checkpoint-and-parity). |

The measurement result can be a verified reduction proposal, a set of
price-only experiments, or a proved stop. A blocked or unmeasured
candidate yields no claimed bytes. The parent owns any later scope change.
