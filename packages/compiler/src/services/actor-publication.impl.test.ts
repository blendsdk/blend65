import { beforeAll, expect, it } from "vitest";
import {
  placedPublication,
  roomSource as room,
} from "../../test-support/actor-publication-fixture.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { actorPublicationShape } from "../machine/actor-publication-shape.js";
import { directCallSites } from "../machine/call-site-facts.js";
import { machineCost, machineInstruction } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
} from "../machine/machine-types.js";
import { validateActorPublication } from "./size-observer-actor-publication.js";
import { actorCallersIgnoreState } from "./size-observer-actor-callers.js";
import type { FinalObserverInput } from "./size-observers.js";

let accepted: ReturnType<typeof placedPublication>;
beforeAll(() => {
  accepted = placedPublication();
});

/** Preserve every other laid-out function and source identity. */
function replaceFunction(
  original: MachineFunction,
  replacement: MachineFunction,
): FinalObserverInput {
  const { candidate } = accepted;
  const { shared } = candidate;
  const { layout } = shared;
  return {
    ...accepted,
    candidate: {
      ...candidate,
      shared: {
        ...shared,
        layout: {
          ...layout,
          program: {
            ...layout.program,
            functions: layout.program.functions.map((fn) => (fn === original ? replacement : fn)),
          },
        },
      },
    },
  };
}

it("rejects a placed high-bit path that adds the wrong amount", () => {
  expect(validateActorPublication(accepted)).toBeNull();
  const { machine, checked } = accepted;
  const [entry, high, tail] = machine.blocks;
  if (entry === undefined || high === undefined || tail === undefined)
    throw new Error("Missing the checked carry branches");
  const wrong = machineInstruction(
    checked.profile.cpu,
    "adc",
    "immediate",
    { kind: "immediate", value: 2 },
    [],
    high.instructions[0]?.source,
  );
  expect(
    validateActorPublication(
      replaceFunction(machine, {
        ...machine,
        blocks: [entry, { ...high, instructions: [wrong] }, tail],
      }),
    ),
  ).toMatchObject({ kind: "rejected", reason: expect.stringContaining("final instructions") });
});

it("rejects the source-order body when the plan selects direct reads", () => {
  const { candidate } = accepted;
  const { program } = candidate.lowered;
  const selection = program.storageSelection;
  if (selection === undefined) throw new Error("Missing the selected source facts");
  const claimed: FinalObserverInput = {
    ...accepted,
    candidate: {
      ...candidate,
      lowered: {
        ...candidate.lowered,
        program: {
          ...program,
          storageSelection: {
            ...selection,
            sourceFacts: { ...selection.sourceFacts, actorPublicationReads: true },
          },
        },
      },
    },
  };
  expect(validateActorPublication(claimed)).toMatchObject({
    kind: "rejected",
    reason: expect.stringContaining("final instructions"),
  });
});

it("rejects caller consumption of the clobbered coordinate register", () => {
  const { machine, candidate, checked } = accepted;
  const program = candidate.shared.layout.program;
  const sites = directCallSites([...program.functions, program.startup], machine.id);
  const site = sites?.[0];
  if (site === undefined) throw new Error("Missing a real machine call");
  const readsX = machineInstruction(checked.profile.cpu, "txa", "implied", null);
  const caller = {
    ...site.caller,
    blocks: site.caller.blocks.map((block) =>
      block === site.block
        ? {
            ...block,
            instructions: [
              ...block.instructions.slice(0, site.index + 1),
              readsX,
              ...block.instructions.slice(site.index + 1),
            ],
          }
        : block,
    ),
  };
  expect(validateActorPublication(replaceFunction(site.caller, caller))).toMatchObject({
    kind: "rejected",
    reason: expect.stringContaining("caller can observe"),
  });
});

it("keeps an intervening explicit VIC access outside the paired recipe", () => {
  const modified = room.replace(
    "  c64.vic.setSpritePosition(1, enemyX, 29 + GROUND * 8);",
    "  poke($D010, $5A);\n  c64.vic.setSpritePosition(1, enemyX, 29 + GROUND * 8);",
  );
  expect(modified).not.toBe(room);
  const { checked } = effectFixture(modified);
  expect(
    checked.program.semantic.functions.some((fn) => actorPublicationShape(checked.program, fn)),
  ).toBe(false);
});

it("does not mistake an interior transfer for a call to another body", () => {
  const { machine, checked, candidate } = accepted;
  const { cpu } = checked.profile;
  const call = (label: string) =>
    machineInstruction(cpu, "jsr", "absolute", {
      kind: "label",
      label,
    });
  const block = (
    label: string,
    instructions: readonly MachineInstruction[] = [],
    terminator: MachineBlock["terminator"] = { kind: "return" },
  ): MachineBlock => ({ label, instructions, terminator });
  const body = (id: string, ...blocks: readonly MachineBlock[]): MachineFunction => ({
    ...machine,
    id,
    blocks,
  });
  const actors = body("actors", block("actors.entry"));
  const bridge = body(
    "bridge",
    block("bridge.entry", [call("actors")], {
      kind: "jump",
      target: "leaf.interior",
      opcode: "jmp",
      cost: machineCost(cpu, "jmp", "absolute"),
    }),
  );
  const caller = body(
    "caller",
    block("caller.entry", [call("bridge"), machineInstruction(cpu, "txa", "implied", null)]),
  );
  const leaf = body(
    "leaf",
    block("leaf.entry", [], { kind: "fallthrough", target: "leaf.interior" }),
    block("leaf.interior"),
  );
  const veryDifferentCaller = body(
    "other",
    block("other.entry", [
      call("leaf"),
      ...["lda", "ldx", "ldy"].map((opcode) =>
        machineInstruction(cpu, opcode, "immediate", {
          kind: "immediate",
          value: 0,
        }),
      ),
      machineInstruction(cpu, "clc", "implied", null),
      machineInstruction(cpu, "clv", "implied", null),
    ]),
  );
  expect(
    actorCallersIgnoreState(
      {
        ...candidate.shared.layout.program,
        functions: [actors, bridge, caller, leaf, veryDifferentCaller],
      },
      actors,
    ),
  ).toBe(false);
});
