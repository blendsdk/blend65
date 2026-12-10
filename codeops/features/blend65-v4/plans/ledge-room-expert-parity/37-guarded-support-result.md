# Guarded `supported` (AR-20 / AR-24): result

The public Ledge Room `size` build is **1,219 B**, down **12 B** from the
independently feasible 1,231 B incumbent (`88c727f4`). The frozen 1,106 B
expert ceiling is still **113 B** lower.

The compiler tests the already-saved fire state first. Held or released
fire and an active jump skip the support call. A fresh press with zero jump
steps tests support on the **pre-movement** column. When that test succeeds,
the compiler writes the same jump count before the horizontal decisions
(AR-24). Those paths can read only the saved input and the ordinary column;
no alias, call, raw access, ordered effect or interrupt can see the moved
store. This is the ordinary as-if rule a C or Rust compiler can apply to
proved non-volatile values. The previous-fire store and gravity still
follow movement. There is no source or language change.

The source and symbolic proofs refuse another entry, a surviving support
use, an observed early store, or a call that could write, trap or fail to
return. Binding retains the support home but exposes no debug location.
The final observer checks the saved sample, call, horizontal paths and
early store; Y carries the original fire Boolean through movement to its
unchanged consumer.

## Exact cost and runtime

Independent ACME 0.97 matches the public PRG:
`8d96427cc4f8c6d809c9628de34b9799347611103320d0abf1e890631947c354`.

| Cost | Incumbent → successor |
|---|---:|
| Complete PRG | 1,231 → 1,219 B |
| Code | 961 → 949 B |
| Load header, BASIC stub, sprite sheet, fill | 2 / 12 / 256 / 0 B each |
| Resident RAM | 1,306 → 1,294 B |
| Reserved zero page, generated stack, scratch | 10 / 6 / 0 B each |

`movePlayer` shrinks by 12 B. Its nominal path savings are 15–54 cycles,
including the removed support call where applicable. Branches in that
routine stay within one page. Two of `moveEnemy`'s old page penalties
disappear; its one remaining crossing is `$0C02 → $0BE9`. The poll,
startup captures, sprite sheet at `$0A80` and foreground device-access
contract are unchanged. Nominal CPU costs and VICE gameplay do not
establish physical PAL cadence; 7.3.3 remains open for the final PRG.

## Evidence

| Check | Result |
|---|---|
| Independent public spec witness `test/rd06/guarded-room-support-size.spec.test.ts` (`c33c0d59…`, formatting only from `e3309169…`) | RED before production at `1231 < 1231`, GREEN at 1,219 B |
| Build and typecheck | `yarn -s build`, `yarn -s typecheck` pass |
| Directed compiler | 19/19, including 8 new refusal and rewrite checks |
| Mutations | 5/5 caught: crossed read, unbounded leaf, remaining support-home observation, async entry and another entry into the old late fire test |
| Directed host | 6/6: ACME winner/retained incumbent, both frame-evidence files and two public size witnesses |
| Example matrix | 31/32 artifacts byte-identical across eight examples and four modes; only Room `size` changes |
| Serial VICE 3.10 | 43/43 in nine files. The exact 1,219 B PRG completes the 28-update win. Five seeded edge cases distinguish both ledge directions, held/released fire and rising; they check both resulting state and actual floor-call counts. The changing-helper snapshot control still passes. VICE-verified / hardware-unverified |
| Unchanged isolated ST-10 | Fails solely at `1219 <= 1106` |
| Oracle authority | One cost-fixture entrant; cost comparison retains the 1,231 B incumbent; winner selectors advance in actor-wrap and two frame tests. The `supported` debug assertion alone changes under AR-20. |

The unaffected host and VICE tiers were not rerun. Spec 4.0, example source
and manifest, the historical twin and frozen parity oracle remain unchanged.

## Reviews

| Lens | Disposition |
|---|---|
| Design challenge | Early store needed user approval under AR-5/AR-14. Approved explicitly as AR-24, with the original test remaining before movement. |
| Correctness | No findings. Existing oracles retain their assertions apart from the exact AR-10 and AR-20 edits. |
| Semantics and developer experience | No findings. The source remains an ordinary short-circuit expression, with narrow fallback when the new proof does not close. |
| SFA/ABI | No findings. Complete register and status obligations, unchanged static reservations and captures, no false debug location. |
| Platform | No findings in the assembled layout, startup or foreground behavior. Exact physical-frame cadence stays Unknown under TP-001 / 7.3.3. |
| Machine code | No new findings. Direct guarded assembly matches the local expert form. The remaining `moveEnemy` crossing is already [#247](https://github.com/blendsdk/blend65/issues/247); carry-return specialization is a separate unapproved follow-up ([#248](https://github.com/blendsdk/blend65/issues/248)). |

Spec 4.0 and expert 2.0.4, immutable content
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`. PAL
`c64-pal-prg-kernal-6581`, NMOS 6510, stock KERNAL 901227-03,
ACME 0.97 and VICE 3.10.
