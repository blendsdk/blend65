import { describe, expect, it } from "vitest";
import { publicBuild, visibleTrace } from "../../test-support/model-comparison.js";
import { functionNamed, semanticSource } from "../../test-support/semantic-source-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { closeWholeProgram } from "./whole-program.js";

/** Close one source with and without the step, from the same semantic program. */
function closed(text: string) {
  const { program, profile } = semanticSource(text);
  const close = (omit: boolean) => {
    const result = closeWholeProgram(program, profile.interrupts, profile.storage, omit);
    if (result.kind !== "complete") throw new Error(JSON.stringify(result.diagnostics));
    return result.program;
  };
  return { complete: close(false), shorter: close(true) };
}

const endless = `module Game;
function paint(color: byte): void { poke($D020, color); }
function main(): void {
  while (true) { paint(peek($C000)); }
  poke($D021, 1);
}`;

describe("code after an endless loop", () => {
  it("should leave out the block after the loop and keep every reachable operation", () => {
    const { complete, shorter } = closed(endless);
    const before = functionNamed(complete.semantic, "main");
    const after = functionNamed(shorter.semantic, "main");
    expect(before.blocks.some(({ terminator }) => terminator.kind === "return")).toBe(true);
    expect(after.blocks.some(({ terminator }) => terminator.kind === "return")).toBe(false);
    expect(after.blocks.map(({ id }) => id)).toEqual(
      before.blocks.map(({ id }) => id).filter((id) => !id.endsWith(":while-end")),
    );
    for (const block of after.blocks)
      expect(block.operations).toEqual(before.blocks.find(({ id }) => id === block.id)!.operations);
    // The careful address and call-target proofs still see the complete source.
    expect(shorter.semanticBeforeProjection).toBe(complete.semantic);
  });

  it("should also leave it out of a helper, but keep a helper without dead code untouched", () => {
    const text = endless.replace(
      "poke($D021, 1);\n}",
      "}\nfunction stop(): void { while (true) { paint(2); } }",
    );
    const called = text.replace(
      "{ paint(peek($C000)); }",
      "{ paint(3); if (peek($C000) == 1) { stop(); } }",
    );
    const { complete, shorter } = closed(called);
    const blocks = (program: typeof complete, name: string) =>
      functionNamed(program.semantic, name).blocks;
    expect(blocks(shorter, "stop").length).toBe(blocks(complete, "stop").length - 1);
    expect(functionNamed(shorter.semantic, "paint")).toBe(
      functionNamed(complete.semantic, "paint"),
    );
  });

  it.each([
    ["a break leaves the loop", "while (true) { if (peek($C000) == 0) { break; } }", ""],
    ["a return leaves main", "while (true) { if (peek($C000) == 0) { return; } }", ""],
    [
      "a path goes around the loop",
      "if (peek($C000) == 0) { while (true) { poke($D020, 1); } }",
      "",
    ],
    ["the condition can fail", "while (peek($C000) != 0) { poke($D020, 1); }", ""],
    [
      "only a called function is endless",
      "stop();",
      "function stop(): void { while (true) { poke($D020, 1); } }",
    ],
    [
      "a function is entered through its address",
      "let call: fn(): void = &tick; while (true) { call(); }",
      "function tick(): void { poke($D020, 1); }",
    ],
    [
      "an interrupt handler is installed",
      "setIRQ(&tick); while (true) { poke($D020, 1); }",
      "interrupt function tick(): void { poke($D019, 1); }",
    ],
  ])("should change nothing when %s", (_name, body, helper) => {
    const text = `module Game;\n${helper.includes("interrupt") ? "import { setIRQ } from c64.system;\n" : ""}${helper}\nfunction main(): void { ${body} }`;
    const { complete, shorter } = closed(text);
    expect(shorter.semantic.functions).toEqual(complete.semantic.functions);
    expect(shorter.semanticBeforeProjection).toBeUndefined();
  });

  it("should keep the merge of the paths that remain", () => {
    const text = `module Game;
function main(): void {
  while (true) {
    let a: byte = peek($C000);
    let on: boolean = a > 3 && a < 9;
    poke($D020, on ? a : 7);
  }
}`;
    const { complete, shorter } = closed(text);
    const merges = (program: typeof complete) =>
      functionNamed(program.semantic, "main").blocks.flatMap(({ operations }) =>
        operations.filter(({ kind }) => kind === "merge"),
      );
    expect(merges(complete).length).toBeGreaterThan(0);
    expect(merges(shorter)).toEqual(merges(complete));
  });

  it("should report the same diagnostics for a dead call as before", () => {
    const text = `module Game;
function main(): void { while (true) { poke($D020, 1); } unused(); }
function unused(): void { poke($D021, 2); }`;
    const { complete, shorter } = closed(text);
    expect(shorter.diagnostics).toEqual(complete.diagnostics);
    const keys = (program: typeof complete) => program.reachableFunctions.map(bindingIdentityKey);
    expect(keys(shorter)).toEqual(keys(complete));
  });
});

describe("a built program that never returns", () => {
  const passes = [[1], [255], [0], [16]];

  it.each([
    ["size", ":dead-restore"],
    ["speed", ":dead-restore"],
    ["balanced", ""],
  ] as const)(
    "should be smaller in %s and still do the same as the plain build",
    async (mode, recipe) => {
      const [plain, built] = await Promise.all([
        publicBuild(endless, "none"),
        publicBuild(endless, mode),
      ]);
      expect(built.selected).toContain(recipe);
      // Without the restoration nothing needs the state it would put back.
      expect(built.asm.includes("platform_startup_state")).toBe(recipe === "");
      expect(built.prg.length).toBeLessThan(plain.prg.length);
      expect(visibleTrace(built.prg, passes)).toEqual(visibleTrace(plain.prg, passes));
    },
  );

  it("should not hold functions that only code after an endless loop calls", async () => {
    const text = `module Game;
function last(): void { poke($D021, 77); }
function late(): void { last(); }
function stop(): void { while (true) { poke($D020, 2); } late(); }
function main(): void { while (true) { if (peek($C000) == 1) { stop(); } } late(); }`;
    const called = text.replace("poke($D020, 2);", "poke($D020, 2); late();");
    for (const mode of ["none", "size", "speed"] as const) {
      expect((await publicBuild(text, mode)).asm).not.toMatch(/lda #\$4d/u);
      expect((await publicBuild(called, mode)).asm).toMatch(/lda #\$4d/u);
    }
  });

  it("should keep the restoration when a key press can end the loop", async () => {
    const text = endless.replace(
      "paint(peek($C000));",
      "let key: byte = peek($C000); if (key == 9) { break; } paint(key);",
    );
    const [plain, built] = await Promise.all([
      publicBuild(text, "none"),
      publicBuild(text, "size"),
    ]);
    expect(built.selected).not.toContain("dead-restore");
    const ending = [...passes, [9]];
    const trace = visibleTrace(built.prg, ending);
    expect(trace).toEqual(visibleTrace(plain.prg, ending));
    // The store after the loop ran, and the program came back by itself.
    expect(trace).toContainEqual(["write", 0xd021, 1]);
  });
});
