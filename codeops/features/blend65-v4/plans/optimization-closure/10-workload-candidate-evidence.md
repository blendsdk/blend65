# Workload candidate evidence

## Acquisition — pre-status-save construction

PAL/6581 `size`, strict ACME, same caller and placed snapshot. The
publication pin remains 916 complete PRG bytes / 914 loaded payload bytes.
The first 50 bytes of `c64.input.readInputSnapshot` set up a pointer and
clear fields before `PHP` at `$0AE7`. The scratch contrasts replace
only that initial sequence (plus the final two listed stages where
indicated) and re-place its shortened linked routine.

| Construction | Complete PRG | Loaded payload | Delta | First `PHP` |
|---|---:|---:|---:|---|
| Current public image | 916 | 914 | 0 | `$0AE7` |
| Ten literal `STA abs` stores plus status | 903 | 901 | −13 | `$0ADA` |
| Eight indexed clears ending with `CPY #8`, plus remaining stores | 889 | 887 | −27 | `$0ACC` |
| Ten indexed clears from `Y=$F6` to wrap, plus status | 883 | 881 | −33 | `$0AC6` |
| Wrap clear and consume the second control read directly in `ORA` | 881 | 879 | −35 | `$0AC6` |
| Wrap clear, direct `ORA`, and remove the second control byte's old staging store | 879 | 877 | −37 | `$0AC6` |

The wrap stores visit exactly `saved` through `saved+9`: base is
`saved-$F6`; `INY/BNE` leaves C unchanged. `LDY #7` matches the previous
Y before the final `LDA #2; STA saved+10`, which restores baseline A/N/Z.
The absolute-indexed store's dummy read is ordinary RAM at `$0A94–$0A9D`
for `saved=$0B94`; it is not an extra write. This wrap prefix takes 111
nominal clocks versus 94 in the incumbent. Direct `ORA` plus removal of
the second staging store saves six clocks on the reached path, leaving
an 11-clock increase before the subsequent branch. No retained-arrival
timing or resident-byte qualification follows from the file length.

Serial VICE 3.10 ran the public, `CPY #8` and 879-byte scratch images with
C clear/set on entry and CIA1 available/unavailable, twelve executions total.
All reached the real routine, performed the eleven initial stores in order
and returned the expected snapshot. With incoming C clear, `CPY` pushed
and restored `$35` instead of `$34` on both paths. The wrap plus direct
`ORA` image preserved `$34`/`$35` for both paths and returned through the
original caller. The scratch image at 877 payload bytes has SHA-256
`6a806a4e6669ba08ae2923c88889bcea1d714176076f4de814450b55fdc29e63`;
it matches the expert payload **price** only. The public compiler, exact
resident/stack obligations, native returning `RESTORE` before/during
ownership, `.costs.json` selection, and explicit M1 `size` journey still
need qualification. No protected pin change is requested.
