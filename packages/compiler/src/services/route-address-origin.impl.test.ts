import { expect, it } from "vitest";
import {
  routeBranchSource,
  routeMoveData,
  routePair,
  routeProgram,
} from "../../test-support/route-input-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { boundAddressByte, boundAddressOrigin } from "../machine/bound-address-origins.js";
import { selectTargetProfile } from "../target/profile.js";
import { routeStableAddress } from "./route-address-inputs.js";
import { routePlacementInput } from "./route-memory.js";

it("should refuse a relocated buffer address folded through constant arithmetic and compared low", () => {
  const raw = routeProgram(routeBranchSource("let buf: byte[8];", "lo(word(&buf) + 3) != 0"));
  const direct = routeMoveData(raw, "Game.buf", 0x30fc);
  const candidate = routeMoveData(raw, "Game.buf", 0x3100);
  const paired = routePair(direct, candidate);
  expect(paired.pairs).toBeDefined();
  expect(paired.pairs?.some((pair) => pair.edges.length === 2 && pair.uncorrelated)).toBe(true);
});

it("should retain bound local address provenance independently of arithmetic consumer spans", () => {
  const raw = routeProgram(routeBranchSource("", "lo(word(&buf) + 3) != 0", "let buf: byte[8];"));
  const request = raw.certifiedStorage!.find(
    (item) => item.storageClass === "local" && item.bytes === 8,
  )!;
  expect(request).toBeDefined();
  const bound = raw.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .filter(
      (instruction) =>
        instruction.operand?.kind === "immediate" &&
        boundAddressOrigin(instruction)?.requestId === request.id,
    );
  expect(bound.length).toBeGreaterThan(0);
  const consumer = raw
    .cycleSource!.semantic.functions.flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
    .find((operation) => operation.kind === "binary" && operation.operator === "+")!;
  expect(consumer).toBeDefined();
  const direct = {
    ...raw,
    cycleStorage: {
      ...raw.cycleStorage!,
      homes: raw.cycleStorage!.homes.map((home) =>
        home.requestId === request.id ? { ...home, address: 0x30fc } : home,
      ),
    },
    functions: raw.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) => {
          const operand = instruction.operand;
          const origin = boundAddressOrigin(instruction);
          if (operand?.kind !== "immediate" || origin?.requestId !== request.id) return instruction;
          return {
            ...instruction,
            source: consumer.span,
            operand: boundAddressByte(origin, 0x30fc),
          };
        }),
      })),
    })),
  };
  const candidate = {
    ...direct,
    cycleStorage: {
      ...direct.cycleStorage,
      homes: direct.cycleStorage.homes.map((home) =>
        home.requestId === request.id ? { ...home, address: 0x3100 } : home,
      ),
    },
    functions: direct.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) => {
          const operand = instruction.operand;
          const origin = boundAddressOrigin(instruction);
          if (operand?.kind !== "immediate" || origin?.requestId !== request.id) return instruction;
          return {
            ...instruction,
            operand: boundAddressByte(origin, 0x3100),
          };
        }),
      })),
    })),
  };
  const paired = routePair(direct, candidate);
  const materialization = direct.functions
    .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
    .find(
      (instruction) =>
        instruction.operand?.kind === "immediate" &&
        boundAddressOrigin(instruction)?.requestId === request.id,
    )!;
  expect(materialization).toBeDefined();
  expect(routePlacementInput(materialization)).toBe(true);
  expect(routeStableAddress(materialization, direct, candidate, { remaining: 200_000 })).toBe(
    false,
  );
  expect(paired.pairs).toBeDefined();
  expect(paired.pairs?.some((pair) => pair.edges.length === 2 && pair.uncorrelated)).toBe(true);
});

it("should compare the function variant actually addressed rather than the first source match", () => {
  const raw = routeProgram(`module Game;
function helper(): byte { return peek($D011); }
function main(): void { poke($C200, helper()); }`);
  const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
  if (selected.kind !== "complete") throw new Error("Missing address-variant target");
  const helper = raw.functions.find((fn) => fn.sourceName === "Game.helper")!;
  const variant = {
    ...helper,
    id: helper.id + ".variant",
    blocks: helper.blocks.map((block) => ({ ...block, origin: 0x3000 })),
  };
  const direct = { ...raw, functions: [...raw.functions, variant] };
  const candidate = {
    ...direct,
    functions: direct.functions.map((fn) =>
      fn !== variant
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => ({ ...block, origin: 0x3100 })),
          },
    ),
  };
  const address = machineInstruction(selected.profile.cpu, "lda", "immediate", {
    kind: "label",
    label: variant.id,
    addressByte: "high",
  });
  expect(routeStableAddress(address, direct, direct, { remaining: 200_000 })).toBe(true);
  expect(routeStableAddress(address, direct, candidate, { remaining: 200_000 })).toBe(false);
  expect(routeStableAddress(address, direct, raw, { remaining: 200_000 })).toBe(false);
});
