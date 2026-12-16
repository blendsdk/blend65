import { describe, expect, it } from "vitest";
import type { SemanticBlock, SemanticTerminator } from "./operations.js";
import { blockSuccessors, hasReachableCycle } from "./value-lifetimes.js";

/** One empty block ending in the given control transfer. */
function block(id: string, terminator: SemanticTerminator): SemanticBlock {
  return { id, operations: [], terminator };
}

const ret: SemanticTerminator = { kind: "return", value: null };
const jump = (target: string): SemanticTerminator => ({ kind: "jump", target });
const branch = (whenTrue: string, whenFalse: string): SemanticTerminator => ({
  kind: "branch",
  condition: "c",
  whenTrue,
  whenFalse,
});

describe("block successors and cycles", () => {
  it("should list both branch targets, a jump target and nothing after a return", () => {
    expect(blockSuccessors(block("a", branch("t", "f")))).toEqual(["t", "f"]);
    expect(blockSuccessors(block("a", jump("b")))).toEqual(["b"]);
    expect(blockSuccessors(block("a", ret))).toEqual([]);
    expect(blockSuccessors(block("a", { kind: "unreachable" }))).toEqual([]);
  });

  it("should find no cycle when an if/else rejoins before returning", () => {
    const blocks = [
      block("entry", branch("then", "else")),
      block("then", jump("end")),
      block("else", jump("end")),
      block("end", ret),
    ];
    expect(hasReachableCycle("entry", blocks)).toBe(false);
  });

  it("should find a cycle when a block jumps back to an earlier block", () => {
    const blocks = [
      block("entry", jump("test")),
      block("test", branch("body", "exit")),
      block("body", jump("test")),
      block("exit", ret),
    ];
    expect(hasReachableCycle("entry", blocks)).toBe(true);
  });

  it("should find a block that branches to itself", () => {
    const blocks = [block("entry", branch("entry", "exit")), block("exit", ret)];
    expect(hasReachableCycle("entry", blocks)).toBe(true);
  });

  it("should ignore a cycle that no path from the entry reaches", () => {
    const blocks = [block("entry", ret), block("dead", jump("dead"))];
    expect(hasReachableCycle("entry", blocks)).toBe(false);
  });

  it("should reject a successor that names a missing block", () => {
    expect(() => hasReachableCycle("entry", [block("entry", jump("gone"))])).toThrow(
      "Semantic CFG references missing block 'gone'",
    );
  });
});
