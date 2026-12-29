import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as layouts from "../layout/c64-layout.js";
import type { MachineProgram } from "../machine/machine-types.js";
import * as borrowedFill from "./borrowed-fill-selection.js";
import * as evidence from "./evidence.js";
import type { SizeCostVector } from "./evidence.js";
import * as knownValues from "./known-values-candidate.js";
import * as registerValues from "./register-values-candidate.js";
import { proveRouteAdmission } from "./route-admission.js";
import { buildProject } from "./services.js";
import * as selection from "./whole-program-selection.js";

type Mode = "none" | "size" | "speed" | "balanced";
const OPTIMIZED = ["size", "speed", "balanced"] as const;

interface Candidate {
  readonly id: string;
  readonly feasibility: { readonly kind: string; readonly vector?: SizeCostVector };
}
interface Costs {
  readonly mode: Mode;
  readonly totals: SizeCostVector;
  readonly decisions: readonly {
    readonly baselineCandidateId: string;
    readonly selectedCandidateId: string;
    readonly candidates: readonly Candidate[];
  }[];
}

/** Build a program and read every file it publishes. */
async function build(source: string, optimization: Mode) {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "plain-builds-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    const manifest = {
      schemaVersion: 1,
      name: "plain",
      sourceRoot: "src",
      entry: "Game",
      target: "c64-pal-prg-kernal-6581",
      outDir: "out",
      optimization,
    };
    await writeFile(project, JSON.stringify(manifest));
    const built = await buildProject({ project });
    if (built.kind !== "success")
      return { codes: built.diagnostics.map(({ code }) => code), files: new Map<string, Buffer>() };
    const { directory } = built.generation;
    const files = new Map<string, Buffer>();
    for (const name of await readdir(directory))
      files.set(name, await readFile(join(directory, name)));
    return { codes: [], files };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** One published record of a build that succeeded. */
function record<Shape>({ codes, files }: Awaited<ReturnType<typeof build>>, name: string): Shape {
  const bytes = files.get(name);
  if (bytes === undefined) throw new Error(`No ${name}: ${codes.join(", ")}`);
  return JSON.parse(bytes.toString("utf8")) as Shape;
}

/** The decision of an optimized build, with the last part of each candidate's identity. */
function choice(built: Awaited<ReturnType<typeof build>>) {
  const { decisions } = record<Costs>(built, ".costs.json");
  const { baselineCandidateId, selectedCandidateId, candidates } = decisions[0]!;
  const name = (id: string) => id.replace(/^.*?6581:/u, "");
  return {
    baseline: name(baselineCandidateId),
    selected: name(selectedCandidateId),
    candidates: new Map(candidates.map(({ id, feasibility }) => [name(id), feasibility])),
  };
}

afterEach(() => vi.restoreAllMocks());

/** Two equal products, constants in indexes and an endless loop: all of it is simplified. */
const changed = (pad = 0) => `module Game;
let list: byte[400];
let pad: byte[${pad + 1}];
function main(): void { while (true) {
  let row: word = peekw($C000);
  pokew($C010, row * 40 + 1);
  pokew($C012, row * 40 + 2);
  poke($C014, list[row + 5]);
  pad[row] = 1;
} }`;

/** The same kind of work, beside a change at any address, so that no loop has a known time. */
const untimed = `module Game;
place(at: $4000) let buffer: byte[4096];
place(at: $3000) let tick: byte;
function plot(mask: byte): void {
  let index: word = word(peek($C100)) | (word(peek($C101)) << 8);
  pokew($C010, index * 40 + 1);
  pokew($C012, index * 40 + 2);
  buffer[index] |= mask;
}
function main(): void { asm_sei(); plot(1); while (true) { plot(2); tick = tick + 1; } }`;

/** The division routine is so large that plain lowering is the smallest build. */
const digits = `module Game;
let list: byte[400];
function show(points: byte): void { poke($0410, 48 + points / 10); poke($0411, 48 + points % 10); }
function main(): void { while (true) {
  let a: byte = peek($C000);
  show(a & 63);
  poke($C012, list[word(a) + 5]);
} }`;

/** The same byte stored again and again, in every build of the program. */
const repeated = `module Game;
function main(): void { while (true) {
  let row: word = peekw($C000);
  pokew($C010, row * 40 + 1);
  poke($C200, 9); poke($C201, 9); poke($C202, 9); poke($C203, 9);
} }`;

describe("plain lowering inside an optimized build", () => {
  it.each(OPTIMIZED)(
    "should offer in %s exactly what the none mode builds, with the simpler program beside it",
    async (mode) => {
      const none = record<Costs>(await build(changed(), "none"), ".costs.json");
      const { candidates } = choice(await build(changed(), mode));
      expect(candidates.get("none")).toEqual({ kind: "feasible", vector: none.totals });
      expect(candidates.has("simplified")).toBe(true);
    },
  );

  it("should not let any later image of a plain build win speed on memory alone", async () => {
    // Every build that may get another return gets one, which saves a byte of memory.
    const price = evidence.sizeCostVector;
    const images = new WeakSet<object>();
    vi.spyOn(layouts, "tryC64PredicateReturn").mockImplementation((layout) => {
      const image = { ...layout };
      images.add(image);
      return image;
    });
    vi.spyOn(evidence, "sizeCostVector").mockImplementation((layout, certificate) => {
      const cost = price(layout, certificate);
      const resources = cost.resources.map((one) =>
        one.id === "residentRam" ? { ...one, value: one.value - 1 } : one,
      );
      return images.has(layout) ? { ...cost, resources } : cost;
    });
    // Every build, those images included, then gets an image that needs less memory than all
    // before it. The plain builds come last, so without a known time theirs need the least of all.
    let ram = 60_000;
    vi.spyOn(knownValues, "knownValuesEntrant").mockImplementation(({ shared }) => {
      const cost = price(shared.layout, shared.certificate.certificate);
      ram -= 1;
      const less = { zeroPage: 0, residentRam: ram, hardwareStack: 0, scratch: 0 };
      const resources = cost.resources.map((one) => ({ ...one, value: less[one.id] }));
      const image = { shared, cost: { ...cost, resources }, functionOrder: undefined };
      return { ...image, withheld: new Set() };
    });
    // What is published after this choice does not matter here.
    vi.spyOn(registerValues, "registerValuesBuild").mockReturnValue(undefined);
    const choose = selection.selectWholeProgram;
    const seen: { plain: string[]; selected: string }[] = [];
    vi.spyOn(selection, "selectWholeProgram").mockImplementation((input) => {
      const plain = [...input.feasible].filter(([, entry]) => entry.plain).map(([id]) => id);
      const outcome = choose(input);
      if (outcome.kind !== "decided") throw new Error("Expected a decision");
      seen.push({ plain, selected: outcome.decision.selectedCandidateId });
      return outcome;
    });
    await build(untimed, "speed");
    const name = (id: string) => id.replace(/^.*?6581:/u, "");
    expect(seen).toHaveLength(1);
    expect(seen[0]!.plain.map(name).sort()).toEqual(
      ["none", "simplified"].flatMap((plain) => [
        plain,
        `${plain}:known-values`,
        `${plain}:predicate-return`,
        `${plain}:predicate-return:known-values`,
      ]),
    );
    expect(name(seen[0]!.selected)).toMatch(/^(?:closed|direct):.*:known-values$/u);
  });

  it.each(["size", "speed"] as const)(
    "should reuse known values in a plain build in %s without hiding that it is one",
    async (mode) => {
      const choose = selection.selectWholeProgram;
      const seen: { id: string; plain: boolean }[] = [];
      vi.spyOn(selection, "selectWholeProgram").mockImplementation((input) => {
        for (const [id, entry] of input.feasible) seen.push({ id, plain: entry.plain === true });
        return choose(input);
      });
      const { selected } = choice(await build(repeated, mode));
      const images = seen.filter(({ id }) => id.includes(":known-values"));
      const base = (id: string) => id.replace(/:known-values.*$/u, "");
      expect(images.some(({ plain }) => plain)).toBe(true);
      for (const image of images)
        expect(image.plain).toBe(seen.find(({ id }) => id === base(image.id))!.plain);
      if (mode === "speed") expect(selected).not.toMatch(/^(?:none|simplified)/u);
    },
  );

  it("should publish everything as the none mode does when it keeps that build", async () => {
    const none = await build(untimed, "none");
    const balanced = await build(untimed, "balanced");
    expect(choice(balanced)).toMatchObject({ baseline: "none", selected: "none" });
    expect(choice(balanced).candidates.has("simplified")).toBe(true);
    expect([...balanced.files.keys()]).toEqual([...none.files.keys()]);
    const changedFiles = [...none.files.keys()].filter(
      (name) => !none.files.get(name)!.equals(balanced.files.get(name)!),
    );
    // Only the name of the mode and the decision differ, and the manifest that lists both files.
    expect(changedFiles.sort()).toEqual([".build.json", ".costs.json", ".debug.json"]);
    const costs = record<Costs>(balanced, ".costs.json");
    expect({ ...costs, mode: "none", decisions: [] }).toEqual(record<Costs>(none, ".costs.json"));
    const debug = record<Record<string, unknown>>(balanced, ".debug.json");
    expect({ ...debug, optimization: "none" }).toEqual(record(none, ".debug.json"));
  });

  it("should describe the simpler program when size publishes its plain lowering", async () => {
    const none = await build(digits, "none");
    const size = await build(digits, "size");
    expect(choice(size).selected).toMatch(/^simplified/u);
    expect(size.files.get("plain.prg")!.length).toBeLessThan(none.files.get("plain.prg")!.length);
    const gone = (built: typeof size) =>
      built.files.get(".debug.json")!.toString("utf8").split('"optimizedAway"').length - 1;
    // The sum in the index went into the address, and the record says so.
    expect(gone(none)).toBe(0);
    expect(gone(size)).toBeGreaterThan(0);
  });

  it.each(OPTIMIZED)(
    "should not build a program twice in %s when nothing changed",
    async (mode) => {
      const fills = vi.spyOn(borrowedFill, "tryBorrowedFill");
      const same = "module Game; function main(): void { poke($C001, peek($C000)); }";
      const { candidates } = choice(await build(same, mode));
      expect(candidates.has("none")).toBe(true);
      expect(candidates.has("simplified")).toBe(false);
      expect(fills).toHaveBeenCalledTimes(1);
    },
  );

  it("should let the simpler program stand in when only the unoptimized build does not fit", async () => {
    const { totals } = record<Costs>(await build(changed(), "none"), ".costs.json");
    const used = totals.resources.find(({ id }) => id === "residentRam")!.value;
    // Memory from $0801 up to the I/O area, filled 20 bytes too far for the program as written.
    const full = changed(0xd000 - 0x0801 - used + 20);
    expect((await build(full, "none")).codes).not.toEqual([]);
    const { baseline, selected, candidates } = choice(await build(full, "balanced"));
    expect({ baseline, selected }).toEqual({ baseline: "simplified", selected: "simplified" });
    expect(candidates.get("none")?.kind).toBe("rejected");
  });
});

describe("the route proof between a program as written and its simpler form", () => {
  /** Place both plain builds of one program, the one as written first. */
  async function placed(source: string): Promise<readonly MachineProgram[]> {
    const real = borrowedFill.tryBorrowedFill;
    const programs: MachineProgram[] = [];
    vi.spyOn(borrowedFill, "tryBorrowedFill").mockImplementation((reference) => {
      const filled = real(reference);
      if (filled.kind === "feasible") programs.push(filled.shared.layout.program);
      return filled;
    });
    await build(source, "balanced");
    expect(programs).toHaveLength(2);
    return programs;
  }

  it("should compare them block by block while every block is still there", async () => {
    const [written, simpler] = await placed(`module Game;
function main(): void {
  let row: word = word(peek($C000));
  if (peek($C001) == 1) { pokew($C010, row * 40 + 1); pokew($C012, row * 40 + 2); }
  else { pokew($C010, row + 1); }
}`);
    const paths = proveRouteAdmission(written!, simpler!)?.paths;
    expect(paths).toHaveLength(1);
    expect(paths![0]!.maxDelta).toBeLessThanOrEqual(0);
    // The other way round one route takes longer, and nothing may hide that.
    expect(proveRouteAdmission(simpler!, written!)).toBeUndefined();
  });

  it("should prove nothing when a block has gone", async () => {
    const [written, simpler] = await placed(
      "module Game; function main(): void { while (true) { poke($C001, peek($C000)); } }",
    );
    expect(proveRouteAdmission(written!, written!)).toBeDefined();
    expect(proveRouteAdmission(simpler!, simpler!)).toBeDefined();
    expect(proveRouteAdmission(written!, simpler!)).toBeUndefined();
  });
});
