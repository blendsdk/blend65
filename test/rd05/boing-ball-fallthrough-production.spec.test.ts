import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { BOING_BALL_DIR } from "./boing-ball-fixture.js";
import { profileRecord, profileRecords, readProfileArtifacts } from "./profile-fixture.js";
import { unoptimizedPublished } from "./selection-evidence.js";

const GUARDED_PRG_SHA256 = "02dcc5d489f0f4623f63b9886a12f010b63f674fbc85856623546a353ae6860a";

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
    969,
    "a3b96118502c21595d184eb465444aaefe1d9250871382672053deda76db69ca",
    false,
  );

  // The two-byte load header precedes the bytes mapped into C64 memory.
  const { prg } = artifacts;
  const loadAddress = prg.readUInt16LE(0);
  expect(loadAddress).toBe(0x0801);
  const branchOffset = 2 + (0x0a6a - loadAddress);
  expect(prg.subarray(branchOffset, branchOffset + 2).toString("hex"), "BEQ bytes").toBe("f014");
  const startup = prg.subarray(2 + (0x080d - loadAddress), 2 + (0x0980 - loadAddress));
  expect(createHash("sha256").update(startup).digest("hex"), "startup SHA-256").toBe(
    "99b54fdb94374c6a27491ab587139635a86ad8d2557b66d22504d82d1b7a2287",
  );
}, 120_000);

it.each([
  {
    optimization: "balanced",
    boundsCheck: false,
    codeBytes: 1100,
    sha256: "1db4778767b225b37fd9d5c6a73212d1d8921ca24f42dd7f167ea6481e04dcc1",
  },
  { optimization: "speed", boundsCheck: false, codeBytes: 995, sha256: GUARDED_PRG_SHA256 },
  {
    optimization: "size",
    boundsCheck: true,
    codeBytes: 990,
    sha256: "feeed71e9ee02d97b41d1ce6008920fb0f2e9b60144cb08d2434116da932352a",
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
