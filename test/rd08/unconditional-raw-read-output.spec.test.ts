import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { cia2FunctionVariants, cia2Instructions } from "../rd05/cia2-output-fixture.js";
import type { Cia2CodeSlice, Cia2Instruction } from "../rd05/cia2-output-fixture.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { builtAs } from "../rd05/selection-evidence.js";
import { libraryEntry } from "../rd05/source-library-fixture.js";

const target = "c64-pal-prg-kernal-6581";
const modes = ["balanced", "size"] as const;
const fullSuffix = ":closed:original:full";
// The full construction, or its successor that omits a restore the program never reaches.
const fullSelection = builtAs("closed:original:full(?::dead-restore)?");
const rowsAddress = 0x30fc;
const inputLowAddress = 0x3200;
const inputHighAddress = 0x3201;
const resultAddress = 0x3202;

type Mode = (typeof modes)[number];
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

const positiveCases = [
  { name: "an unowned input word", declaration: "" },
  {
    name: "an exactly owned input word",
    declaration: "place(at: $3200) let input: word;",
  },
] as const;

/** Keep the source identical across cases except for ownership of the observed bytes. */
function sourceWithInput(declaration: string): string {
  const input = declaration === "" ? "" : `${declaration}\n`;
  return `module Game;
place(at: $30FC) let rows: byte[8];
${input}place(at: $3202) let result: byte;
export function row(data: const byte[8], column: word): byte {
  return data[column & 7];
}
export function observed(): void {}
export function main(): void {
  while (true) {
    let column: word = peekw($3200);
    result = row(rows, column);
    observed();
  }
}
`;
}

/** Read artifacts from the exact successful build; source or setup failures are not cost evidence. */
async function buildArtifacts(declaration: string, mode: Mode | "none"): Promise<Artifacts> {
  return withProfileProject(sourceWithInput(declaration), target, async (project) => {
    const built = await buildProject({
      project,
      optimization: mode,
      boundsCheck: false,
    });
    if (built.kind !== "success")
      throw new Error(`Expected a successful fixture build: ${JSON.stringify(built.diagnostics)}`);
    return readProfileArtifacts(built);
  });
}

/** Require a unique decision for this mode and a nonempty selected ID before checking its suffix. */
function wholeProgramDecision(artifacts: Artifacts, mode: Mode) {
  const decisions = profileRecords(artifacts.costs.decisions).filter(
    (decision) => decision.id === `${mode}.whole-program` && decision.mode === mode,
  );
  expect(decisions, `whole-program decision for ${mode}`).toHaveLength(1);
  const decision = decisions[0];
  if (decision === undefined) throw new Error(`Missing whole-program decision for ${mode}`);
  const { selectedCandidateId } = decision;
  if (typeof selectedCandidateId !== "string" || selectedCandidateId.length === 0)
    throw new TypeError("Missing selected whole-program candidate ID");
  return { decision, selectedCandidateId };
}

/** Read only layout reasons attached to actual rejected candidates for the full construction. */
function fullCandidateLayoutRejections(decision: Record<string, unknown>): string[] {
  return profileRecords(decision.candidates).flatMap((candidate) => {
    const { id } = candidate;
    if (typeof id !== "string" || id.length === 0)
      throw new TypeError("Missing whole-program candidate ID");
    if (!id.endsWith(fullSuffix)) return [];

    const feasibility = profileRecord(candidate.feasibility);
    if (feasibility.kind === "feasible") return [];
    if (feasibility.kind !== "rejected") throw new TypeError("Invalid candidate feasibility");

    return profileRecords(feasibility.reasons).flatMap(({ kind, detail }) => {
      if (typeof kind !== "string") throw new TypeError("Missing rejection reason kind");
      if (kind !== "layout") return [];
      if (typeof detail !== "string") throw new TypeError("Missing layout rejection detail");
      return [detail];
    });
  });
}

/** Cross-check the assembled function label against the start of its actual PRG slice. */
function emittedBody(artifacts: Artifacts, name: "main" | "row" | "observed"): Cia2CodeSlice {
  const entry = libraryEntry(artifacts, `src/game.blend::Game.${name}`);
  const body = cia2FunctionVariants(artifacts, name).find((variant) => variant.start === entry);
  if (body === undefined) throw new Error(`No emitted ${name} body at $${entry.toString(16)}`);
  return body;
}

/** Documented instruction width, nominal cycles and possible indexed page crossing. */
type LeafEncoding = {
  readonly width: number;
  readonly cycles: number;
  readonly indexedRead?: true;
};

// Nominal NMOS cycles exclude the indexed page-crossing penalty. RTS costs six
// cycles and belongs to the leaf; the caller's JSR does not.
const leafEncodings: Readonly<Partial<Record<number, LeafEncoding>>> = {
  0x29: { width: 2, cycles: 2 }, // AND immediate
  0x60: { width: 1, cycles: 6 }, // RTS
  0x8a: { width: 1, cycles: 2 }, // TXA
  0x98: { width: 1, cycles: 2 }, // TYA
  0xa4: { width: 2, cycles: 3 }, // LDY zero page
  0xa5: { width: 2, cycles: 3 }, // LDA zero page
  0xa6: { width: 2, cycles: 3 }, // LDX zero page
  0xa8: { width: 1, cycles: 2 }, // TAY
  0xaa: { width: 1, cycles: 2 }, // TAX
  0xac: { width: 3, cycles: 4 }, // LDY absolute
  0xad: { width: 3, cycles: 4 }, // LDA absolute
  0xae: { width: 3, cycles: 4 }, // LDX absolute
  0xb9: { width: 3, cycles: 4, indexedRead: true }, // LDA absolute,Y
  0xbc: { width: 3, cycles: 4, indexedRead: true }, // LDY absolute,X
  0xbd: { width: 3, cycles: 4, indexedRead: true }, // LDA absolute,X
  0xbe: { width: 3, cycles: 4, indexedRead: true }, // LDX absolute,Y
};

/** Decode the indirect-free leaf through its return and charge its indexed page crossings. */
function expectRowLeaf(row: Cia2CodeSlice): void {
  expect.soft(row.bytes.length, "assembled row bytes, including RTS").toBeLessThanOrEqual(10);

  const returnPcs: number[] = [];
  const indexedOperands: number[] = [];
  let nominalCycles = 0;
  for (let offset = 0; offset < row.bytes.length; ) {
    const pc = row.start + offset;
    const opcode = row.bytes.readUInt8(offset);
    const encoding = leafEncodings[opcode];
    if (encoding === undefined)
      throw new Error(
        `Expected an indirect-free row leaf; unexpected opcode $${opcode.toString(16)} at $${pc.toString(16)}`,
      );
    if (offset + encoding.width > row.bytes.length)
      throw new Error(`Truncated row instruction at $${pc.toString(16)}`);

    if (opcode === 0x60) returnPcs.push(pc);
    if (encoding.indexedRead) indexedOperands.push(row.bytes.readUInt16LE(offset + 1));
    nominalCycles += encoding.cycles;
    offset += encoding.width;
  }

  expect.soft(returnPcs, "row ends at its only RTS").toEqual([row.end - 1]);
  expect
    .soft(nominalCycles, "row cycles without a page crossing, including RTS")
    .toBeLessThanOrEqual(18);
  expect.soft(indexedOperands, "direct indexed row read").toEqual([rowsAddress]);

  const penalties = Array.from({ length: 8 }, (_, index) =>
    indexedOperands.reduce((total, operand) => total + Number((operand & 0xff) + index > 0xff), 0),
  );
  expect
    .soft(penalties, "indexed read page-crossing cycles for columns 0–7")
    .toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
}

/** Endpoints of a known bound: nonnegative safe integers with the minimum not above the maximum. */
function cycleEndpoints(value: unknown): readonly [minimum: number, maximum: number] {
  const cycles = profileRecord(value);
  const minimum = cycles.kind === "exact" ? cycles.value : cycles.minimum;
  const maximum = cycles.kind === "exact" ? cycles.value : cycles.maximum;
  if (
    (cycles.kind !== "exact" && cycles.kind !== "range") ||
    typeof minimum !== "number" ||
    typeof maximum !== "number" ||
    !Number.isSafeInteger(minimum) ||
    !Number.isSafeInteger(maximum) ||
    minimum < 0 ||
    minimum > maximum
  )
    throw new TypeError(`Expected a known cycle bound: ${JSON.stringify(cycles)}`);
  return [minimum, maximum];
}

/** A nonempty route inventory keyed by unique string path IDs, every bound known and valid. */
function routeBounds(pathCycles: unknown, label: string): Map<string, readonly [number, number]> {
  const routes = profileRecords(pathCycles);
  expect(routes.length, `${label} publishes at least one route`).toBeGreaterThan(0);
  const bounds = new Map<string, readonly [number, number]>();
  for (const { pathId, cycles } of routes) {
    if (typeof pathId !== "string" || pathId.length === 0)
      throw new TypeError(`${label} route IDs must be nonempty strings`);
    expect(bounds.has(pathId), `${label} route ${pathId} is unique`).toBe(false);
    bounds.set(pathId, cycleEndpoints(cycles));
  }
  return bounds;
}

/** Published resources keyed by unique kind and identity, each a nonnegative safe integer. */
function resourceValues(resources: unknown, label: string): Map<string, number> {
  const values = new Map<string, number>();
  for (const { kind, id, value } of profileRecords(resources)) {
    if (typeof kind !== "string" || typeof id !== "string")
      throw new TypeError(`${label} resources need a kind and an identity`);
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw new TypeError(`${label} resource ${kind}:${id} needs a nonnegative safe integer`);
    const key = `${kind}:${id}`;
    expect(values.has(key), `${label} resource ${key} is unique`).toBe(false);
    values.set(key, value);
  }
  return values;
}

/** A published byte total as a nonnegative safe integer. */
function byteTotal(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new TypeError(`${label} program bytes need a nonnegative safe integer`);
  return value;
}

const directAbsoluteLoads = [0xac, 0xad, 0xae];

/** Project the required effects without matching any intervening register or memory staging. */
function loopEvent({ opcode, operand }: Cia2Instruction, row: number, observed: number): string[] {
  if (directAbsoluteLoads.includes(opcode)) {
    if (operand === inputLowAddress) return ["read input low"];
    if (operand === inputHighAddress) return ["read input high"];
  }
  if (opcode === 0x20 && operand === row) return ["call row"];
  if (opcode === 0x8d && operand === resultAddress) return ["store result"];
  if (opcode === 0x20 && operand === observed) return ["call observed"];
  return [];
}

/** Walk decoded instruction boundaries so a jump over a required effect cannot satisfy the loop. */
function expectMainLoop(main: Cia2CodeSlice, row: number, observed: number): void {
  const decoded = cia2Instructions(main.bytes);
  const byPc = new Map(
    decoded.map((instruction, index) => [
      main.start + instruction.offset,
      {
        instruction,
        nextPc: main.start + (decoded[index + 1]?.offset ?? main.bytes.length),
      },
    ]),
  );
  const path: { pc: number; instruction: Cia2Instruction }[] = [];
  const firstVisit = new Map<number, number>();
  let pc = main.start;

  for (;;) {
    const headerIndex = firstVisit.get(pc);
    if (headerIndex !== undefined) {
      const backedge = path.at(-1);
      if (backedge === undefined) throw new Error("Missing loop backedge instruction");
      expect.soft(backedge.instruction.opcode, "unconditional loop backedge opcode").toBe(0x4c);
      expect.soft(backedge.instruction.operand, "backedge targets the recurring header").toBe(pc);
      expect.soft(backedge.pc, "backedge goes backward").toBeGreaterThan(pc);
      expect
        .soft(
          path
            .slice(headerIndex)
            .flatMap(({ instruction }) => loopEvent(instruction, row, observed)),
          "ordered effects in one loop iteration",
        )
        .toEqual([
          "read input low",
          "read input high",
          "call row",
          "store result",
          "call observed",
        ]);
      return;
    }

    const entry = byPc.get(pc);
    if (entry === undefined)
      throw new Error(`Main reached a non-instruction address $${pc.toString(16)}`);
    const { instruction, nextPc } = entry;
    const { opcode, operand } = instruction;
    firstVisit.set(pc, path.length);
    path.push({ pc, instruction });

    if (opcode === 0x4c) {
      if (operand === null) throw new Error(`Missing direct jump target at $${pc.toString(16)}`);
      pc = operand;
      continue;
    }
    if ((opcode & 0x1f) === 0x10)
      throw new Error(`Main has a reachable conditional branch at $${pc.toString(16)}`);
    if (opcode === 0x00 || opcode === 0x40 || opcode === 0x60 || opcode === 0x6c)
      throw new Error(`Main left the direct loop at $${pc.toString(16)}`);

    // A direct JSR resumes at the following instruction when its callee returns.
    pc = nextPc;
  }
}

// The compact lookup must meet its leaf budget and still read the volatile word
// in order on every lap.
for (const { name, declaration } of positiveCases) {
  it(`emits the compact direct row loop in size mode with ${name}`, async () => {
    const artifacts = await buildArtifacts(declaration, "size");
    const { selectedCandidateId } = wholeProgramDecision(artifacts, "size");
    expect.soft(fullSelection.test(selectedCandidateId), selectedCandidateId).toBe(true);
    expect
      .soft(artifacts.prg.length, "serialized PRG bytes, including load word")
      .toBeLessThanOrEqual(683);

    const row = emittedBody(artifacts, "row");
    expectRowLeaf(row);
    const observed = emittedBody(artifacts, "observed");
    expectMainLoop(emittedBody(artifacts, "main"), row.start, observed.start);
  }, 120_000);

  it(`keeps the direct output or selects the route-safe size build in balanced mode with ${name}`, async () => {
    const artifacts = await buildArtifacts(declaration, "balanced");
    const direct = await buildArtifacts(declaration, "none");
    const { decision, selectedCandidateId } = wholeProgramDecision(artifacts, "balanced");
    const selected = profileRecords(decision.candidates).filter(
      ({ id }) => id === selectedCandidateId,
    );
    expect(selected).toHaveLength(1);
    const feasibility = profileRecord(selected[0]?.feasibility);
    const { programBytes, resources, pathCycles } = profileRecord(direct.costs.totals);
    expect(feasibility.kind).toBe("feasible");
    if (selectedCandidateId === decision.baselineCandidateId) {
      expect(selectedCandidateId).toMatch(/:none$/u);
      expect(feasibility.vector).toStrictEqual({ programBytes, resources, pathCycles });
      expect(artifacts.prg).toEqual(direct.prg);
      return;
    }
    // An optimized choice must be the full construction already checked in
    // size mode, no worse than the direct build in any published component,
    // and strictly better in at least one.
    expect(selectedCandidateId).toMatch(fullSelection);
    const size = await buildArtifacts(declaration, "size");
    expect(artifacts.prg, "balanced selects the size build's bytes").toEqual(size.prg);
    const vector = profileRecord(feasibility.vector);
    const totals = profileRecord(artifacts.costs.totals);
    expect(vector, "the selected vector is the selected build's published cost").toStrictEqual({
      programBytes: totals.programBytes,
      resources: totals.resources,
      pathCycles: totals.pathCycles,
    });
    let strictlyBetter = false;

    const selectedBytes = byteTotal(vector.programBytes, "selected");
    const directBytes = byteTotal(programBytes, "direct");
    expect(selectedBytes, "program bytes").toBeLessThanOrEqual(directBytes);
    if (selectedBytes < directBytes) strictlyBetter = true;

    const directResources = resourceValues(resources, "direct");
    const selectedResources = resourceValues(vector.resources, "selected");
    expect([...selectedResources.keys()].sort()).toEqual([...directResources.keys()].sort());
    for (const [key, value] of selectedResources) {
      const directValue = directResources.get(key)!;
      expect(value, `resource ${key}`).toBeLessThanOrEqual(directValue);
      if (value < directValue) strictlyBetter = true;
    }

    // Each route's worst case must not exceed the direct build's best case.
    const directRoutes = routeBounds(pathCycles, "direct");
    const selectedRoutes = routeBounds(vector.pathCycles, "selected");
    expect([...selectedRoutes.keys()].sort()).toEqual([...directRoutes.keys()].sort());
    for (const [pathId, [, worst]] of selectedRoutes) {
      const [directBest, directWorst] = directRoutes.get(pathId)!;
      expect(worst, `${pathId} worst case`).toBeLessThanOrEqual(directBest);
      if (worst < directWorst) strictlyBetter = true;
    }
    expect(strictlyBetter, "strictly better in bytes, a resource or a route").toBe(true);
  }, 120_000);
}

for (const mode of modes) {
  it(`builds but rejects the full construction in ${mode} mode when only the high byte is owned`, async () => {
    const artifacts = await buildArtifacts("place(at: $3201) let partial: byte;", mode);
    const { decision, selectedCandidateId } = wholeProgramDecision(artifacts, mode);
    expect.soft(fullSelection.test(selectedCandidateId), selectedCandidateId).toBe(false);
    expect(fullCandidateLayoutRejections(decision)).toContain(
      "Raw observation overlaps an actual original or selected object",
    );
  }, 120_000);
}
