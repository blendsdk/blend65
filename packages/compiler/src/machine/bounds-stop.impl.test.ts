import { describe, expect, it } from "vitest";
import { NMOS_6510 } from "../target/nmos6510.js";
import {
  boundsStopLabels,
  boundsStopLoop,
  isSafetyStopBackEdge,
  isTerminalSafetyStop,
  lowerSafetyStop,
  safetyStopLoop,
} from "./safety-stop.js";
import { sourceSpan } from "./lowering-test-support.js";
import type { MachineBlock } from "./machine-types.js";

/** Place the entry just before a page boundary to exercise exact adjacency. */
function placedStop() {
  const [entry, loop] = lowerSafetyStop(NMOS_6510, boundsStopLabels("main").entry, sourceSpan(0));
  return [
    { ...entry!, origin: 0x09ff },
    { ...loop!, origin: 0x0a00 },
  ] as const;
}

/** Index only the blocks that are present in this candidate. */
function indexed(entry: MachineBlock, loop: MachineBlock): ReadonlyMap<string, MachineBlock> {
  return new Map([
    [entry.label, entry],
    [loop.label, loop],
  ]);
}

describe("bounds stop authentication", () => {
  it("recognizes the placed SEI entry and absolute back edge in both directions", () => {
    const [entry, loop] = placedStop();
    const blocks = indexed(entry, loop);
    expect(boundsStopLoop(blocks, entry)).toBe(loop);
    expect(isSafetyStopBackEdge(blocks, loop)).toBe(true);
    expect(isTerminalSafetyStop(blocks, entry)).toBe(true);
  });

  it("recognizes a division stop without accepting it as a bounds guard", () => {
    const [entry, loop] = lowerSafetyStop(NMOS_6510, "main.divide.0.zero-stop", sourceSpan(0));
    const blocks = indexed(entry!, loop!);
    expect(safetyStopLoop(blocks, entry)).toBe(loop);
    expect(isSafetyStopBackEdge(blocks, loop!)).toBe(true);
    expect(boundsStopLoop(blocks, entry)).toBeUndefined();
  });

  it("rejects a gap after SEI", () => {
    const [entry, loop] = placedStop();
    const misplaced = { ...loop, origin: loop.origin + 1 };
    const blocks = indexed(entry, misplaced);
    expect(boundsStopLoop(blocks, entry)).toBeUndefined();
    expect(isSafetyStopBackEdge(blocks, misplaced)).toBe(false);
  });

  it("rejects re-entry at SEI through a backward JMP", () => {
    const [entry, loop] = placedStop();
    if (loop.terminator.kind !== "jump") throw new Error("Missing bounds stop jump");
    const returnsToEntry = { ...loop, terminator: { ...loop.terminator, target: entry.label } };
    const blocks = indexed(entry, returnsToEntry);
    expect(boundsStopLoop(blocks, entry)).toBeUndefined();
    expect(isTerminalSafetyStop(blocks, entry)).toBe(false);
  });

  it("does not mistake an isolated self-jump for part of a bounds stop", () => {
    const [, loop] = placedStop();
    expect(isSafetyStopBackEdge(new Map([[loop.label, loop]]), loop)).toBe(false);
  });

  it("does not mistake a different named halt for the bounds stop", () => {
    const [entry, loop] = placedStop();
    if (loop.terminator.kind !== "jump") throw new Error("Missing bounds stop jump");
    const renamedEntry = {
      ...entry,
      label: "wait",
      terminator: { kind: "fallthrough" as const, target: "wait.loop" },
    };
    const renamedLoop = {
      ...loop,
      label: "wait.loop",
      terminator: { ...loop.terminator, target: "wait.loop" },
    };
    const blocks = indexed(renamedEntry, renamedLoop);
    expect(boundsStopLoop(blocks, renamedEntry)).toBeUndefined();
    expect(isSafetyStopBackEdge(blocks, renamedLoop)).toBe(false);
  });
});
