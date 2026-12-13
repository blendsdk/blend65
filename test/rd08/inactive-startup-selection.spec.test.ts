import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { buildProfileSource, profileRecords } from "../rd05/profile-fixture.js";

const source = `module Game;
let seed: byte = 3;
let rows: byte[8];
let out: byte[16];
function row(table: const byte[8], column: word): byte { return table[column & 7]; }
function main(): void {
  for (let i: word = 0; i < 16; i += 1) { out[i] = row(rows, word(seed) + i); }
}
`;

it("ranks inactive compact startup once without tying on unknown timing", async () => {
  const { costs, prg } = await buildProfileSource(source, "c64-pal-prg-kernal-6581", "size");
  const decisions = profileRecords(costs["decisions"]).filter(
    (row) => row["id"] === "size.whole-program",
  );
  expect(decisions).toHaveLength(1);
  const decision = decisions[0]!;
  const candidates = profileRecords(decision["candidates"]);

  // With no startup loop to emit, the looped form is neither a rival nor a rejected build.
  const variants = (suffix: string) =>
    candidates.filter((row) => {
      const id = row["id"];
      return typeof id === "string" && id.endsWith(`:closed:original:${suffix}`);
    });
  expect(variants("compact-looped")).toEqual([]);
  expect(variants("full")).toMatchObject([
    { feasibility: { kind: "feasible", vector: { programBytes: 727 } } },
  ]);
  const compact = variants("compact-unrolled");
  expect(compact).toMatchObject([
    {
      feasibility: {
        kind: "feasible",
        vector: {
          programBytes: 189,
          pathCycles: [{ cycles: { kind: "unknown" } }],
          resources: expect.arrayContaining([
            expect.objectContaining({ id: "zeroPage", value: 0 }),
            expect.objectContaining({ id: "residentRam", value: 226 }),
            expect.objectContaining({ id: "hardwareStack", value: 3 }),
            expect.objectContaining({ id: "scratch", value: 0 }),
          ]),
        },
      },
    },
  ]);
  expect(decision).toMatchObject({
    selectedCandidateId: compact[0]!["id"],
    tieBreak: { kind: "none" },
    incomparableComponents: [],
  });
  expect(createHash("sha256").update(prg).digest("hex")).toBe(
    "6982671aafcd12e297c2129b2e22806742cdb0a78671960b4e5275ef80a224b3",
  );
});
