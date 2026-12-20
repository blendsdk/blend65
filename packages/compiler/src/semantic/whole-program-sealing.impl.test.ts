import { describe, expect, it } from "vitest";
import { createImmutableRecord, isSealedData } from "../internal/sealed-data.js";
import {
  BYTE,
  VOID,
  selectedProfile,
  semanticBlock,
  semanticFunction,
  sourceSpan,
  sourceBinding,
  wholeProgramFor,
} from "../machine/lowering-test-support.js";
import { reserveZeroPageGlobals } from "../services/zero-page-globals.js";
import { closeWholeProgram } from "./whole-program.js";
import type { SemanticGlobal } from "./operations.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";

/** Close an actual semantic source; this fixture does not mint a synthetic sealing authority. */
function closedProgram(
  functions = [
    semanticFunction(1, "main", [], VOID, [
      semanticBlock("entry", [], { kind: "return", value: null }),
    ]),
  ],
  globals: readonly SemanticGlobal[] = [],
) {
  const profile = selectedProfile();
  const semantic = { ...wholeProgramFor(functions).semantic, globals };
  const closed = closeWholeProgram(semantic, profile.interrupts, profile.storage);
  if (closed.kind !== "complete") throw new Error(JSON.stringify(closed.diagnostics));
  return { program: closed.program, profile, semantic };
}

describe("source-owned publication sealing", () => {
  it("should construct and register lifetime positions and their completed arrays at the producer", () => {
    const fn = semanticFunction(1, "main", [], VOID, [
      semanticBlock(
        "entry",
        [
          {
            kind: "constant",
            result: "value",
            type: BYTE,
            integer: null,
            value: 7n,
            span: sourceSpan(2),
          },
        ],
        { kind: "return", value: null },
      ),
    ]);
    const lifetimes = closedProgram([fn]).program.lifetimes;
    expect(lifetimes).toHaveLength(1);
    expect(isSealedData(lifetimes[0]!.definition)).toBe(true);
    expect(isSealedData(lifetimes[0]!.liveAt)).toBe(true);
    expect(lifetimes[0]!.liveAt.every(isSealedData)).toBe(true);
    // The function's borrowed binding identity is deliberately not adopted.
    expect(lifetimes[0]!.function).toBe(fn.id);
    expect(isSealedData(fn.id)).toBe(false);
    expect(isSealedData(lifetimes[0]!)).toBe(false);
  });

  it("should register complete owned context/depth closures while leaving borrowed facts full", () => {
    const { program, profile, semantic } = closedProgram();
    const ownership = program.interruptOwnership;
    const contexts = program.interruptContextAnalysis;
    if (ownership === undefined || contexts === undefined)
      throw new Error("Missing actual closed ownership/context results");
    for (const value of [
      ownership.returningBodies,
      ownership.returningDepthChanges,
      ownership.initializerEntryDepths,
      ownership.locallyBalancedBodies,
      contexts.contexts,
      contexts.bindings,
      contexts.reached,
      contexts.diagnostics,
    ]) {
      if (value === undefined) throw new Error("Missing published proof container");
      expect(Object.isFrozen(value)).toBe(true);
      expect(isSealedData(value)).toBe(true);
    }
    expect(isSealedData(contexts)).toBe(true);
    expect(program.semantic.main).toBe(semantic.main);
    expect(isSealedData(semantic.main)).toBe(false);
    expect(isSealedData(profile.interrupts.sinks[0]!)).toBe(false);
    expect(isSealedData(profile.interrupts.variants[0]!)).toBe(false);
    expect(isSealedData(program)).toBe(false);
    expect(program.indirectTargets).toBeInstanceOf(Map);
    expect(Object.isFrozen(program.indirectTargets)).toBe(false);
  });

  it("should preserve source/target identities in a newly published zero-page wrapper", () => {
    const { program, profile } = closedProgram();
    const result = reserveZeroPageGlobals(program, profile.storage);
    if (result.kind !== "complete") throw new Error("Unexpected zero-page conflict");
    expect(result.program).not.toBe(program);
    expect(result.program.semantic.main).toBe(program.semantic.main);
    expect(result.program.indirectTargets).toBe(program.indirectTargets);
    expect(isSealedData(result.program.semantic.globals)).toBe(true);
    expect(isSealedData(result.program)).toBe(false);
  });

  it("should freeze a new zero-page global and seal its placement without adopting its source id", () => {
    const global: SemanticGlobal = {
      id: sourceBinding(20),
      name: "counter",
      storage: "module",
      type: BYTE,
      initialBytes: [7],
      runtimeInitialBytes: null,
      entry: null,
      blocks: [],
      source: sourceSpan(20),
      zeropage: true,
    };
    const { program, profile } = closedProgram(undefined, [global]);
    const result = reserveZeroPageGlobals(program, profile.storage);
    if (result.kind !== "complete") throw new Error("Unexpected zero-page conflict");
    const allocated = result.program.semantic.globals[0]!;
    const placement = allocated.placement;
    if (placement == null) throw new Error("Missing allocated zero-page placement");
    expect(allocated).not.toBe(program.semantic.globals[0]);
    expect(allocated.id).toBe(global.id);
    expect(Object.isFrozen(allocated)).toBe(true);
    expect(Object.isFrozen(placement)).toBe(true);
    expect(isSealedData(placement)).toBe(true);
    expect(isSealedData(allocated)).toBe(false);
    expect(isSealedData(allocated.id)).toBe(false);
    // The placement is registered; the exact borrowed id alone refuses its parent.
    const witness = createImmutableRecord({ id: allocated.id, placement });
    expect(witness.sealed).toBe(false);
    expect(witness.refusal).toBe("unregistered-child");
  });

  it("should publish frozen NMI/CIA2 context containers without throwing", () => {
    const { checked } = effectFixture(
      `module Game;
import {setNMIExclusive, restoreNMI} from c64.system;
import {disableInterruptSources} from c64.cia2;
interrupt function handler(): void {}
function main(): void {
  setNMIExclusive(&handler);
  disableInterruptSources($1F);
  restoreNMI();
}`,
      "none",
    );
    const analysis = checked.program.interruptContextAnalysis;
    if (analysis?.cia2Restores === undefined || analysis.cia2Calls === undefined)
      throw new Error("Missing published CIA2 code policies");
    expect(analysis.diagnostics).toEqual([]);
    expect(analysis.contexts.size).toBeGreaterThan(0);
    expect(analysis.bindings.size).toBeGreaterThan(0);
    expect([...analysis.cia2Restores.values()].some((restores) => restores.size === 1)).toBe(true);
    for (const container of [
      analysis,
      analysis.contexts,
      analysis.bindings,
      analysis.reached,
      analysis.diagnostics,
      analysis.cia2Restores,
      analysis.cia2Calls,
    ])
      expect(Object.isFrozen(container)).toBe(true);
    for (const entries of analysis.contexts.values()) {
      expect(Object.isFrozen(entries)).toBe(true);
      entries.forEach((context) => expect(Object.isFrozen(context)).toBe(true));
    }
    for (const binding of analysis.bindings.values()) {
      expect(Object.isFrozen(binding)).toBe(true);
      expect(Object.isFrozen(binding.captures)).toBe(true);
      for (const capture of binding.captures) {
        expect(Object.isFrozen(capture)).toBe(true);
        expect(Object.isFrozen(capture.entry)).toBe(true);
      }
    }
    for (const blocks of analysis.reached.values()) {
      expect(Object.isFrozen(blocks)).toBe(true);
      for (const points of blocks.values()) expect(Object.isFrozen(points)).toBe(true);
    }
    for (const restores of analysis.cia2Restores.values())
      expect(Object.isFrozen(restores)).toBe(true);
    for (const calls of analysis.cia2Calls.values()) {
      expect(Object.isFrozen(calls)).toBe(true);
      for (const targets of calls.values()) expect(Object.isFrozen(targets)).toBe(true);
    }
  });
});
