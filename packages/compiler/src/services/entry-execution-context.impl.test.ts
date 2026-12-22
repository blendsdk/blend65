import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { machineInstruction } from "../machine/lower-control.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { measureCooperativeCycles } from "../../test-support/cooperative-cycle-fixture.js";

const input = effectFixture("module Game; function main():void {}", "none", false);
const program = input.reference.shared.layout.program;

it("should charge reused proof work without poisoning the cache after a small budget fails", () => {
  let charged = 0;
  expect(closedExecutionContext(program, () => false)).toBeNull();
  const context = closedExecutionContext(program, (amount) => {
    charged += amount;
    return true;
  });
  expect(charged).toBeGreaterThan(0);
  expect(context?.interruptsClosed).toBe(true);
  expect(closedExecutionContext(program)).toBe(context);
});

it("should not reuse interrupt closure for a different source-root context", () => {
  const source = program.cycleSource;
  const main = source?.roots.find((root) => root.kind === "main");
  if (!source || main?.kind !== "main") throw new Error("Missing actual main root");
  const different = {
    ...source,
    roots: [...source.roots, { kind: "callable" as const, function: main.function }],
  };
  expect(closedExecutionContext(program, () => true, different)?.interruptsClosed).toBe(false);
  expect(closedExecutionContext(program)?.interruptsClosed).toBe(true);
});

it.each([1, 0xc000])("should inspect the entire indexed stack-write envelope from %i", (base) => {
  const changed = {
    ...program,
    functions: [],
    startup: {
      id: "startup",
      blocks: [
        {
          label: "entry",
          origin: 0x1000,
          instructions: [
            machineInstruction(NMOS_6510, "ldx", "immediate", { kind: "immediate", value: 255 }),
            machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value: 0 }),
            machineInstruction(NMOS_6510, "sta", "absolute-x", { kind: "absolute", value: base }),
          ],
          terminator: { kind: "return" as const, opcode: "rts" as const },
        },
      ],
    },
  };
  expect(measureCooperativeCycles(changed)).toEqual(
    base === 1 ? { kind: "unknown" } : { kind: "exact", value: 15 },
  );
});
