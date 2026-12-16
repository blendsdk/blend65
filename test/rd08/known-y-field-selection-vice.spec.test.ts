import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryEntry, withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const INPUTS = [
  { a: 0, b: 0, c: 0 },
  { a: 127, b: 1, c: 128 },
  { a: 128, b: 128, c: 255 },
  { a: 255, b: 255, c: 1 },
  { a: 128, b: 0, c: 128 },
  { a: 1, b: 255, c: 0 },
] as const;
/** Each shared routine observes two distinct records with different contents. */
const RECORD_INPUTS = INPUTS.flatMap((input, index) => [
  { name: "object", address: 0xc100, ...input },
  { name: "other", address: 0xc110, ...INPUTS[(index + 1) % INPUTS.length]! },
]);
/** Raw arm stores precede the borrowed read, including when their addresses could alias it. */
const LIBRARY = `module Library;
export struct Rec { a: byte; b: byte; c: byte; }
export function same(r: const Rec): void {
  poke($C200, r.b);
  if (r.b == 0) { poke($C201, 17); poke($C205, r.b); }
  else { poke($C202, 34); poke($C205, r.b); }
}
export function up(r: const Rec): void {
  poke($C200, r.b);
  if (r.b == 0) { poke($C201, 17); poke($C205, r.c); }
  else { poke($C202, 34); poke($C205, r.c); }
}
export function down(r: const Rec): void {
  poke($C200, r.b);
  if (r.b == 0) { poke($C201, 17); poke($C205, r.a); }
  else { poke($C202, 34); poke($C205, r.a); }
}
export function flags(r: const Rec): void {
  poke($C200, r.b);
  if (r.c == 0) { poke($C203, 17); } else { poke($C203, 34); }
  if (sbyte(r.a) < 0) { poke($C204, 51); } else { poke($C204, 68); }
}
`;
const SOURCE = `module Game;
import { Rec, same, up, down, flags } from Library;
place(at: $C100) let object: Rec;
place(at: $C110) let other: Rec;
function main(): void {
  asm_sei();
  ${RECORD_INPUTS.map(
    ({ name, a, b, c }) => `${name}.a = ${a}; ${name}.b = ${b}; ${name}.c = ${c};
  same(${name}); poke($C2FF, 1);
  up(${name}); poke($C2FF, 1);
  down(${name}); poke($C2FF, 1);
  flags(${name}); poke($C2FF, 1);`,
  ).join("\n  ")}
}
`;

// Values and source conditions, not the current register contents, decide each output.
it.sequential.each(["none", "size", "balanced"] as const)(
  "%s should preserve field values and zero/sign branches in serial VICE",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project, root) => {
      await writeFile(join(root, "src/library.blend"), LIBRARY);
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        const done = await monitor.setStoreCheckpoint(0xc2ff);
        const outputs = await monitor.setAccessTracepointRange(0xc200, 0xc205, "store");
        try {
          for (const input of RECORD_INPUTS) {
            for (const name of ["same", "up", "down", "flags"] as const) {
              await monitor.writeMemory(0xc200, new Uint8Array(6).fill(0xa5));
              monitor.takeCheckpointHits();
              const stopped = monitor.waitForStop(20_000);
              await monitor.resume();
              expect(await stopped).toBeGreaterThan(0);
              const expected = new Uint8Array(6).fill(0xa5);
              expected[0] = input.b;
              if (name === "flags") {
                expected[3] = input.c === 0 ? 17 : 34;
                expected[4] = input.a >= 128 ? 51 : 68;
              } else {
                expected[input.b === 0 ? 1 : 2] = input.b === 0 ? 17 : 34;
                expected[5] = name === "same" ? input.b : name === "up" ? input.c : input.a;
              }
              expect(
                await monitor.readMemory(0xc200, 0xc205),
                `${name}: ${JSON.stringify(input)}`,
              ).toEqual(expected);
              expect(
                monitor.takeCheckpointHits(),
                "only the selected arm writes its output",
              ).toEqual([outputs, outputs, outputs, done]);
              expect(
                await monitor.readMemory(input.address, input.address + 2),
                "reads do not modify the borrowed object",
              ).toEqual(Uint8Array.of(input.a, input.b, input.c));
            }
          }
        } finally {
          await monitor.deleteCheckpoint(done);
          await monitor.deleteCheckpoint(outputs);
        }
      });
    });
  },
  180_000,
);
