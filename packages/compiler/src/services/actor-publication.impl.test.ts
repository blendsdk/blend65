import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { actorPublicationShape } from "../machine/actor-publication-shape.js";
import { directCallSites } from "../machine/call-site-facts.js";
import { machineCost, machineInstruction } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
} from "../machine/machine-types.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { heldRawRows, orderedScreenFills, rawOrdinalRows } from "../semantic/ordered-raw-writes.js";
import { validateActorPublication } from "./size-observer-actor-publication.js";
import { actorCallersIgnoreState } from "./size-observer-actor-callers.js";
import type { FinalObserverInput } from "./size-observers.js";
import {
  closeCanonicalReference,
  closeCanonicalStorage,
  closeSizeCandidate,
  sizeSelectionPlans,
} from "./size-selection.js";

const room = readFileSync(
  new URL("../../../../examples/ledge-room/src/room.blend", import.meta.url),
  "utf8",
).replace(/^module Room;/mu, "module Game;");

/** Close an actual placement before mutating only the proof endpoint. */
function placedPublication() {
  const { checked } = effectFixture(room);
  const actorPublication = checked.program.semantic.functions.find(
    (fn) => actorPublicationShape(checked.program, fn) !== undefined,
  );
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const canonical = closeCanonicalStorage(checked, facts);
  if (canonical.kind !== "complete") throw new Error("Missing canonical storage");
  const reference = closeCanonicalReference(canonical.value);
  const plan = sizeSelectionPlans({ checked }).find(
    (row) =>
      row.nonLoopBundle === "direct" &&
      row.loopPolicy === "original" &&
      row.startupPolicy === "full",
  );
  if (reference.kind !== "feasible" || plan === undefined || actorPublication === undefined)
    throw new Error("Missing checked publication and layout");
  const loops = deriveFixedLoopFacts(checked.program, checked.loopNesting, true);
  const rows = rawOrdinalRows(loops);
  const result = closeSizeCandidate({
    checked,
    reference,
    optimizationFacts: {
      ...facts,
      deadHomes: reference.checked.deadHomes,
      unreadBytes: reference.checked.unreadBytes ?? new Set<string>(),
    },
    plan: {
      ...plan,
      sourceFacts: {
        ...plan.sourceFacts,
        omitDeadRestore: true,
        spriteCoordinates: true,
        spritePointers: true,
        orderedScreenFills: orderedScreenFills(checked.program, loops),
        orderedScreenFillUsesPointers: true,
        rawOrdinalRows: rows,
        heldRawRows: heldRawRows(rows),
        actorPublication,
      },
    },
  });
  if (result.kind !== "complete")
    throw new Error(result.kind === "rejected" ? result.reason : JSON.stringify(result.failure));
  const { pipeline, shared } = result.value;
  const machine = shared.layout.program.functions.find(
    ({ sourceFunction }) => sourceFunction === actorPublication.id,
  );
  if (machine === undefined) throw new Error("Missing placed publication");
  return { checked, reference, candidate: { lowered: pipeline.lowered, shared }, machine };
}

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
