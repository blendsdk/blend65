import { buildProject } from "@blend65/compiler";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const example = new URL("../../examples/ledge-room/", import.meta.url);
const incumbent =
  /:guarded-column-updates:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
const earliest =
  /:held-drawing-tile:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
const later =
  /:held-drawing-tile:later-equal-fill:private-byte-arguments:guarded-support:sprite-between-bodies$/u;

/** Build the placement chain with an optional one-line control in the copied room. */
async function placementEvidence(edit?: { from: string; to: string }): Promise<unknown> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "held-tile-placement-"));
  try {
    const project = join(root, "blend65.json");
    const input = join(root, "src/room.blend");
    await mkdir(join(root, "src"));
    await copyFile(new URL("blend65.json", example), project);
    const source = await readFile(new URL("src/room.blend", example), "utf8");
    if (edit !== undefined) expect(source).toContain(edit.from);
    await writeFile(input, edit === undefined ? source : source.replace(edit.from, edit.to));
    const result = await buildProject({ project, optimization: "size" });
    if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
    const { decisions } = JSON.parse(
      await readFile(join(result.generation.directory, ".costs.json"), "utf8"),
    );
    if (!Array.isArray(decisions)) throw new Error("Missing size placement evidence");
    return decisions.find((decision: { id: string }) => decision.id === "size.whole-program");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * The same identity, also when function placement adds its own last step. That
 * step reorders bodies and is selected only when it costs no more.
 */
function orPlaced(id: RegExp): RegExp {
  return new RegExp(id.source.replace(/\$$/u, "(?::function-order)?$"), "u");
}

/** Cost evidence measures loaded bytes; the complete PRG adds the two-byte header. */
function feasible(id: RegExp, programBytes: number) {
  return expect.objectContaining({
    id: expect.stringMatching(id),
    feasibility: expect.objectContaining({
      kind: "feasible",
      vector: expect.objectContaining({ programBytes }),
    }),
  });
}

/** Require the actual timing refusal, rather than a candidate dropped before placement. */
function pagePenaltyRefusal() {
  return expect.objectContaining({
    id: expect.stringMatching(earliest),
    feasibility: expect.objectContaining({
      kind: "rejected",
      reasons: expect.arrayContaining([
        expect.objectContaining({
          kind: "layout",
          detail: "Held tile placement leaves a taken branch page penalty",
        }),
      ]),
    }),
  });
}

it("refuses the first split for branch timing and admits exactly one later split", async () => {
  const evidence = await placementEvidence();
  expect(evidence).toMatchObject({
    selectedCandidateId: expect.stringMatching(
      /:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-boolean-transitions:private-byte-arguments:guarded-support:sprite-between-bodies$/u,
    ),
    candidates: expect.arrayContaining([
      feasible(incumbent, 1209),
      feasible(later, 1207),
      pagePenaltyRefusal(),
    ]),
  });
  // Both attempts must be visible under distinct identities, and there is no third attempt.
  expect(JSON.stringify(evidence).match(/"id":"[^"]*:held-drawing-tile:/gu)).toHaveLength(2);
}, 120_000);

it("keeps the previous placement selected when the rows write different tiles", async () => {
  const evidence = await placementEvidence({
    from: "poke(SCREEN + LEDGE * SCREEN_WIDTH + column, SOLID_TILE);",
    to: "poke(SCREEN + LEDGE * SCREEN_WIDTH + column, 161);",
  });
  expect(evidence).toMatchObject({
    selectedCandidateId: expect.stringMatching(orPlaced(incumbent)),
    candidates: expect.arrayContaining([feasible(incumbent, 1209)]),
  });
  // The published build is the incumbent's size, placed or not.
  if (
    typeof evidence !== "object" ||
    evidence === null ||
    !("selectedCandidateId" in evidence) ||
    !("candidates" in evidence) ||
    !Array.isArray(evidence.candidates)
  )
    throw new TypeError("Missing size placement decision");
  const { selectedCandidateId, candidates } = evidence;
  expect(
    candidates.find(
      (candidate: unknown) =>
        typeof candidate === "object" &&
        candidate !== null &&
        "id" in candidate &&
        candidate.id === selectedCandidateId,
    ),
  ).toEqual(feasible(orPlaced(incumbent), 1209));
  expect(JSON.stringify(evidence)).not.toContain(":held-drawing-tile:");
}, 120_000);
