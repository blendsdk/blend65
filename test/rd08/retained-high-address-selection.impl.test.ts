import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PAL = "c64-pal-prg-kernal-6581";

/** A fixed placed byte defeats closed selection; an unrelated typed access may still observe code. */
function source(
  before: string,
  read = "markerOut = peek($3302);",
  marker = "place(at: $3302) let marker: byte;",
): string {
  return `module Game;
struct Snapshot { rows: byte[8]; raw1: byte; raw2: byte; quality: byte; }
function sample(): Snapshot {
  return { rows: [$13, $27, $3B, $4F, $63, $77, $8B, $9F], raw1: $42, raw2: $68, quality: $AC };
}
function query(snapshot: const Snapshot, column: byte): byte {
  return snapshot.rows[column & 7];
}
place(at: $3300) let qualityOut: byte;
place(at: $3301) let queryOut: byte;
${marker}
place(at: $3303) let markerOut: byte;
place(at: $3400) let probe: byte[1];
place(at: $3500) let ordinal: word;
place(at: $3502) let probeOut: byte;
function main(): void {
  ${before}
  ${read}
  let snapshot: Snapshot = sample();
  qualityOut = snapshot.quality;
  queryOut = query(snapshot, 0);
}`;
}

it.each([
  {
    case: "unchecked read can escape to code",
    source: source("probeOut = probe[ordinal];"),
    target: PAL,
    kept: false,
  },
  {
    case: "unchecked write can reach another home",
    source: source("probe[ordinal] = 1;"),
    target: PAL,
    kept: false,
  },
  { case: "bounded typed access", source: source("probeOut = probe[0];"), target: PAL, kept: true },
  { case: "second raw read", source: source("probeOut = peek($3400);"), target: PAL, kept: false },
  {
    case: "initialized raw home",
    source: source("", undefined, "place(at: $3302) let marker: byte = 1;"),
    target: PAL,
    kept: false,
  },
  {
    case: "outside selected profile",
    source: source(""),
    target: "c64-ntsc-prg-kernal-6581",
    kept: false,
  },
])(
  "scopes optimized fallback to $case",
  async ({ source, target, kept }) => {
    await withProfileProject(source, target, async (project) => {
      const built = await buildProject({ project, optimization: "size", boundsCheck: false });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      const [decision] = profileRecords(artifacts.costs.decisions);
      if (typeof decision?.selectedCandidateId !== "string")
        throw new Error("Expected a published size selection");
      expect(decision.selectedCandidateId.endsWith(":retained-high-address")).toBe(kept);
    });
  },
  120_000,
);
