import { describe, expect, it } from "vitest";
import { roomSource } from "../../test-support/actor-publication-fixture.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { inputGuardShape } from "../machine/input-guard-shape.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineFunction } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { inventoryStorage } from "./inventory.js";
import { releasableHomes } from "./released-homes.js";
import type { StorageRequest } from "./storage-types.js";

/** Real storage requests of a small program, found by their declaration text. */
function requestsOf(source: string) {
  const { checked } = effectFixture(source);
  const { requests } = inventoryStorage(checked.program, { preferZeroPage: true });
  const text = Buffer.from(source);
  const named = (declaration: string) => {
    const request = requests.find(
      ({ source: span }) =>
        span !== null && text.subarray(span.start, span.end).toString() === declaration,
    );
    if (request === undefined) throw new Error(`Missing ${declaration}`);
    return request;
  };
  return { requests, named };
}

const startup: MachineFunction = {
  id: "startup",
  blocks: [{ label: "startup.entry", instructions: [], terminator: { kind: "return" } }],
};

/** A main-line body that records these homes as unmaterialized and touches `accessed`. */
function body(
  unmaterialized: readonly string[],
  accessed: readonly string[] = [],
  domain: "main" | "irq" = "main",
): MachineFunction {
  return {
    id: "fn.main",
    executionContext: { domain },
    unmaterializedHomes: unmaterialized,
    blocks: [
      {
        label: "fn.main.entry",
        instructions: accessed.map((requestId) =>
          machineInstruction(NMOS_6510, "lda", "storage", {
            kind: "storage",
            requestId,
            offset: 0,
          }),
        ),
        terminator: { kind: "return" },
      },
    ],
  };
}

const source = `module Game;
function use(value: byte): void { poke($c000, value); }
function main(): void {
  let flag: byte = peek($c001);
  let wide: word = peekw($c002);
  use(flag);
  pokew($c004, wide);
}`;

describe("releasable function homes", () => {
  const { requests, named } = requestsOf(source);
  const flag = named("let flag: byte = peek($c001);");
  const wide = named("let wide: word = peekw($c002);");
  const releasable = (functions: readonly MachineFunction[], rows = requests) =>
    releasableHomes(undefined, functions, startup, rows);

  it("releases a one-byte main-line local that a body recorded as unmaterialized", () => {
    expect(releasable([body([flag.id])]).has(flag.id)).toBe(true);
  });

  it("keeps it when any instruction still names the home", () => {
    expect(releasable([body([flag.id], [flag.id])]).has(flag.id)).toBe(false);
  });

  it("keeps an unused home that no transformation recorded", () => {
    expect(releasable([body([])]).has(flag.id)).toBe(false);
  });

  it("keeps a home only an interrupt body recorded", () => {
    expect(releasable([body([flag.id], [], "irq")]).has(flag.id)).toBe(false);
  });

  it("keeps wide, persistent and non-local homes", () => {
    const persistent: StorageRequest = { ...flag, persistent: true };
    const parameter = requests.find(({ storageClass }) => storageClass === "parameter");
    if (parameter === undefined) throw new Error("Missing parameter");
    const all = [wide.id, parameter.id, flag.id];
    expect(releasable([body(all)]).has(wide.id)).toBe(false);
    expect(releasable([body(all)]).has(parameter.id)).toBe(false);
    expect(
      releasable(
        [body(all)],
        requests.map((row) => (row.id === flag.id ? persistent : row)),
      ).has(flag.id),
    ).toBe(false);
  });
});

describe("direction flags the saved-input guard tests directly", () => {
  const { checked } = effectFixture(roomSource);
  const guard = checked.program.semantic.functions.find((fn) => inputGuardShape(fn) !== undefined);
  const shape = guard === undefined ? undefined : inputGuardShape(guard);
  if (guard === undefined || shape === undefined) throw new Error("Missing the Room's guard");
  const { requests } = inventoryStorage(checked.program, { preferZeroPage: true });
  const right = requests.find(
    ({ binding }) =>
      binding !== null &&
      bindingIdentityKey(binding) === bindingIdentityKey(shape.rightStore.place.root),
  );
  if (right === undefined) throw new Error("Missing the right flag's home");
  const facts = { inputGuardFunctions: [guard] };

  it("releases the flag's home only when the guard rewrite was selected", () => {
    expect(releasableHomes(facts, [body([])], startup, requests).has(right.id)).toBe(true);
    expect(releasableHomes(undefined, [body([])], startup, requests).has(right.id)).toBe(false);
  });

  it("keeps the flag's home when an instruction still names it", () => {
    expect(releasableHomes(facts, [body([], [right.id])], startup, requests).has(right.id)).toBe(
      false,
    );
  });
});
