import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { BOING_BALL_DIR } from "./boing-ball-fixture.js";
import { profileRecord, profileRecords, readProfileArtifacts } from "./profile-fixture.js";
import { unoptimizedPublished } from "./selection-evidence.js";

const GUARDED_PRG_SHA256 = "53805095cb45b253a3e003ab321f4857ffccebdada239c3effa4dadecfabd85b";

/** Build a private fixture copy and read its artifacts before removing the temporary tree. */
async function buildBoingBall(
  optimization: "balanced" | "speed" | "size" | "none",
  boundsCheck: boolean,
) {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "blend65-boing-"));
  try {
    await mkdir(join(root, "src"));
    await mkdir(join(root, "assets"));
    for (const file of ["blend65.json", "src/main.blend", "assets/ball.bin"]) {
      await copyFile(join(BOING_BALL_DIR, file), join(root, file));
    }

    const built = await buildProject({
      project: join(root, "blend65.json"),
      target: "c64-pal-prg-kernal-6581",
      boundsCheck,
      optimization,
    });
    if (built.kind !== "success") {
      throw new Error(`Boing Ball build failed: ${JSON.stringify(built.diagnostics)}`);
    }

    return await readProfileArtifacts(built);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * When the mode's own rule publishes the unoptimized build, the output must be
 * exactly the unoptimized build of the same bounds-check setting.
 */
async function expectUnoptimizedOutput(
  artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>,
  mode: "size" | "speed",
  boundsCheck: boolean,
): Promise<boolean> {
  if (!unoptimizedPublished(artifacts.costs, mode)) return false;
  const unoptimized = await buildBoingBall("none", boundsCheck);
  expect(artifacts.prg.equals(unoptimized.prg), "unoptimized PRG bytes").toBe(true);
  expect(profileRecord(artifacts.debug.safety).boundsCheck, "reported bounds-check setting").toBe(
    boundsCheck,
  );
  return true;
}

/** Check the exact output and the explicit bounds-check setting recorded by the build. */
function expectBoingBallOutput(
  { costs, prg, debug }: Awaited<ReturnType<typeof readProfileArtifacts>>,
  expectedCodeBytes: number,
  expectedSha256: string,
  boundsCheck: boolean,
): void {
  const codeBytes = profileRecords(costs.entries)
    .filter((entry) => entry.component === "code")
    .reduce((total, entry) => total + Number(entry.bytes), 0);

  expect.soft(codeBytes, "emitted code bytes").toBe(expectedCodeBytes);
  expect
    .soft(createHash("sha256").update(prg).digest("hex"), "complete PRG SHA-256")
    .toBe(expectedSha256);
  expect(prg.length).toBe(7169);
  expect(profileRecord(debug.safety).boundsCheck, "reported bounds-check setting").toBe(
    boundsCheck,
  );
}

it("matches the independently assembled Boing Ball program in a size-optimized production build", async () => {
  const artifacts = await buildBoingBall("size", false);
  if (await expectUnoptimizedOutput(artifacts, "size", false)) return;
  // The fallthrough saves code bytes and must match the independently assembled program.
  expectBoingBallOutput(
    artifacts,
    603,
    "1c2deeff9563e3afc6ea90358f200796881487856cd5d92a6507f6c053df348c",
    false,
  );

  // The two-byte load header precedes the bytes mapped into C64 memory.
  const { prg } = artifacts;
  const loadAddress = prg.readUInt16LE(0);
  expect(loadAddress).toBe(0x0801);
  const branchOffset = 2 + (0x0914 - loadAddress);
  expect(prg.subarray(branchOffset, branchOffset + 2).toString("hex"), "BEQ bytes").toBe("f011");
  const startup = prg.subarray(2 + (0x080d - loadAddress), 2 + (0x0842 - loadAddress));
  expect(createHash("sha256").update(startup).digest("hex"), "startup SHA-256").toBe(
    "2ec76ffb0b35b137fa7ae8042d5a2c35914666dbd861d98693f92b3c0b2ab05d",
  );
}, 120_000);

it.each([
  {
    optimization: "balanced",
    boundsCheck: false,
    codeBytes: 1100,
    sha256: "1db4778767b225b37fd9d5c6a73212d1d8921ca24f42dd7f167ea6481e04dcc1",
  },
  { optimization: "speed", boundsCheck: false, codeBytes: 635, sha256: GUARDED_PRG_SHA256 },
  {
    optimization: "size",
    boundsCheck: true,
    codeBytes: 603,
    sha256: "1c2deeff9563e3afc6ea90358f200796881487856cd5d92a6507f6c053df348c",
  },
  {
    optimization: "none",
    boundsCheck: false,
    codeBytes: 1100,
    sha256: "1db4778767b225b37fd9d5c6a73212d1d8921ca24f42dd7f167ea6481e04dcc1",
  },
] as const)(
  "preserves the Boing Ball output for $optimization with boundsCheck=$boundsCheck",
  async ({ optimization, boundsCheck, codeBytes, sha256 }) => {
    const artifacts = await buildBoingBall(optimization, boundsCheck);
    if (
      (optimization === "size" || optimization === "speed") &&
      (await expectUnoptimizedOutput(artifacts, optimization, boundsCheck))
    )
      return;
    expectBoingBallOutput(artifacts, codeBytes, sha256, boundsCheck);
  },
  120_000,
);
