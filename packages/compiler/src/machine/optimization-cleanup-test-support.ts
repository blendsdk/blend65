import { createHash } from "node:crypto";
import { analyzeProject } from "../frontend/service.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { ProjectSnapshot, SourceRecord } from "../project/types.js";
import { resourceSourceSpans } from "../services/resource-diagnostics.js";
import type { CheckedSourceInput } from "../services/size-selection.js";
import { collectSourceLoopNesting } from "../semantic/fixed-loop-facts.js";
import { buildSemanticProgram } from "../semantic/lower.js";
import { closeWholeProgram } from "../semantic/whole-program.js";
import { allocateStorage } from "../storage/allocate.js";
import { buildInterference } from "../storage/interference.js";
import { inventoryStorage } from "../storage/inventory.js";
import { selectTargetProfile } from "../target/profile.js";
import { lowerMachineProgram } from "./lower.js";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile, sourceSpan } from "./lowering-test-support.js";
import type { MachineFunction, MachineInstruction, MachineProgram } from "./machine-types.js";
import type { OptimizationFacts } from "./optimization-facts.js";

/*
 * Shared fixtures for the foundation cleanup tests: a real checked source,
 * its provisional lowering, and small builders for crafted blocks.
 */

export const PROFILE_ID = "c64-pal-prg-kernal-6581";
export const SOURCE = `module Game;
let saved: byte[1];
function main(): void { saved[0] = peek($C118); }`;

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Build one checked source without touching the host filesystem. */
export function checkedSource(text: string): CheckedSourceInput {
  const hash = sha256(text);
  const source: SourceRecord = {
    sourceId: "src/game.blend",
    text,
    sha256: hash,
    byteLength: Buffer.byteLength(text, "utf8"),
    resolvedPath: "/checkout/src/game.blend",
  };
  const snapshot: ProjectSnapshot = {
    manifest: {
      schemaVersion: 1,
      name: "optimization-cleanup",
      sourceRoot: "src",
      entry: "Game",
      target: PROFILE_ID,
      assetPaths: [],
      outDir: "out",
      optimization: "size",
      boundsCheck: true,
      divisionZeroCheck: true,
    },
    manifestSource: {
      sourceId: "blend65.json",
      text: "{}",
      sha256: sha256("{}"),
      byteLength: 2,
      resolvedPath: "/checkout/blend65.json",
    },
    sources: [source],
    inputSha256: hash,
    projectRoot: "/checkout",
    sourceRoot: "/checkout/src",
    assetPaths: [],
    outDir: "/checkout/out",
    overrides: { target: null, entry: null },
    effectiveTarget: PROFILE_ID,
    effectiveEntry: "Game",
  };
  const target = selectTargetProfile(PROFILE_ID);
  if (target.kind !== "complete") throw new Error("Expected the selected target profile");
  const analysis = analyzeProject(snapshot);
  if (analysis.kind !== "complete") throw new Error(JSON.stringify(analysis));
  const semantic = buildSemanticProgram(analysis);
  if (semantic.kind !== "complete") throw new Error(JSON.stringify(semantic));
  const closed = closeWholeProgram(
    semantic.program,
    target.profile.interrupts,
    target.profile.storage,
  );
  if (closed.kind !== "complete") throw new Error(JSON.stringify(closed.diagnostics));
  return {
    snapshot,
    profile: target.profile,
    program: closed.program,
    loopNesting: collectSourceLoopNesting(closed.program, analysis.program),
    bindingNames: new Map(
      analysis.program.bindings.map((binding) => [
        bindingIdentityKey(binding.id),
        binding.qualifiedName ?? binding.name,
      ]),
    ),
    resourceSpans: resourceSourceSpans(analysis.program),
    sourceText: (span) => Buffer.from(text, "utf8").subarray(span.start, span.end).toString("utf8"),
    diagnostics: analysis.diagnostics,
  };
}

/** Lower the checked source with or without candidate facts. */
export function lower(checked: CheckedSourceInput, facts?: OptimizationFacts): MachineProgram {
  const inventory = inventoryStorage(checked.program);
  const allocation = allocateStorage(
    inventory,
    buildInterference(inventory),
    checked.profile.storage,
  );
  if (allocation.kind !== "complete") throw new Error("Expected provisional storage placement");
  const lowered = lowerMachineProgram({
    program: checked.program,
    placement: allocation.placement,
    profile: checked.profile,
    ...(facts === undefined ? {} : { optimizationFacts: facts }),
  });
  if (lowered.kind !== "complete") throw new Error(lowered.reason);
  return lowered.program;
}

/** Locate adjacent store/reload pairs over one direct home. */
export function reloadPairs(program: MachineProgram): readonly [string, number][] {
  const pairs: [string, number][] = [];
  for (const fn of program.functions)
    for (const block of fn.blocks)
      for (let index = 0; index + 1 < block.instructions.length; index += 1) {
        const store = block.instructions[index]!;
        const load = block.instructions[index + 1]!;
        if (!["sta", "stx", "sty"].includes(store.opcode)) continue;
        if (store.operand?.kind !== "storage" || load.operand?.kind !== "storage") continue;
        if (store.operand.requestId !== load.operand.requestId) continue;
        if ((store.operand.offset ?? 0) !== (load.operand.offset ?? 0)) continue;
        pairs.push([block.label, index]);
      }
  return pairs;
}

/** The private temporary home the real lowering already staged a byte through. */
export function stagedHome(program: MachineProgram): string {
  const pair = reloadPairs(program)[0];
  if (pair === undefined) throw new Error("Expected one store/reload pair");
  const block = program.functions[0]!.blocks.find(({ label }) => label === pair[0])!;
  const operand = block.instructions[pair[1]]!.operand;
  if (operand?.kind !== "storage") throw new Error("Expected a direct storage store");
  return operand.requestId;
}

/**
 * Rebuild `main` around one block-entry store/reload pair over a private home,
 * which is the shape a value delivered across control flow arrives in. The pair
 * opens a block other than the entry, so only the flags it leaves decide it.
 */
export function withEntryPair(
  program: MachineProgram,
  staged: { readonly terminator: MachineFunction["blocks"][number]["terminator"] },
  successors: readonly MachineFunction["blocks"][number][] = [],
): MachineProgram {
  const cpu = selectedProfile().cpu;
  const home = stagedHome(program);
  const operand = Object.freeze({ kind: "storage" as const, requestId: home, offset: 0 });
  const span = sourceSpan(20);
  return Object.freeze({
    ...program,
    functions: Object.freeze([
      Object.freeze({
        ...program.functions[0]!,
        blocks: Object.freeze([
          Object.freeze({
            label: "entry",
            instructions: Object.freeze([]),
            terminator: Object.freeze({ kind: "fallthrough" as const, target: "staged" }),
          }),
          Object.freeze({
            label: "staged",
            instructions: Object.freeze([
              machineInstruction(cpu, "sta", "storage", operand, [], span),
              machineInstruction(cpu, "lda", "storage", operand, [], span),
            ]),
            terminator: staged.terminator,
          }),
          ...successors,
        ]),
      }),
    ]),
  });
}

/** How many times one private home is still read back into the accumulator. */
export function reloads(program: MachineProgram, requestId: string): number {
  return program.functions
    .flatMap((fn) => fn.blocks)
    .flatMap((block) => block.instructions)
    .filter(
      (instruction) =>
        instruction.opcode === "lda" &&
        instruction.operand?.kind === "storage" &&
        instruction.operand.requestId === requestId,
    ).length;
}

/** One ordinary block of crafted instructions. */
export function block(
  label: string,
  instructions: readonly MachineInstruction[],
  terminator: MachineFunction["blocks"][number]["terminator"],
): MachineFunction["blocks"][number] {
  return Object.freeze({ label, instructions: Object.freeze(instructions), terminator });
}
