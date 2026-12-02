import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";
import {
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const DISJOINT_ADDRESS = "$C000";
const CONTROL_SOURCE = `module Game;
let pad: byte[2400];
let buffer: byte[9000];

function record(block: byte): void {
  poke(${DISJOINT_ADDRESS}, bcd_sub(block, byte(0)));
}

function main(): void {
  pad[0] = 1;
  record(lo(&buffer / 64));
}
`;

/** Find the saved byte restored to the first sprite pointer, without fixing its RAM address. */
function savedSpritePointerAddress(memory: Record<string, unknown>, assembly: string): number {
  const startup = profileRecords(memory.intervals).find(
    (interval) => interval.id === "platform.startup-state",
  );
  if (
    typeof startup?.start !== "number" ||
    !Number.isInteger(startup.start) ||
    typeof startup.end !== "number" ||
    !Number.isInteger(startup.end)
  ) {
    throw new Error("Missing startup-state bounds in the public memory map");
  }

  // The return sequence loads a byte from the startup-state interval before restoring it.
  const restore = /^  lda(?:\+2)? b65_platform_startup_state_\S+ \+ \$([a-f0-9]+)\s+sta \$07f8$/im;
  const offset = restore.exec(assembly)?.[1];
  if (offset === undefined) {
    throw new Error("Missing the generated restore of the first sprite pointer");
  }

  const address = startup.start + Number.parseInt(offset, 16);
  expect(address).toBeGreaterThanOrEqual(startup.start);
  expect(address).toBeLessThanOrEqual(startup.end);
  expect(address).toBeGreaterThanOrEqual(0);
  expect(address).toBeLessThanOrEqual(0xffff);
  return address;
}

test("builds the disjoint helper but rejects a raw write to the saved sprite pointer", async () => {
  const savedAddress = await withProfileProject(CONTROL_SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project });
    if (built.kind !== "success") {
      throw new Error(`The disjoint control failed to build: ${JSON.stringify(built.diagnostics)}`);
    }
    const { memory, assembly } = await readProfileArtifacts(built);
    return savedSpritePointerAddress(memory, assembly);
  });

  const address = `$${savedAddress.toString(16).toUpperCase().padStart(4, "0")}`;
  expect(address).not.toBe(DISJOINT_ADDRESS);
  const overlap = CONTROL_SOURCE.replace(DISJOINT_ADDRESS, address);
  const storeSpan = profileSpan(overlap, `poke(${address}, bcd_sub(block, byte(0)))`);
  const literalAddress = new RegExp(`\\${address}(?![a-f0-9])`, "i");
  const savedState = /\b(?:startup[- ]state|saved(?:[- ]startup)?[- ]state|restor(?:e|ation))\b/i;

  await withProfileProject(overlap, PROFILE, async (project) => {
    const built = await buildProject({ project });
    if (built.kind !== "failure") {
      throw new Error(`The raw write to the saved sprite pointer at ${address} built successfully`);
    }
    expect(built.category).toBe("source");
    const clashes = built.diagnostics.filter(
      (diagnostic) =>
        diagnostic.code === "E10273" &&
        diagnostic.severity === "error" &&
        literalAddress.test(diagnostic.message),
    );
    expect(clashes).toContainEqual(
      expect.objectContaining({
        primarySpan: storeSpan,
        message: expect.stringMatching(savedState),
      }),
    );
  });
});
