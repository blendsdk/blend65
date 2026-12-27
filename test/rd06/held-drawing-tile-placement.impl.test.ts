import { buildProject } from "@blend65/compiler";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const example = new URL("../../examples/ledge-room/", import.meta.url);
const incumbent =
  /:guarded-column-updates:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
/** The incumbent once more, without loading a value again that a register already holds. */
const incumbentReused =
  /:guarded-column-updates:private-byte-arguments:guarded-support:sprite-between-bodies:known-values$/u;
const earliest =
  /:held-drawing-tile:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
const floorCarry =
  /:private-floor-carry:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
/** The same step without loading a value again: as long a file, but with less code in it. */
const floorCarryReused = new RegExp(floorCarry.source.replace(/\$$/u, ":known-values$"), "u");
const frameWin =
  /:private-floor-carry:frame-win-carry:enemy-reversal-branch:private-byte-arguments:guarded-support:sprite-between-bodies$/u;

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

/** Require the actual refusal, rather than a candidate that was dropped without a reason. */
function refused(id: RegExp, detail: string) {
  return expect.objectContaining({
    id: expect.stringMatching(id),
    feasibility: expect.objectContaining({
      kind: "rejected",
      reasons: expect.arrayContaining([expect.objectContaining({ detail })]),
    }),
  });
}
const crossesPage = refused(
  frameWin,
  "Private floor carry placement leaves a taken branch page penalty",
);

it("records a step with a branch across a page as refused and publishes a later one", async () => {
  const evidence = await placementEvidence();
  expect(evidence).toMatchObject({
    selectedCandidateId: expect.stringMatching(
      /:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-boolean-transitions:private-byte-arguments:guarded-support:sprite-between-bodies:known-values$/u,
    ),
    candidates: expect.arrayContaining([
      feasible(incumbent, 891),
      feasible(earliest, 889),
      feasible(floorCarry, 883),
      crossesPage,
    ]),
  });
  // The first split keeps every branch on its page, so no second one is tried. A build that also
  // reuses values it already holds starts from a finished split and is not another one.
  const splits = (
    JSON.stringify(evidence).match(/"id":"[^"]*:held-drawing-tile:[^"]*"/gu) ?? []
  ).filter((id) => !id.endsWith(':known-values"'));
  expect(splits).toHaveLength(1);
}, 120_000);

it("publishes the last accepted step when the ones after it are refused", async () => {
  const evidence = await placementEvidence({
    from: "poke(SCREEN + LEDGE * SCREEN_WIDTH + column, SOLID_TILE);",
    to: "poke($0700 + column, SOLID_TILE);",
  });
  expect(evidence).toMatchObject({
    selectedCandidateId: expect.stringMatching(floorCarryReused),
    candidates: expect.arrayContaining([
      feasible(floorCarry, 883),
      crossesPage,
      // It lowers the base address, and from $0700 the store would first read another page.
      refused(
        /:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:/u,
        "Carried row index changes a discarded read or effective write",
      ),
    ]),
  });
}, 120_000);

it("keeps the previous placement selected when the rows write different tiles", async () => {
  const evidence = await placementEvidence({
    from: "poke(SCREEN + LEDGE * SCREEN_WIDTH + column, SOLID_TILE);",
    to: "poke(SCREEN + LEDGE * SCREEN_WIDTH + column, 161);",
  });
  expect(evidence).toMatchObject({
    selectedCandidateId: expect.stringMatching(orPlaced(incumbentReused)),
    candidates: expect.arrayContaining([feasible(incumbent, 891)]),
  });
  // The published build is the incumbent less one repeated load of zero, placed or not.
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
  ).toEqual(feasible(orPlaced(incumbentReused), 890));
  expect(JSON.stringify(evidence)).not.toContain(":held-drawing-tile:");
}, 120_000);
