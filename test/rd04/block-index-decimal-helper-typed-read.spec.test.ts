import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";
import {
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const TARGET = "c64-pal-prg-kernal-6581";
const PAD_SIZE = 2400;
const BUFFER_SIZE = 64;

/** Keep the same typed read after the helper call in each placement case. */
function source(storeAddress: string, bufferSize = BUFFER_SIZE, padPlacement = "") {
  return `module Game;
${padPlacement}let pad: byte[${PAD_SIZE}];
let buffer: byte[${bufferSize}];
function record(block: byte): void {
  poke(${storeAddress}, bcd_sub(block, byte(0)));
}
function main(): void {
  pad[0] = 7;
  record(lo(&buffer / 64));
  poke($D020, pad[0]);
}
`;
}

function hexAddress(address: number) {
  return `$${address.toString(16).toUpperCase().padStart(4, "0")}`;
}

/** Read the memory report from the exact successful build of this source. */
async function buildMemory(program: string, label: string) {
  return withProfileProject(program, TARGET, async (project) => {
    const built = await buildProject({ project, optimization: "none" });
    if (built.kind !== "success") {
      throw new Error(`${label} build failed: ${JSON.stringify(built.diagnostics)}`);
    }
    return (await readProfileArtifacts(built)).memory;
  });
}

/** Identify the source object by its distinctive byte size in the CPU allocation report. */
function findBssInterval(memory: Record<string, unknown>, bytes: number, label: string) {
  const matches = profileRecords(memory.intervals).flatMap(
    ({ addressSpaceId, kind, start, end }) =>
      addressSpaceId === "cpu16" &&
      kind === "bss" &&
      typeof start === "number" &&
      typeof end === "number" &&
      end - start === bytes
        ? [{ start, end }]
        : [],
  );
  const [interval] = matches;
  if (matches.length !== 1 || interval === undefined) {
    throw new Error(
      `${label}: expected one ${bytes}-byte CPU BSS interval; found ${matches.length}`,
    );
  }
  return interval;
}

test("keeps the whole buffer VIC-visible when a later typed read is not proved disjoint", async () => {
  const initial = await buildMemory(source("$C000"), "initial layout");
  const pad = findBssInterval(initial, PAD_SIZE, "initial pad");
  const discoveredAddress = hexAddress(pad.start);
  const possiblyAliasing = await buildMemory(
    source(discoveredAddress),
    "discovered-address layout",
  );

  for (const [label, memory] of [
    ["initial layout", initial],
    ["discovered-address layout", possiblyAliasing],
  ] as const) {
    const { start, end } = findBssInterval(memory, BUFFER_SIZE, `${label} buffer`);
    const inBankZero = start >= 0 && end <= 0x4000;
    const outsideCharacterRom = end <= 0x1000 || start >= 0x2000;
    expect
      .soft(
        inBankZero && outsideCharacterRom,
        `${label}: buffer ${hexAddress(start)}–${hexAddress(end - 1)} must lie in bank zero outside character ROM`,
      )
      .toBe(true);
  }
});

test("builds a buffer too large for VIC placement when the later typed read is clearly disjoint", async () => {
  const program = source("$C000", 9000, "place(at: $0B00) ");
  await withProfileProject(program, TARGET, async (project) => {
    const built = await buildProject({ project, optimization: "none" });
    if (built.kind !== "success") {
      throw new Error(`disjoint control build failed: ${JSON.stringify(built.diagnostics)}`);
    }
  });
});
