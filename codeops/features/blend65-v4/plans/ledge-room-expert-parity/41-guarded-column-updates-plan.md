# Update the guarded player column in place (#248)

The right-update branch failed the existing lifetime proof. The paired
ordinary-RAM `DEC zp` and `INC zp` use the already approved AR-13/14
memory form and leave the graph intact. The independent challenge
selected this pair. The exact hand probe is **1,211 B** (`bdab7f91…`)
with the same `$0A80` sheet, zero fill and the same logical enemy page
crossing. Using either form alone adds player crossings. Keep the
1,215 B initializer winner separately feasible.

The two retained unsigned comparisons prove the carry and column at each
update. In binary mode, decrement has no borrow and increment has no
carry, so N/Z/C still agree. A and possibly V differ until overwritten;
the existing continuation walk must prove both unobserved on the final
graph. The final observer authenticates that both `INC`/`DEC` instructions
name the same certified plain resident that the bounds read and that no
other edge can reach either update. The extra old-value write of NMOS RMW
is legal only for this private byte. Each update still costs five nominal
CPU cycles. This is the machine form an expert 6510 programmer would use
once the same ordinary-RAM and status facts are known.

## Execution

- [x] Independent public witness fails solely at `1215 < 1215`
  (`eb5e681b…`, renamed without content changes after the branch probe).
- [x] One exact paired lowering and final check, with refusals for a
  mismatched address, opcode, bound or observable state.
- [x] Public size and independent ACME byte checks pass; exact AR-10
  changes only, other example/mode artifacts byte-identical.
- [x] Verify the exact candidate in serial VICE: both bounds, both
  directions, simultaneous directions, fresh/held fire and startup
  capture normalization under stock and retained NMI.
- [x] Review the final compiler, runtime and emitted-code evidence,
  record the [result](42-guarded-column-updates-result.md) and commit.

Authority: AR-5, AR-10, AR-11, AR-13, AR-14; Spec 4.0; expert 2.0.4,
`0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, PAL NMOS 6510, stock KERNAL
901227-03 and ACME 0.97.
