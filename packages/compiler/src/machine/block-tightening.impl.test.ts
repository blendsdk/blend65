import { describe, expect, it } from "vitest";
import { NMOS_6510 } from "../target/nmos6510.js";
import { machineCost, machineInstruction } from "./lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
  MachineTerminator,
} from "./machine-types.js";
import { repairMachineBranches } from "./block-layout.js";
import {
  dropUnreadHomeStores,
  repeatedLoads,
  shareReturns,
  tightenReturns,
} from "./block-tightening.js";
import type { SourceSpan } from "../project/types.js";
import type { StorageRequest } from "../storage/storage-types.js";

const lda = (value: number) =>
  machineInstruction(NMOS_6510, "lda", "immediate", { kind: "immediate", value });
const cmp = (value: number) =>
  machineInstruction(NMOS_6510, "cmp", "absolute", { kind: "absolute", value });
const sta = (value: number) =>
  machineInstruction(NMOS_6510, "sta", "absolute", { kind: "absolute", value });
const jump = (target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: machineCost(NMOS_6510, "jmp", "absolute"),
});
const branch = (opcode: string, target: string, fallthrough: string): MachineTerminator => ({
  kind: "branch",
  opcode,
  target,
  fallthrough,
  uses: { registers: [], flags: ["z"] },
  cost: machineCost(NMOS_6510, opcode, "relative"),
});
const block = (
  label: string,
  instructions: MachineBlock["instructions"],
  terminator: MachineTerminator,
): MachineBlock => ({ label, instructions, terminator });
const ret: MachineTerminator = { kind: "return", opcode: "rts" };

describe("return tightening", () => {
  it("returns directly from an arm when that shrinks the placed body", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(0)], branch("bne", "f.far", "f.near")),
        block("f.near", [sta(2)], jump("f.end")),
        block("f.end", [], ret),
        block("f.far", [sta(3)], jump("f.end")),
      ],
    };
    const bytes = (body: MachineFunction) => {
      const placed = repairMachineBranches(body, 0);
      return placed.kind === "complete" ? placed.byteLength : undefined;
    };
    const tightened = tightenReturns(fn);
    expect(bytes(fn)).toBe(14);
    expect(bytes(tightened)).toBe(12);
    expect(tightened.blocks.filter(({ terminator }) => terminator.kind === "return")).toHaveLength(
      2,
    );
  });

  it("keeps a jump that the placer already turns into a free fallthrough", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [block("f.near", [sta(2)], jump("f.end")), block("f.end", [], ret)],
    };
    expect(tightenReturns(fn)).toBe(fn);
  });

  it("removes a return that no reachable block enters", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [block("f.loop", [sta(2)], jump("f.loop")), block("f.end", [], ret)],
    };
    expect(tightenReturns(fn).blocks[1]?.terminator).toEqual({ kind: "unreachable" });
  });
});

describe("repeated immediate loads", () => {
  it("drops a load whose only incoming edge already holds the same value in A", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(17), cmp(3)], branch("bcs", "f.same", "f.other")),
        block("f.other", [lda(20)], ret),
        block("f.same", [lda(17)], ret),
      ],
    };
    expect([...repeatedLoads(fn).keys()]).toEqual(["f.same"]);
  });

  it("keeps the load when a second edge, a later A write or a call can supply another value", () => {
    const joined: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(17), cmp(3)], branch("bcs", "f.same", "f.other")),
        block("f.other", [lda(20)], jump("f.same")),
        block("f.same", [lda(17)], ret),
      ],
    };
    const overwritten: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(17), lda(5)], branch("bcs", "f.same", "f.other")),
        block("f.other", [], ret),
        block("f.same", [lda(17)], ret),
      ],
    };
    // A call returns its byte in A even though its state summary names only S.
    const called: MachineFunction = {
      id: "f",
      blocks: [
        block(
          "f.test",
          [
            lda(0),
            sta(3),
            machineInstruction(NMOS_6510, "jsr", "absolute", { kind: "label", label: "g" }),
            machineInstruction(NMOS_6510, "cmp", "immediate", { kind: "immediate", value: 17 }),
          ],
          branch("bne", "f.other", "f.same"),
        ),
        block("f.other", [], ret),
        block("f.same", [lda(0), sta(4)], ret),
      ],
    };
    expect(repeatedLoads(joined).size).toBe(0);
    expect(repeatedLoads(overwritten).size).toBe(0);
    expect(repeatedLoads(called).size).toBe(0);
  });
});

const placedBytes = (body: MachineFunction) => {
  const placed = repairMachineBranches(body, 0);
  return placed.kind === "complete" ? placed.byteLength : undefined;
};

describe("shared returns", () => {
  it("lets one returning arm fall into the bare return it sits beside", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(0), cmp(3)], branch("bcs", "f.done", "f.arm")),
        block("f.arm", [lda(20)], ret),
        block("f.done", [], ret),
      ],
    };
    const shared = shareReturns(fn, NMOS_6510);
    expect(placedBytes(fn)).toBe(11);
    expect(placedBytes(shared)).toBe(10);
    expect(shared.blocks[1]?.terminator).toMatchObject({ kind: "jump", target: "f.done" });
  });

  it("keeps an RTS that would need a three-byte jump to reach the shared return", () => {
    const fn: MachineFunction = {
      id: "f",
      blocks: [
        block("f.test", [lda(0)], branch("beq", "f.right", "f.left")),
        block("f.left", [sta(2)], branch("bne", "f.done", "f.middle")),
        block("f.middle", [sta(4)], ret),
        block("f.right", [sta(3)], ret),
        block("f.done", [], ret),
      ],
    };
    const shared = shareReturns(fn, NMOS_6510);
    const returning = shared.blocks.filter(
      ({ instructions, terminator }) => instructions.length > 0 && terminator.kind === "return",
    );
    expect(placedBytes(shared)).toBe(placedBytes(fn)! - 1);
    expect(returning).toHaveLength(1);
  });

  it("leaves a function without a bare return unchanged", () => {
    const fn: MachineFunction = { id: "f", blocks: [block("f.only", [lda(1)], ret)] };
    expect(shareReturns(fn, NMOS_6510)).toBe(fn);
  });
});

describe("unread private home stores", () => {
  const declaration: SourceSpan = { sourceId: "src/game.blend", start: 10, end: 20 };
  const owner = { sourceId: declaration.sourceId, span: declaration };
  const request = (id: string, overrides: Partial<StorageRequest> = {}): StorageRequest => ({
    id,
    storageClass: "local",
    owner,
    binding: null,
    value: id,
    type: null,
    bytes: 2,
    alignment: 1,
    region: "ram",
    lifetime: {
      function: owner,
      value: id,
      definition: { block: "entry", operation: 0 },
      liveAt: [],
      callsCrossed: [],
    },
    source: declaration,
    ...overrides,
  });
  const home = (opcode: string, requestId: string, offset = 0): MachineInstruction =>
    machineInstruction(NMOS_6510, opcode, "storage", { kind: "storage", requestId, offset });
  const body = (...instructions: MachineInstruction[]): MachineFunction => ({
    id: "draw",
    sourceFunction: owner,
    blocks: [block("draw.entry", [lda(0), ...instructions], ret)],
  });
  const startup: MachineFunction = { id: "startup", blocks: [block("startup.entry", [], ret)] };
  const drop = (
    fn: MachineFunction,
    requests: readonly StorageRequest[],
    keep: ReadonlySet<string> = new Set(),
  ) => dropUnreadHomeStores({ functions: [fn], startup }, { requests }, keep)[0]!;

  it("drops both byte stores of a home that nothing reads and reports it unmaterialized", () => {
    const fn = body(sta(0xd020), home("sta", "local.cell"), home("sta", "local.cell", 1));
    const dropped = drop(fn, [request("local.cell")]);
    expect(dropped.blocks[0]?.instructions.map(({ opcode }) => opcode)).toEqual(["lda", "sta"]);
    expect(dropped.unmaterializedHomes).toEqual(["local.cell"]);
  });

  it("keeps every store when any instruction reads the home", () => {
    const fn = body(home("sta", "local.cell"), home("lda", "local.cell"));
    expect(drop(fn, [request("local.cell")])).toBe(fn);
  });

  it("keeps stores to a persistent, foreign-owned or non-local request", () => {
    const fn = body(home("sta", "local.cell"));
    const elsewhere = {
      sourceId: "src/other.blend",
      span: { ...declaration, sourceId: "src/other.blend" },
    };
    for (const row of [
      request("local.cell", { persistent: true }),
      request("local.cell", { owner: elsewhere }),
      request("local.cell", { storageClass: "temporary" }),
    ])
      expect(drop(fn, [row])).toBe(fn);
  });

  it("never shortens a block that holds a proved register position", () => {
    const fn = body(home("sta", "local.cell"));
    expect(drop(fn, [request("local.cell")], new Set(["draw.entry"]))).toBe(fn);
  });
});
