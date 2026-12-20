import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { analyzeProject } from "../frontend/service.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { ProjectSnapshot } from "../project/types.js";
import { buildSemanticProgram } from "../semantic/lower.js";
import { closeWholeProgram } from "../semantic/whole-program.js";
import { selectTargetProfile } from "../target/profile.js";
import { allocateStorage } from "./allocate.js";
import { buildInterference } from "./interference.js";
import { inventoryStorage } from "./inventory.js";

const PROFILE_ID = "c64-pal-prg-kernal-6581";

/**
 * A helper reached only from a global initializer installs the IRQ handler and
 * enables interrupts while its own local is still live. From that point the
 * handler can run between any two of the helper's instructions. A second
 * initializer then calls a helper that installs nothing but runs with
 * interrupts already enabled. Neither helper may share a home with the handler.
 */
const SOURCE = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
let hits: byte = 0;
interrupt function handler(): void { let t: byte = hits + 1; poke($C010, t); hits = t; }
function boot(seed: byte): byte {
  let keep: byte = seed + 3;
  setIRQ(&handler);
  asm_cli();
  poke($C011, 1);
  return keep + hits;
}
function tally(seed: byte): byte {
  let sum: byte = seed + hits;
  poke($C012, sum);
  return sum + 1;
}
let installed: byte = boot(peek($C000));
let counted: byte = tally(peek($C002));
function main(): void { poke($C001, installed + counted); asm_sei(); restoreIRQ(); }
`;

/** Close one source program the way a build does, without touching the filesystem. */
function closed(text: string) {
  const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
  const snapshot: ProjectSnapshot = {
    manifest: {
      schemaVersion: 1,
      name: "initializer-irq",
      sourceRoot: "src",
      entry: "Game",
      target: PROFILE_ID,
      assetPaths: [],
      outDir: "out",
      optimization: "none",
      boundsCheck: false,
      divisionZeroCheck: false,
    },
    manifestSource: {
      sourceId: "blend65.json",
      text: "{}",
      sha256: sha256("{}"),
      byteLength: 2,
      resolvedPath: "/checkout/blend65.json",
    },
    sources: [
      {
        sourceId: "src/game.blend",
        text,
        sha256: sha256(text),
        byteLength: Buffer.byteLength(text, "utf8"),
        resolvedPath: "/checkout/src/game.blend",
      },
    ],
    inputSha256: sha256(text),
    projectRoot: "/checkout",
    sourceRoot: "/checkout/src",
    assetPaths: [],
    outDir: "/checkout/out",
    overrides: { target: null, entry: null },
    effectiveTarget: PROFILE_ID,
    effectiveEntry: "Game",
  };
  const target = selectTargetProfile(PROFILE_ID);
  if (target.kind !== "complete") throw new Error("Expected the selected target profile");
  const analysis = analyzeProject(snapshot);
  if (analysis.kind !== "complete") throw new Error(JSON.stringify(analysis.diagnostics));
  const semantic = buildSemanticProgram(analysis);
  if (semantic.kind !== "complete") throw new Error(JSON.stringify(semantic));
  const program = closeWholeProgram(
    semantic.program,
    target.profile.interrupts,
    target.profile.storage,
  );
  if (program.kind !== "complete") throw new Error(JSON.stringify(program.diagnostics));
  const names = new Map(
    analysis.program.bindings.map((binding) => [bindingIdentityKey(binding.id), binding.name]),
  );
  return { program: program.program, storage: target.profile.storage, names };
}

describe("an IRQ handler installed from a global initializer's helper", () => {
  it.each(["boot", "tally"])(
    "never shares a home between %s's storage and the handler's",
    (name) => {
      const { program, storage, names } = closed(SOURCE);
      const inventory = inventoryStorage(program);
      const edges = buildInterference(inventory);
      const owned = (owner: string) =>
        inventory.requests.filter(
          (request) => names.get(bindingIdentityKey(request.owner)) === owner,
        );
      const helper = owned(name);
      const handler = owned("handler");
      expect(helper.length).toBeGreaterThan(0);
      expect(handler.length).toBeGreaterThan(0);
      // The helper runs in main execution even though no source root calls it.
      expect(new Set(helper.map(({ domain }) => domain))).toEqual(new Set(["main"]));
      expect(new Set(handler.map(({ domain }) => domain))).toEqual(new Set(["irq"]));
      const conflicting = new Set(edges.map(({ left, right }) => `${left}|${right}`));
      for (const left of helper)
        for (const right of handler)
          expect(
            conflicting.has(`${left.id}|${right.id}`) || conflicting.has(`${right.id}|${left.id}`),
            `${left.id} and ${right.id} must interfere`,
          ).toBe(true);

      const allocation = allocateStorage(inventory, edges, storage);
      if (allocation.kind !== "complete") throw new Error("Expected a complete allocation");
      const bytes = (id: string) => {
        const placed = allocation.placement.homes.find((entry) => entry.requestId === id);
        if (placed === undefined) throw new Error(`No home for ${id}`);
        return new Set(Array.from({ length: placed.bytes }, (_, at) => placed.address + at));
      };
      for (const left of helper)
        for (const right of handler)
          expect([...bytes(left.id)].some((address) => bytes(right.id).has(address))).toBe(false);
    },
  );
});
