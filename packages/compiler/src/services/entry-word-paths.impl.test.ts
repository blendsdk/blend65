import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveEntryPathCycles, deriveProgramPathCycles } from "./entry-path-cycles.js";

/** Source lowering and final placement only; no dist files or emulator are used. */
function measure(body: string, globals = "", mode: "none" | "size" = "none") {
  const f = effectFixture(
    `module Game; ${globals} function main(): void { ${body} }`,
    mode,
    false,
    mode === "size" ? "original" : undefined,
  );
  return mode === "size" ? f.candidate.shared.layout.program : f.reference.shared.layout.program;
}

describe("word loop paths on real placed code", () => {
  it.each([0x0314, 0x0318, 0xfffa, 0xfffe])(
    "should leave a source-installed opaque interrupt vector at %i unknown",
    (vector) => {
      const body = "for(let i:word=254;i<257;i+=1) { poke($C100,1); }";
      expect(deriveEntryPathCycles(measure(`poke(${vector},0); ${body}`))).toEqual({
        kind: "unknown",
      });
      expect(deriveEntryPathCycles(measure(`poke($C101,0); ${body}`)).kind).toBe("exact");
    },
  );

  it.each(["none", "size"] as const)(
    "should retain costing ownership of both-arm break bridges in %s",
    (mode) => {
      const p = measure(
        `for(let i:word=254;i<257;i+=1) {
        if(peek($C200)==1) {
          poke($C100,1); if(peek($C201)==1) { break; }
        } else {
          poke($C101,1); if(peek($C202)==1) { break; }
        }
      }`,
        "",
        mode,
      );
      const fn = p.functions.find((fn) => fn.sourceFunction !== undefined)!;
      const bridges = fn.blocks.filter((b) => b.label.includes(".fallthrough."));
      expect(bridges.length).toBeGreaterThan(0);
      for (const bridge of bridges) {
        expect(fn.cycleBlocks?.filter(([, labels]) => labels.includes(bridge.label))).toHaveLength(
          1,
        );
      }
      expect(deriveEntryPathCycles(p).kind).toBe("range");
    },
  );

  it.each(["none", "size"] as const)("should price an 8,000-byte placed clear in %s", (mode) => {
    const program = measure(
      "for(let i: word = 0; i < 8000; i += 1) { cells[i] = 0; }",
      "place(at: $4000) let cells: byte[8000];",
      mode,
    );
    expect(deriveEntryPathCycles(program).kind).toBe("exact");
  });

  it("should price closed BCD beside a word loop", () => {
    expect(
      deriveEntryPathCycles(
        measure(`
      let packed: byte = bcd_add(peek($C200), 1); poke($C100, packed);
      for(let i: word = 0; i < 8000; i += 320) { poke($C101, 1); }
    `),
      ).kind,
    ).toBe("exact");
  });

  it("should price a finite byte counter near its width boundary", () => {
    expect(
      deriveEntryPathCycles(measure("for(let i: byte = 254; i < 255; i += 1) { poke($C100, i); }"))
        .kind,
    ).toBe("exact");
  });

  it("should price an empty body whose zero-clock alias was bypassed", () => {
    const p = measure("for(let i:word=254;i<257;i+=1) {}");
    // The loop is now bounded; unrelated placed startup uncertainty stays a range.
    expect(deriveEntryPathCycles(p).kind).toBe("range");
  });

  it.each([
    "for(let i: word = 0; i < peekw($C200); i += 1) { poke($C100, 1); }",
    "for(let i: word = 65530; i < 65535; i += 8) { if(peek($C200)==1){break;} }",
    "for(let i: word = 0; i < 300; i += 1) { helper(); }",
  ])("should leave an unproved bound, wrap or body call unknown: %s", (body) => {
    expect(
      deriveEntryPathCycles(measure(body, "function helper():void { poke($C100,1); }")),
    ).toEqual({ kind: "unknown" });
  });

  it("should summarize constant-initialized nested loops once", () => {
    expect(
      deriveEntryPathCycles(
        measure(`
      for(let i: word=254; i<257; i+=1) {
        for(let j: word=0; j<300; j+=1) { poke($C100,1); }
      }
    `),
      ).kind,
    ).toBe("exact");
  });

  it.each(
    ["break", "return", "continue"].flatMap((exit) =>
      (["none", "size"] as const).map((mode) => ({ exit, mode })),
    ),
  )("should preserve $exit prefixes around a carry in $mode", ({ exit, mode }) => {
    const cycles = deriveEntryPathCycles(
      measure(
        `
      for(let i: word=254; i<257; i+=1) {
        if(peek($C200)==1) { ${exit}; }
        poke($C100,1);
      }
    `,
        "",
        mode,
      ),
    );
    // The only word carry is 255 -> 256. Early exits must not pay later updates.
    const endpoints = exit === "break" ? [870, 997] : exit === "return" ? [871, 999] : [984, 999];
    expect(cycles).toEqual({ kind: "range", minimum: endpoints[0], maximum: endpoints[1] });
  });

  it("should use full-range facts in steady-state traversal too", () => {
    const program = measure(`while(true) {
      for(let i: word=0; i<8000; i+=320) { poke($C100,1); }
    }`);
    expect(deriveProgramPathCycles(program).map((p) => p.cycles.kind)).toEqual(["exact", "exact"]);
    expect(deriveProgramPathCycles(program)).toBe(deriveProgramPathCycles(program));
  });

  it("should not infer binary mode from the absence of an open SED", () => {
    const program = measure("for(let i:word=254;i<257;i+=1){poke($C100,1);}");
    const changed = {
      ...program,
      startup: {
        ...program.startup,
        blocks: program.startup.blocks.map((b) => ({
          ...b,
          instructions: b.instructions.map((i) =>
            i.opcode === "cld" ? { ...i, opcode: "nop" } : i,
          ),
        })),
      },
    };
    expect(deriveEntryPathCycles(program).kind).toBe("exact");
    expect(deriveEntryPathCycles(changed)).toEqual({ kind: "unknown" });
    expect(deriveEntryPathCycles(program)).toBe(deriveEntryPathCycles(program));
  });
});
