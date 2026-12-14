import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "./profile-fixture.js";
import {
  expectLibraryAccounting,
  libraryEntry,
  withLibraryVice,
} from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";

/**
 * Word fields at offsets 255, 256 and 257 of borrowed objects. Each function is
 * called with two objects so the base stays a runtime value in every mode. One
 * object of each pair puts the word across a page boundary; the other makes the
 * `(zp),Y` access itself cross a page.
 */
const LIBRARY = `module Library;
export struct Low { pad: byte[255]; w: word; tail: byte; }
export struct Mid { pad: byte[256]; w: word; tail: byte; }
export struct High { pad: byte[257]; w: word; tail: byte; }
export function readLow(p: const Low): word { return p.w; }
export function readMid(p: const Mid): word { return p.w; }
export function readHigh(p: const High): word { return p.w; }
export function writeLow(p: Low, v: word): void { p.w = v; }
export function writeMid(p: Mid, v: word): void { p.w = v; }
export function writeHigh(p: High, v: word): void { p.w = v; }
export function done(): void { poke($CEFF, 1); }`;

/** Object bases, chosen so one of each pair splits its word across two pages. */
const OBJECTS = [
  { name: "low1", type: "Low", base: 0xc001, offset: 255 },
  { name: "low2", type: "Low", base: 0xc200, offset: 255 },
  { name: "mid1", type: "Mid", base: 0xc400, offset: 256 },
  { name: "mid2", type: "Mid", base: 0xc6ff, offset: 256 },
  { name: "high1", type: "High", base: 0xc900, offset: 257 },
  { name: "high2", type: "High", base: 0xcafe, offset: 257 },
] as const;
const READ = [0x1234, 0x5678, 0x9abc, 0xdef0, 0x0fed, 0xcba9];
const WRITE = [0x2143, 0x6587, 0xa9cb, 0xed0f, 0xf0de, 0xbc9a];

/** Assembly text of one library routine, up to the next routine marker. */
function routine(assembly: string, name: string): string {
  const start = assembly.indexOf(`routine "Library.${name}"`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const end = assembly.indexOf('routine "', start + 1);
  return assembly.slice(start, end < 0 ? undefined : end);
}

const reader = (type: string) => `read${type}`;
const writer = (type: string) => `write${type}`;

const SOURCE = `module Game;
import { Low, Mid, High, readLow, readMid, readHigh, writeLow, writeMid, writeHigh, done } from Library;
${OBJECTS.map(({ name, type, base }) => `place(at: $${base.toString(16).toUpperCase()}) let ${name}: ${type};`).join("\n")}
place(at: $CE00) let results: word[6];
function main(): void {
${OBJECTS.map(
  ({ name, offset }, index) =>
    `  ${name}.pad[${offset - 1}] = ${17 + index}; ${name}.w = $${READ[index]!.toString(16)}; ${name}.tail = ${90 + index};`,
).join("\n")}
${OBJECTS.map(({ name, type }, index) => `  results[${index}] = ${reader(type)}(${name});`).join("\n")}
${OBJECTS.map(({ name, type }, index) => `  ${writer(type)}(${name}, $${WRITE[index]!.toString(16)});`).join("\n")}
  done();
}`;

for (const mode of ["none", "size"] as const)
  it(`${mode}: reads and writes word fields at offsets 255, 256 and 257 across pages in serial VICE`, async () => {
    await withProfileProject(SOURCE, PROFILE, async (project, root) => {
      await writeFile(join(root, "src/library.blend"), LIBRARY);
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      expect(artifacts.memory.acmeReconciled).toBe(true);
      expectLibraryAccounting(artifacts);
      // Two objects per routine keep the base a runtime value, so every routine
      // must address its field through the staged pointer.
      for (const type of ["Low", "Mid", "High"]) {
        expect(routine(artifacts.assembly, reader(type))).toMatch(/\blda \(\$[0-9a-f]{2}\),y\b/iu);
        expect(routine(artifacts.assembly, writer(type))).toMatch(/\bsta \(\$[0-9a-f]{2}\),y\b/iu);
      }
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/library.blend::Library.done"));
        const results = [...(await monitor.readMemory(0xce00, 0xce0b))];
        expect(results).toEqual(READ.flatMap((value) => [value & 255, value >>> 8]));
        for (const [index, { base, offset }] of OBJECTS.entries()) {
          const field = base + offset;
          expect(
            [...(await monitor.readMemory(field - 1, field + 2))],
            `object ${index} guard, written word and tail`,
          ).toEqual([17 + index, WRITE[index]! & 255, WRITE[index]! >>> 8, 90 + index]);
        }
      });
    });
  }, 180_000);
