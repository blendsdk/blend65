import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { recordInsideStores, storeStaysInside } from "../machine/typed-store-range.js";
import { cycleWriteAssumptions } from "./entry-cycle-assumptions.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import { buildProject } from "./services.js";

/** Lower real source without bounds checks, through storage closure and final placement. */
function placed(declarations: string, body: string) {
  const source = `module Game;
${declarations}
function main(): void {
  let a: byte = peek($C100);
  let b: byte = peek($C102);
  ${body}
}`;
  const program = effectFixture(source, "none", false).reference.shared.layout.program;
  return { program, source };
}

/** Source text of every published assumption, and whether some time is known at all. */
function published({ program, source }: { program: MachineProgram; source: string }) {
  const bytes = Buffer.from(source);
  return {
    known: deriveProgramPathCycles(program).some(({ cycles }) => cycles.kind !== "unknown"),
    stores: cycleWriteAssumptions(program)
      .flatMap(({ sourceSites }) => sourceSites)
      .map(({ startByte, endByte }) => bytes.subarray(startByte, endByte).toString()),
  };
}

/** What a user's own balanced build publishes: the chosen build, its times and its costs. */
async function balancedCosts(source: string) {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "store-reliance-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    const manifest = {
      schemaVersion: 1,
      name: "reliance",
      sourceRoot: "src",
      entry: "Game",
      target: "c64-pal-prg-kernal-6581",
      outDir: "out",
      optimization: "balanced",
      boundsCheck: false,
    };
    await writeFile(project, JSON.stringify(manifest));
    const built = await buildProject({ project });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const costs = await readFile(join(built.generation.directory, ".costs.json"), "utf8");
    return JSON.parse(costs) as {
      readonly decisions: readonly { readonly selectedCandidateId: string | null }[];
      readonly entries: readonly {
        readonly kind: string;
        readonly sourceSites: readonly { readonly startByte: number; readonly endByte: number }[];
      }[];
      readonly totals: { readonly pathCycles: readonly { readonly cycles: { kind: string } }[] };
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Change placed instructions only; the source and its proofs stay the same. */
function change(
  program: MachineProgram,
  edit: (instruction: MachineInstruction) => MachineInstruction,
): MachineProgram {
  const edited = <T extends MachineProgram["startup"]>(fn: T): T => ({
    ...fn,
    blocks: fn.blocks.map((block) => ({ ...block, instructions: block.instructions.map(edit) })),
  });
  return { ...program, startup: edited(program.startup), functions: program.functions.map(edited) };
}

/**
 * Say that `a` lives far away. A store that can change its own index always
 * counts; without that, each test shows what one other byte behind the array does.
 */
function withoutOwnIndex({ program, source }: ReturnType<typeof placed>) {
  const own = new Set(
    program.certifiedStorage!.flatMap(({ id, binding }) =>
      binding && source.slice(binding.span.start, binding.span.end).startsWith("let a:")
        ? [id]
        : [],
    ),
  );
  expect(own.size).toBeGreaterThan(0);
  const storage = program.cycleStorage!;
  const homes = storage.homes.map((home) =>
    own.has(home.requestId) ? { ...home, address: 0x5000 } : home,
  );
  return { program: { ...program, cycleStorage: { ...storage, homes } }, source };
}

const LIST = "let list: byte[40];";
const GRID = "let grid: byte[8];";
const LOCAL = "let list: byte[40] = [; 0];";
/** The open store. */
const OPEN = "list[a] = a;";
const NAMED = "list[a] = a";
/** Keeps a local array in use, so its last store is not left out. */
const KEEP = "poke($C111, list[0]);";
/** A program that never returns puts no saved stack pointer back. */
const STAY = "while (true) { poke($C113, 1); }";

/** A program without a saved stack pointer: a local array, `before`, the open store, `after`. */
function staying(declarations: string, before: string, after: string) {
  return withoutOwnIndex(
    placed(declarations, `asm_sei(); ${LOCAL} ${before} ${OPEN} ${after} ${KEEP} ${STAY}`),
  );
}

describe("stores the published time relies on", () => {
  it("should name a store that can hit the saved stack pointer", () => {
    expect(published(withoutOwnIndex(placed(LIST, OPEN)))).toEqual({
      known: true,
      stores: [NAMED],
    });
  });

  it("should name nothing once the saved stack pointer is not used again", () => {
    const { program, source } = withoutOwnIndex(placed(LIST, OPEN));
    // Same size and time; the restored value just no longer reaches the stack pointer.
    const planted = change(program, (i) => (i.opcode === "txs" ? { ...i, opcode: "nop" } : i));
    expect(published({ program: planted, source })).toEqual({ known: true, stores: [] });
  });

  it.each([
    ["a masked index", "list[a & 31] = 1;"],
    ["a compared index", "if (a < 40) { list[a] = 1; }"],
    ["a constant index", "list[7] = a;"],
  ])("should name nothing for %s", (_name, body) => {
    expect(published(placed(LIST, body))).toEqual({ known: true, stores: [] });
  });

  it.each([
    ["the address of a raw write", "poke($C200 + word(next), 1);", [NAMED]],
    ["what another index is made from", "grid[next & 7] = 1;", [NAMED]],
    ["only data", "poke($C110, next);", []],
  ])("should look behind a placed array for %s", (_name, use, stores) => {
    // Everything else, also the index of the open store, is far away from this array.
    const declarations = `${GRID} place(at: $4000) let list: byte[40];
place(at: $4028) let next: byte;`;
    const body = `asm_sei(); next = b; ${OPEN} ${use} ${STAY}`;
    expect(published(placed(declarations, body))).toEqual({ known: true, stores });
  });

  it("should name a store that can change its own index", () => {
    const body = `asm_sei(); ${LOCAL} ${OPEN} ${KEEP} ${STAY}`;
    expect(published(placed("", body))).toEqual({ known: true, stores: [NAMED] });
  });

  it("should name nothing when only data is in reach", () => {
    expect(published(staying("", "let d: byte = b;", "poke($C110, d);"))).toEqual({
      known: true,
      stores: [],
    });
  });

  it.each([
    ["a loop counter", "", "", "for (let i: byte = 0; i < 10; i += 1) { poke($C110, i); wait(); }"],
    ["another store's index", GRID, "let k: byte = b & 7;", "grid[k] = 1;"],
  ])("should name only the store that can change %s", (_name, declarations, before, after) => {
    const functions = `${declarations} function wait(): void { poke($C114, 1); }`;
    expect(published(staying(functions, before, after))).toEqual({ known: true, stores: [NAMED] });
  });

  it.each([
    ["a pointer", { storageClass: "pointer" as const }],
    [
      "the address of a borrowed array",
      {
        storageClass: "parameter" as const,
        type: { kind: "array", element: { kind: "scalar", name: "byte" }, length: 8, size: 8 },
      },
    ],
  ])("should name a store that can change %s", (_name, home) => {
    // Real programs with a pointer in reach have no known time, so turn plain data into one.
    const { program, source } = staying("", "let d: byte = b;", "poke($C110, d);");
    const certifiedStorage = program.certifiedStorage!.map((request) =>
      request.binding && source.slice(request.binding.span.start).startsWith("let d:")
        ? ({ ...request, ...home } as typeof request)
        : request,
    );
    expect(published({ program: { ...program, certifiedStorage }, source })).toEqual({
      known: true,
      stores: [NAMED],
    });
  });

  it.each([
    ["data", "other", []],
    ["another store's index", "index", [NAMED]],
  ])("should know a retained value that is %s by its source value", (_name, kind, stores) => {
    // Only the home planted below is within reach of this array.
    const { program, source } = placed(
      `${GRID} place(at: $4000) let list: byte[40];`,
      `asm_sei(); let d: byte = b; ${OPEN} poke($C110, d); grid[b & 7] = 1; ${STAY}`,
    );
    const functions = program.cycleSource!.semantic.functions;
    const { id: owner, blocks } = functions.find(({ parameters }) => parameters.length === 0)!;
    const store = blocks
      .flatMap(({ operations }) => operations)
      .find(
        (o) =>
          o.kind === "store" && o.place.path.length > 0 && o.span.start >= source.indexOf("grid[b"),
      )!;
    const part = store.kind === "store" ? store.place.path[0]! : undefined;
    const value = kind === "index" && part?.kind === "index" ? part.value : "other";
    // Let the home of `d` hold that value, as lowering does for a value it needs again later.
    const old = program.certifiedStorage!.find(
      ({ binding }) => binding && source.slice(binding.span.start).startsWith("let d:"),
    )!;
    const id = "machine:kept";
    const kept = { ...old, id, owner, binding: null, value: `retained-value:${value}` };
    const storage = program.cycleStorage!;
    const planted = {
      ...program,
      certifiedStorage: program.certifiedStorage!.map((r) => (r === old ? kept : r)),
      cycleStorage: {
        ...storage,
        homes: storage.homes.map((h) =>
          h.requestId === old.id ? { ...h, requestId: id, address: 0x4028 } : h,
        ),
      },
    };
    expect(published({ program: planted, source })).toEqual({ known: true, stores });
  });

  it("should publish no time when a store can change where a borrowed array is", () => {
    const work = (store: string) => `${GRID} let other: byte[8]; ${LIST}
function work(to: byte[8]): void { let a: byte = peek($C101); ${store} to[1] = 2; }`;
    const body = `asm_sei(); work(grid); work(other); ${STAY}`;
    expect(published(placed(work("list[a & 31] = a;"), body))).toEqual({ known: true, stores: [] });
    expect(published(placed(work(OPEN), body))).toEqual({ known: false, stores: [] });
  });

  it.each([
    ["a safe store that could then hit the saved stack pointer", "grid[k] = 1;", [NAMED]],
    ["only data", "poke($C110, k);", []],
  ])("should follow the index in reach to %s", (_name, use, stores) => {
    // Next to `grid` a wrong index does reach the saved stack pointer; from `list` nothing does.
    expect(published(withoutOwnIndex(placed(GRID, "grid[a] = a;")))).toEqual({
      known: true,
      stores: ["grid[a] = a"],
    });
    const body = `${LOCAL} let k: byte = b & 7; ${OPEN} ${use} ${KEEP}`;
    expect(published(withoutOwnIndex(placed(GRID, body)))).toEqual({ known: true, stores });
  });

  it.each([
    ["both open", `${OPEN} list[b] = b;`, [NAMED, "list[b] = b"]],
    ["the first open", `${OPEN} list[b & 31] = b;`, [NAMED]],
    ["the second open", `list[b & 31] = b; ${OPEN}`, [NAMED]],
  ])("should tell two stores on one line apart with %s", (_name, body, stores) => {
    expect(published(placed(LIST, body))).toEqual({ known: true, stores });
  });

  it.each([
    ["returns", (body: string) => body],
    [
      "never returns, so that code behind it is left out",
      (body: string) => `while (true) { ${body} }`,
    ],
  ])("should publish the same for a simplified build that %s", async (_name, around) => {
    const source = `module Game;
let big: word[310]; ${LIST}
function main(): void { ${around("let w: word = peekw($C003); let a: byte = peek($C002); big[(a & 15) + 1] = w; list[a] = a;")} }`;
    const { decisions, entries, totals } = await balancedCosts(source);
    // The simplified build may be placed once more when that makes it shorter; it is the same build.
    // After that its values may stay in registers, and the published time still needs the store.
    const simplified = /:simplified(?::placed-again)?(?::register-values)?$/u;
    expect(decisions.map((d) => d.selectedCandidateId)).toEqual([
      expect.stringMatching(simplified),
    ]);
    expect(totals.pathCycles.some(({ cycles }) => cycles.kind !== "unknown")).toBe(true);
    const stores = entries
      .filter(({ kind }) => kind === "assumption")
      .flatMap(({ sourceSites }) => sourceSites)
      .map(({ startByte, endByte }) => source.slice(startByte, endByte));
    expect(stores).toEqual([NAMED]);
  });

  it("should count a store as open when one lowering has no proof, or none was made", () => {
    const { program, source } = placed(
      `${GRID} ${LIST}`,
      `let k: byte = b & 7; ${OPEN} grid[k] = 1;`,
    );
    expect(published({ program, source })).toEqual({ known: true, stores: [NAMED] });
    const whole = program.cycleSource!;
    const { blocks } = whole.semantic.functions[0]!;
    const store = blocks
      .flatMap(({ operations }) => operations)
      .find((o) => o.kind === "store" && o.span.start === source.indexOf("grid[k]"))!;
    expect(storeStaysInside(whole, store)).toBe(true);
    expect(storeStaysInside({ ...whole }, store)).toBe(false);
    recordInsideStores(whole, blocks, new Map());
    // A later proof does not bring the lost one back.
    recordInsideStores(whole, blocks, null);
    expect(storeStaysInside(whole, store)).toBe(false);
    expect(published({ program, source })).toEqual({ known: true, stores: [NAMED, "grid[k] = 1"] });
  });

  it("should name a callee's store that can change its caller's index", () => {
    const declarations = `${GRID}
function work(): void { let a: byte = peek($C101); ${LOCAL} ${OPEN} ${KEEP} }`;
    const body = `asm_sei(); let k: byte = b & 7; work(); grid[k] = 1; ${STAY}`;
    expect(published(withoutOwnIndex(placed(declarations, body)))).toEqual({
      known: true,
      stores: [NAMED],
    });
  });

  it("should name both of two stores that can change each other's index", () => {
    const body = `asm_sei(); let list: byte[40] = [; 0]; let grid: byte[8] = [; 0];
let j: byte = a; let k: byte = b; list[j] = 1; grid[k] = 1; list[j] = 2;
poke($C110, grid[0]); ${KEEP} ${STAY}`;
    const { known, stores } = published(placed("", body));
    expect(known).toBe(true);
    expect([...stores].sort()).toEqual(["grid[k] = 1", "list[j] = 1", "list[j] = 2"]);
  });

  it.each([
    ["a parameter", "function put(k: byte): void { grid[k] = 1; }", "put(b & 7);"],
    ["a module variable", "let k: byte = 0;", "k = b & 7; grid[k] = 1;"],
  ])("should always name the open store beside an index in %s", (_name, declarations, rest) => {
    const { known, stores } = published(
      placed(`${GRID} ${LIST} ${declarations}`, `${OPEN} ${rest}`),
    );
    // The index itself may be named as well: its limit is not visible in one function.
    expect(stores.includes(NAMED)).toBe(known);
  });

  it("should name nothing while no time is published", () => {
    const { program, source } = placed(LIST, `${OPEN} while (peek($C120) != 0) {}`);
    expect(published({ program, source })).toEqual({ known: false, stores: [] });
  });

  it("should not change the published time", () => {
    const { program } = placed(LIST, OPEN);
    const before = deriveProgramPathCycles(program);
    cycleWriteAssumptions(program);
    expect(deriveProgramPathCycles(program)).toEqual(before);
  });
});
