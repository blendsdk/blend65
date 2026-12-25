import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { FILL_DISCARDED_READ_REFUSAL } from "./size-observer-constant-fills.js";
import { provedFillRegions } from "./size-observer-fill-events.js";
import { finalPrivacy } from "./size-observer-protected-writes.js";
import { validateSizeObservers } from "./size-observers.js";

const PROFILE = selectTargetProfile("c64-pal-prg-kernal-6581");
if (PROFILE.kind !== "complete") throw new Error("Expected the selected profile");
const CPU = PROFILE.profile.cpu;

/** Two fills of 300 bytes: a partial run then a whole page each, the second reusing A and Y. */
const SOURCE =
  "module Game;let data:byte[300];let other:byte[300];function main():void{" +
  "for(let i:word=0;i<300;i+=1){data[i]=7;}for(let j:word=0;j<300;j+=1){other[j]=7;}}";

/**
 * Build the candidate with the fills offered. Unchanged, it goes through every
 * final observer. A fault is put into its final program afterwards and only
 * the fill proof is asked: an edited program no longer belongs to its
 * producers, which the full observers refuse before any fill is looked at.
 */
function build(source = SOURCE, mutate?: (program: MachineProgram) => MachineProgram) {
  const built = effectFixture(source, "size", false, "original", undefined, false, {
    constantFills: true,
  });
  if (mutate === undefined) return { input: built, result: validateSizeObservers(built) };
  const shared = built.candidate.shared;
  const program = mutate(shared.layout.program);
  const input = {
    ...built,
    candidate: { ...built.candidate, shared: { ...shared, layout: { ...shared.layout, program } } },
  };
  const proved = provedFillRegions(input, finalPrivacy(input, input.candidate.shared));
  const result =
    "kind" in proved
      ? { kind: "rejected" as const, reason: proved.detail }
      : { kind: "complete" as const };
  return { input, result };
}

/** Rewrite every block of `main` with `change`. */
function mapMain(change: (block: MachineBlock, fn: MachineFunction) => MachineBlock) {
  return (program: MachineProgram): MachineProgram => ({
    ...program,
    functions: program.functions.map((fn) =>
      fn.sourceName !== "Game.main"
        ? fn
        : { ...fn, blocks: fn.blocks.map((block) => change(block, fn)) },
    ),
  });
}

/** Rewrite the instructions of `main`'s blocks whose label ends with `suffix`. */
function mapInstructions(
  suffix: string,
  change: (instructions: readonly MachineInstruction[]) => readonly MachineInstruction[],
  which: "first" | "all" = "first",
) {
  let done = false;
  return mapMain((block) => {
    if (!block.label.endsWith(suffix) || (done && which === "first")) return block;
    done = true;
    return { ...block, instructions: change(block.instructions) };
  });
}

/** An immediate load or compare with the given value. */
function immediate(opcode: string, value: number, source: MachineInstruction["source"]) {
  return machineInstruction(CPU, opcode, "immediate", { kind: "immediate", value }, [], source);
}

/** Replace the immediate operand of the first instruction with `opcode`. */
function withImmediate(opcode: string, value: number) {
  return (instructions: readonly MachineInstruction[]) =>
    instructions.map((instruction) =>
      instruction.opcode === opcode ? immediate(opcode, value, instruction.source) : instruction,
    );
}

/** The candidate's main routine. */
function main(program: MachineProgram): MachineFunction {
  const fn = program.functions.find(({ sourceName }) => sourceName === "Game.main");
  if (fn === undefined) throw new Error("Expected the main routine");
  return fn;
}

describe("proof of a fill from the candidate's placed instructions", () => {
  it("should accept two fills, the second reusing the first's A and Y", () => {
    const { input, result } = build();
    expect(result.kind).toBe("complete");
    const fn = main(input.candidate.shared.layout.program);
    expect(fn.constantFills).toHaveLength(2);
    const setup = fn.blocks.filter((block) => /for-condition$/u.test(block.label));
    expect(setup.map(({ instructions }) => instructions.map(({ opcode }) => opcode))).toEqual([
      ["ldy", "lda"],
      ["ldy"],
    ]);
  });

  it("should refuse a fill that stores the wrong value", () => {
    const { result } = build(SOURCE, mapInstructions("for-condition", withImmediate("lda", 8)));
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "A fill does not write each byte of its range once, upward, with its value",
    });
  });

  it("should refuse a fill that stops one byte short", () => {
    const { result } = build(SOURCE, mapInstructions("for-condition", withImmediate("ldy", 213)));
    expect(result).toMatchObject({ kind: "rejected" });
    expect(result.kind === "rejected" && result.reason).toMatch(/^A fill /u);
  });

  it("should refuse a fill that writes one byte too far", () => {
    const { result } = build(SOURCE, mapInstructions("for-condition", withImmediate("ldy", 211)));
    expect(result).toMatchObject({ kind: "rejected", reason: "A fill writes outside its range" });
  });

  it("should refuse a fill that stores downward", () => {
    const { result } = build(
      SOURCE,
      mapInstructions(
        ".fill.1",
        (instructions) =>
          instructions.map((instruction) =>
            instruction.opcode === "iny"
              ? machineInstruction(CPU, "dey", "implied", null, [], instruction.source)
              : instruction,
          ),
        "all",
      ),
    );
    expect(result).toMatchObject({ kind: "rejected" });
    expect(result.kind === "rejected" && result.reason).toMatch(/^A fill /u);
  });

  it("should refuse a fill that writes one byte twice", () => {
    const { result } = build(
      SOURCE,
      mapInstructions(".fill.1", (instructions) => [instructions[0]!, ...instructions]),
    );
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "A fill does not write each byte of its range once, upward, with its value",
    });
  });

  it("should refuse a fill that writes another object", () => {
    const other = (fn: MachineFunction) =>
      fn.blocks
        .flatMap(({ instructions }) => instructions)
        .map(({ operand }) => (operand?.kind === "label" ? operand.label : ""))
        .find((label) => label.includes("game.blend") && label.startsWith("global."))!;
    let changed = false;
    const { result } = build(
      SOURCE,
      mapMain((block, fn) => {
        if (changed || !block.label.endsWith(".fill.1")) return block;
        changed = true;
        const labels = new Set(
          fn.blocks.flatMap(({ instructions }) =>
            instructions.flatMap(({ operand }) =>
              operand?.kind === "label" && operand.label.startsWith("global.")
                ? [operand.label]
                : [],
            ),
          ),
        );
        const [own] = block.instructions.map(({ operand }) =>
          operand?.kind === "label" ? operand.label : "",
        );
        const foreign = [...labels].find((label) => label !== own) ?? other(fn);
        return {
          ...block,
          instructions: block.instructions.map((instruction) =>
            instruction.operand?.kind === "label"
              ? { ...instruction, operand: { ...instruction.operand, label: foreign } }
              : instruction,
          ),
        };
      }),
    );
    expect(changed).toBe(true);
    expect(result).toMatchObject({ kind: "rejected", reason: "A fill writes outside its range" });
  });

  it("should refuse a fill recorded for a loop it does not replace", () => {
    const { result } = build(SOURCE, (program) => {
      const fn = main(program);
      const [first, second] = fn.constantFills!;
      return {
        ...program,
        functions: program.functions.map((each) =>
          each !== fn
            ? each
            : {
                ...each,
                constantFills: [{ ...first!, loop: second!.loop }, second!],
              },
        ),
      };
    });
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "A fill is recorded for a loop the source does not prove to be that fill",
    });
  });

  it("should refuse a fill that relies on a register it does not set", () => {
    const { result } = build(
      SOURCE,
      mapInstructions("for-condition", (instructions) =>
        instructions.filter(({ opcode }) => opcode !== "ldy"),
      ),
    );
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "A fill runs code its proof does not model",
    });
  });

  it("should refuse a second fill relying on the first when code runs between them", () => {
    const { result } = build(
      SOURCE,
      mapMain((block) =>
        /b\d+:for-end$/u.test(block.label) && block.instructions.length === 0
          ? { ...block, instructions: [immediate("ldy", 5, null)] }
          : block,
      ),
    );
    expect(result.kind).toBe("rejected");
  });

  it("should refuse a fill when the code after it reads a register it changed", () => {
    const { result } = build(
      "module Game;let data:byte[300];let probe:byte;function main():void{" +
        "for(let i:word=0;i<300;i+=1){data[i]=7;}probe=1;}",
      mapMain((block) =>
        /for-end$/u.test(block.label)
          ? {
              ...block,
              instructions: [
                machineInstruction(CPU, "tax", "implied", null, [], null),
                ...block.instructions,
              ],
            }
          : block,
      ),
    );
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Code after a fill reads a register or flag the fill changes",
    });
  });

  it("should refuse a fill whose function is entered inside it", () => {
    // Put a block of the first fill's loop first, so callers enter it there.
    const { result } = build(SOURCE, (program) => {
      const fn = main(program);
      const inner = fn.blocks.find(({ label }) => label.endsWith("b1:for-condition.fill.1"));
      if (inner === undefined) throw new Error("Expected the fill's page loop");
      return {
        ...program,
        functions: program.functions.map((each) =>
          each !== fn
            ? each
            : { ...fn, blocks: [inner, ...fn.blocks.filter((block) => block !== inner)] },
        ),
      };
    });
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "A fill can be entered other than at its start",
    });
  });

  it("should refuse a fill whose code address is taken inside it", () => {
    const { result } = build(
      SOURCE,
      mapMain((block, fn) => {
        if (!/b0:entry$/u.test(block.label)) return block;
        const inner = fn.blocks.find(({ label }) => label.endsWith("b1:for-condition.fill.1"))!;
        return {
          ...block,
          instructions: [
            machineInstruction(
              CPU,
              "lda",
              "immediate",
              { kind: "label", label: inner.label, addressByte: "low" },
              [],
              null,
            ),
            ...block.instructions,
          ],
        };
      }),
    );
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "A fill can be entered other than at its start",
    });
  });

  it("should refuse a fill with an edge it never takes to elsewhere", () => {
    // After LDA #7 the zero flag is clear, so a BEQ is never taken; its
    // target outside the fill still makes a second way out.
    const { result } = build(
      SOURCE,
      mapMain((block, fn) => {
        if (!/b1:for-condition$/u.test(block.label) || block.terminator.kind !== "fallthrough")
          return block;
        return {
          ...block,
          terminator: {
            kind: "branch",
            opcode: "beq",
            target: fn.blocks[0]!.label,
            fallthrough: block.terminator.target,
            uses: { registers: [], flags: ["z"] },
            cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
          },
        };
      }),
    );
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "A fill can leave other than at its exit",
    });
  });

  it("should refuse a biased operand whose discarded read reaches the I/O pages", () => {
    // No profile can place data above $CFFF, so the array is moved to $E000
    // in the final origins the proof is given. Y starts at 212 against an
    // operand 212 bytes below the array, so the first run's discarded reads
    // fall in $DFxx while every write stays inside the array.
    const input = effectFixture(
      "module Game;let data:byte[300];function main():void{" +
        "for(let i:word=0;i<300;i+=1){data[i]=7;}}",
      "size",
      false,
      "original",
      undefined,
      false,
      { constantFills: true },
    );
    const privacy = finalPrivacy(input, input.candidate.shared);
    const array = [...privacy.labels.keys()].find((label) => label.startsWith("global."));
    if (array === undefined) throw new Error("Expected the array's origin");
    const placed = provedFillRegions(input, {
      ...privacy,
      labels: new Map([...privacy.labels, [array, 0xe000]]),
    });
    expect("kind" in placed && placed.detail).toBe(FILL_DISCARDED_READ_REFUSAL);
    expect("kind" in provedFillRegions(input, privacy)).toBe(false);
  });
});
