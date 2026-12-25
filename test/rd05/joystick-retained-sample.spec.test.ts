import { describe, expect, test } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "./profile-fixture.js";

const COOPERATIVE_PROFILES = [
  "c64-pal-prg-kernal-6581",
  "c64-pal-prg-kernal-8580",
  "c64-ntsc-prg-kernal-6581",
  "c64-ntsc-prg-kernal-8580",
] as const;

const JOYSTICKS = [
  { read: "readJoystick1", register: 0xdc01 },
  { read: "readJoystick2", register: 0xdc00 },
] as const;

const RETAINED_SAMPLE_CASES = COOPERATIVE_PROFILES.flatMap((target) =>
  JOYSTICKS.map((joystick) => ({ target, ...joystick })),
);

const RESTORE_LABEL = "b65_startup_block_1_737461727475702e726573746f7265";

type JoystickRead = (typeof JOYSTICKS)[number]["read"];
type ProfileArtifacts = Awaited<ReturnType<typeof buildProfileSource>>;

/** Reading the display register at module scope selects display-dependent startup. */
function gameSource(read: JoystickRead, readAgain = false): string {
  return [
    "module Game;",
    `import { ${read} } from c64.input;`,
    "let displayProbe: byte = peek($D020);",
    "function main(): void {",
    `    let sample: byte = ${read}();`,
    "    poke($0400, sample);",
    ...(readAgain ? [`    let nextSample: byte = ${read}();`] : []),
    `    poke($0401, ${readAgain ? "nextSample" : "sample"});`,
    "}",
  ].join("\n");
}

/** Slice the complete main extent from the PRG, including any bytes between source ranges. */
function assembledMain({ debug, prg }: ProfileArtifacts): Buffer {
  const functions = profileRecords(debug.functions).filter(
    ({ qualifiedName }) =>
      typeof qualifiedName === "string" && qualifiedName.endsWith("::Game.main"),
  );
  expect(functions, "the debug table must identify exactly one Game.main").toHaveLength(1);
  const indexes = functions[0]?.rangeIndexes;
  const ranges = debug.ranges;
  if (!Array.isArray(indexes) || indexes.length === 0 || !Array.isArray(ranges)) {
    throw new Error("Missing debug ranges for Game.main");
  }
  const loadAddress = prg.readUInt16LE(0);
  const payloadEnd = loadAddress + prg.length - 2;
  const extents = indexes.map((index: unknown) => {
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
      throw new Error("Invalid debug range index for Game.main");
    }
    // Index the original table so the range indexes are not shifted by filtering.
    const { start, end } = profileRecord(profileRecord(ranges[index]).machine);
    if (
      typeof start !== "number" ||
      typeof end !== "number" ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < loadAddress ||
      end > payloadEnd ||
      start >= end
    ) {
      throw new Error("A debug range for Game.main does not identify loaded PRG bytes");
    }
    return { start, end };
  });
  const start = Math.min(...extents.map((range) => range.start));
  const end = Math.max(...extents.map((range) => range.end));
  return prg.subarray(2 + start - loadAddress, 2 + end - loadAddress);
}

/** Resolve the assembled restoration entry rather than pinning its layout-dependent address. */
function restorationAddress(labels: string): number {
  const entry = new RegExp(
    `^[\\t ]*${RESTORE_LABEL}[\\t ]*=[\\t ]*\\$([0-9a-f]{1,4})(?=\\s|$)`,
    "imu",
  ).exec(labels);
  if (entry?.[1] === undefined) throw new Error("Missing assembled startup restoration label");
  return Number.parseInt(entry[1], 16);
}

/** The two-read control constrains device effects, not registers or intermediate storage. */
function controlEffects(bytes: Buffer): Array<readonly ["read" | "write", number]> {
  const absoluteLoads = [0xad, 0xae, 0xac]; // LDA, LDX, LDY
  const absoluteStores = [0x8d, 0x8e, 0x8c]; // STA, STX, STY
  const twoByteLoadsAndStores = [0xa5, 0xa6, 0xa4, 0x85, 0x86, 0x84, 0xa9, 0xa2, 0xa0];
  const singleByteInstructions = [0xaa, 0xa8, 0x8a, 0x98, 0x48, 0x68, 0xea];
  const effects: Array<readonly ["read" | "write", number]> = [];
  // Walk instruction boundaries so an operand cannot masquerade as an I/O opcode.
  for (let offset = 0; offset < bytes.length; ) {
    const opcode = bytes.readUInt8(offset);
    const isLoad = absoluteLoads.includes(opcode);
    const isStore = absoluteStores.includes(opcode);
    if (isLoad || isStore) {
      const address = bytes.readUInt16LE(offset + 1);
      if (isLoad && address >= 0xdc00 && address <= 0xdcff) {
        effects.push(["read", address]);
      }
      if (isStore && (address === 0x0400 || address === 0x0401)) {
        effects.push(["write", address]);
      }
      offset += 3;
    } else if (twoByteLoadsAndStores.includes(opcode) && offset + 2 <= bytes.length) {
      offset += 2;
    } else if (singleByteInstructions.includes(opcode)) {
      offset += 1;
    } else if (
      (opcode === 0x4c && offset + 3 === bytes.length) ||
      (opcode === 0x60 && offset + 1 === bytes.length)
    ) {
      break;
    } else {
      throw new Error(
        `Cannot trace control instruction $${opcode.toString(16)} at main +${offset}`,
      );
    }
  }
  return effects;
}

describe("C64 retained joystick sample in size mode", () => {
  test.each(RETAINED_SAMPLE_CASES)(
    "$target $read uses one read and two stores, then runs into the restoration",
    async ({ target, read, register }) => {
      const artifacts = await buildProfileSource(gameSource(read), target, "size");
      const restore = restorationAddress(artifacts.labels);
      // These three absolute instructions total 9 bytes and 12 nominal cycles.
      const expertBytes = [
        [0xad, register & 0xff, register >>> 8], // LDA the selected CIA1 port
        [0x8d, 0x00, 0x04], // STA $0400
        [0x8d, 0x01, 0x04], // STA $0401
      ].flat();
      const main = assembledMain(artifacts);
      expect([...main]).toEqual(expertBytes);
      // Startup restoration starts at the next address, so main needs no jump to reach it.
      const { prg } = artifacts;
      const mainStart = prg.readUInt16LE(0) + main.byteOffset - prg.byteOffset - 2;
      expect(restore).toBe(mainStart + main.length);
    },
  );

  test("a second call reads the same volatile port again after the first store", async () => {
    const { read, register } = JOYSTICKS[0];
    const artifacts = await buildProfileSource(
      gameSource(read, true),
      COOPERATIVE_PROFILES[0],
      "size",
    );
    expect(controlEffects(assembledMain(artifacts))).toEqual([
      ["read", register],
      ["write", 0x0400],
      ["read", register],
      ["write", 0x0401],
    ]);
  });
});
