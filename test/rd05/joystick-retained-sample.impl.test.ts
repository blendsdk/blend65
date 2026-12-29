import { describe, expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "./profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";

/** Keep the same source local and two writes while testing different address observations. */
async function build({
  firstAddress = "$0400",
  displayProbe = "peek($D020)",
  helper = "",
  read = "readJoystick1",
  module = "c64.input",
  profile = PROFILE,
} = {}) {
  return buildProfileSource(
    `module Game;
import { ${read} } from ${module};
${helper}
let displayProbe: byte = ${displayProbe};
function main(): void {
    let sample: byte = ${read}();
    poke(${firstAddress}, sample);
    poke($0401, sample);
}`,
    profile,
    "size",
  );
}

/** Resolve the single source local and its live locations from the public debug tables. */
function sampleLocation(debug: Awaited<ReturnType<typeof build>>["debug"]) {
  const [sample, ...others] = profileRecords(debug.symbols).filter(
    ({ kind, scope }) => kind === "local" && scope === "src/game.blend::Game.main",
  );
  expect(others).toHaveLength(0);
  const indexes = sample?.locationIndexes;
  expect(indexes).toEqual([expect.any(Number)]);
  if (!Array.isArray(indexes) || typeof indexes[0] !== "number")
    throw new Error("Missing joystick local's debug location");
  return profileRecord(profileRecords(debug.locations)[indexes[0]]);
}

describe("retained joystick sample debug locations", () => {
  it("reports the sample in A at each store and nowhere else", async () => {
    const { debug, prg } = await build();
    const location = sampleLocation(debug);
    expect(location.availability).toEqual({
      kind: "available",
      pieces: [{ kind: "register", register: "A", valueOffset: 0, byteLength: 1 }],
    });
    const indexes = location.liveRangeIndexes;
    expect(indexes).toHaveLength(2);
    if (!Array.isArray(indexes)) throw new Error("Missing retained sample ranges");
    const ranges = debug.ranges;
    if (!Array.isArray(ranges)) throw new Error("Missing debug range table");
    const load = prg.readUInt16LE(0);
    const instructions = indexes.map((index: unknown) => {
      if (typeof index !== "number") throw new Error("Invalid debug range index");
      const { start, end } = profileRecord(profileRecord(ranges[index]).machine);
      if (typeof start !== "number" || typeof end !== "number")
        throw new Error("Missing instruction range");
      return [...prg.subarray(start - load + 2, end - load + 2)];
    });
    expect(instructions).toEqual([
      [0x8d, 0x00, 0x04],
      [0x8d, 0x01, 0x04],
    ]);
  });

  // Without its own proof this sample is not reported in A. A PAL program file may still keep it in a
  // register between its read and its last store; it then has no home, and the debug tables say so.
  const NO_HOME = { kind: "unavailable", reason: "notMaterialized" };

  it.each([
    ["a write inside the allocation windows", "$9000", "peek($D020)", ""],
    ["a store to an interrupt vector", "$0318", "peek($D020)", ""],
    ["another raw read inside the allocation windows", "$0400", "peek($0002)", ""],
    [
      "an initializer that writes an interrupt vector",
      "$0400",
      "init()",
      "function init(): byte { poke($0318, $47); return peek($D020); }",
    ],
    [
      "an initializer that changes the KERNAL screen-line pointer",
      "$0400",
      "init()",
      "function init(): byte { pokew($00D1, $0002); return peek($D020); }",
    ],
  ])("does not report the sample in A for %s", async (_reason, firstAddress, probe, helper) => {
    const { debug } = await build({ firstAddress, displayProbe: probe, helper });
    expect(sampleLocation(debug).availability).toEqual(NO_HOME);
  });

  it("does not report the sample in A for a different platform read", async () => {
    const { debug } = await build({
      read: "readAndClearSpriteSpriteCollisions",
      module: "c64.vic",
    });
    expect(sampleLocation(debug).availability).toEqual(NO_HOME);
  });

  it("keeps memory-backed debug information for the D64 profile", async () => {
    const { debug } = await build({ profile: "c64-pal-d64-kernal-6581" });
    expect(sampleLocation(debug).availability).toMatchObject({
      kind: "available",
      pieces: [{ kind: "memory", valueOffset: 0, byteLength: 1 }],
    });
  });
});
