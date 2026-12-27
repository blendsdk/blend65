import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { spriteSuffixCostFixture } from "../../packages/compiler/test-support/sprite-suffix-cost-fixture.js";

/** Reconcile the encoded instructions and mapped fill with each independently assembled PRG. */
async function assemble(
  root: string,
  stem: string,
  candidate: ReturnType<typeof spriteSuffixCostFixture>["ordinary"],
) {
  const asm = join(root, `${stem}.asm`);
  const prg = join(root, `${stem}.prg`);
  const report = join(root, `${stem}.report`);
  await writeFile(asm, candidate.asm);
  execFileSync("acme", ["--strict-segments", "-f", "cbm", "-o", prg, "-r", report, asm]);
  const bytes = await readFile(prg);
  const listing = await readFile(report, "utf8");
  const instructions = /^[ \t]*\d+[ \t]+[a-f0-9]{4}[ \t]+([a-f0-9]{2,6})[ \t]+[a-z][^\n]*$/gmu;
  const code = [...listing.matchAll(instructions)].reduce(
    (total, [, encoded]) => total + encoded!.length / 2,
    0,
  );
  // The BASIC stub and the immutable four-frame sheet are the only loaded data.
  expect(bytes.length).toBe(2 + 12 + code + 256 + candidate.fill);
  expect(bytes.length).toBe(candidate.programBytes + 2);
  return { bytes, code, fill: candidate.fill };
}

/**
 * Labels and instructions of a listing in order. Placement addresses are dropped, and so are the
 * source positions in label names, because the contenders' module has a different name.
 */
function instructions(asm: string): string {
  return asm
    .split("\n")
    .map((line) => line.replace(/;.*$/u, "").trim())
    .filter((line) => line !== "" && !line.startsWith("* ="))
    .map((line) => line.replace(/\bb65_Room_/gu, "b65_Game_").replace(/_(?:[0-9a-f]{2}){8,}/gu, ""))
    .join("\n");
}

/** Replace text that must occur exactly once. */
function replaceOnce(text: string, from: string, to: string): string {
  expect(text.split(from), from).toHaveLength(2);
  return text.replace(from, to);
}

it("publishes the closed winner when padding reverses the code-only ranking", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const room = await readFile(new URL("src/room.blend", example), "utf8");
  const contenders = spriteSuffixCostFixture(room);
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "sprite-suffix-cost-"));
  try {
    const ordinary = await assemble(root, "ordinary-pointers", contenders.ordinary);
    const packed = await assemble(root, "earlier-absolute", contenders.packed);
    const winner = await assemble(root, "earlier-pointers", contenders.composed);
    const comparison = await assemble(root, "earlier-comparison-tail", contenders.comparison);
    const rows = await assemble(root, "earlier-held-rows", contenders.rows);
    const guards = await assemble(root, "earlier-saved-input-guards", contenders.guards);
    const actors = await assemble(root, "direct-actor-publication", contenders.actors);
    const byteUpdates = await assemble(root, "packed-byte-unit-updates", contenders.byteUpdates());
    const frame = await assemble(root, "compact-frame-prefix", contenders.frameDelivery());
    const registers = await assemble(root, "frame-register-state", contenders.frameRegisters());
    const sheet = await assemble(root, "tight-bodies", contenders.tightBodies());
    const bodies = await assemble(root, "sheet-between-bodies", contenders.bodyPlacement());
    const callFirst = await assemble(
      root,
      "call-first-comparisons",
      contenders.callFirstPlacement(),
    );
    const heldValues = await assemble(root, "held-value-forms", contenders.heldValuePlacement());
    const publicationReads = await assemble(
      root,
      "actor-publication-reads",
      contenders.publicationReadsPlacement(),
    );
    const residents = await assemble(
      root,
      "zero-page-residents",
      contenders.zeroPageResidentsPlacement(),
    );
    const privateArguments = await assemble(
      root,
      "private-byte-arguments",
      contenders.privateByteArgumentsPlacement(),
    );
    const guardedSupport = await assemble(
      root,
      "guarded-support",
      contenders.guardedSupportPlacement(),
    );
    const residentInitializers = await assemble(
      root,
      "resident-initializers",
      contenders.residentInitializerPlacement(),
    );
    const guardedColumn = await assemble(
      root,
      "guarded-column-updates",
      contenders.guardedColumnPlacement(),
    );
    const heldTile = await assemble(
      root,
      "held-drawing-tile",
      contenders.heldDrawingTilePlacement(),
    );
    const carry = await assemble(
      root,
      "private-floor-carry",
      contenders.privateFloorCarryPlacement(),
    );
    const drawing = await assemble(
      root,
      "drawing-bias-fill",
      contenders.drawingBiasFillPlacement(),
    );
    const transitionsBuild = contenders.privateBooleanTransitionsPlacement();
    const transitions = await assemble(root, "private-boolean-transitions", transitionsBuild);
    expect(ordinary.code).toBeLessThan(packed.code);
    expect(ordinary.fill).toBeGreaterThan(packed.fill);
    expect(ordinary.bytes.length).toBeGreaterThan(packed.bytes.length);
    expect(winner.code).toBeLessThan(packed.code);
    expect(winner.fill).toBeGreaterThan(packed.fill);
    expect(winner.bytes.length).toBeLessThan(packed.bytes.length);

    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/room.blend"), room);
    const project = join(root, "blend65.json");
    await writeFile(project, await readFile(new URL("blend65.json", example)));
    const result = await buildProject({ project, optimization: "size" });
    if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
    const { directory, primaryArtifact } = result.generation;
    if (typeof primaryArtifact !== "string") throw new Error("Missing public PRG");
    const published = await readFile(join(directory, primaryArtifact));
    expect(published.length).toBeLessThan(winner.bytes.length);
    expect(published.length).toBeLessThan(comparison.bytes.length);
    expect(published.length).toBeLessThan(rows.bytes.length);
    expect(published.length).toBeLessThan(guards.bytes.length);
    expect(actors.bytes).toHaveLength(1089);
    expect(published.length).toBeLessThan(actors.bytes.length);
    expect(byteUpdates.bytes).toHaveLength(1077);
    expect(published.length).toBeLessThan(byteUpdates.bytes.length);
    expect(frame.bytes).toHaveLength(1055);
    expect(published.length).toBeLessThan(frame.bytes.length);
    expect(registers.bytes).toHaveLength(1025);
    expect(published.length).toBeLessThan(registers.bytes.length);
    expect(sheet.bytes).toHaveLength(1025);
    expect(published.length).toBeLessThan(sheet.bytes.length);
    expect(bodies.bytes).toHaveLength(995);
    expect(published.length).toBeLessThan(bodies.bytes.length);
    expect(callFirst.bytes).toHaveLength(978);
    expect(published.length).toBeLessThan(callFirst.bytes.length);
    expect(heldValues.bytes).toHaveLength(974);
    expect(published.length).toBeLessThan(heldValues.bytes.length);
    expect(publicationReads.bytes).toHaveLength(962);
    expect(published.length).toBeLessThan(publicationReads.bytes.length);
    expect(residents.bytes).toHaveLength(929);
    expect(published.length).toBeLessThan(residents.bytes.length);
    expect(privateArguments.bytes).toHaveLength(913);
    expect(published.length).toBeLessThan(privateArguments.bytes.length);
    expect(guardedSupport.bytes).toHaveLength(901);
    expect(published.length).toBeLessThan(guardedSupport.bytes.length);
    expect(residentInitializers.bytes).toHaveLength(897);
    expect(published.length).toBeLessThan(residentInitializers.bytes.length);
    expect(drawing.bytes).toHaveLength(872);
    expect(published.length).toBeLessThan(drawing.bytes.length);
    expect(transitions.bytes).toHaveLength(866);
    // The published build is that winner with one zero kept in X across the VIC setup: two bytes
    // to load it again become a one-byte transfer. Every other instruction, the order of the
    // hardware writes and the padding stay the same.
    const publishedAsm = await readFile(join(directory, ".asm"), "utf8");
    const keptZero = replaceOnce(
      replaceOnce(
        instructions(transitionsBuild.asm),
        "lda #$00\nsta $d015\nlda #$1b\n",
        "ldx #$00\nstx $d015\nlda #$1b\n",
      ),
      "sta $d018\nlda #$00\nsta $d017\n",
      "sta $d018\ntxa\nsta $d017\n",
    );
    expect(instructions(publishedAsm)).toBe(keptZero);
    const reassembled = await assemble(root, "published", {
      asm: publishedAsm,
      programBytes: transitionsBuild.programBytes - 1,
      fill: transitionsBuild.fill,
    });
    expect(published).toHaveLength(865);
    expect(published.equals(reassembled.bytes)).toBe(true);
    const costs: unknown = JSON.parse(await readFile(join(directory, ".costs.json"), "utf8"));
    const entrant = (suffix: RegExp, prg: Buffer) =>
      expect.objectContaining({
        id: expect.stringMatching(suffix),
        feasibility: expect.objectContaining({
          kind: "feasible",
          vector: expect.objectContaining({ programBytes: prg.length - 2 }),
        }),
      });
    const incumbent = /:ordered-screen-fill:two-pointers:sprite-before-suffix$/u;
    const comparisonIncumbent =
      /:ordered-screen-fill:two-pointers:comparison-tail-return:sprite-before-suffix$/u;
    const rowIncumbent = /:comparison-tail-return:held-raw-rows:sprite-before-suffix$/u;
    const guardIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:sprite-before-suffix$/u;
    const actorIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication$/u;
    const updateIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:sprite-before-suffix$/u;
    const frameIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-compact-prefix:sprite-before-suffix$/u;
    const registerIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state$/u;
    // The earlier sheet position is not offered for these bodies: it would save no padding.
    const sheetIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies$/u;
    const bodyIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:sprite-between-bodies$/u;
    const callFirstIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:sprite-between-bodies$/u;
    const heldValueIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:held-value-forms:sprite-between-bodies$/u;
    const publicationReadsIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:sprite-between-bodies$/u;
    const residentsIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:sprite-between-bodies$/u;
    const privateArgumentsIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:private-byte-arguments:sprite-between-bodies$/u;
    const guardedIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:private-byte-arguments:guarded-support:sprite-before-suffix$/u;
    const initializerIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:private-byte-arguments:guarded-support$/u;
    const columnIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
    const heldTileIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:held-drawing-tile:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
    const carryIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
    // Both function orders at this sheet position have a branch across a page. Its successors
    // are still built, and the published one has no such branch.
    const refusedFrameWin =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
    const drawingIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
    const transitionsIncumbent =
      /:comparison-tail-return:held-raw-rows:saved-input-guards:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-boolean-transitions:private-byte-arguments:guarded-support:sprite-between-bodies$/u;
    const selected = new RegExp(transitionsIncumbent.source.replace(/\$$/u, ":known-values$"), "u");
    expect(costs).toMatchObject({
      decisions: [
        {
          id: "size.whole-program",
          selectedCandidateId: expect.stringMatching(selected),
          candidates: expect.arrayContaining([
            entrant(/:ordered-screen-fill:two-pointers$/u, ordinary.bytes),
            entrant(/:ordered-screen-fill:sprite-before-suffix$/u, packed.bytes),
            entrant(incumbent, winner.bytes),
            entrant(comparisonIncumbent, comparison.bytes),
            entrant(rowIncumbent, rows.bytes),
            entrant(guardIncumbent, guards.bytes),
            entrant(actorIncumbent, actors.bytes),
            entrant(updateIncumbent, byteUpdates.bytes),
            entrant(frameIncumbent, frame.bytes),
            entrant(registerIncumbent, registers.bytes),
            entrant(sheetIncumbent, sheet.bytes),
            entrant(bodyIncumbent, bodies.bytes),
            entrant(callFirstIncumbent, callFirst.bytes),
            entrant(heldValueIncumbent, heldValues.bytes),
            entrant(publicationReadsIncumbent, publicationReads.bytes),
            entrant(residentsIncumbent, residents.bytes),
            entrant(privateArgumentsIncumbent, privateArguments.bytes),
            entrant(guardedIncumbent, guardedSupport.bytes),
            entrant(initializerIncumbent, residentInitializers.bytes),
            entrant(columnIncumbent, guardedColumn.bytes),
            entrant(heldTileIncumbent, heldTile.bytes),
            entrant(carryIncumbent, carry.bytes),
            expect.objectContaining({
              id: expect.stringMatching(refusedFrameWin),
              feasibility: expect.objectContaining({
                kind: "rejected",
                reasons: [
                  expect.objectContaining({
                    detail: "Private floor carry placement leaves a taken branch page penalty",
                  }),
                ],
              }),
            }),
            entrant(drawingIncumbent, drawing.bytes),
            entrant(transitionsIncumbent, transitions.bytes),
            entrant(selected, published),
          ]),
        },
      ],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
