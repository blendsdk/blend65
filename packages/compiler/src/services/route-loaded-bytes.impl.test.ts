import { expect, it } from "vitest";
import {
  routeBranchSource,
  routeLayout,
  routePair,
  routeProgram,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { selectTargetProfile } from "../target/profile.js";
import { createRouteValueFacts, deriveRouteValueFacts } from "./route-value-flow.js";

it.each(["local", "bss", "screen-tail", "global"] as const)(
  "should initialize a loaded-image %s byte only from real object bytes or reaching writes",
  (kind) => {
    const raw = routeProgram(
      routeBranchSource(
        "place(at: $5000) const high: byte[1] = [7];",
        "value != 0",
        "let value: byte = peek($D011); poke($C210, peek(word(&high)));",
      ),
    );
    const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
    if (selected.kind !== "complete") throw new Error("Missing loaded-byte target");
    const request = raw.certifiedStorage!.find((item) => item.storageClass === "local")!;
    const home = raw.cycleStorage!.homes.find((item) => item.requestId === request.id)!;
    const high = raw.data.find((item) => item.sourceName === "Game.high")!;
    expect(high).toBeDefined();
    const store = raw.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .find(
        (instruction) =>
          instruction.opcode === "sta" &&
          instruction.operand?.kind === "absolute" &&
          instruction.operand.value === home.address,
      )!;
    expect(store).toBeDefined();
    const address = kind === "screen-tail" ? 0x3001 : 0x3000;
    const insertedRead = machineInstruction(
      selected.profile.cpu,
      "lda",
      "absolute",
      { kind: "absolute", value: address },
      [],
      store.source,
    );
    const laidOut = routeLayout({
      ...raw,
      data:
        kind === "local"
          ? raw.data
          : [
              ...raw.data,
              {
                ...high,
                id: high.id + ".contrast",
                kind: "global" as const,
                bytes: [0],
                vicScreenRole: kind === "screen-tail",
                placement: { at: 0x3000, align: 1, noCross: null, region: null },
              },
            ],
      cycleData:
        kind === "local"
          ? raw.cycleData!
          : [...raw.cycleData!, [high.id + ".contrast", 0x3000] as const],
      functions: raw.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: [
            ...block.instructions
              .filter((instruction) => instruction !== store)
              .map((instruction) =>
                kind === "local" &&
                instruction.operand?.kind === "absolute" &&
                instruction.operand.value === home.address
                  ? {
                      ...instruction,
                      operand: { ...instruction.operand, value: 0x3000 },
                      memory: instruction.memory.map((effect) =>
                        effect.address.kind === "absolute" && effect.address.value === home.address
                          ? { ...effect, address: { ...effect.address, value: 0x3000 } }
                          : effect,
                      ),
                    }
                  : instruction,
              ),
            ...(block.terminator.kind === "branch" ? [insertedRead] : []),
          ],
        })),
      })),
    });
    // The producer keeps both BSS and function homes out of copied fill.
    // Project only their storage facts into the gap after laying out real code,
    // so initialization analysis is tested independently of that placement policy.
    const program =
      kind === "local"
        ? {
            ...laidOut,
            cycleStorage: {
              ...laidOut.cycleStorage!,
              homes: laidOut.cycleStorage!.homes.map((item) =>
                item.requestId === request.id ? { ...item, address: 0x3000 } : item,
              ),
            },
          }
        : kind !== "bss"
          ? laidOut
          : {
              ...laidOut,
              data: laidOut.data.map((data) =>
                data.id === high.id + ".contrast" ? { ...data, kind: "bss" as const } : data,
              ),
            };
    // Layout binds fresh instructions; fact queries must use those returned nodes.
    const read = program.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .findLast(
        (instruction) =>
          instruction.opcode === "lda" &&
          instruction.operand?.kind === "absolute" &&
          instruction.operand.value === address &&
          JSON.stringify(instruction.source) === JSON.stringify(insertedRead.source),
      )!;
    expect(read).toBeDefined();
    const facts = createRouteValueFacts();
    expect(deriveRouteValueFacts(program, facts, new Set(), { remaining: 200_000 })).toBe(true);
    expect(facts.image![1]).toBeGreaterThan(0x5000 - 1);
    expect(facts.reads.get(read)?.entry).toBe(kind !== "global");
    expect(facts.initialized.has(read)).toBe(kind === "global");
    const globalRead = [...facts.reads].find(
      ([instruction]) =>
        instruction.opcode === "lda" &&
        instruction.operand?.kind === "label" &&
        instruction.operand.label === high.id,
    )!;
    expect(globalRead).toBeDefined();
    expect(globalRead[1].entry).toBe(false);
    const paired = routePair(program, program);
    expect(paired.pairs).toBeDefined();
    expect(
      paired.pairs?.some((pair) => pair.baseline.instructions.includes(read) && pair.uncorrelated),
    ).toBe(kind !== "global");
  },
);
