import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject, checkProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { profileRecord, profileRecords, withProfileProject } from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const SOURCE = `module Game;
place(at: $4801) let left: byte[300];
place(at: $4A03) let right: byte[300];

function clear(values: byte[300]): void {
  for (let index: word = 0; index < 300; index += 1) {
    values[index] = 0;
  }
}

function main(): void {
  if (peek($C000) == 0) {
    clear(left);
  } else {
    clear(right);
  }
}`;

/** Slice the actual PRG at the published function ranges, not at assembly text boundaries. */
function linkedClear(prg: Buffer, debug: Record<string, unknown>): Buffer {
  const name = "src/game.blend::Game.clear";
  const functions = profileRecords(debug.functions).filter((entry) => entry.qualifiedName === name);
  expect(functions, `Published function ${name}`).toHaveLength(1);
  const indexes = functions[0]!.rangeIndexes;
  const ranges = debug.ranges;
  if (!Array.isArray(indexes) || indexes.length === 0 || !Array.isArray(ranges)) {
    throw new Error(`Missing published code ranges for ${name}`);
  }
  const spans = indexes.map((index: unknown) => {
    if (typeof index !== "number" || !Number.isInteger(index)) {
      throw new Error(`Invalid code range index for ${name}`);
    }
    const { start, end } = profileRecord(profileRecord(ranges[index]).machine);
    if (typeof start !== "number" || typeof end !== "number" || end <= start) {
      throw new Error(`Invalid linked code range for ${name}`);
    }
    return { start, end };
  });
  const loadAddress = prg.readUInt16LE(0);
  const start = 2 + Math.min(...spans.map((span) => span.start)) - loadAddress;
  const end = 2 + Math.max(...spans.map((span) => span.end)) - loadAddress;
  expect(start).toBeGreaterThanOrEqual(2);
  expect(end).toBeLessThanOrEqual(prg.length);
  return prg.subarray(start, end);
}

it("keeps the linked borrowed word-index clear within the direct-add budget", async () => {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const checked = await checkProject({ project });
    expect(checked.kind, `Source check: ${JSON.stringify(checked.diagnostics)}`).toBe("success");
    const built = await buildProject({
      project,
      optimization: "none",
      boundsCheck: false,
      divisionZeroCheck: false,
    });
    if (built.kind !== "success") {
      throw new Error(`Public ACME build failed: ${JSON.stringify(built.diagnostics)}`);
    }
    const { directory, primaryArtifact } = built.generation;
    const prg = await readFile(join(directory, primaryArtifact));
    const debug = profileRecord(JSON.parse(await readFile(join(directory, ".debug.json"), "utf8")));

    // LDA base-low; CLC; ADC index-low; STA pointer-low; LDA base-high; ADC index-high;
    // STA pointer-high; LDY #0; LDA #0; STA (pointer),Y. At absolute base/index homes
    // and a zero-page pointer this costs 23 bytes and 34 nominal cycles. The low-byte
    // ADC supplies the carry to the high-byte ADC; the buffer need not be page-aligned.
    // Allow 34 more bytes for the loop and return, without fixing any allocated address.
    expect(linkedClear(prg, debug).length, "Linked bytes of Game.clear").toBeLessThanOrEqual(57);
  });
});
