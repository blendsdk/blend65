import { buildProject } from "@blend65/compiler";
import type { OptimizationGoal } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const OPTIMIZATIONS: readonly OptimizationGoal[] = ["none", "balanced", "speed", "size"];
const DOMAINS = ["main", "irq"] as const;
const CONTROL_ADDRESS = 0xc100;
const WORD_WRITE = "pokew($C100, 0)";
const BYTE_WRITE = "poke($C100, 0)";
const SOURCE = `module Game;
function chosen(): byte { return 37; }
function alternate(): byte { return 11; }
function dispatch(choice: byte): byte {
  let hook: fn(): byte = &chosen;
  if (choice != 0) { hook = &alternate; }
  ${WORD_WRITE};
  return hook();
}
interrupt function onIRQ(): void { poke($C111, dispatch(peek($C011))); }
function main(): void {
  poke($C110, dispatch(peek($C010)));
  c64.system.setIRQ(&onIRQ);
  asm_cli();
  asm_nop();
  asm_sei();
  asm_nop();
  c64.system.restoreIRQ();
}
`;

type Home = { start: number; end: number };
type CallableHomes = Readonly<Record<(typeof DOMAINS)[number], Home>>;

/** Read the two actual CPU homes, using the published symbol indices without reordering locations. */
function callableHomes(debug: Record<string, unknown>): CallableHomes {
  const locations = debug.locations;
  if (!Array.isArray(locations)) throw new Error("Missing debug locations");
  const symbols = profileRecords(debug.symbols).filter(
    (symbol) =>
      symbol.kind === "local" &&
      symbol.scope === "src/game.blend::Game.dispatch" &&
      symbol.type === "fn(): byte",
  );
  expect(symbols).toHaveLength(2);
  const placed = symbols.map((symbol) => {
    const { qualifiedName, locationIndexes } = symbol;
    if (typeof qualifiedName !== "string") throw new Error("Missing qualified callable name");
    if (!Array.isArray(locationIndexes) || locationIndexes.length !== 1)
      throw new Error(`Expected one location for ${qualifiedName}`);
    const index: unknown = locationIndexes[0];
    if (typeof index !== "number" || !Number.isInteger(index))
      throw new Error(`Invalid location index for ${qualifiedName}`);

    const { availability } = profileRecord(locations[index]);
    const { kind, pieces } = profileRecord(availability);
    expect(kind).toBe("available");
    if (!Array.isArray(pieces) || pieces.length !== 1)
      throw new Error(`Expected one available piece for ${qualifiedName}`);
    const piece = profileRecord(pieces[0]);
    expect(piece).toMatchObject({ byteLength: 2, kind: "memory" });
    const { addressSpaceIndex, start, end } = profileRecord(piece.machine);
    expect(addressSpaceIndex).toBe(0);
    if (typeof start !== "number" || typeof end !== "number" || !Number.isInteger(start))
      throw new Error(`Invalid CPU address range for ${qualifiedName}`);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBe(start + 2);
    expect(end).toBeLessThanOrEqual(0x10000);
    return { irq: qualifiedName.includes("@irq:"), home: { start, end } };
  });
  const main = placed.find((entry) => !entry.irq)?.home;
  const irq = placed.find((entry) => entry.irq)?.home;
  if (main === undefined || irq === undefined)
    throw new Error("Expected main and IRQ callable homes");
  expect(main.end <= irq.start || irq.end <= main.start).toBe(true);
  return { main, irq };
}

/** Build a source that must be accepted and recover the homes of its callable local. */
async function buildHomes(source: string, optimization: OptimizationGoal): Promise<CallableHomes> {
  return withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return callableHomes((await readProfileArtifacts(built)).debug);
  });
}

/** Prove the control write misses both actual homes before using it as a placement witness. */
async function disjointHomes(source: string, width: number, optimization: OptimizationGoal) {
  const homes = await buildHomes(source, optimization);
  for (const { start, end } of Object.values(homes)) {
    expect(CONTROL_ADDRESS + width <= start || end <= CONTROL_ADDRESS).toBe(true);
  }
  return homes;
}

function addressDigits(address: number): string {
  return address.toString(16).toUpperCase().padStart(4, "0");
}

function aimWrite(write: string, address: number): string {
  return write.replace("$C100", `$${addressDigits(address)}`);
}

/** Require a lost-target error at the call and a related note tied to the exact raw write. */
async function expectRejectedCall(
  source: string,
  write: string,
  address: number,
  optimization: OptimizationGoal,
) {
  await withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "failure")
      throw new Error(`Expected E10277 for ${write}, but the build succeeded`);
    const placedWrite = new RegExp(
      `${addressDigits(address)}|^A raw memory write replaces the callable bytes`,
      "i",
    );
    expect(built.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "E10277",
        severity: "error",
        primarySpan: profileSpan(source, "hook()"),
        related: expect.arrayContaining([
          expect.objectContaining({
            span: profileSpan(source, write),
            message: expect.stringMatching(placedWrite),
          }),
        ]),
      }),
    );
  });
}

describe.each(OPTIMIZATIONS)("%s optimization", (optimization) => {
  let homes: CallableHomes;
  beforeAll(async () => {
    homes = await disjointHomes(SOURCE, 2, optimization);
  });

  it.each(DOMAINS)("rejects a word write over the %s callable home", async (domain) => {
    const address = homes[domain].start;
    const write = aimWrite(WORD_WRITE, address);
    await expectRejectedCall(SOURCE.replace(WORD_WRITE, write), write, address, optimization);
  });
});

it("rejects a write to just the high byte of the IRQ callable home", async () => {
  const source = SOURCE.replace(WORD_WRITE, BYTE_WRITE);
  const { irq } = await disjointHomes(source, 1, "none");
  const address = irq.end - 1;
  const write = aimWrite(BYTE_WRITE, address);
  await expectRejectedCall(source.replace(BYTE_WRITE, write), write, address, "none");
});

it("accepts a word write over a callable that is definitely restored before the call", async () => {
  // Keep two possible call targets after the definite assignment so the restored home is observable.
  const source = SOURCE.replace(
    `${WORD_WRITE};`,
    `${WORD_WRITE};
  hook = &chosen;
  if (choice != 0) { hook = &alternate; }`,
  );
  const { irq } = await disjointHomes(source, 2, "none");
  const write = aimWrite(WORD_WRITE, irq.start);
  const rebuilt = await buildHomes(source.replace(WORD_WRITE, write), "none");
  expect(rebuilt.irq).toEqual(irq);
});
