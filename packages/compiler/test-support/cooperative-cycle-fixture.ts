import { machineInstruction } from "../src/machine/lower-control.js";
import type { MachineProgram } from "../src/machine/machine-types.js";
import type { OptimizationCycleMeasurement } from "../src/machine/optimization-cost.js";
import { deriveEntryPathCycles } from "../src/services/entry-path-cycles.js";
import { NMOS_6510 } from "../src/target/nmos6510.js";
import { effectFixture } from "./size-observer-effects-fixture.js";

const stock = effectFixture("module Game; function main():void {}", "none", false).reference.shared
  .layout.program;
/** A real binary-mode, driven-port setup; it contributes eleven bytes and fourteen clocks. */
const prefix = [
  machineInstruction(NMOS_6510, "cld", "implied", null),
  machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value: 6 }),
  machineInstruction(NMOS_6510, "sta", "absolute", { kind: "absolute", value: 1 }),
  machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value: 7 }),
  machineInstruction(NMOS_6510, "sta", "absolute", { kind: "absolute", value: 0 }),
];
const prefixBytes = prefix.reduce((sum, instruction) => sum + instruction.cost.bytes, 0);
const prefixCycles = prefix.reduce((sum, instruction) => sum + instruction.cost.minCycles, 0);

/**
 * Give a synthetic instruction graph actual cooperative banking and stock arrivals.
 * The port setup is a separate, contiguous predecessor, so it cannot supply local
 * register/flag knowledge to the original first block. Existing source facts remain
 * attached to the original graph; source-free graphs use the real empty stock program.
 * @param program Synthetic placed instruction graph.
 * @returns A complete test environment, without changing original block origins.
 * @example const program = cooperativeCycleFixture(synthetic);
 */
export function cooperativeCycleFixture(program: MachineProgram): MachineProgram {
  const first = program.startup.blocks[0];
  if (first?.origin === undefined || first.origin < prefixBytes)
    throw new Error("The synthetic entry must leave room for the physical port setup");
  return {
    ...program,
    storageProfileId: stock.storageProfileId!,
    storageProfile: stock.storageProfile!,
    cycleSource: program.cycleSource ?? stock.cycleSource!,
    startup: {
      ...program.startup,
      blocks: [
        {
          label: "fixture.cooperative-entry",
          origin: first.origin - prefixBytes,
          instructions: prefix,
          terminator: { kind: "fallthrough", target: first.label },
        },
        ...program.startup.blocks,
      ],
    },
  };
}

/**
 * Price only a synthetic stream while validating its complete cooperative environment.
 * The full entry measurement includes the real setup above. Subtract its fixed fourteen
 * clocks only after that complete measurement succeeds; never manufacture a known bound.
 * This keeps tests of the original stream independent of the environment's startup cost.
 * @param program Synthetic placed stream before the shared setup is added.
 * @returns Original stream's clocks, or unknown when any complete-program obligation fails.
 * @example expect(measureCooperativeCycles(stream)).toEqual({ kind: "exact", value: 15 });
 */
export function measureCooperativeCycles(program: MachineProgram): OptimizationCycleMeasurement {
  const cycles = deriveEntryPathCycles(cooperativeCycleFixture(program));
  if (cycles.kind !== "exact" && cycles.kind !== "range") return { kind: "unknown" };
  return cycles.kind === "exact"
    ? { kind: "exact", value: cycles.value - prefixCycles }
    : {
        kind: "range",
        minimum: cycles.minimum - prefixCycles,
        maximum: cycles.maximum - prefixCycles,
      };
}
