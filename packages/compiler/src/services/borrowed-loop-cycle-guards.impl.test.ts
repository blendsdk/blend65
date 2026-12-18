import { describe, expect, it } from "vitest";
import { borrowedLoopFixture } from "../../test-support/borrowed-loop-cycles-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

/** Mutate one real bound body without moving code or fabricating a storage proof. */
function changeBody(
  program: MachineProgram,
  change: (instruction: MachineInstruction) => MachineInstruction,
): MachineProgram {
  return {
    ...program,
    functions: program.functions.map((fn) =>
      fn.sourceName?.endsWith("fill")
        ? {
            ...fn,
            blocks: fn.blocks.map((block) => ({
              ...block,
              instructions: block.instructions.map(change),
            })),
          }
        : fn,
    ),
  };
}

describe("borrowed loop physical proof guards", () => {
  it("should reject a rewritten incoming pointer home inside the loop", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const parameter = program.certifiedStorage?.find(
      (request) => request.storageClass === "parameter" && request.type?.kind === "array",
    );
    const value = program.certifiedStorage?.find(
      (request) => request.storageClass === "parameter" && request.type?.kind === "scalar",
    );
    const homes = input.reference.shared.certificate.certificate.homes;
    const pointerHome = homes.find((home) => home.requestId === parameter?.id);
    const valueHome = homes.find((home) => home.requestId === value?.id);
    if (!pointerHome || !valueHome) throw new Error("Missing actual parameter homes");
    let replaced = false;
    const changed = changeBody(program, (i) => {
      if (
        i.opcode !== "lda" ||
        i.operand?.kind !== "absolute" ||
        i.operand.value !== valueHome.address
      )
        return i;
      replaced = true;
      return machineInstruction(
        input.checked.profile.cpu,
        "sta",
        i.mode,
        { kind: "absolute", value: pointerHome.address },
        [],
        i.source,
      );
    });
    expect(replaced).toBe(true);
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
  });

  it.each([2000, 2001])(
    "should check a constant pointer displacement against extent %i",
    (length) => {
      const input = borrowedLoopFixture({ length });
      const program = input.reference.shared.layout.program;
      let replaced = false;
      const changed = changeBody(program, (i) => {
        if (i.opcode !== "ldy" || i.mode !== "immediate") return i;
        replaced = true;
        return { ...i, operand: { kind: "immediate", value: 1 } };
      });
      expect(replaced).toBe(true);
      expect(deriveEntryPathCycles(changed).kind).toBe(length === 2000 ? "unknown" : "exact");
    },
  );

  it("should not treat the counter's bytes as the borrow's high address byte", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const parameter = program.certifiedStorage?.find(
      (request) => request.storageClass === "parameter" && request.type?.kind === "array",
    );
    const counter = program.certifiedStorage?.find(
      (request) =>
        request.storageClass === "local" &&
        request.type?.kind === "scalar" &&
        request.type.name === "word",
    );
    const homes = input.reference.shared.certificate.certificate.homes;
    const pointerHome = homes.find((home) => home.requestId === parameter?.id);
    const counterHome = homes.find((home) => home.requestId === counter?.id);
    if (!pointerHome || !counterHome) throw new Error("Missing actual word homes");
    const changed = changeBody(program, (i) =>
      i.opcode === "lda" &&
      i.operand?.kind === "absolute" &&
      i.operand.value === pointerHome.address + 1
        ? { ...i, operand: { ...i.operand, value: counterHome.address + 1 } }
        : i,
    );
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
  });

  it("should protect the caller's encoded pointer setup from program writers", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const main = program.functions.find((fn) => fn.sourceName?.endsWith("main"));
    const origin = main?.blocks[0]?.origin;
    if (origin === undefined) throw new Error("Missing actual caller placement");
    const patch = machineInstruction(input.checked.profile.cpu, "sta", "absolute", {
      kind: "absolute",
      value: origin + 2,
    });
    const changed = {
      ...program,
      functions: [
        ...program.functions,
        {
          id: "setup-writer",
          blocks: [
            {
              label: "setup-writer-entry",
              origin: 0xc800,
              instructions: [patch],
              terminator: {
                kind: "return" as const,
                opcode: "rts" as const,
                cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
              },
            },
          ],
        },
      ],
    };
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
  });

  it("should require CLC before adding the incoming base and counter", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const changed = changeBody(program, (i) =>
      i.opcode === "clc"
        ? machineInstruction(input.checked.profile.cpu, "sec", "implied", null, [], i.source)
        : i,
    );
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
  });

  it("should require the actual indirect store to use the formed low/high pair", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const changed = changeBody(program, (i) =>
      i.mode === "indirect-indexed-y" && i.operand?.kind === "absolute"
        ? { ...i, operand: { ...i.operand, value: i.operand.value + 1 } }
        : i,
    );
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
  });

  it("should require the caller's complete local object to stay live across the call", () => {
    const input = borrowedLoopFixture({ callers: "local" });
    const program = input.reference.shared.layout.program;
    const certifiedStorage = program.certifiedStorage?.map((request) =>
      request.storageClass === "local" && request.type?.kind === "struct"
        ? { ...request, lifetime: { ...request.lifetime, callsCrossed: [] } }
        : request,
    );
    expect(deriveEntryPathCycles({ ...program, certifiedStorage })).toEqual({ kind: "unknown" });
  });

  it("should refuse unknown entry paths rather than extrapolating observed callers", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const fill = program.functions.find((fn) => fn.sourceName?.endsWith("fill"));
    if (!fill) throw new Error("Missing actual fill");
    const address = machineInstruction(input.checked.profile.cpu, "lda", "immediate", {
      kind: "label",
      label: fill.id,
      addressByte: "low",
    });
    const changed = {
      ...program,
      functions: [
        ...program.functions,
        {
          id: "address-user",
          blocks: [
            {
              label: "address-user-entry",
              origin: 0xc800,
              instructions: [address],
              terminator: { kind: "unreachable" as const },
            },
          ],
        },
      ],
    };
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
  });

  it("should authenticate every caller, not only the first placed-object call", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    let replaced = false;
    const functions = program.functions.map((fn) =>
      !fn.sourceName?.endsWith("main")
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => {
              let called = false;
              return {
                ...block,
                instructions: block.instructions.map((i) => {
                  if (i.opcode === "jsr") called = true;
                  if (
                    !called ||
                    replaced ||
                    i.opcode !== "lda" ||
                    i.mode !== "immediate" ||
                    i.operand?.kind !== "immediate"
                  )
                    return i;
                  replaced = true;
                  return machineInstruction(
                    input.checked.profile.cpu,
                    "lda",
                    "zero-page",
                    { kind: "absolute", value: 0x10 },
                    [],
                    i.source,
                  );
                }),
              };
            }),
          },
    );
    expect(replaced).toBe(true);
    expect(deriveEntryPathCycles({ ...program, functions })).toEqual({ kind: "unknown" });
  });

  it("should require an exact array subobject rather than merely enough enclosing bytes", () => {
    const input = borrowedLoopFixture({ callers: "local" });
    const program = input.reference.shared.layout.program;
    const certifiedStorage = program.certifiedStorage?.map((request) =>
      request.storageClass === "local" && request.type?.kind === "struct"
        ? {
            ...request,
            type: {
              kind: "array" as const,
              element: { kind: "scalar" as const, name: "byte" as const },
              length: request.bytes,
              size: request.bytes,
            },
          }
        : request,
    );
    expect(deriveEntryPathCycles({ ...program, certifiedStorage })).toEqual({ kind: "unknown" });
  });

  it("should not borrow another routine's local request as backing", () => {
    const input = borrowedLoopFixture({ callers: "local" });
    const program = input.reference.shared.layout.program;
    const fill = program.functions.find((fn) => fn.sourceName?.endsWith("fill"));
    if (!fill?.sourceFunction) throw new Error("Missing actual fill owner");
    const owner = { ...fill.sourceFunction, sourceId: "foreign.blend" };
    expect(
      program.certifiedStorage?.some(
        (request) =>
          request.storageClass === "local" &&
          request.type?.kind === "struct" &&
          bindingIdentityKey(request.owner) !== bindingIdentityKey(owner),
      ),
    ).toBe(true);
    const certifiedStorage = program.certifiedStorage?.map((request) =>
      request.storageClass === "local" && request.type?.kind === "struct"
        ? { ...request, owner }
        : request,
    );
    expect(deriveEntryPathCycles({ ...program, certifiedStorage })).toEqual({ kind: "unknown" });
  });
});
