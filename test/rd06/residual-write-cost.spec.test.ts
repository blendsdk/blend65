import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildProject } from "@blend65/compiler";
import { routineBody } from "../rd04/routine-reader.js";
import { withProject } from "./project-fixture.js";

/** Build the same bounded write for each goal, changing only the stored value. */
async function withBoundedWriteAssembly(
  value: "byte(index)" | "$55",
  mode: "none" | "balanced" | "size",
  check: (assembly: string) => void | Promise<void>,
): Promise<void> {
  await withProject(
    `module Game;
function main(): void {
  for (let index: word = 0; index < 8; index += 1) {
    poke($0C00 + index, ${value});
  }
}
`,
    [],
    async (project) => {
      const built = await buildProject({ project });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      await check(await readFile(join(built.generation.directory, ".asm"), "utf8"));
    },
    "c64-pal-prg-kernal-6581",
    mode,
  );
}

describe("proved ordinal raw-write selection", () => {
  it.each(["byte(index)", "$55"] as const)(
    "should emit sta absolute,x for a bounded write of %s in size mode",
    async (value) => {
      await withBoundedWriteAssembly(value, "size", (assembly) => {
        expect(assembly).toMatch(/sta(?:\+\d+)? \$0c00,x\b/iu);
        expect(assembly).not.toMatch(/sta \(/iu);
      });
    },
    60_000,
  );

  it.each(["byte(index)", "$55"] as const)(
    "should keep the canonical indirect store for a bounded write of %s in balanced mode",
    async (value) => {
      await withBoundedWriteAssembly(value, "none", async (canonical) => {
        const stores = routineBody(canonical, "main").filter((line) => /sta \(/iu.test(line));
        expect(stores).toHaveLength(1);
        await withBoundedWriteAssembly(value, "balanced", (assembly) => {
          expect(assembly).not.toMatch(/sta(?:\+\d+)? \$0c00,x\b/iu);
          const body = routineBody(assembly, "main");
          expect(
            body.filter((line) => /sta \(/iu.test(line)),
            body.join("\n"),
          ).toEqual(stores);
        });
      });
    },
    60_000,
  );

  it("should store directly through an asset and a local address", async () => {
    await withProject(
      `module Game;
let DATA: byte[64] = [; 0];
function main(): void {
  let value: byte[4] = [; 0];
  poke(&DATA, $55);
  poke(&value, $66);
}
`,
      [],
      async (project) => {
        const built = await buildProject({ project });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const assembly = await readFile(join(built.generation.directory, ".asm"), "utf8");
        expect(assembly).not.toMatch(/sta \(/iu);
        expect(assembly).toMatch(/sta\+2 b65_Game_DATA_/iu);
        expect(assembly).toMatch(/sta \$0[0-9a-f]{3}\b/iu);
      },
    );
  }, 60_000);

  it("should keep an unproved word index on the indirect path", async () => {
    await withProject(
      `module Game;
function main(): void {
  let index: word = 0;
  while (index < 1000) {
    poke($0C00 + index, byte(index));
    index += 1;
  }
}
`,
      [],
      async (project) => {
        const built = await buildProject({ project });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const assembly = await readFile(join(built.generation.directory, ".asm"), "utf8");
        expect(assembly).toMatch(/sta \(/iu);
        expect(assembly).not.toMatch(/sta \$0c00,x\b/iu);
      },
      "c64-pal-prg-kernal-6581",
      "balanced",
    );
  }, 60_000);
});
