import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { BOING_BALL_DIR } from "./boing-ball-fixture.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
} from "./profile-fixture.js";
import { unoptimizedPublished } from "./selection-evidence.js";
import { expectMachineSetup } from "./startup-model.js";

const TARGET = "c64-pal-prg-kernal-6581";
const OPTIMIZED = ["size", "speed"] as const;
const NONE_PRG_SHA256 =
  "1db4778767b225b37fd9d5c6a73212d1d8921ca24f42dd7f167ea6481e04dcc1";
const STARTUP = 0x080d;

type Mode = (typeof OPTIMIZED)[number] | "none" | "balanced";

/** Build and detach the artifacts before removing the test's owned workload copy. */
async function build(mode: Mode) {
  const root = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "boing-layout-"),
  );
  try {
    await mkdir(join(root, "src"));
    await mkdir(join(root, "assets"));
    for (const path of ["blend65.json", "src/main.blend", "assets/ball.bin"])
      await copyFile(join(BOING_BALL_DIR, path), join(root, path));
    const result = await buildProject({
      project: join(root, "blend65.json"),
      target: TARGET,
      boundsChecks: false,
      optimization: mode,
    });
    if (result.kind !== "success")
      throw new Error(JSON.stringify(result.diagnostics));
    return await readProfileArtifacts(result);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Translate a CPU address into a checked slice of the PRG payload. */
function at(prg: Buffer, address: number, length: number): Buffer {
  const offset = address - prg.readUInt16LE(0) + 2;
  if (offset < 2 || offset + length > prg.length)
    throw new RangeError(
      `PRG does not cover $${address.toString(16)} for ${length} bytes`,
    );
  return prg.subarray(offset, offset + length);
}

/** Use published instruction starts so an operand byte cannot impersonate an opcode. */
function instructionStarts(
  artifacts: Awaited<ReturnType<typeof build>>,
): readonly number[] {
  const main = profileRecords(artifacts.debug.functions).find(
    ({ qualifiedName }) => qualifiedName === "src/main.blend::Main.main",
  );
  const [entry] = profileRecords(main?.entryVariants);
  const indexes = entry?.rangeIndexes;
  if (!Array.isArray(indexes)) throw new Error("Missing main's machine ranges");
  const ranges = profileRecords(artifacts.debug.ranges);
  return indexes.map((index) =>
    Number(profileRecord(ranges[index]?.machine).start),
  );
}

/** Identify the tick compare through its adjacent increment by one, with an optional reload. */
function tickCompare(prg: Buffer, starts: readonly number[], poll: number) {
  const matches = starts.flatMap((pc) => {
    if (pc <= poll) return [];
    const [load, tick, clear, add, one, store, destination] = at(prg, pc, 7);
    if (
      load !== 0xa5 ||
      clear !== 0x18 ||
      add !== 0x69 ||
      one !== 1 ||
      store !== 0x85 ||
      tick !== destination
    ) {
      return [];
    }
    const next = at(prg, pc + 7, 2);
    const compare = pc + (next[0] === 0xa5 && next[1] === tick ? 9 : 7);
    return at(prg, compare, 2).equals(Buffer.of(0xc9, 2))
      ? [{ tick, compare }]
      : [];
  });
  expect(
    matches,
    "one tick update followed by an unsigned comparison with two",
  ).toHaveLength(1);
  return matches[0]!;
}

it.each(OPTIMIZED)(
  "%s fits the code budget and branches directly on tick",
  async (mode) => {
    const artifacts = await build(mode);
    const { prg } = artifacts;
    if (unoptimizedPublished(artifacts.costs, mode)) {
      // The mode's own rule ranks the unoptimized build ahead: it ties on bytes
      // (padding before the fixed $2000 asset), uses less zero page and starts faster.
      expect(createHash("sha256").update(prg).digest("hex")).toBe(NONE_PRG_SHA256);
      return;
    }
    const entries = profileRecords(artifacts.costs.entries);
    const code = entries.filter(({ component }) => component === "code");
    const resources = profileRecords(
      profileRecord(artifacts.costs.totals).resources,
    );
    expect(code.length).toBeGreaterThan(0);
    expect
      .soft(
        code.reduce((sum, entry) => sum + Number(entry.bytes), 0),
        "code bytes",
      )
      .toBeLessThanOrEqual(677);
    expect
      .soft(Number(resources.find(({ id }) => id === "zeroPage")?.value))
      .toBeLessThanOrEqual(10);
    expect
      .soft(resources.find(({ id }) => id === "hardwareStack")?.value)
      .toBe(1);
    expect.soft(resources.find(({ id }) => id === "scratch")?.value).toBe(0);
    expect.soft(prg.length - 2).toBe(7_167);

    // Without the saves nobody reads, 53 bytes are enough for the machine setup. Both modes are
    // judged by what startup does, up to the end that the build itself publishes.
    const startup = profileRecords(artifacts.memory.intervals).filter(
      ({ id }) => id === "code.startup.entry",
    );
    expect(startup, "one startup interval").toHaveLength(1);
    expect(startup[0]?.start).toBe(STARTUP);
    const application = Number(startup[0]?.end);
    expect.soft(application - STARTUP, "startup bytes").toBeLessThanOrEqual(53);
    expectMachineSetup(prg, STARTUP, application);

    const starts = instructionStarts(artifacts);
    expect(starts).toContain(application);
    const polls = starts.filter((pc) => {
      const bytes = at(prg, pc, 7);
      return (
        bytes.subarray(0, 3).equals(Buffer.of(0xad, 0x12, 0xd0)) &&
        (bytes[3] === 0x49 || bytes[3] === 0xc9) &&
        bytes.subarray(4).equals(Buffer.of(0xfb, 0xd0, 0xf9))
      );
    });
    expect(polls, "one seven-byte poll for raster line 251").toHaveLength(1);

    const { tick, compare } = tickCompare(prg, starts, polls[0]!);
    const [opcode, displacement] = at(prg, compare + 2, 2);
    expect.soft(opcode, "BCS directly to rotation").toBe(0xb0);
    if (opcode !== 0xb0) return;
    const fallthrough = compare + 4;
    const taken =
      fallthrough + (displacement! < 128 ? displacement! : displacement! - 256);
    expect(starts).toContain(taken);
    expect(starts).toContain(fallthrough);
    expect([...at(prg, taken, 4)], "taken edge resets tick directly").toEqual([
      0xa9,
      0,
      0x85,
      tick,
    ]);
    const loadX = at(prg, fallthrough, 1)[0];
    expect(
      [0xa5, 0xad],
      "untaken edge starts coordinate setup, without a JMP",
    ).toContain(loadX);
    expect([...at(prg, fallthrough + (loadX === 0xa5 ? 2 : 3), 3)]).toEqual([
      0x18, 0x69, 24,
    ]);
  },
  120_000,
);

it("preserves the canonical bounds-off PRG", async () => {
  const { prg } = await build("none");
  expect(createHash("sha256").update(prg).digest("hex")).toBe(NONE_PRG_SHA256);
}, 120_000);

it("uses the canonical image and layout when balanced timing is unknown", async () => {
  const { prg, costs } = await build("balanced");
  expect(prg.length).toBe(7_169);
  expect(prg.length - 2).toBe(7_167);
  expect(createHash("sha256").update(prg).digest("hex")).toBe(NONE_PRG_SHA256);
  const code = profileRecords(costs.entries).filter(
    ({ component }) => component === "code",
  );
  expect(code.reduce((sum, entry) => sum + Number(entry.bytes), 0)).toBe(1_100);
  const resources = profileRecords(profileRecord(costs.totals).resources);
  expect(resources.find(({ id }) => id === "residentRam")?.value).toBe(7_229);
  expect(resources.find(({ id }) => id === "zeroPage")?.value).toBe(0);
  expect(resources.find(({ id }) => id === "hardwareStack")?.value).toBe(1);
  expect(resources.find(({ id }) => id === "scratch")?.value).toBe(0);
}, 120_000);
