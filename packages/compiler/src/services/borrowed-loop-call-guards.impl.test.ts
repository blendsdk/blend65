import { expect, it } from "vitest";
import { borrowedLoopFixture } from "../../test-support/borrowed-loop-cycles-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

it.each(["disjoint", "direct", "transitive"] as const)(
  "should close incoming pointer homes across %s helper writes",
  (kind) => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const fill = program.functions.find((fn) => fn.sourceName?.endsWith("fill"));
    const entry = fill?.blocks[0];
    const parameter = program.certifiedStorage?.find(
      (request) => request.storageClass === "parameter" && request.type?.kind === "array",
    );
    const counter = program.certifiedStorage?.find(
      (request) =>
        request.storageClass === "local" &&
        request.type?.kind === "scalar" &&
        request.type.name === "word",
    );
    const pointerHome = program.cycleStorage?.homes.find(
      (home) => home.requestId === parameter?.id,
    );
    const counterHome = program.cycleStorage?.homes.find((home) => home.requestId === counter?.id);
    if (!fill || !entry || entry.origin === undefined || !pointerHome || !counterHome)
      throw new Error("Missing actual callee entry and certified homes");
    const oldOrigin = entry.origin;
    const cpu = input.checked.profile.cpu;
    const target = kind === "disjoint" ? 0xc200 : pointerHome.address;
    const helper: MachineFunction = {
      id: "borrow-home-writer",
      blocks: [
        {
          label: "borrow-home-writer-entry",
          origin: 0xce00,
          instructions: [
            machineInstruction(cpu, "lda", "immediate", {
              kind: "immediate",
              value: counterHome.address & 255,
            }),
            machineInstruction(cpu, "sta", "absolute", { kind: "absolute", value: target }),
            machineInstruction(cpu, "lda", "immediate", {
              kind: "immediate",
              value: counterHome.address >>> 8,
            }),
            machineInstruction(cpu, "sta", "absolute", { kind: "absolute", value: target + 1 }),
          ],
          terminator: { kind: "return", opcode: "rts" },
        },
      ],
    };
    const bridge: MachineFunction = {
      id: "borrow-home-bridge",
      blocks: [
        {
          label: "borrow-home-bridge-entry",
          origin: 0xcd00,
          instructions: [
            machineInstruction(cpu, "jsr", "absolute", { kind: "label", label: helper.id }),
          ],
          terminator: { kind: "return", opcode: "rts" },
        },
      ],
    };
    const call = machineInstruction(cpu, "jsr", "absolute", {
      kind: "label",
      label: kind === "transitive" ? bridge.id : helper.id,
    });
    const cycles = deriveEntryPathCycles({
      ...program,
      functions: [
        ...program.functions.map((fn) =>
          fn !== fill
            ? fn
            : {
                ...fn,
                origin: 0xc800,
                blocks: fn.blocks.map((block) => {
                  if (block.origin === undefined) throw new Error("Missing actual block placement");
                  return {
                    ...block,
                    origin:
                      0xc800 + block.origin - oldOrigin + (block === entry ? 0 : call.cost.bytes),
                    instructions:
                      block === entry ? [call, ...block.instructions] : block.instructions,
                  };
                }),
              },
        ),
        helper,
        ...(kind === "transitive" ? [bridge] : []),
      ],
    });
    if (kind === "disjoint") expect(cycles.kind).toBe("exact");
    else expect(cycles).toEqual({ kind: "unknown" });
  },
);
