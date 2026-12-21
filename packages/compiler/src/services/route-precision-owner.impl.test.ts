import { expect, it } from "vitest";
import {
  routeBranchSource,
  routeInstructions,
  routePair,
  routeProgram,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { routeStorageOwners } from "./route-storage-owners.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";

it.each([false, true])(
  "should require the reaching write's source owner in shared storage (different=%s)",
  (different) => {
    const raw = routeProgram(
      routeBranchSource(
        "",
        "value != 0",
        "{ let earlier: byte = peek($D012); poke($C210, earlier); } let value: byte = peek($D011);",
      ),
    );
    const profile = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (profile.kind !== "complete") throw new Error("Missing owner fixture target");
    const requests = raw.certifiedStorage!.filter((item) => item.storageClass === "local");
    expect(requests).toHaveLength(2);
    const home = raw.cycleStorage!.homes.find((item) => item.requestId === requests[1]!.id)!;
    const earlier = raw.cycleStorage!.homes.find((item) => item.requestId === requests[0]!.id)!;
    const instructions = raw.functions[0]!.blocks.flatMap((block) => block.instructions);
    const stores = instructions.filter(
      (instruction) =>
        instruction.opcode === "sta" &&
        instruction.operand?.kind === "absolute" &&
        [home.address, earlier.address].includes(instruction.operand.value),
    );
    const last = stores.at(-1)!;
    expect(last).toBeDefined();
    // Both demands already exist. Move the earlier dead home over the later
    // one, then retain their original source anchors to distinguish ownership.
    const program = {
      ...raw,
      cycleStorage: {
        ...raw.cycleStorage!,
        homes: raw.cycleStorage!.homes.map((item) =>
          item.requestId === earlier.requestId ? { ...item, address: home.address } : item,
        ),
      },
    };
    const direct = routeInstructions(program, (instruction) =>
      instruction !== last
        ? [instruction]
        : [
            { ...instruction, source: different ? stores[0]!.source : instruction.source },
            {
              ...machineInstruction(profile.profile.cpu, "lda", "absolute", {
                kind: "absolute",
                value: home.address,
              }),
              source: last.source,
            },
          ],
    );
    const paired = routePair(direct, direct);
    const read = [...paired.left.inputs.reads].find(
      ([instruction, input]) =>
        instruction.opcode === "lda" &&
        input.address === home.address &&
        instruction.source === last.source,
    )!;
    expect(read).toBeDefined();
    expect(paired.left.inputs.initialized.has(read[0])).toBe(true);
    expect(read[1].entry).toBe(different);
  },
);

it.each([false, true])(
  "should identify parameter stores only at their actual call anchor (missing=%s)",
  (missing) => {
    const raw = routeProgram(`module Game;
struct Rec { a: byte; b: byte; c: byte; }
place(at: $C100) let first: Rec;
place(at: $C110) let second: Rec;
export function read(item: const Rec): byte { return item.b; }
function main(): void { poke($C200, read(first)); poke($C201, read(second)); }`);
    const helper = raw.functions.find((fn) => fn.sourceName === "Game.read")!;
    const request = raw.certifiedStorage!.find(
      (item) =>
        item.storageClass === "parameter" &&
        bindingIdentityKey(item.owner) === bindingIdentityKey(helper.sourceFunction!),
    )!;
    expect(request).toBeDefined();
    const home = raw.cycleStorage!.homes.find((item) => item.requestId === request.id)!;
    const main = raw.functions.find((fn) => fn.sourceName === "Game.main")!;
    const call = main.blocks
      .flatMap((block) => block.instructions)
      .find(
        (instruction) =>
          instruction.opcode === "jsr" &&
          instruction.operand?.kind === "label" &&
          instruction.operand.label === helper.id,
      )!;
    const store = main.blocks
      .flatMap((block) => block.instructions)
      .find(
        (instruction) =>
          instruction.opcode === "sta" &&
          instruction.operand?.kind === "absolute" &&
          instruction.operand.value === home.address &&
          JSON.stringify(instruction.source) === JSON.stringify(call.source),
      )!;
    expect(store).toBeDefined();
    const program = missing
      ? {
          ...raw,
          functions: raw.functions.map((fn) =>
            fn !== main
              ? fn
              : {
                  ...fn,
                  blocks: fn.blocks.map((block) => ({
                    ...block,
                    instructions: block.instructions.map((instruction) =>
                      instruction !== call ? instruction : { ...instruction, source: null },
                    ),
                  })),
                },
          ),
        }
      : raw;
    const owners = routeStorageOwners(program, { remaining: 200_000 });
    expect(owners).toBeDefined();
    expect(owners!.get(store)).toBe(missing ? undefined : request.id);
  },
);
