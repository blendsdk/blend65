import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { cycleRegionCatalogue } from "./cycle-regions.js";
import type { SemanticFunction } from "./operations.js";
import type { WholeProgram } from "./whole-program.js";

const CHAIN = `module Game;
function main():void{outer();return;}
function outer():void{middle();return;}
function middle():void{run();return;}
function run():void{while(true){poke($C280,1);}}`;

/** Use the actual frontend and closed function graph, with no synthetic return summaries. */
function checked(source: string): WholeProgram {
  return effectFixture(source, "none", false).checked.program;
}

/** Locate a source declaration without depending on semantic function ordering. */
function named(program: WholeProgram, name: string): SemanticFunction {
  const fn = program.semantic.functions.find((fn) => fn.name === `Game.${name}`);
  if (!fn) throw new Error(`Missing function ${name}`);
  return fn;
}

/** Require the anchor and both cost identities to belong to the same actual source body. */
function expectOwner(program: WholeProgram, name: string): void {
  const owner = named(program, name);
  const body = owner.blocks.find((block) => block.id.endsWith(":while-body"));
  if (!body) throw new Error("Missing endless-loop body");
  expect(cycleRegionCatalogue(program)).toMatchObject({
    anchor: body.id,
    startupPathId: `steady-state.entry:${body.id}`,
    iterationPathId: `steady-state.iteration:${body.id}`,
    site: owner.source,
  });
}

describe("called steady-state region discovery", () => {
  it("should reach a fixpoint in caller-first and callee-first function order", () => {
    const program = checked(CHAIN);
    for (const functions of [
      program.semantic.functions,
      [...program.semantic.functions].reverse(),
    ]) {
      expectOwner({ ...program, semantic: { ...program.semantic, functions } }, "run");
    }
  });

  it("should ignore instructions and block successors after a never-returning call", () => {
    const program = checked(`module Game;
function main():void{run();other();if(peek($C300)!=0){return;}}
function run():void{while(true){poke($C280,1);}}
function other():void{while(true){poke($C281,2);}}`);
    // The second call is unreachable even though its declaration is retained.
    expectOwner(program, "run");
  });

  it("should refuse two different steady-state anchors reachable from main", () => {
    const program = checked(`module Game;
function left():void{while(true){poke($C280,1);}}
function right():void{while(true){poke($C281,2);}}
function main():void{if(peek($C300)!=0){left();}else{right();}}`);
    expect(cycleRegionCatalogue(program)).toBeNull();
  });

  it("should allow two call sites to reach the same steady-state anchor", () => {
    const program = checked(`module Game;
function run():void{while(true){poke($C280,1);}}
function main():void{if(peek($C300)!=0){run();}else{run();}}`);
    expectOwner(program, "run");
  });

  it("should preserve a reachable return before the final call", () => {
    const program = checked(`module Game;
function run():void{while(true){poke($C280,1);}}
function main():void{if(peek($C300)!=0){return;}run();}`);
    expect(cycleRegionCatalogue(program)).toBeNull();
  });

  it.each(["break", "return"] as const)(
    "should keep entry-to-return for a called loop with a reachable %s",
    (exit) => {
      const program = checked(`module Game;
function run():void{while(true){if(peek($C300)!=0){${exit};}poke($C280,1);}}
function main():void{run();}`);
      expect(cycleRegionCatalogue(program)).toBeNull();
    },
  );

  it("should not count a returning helper's breakable loop as another anchor", () => {
    const program = checked(`module Game;
function setup():void{while(true){if(peek($C300)!=0){break;}poke($C281,2);}}
function main():void{setup();while(true){poke($C280,1);}}`);
    expectOwner(program, "main");
  });

  it.each(["callable", "interrupt"] as const)(
    "should exclude an independent %s root even without an address operation",
    (kind) => {
      const program = checked(CHAIN);
      const fn = named(program, "run").id;
      const root =
        kind === "callable"
          ? { kind, function: fn }
          : { kind, function: fn, variant: "test", domain: "irq" as const };
      expect(cycleRegionCatalogue({ ...program, roots: [...program.roots, root] })).toBeNull();
    },
  );

  it("should independently exclude interrupt routes and formed function addresses", () => {
    const program = checked(`module Game;
import {setIRQ} from c64.system;
interrupt function tick():void{}
function run():void{while(true){poke($C280,1);}}
function main():void{setIRQ(&tick);run();}`);
    expect(program.interruptRoutes?.length).toBeGreaterThan(0);
    const roots = program.roots.filter(({ kind }) => kind !== "interrupt" && kind !== "callable");
    const functions = program.semantic.functions.map((fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        operations: block.operations.filter((op) => op.kind !== "function-address"),
      })),
    }));
    // Drop the redundant summaries separately: neither exclusion may depend on the other.
    expect(
      cycleRegionCatalogue({ ...program, roots, semantic: { ...program.semantic, functions } }),
    ).toBeNull();
    expect(cycleRegionCatalogue({ ...program, roots, interruptRoutes: [] })).toBeNull();
  });

  it("should keep the called declaration's anchor when only the return summary is absent", () => {
    const program = checked(CHAIN);
    const { interruptOwnership: _ownership, ...withoutSummary } = program;
    expectOwner(withoutSummary, "run");
    expect(bindingIdentityKey(named(program, "run").id)).not.toBe(
      bindingIdentityKey(program.semantic.main),
    );
  });
});
