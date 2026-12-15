# Size transforms and requalification: Slither expert-cost recovery

## Overview

Close whatever gap remains after Phases 1–5 with general whole-program size transforms, then
amend and run the frozen Slither expert-cost gate. Decisions: AR-3, AR-4, AR-6, AR-14.

## Proposed Changes

1. **Measure first.** After Phase 5, diff every Slither routine against the expert reference and
   attribute each remaining byte to a defect class. Each attributable class gets its own witness and
   fix under the same rules; no Slither-specific code. A remaining gap that cannot be beaten yet is
   met and filed as a GitHub issue with the measured delta and the path to the win (project rule).
2. **Frozen test amendment (AR-3, AR-4, AR-14).** In the developer-validation worktree: gate
   `balanced`/`speed`/`size` against the expert limits; `none` keeps behavior checks; charge each
   routine its helper closure (code and tables) and every home it uses, including shared overlay
   homes; count each physical byte once in totals; keep every limit; add controls showing that
   moving work into a helper or sharing a home cannot hide cost. The exact diff is shown to the user
   and approved before it is applied.
3. **Requalify.** Run the amended gate and the Slither VICE replay in every mode; update the
   developer-validation DEF-7 row. The final compiler pin and `W10172` sites go to the user.

## Testing Requirements

ST-21, ST-22.
