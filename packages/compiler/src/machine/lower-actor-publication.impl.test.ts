import { beforeAll, expect, it } from "vitest";
import { placedPublication } from "../../test-support/actor-publication-fixture.js";
import { actorPublicationShape } from "./actor-publication-shape.js";
import { publishWithDirectReads } from "./lower-actor-publication.js";
import { bindingLabel } from "./lower-control.js";
import type { MachineFunction } from "./machine-types.js";

let fixture: ReturnType<typeof placedPublication>;
beforeAll(() => {
  fixture = placedPublication();
});

/** Lower the fixture again with the direct-read link applied to its functions. */
function directReads(functions: readonly MachineFunction[]) {
  const { checked, candidate, actorPublication } = fixture;
  return publishWithDirectReads(
    functions,
    checked.program,
    actorPublication,
    candidate.lowered.inventory,
    checked.profile,
  );
}

function sourceOrderBody(): MachineFunction {
  const { candidate, actorPublication } = fixture;
  const body = candidate.lowered.program.functions.find(
    ({ sourceFunction }) => sourceFunction === actorPublication.id,
  );
  if (body === undefined) throw new Error("Missing the lowered publication");
  return body;
}

/** Device accesses in program order; ordinary RAM effects are not part of them. */
function deviceAccesses(fn: MachineFunction): string[] {
  return fn.blocks.flatMap(({ instructions }) =>
    instructions.flatMap(({ memory }) =>
      memory
        .filter(({ volatile }) => volatile)
        .map(({ kind, address }) => `${kind} ${JSON.stringify(address)}`),
    ),
  );
}

/** Ordinary reads of module globals, in program order. */
function plainGlobalReads(fn: MachineFunction): string[] {
  return fn.blocks.flatMap(({ instructions }) =>
    instructions.flatMap(({ memory }) =>
      memory.flatMap(({ kind, volatile, address }) =>
        kind === "read" && !volatile && address.kind === "symbolic" ? [address.label] : [],
      ),
    ),
  );
}

function bodyBytes(fn: MachineFunction): number {
  return fn.blocks.reduce(
    (total, { instructions, terminator }) =>
      total +
      instructions.reduce((sum, { cost }) => sum + cost.bytes, 0) +
      (terminator.cost?.bytes ?? 0),
    0,
  );
}

it("replaces only the publication body and keeps its device accesses in order", () => {
  const functions = fixture.candidate.lowered.program.functions;
  const replaced = directReads(functions);
  if (replaced === undefined) throw new Error("The source-order body was not replaced");
  const original = sourceOrderBody();
  const changed = replaced.flatMap((fn, index) => (fn === functions[index] ? [] : [fn]));
  expect(changed).toHaveLength(1);
  const [body] = changed;
  expect(body!.id).toBe(original.id);
  expect(body!.blocks.map(({ label }) => label)).toEqual(original.blocks.map(({ label }) => label));
  expect(body!.observerBlocks).toBe(original.observerBlocks);
  expect(deviceAccesses(body!)).toEqual(deviceAccesses(original));
  // Four player position accesses, four enemy position accesses, two pointers.
  expect(deviceAccesses(body!)).toHaveLength(10);
});

it("reads each plain input once, where it is used, and saves twelve bytes", () => {
  const replaced = directReads(fixture.candidate.lowered.program.functions);
  const original = sourceOrderBody();
  const body = replaced?.find(({ id }) => id === original.id);
  if (body === undefined) throw new Error("Missing the direct-read body");
  const shape = actorPublicationShape(fixture.checked.program, fixture.actorPublication);
  if (shape === undefined) throw new Error("Missing the publication shape");
  const [player, feet, enemy, frame] = shape.inputs.map(({ place }) =>
    bindingLabel("global", place.root),
  );
  // The source order reads the frame twice and parks the enemy column in a
  // private home; the direct form needs neither.
  expect(plainGlobalReads(original)).toEqual([player, feet, enemy, frame, frame]);
  expect(plainGlobalReads(body)).toEqual([feet, player, enemy, frame]);
  expect(
    body.blocks.some(({ instructions }) => instructions.some(({ mode }) => mode === "storage")),
  ).toBe(false);
  expect(bodyBytes(original) - bodyBytes(body)).toBe(12);
});

it("leaves a body that an earlier rewrite changed", () => {
  const functions = fixture.candidate.lowered.program.functions;
  const original = sourceOrderBody();
  const [entry, ...rest] = original.blocks;
  const edited: MachineFunction = {
    ...original,
    blocks: [{ ...entry!, instructions: entry!.instructions.slice(1) }, ...rest],
  };
  expect(directReads(functions.map((fn) => (fn === original ? edited : fn)))).toBeUndefined();
});

it("needs a publication source and a single matching body", () => {
  const { checked, candidate } = fixture;
  const functions = candidate.lowered.program.functions;
  expect(
    publishWithDirectReads(
      functions,
      checked.program,
      undefined,
      candidate.lowered.inventory,
      checked.profile,
    ),
  ).toBeUndefined();
  const original = sourceOrderBody();
  expect(directReads([...functions, { ...original, id: `${original.id}.copy` }])).toBeUndefined();
});
