import { describe, expect, it } from "vitest";
import { borrowedLoopFixture } from "../../test-support/borrowed-loop-cycles-fixture.js";
import { machineInstruction } from "../machine/lower-control.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";

describe("borrowed object layout proof guards", () => {
  it.each(["missing", "stale", "profile"] as const)(
    "should not guess %s final storage homes",
    (kind) => {
      const input = borrowedLoopFixture();
      const program = input.reference.shared.layout.program;
      const cycleStorage =
        kind === "missing"
          ? undefined
          : {
              ...input.reference.shared.certificate.certificate,
              ...(kind === "stale" ? { inventoryHash: "stale" } : { profileId: "foreign" }),
            };
      expect(deriveEntryPathCycles({ ...program, cycleStorage })).toEqual({ kind: "unknown" });
    },
  );

  it("should not expose an incoming pointer before its writer closure has succeeded", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const fill = program.functions.find((fn) => fn.sourceName?.endsWith("fill"));
    const fact = program.cycleLoops?.find((fact) => fact.function.id === fill?.sourceFunction);
    const mapping = fill?.cycleBlocks ?? fill?.observerBlocks;
    const header = fill?.blocks.find(
      (block) => block.terminator.kind === "branch" && block.terminator.opcode === "bcc",
    );
    const parameter = program.certifiedStorage?.find(
      (request) => request.storageClass === "parameter" && request.type?.kind === "array",
    );
    const value = program.certifiedStorage?.find(
      (request) => request.storageClass === "parameter" && request.type?.kind === "scalar",
    );
    const pointerHome = program.cycleStorage?.homes.find(
      (home) => home.requestId === parameter?.id,
    );
    const valueHome = program.cycleStorage?.homes.find((home) => home.requestId === value?.id);
    if (!fill || !fact || !mapping || !header || !pointerHome || !valueHome)
      throw new Error("Missing actual source, mapping or storage facts");
    const extra = "extra-header-fragment";
    const changed = {
      ...fill,
      cycleBlocks: mapping.map(
        ([source, labels]) =>
          [source, source.id === fact.header.id ? [...labels, extra] : labels] as const,
      ),
      blocks: [
        ...fill.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((i) =>
            i.opcode === "lda" &&
            i.operand?.kind === "absolute" &&
            i.operand.value === valueHome.address
              ? machineInstruction(
                  input.checked.profile.cpu,
                  "sta",
                  i.mode,
                  { kind: "absolute", value: pointerHome.address },
                  [],
                  i.source,
                )
              : i,
          ),
        })),
        {
          label: extra,
          origin: header.origin,
          instructions: [],
          terminator: { kind: "unreachable" as const },
        },
      ],
    };
    expect(
      deriveEntryPathCycles({
        ...program,
        functions: program.functions.map((fn) => (fn === fill ? changed : fn)),
      }),
    ).toEqual({ kind: "unknown" });
  });

  it.each(["code", "carried value", "hardware"] as const)(
    "should not trust a borrowed object whose layout aliases %s",
    (kind) => {
      const input = borrowedLoopFixture();
      const program = input.reference.shared.layout.program;
      const fill = program.functions.find((fn) => fn.sourceName?.endsWith("fill"));
      const header = fill?.blocks.find(
        (block) => block.terminator.kind === "branch" && block.terminator.opcode === "bcc",
      );
      const value = program.certifiedStorage?.find(
        (request) => request.storageClass === "parameter" && request.type?.kind === "scalar",
      );
      const valueHome = program.cycleStorage?.homes.find((home) => home.requestId === value?.id);
      const placed = program.data.find((data) => data.sourceName?.endsWith("placed"));
      const target =
        kind === "code" ? header?.origin : kind === "hardware" ? 0xd001 : valueHome?.address;
      if (!placed || target === undefined) throw new Error("Missing actual proof dependencies");
      const cycleData = program.cycleData?.map(
        ([id, start]) => [id, id === placed.id ? target - 1 : start] as const,
      );
      expect(deriveEntryPathCycles({ ...program, cycleData })).toEqual({ kind: "unknown" });
    },
  );

  it("should check a different caller's alternative range against code", () => {
    const input = borrowedLoopFixture();
    const program = input.reference.shared.layout.program;
    const certificate = input.reference.shared.certificate.certificate;
    const local = program.certifiedStorage?.find(
      (request) => request.storageClass === "local" && request.type?.kind === "struct",
    );
    const fill = program.functions.find((fn) => fn.sourceName?.endsWith("fill"));
    const header = fill?.blocks.find(
      (block) => block.terminator.kind === "branch" && block.terminator.opcode === "bcc",
    );
    const target = header?.origin;
    if (!local || target === undefined) throw new Error("Missing actual local/callee facts");
    const cycleStorage = {
      ...certificate,
      homes: certificate.homes.map((home) =>
        home.requestId === local.id ? { ...home, address: target - 1 } : home,
      ),
    };
    const functions = program.functions.map((fn) =>
      !fn.sourceName?.endsWith("main")
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => {
              let called = false;
              let byte = 0;
              return {
                ...block,
                instructions: block.instructions.map((i) => {
                  if (i.opcode === "jsr") called = true;
                  if (
                    !called ||
                    byte >= 2 ||
                    i.opcode !== "lda" ||
                    i.mode !== "immediate" ||
                    i.operand?.kind !== "immediate"
                  )
                    return i;
                  const value = byte++ === 0 ? target & 255 : target >>> 8;
                  return { ...i, operand: { ...i.operand, value } };
                }),
              };
            }),
          },
    );
    expect(deriveEntryPathCycles({ ...program, cycleStorage, functions })).toEqual({
      kind: "unknown",
    });
  });
});
