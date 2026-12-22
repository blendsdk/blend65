import { effectFixture } from "./size-observer-effects-fixture.js";
import type { MachineBlock, MachineProgram } from "../src/machine/machine-types.js";
import { evaluateLoopControl } from "../src/services/entry-loop-cycles.js";
import type { LoopControlRegion } from "../src/services/entry-loop-cycles.js";

/**
 * Lower and place a real loop, without a public build or assembler invocation.
 * @param step Signed nonzero recurrence stride; a negative value selects a countdown.
 * @param body Statements emitted in the loop, including their authentic raw-write associations.
 * @example const result = placedLoopFixture(254, 257).evaluate().result;
 */
export function placedLoopFixture(
  start: number,
  bound: number,
  step = 1,
  mode: "none" | "size" = "none",
  type: "byte" | "word" = "word",
  body = "poke($C100, 7);",
) {
  const input = effectFixture(
    `module Game;
function main(): void {
  for(let i: ${type} = ${start}; i ${step < 0 ? ">" : "<"} ${bound}; i ${step < 0 ? "-=" : "+="} ${Math.abs(step)}) { ${body} }
}`,
    mode,
    false,
    mode === "size" ? "original" : undefined,
  );
  const program =
    mode === "size" ? input.candidate.shared.layout.program : input.reference.shared.layout.program;
  const fact = program.cycleLoops?.[0];
  if (!fact) throw new Error("Expected an independently derived source loop");
  const fn = program.functions.find((f) => f.sourceFunction === fact.function.id)!;
  const map = new Map((fn.cycleBlocks ?? fn.observerBlocks)?.map(([b, labels]) => [b.id, labels]));
  const labels = (b: { id: string }) => map.get(b.id) ?? [b.id];
  const region: LoopControlRegion = {
    seed: labels(fact.preheader).at(-1)!,
    header: labels(fact.header)[0]!,
    headers: new Set(labels(fact.header)),
    body: labels(fact.body)[0]!,
    exit: labels(fact.exit)[0]!,
    update: new Set(labels(fact.update)),
    members: new Set([...fact.members].flatMap((id) => map.get(id) ?? [id])),
    bottom: false,
    trips: Math.max(0, Math.ceil((bound - start) / step)),
  };
  /** Re-evaluate a placed variant while retaining independently derived source facts. */
  const evaluate = (
    target: MachineProgram = program,
    limit = 2_000_000,
    binary = true,
    source = fact,
  ) => {
    const blocks = new Map(
      [target.startup, ...target.functions].flatMap((f) =>
        f.blocks.map((b) => [b.label, b] as const),
      ),
    );
    const budget = { remaining: limit, used: 0 };
    const result = evaluateLoopControl(region, source, blocks, target, binary, budget);
    return { result, work: budget.used };
  };
  return { program, fact, region, evaluate, cpu: input.checked.profile.cpu };
}

/**
 * Re-place a changed function so positive controls retain valid physical edges.
 * @example const changed = changeLoopBlock(program, label, block => ({ ...block }));
 */
export function changeLoopBlock(
  program: MachineProgram,
  label: string,
  change: (block: MachineBlock) => MachineBlock,
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) => {
      if (!fn.blocks.some((b) => b.label === label)) return fn;
      let pc = fn.blocks[0]!.origin!;
      return {
        ...fn,
        blocks: fn.blocks.map((b) => {
          const changed = b.label === label ? change(b) : b;
          const origin = pc;
          pc +=
            changed.instructions.reduce((n, i) => n + i.cost.bytes, 0) +
            ("cost" in changed.terminator ? changed.terminator.cost.bytes : 0);
          return { ...changed, origin };
        }),
      };
    }),
  };
}
