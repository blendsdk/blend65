import { createHash } from "node:crypto";
import { analyzeProject } from "../src/frontend/service.js";
import type { ProjectSnapshot } from "../src/project/types.js";
import { buildSemanticProgram } from "../src/semantic/lower.js";
import type { SemanticFunction, SemanticProgram } from "../src/semantic/operations.js";
import { selectTargetProfile } from "../src/target/profile.js";

/**
 * Lower one source module exactly as the compiler does, up to the closing of the whole program.
 * @param text Complete source of module `Game`.
 * @param boundsCheck Whether run-time bounds checks were requested.
 * @returns The semantic program and the selected profile.
 * @throws {Error} If the module has an error.
 * @example const { program, profile } = semanticSource("module Game; function main(): void {}");
 */
export function semanticSource(text: string, boundsCheck = false) {
  const target = "c64-pal-prg-kernal-6581";
  const sha256 = createHash("sha256").update(text).digest("hex");
  const byteLength = Buffer.byteLength(text);
  const snapshot: ProjectSnapshot = {
    manifest: {
      schemaVersion: 1,
      name: "semantic-source",
      sourceRoot: "src",
      entry: "Game",
      target,
      assetPaths: [],
      outDir: "out",
      optimization: "size",
      boundsCheck,
      divisionZeroCheck: false,
    },
    manifestSource: {
      sourceId: "blend65.json",
      text: "{}",
      byteLength: 2,
      sha256: createHash("sha256").update("{}").digest("hex"),
      resolvedPath: "/checkout/blend65.json",
    },
    sources: [
      {
        sourceId: "src/game.blend",
        text,
        sha256,
        byteLength,
        resolvedPath: "/checkout/src/game.blend",
      },
    ],
    inputSha256: sha256,
    projectRoot: "/checkout",
    sourceRoot: "/checkout/src",
    assetPaths: [],
    outDir: "/checkout/out",
    overrides: { target: null, entry: null },
    effectiveTarget: target,
    effectiveEntry: "Game",
  };
  const selected = selectTargetProfile(target);
  if (selected.kind !== "complete") throw new Error("Expected the profile");
  const analysis = analyzeProject(snapshot);
  if (analysis.kind !== "complete") throw new Error(JSON.stringify(analysis.diagnostics));
  const semantic = buildSemanticProgram(analysis, {
    boundsCheck,
    cpuId: selected.profile.cpu.id,
  });
  if (semantic.kind !== "complete") throw new Error(JSON.stringify(semantic));
  return { program: semantic.program, profile: selected.profile };
}

/**
 * Find one function of module `Game`.
 * @param program Program holding the function.
 * @param name Declared name.
 * @returns The function record.
 * @throws {Error} If there is no such function.
 * @example functionNamed(program, "main").blocks
 */
export function functionNamed(program: SemanticProgram, name: string): SemanticFunction {
  const found = program.functions.find((fn) => fn.name === `Game.${name}`);
  if (found === undefined) throw new Error(`No function '${name}'`);
  return found;
}
