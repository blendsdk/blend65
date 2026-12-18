import { describe, expect, it } from "vitest";
import type { MachineBlock, MachineInstruction } from "../machine/machine-types.js";
import { machineInstruction } from "../machine/lower-control.js";
import { evaluateLoopControl } from "./entry-loop-cycles.js";
import { deriveEntryPathCycles } from "./entry-path-cycles.js";
import {
  placedLoopFixture as fixture,
  changeLoopBlock as changeBlock,
} from "../../test-support/entry-loop-control-fixture.js";

describe("bounded final loop-control evaluation", () => {
  it.each([
    [0, 255, 5, "byte"],
    [255, 255, 5, "byte"],
    [65530, 65535, 5, "word"],
  ] as const)(
    "should evaluate the actual width-safe terminal %i..<%i step %i %s",
    (start, bound, step, type) => {
      const f = fixture(start, bound, step, "none", type);
      expect(f.evaluate().result).not.toBeNull();
    },
  );

  it.each(["absolute-x", "absolute-y", "indirect-indexed-y"] as const)(
    "should reject a bounded or unclassified preheader %s write",
    (mode) => {
      const f = fixture(254, 257);
      const header = f.program.functions
        .flatMap((fn) => fn.blocks)
        .find((b) => b.label === f.region.header)!;
      const indirect = mode === "indirect-indexed-y";
      const prefix = (base: number) => [
        machineInstruction(f.cpu, mode === "absolute-x" ? "ldx" : "ldy", "immediate", {
          kind: "immediate",
          value: 5,
        }),
        machineInstruction(f.cpu, "lda", "immediate", { kind: "immediate", value: 0 }),
        machineInstruction(f.cpu, "sta", mode, { kind: "absolute", value: base }),
      ];
      const bytes = prefix(0x20).reduce((n, i) => n + i.cost.bytes, 0);
      const changed = changeBlock(f.program, f.region.seed, (b) => ({
        ...b,
        instructions: [...prefix(indirect ? 0x20 : header.origin! + bytes - 1), ...b.instructions],
      }));
      expect(f.evaluate(changed).result).toBeNull();
      const disjoint = changeBlock(f.program, f.region.seed, (b) => ({
        ...b,
        instructions: [
          ...prefix(0xc100).map((i) =>
            i.opcode === "sta"
              ? machineInstruction(f.cpu, "sta", "absolute-x", { kind: "absolute", value: 0xc100 })
              : i,
          ),
          ...b.instructions,
        ],
      }));
      expect(f.evaluate(disjoint).result).not.toBeNull();
    },
  );

  it.each([
    ["branch", true, 3],
    ["branch", false, 2],
    ["long-branch", true, 3],
    ["long-branch", false, 5],
  ] as const)(
    "should price a %s by its outcome when both edges share a target, taken=%s",
    (kind, taken, clocks) => {
      const f = fixture(0, 8000, 320);
      const base = f.evaluate().result;
      if (!base) throw new Error("Expected the real unmodified loop");
      const update = [...f.region.update][0]!;
      const join = `${update}.same-target`;
      const program = {
        ...f.program,
        functions: f.program.functions.map((fn) => {
          let pc = fn.blocks[0]!.origin!;
          const expanded = fn.blocks.flatMap((b): MachineBlock[] => {
            if (b.label !== update) return [b];
            const instructions = [
              ...b.instructions,
              machineInstruction(f.cpu, taken ? "clc" : "sec", "implied", null),
            ];
            const conditional: MachineBlock = {
              ...b,
              instructions,
              terminator:
                kind === "branch"
                  ? {
                      kind,
                      opcode: "bcc",
                      target: join,
                      fallthrough: join,
                      uses: { registers: [], flags: ["c"] },
                      cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
                    }
                  : {
                      kind,
                      opcode: "bcc",
                      fallthrough: join,
                      uses: { registers: [], flags: ["c"] },
                      cost: { bytes: 5, minCycles: 3, maxCycles: 5 },
                      jump: {
                        kind: "jump",
                        opcode: "jmp",
                        target: join,
                        cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
                      },
                    },
            };
            return [
              conditional,
              {
                label: join,
                instructions: [],
                terminator: {
                  kind: "jump",
                  opcode: "jmp",
                  target: f.region.header,
                  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
                },
              },
            ];
          });
          return {
            ...fn,
            blocks: expanded.map((b) => {
              const origin = pc;
              pc +=
                b.instructions.reduce((n, i) => n + i.cost.bytes, 0) +
                ("cost" in b.terminator ? b.terminator.cost.bytes : 0);
              return { ...b, origin };
            }),
          };
        }),
      };
      const region = {
        ...f.region,
        update: new Set([...f.region.update, join]),
        members: new Set([...f.region.members, join]),
      };
      const blocks = new Map(
        [program.startup, ...program.functions].flatMap((fn) =>
          fn.blocks.map((b) => [b.label, b] as const),
        ),
      );
      const result = evaluateLoopControl(region, f.fact, blocks, program, true, {
        remaining: 2_000_000,
        used: 0,
      });
      expect(result).toEqual({
        first: base.first,
        last: base.last + 24 * (2 + clocks),
        normal: base.normal + 25 * (2 + clocks),
      });
    },
  );

  it.each([
    [0, 0, 1],
    [0, 1, 1],
    [9, 8, 1],
    [254, 257, 1],
    [0, 10, 8],
    [0, 8000, 320],
    [0, 65535, 1],
  ])("should authenticate %i..<%i step %i", (start, bound, step) => {
    const f = fixture(start, bound, step);
    expect(f.evaluate().result).not.toBeNull();
    expect(deriveEntryPathCycles(f.program).kind).toBe("exact");
  });

  it("should count split carry fragments and bound work at 65,535 trips", () => {
    const f = fixture(0, 65535);
    const measured = f.evaluate();
    expect(measured.result).not.toBeNull();
    expect(measured.work).toBeLessThan(1_500_000);
    console.info("65,535-trip control work", measured.work);
  });

  it("should fail closed on budget exhaustion or a missing binary guarantee", () => {
    const f = fixture(254, 257);
    expect(f.evaluate(f.program, 1).result).toBeNull();
    expect(f.evaluate(f.program, 2_000_000, false).result).toBeNull();
  });

  it("should price the final test and update shapes in direct and optimized code", () => {
    for (const mode of ["none", "size"] as const) {
      const f = fixture(254, 257, 1, mode);
      // Four tests: 3*15 + 14. Three updates: 9 + 17 + 9 = 35.
      expect(f.evaluate().result).toEqual({ normal: 94, first: 15, last: 71 });
      expect(deriveEntryPathCycles(f.program).kind).toBe("exact");
    }
  });

  it("should price the same word counter in contiguous zero-page homes", () => {
    const f = fixture(254, 257);
    const operand = f.program.functions
      .flatMap((fn) => fn.blocks)
      .find((b) => b.label === f.region.header)!.instructions[0]!.operand;
    if (operand?.kind !== "absolute") throw new Error("Expected the real counter's absolute home");
    const moved = {
      ...f.program,
      functions: f.program.functions.map((fn) => {
        let pc = fn.blocks[0]!.origin!;
        return {
          ...fn,
          blocks: fn.blocks.map((b) => {
            const origin = pc;
            const instructions = b.instructions.map((i) =>
              i.operand?.kind === "absolute" &&
              (i.operand.value === operand.value || i.operand.value === operand.value + 1)
                ? machineInstruction(f.cpu, i.opcode, "zero-page", {
                    kind: "absolute",
                    value: 0x20 + i.operand.value - operand.value,
                  })
                : i,
            );
            pc +=
              instructions.reduce((n, i) => n + i.cost.bytes, 0) +
              ("cost" in b.terminator ? b.terminator.cost.bytes : 0);
            return { ...b, instructions, origin };
          }),
        };
      }),
    };
    // Four tests cost 3*13+12; the three updates cost 8+15+8.
    expect(f.evaluate(moved).result).toEqual({ normal: 82, first: 13, last: 62 });
  });

  it("should reject a machine update that disagrees with the source recurrence", () => {
    const f = fixture(0, 8000, 320);
    const changed = changeBlock(f.program, [...f.region.update][0]!, (b) => ({
      ...b,
      instructions: b.instructions.map((i) =>
        i.opcode === "adc" && i.operand?.kind === "immediate" && i.operand.value === 64
          ? { ...i, operand: { ...i.operand, value: 65 } }
          : i,
      ),
    }));
    expect(f.evaluate(changed).result).toBeNull();
  });

  it("should reject a test that executes a different trip count", () => {
    const f = fixture(254, 257);
    const changed = changeBlock(f.program, f.region.header, (b) => ({
      ...b,
      instructions: b.instructions.map((i) =>
        i.opcode === "cmp" ? { ...i, operand: { kind: "immediate", value: 2 } } : i,
      ),
    }));
    expect(f.evaluate(changed).result).toBeNull();
  });

  it("should require the header to preserve the counter even on a zero-trip loop", () => {
    const f = fixture(0, 0);
    const changed = changeBlock(f.program, f.region.header, (b) => {
      const high = b.instructions[2]!.operand;
      if (high?.kind !== "absolute") throw new Error("Expected the real high counter byte");
      return {
        ...b,
        instructions: [machineInstruction(f.cpu, "inc", "absolute", high), ...b.instructions],
      };
    });
    expect(f.evaluate(changed).result).toBeNull();
  });

  it("should not price a counter exposed to an unproved external entry", () => {
    const f = fixture(254, 257);
    const source = {
      ...f.fact,
      program: {
        ...f.fact.program,
        roots: [
          ...f.fact.program.roots,
          { kind: "callable" as const, function: f.fact.function.id },
        ],
      },
    };
    expect(f.evaluate(f.program, 2_000_000, true, source).result).toBeNull();
  });

  it("should reject stale seed bytes after a call but accept initialization after it", () => {
    const f = fixture(254, 257);
    const target = {
      ...f.program,
      functions: [
        ...f.program.functions,
        {
          id: "callee",
          blocks: [
            {
              label: "callee.entry",
              origin: 0xc800,
              instructions: [],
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
    const call = machineInstruction(f.cpu, "jsr", "absolute", { kind: "label", label: "callee" });
    const after = changeBlock(target, f.region.seed, (b) => ({
      ...b,
      instructions: [...b.instructions, call],
    }));
    const before = changeBlock(target, f.region.seed, (b) => ({
      ...b,
      instructions: [call, ...b.instructions],
    }));
    expect(f.evaluate(after).result).toBeNull();
    expect(f.evaluate(before).result).not.toBeNull();
  });

  it("should not enter a carry fragment through another function", () => {
    const f = fixture(254, 257);
    const high = [...f.region.update].find((s) => s.endsWith(".high"))!;
    const foreign: MachineBlock = {
      label: "foreign",
      origin: 0xc800,
      instructions: [],
      terminator: {
        kind: "jump",
        opcode: "jmp",
        target: high,
        cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
      },
    };
    expect(
      f.evaluate({
        ...f.program,
        functions: [...f.program.functions, { id: "foreign-fn", blocks: [foreign] }],
      }).result,
    ).toBeNull();
    expect(
      f.evaluate({
        ...f.program,
        functions: f.program.functions.map((fn) => ({
          ...fn,
          blocks: fn.blocks.filter((b) => b.label !== high),
        })),
      }).result,
    ).toBeNull();
  });

  it("should discard body-produced A, C and temporary bytes before the update", () => {
    const f = fixture(254, 257);
    const lowOperand = f.program.functions
      .flatMap((fn) => fn.blocks)
      .find((b) => b.label === f.region.header)!.instructions[0]!.operand;
    if (lowOperand?.kind !== "absolute") throw new Error("Expected the bound counter");
    const low = lowOperand.value;
    const at = (op: string, value: number) =>
      machineInstruction(f.cpu, op, "absolute", { kind: "absolute", value });
    const imm = (op: string, value: number) =>
      machineInstruction(f.cpu, op, "immediate", { kind: "immediate", value });
    const implied = (op: string) => machineInstruction(f.cpu, op, "implied", null);
    const poisoned = changeBlock(f.program, f.region.body, (b) => ({
      ...b,
      instructions: [imm("lda", 7), implied("sec"), at("sta", 0x40), ...b.instructions],
    }));
    const update = (instructions: MachineInstruction[]) =>
      changeBlock(poisoned, [...f.region.update][0]!, (b) => ({
        ...b,
        instructions,
        terminator: {
          kind: "jump",
          opcode: "jmp",
          target: f.region.header,
          cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
        },
      }));
    const chain = [
      at("lda", low),
      implied("clc"),
      imm("adc", 1),
      at("sta", 0x40),
      at("lda", low + 1),
      imm("adc", 0),
      at("sta", 0x41),
      at("lda", 0x40),
      at("sta", low),
      at("lda", 0x41),
      at("sta", low + 1),
    ];
    expect(f.evaluate(update(chain)).result).not.toBeNull();
    expect(f.evaluate(update(chain.slice(1))).result).toBeNull(); // A read first.
    expect(f.evaluate(update(chain.filter((i) => i.opcode !== "clc"))).result).toBeNull();
    expect(f.evaluate(update([at("lda", 0x40), ...chain.slice(1)])).result).toBeNull();
    expect(f.evaluate(update([implied("sed"), ...chain, implied("cld")])).result).toBeNull();
  });

  it.each([
    ["high-byte alias", "sta", "absolute", 1],
    ["indexed wrap", "sta", "absolute-x", -254],
    ["unclassified indirect store", "sta", "indirect-indexed-y", -1],
    ["read-modify-write alias", "inc", "absolute", 1],
    ["processor-port write", "sta", "absolute", -2],
  ] as const)(
    "should apply %s interference and admit a disjoint direct store",
    (_, opcode, mode, delta) => {
      const f = fixture(254, 257);
      const header = f.program.functions
        .flatMap((fn) => fn.blocks)
        .find((b) => b.label === f.region.header)!;
      const operand = header.instructions[0]!.operand;
      if (operand?.kind !== "absolute") throw new Error("Expected a direct counter");
      const body = (value: number, selectedMode: string = mode, selectedOpcode: string = opcode) =>
        changeBlock(f.program, f.region.body, (b) => ({
          ...b,
          instructions: [
            machineInstruction(f.cpu, selectedOpcode, selectedMode, { kind: "absolute", value }),
          ],
        }));
      const result = f.evaluate(
        body(delta === -1 ? 0x20 : delta === -2 ? 1 : (operand.value + delta) & 65535),
      ).result;
      expect(result).toBeNull();
      expect(f.evaluate(body(0xc100, "absolute", "sta")).result).not.toBeNull();
    },
  );

  it.each(["header", "body"] as const)(
    "should reject a body store into a %s code operand",
    (fragment) => {
      const f = fixture(254, 257);
      const header = f.program.functions
        .flatMap((fn) => fn.blocks)
        .find((b) => b.label === (fragment === "header" ? f.region.header : f.region.body))!;
      const changed = changeBlock(f.program, f.region.body, (b) => ({
        ...b,
        instructions: [
          machineInstruction(f.cpu, "sta", "absolute", {
            kind: "absolute",
            value: header.origin! + 1,
          }),
        ],
      }));
      expect(f.evaluate(changed).result).toBeNull();
    },
  );

  it("should charge a placed page crossing on both common carry skips", () => {
    const f = fixture(254, 257);
    const header = f.program.functions
      .flatMap((fn) => fn.blocks)
      .find((b) => b.label === f.region.header)!;
    const delta = 0x10f0 - header.origin!;
    const moved = {
      ...f.program,
      functions: f.program.functions.map((fn) => ({
        ...fn,
        blocks: fn.blocks.map((b) => ({ ...b, origin: b.origin! + delta })),
      })),
    };
    expect(f.evaluate(moved).result).toEqual({ normal: 96, first: 15, last: 72 });
  });

  it.each([
    ["header", 101, 17, 77],
    ["update", 99, 15, 74],
  ] as const)("should evaluate an inverse long %s branch", (fragment, normal, first, last) => {
    const f = fixture(254, 257);
    const label = fragment === "header" ? f.region.header : [...f.region.update][0]!;
    const changed = changeBlock(f.program, label, (b) => {
      const end = b.terminator;
      if (end.kind !== "branch") throw new Error("Expected the real short branch");
      return {
        ...b,
        terminator: {
          kind: "long-branch",
          opcode: fragment === "header" ? "bcs" : "beq",
          uses: end.uses,
          fallthrough: end.fallthrough,
          jump: {
            kind: "jump",
            opcode: "jmp",
            target: end.target,
            cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
          },
          cost: { bytes: 5, minCycles: 3, maxCycles: 5 },
        },
      };
    });
    expect(f.evaluate(changed).result).toEqual({ normal, first, last });
  });

  it("should reject an unsupported control opcode or an internal update cycle", () => {
    const f = fixture(0, 8000, 320);
    const update = [...f.region.update][0]!;
    const unsupported = changeBlock(f.program, update, (b) => ({
      ...b,
      instructions: [machineInstruction(f.cpu, "php", "implied", null), ...b.instructions],
    }));
    const cyclic = changeBlock(f.program, update, (b) => ({
      ...b,
      terminator: {
        kind: "jump",
        opcode: "jmp",
        target: update,
        cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
      },
    }));
    expect(f.evaluate(unsupported).result).toBeNull();
    const cycle = f.evaluate(cyclic);
    expect(cycle.result).toBeNull();
    expect(cycle.work).toBeLessThan(f.evaluate().work);
  });
});
