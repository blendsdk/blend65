import { describe, expect, it } from "vitest";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { machineInstruction } from "./lower-control.js";
import { selectedProfile, sourceSpan } from "./lowering-test-support.js";
import type { MachineBlock, MachineFunction, MachineInstruction } from "./machine-types.js";
import { inventoryStorage } from "../storage/inventory.js";
import { privateMainTemporary, provedProducer, provedProducerAt } from "./optimization-cleanup.js";
import {
  SOURCE,
  block,
  checkedSource,
  lower,
  reloads,
  stagedHome,
  withEntryPair,
} from "./optimization-cleanup-test-support.js";
import { deriveOptimizationFacts } from "./optimization-facts.js";
import { applyOptimizationRules } from "./optimization-rules.js";

/** The branch a caller takes on the byte a call returned. */
const beq = Object.freeze({
  kind: "branch" as const,
  opcode: "beq" as const,
  target: "main.taken",
  fallthrough: "main.untaken",
  uses: Object.freeze({ registers: Object.freeze([]), flags: Object.freeze(["z" as const]) }),
  cost: Object.freeze({ bytes: 2, minCycles: 2, maxCycles: 3 }),
});

/** Variations a crafted call program can be built with. */
interface CallerOptions {
  /** Blocks added to the platform startup routine, which `main` may jump into. */
  readonly restore?: readonly MachineBlock[];
  /**
   * Stage through `main`'s declared local instead of a compiler temporary, under
   * the candidate policy that may forward a private local's residual reload.
   */
  readonly local?: true;
}

/**
 * Rebuild a real two-function program around crafted bodies: `main` calls
 * `pick`, and both are given exactly the blocks a case needs. `pair` yields a
 * store and a reload of one private home; `pick` opens with an empty block
 * falling into the blocks supplied for it.
 */
function callerOfPick(
  pickBlocks: (pair: () => readonly MachineInstruction[]) => readonly MachineBlock[],
  mainBlocks: (
    call: MachineInstruction,
    pair: () => readonly MachineInstruction[],
  ) => readonly MachineBlock[],
  options: CallerOptions = {},
) {
  const cpu = selectedProfile().cpu;
  const span = sourceSpan(22);
  const checked = checkedSource(
    options.local === true
      ? `module Game;
let saved: byte[1];
function pick(): byte { return peek($C118); }
function main(): void { let kept: byte = pick(); if (kept == 0) { saved[0] = kept; } }`
      : `module Game;
let saved: byte[1];
function pick(): byte { return peek($C118); }
function main(): void { saved[0] = pick(); }`,
  );
  const facts = deriveOptimizationFacts({ checked, mode: "size" });
  const lowered = lower(checked);
  const inventory = inventoryStorage(checked.program);
  const before =
    options.local === true
      ? Object.freeze({
          ...lowered,
          storageSelection: Object.freeze({
            originalInventory: inventory,
            sourceFacts: Object.freeze({
              program: facts.program,
              functions: new Map(),
              loopPolicy: "mixed" as const,
            }),
            omitted: Object.freeze([]),
            pendingObservers: true as const,
          }),
        })
      : lowered;
  // A declared local is an inventory request; a staging temporary is discovered by lowering.
  const home =
    options.local === true
      ? inventory.requests.find(
          ({ id, storageClass }) => storageClass === "local" && id.includes(":local:"),
        )?.id
      : before.requiredStorage.find(({ id }) => privateMainTemporary(before, id))?.id;
  const mainKey = bindingIdentityKey(checked.program.semantic.main);
  const sourceKey = (fn: MachineFunction) =>
    fn.sourceFunction === undefined ? undefined : bindingIdentityKey(fn.sourceFunction);
  const main = before.functions.find((fn) => sourceKey(fn) === mainKey);
  const pick = before.functions.find((fn) => ![undefined, mainKey].includes(sourceKey(fn)));
  if (home === undefined || main === undefined || pick === undefined)
    throw new Error("Expected a private temporary, main and pick");
  const operand = Object.freeze({ kind: "storage" as const, requestId: home, offset: 0 });
  const pair = () => [
    machineInstruction(cpu, "sta", "storage", operand, [], span),
    machineInstruction(cpu, "lda", "storage", operand, [], span),
  ];
  const call = machineInstruction(
    cpu,
    "jsr",
    "absolute",
    { kind: "label", label: pick.id },
    [],
    span,
  );
  const opening = block(
    "pick.entry",
    [],
    Object.freeze({ kind: "fallthrough" as const, target: "pick.staged" }),
  );
  const crafted = Object.freeze({
    ...before,
    startup: Object.freeze({
      ...before.startup,
      blocks: Object.freeze([...before.startup.blocks, ...(options.restore ?? [])]),
    }),
    functions: Object.freeze(
      before.functions.map((fn) =>
        fn === main
          ? Object.freeze({ ...main, blocks: Object.freeze([...mainBlocks(call, pair)]) })
          : fn === pick
            ? Object.freeze({ ...pick, blocks: Object.freeze([opening, ...pickBlocks(pair)]) })
            : fn,
      ),
    ),
  });
  const result = applyOptimizationRules(facts, crafted);
  if (result.kind !== "complete") throw new Error(result.reason);
  return { result, home, main, pick };
}

describe("foundation cleanup", () => {
  describe("flag death across a control edge", () => {
    const cpu = selectedProfile().cpu;
    const span = sourceSpan(21);
    const immediate = (opcode: string) =>
      machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value: 0 }, [], span);
    const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null, [], span);
    const ret = Object.freeze({ kind: "return" as const });
    const jump = (target: string) =>
      Object.freeze({
        kind: "jump" as const,
        opcode: "jmp" as const,
        target,
        cost: Object.freeze({ bytes: 3, minCycles: 3, maxCycles: 3 }),
      });

    /** Apply the rules to one crafted shape and report the surviving reloads. */
    function run(
      staged: MachineFunction["blocks"][number]["terminator"],
      successors: readonly MachineFunction["blocks"][number][] = [],
    ): number {
      const checked = checkedSource(SOURCE);
      const facts = deriveOptimizationFacts({ checked, mode: "size" });
      const before = lower(checked);
      const home = stagedHome(before);
      const result = applyOptimizationRules(
        facts,
        withEntryPair(before, { terminator: staged }, successors),
      );
      if (result.kind !== "complete") throw new Error(result.reason);
      return reloads(result.program, home);
    }

    it("should remove the reload when a successor rewrites both flags", () => {
      expect(run(jump("after"), [block("after", [immediate("lda")], ret)])).toBe(0);
    });

    it("should remove the reload only when every successor path rewrites them", () => {
      const branch = Object.freeze({
        kind: "branch" as const,
        opcode: "bne" as const,
        target: "taken",
        fallthrough: "untaken",
        uses: Object.freeze({ registers: Object.freeze([]), flags: Object.freeze(["z" as const]) }),
        cost: Object.freeze({ bytes: 2, minCycles: 2, maxCycles: 3 }),
      });
      // The branch itself reads Z, so the pair cannot be spent on either arm.
      expect(
        run(branch, [
          block("taken", [immediate("lda")], ret),
          block("untaken", [immediate("lda")], ret),
        ]),
      ).toBe(1);
    });

    it("should keep the reload when a successor pushes the status register", () => {
      expect(run(jump("after"), [block("after", [implied("php"), immediate("lda")], ret)])).toBe(1);
    });

    it("should keep the reload when the delivery ends at a return", () => {
      expect(run(ret)).toBe(1);
    });

    it("should keep the reload when a successor label resolves to nothing", () => {
      expect(run(jump("absent"))).toBe(1);
    });

    it("should keep the reload on a path back into the block being proved", () => {
      expect(run(jump("staged"))).toBe(1);
    });

    it("should not count a reload this pass may itself remove as a producer", () => {
      const checked = checkedSource(SOURCE);
      const facts = deriveOptimizationFacts({ checked, mode: "size" });
      const before = lower(checked);
      const home = stagedHome(before);
      const operand = Object.freeze({ kind: "storage" as const, requestId: home, offset: 0 });
      const result = applyOptimizationRules(
        facts,
        withEntryPair(before, { terminator: jump("after") }, [
          block(
            "after",
            [
              machineInstruction(cpu, "sta", "storage", operand, [], span),
              machineInstruction(cpu, "lda", "storage", operand, [], span),
            ],
            ret,
          ),
        ]),
      );
      if (result.kind !== "complete") throw new Error(result.reason);
      // The only instruction that would rewrite N/Z is another redundant
      // reload, so neither pair may be spent on the other's survival.
      expect(reloads(result.program, home)).toBe(2);
    });

    // Were the callee's exit reload removable because the caller reloads after
    // the call, and the caller's reload removable because the callee's exit
    // reload settles the flags, both could go in one pass and the caller would
    // branch on flags from before the callee's store.
    it("should not spend a callee's exit reload and its caller's reload on each other", () => {
      const { result, home, pick } = callerOfPick(
        (pair) => [block("pick.staged", pair(), ret)],
        (call, pair) => [
          block("main.call", [call, ...pair()], beq),
          block("main.taken", [immediate("lda")], ret),
          block("main.untaken", [immediate("lda")], ret),
        ],
      );
      // The caller's own reload may itself be removed, so it cannot count as the
      // write that makes the callee's flags dead: the callee keeps its exit
      // reload, and that is what lets the caller drop its own.
      const callee = result.program.functions.find(({ id }) => id === pick.id)!;
      expect(reloads({ ...result.program, functions: [callee] }, home)).toBe(1);
      expect(reloads(result.program, home)).toBe(1);
    });
  });

  // A callee whose exit leaves the flags of a loop counter cannot vouch for the
  // byte it returns, so the caller must restate N and Z from A before its
  // branch. The byte is already in A; the cheapest restatement depends on which
  // index register nothing reads afterwards.
  describe("restating a returned byte's flags", () => {
    const cpu = selectedProfile().cpu;
    const span = sourceSpan(23);
    const immediate = (opcode: string) =>
      machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value: 0 }, [], span);
    const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null, [], span);
    const ret = Object.freeze({ kind: "return" as const });
    /** A load the callee returns, from a fixed address rather than the caller's temporary. */
    const fixed = () =>
      machineInstruction(cpu, "lda", "absolute", { kind: "absolute", value: 0xc118 }, [], span);
    /** The callee's exit loads the byte, then counts down X: Z describes X. */
    const counted = () => [block("pick.staged", [fixed(), implied("dex")], ret)];
    /** The caller's opcodes in the block holding the call. */
    function callBlock(taken: MachineInstruction[], untaken: MachineInstruction[]) {
      const { result, main, home } = callerOfPick(counted, (call, pair) => [
        block("main.call", [call, ...pair()], beq),
        block("main.taken", taken, ret),
        block("main.untaken", untaken, ret),
      ]);
      const changed = result.program.functions.find(({ id }) => id === main.id)!;
      const rule = result.applied.find(({ ruleId }) => ruleId === "cleanup.copy-forward");
      return {
        opcodes: changed.blocks[0]!.instructions.map((instruction) =>
          instruction.operand?.kind === "storage" && instruction.operand.requestId === home
            ? `${instruction.opcode} home`
            : instruction.opcode,
        ),
        cost: rule?.obligations.find(({ kind }) => kind === "cost"),
      };
    }

    it("should restate with tax and drop the temporary when X is dead after the branch", () => {
      const { opcodes, cost } = callBlock([immediate("ldx")], [immediate("ldx")]);
      expect(opcodes).toEqual(["jsr", "tax"]);
      expect(cost).toEqual(
        expect.objectContaining({
          before: expect.objectContaining({ value: "3" }),
          after: expect.objectContaining({ value: "1" }),
        }),
      );
    });

    it("should restate with tay when an arm reads X but every path rewrites Y", () => {
      const stx = machineInstruction(cpu, "stx", "absolute", { kind: "absolute", value: 0x4300 });
      const { opcodes } = callBlock([stx, immediate("ldy")], [immediate("ldy"), immediate("ldx")]);
      expect(opcodes).toEqual(["jsr", "tay"]);
    });

    it("should restate with ora #0 when neither index register is provably dead", () => {
      const stx = machineInstruction(cpu, "stx", "absolute", { kind: "absolute", value: 0x4300 });
      const { opcodes } = callBlock([stx], [immediate("lda")]);
      expect(opcodes).toEqual(["jsr", "ora"]);
    });

    it("should drop the reload with no restatement when nothing reads the flags", () => {
      const { result, main, home } = callerOfPick(counted, (call, pair) => [
        block("main.call", [call, ...pair(), immediate("lda")], ret),
      ]);
      const changed = result.program.functions.find(({ id }) => id === main.id)!;
      expect(changed.blocks[0]!.instructions.map(({ opcode }) => opcode)).toEqual(["jsr", "lda"]);
      expect(reloads(result.program, home)).toBe(0);
    });

    it("should keep removing the reload outright when the callee settles the flags", () => {
      const { result, main } = callerOfPick(
        () => [block("pick.staged", [fixed()], ret)],
        (call, pair) => [
          block("main.call", [call, ...pair()], beq),
          block("main.taken", [immediate("ldx")], ret),
          block("main.untaken", [immediate("ldx")], ret),
        ],
      );
      const changed = result.program.functions.find(({ id }) => id === main.id)!;
      expect(changed.blocks[0]!.instructions.map(({ opcode }) => opcode)).toEqual(["jsr"]);
    });

    // A body's last block jumps into the shared platform restore sequence, so
    // that is where X's liveness is decided.
    it("should restate with tay when the restore sequence the body jumps to reads X", () => {
      const restore = (target: string) =>
        Object.freeze({
          kind: "jump" as const,
          opcode: "jmp" as const,
          target,
          cost: Object.freeze({ bytes: 3, minCycles: 3, maxCycles: 3 }),
        });
      const { result, main } = callerOfPick(
        counted,
        (call, pair) => [
          block("main.call", [call, ...pair()], beq),
          block("main.taken", [immediate("ldy")], restore("restore.reads-x")),
          block("main.untaken", [immediate("ldy")], restore("restore.reads-x")),
        ],
        {
          restore: [
            block(
              "restore.reads-x",
              [implied("txs")],
              Object.freeze({ kind: "unreachable" as const }),
            ),
          ],
        },
      );
      const changed = result.program.functions.find(({ id }) => id === main.id)!;
      expect(changed.blocks[0]!.instructions.map(({ opcode }) => opcode)).toEqual(["jsr", "tay"]);
    });

    // A declared local keeps its home: only the reload is replaced.
    it("should keep a local's store and add only the restatement under local forwarding", () => {
      const { result, main, home } = callerOfPick(
        counted,
        (call, pair) => [
          block("main.call", [call, ...pair()], beq),
          block("main.taken", [immediate("ldx")], ret),
          block("main.untaken", [immediate("ldx")], ret),
        ],
        { local: true },
      );
      const changed = result.program.functions.find(({ id }) => id === main.id)!;
      expect(
        changed.blocks[0]!.instructions.map((instruction) =>
          instruction.operand?.kind === "storage" && instruction.operand.requestId === home
            ? `${instruction.opcode} home`
            : instruction.opcode,
        ),
      ).toEqual(["jsr", "sta home", "tax"]);
    });
  });

  // A decimal add leaves A in BCD but N and Z from the binary sum, so it cannot
  // vouch for the byte it stores unless D is proved clear before it.
  describe("a decimal producer before a store and reload", () => {
    const cpu = selectedProfile().cpu;
    const span = sourceSpan(24);
    const immediate = (opcode: string) =>
      machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value: 1 }, [], span);
    const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null, [], span);
    const ret = Object.freeze({ kind: "return" as const });

    /** Surviving reloads of the home in `main` after the given producer sequence. */
    function survivors(producer: readonly MachineInstruction[]): number {
      const { result, main, home } = callerOfPick(
        () => [block("pick.staged", [immediate("lda")], ret)],
        (_call, pair) => [
          block("main.call", [...producer, ...pair()], beq),
          block("main.taken", [immediate("lda")], ret),
          block("main.untaken", [immediate("lda")], ret),
        ],
      );
      const changed = result.program.functions.find(({ id }) => id === main.id)!;
      return reloads({ ...result.program, functions: [changed] }, home);
    }

    // Judged alone an add cannot show its mode, so it is refused; judged at its
    // position it is accepted exactly where D is proved clear.
    it("should refuse an add judged alone and judge it by position otherwise", () => {
      const adc = immediate("adc");
      const fn = { id: "fn.alone", blocks: [] };
      expect(provedProducer(immediate("and"), "a")).toBe(true);
      expect(provedProducer(adc, "a")).toBe(false);
      expect(provedProducerAt([implied("clc"), adc], 1, fn, "a")).toBe(true);
      expect(provedProducerAt([implied("sed"), implied("clc"), adc], 2, fn, "a")).toBe(false);
      expect(provedProducerAt([adc], -1, fn, "a")).toBe(false);
    });

    it("should keep the reload after an add made with D set", () => {
      expect(survivors([immediate("lda"), implied("sed"), implied("clc"), immediate("adc")])).toBe(
        1,
      );
    });

    it("should keep the reload when a status restore may have set D", () => {
      expect(survivors([implied("plp"), implied("clc"), immediate("adc")])).toBe(1);
    });

    it("should remove the reload after a binary add", () => {
      expect(survivors([immediate("lda"), implied("clc"), immediate("adc")])).toBe(0);
    });

    it("should remove the reload when a cld proves D clear before the add", () => {
      expect(
        survivors([
          implied("sed"),
          implied("cld"),
          immediate("lda"),
          implied("clc"),
          immediate("adc"),
        ]),
      ).toBe(0);
    });
  });
});
