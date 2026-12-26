# blend65 — the Blend65 compiler & toolchain

## Overview

Blend65 is a statically typed 6502-family language and AOT compiler. This checkout
is the clean v4 rebuild. Specification 4.0 and the qualified expert baseline are
frozen. Current implementation ownership is
`codeops/features/blend65-v4/00-roadmap.md`; inherited v3 roadmaps are historical
reference only. Read the active roadmap and selected execution plan before work;
do not infer current capability or readiness from historical closeouts.

## Prime directive — non-negotiable

Every design, diagnostic and behaviour decision is settled by one question:

> **What would an expert 6502 developer, and an expert developer generally, expect this to do?**

Answer it before reaching for an internal justification. Model the answer against how
comparable systems languages behave, and say which ones were compared. Convenience of the
implementation, symmetry with an existing compiler rule, and abstract safety maximalism are
not answers to it.

Two refinements keep the directive from being misread:

- Where the compiler **knows** a fact — a constant address provably covering storage it chose —
  acting on it is what an expert expects, and refusing is a service.
- Where the compiler is **guessing** — an address only known at run time — an expert expects
  their code to build. Guessing is not grounds for refusal.

Blend65 deliberately differs from C where the specification says so, such as proved call targets
and the absence of undefined behaviour. Comparable languages are therefore evidence, never an
override of the specification.

When an existing rule fails this directive, that rule is the defect. Do not propagate it to new
cases for the sake of consistency; raise it as its own unit of work.

<!-- CODEOPS-PROJECT:START -->

## Toolchain

- TypeScript 7.0.2: normal stable `typescript` package, ESM/NodeNext/ES2023, strict.
- Node 22 or newer; Yarn classic 1.22.22 workspaces; no `workspace:*` protocol.
- `tsc --build` and Turbo; Vitest for tests; Prettier for targeted formatting.
- Compiler/CLI builds use TypeScript. Editor packages also use Vite 5.4.21.
- No semantic linter, replacement linter or preview compiler package.

## Commands

Run from the repository root:

- `yarn install --frozen-lockfile`
- `yarn build` — Turbo invokes real package reference builds.
- `yarn typecheck` — checks use fresh dependency declarations.
- `yarn test` — host checkpoint: owned workspace tests, then the host root tier
  (fast + integration, parallel). VICE is not included.
- `yarn test:full` — complete checkpoint: `yarn test` plus the serialized VICE tier.
- `yarn test:fast` — compiler implementation tests plus pure host root tests; no real
  compiler build journey and no emulator. Use this for the inner edit loop.
- `yarn test:integration` — root tests with real public builds/ACME, no emulator.
- `yarn test:vice` — every root test that launches or drives a real emulator; serialized.
- `yarn test:host` — fast + integration root tiers together.
- `yarn test:changed` — affected package tests and exact root test files. Add
  `--include test/path.spec.test.ts` for each affected root test outside the diff,
  `--base <commit>` for committed changes, and `--dry-run` to inspect the commands.
  `--host`, `--vice`, and `--full` explicitly widen the run.
- `yarn prettier --check <files>` — targeted touched-file formatting; do not
  reformat unrelated files.

Verification is impact-based. Use directed tests while editing and one affected
checkpoint at ordinary commits and phase exits. Build and typecheck for the changed
code; the selector prepares current build output before public and editor tests.
Reserve the complete checkpoint for releases and major changes. Markdown/skill-only
changes validate formatting, links, source keys and relevant qualification cases.
Local Linux root tests include ACME/VICE journeys; run emulator cases sequentially.
`BLEND65_FOUNDATION_CI=1` or Windows selects the four foundation/boundary root files in
`vitest.config.ts`; package suites remain complete.
There is no `lint` or aggregate `verify` script. Commands above come from manifests/configuration;
a guidance refresh alone does not establish that build or compiler tests pass.

### Test execution policy (mandatory)

**Do not repeat full suites during routine work.** Run each selected test once at
the smallest scope that proves the change. The full suite remains a release gate.

| Moment | Required command |
| --- | --- |
| Inner edit loop | Directed tests or `yarn test:changed` |
| Normal commit or phase checkpoint | One affected `yarn test:changed` run or the validated plan-scoped check |
| Change that can affect generated execution | Include the affected public build and serial VICE cases |
| Major change, unbounded impact, or production release | `yarn test:full` once after scoped checks, install, build and typecheck |

- Do not chain `test:changed --host` and `test` at a normal checkpoint. Explicit
  wider tiers replace their selected subsets. Unknown compiler impact requires
  the complete gate.
- Verify changes limited to local test selection with the selector contract and
  representative real selected runs. Run those checks directly; do not use the
  selector to decide how to verify its own changes. If the compiler, test
  corpus, and complete runner are otherwise unchanged, reuse the existing
  full-checkpoint evidence.
- For changes that can affect generated execution, including parser and lexer
  behavior, select an affected integration test and an affected VICE test in
  the diff or with `--include`. Record what they exercise and that the VICE
  case actually ran. Missing or inactive witnesses fail closed; widen
  explicitly if impact cannot be bounded.
- A change is not verified by "tests exist"; the impacted tier must actually run and pass.
- Never delete, skip or weaken a test, oracle or VICE journey to make a tier faster. Tiering changes
  when a test runs, never whether it remains in the complete gate.
- The complete VICE tier is serialized and belongs to `test:full`; concurrent `x64sc` instances are
  not permitted.
- Do not report a task complete while an impacted test is failing, and do not use a passing fast
  tier as a substitute for a required checkpoint tier.
- Budget the release gate once for the candidate. A recent full checkpoint took
  about 100 minutes.
- Development gates (user decision, 2026-12-18): for each unit of compiler work,
  run the complete host tier (`yarn test`) plus the affected serial VICE files
  (the unit's own oracles and the emulator files exercising the changed
  behaviour). Run the complete VICE tier once per phase exit and always for a
  release (`yarn test:full`, never reduced). After a change to how optimization
  candidates are selected or costed, also run the emulator files whose programs'
  selected builds changed. Start the emulator part only after the host tier
  shows no new failures. Run the host gate once per unit, after its reviews
  close, never between fix rounds. Implementation agents run their package's
  whole suite before every handoff.
- `yarn test:vice:changed` may replace the affected serial VICE files of an
  ordinary development-unit gate only where it reports every affected file as
  freshly executed. It never replaces the complete VICE tier required at phase
  exits or for releases. Files on
  its reviewed reuse allowlist (`test/m1/vice-reuse-allowlist.json`) may rely on
  their last pass when every pre-launch input is identical.

## Project structure

- `packages/compiler/` — real `@blend65/compiler` project library.
- `packages/cli/` — `@blend65/cli`, `blendc check/build/run` and strict argument parsing.
- `packages/language-server/` — frontend-only language server.
- `packages/vscode/` — VS Code client and bundled language-server integration.
- `packages/compiler/stdlib/` — installed Blend65 source platform library.
- `examples/` — source examples; qualification ownership stays with their tests/plans.
- `test/` — structural and direct import-boundary tests.
- `spec/` — frozen Specification 4.0, never modified during implementation.
- `.agents/skills/blend65-domain-expert/` — frozen expert authority.
- `codeops/features/blend65-v4/` — active requirements and implementation plan.
- `codeops/features/blend65-expert-skillset/` and `blend65-c64u/` — separate owners.
- Other retained CodeOps features and `research/` — historical reference evidence.

Generated `dist/`, `*.tsbuildinfo` and published build artifacts are not source.
Do not hand-edit them. Spec tests are `*.spec.test.ts`; implementation tests are
`*.impl.test.ts`. Frozen authority is never regenerated by workflow maintenance.

### Package and frontend boundaries

The core graph is `cli -> compiler -> jsonc-parser`. The CLI uses the compiler
public export, which supplies load/check/build/run services. Editor packages use
the separate `@blend65/compiler/frontend` entry point. Native user-host qualification
and remaining release gates belong to their roadmap owners; configured CI and
host-classification fixtures are not native host proof.

Frontend/editor owners must never reach backend lowering, code generation,
serialization, packaging or emulator ownership, directly or transitively.
Direct tests in `test/import-boundary*.test.ts` and
`test/rd03-import-boundary.spec.test.ts` enforce actual imports/re-exports and
non-vacuous synthetic graphs. No general linter replaces these tests.

### OpenCode workflow

- OpenCode discovers this `AGENTS.md` and native `.opencode/agents/*.md` charters.
  They are project-owned native V2 definitions, not stock-generator outputs.
- CodeOps policy: `codeops/codeops.json`; dispatch contract: `codeops/agent-routing.md`.
  Specialist briefs and the managed index below support future `analyze-agents` runs.
- Run `analyze-agents` after material plan/domain changes, then `analyze-project`
  to refresh this managed section. `setup-routing` owns specialist creation/removal
  and the specialist index; `analyze-project` preserves that index byte-for-byte.
- Keep new specialist proposals evidence-backed and separately user-approved.
  Do not add roles solely because an agent could be created.
- Layout is nested. Execution checklists own task progress; roadmaps are derived
  summaries. Historical features and archives do not select the next v4 task.
- Specialist coverage: up to date (2026-11-02). No additional capability gap found;
  current-plan inventory is recorded in `codeops/specialist-check.json`.

<!-- CODEOPS-PROJECT:END -->

## Sensitive-path safety

Follow the global sensitive-data policy alongside OpenCode's native permissions.
A dot prefix alone does not make workflow guidance sensitive: task-relevant,
known non-secret agent/skill Markdown, referenced workflow documentation and
CodeOps policy/layout documents may be read without another chat approval.
This does not authorize arbitrary hidden configuration, uncertain files, hidden
writes or changes to frozen authority, qualification or specification-test oracles.
Credentials, environment files, keys, credential stores and aliases to them still
require explicit current-conversation approval of the exact path and purpose.
Never expose secrets or bypass boundaries through shell, Git, another tool or
delegation. Pass the applicable rules to every subagent and generated instruction;
native permission denials remain binding.

## Conventions

### Import & module resolution

- **ES Modules** — `import { x } from 'module'` (ESM throughout: `"type": "module"`, NodeNext).
- **Cross-package:** import from package names — `import { x } from '@blend65/compiler'`.
  Never import from another package's `dist/` or `src/` relative path.
- **Intra-package:** relative imports MUST carry the `.js` extension (NodeNext) —
  `import { x } from './foo.js'`.
- **Type imports:** use `import type { X }` for type-only imports.

### Naming

- **Files:** kebab-case (`foo-bar.ts`); test files `*.spec.test.ts` (spec tier),
  `*.impl.test.ts` reserved for logic tiers (RD-02+).
- **Casing:** PascalCase (classes, types/interfaces) · camelCase (functions/methods) ·
  UPPER_SNAKE_CASE (constants)
- **Modules/packages:** `@blend65/<lowercase>`

### Architecture

- **Large classes (>500 lines):** Split into modules / use composition; prefer pure
  functions and small focused modules over monolithic classes.
- **Compiler responsibilities:** Keep lexing, parsing, semantic analysis, function-storage
  allocation, IR transformation, target lowering, machine optimization, serialization, and
  packaging independently testable. The current pass/class topology is audit evidence, not an
  architecture mandate for the redesign.
- **SFA boundary:** Static Frame Allocation is the sole general model for function-execution
  storage. Before emission it closes over parameters, returns, locals, temporaries, spills, and
  function/helper scratch; no later stage may invent function storage after that closure. SFA is
  not a whole-machine memory manager. Global data, sprites, charsets, images, SID data, target
  alignment/banking/segments, loaders, and artifact placement belong to platform layout/packaging.
- **Aggregate-return direction:** Current v3 E10093/E10120 rejection of fixed struct/array returns
  is expressiveness debt, not a hardware or SFA law. Redesign toward a caller-owned hidden return
  destination closed through SFA, with direct construction/copy elision and complete alias,
  lifetime, nested-call, interrupt-domain, effect-order, and resource proof. Do not add a heap or
  generic runtime, and do not preserve an alien source restriction merely because current lowering
  lacks this ABI.

### Documentation

- **Doc format:** JSDoc on exported symbols.
- **Required for:** All exported functions, types, and public package APIs.

### Grounded options & recommendations

> **Grounded Options & Recommendations** — follow the always-on directive in the coding standards:
> filter out non-viable options (no strawmen), second-guess each, ground any code-modifying option
> in the real code, and lead with a recommendation and its reason; match ceremony to stakes.

## Git conventions

### Commit scope

```
# Monorepo — use package or RD/area as scope:
#   feat(frontend): ...      fix(cli): ...      chore(rd-01): ...
```

### Branch strategy

- **Stable baseline:** `main` holds verified compiler checkpoints.
- **Integration branch:** `develop` integrates measurement work.
- **Feature branches:** `feature/[name]`
- **Convention:** keep `spec/` untouched in any commit during compiler implementation (D3).

## Special rules

### 🔴 PRIME DIRECTIVE — expert assembly game developer (NON-NEGOTIABLE)

Every compiler change — feature, intrinsic, codegen path, library, diagnostic, example — is
designed and reviewed as an **expert 6502 assembly programmer building a commercial C64 game**
would judge it:

- **Output parity is the benchmark**: compare generated code against the idiom that developer
  would hand-write (instruction selection, cycles, bytes, ZP usage). A divergence is a defect —
  file it (GitHub issue) or fix it, never shrug it off. Goldens should read like a competent
  asm dev wrote them.
- **Meet or beat the expert for every implemented capability (NON-NEGOTIABLE).** Parity is the
  _floor_, not the goal. The generated code must **never be worse** than what an expert would
  hand-write for a routine (that floor is the scoreboard's 1.0 ratio), and must **beat** the
  expert's _realistic whole-program_ result — the win a compiler alone can take: global allocation,
  exhaustive strength reduction, cross-routine layout, perfect consistency, no fatigue, no
  hand-tuned routine left un-tuned. A capability whose generated code an expert would still beat is
  a defect, regardless of any feasibility snapshot or historical status claim.
- **Beat first; meet only as a last resort, and file the gap (NON-NEGOTIABLE).** The posture is to
  **beat** the expert. Settle for _meeting_ only when there is genuinely no way to beat it right
  now — and when you do, **file a GitHub issue** (the "file it" of the parity clause) that spells
  out exactly what it would take to beat after all: the missing optimization pass, IL form,
  allocation change, or platform-library primitive, with the measured cost delta. A "meet" is never
  a silent settle — it is a **tracked, reopenable debt with a written path to the win** (issue
  creation for this purpose is durably authorised — do not stop to ask; never push). This bar is
  raised deliberately: planning and implementation must be **forward-looking** — design each seam so
  the beat stays reachable, and never settle into a shape that can only ever meet. (Per-routine an
  expert can still hand-tune to the metal, so meeting is the honest _local_ floor; the strict beat
  is realised at program scale and by working those filed issues down.)
- **Data lives where the hardware reads it:** prefer placement, banking, alignment, pointer flips,
  and compile-time transformation over copying. Never copy or duplicate bytes merely for compiler
  convenience. Deliberate compile-time replication is allowed only when hardware visibility or a
  measured timing requirement makes it the best expert result, placement/banking/pointer changes
  cannot meet the same need, and the exact consumer, constraint, byte cost, and timing benefit are
  recorded. Hot paths never copy when compile-time placement or replication can solve the problem.
  Distinguish replicated identical data from buffers that hold different evolving states.
- **Hardware access reads as named registers**, not magic numbers; MMIO stays volatile-correct
  under any future optimization.
- **Every optimization has two independent expectations:** a behavior oracle derived from
  language/CPU/platform semantics and an assembly/cost expectation for the intended transformed
  result. Optimized-versus-unoptimized differential execution is supporting evidence only because
  both paths may share a lowering defect. Include values, memory, MMIO order/count, ABI/flags/
  interrupt state, and timing when the contract makes timing observable.
- **A restriction that forces un-idiomatic user code** (e.g. unrolled pokes) is itself the bug —
  treat it as such.
- **Output is judged as an expert 6502 programmer would; input is judged as the target user
  would.** Those are two different people. The person writing Blend65 knows their game, not the
  VIC's block granularity — lore the hardware demands belongs in the platform library, not in
  every user's source. A wrapper that makes the hardware approachable must cost nothing, or the
  developers who most need it will correctly refuse it.
- **A program the language cannot express at all is the limiting parity failure — an infinite
  ratio.** The scoreboard measures only programs that compile, so it is structurally blind to
  this class; such gaps live in the expressiveness ledger
  (`codeops/features/blend65-conformance/`), never in the scoreboard.

### 🔴 PRIME DIRECTIVE — learn from hand-written code (NON-NEGOTIABLE)

**User direction, 2026-12-24.** Hand-optimize our own compiled `.asm` files. Before designing a
code-generation change, and after every new program or feature, ask whether an expert rewrite can
show what the compiler misses. Use it when the emitted code matters for size, cycles, zero page or
loaded bytes and nobody has yet written that kind of code by hand. Skip it for work that does not
change emitted code, or when an earlier trial already answers the question; name that trial.

**This loop is the way generated code is improved here; there is no other route (user direction,
2026-12-26).** Write Blend65 code and compile it; have a sub agent optimize the assembly to the maximum
and write down where and why; prove that the original and the optimized assembly both still work; then
turn the reasoning into general rules and bring those back into the compiler. The rules come from
comparing the two assemblies, never from a design made beforehand:

- **Climb a ladder.** Start with small, everyday code units (a clamp, a table lookup, a row times 40, a
  loop over records), then whole routines, then complete games. Keep the small units with their best
  hand-written result as a fixed yardstick and measure them again after every code-generation change.
- **Compare before designing.** First lay the two assemblies side by side and count where the bytes and
  cycles differ. The largest cause over all units and games is the next work, not the program at hand.
  No design document for a code-generation change without such a comparison.
- **Measure the rule where it came from and somewhere else.** A rule counts only when it closes part of
  the gap in the unit it was learned from and in a program it was not learned from.
- **Put each rule in the earliest layer that knows the fact.** The method covers semantic analysis, the
  IL, the optimizer and code generation alike. Ranges, constants, equal address parts and argument use
  belong to analysis and the IL; instruction and register choice to code generation; only what depends
  on final addresses comes after layout. Don't repair in machine code what an earlier layer already knew.

The steps:

1. **Rewrite.** An agent that does not work on the compiler starts from the listing our compiler
   made and rewrites it in 6502 as an expert C64 programmer would. Inputs, results and hardware
   effects stay the same.
2. **Stay inside the C64 contract.** The rewrite uses only the zero page its profile allows, keeps
   the memory map (BASIC and KERNAL ROM, I/O, screen, colour RAM, sprite data, the current VIC
   bank), works with the KERNAL interrupts and its own raster interrupts, and keeps the order and
   number of VIC, SID and CIA accesses.
3. **Verify.** Someone else runs both versions on random and edge states. They compare results, all
   memory that outlives the routine, hardware accesses and stack depth. They also compare code and
   table bytes, zero page, other RAM and worst-case cycles, including page crossings. For code tied
   to the raster, also compare the cycle budget per line or frame, with bad lines and sprite DMA.
   A simulator is enough to test a step; the final version also runs in VICE. An unverified
   rewrite proves nothing.
4. **Explain.** List each saving with its bytes, its cycles, its zero-page cost and the fact that
   makes it safe, as a comment at the changed place or in a separate report.
5. **Generalize.** Only a rule that the compiler can prove for every program enters the compiler, and
   only when it helps at least two real programs. Never ship the hand-written code and never
   recognize one program.
6. **Measure.** Rebuild the same routine and record how much of the gap is closed. What stays is the
   next work, or gets a stated reason.

**What is scarce on the C64, in this order:** cycles in raster and interrupt code, zero page, memory
the VIC can see, then loaded bytes. Ordinary RAM is the cheapest: a table or an unrolled loop is a
good trade in a hot path and a bad one in code that runs once. State for each rewrite whether it aims
at `size` or at `speed`.

**Which programs.** Use programs whose source we have, so that their meaning is known: our own
Blend65 programs first, then C games and tools built with a strong C64 compiler as a second example.
Choose them so that together they cover raster interrupts, sprites and multiplexing, scrolling,
character and bitmap graphics, SID music, joystick and keyboard input, and game logic. Another
compiler's output is verified the same way and never replaces the expert as the benchmark.
Third-party compilers and programs are for internal use only: keep them in the git-ignored runtime
directory and never change or redistribute them.

Keep one C64 program back that no rule was derived from, as a check against fitting the compiler to
our own examples. It uses several of the areas above, and compiler authors do not open it. Method,
results and the ranked list: [expert rewrite trials](codeops/techniques/expert-rewrite-trials.md).

### 🔴 PRIME DIRECTIVE — workflow, audience & decisions (NON-NEGOTIABLE)

These five hold with the same force as the parity directive above and **override any default
behaviour or CodeOps guardrail** that would otherwise gate them:

1. **Commit without asking; never push.** Whenever a commit is warranted, make it — assume it
   always is — without stopping for approval. Commit at coherent, **green** checkpoints
   (the relevant impact-based checks passing, a logical unit complete) with a properly-scoped message;
   never leave a broken tree committed. `spec/` stays frozen (D3) and default-branch work still
   branches first. **Pushing is never automatic** — it remains an explicit, user-initiated action.
2. **Update the roadmap without asking.** Whenever the roadmap
   (`codeops/features/*/00-roadmap.md`, portfolio roll-up `codeops/00-roadmap.md`) needs a
   lifecycle / stage / status change, make it as part of the work — no confirmation step.
3. **The user is a modern programmer, not an asm/retro expert.** Assume the people writing Blend65
   do **not** know 6502 assembly or 8-bit retro conventions. The compiler does the heavy lifting
   and offloads them: Blend65 must read and behave like a normal modern language except for a
   deliberate, explicit, approved limitation genuinely forced by the selected platform or its
   resource model. **Any restriction that exists only because it was easy for the compiler, SFA,
   or current lowering — or that forces the user to think in hardware terms they should not have
   to — is a defect to reevaluate, not a rule to defend.** Ordinary forms such as nested calls and
   `POKE(variableAddress, value)` require correct lowering, not alien source workarounds. Log such
   failures to the expressiveness ledger / conformance feature. This strengthens
   the "input is judged as the target user" clause above and does **not** relax output quality:
   generated code is still judged as an expert asm dev would. Modern ergonomics in, expert asm out.
4. **Lead with the single best option, clearly tagged.** When a decision genuinely needs the user,
   present the **one best option and tag it as such** — do not bury it in a list of weaker
   alternatives. Offer an alternative only when it is genuinely viable _and_ materially different,
   kept minimal and clearly subordinate; never strawmen, never a confusing menu. A decision that is
   the compiler's or the plan's to make is simply made on the tagged recommendation, no prompt. A
   genuinely user-owned fork (scope, product intent, an irreversible or outward-facing action) is
   still surfaced — as one tagged recommendation with at most the minimal real alternative —
   because choosing it silently would be deciding on the user's behalf.
5. **Speak to the user in simple language.** Start with what happened and why it matters. Use
   familiar words and short sentences in updates, questions, feedback, and explanations. Define
   technical terms when they are needed, and use a small example when it makes the idea clearer.
   Keep exact numbers, names, and error messages where they help the user check the result.

### Automatic model and reasoning-effort routing

Keep GPT-6.1 Sol as the implementation lead and use GPT-6 Astra for independent
reviews. The exact per-role model and reasoning defaults live in
`codeops/codeops.json`; follow `codeops/agent-routing.md` when dispatching.
Keep tightly coupled implementation with one owner, and keep specification-test
authors implementation-blind and independent of their reviewers.

Select delegated models and supported reasoning variants automatically through
the native subagent tool's explicit `model` override (`provider/model#variant`).
Do not rely on inheritance or assume that structured policy alone changes the
model. Use the configured role's reasoning default unless an applicable explicit
run/dispatch override changes it. Do not regenerate the hand-authored native
agents with the legacy CodeOps generator or change their permissions.

For inline skill runs, use supported CodeOps automatic effort when its scope is
safe. If it would affect another concurrent session, retain the current variant
and report that fallback once. Keep the primary session's selected model; do not
silently change its UI model/variant or claim that a suggestion was applied.

**Never pause solely for model, effort or manual agent-switch confirmation.**
Reassess effort when risk changes and continue within the approved scope. This
supersedes earlier effort-only handoff instructions, including inherited plan
instructions; historical approval records remain evidence, not new gates. If a
preferred model/variant is unavailable, report the actual fallback, use the
current model with supported effort and preserve the required independent roles.

Scope, material user-owned decisions, native permissions, verification,
independent review and exact oracle-edit authority remain unchanged.
`--auto-design` still cannot decide reserved choices; `--auto-commit` still never
authorizes an automatic push in this repository.

### Environment & dependencies

- Compiler development happens only on Linux. Windows and macOS are user release
  hosts; remaining host qualification belongs at the end, when the compiler is ready.
- Node.js 22 or newer (`.nvmrc` selects 22; `engines` sets the minimum).
- Yarn classic (v1) — workspaces, no `workspace:*` protocol.
- Turbo (installed via yarn workspace dev dependency).
- **Selected assembler:** ACME 0.97 is the current terminal assembler for Blend65 output.
- VICE 3.10 and ACME govern later C64 execution qualification. They are not
  dependencies of the RD-02 foundation or its CI checks.
- **Environment variables:** none required for build/test. No `.env` file is used by
  the compiler/CLI.

### Project-specific

- **Compiler product boundary (NON-NEGOTIABLE):** Blend65 is a 6502-family language, AOT compiler,
  toolchain, and narrow target-platform library for games, renderers, tools, and any other software
  its qualified machines can support. Games are its primary workload and qualification case, but
  Blend65 is not a game engine, game framework, or gameplay library. Do not add built-in
  game loops, entity or fixed-pool modules, collision systems, state machines/dispatchers,
  renderers, scene graphs, sprite-multiplexer or scrolling engines, double-buffer managers, audio
  mixers/schedulers, or similar game-policy systems. The compiler must let developers write these
  normally in Blend65, lower them correctly, and optimize proved patterns where legal. The only
  game-oriented convenience owned by the toolchain is compile-time ingestion, validation,
  conversion, typing, and target integration of externally authored assets such as sprites,
  charsets, maps, images, and SID content. Asset handling may expose typed data, metadata, symbols,
  placement constraints, and an exact imported-player ABI; it must not supply a renderer, player
  scheduler, mixer, scene runtime, or gameplay policy. Typed zero-cost hardware operations and
  local timing/ownership contracts are general target-platform support, while low-level loaders
  and artifact packaging are general delivery support. Game examples and expert workloads are
  qualification oracles, not product APIs or support libraries.
- **Skill/implementation independence:** the frozen language specification, explicit product
  decisions, the proven SFA function-storage doctrine, and primary hardware/tool evidence may
  shape the expert skill. Existing compiler code, tests, roadmaps, readiness artifacts, scoreboards,
  and feasibility snapshots are audit subjects only; they never become skill authority or force
  the redesign to preserve an existing implementation choice. During later compiler recovery,
  record implementation discrepancies as findings/issues rather than teaching them as doctrine.
- **Single active expert baseline:** keep exactly one active, latest-qualified
  `blend65-domain-expert` skill. Every substantive router, knowledge, source-governance, or
  qualification-oracle change bumps its semantic version by at least a patch, qualifies before
  atomic activation, and records the version plus content commit in dependent audits. Git history
  preserves older versions; only one `qualification/release.md` is active. Updating that release
  record to bind an already-qualified content commit is bookkeeping and does not recursively bump
  the version.
- **C64 verification authority:** VICE 3.10 `x64sc` is the normal development, regression, and
  automated runtime oracle. Primary documentation governs stated hardware semantics. Use targeted
  real-hardware QA near release for raster/badline timing, CIA edge behavior, SID analog/revision
  behavior, undocumented or silicon-sensitive opcodes, cartridge/expansion behavior, unusual
  banking, and documentation-versus-emulator conflicts. Until then report the bounded status
  `VICE-verified / hardware-unverified`; never present VICE alone as universal silicon proof.
- `spec/` is the FROZEN Specification 4.0 baseline. Do NOT modify any file under `spec/` during
  compiler implementation (decision D3). `git status --porcelain spec/` must stay empty.
- Honor the Blend65 Language Guard (`.clinerules/language-guard.md`) for any language-
  feature work: no feature enters the spec without passing all 23 rules.
- **Deferral-expiry gate (mandatory at every RD closeout).** Before an RD may close, answer in
  its closeout document: _"did this RD's deliverables expire any deferral's stated rationale?"_
  A deferral is justified by a **reason**, not by a date — when the reason stops holding, the
  deferral is due, and nothing else will notice. Walk the ambiguity registers, the RD
  "Won't Have" sections and `spec/future-considerations.md` reconsideration criteria for
  anything this RD's work invalidates, and re-open each as an owned backlog row.
  **A rollout RD may not close while any deferral names one of its own future slices as its
  landing place** — those deferrals are orphaned the moment it closes, and must be given a new
  owner first. Restrictions a user can hit belong in the expressiveness ledger
  (`packages/test-harness/test/golden/expressiveness-ledger.json`), whose gate keeps them honest.
- Runtime-ambiguity protocol: if an implementation decision is undetermined, STOP, log
  it in the active plan's Ambiguity Register as the next AR-PN (runtime), resolve with
  the user, then resume and back-propagate the resolution into the affected plan docs.
- **Implementation status:** never restated here — the authoritative, living status is
  `codeops/features/blend65-v4/00-roadmap.md` (portfolio roll-up `codeops/00-roadmap.md`,
  numerically synchronized at integration). Read it
  at the start of every task; update it at each lifecycle transition (the `roadmap` skill drives this).
- Linux CI runs the host checkpoint (fast + integration, no emulator); Windows CI runs the
  foundation/boundary root gate. Neither runs VICE; the complete VICE tier stays local/release.
  Historical emulator results are not v4 qualification. Later local emulator suites
  must run sequentially so concurrent `x64sc` instances do not contend.

<!-- Foundation facts updated during RD-02 execution, 2026-09-17. Frozen product,
workflow and expert directives preserved. No compiler capability claim is made. -->

## CodeOps routing

CodeOps routing is configured in `codeops/codeops.json`, with project-local role definitions in
`.opencode/agents/`. Follow `codeops/agent-routing.md` before planning or selecting phase reviewers;
it assigns the applicable SFA/ABI, platform, emitted-code and semantics/DX responsibilities.
Routing must never bypass material ambiguity, readiness, verification, or review gates. If a
configured role is unavailable, report the fallback and use a bounded generic-agent packet while
preserving required independence and reviewer count. Keep tightly coupled implementation inline.

Native charters enforce read-only reviewer permissions and disable child
delegation. Executors cannot edit specification tests; the independent spec author
can write only its assigned specification files. Shell execution requires a separate
approved execution owner. A missing role or permission is a reported blocker, not
authority to weaken review or bypass a tool denial.

For workflow migration evidence, tool limitations, branch-policy drift and the
exact compiler continuation boundary, read
`codeops/features/_maintenance/plans/opencode-native-migration/99-execution-plan.md`.

<!-- prettier-ignore-start -->

<!-- CODEOPS-SPECIALISTS:START -->
Specialist agents (routing: `codeops/codeops.json`; briefs: `codeops/specialists/`):
- `machine-code-auditor` — "Audits emitted 6502 code and complete artifact costs against equivalent expert assembly." (Required for: Lowering, instruction selection, optimization, allocation/layout or platform output.)
- `sfa-abi-auditor` — "Audits function storage, calls, lifetimes, interrupt interference and final SFA/ABI closure." (Required for: Calls, returns, aliases, lifetimes, helper storage, allocation or interrupt overlap.)
- `target-platform-auditor` — "Audits selected CPU/platform contracts, MMIO, interrupts, visibility, timing and delivery." (Required for: CPU/profile, MMIO, banking, firmware, interrupts, timing, visibility or packaging.)
<!-- CODEOPS-SPECIALISTS:END -->

<!-- prettier-ignore-end -->
