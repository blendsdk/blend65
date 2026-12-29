import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectDebugFollowsMove } from "../../test-support/moved-debug-evidence.js";
import type { DebugBuild } from "../../test-support/moved-debug-evidence.js";
import { buildName, namedBuildSelection } from "../../test-support/named-build-selection.js";
import { validateDebugEvidence } from "../artifacts/evidence.js";
import {
  BYTE,
  WORD,
  VOID,
  semanticBlock,
  semanticFunction,
  sourceBinding,
  sourceParameter,
  sourceSpan,
  wholeProgramFor,
} from "../machine/lowering-test-support.js";
import * as costs from "../machine/optimization-cost.js";
import type { SemanticType } from "../frontend/semantic-types.js";
import { inventoryStorage } from "../storage/inventory.js";
import { unusedParameterAtEntry } from "./debug-machine-ranges.js";
import { buildProject } from "./services.js";

const SOURCE =
  "module Game;let answer:byte;function first(left:byte,unused:byte):byte{return left;}function main():void{answer=first(7,9);}";
const LOOP_SOURCE =
  "module Game;let run:byte=peek($C110);let sample:byte=peek($C111);let answer:byte;function mutate():void{sample=sample+1;}function loop(used:byte,unused:byte):byte{while(run!=0){let inside:byte=sample;mutate();answer=inside;run=0;}return used;}function main():void{answer=loop(7,9);}";

/** Reject missing coordinates instead of accepting an absent debug entry. */
function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError("Expected a nonnegative debug index");
  return value;
}

/** Narrow a nested public record before following its source or range coordinates. */
function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Expected a debug record");
  return value as Record<string, unknown>;
}

/** Resolve the actual assembled entry rather than assuming that it has the lowest address. */
function entryAddress(labels: string, label: unknown): number {
  if (typeof label !== "string") throw new TypeError("Expected an assembled entry label");
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const matches = [
    ...labels.matchAll(new RegExp(`^\\s*${escaped}\\s*=\\s*\\$([0-9a-f]+)\\b`, "gimu")),
  ];
  expect(matches).toHaveLength(1);
  return Number.parseInt(matches[0]![1]!, 16);
}

/** The name of the build a cost record selected, or `none` when there was nothing to select. */
function selectedBuild(costRecord: Record<string, unknown>): string {
  const { decisions } = costRecord;
  if (!Array.isArray(decisions)) throw new TypeError("Expected cost decisions");
  const id = decisions.length === 0 ? "::none" : record(decisions[0]).selectedCandidateId;
  if (typeof id !== "string") throw new TypeError("Expected a selected build");
  return buildName(id);
}

/** The published file and memory map of a build, with its decoded debug evidence. */
async function debugBuild(
  { directory, primaryArtifact }: { readonly directory: string; readonly primaryArtifact: string },
  debug: unknown,
): Promise<DebugBuild> {
  return {
    prg: await readFile(join(directory, primaryArtifact)),
    memory: JSON.parse(await readFile(join(directory, ".memory.json"), "utf8")),
    debug,
  };
}

/** Use an actual inventory request so every lifetime and binding field is present. */
function entryFixture() {
  const parameter = sourceParameter(2, BYTE);
  const body = semanticFunction(1, "first", [parameter], VOID, [
    semanticBlock("entry", [], { kind: "return", value: null }),
  ]);
  const request = inventoryStorage(wholeProgramFor([body])).requests.find(
    ({ storageClass }) => storageClass === "parameter",
  );

  if (request === undefined) throw new Error("Expected the declared ABI parameter");
  return { body, request, parameter };
}

/**
 * Build the loop program in `size` and read what the debug evidence says about its unused parameter.
 * The entry of `loop` has to be an instruction the loop comes back to.
 * @param publish Name of the build to publish on purpose.
 */
async function unusedLoopParameter(publish: string) {
  // Capture the real rule before the spy replaces the export it is read from.
  const select = costs.selectOptimizationCandidate;
  vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(
    namedBuildSelection(select, publish),
  );
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "parameter-loop-debug-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), LOOP_SOURCE);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "parameter-loop",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        outDir: "out",
        optimization: "size",
      }),
    );
    const built = await buildProject({ project });
    expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
    if (built.kind !== "success") throw new Error("Expected a legal loop with an unused parameter");
    const directory = built.generation.directory;
    const decoded = validateDebugEvidence(await readFile(join(directory, ".debug.json")));
    if (decoded.kind !== "complete") throw new Error("Expected truthful loop evidence");
    const debug = decoded.value;
    const fn = debug.functions.find(
      ({ qualifiedName }) => qualifiedName === "src/game.blend::Game.loop",
    );
    if (fn === undefined || !Array.isArray(fn.entryVariants)) throw new Error("Missing loop body");
    const variant = record(fn.entryVariants[0]);
    const start = entryAddress(await readFile(join(directory, ".labels"), "utf8"), variant.label);
    const prg = await readFile(join(directory, built.generation.primaryArtifact));
    if (!Array.isArray(variant.rangeIndexes)) throw new Error("Missing loop instruction ranges");
    expect(
      variant.rangeIndexes.some((index) => {
        const machine = record(debug.ranges[integer(index)]!.machine);
        const offset = integer(machine.start) - prg.readUInt16LE(0) + 2;
        return prg[offset] === 0x4c && prg.readUInt16LE(offset + 1) === start;
      }),
      "An actual backedge revisits the instruction used for the entry anchor",
    ).toBe(true);
    const symbolIndex = debug.symbols.findIndex(
      (symbol) =>
        symbol.kind === "parameter" &&
        symbol.scope === "src/game.blend::Game.loop" &&
        record(record(symbol.origin).span).startByte === LOOP_SOURCE.indexOf("unused:byte"),
    );
    expect(symbolIndex).toBeGreaterThanOrEqual(0);
    const locations = debug.locations.filter((location) => location.symbolIndex === symbolIndex);
    expect(locations).toHaveLength(1);
    const costRecord = record(JSON.parse(await readFile(join(directory, ".costs.json"), "utf8")));
    return { availability: locations[0]!.availability, build: selectedBuild(costRecord), prg };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** The optimized build of the loop program: it gives `inside` the byte of the unused parameter. */
const REUSED_HOME = "closed:original:compact-unrolled";

/** The rebuild of the unoptimized one, in which every variable and parameter has its own byte. */
const OWN_HOME = "none:known-values";

describe("unused parameter entry locations", () => {
  afterEach(() => vi.restoreAllMocks());

  it("should not report the original parameter value at a revisited aliased entry", async () => {
    // Here the loop keeps `inside` in the parameter's byte, so a later visit finds another value.
    const { availability, build } = await unusedLoopParameter(REUSED_HOME);
    expect(build).toBe(REUSED_HOME);
    expect(availability).toEqual({ kind: "unavailable", reason: "notRepresentable" });
  }, 60_000);

  it("should report it at a revisited entry when nothing else writes its byte", async () => {
    const { availability, build, prg } = await unusedLoopParameter(OWN_HOME);
    // Other values of that build stay in registers; the parameter keeps its byte.
    expect(build).toBe(`${OWN_HOME}:register-values`);
    expect(availability).toMatchObject({ kind: "available" });
    const { pieces } = record(availability);
    if (!Array.isArray(pieces)) throw new TypeError("Expected the actual parameter home");
    expect(pieces).toHaveLength(1);
    const home = integer(record(record(pieces[0]).machine).start);
    // The caller passes 9, and no other instruction in the program names this byte.
    const passed = Buffer.from([0xa9, 9, 0x8d, home & 255, home >>> 8]);
    expect(home).toBeGreaterThan(255);
    expect(prg.indexOf(passed)).toBeGreaterThanOrEqual(2);
    const address = passed.subarray(3);
    expect(prg.indexOf(address)).toBe(prg.indexOf(passed) + 3);
    expect(prg.lastIndexOf(address)).toBe(prg.indexOf(passed) + 3);
  }, 60_000);

  it.each(["none", "size", "balanced", "speed"] as const)(
    "should preserve the real ABI home at entry without inventing a source instruction in %s",
    async (optimization) => {
      const root = await mkdtemp(
        join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "unused-parameter-debug-"),
      );
      try {
        await mkdir(join(root, "src"));
        await writeFile(join(root, "src/game.blend"), SOURCE);
        const project = join(root, "blend65.json");
        await writeFile(
          project,
          JSON.stringify({
            schemaVersion: 1,
            name: "unused-parameter",
            sourceRoot: "src",
            entry: "Game",
            target: "c64-pal-prg-kernal-6581",
            outDir: "out",
            optimization,
          }),
        );
        const built = await buildProject({ project });
        expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
        if (built.kind !== "success") throw new Error("Expected complete parameter evidence");
        const decoded = validateDebugEvidence(
          await readFile(join(built.generation.directory, ".debug.json")),
        );
        if (decoded.kind !== "complete") throw new Error("Expected valid debug evidence");
        const debug = decoded.value;
        const build = selectedBuild(
          record(
            JSON.parse(await readFile(join(built.generation.directory, ".costs.json"), "utf8")),
          ),
        );
        // The direct build may be placed once more. That moves its code and saves a jump, and every
        // address in the debug evidence has to follow.
        const usesDirect =
          optimization === "balanced" ||
          (optimization === "speed" && /^none(?::placed-again)?$/u.test(build));
        if (usesDirect) {
          expect(["none", "none:placed-again"]).toContain(build);
          const direct = await buildProject({ project, optimization: "none" });
          if (direct.kind !== "success") throw new Error("Expected complete direct evidence");
          const directDebug = validateDebugEvidence(
            await readFile(join(direct.generation.directory, ".debug.json")),
          );
          if (directDebug.kind !== "complete") throw new Error("Expected valid direct evidence");
          const { primaryArtifact, functions, symbols, contexts, locations, ranges } =
            directDebug.value;
          if (build === "none")
            expect(debug).toMatchObject({
              optimization,
              primaryArtifact,
              functions,
              symbols,
              contexts,
              locations,
              ranges,
            });
          else {
            expect(debug.optimization).toBe(optimization);
            expectDebugFollowsMove(
              await debugBuild(built.generation, debug),
              await debugBuild(direct.generation, directDebug.value),
            );
          }
        }
        const labels = await readFile(join(built.generation.directory, ".labels"), "utf8");
        const functionIndex = debug.functions.findIndex(
          ({ qualifiedName }) => qualifiedName === "src/game.blend::Game.first",
        );
        expect(functionIndex).toBeGreaterThanOrEqual(0);
        const parameters = debug.symbols
          .map((symbol, symbolIndex) => ({ symbol, symbolIndex }))
          .filter(
            ({ symbol }) =>
              symbol.kind === "parameter" && symbol.scope === "src/game.blend::Game.first",
          );
        expect(parameters).toHaveLength(2);
        for (const { symbol, symbolIndex } of parameters) {
          expect(symbol.byteWidth).toBe(1);
          const locations = debug.locations.filter(
            (location) => location.symbolIndex === symbolIndex,
          );
          expect(locations).toHaveLength(1);
          const contextIndex = integer(locations[0]!.contextIndex);
          expect(debug.contexts[contextIndex]).toMatchObject({ kind: "entry", functionIndex });
          const ranges = locations[0]!.liveRangeIndexes;
          if (!Array.isArray(ranges)) throw new TypeError("Expected real instruction ranges");
          expect(ranges.length).toBeGreaterThan(0);
          for (const rangeIndex of ranges) {
            expect(debug.ranges[integer(rangeIndex)]).toMatchObject({ contextIndex });
          }
          const span = record(record(symbol.origin).span);
          // A mode can choose direct or return-shaped code. Only the latter
          // erases the declaration point and needs the entry fallback.
          if (
            (optimization === "speed" || optimization === "balanced") &&
            span.startByte === SOURCE.indexOf("unused:byte")
          ) {
            expect(ranges).toHaveLength(1);
            const variants = debug.functions[functionIndex]!.entryVariants;
            if (!Array.isArray(variants)) throw new TypeError("Expected actual entry variants");
            const variant = record(
              variants[integer(debug.contexts[contextIndex]!.entryVariantIndex)],
            );
            const entry = entryAddress(labels, variant.label);
            const range = record(debug.ranges[integer(ranges[0])]!.machine);
            if (usesDirect) {
              const prg = await readFile(
                join(built.generation.directory, built.generation.primaryArtifact),
              );
              const offset = entry - prg.readUInt16LE(0) + 2;
              // Direct code loads the used parameter, then returns. The retained
              // declaration point is the RTS, not a fabricated entry instruction.
              expect(prg[offset]).toBe(0xad);
              expect(prg[offset + 3]).toBe(0x60);
              expect(range).toMatchObject({ start: entry + 3, end: entry + 4 });
              const availability = record(locations[0]!.availability);
              if (!Array.isArray(availability.pieces))
                throw new TypeError("Expected the actual parameter home");
              const home = integer(record(record(availability.pieces[0]).machine).start);
              expect(prg.readUInt16LE(offset + 1)).not.toBe(home);
              // The caller stores 9 into this home immediately before the JSR.
              // LDA and RTS cannot change it before the reported range.
              expect(
                prg.indexOf(
                  Buffer.from([
                    0xa9,
                    9,
                    0x8d,
                    home & 255,
                    home >>> 8,
                    0x20,
                    entry & 255,
                    entry >>> 8,
                  ]),
                ),
              ).toBeGreaterThanOrEqual(2);
            } else {
              expect(range.start).toBe(entry);
            }
          }
          expect(locations[0]!.availability).toMatchObject({
            kind: "available",
            pieces: [{ kind: "memory", valueOffset: 0, byteLength: 1 }],
          });
        }
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it("should anchor only the unused declaration-only byte parameter", () => {
    const { body, request } = entryFixture();
    expect(unusedParameterAtEntry(request, body)).toBe(true);
    expect(unusedParameterAtEntry({ ...request, binding: sourceBinding(99) }, body)).toBe(false);
    // The request must be the declared scalar's complete home.
    expect(unusedParameterAtEntry({ ...request, bytes: 2 }, body)).toBe(false);
  });

  it("should anchor an unused word or borrowed array parameter the same way", () => {
    const { body, request } = entryFixture();
    expect(unusedParameterAtEntry({ ...request, bytes: 2, type: WORD }, body)).toBe(true);
    const rows: SemanticType = { kind: "array", element: BYTE, length: 8, size: 8 };
    expect(unusedParameterAtEntry({ ...request, bytes: 2, type: rows }, body)).toBe(true);
  });

  it("should reject used parameters even when a malformed lifetime claims entry only", () => {
    const { body, request, parameter } = entryFixture();
    const used = {
      ...body,
      blocks: [
        semanticBlock(
          "entry",
          [
            {
              kind: "load",
              result: "read",
              type: BYTE,
              integer: null,
              span: sourceSpan(4),
              place: { root: parameter.id, path: [] },
            },
          ],
          { kind: "return", value: null },
        ),
      ],
    };
    expect(unusedParameterAtEntry(request, used)).toBe(false);
  });

  it("should retain normal range obligations for longer or non-entry lifetimes", () => {
    const { body, request } = entryFixture();
    expect(
      unusedParameterAtEntry(
        {
          ...request,
          lifetime: {
            ...request.lifetime,
            liveAt: [...request.lifetime.liveAt, { block: "entry", operation: 1 }],
          },
        },
        body,
      ),
    ).toBe(false);
    expect(
      unusedParameterAtEntry(
        {
          ...request,
          lifetime: { ...request.lifetime, definition: { block: "other", operation: 0 } },
        },
        body,
      ),
    ).toBe(false);
  });
});
