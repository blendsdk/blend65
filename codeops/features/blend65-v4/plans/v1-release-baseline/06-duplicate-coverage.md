# Duplicate test coverage audit

Baseline: `10c07e0b`, after the affected-test selector checkpoint. This was an
assertion and fixture audit. It did not rerun or reduce the complete corpus.

## What was repeated

| Area | Evidence | Disposition |
| --- | --- | --- |
| Routine commands | The old selector ran root `fast` before `--host`, which includes `fast` again. The old pre-commit instructions ran `yarn test` afterward, repeating all root host tests once more. | The selector checkpoint removed the duplicated runs. No coverage removal was needed. |
| Lexer positions and numbers | [BOM and Unicode cases](../../../../../packages/compiler/src/frontend/lexer.spec.test.ts#L23) share skipped input, but one checks the full word-literal token stream and the other pins selected line, column and end-of-file coordinates. The [numeric specification](../../../../../packages/compiler/src/frontend/lexer.spec.test.ts#L98) checks full spans and warning text; the [implementation boundary case](../../../../../packages/compiler/src/frontend/lexer.impl.test.ts#L106) adds `65535` and a separated binary spelling. | Shared assertions, distinct failure coverage. Keep the existing cases. |
| Lexer operators | [Specification cases](../../../../../packages/compiler/src/frontend/lexer.spec.test.ts#L165) test operators next to identifiers and comment boundaries; the [implementation matrix](../../../../../packages/compiler/src/frontend/lexer.impl.test.ts#L244) checks every fixed spelling as an isolated token. | The isolated matrix does not cover adjacent tokens or comments. Keep both. |
| Parser header and precedence | The [header specification](../../../../../packages/compiler/src/frontend/parser.spec.test.ts#L611) checks a qualified name and exact spans despite an unfinished body; the [implementation case](../../../../../packages/compiler/src/frontend/parser.impl.test.ts#L307) places a poisoned `0x` token after the header. The [grammar precedence test](../../../../../packages/compiler/src/frontend/parser-grammar.spec.test.ts#L36) checks the syntax tree; [runtime arithmetic](../../../../../test/rd04/scalars-arithmetic-runtime.spec.test.ts) checks executed values. | Preserve lexical-versus-grammar error boundaries and independent execution coverage. |
| Saved-input size artifact | [Library contract](../../../../../test/rd05/input-saved-query-output.spec.test.ts#L10) and [optimizer contract](../../../../../test/rd08/optimizer-saved-output.spec.test.ts#L216) request the same fixture in `size` five times per profile across the audited cases. They repeat the 725-byte and 745/14/759 RAM ceilings. | 20 requests for four target/profile inputs: 16 repeated requests. Keep the distinct no-copy, resource arithmetic, machine-form and runtime assertions. |
| Acquisition size artifact | [Library contract](../../../../../test/rd05/input-acquisition-output.spec.test.ts#L10) and [optimizer contract](../../../../../test/rd08/optimizer-acquisition-output.spec.test.ts#L310) request the same fixture in `size` four times per profile across the audited cases. They repeat the 963-byte ceiling and component stack limit. | 16 requests for four target/profile inputs: 12 repeated requests. Keep distinct scope, effect, placement and accounting checks. |

The two input groups already use
[`cachedBuildProject`](../../../../../test/build-cache.ts#L136), which keys successful
artifacts by compiler output, stdlib, assembler, project contents and options. A
repeated request can be a cache hit: the counts above are **not** counts of actual
recompilations or measured time savings. Each helper call still creates a project
and reads a fresh copy of the detached artifact records.

## Practical conclusion

The verified time win is removing repeated **invocations**, not deleting lexer or
parser cases. Real scoped runs in the selector checkpoint were 47–103 seconds
including the selected builds and, when needed, VICE. The previous complete
checkpoint took about 100 minutes. The
[historical tier measurements](../test-tier-optimization/08-closeout.md#measured-results)
place the largest aggregate cost in VICE, where the independent runtime coverage
matters; those timings do not establish which current VICE files are redundant.

The strongest follow-up, if timing later justifies it, is to share one immutable
`size` artifact per profile **within each optimizer specification file**. That
would remove up to 20 fixture requests across the audited cases while preserving
each assertion and the separate library contract. The two artifact files also
contain distinct runtime and machine-output checks; sharing the size artifact is
not permission to reuse one runtime observation for another. These are frozen
specification files. This audit grants no permission to edit them.

No whole-test deletion was established in the inspected lexer/parser controls.
No existing test, timeout, or assertion was changed.
