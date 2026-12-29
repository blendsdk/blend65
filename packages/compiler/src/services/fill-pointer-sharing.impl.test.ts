import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCost } from "../../test-support/build-cost-fixture.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import { provedFillRegions } from "./size-observer-fill-events.js";
import { finalPrivacy } from "./size-observer-protected-writes.js";
import * as observers from "./size-observers.js";

/**
 * A fill of many pages goes through a pointer in zero page. Storage may give that pointer the
 * byte of a record in another function, because the two are never in use together. The check of
 * the fill allows it to write its own pointer only where no run-time address can reach, so it
 * refuses the build. The check says that a shared byte is the only cause, and the recipe is
 * built once more with the two kept apart.
 */

/** The fill in one function, a record of one byte in another that has returned before. */
const SOURCE = `module Game;
struct Mark { value: byte; }
let data: byte[1200];
function clear(): void { for (let i: word = 0; i < 1200; i += 1) { data[i] = 7; } }
function other(): void {
  let one: Mark = { value: peek($C300) + 1 };
  poke($C301, one.value);
  poke($C302, one.value + 3);
}
function main(): void { other(); clear(); poke($C308, data[5]); poke($C309, data[1199]); }
`;
/** The same with the fill as the last thing the program does: nothing follows but the end. */
const LAST = SOURCE.replace(
  "clear(); poke($C308, data[5]); poke($C309, data[1199]); }",
  "poke($C308, data[5]); clear(); }",
);
const OUTSIDE = "A fill writes outside its range";

/** Publish a program and note every build with a fill that the final checks were asked about. */
async function watchedBuild(source = SOURCE, mode: "size" | "speed" = "size") {
  const { validateSizeObservers } = observers;
  const seen: {
    readonly input: Parameters<typeof validateSizeObservers>[0];
    readonly result: ReturnType<typeof validateSizeObservers>;
  }[] = [];
  vi.spyOn(observers, "validateSizeObservers").mockImplementation((input) => {
    const result = validateSizeObservers(input);
    const { functions } = input.candidate.shared.layout.program;
    if (functions.some(({ constantFills }) => constantFills?.length)) seen.push({ input, result });
    return result;
  });
  const { selected } = await buildCost(source, mode);
  return Object.assign(seen, { selected });
}

/** Ask only the check of the fill, about a build whose final code was changed. */
function verdict(
  built: Parameters<typeof observers.validateSizeObservers>[0],
  change: (instruction: MachineInstruction) => readonly MachineInstruction[],
) {
  const { shared } = built.candidate;
  const { program } = shared.layout;
  const functions = program.functions.map((fn) =>
    fn.sourceName !== "Game.clear"
      ? fn
      : {
          ...fn,
          blocks: fn.blocks.map((block) => ({
            ...block,
            instructions: block.instructions.flatMap(change),
          })),
        },
  );
  const layout = { ...shared.layout, program: { ...program, functions } };
  const input = { ...built, candidate: { ...built.candidate, shared: { ...shared, layout } } };
  return provedFillRegions(input, finalPrivacy(input, input.candidate.shared));
}

afterEach(() => vi.restoreAllMocks());

describe("a fill whose pointer shares a byte with a record", () => {
  it.each(["size", "speed"] as const)(
    "should be published in %s, from a build that keeps the two apart",
    async (mode) => {
      const { selected, bytes, cycles } = await buildCost(SOURCE, mode);
      expect(selected).toMatch(/:separate-reference:fill(?::register-values.*)?$/u);
      // The loop, which was published while the fill stayed refused, takes 195 bytes.
      expect(bytes).toBeLessThanOrEqual(175);
      expect(cycles).toBeLessThanOrEqual(13_483);
    },
    60_000,
  );

  it("should be refused by the check first, which names the shared byte as the cause", async () => {
    const seen = await watchedBuild();
    expect(seen[0]!.result).toMatchObject({ kind: "rejected", reason: OUTSIDE, sharedByte: true });
    expect(seen.at(-1)!.result.kind).toBe("complete");
  }, 60_000);

  it("should not have that cause named when it also writes a page too far", async () => {
    const [{ input }] = (await watchedBuild()) as [
      Awaited<ReturnType<typeof watchedBuild>>[number],
    ];
    expect(verdict(input, (instruction) => [instruction])).toMatchObject({ sharedByte: true });
    let changed = 0;
    const result = verdict(input, (instruction) => {
      const { opcode, operand } = instruction;
      if (opcode !== "ldx" || operand?.kind !== "immediate") return [instruction];
      changed += 1;
      return [{ ...instruction, operand: { ...operand, value: operand.value + 1 } }];
    });
    expect(changed).toBe(1);
    expect(result).toMatchObject({ kind: "refused", detail: OUTSIDE, sharedByte: false });
  }, 60_000);

  it("should not have that cause named when it also writes a zero-page byte that is not its pointer", async () => {
    const [{ input }] = (await watchedBuild()) as [
      Awaited<ReturnType<typeof watchedBuild>>[number],
    ];
    let added = 0;
    const result = verdict(input, (instruction) => {
      const { opcode, mode, operand } = instruction;
      const pointer = opcode === "sta" && mode === "zero-page" && operand?.kind === "absolute";
      if (!pointer || added > 0) return [instruction];
      added += 1;
      return [instruction, { ...instruction, operand: { ...operand, value: 0x80 } }];
    });
    expect(added).toBe(1);
    expect(result).toMatchObject({ kind: "refused", detail: OUTSIDE, sharedByte: false });
  }, 60_000);
});

/**
 * At its end the program restores what the start-up code saved. That code stands right behind the
 * last function, so the closing jump to it is left out and the fill runs straight into it. Two
 * things have to go together here: the fill is built again with its pointer apart from the
 * record, and the check of what follows a fill accepts an end without a jump.
 */
describe("a fill at the end of the program, whose pointer shares a byte with a record", () => {
  it.each(["size", "speed"] as const)(
    "should be published in %s, from a build that keeps the two apart",
    async (mode) => {
      const seen = await watchedBuild(LAST, mode);
      expect(seen[0]!.result).toMatchObject({
        kind: "rejected",
        reason: OUTSIDE,
        sharedByte: true,
      });
      expect(seen.at(-1)!.result.kind).toBe("complete");
      expect(seen.selected).toMatch(/:separate-reference:fill(?::register-values.*)?$/u);
      const { functions } = seen.at(-1)!.input.candidate.shared.layout.program;
      const filled = functions.find(({ constantFills }) => constantFills?.length)!;
      expect(filled.blocks.at(-1)!.terminator).toMatchObject({
        kind: "fallthrough",
        target: "startup.restore",
      });
    },
    60_000,
  );
});
