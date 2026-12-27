import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import {
  buildProfileSource,
  profileRecord,
  profileRecords,
  profileSpan,
} from "../rd05/profile-fixture.js";

const target = "c64-pal-prg-kernal-6581";
const room = new URL("../../examples/ledge-room/src/room.blend", import.meta.url);

/** Locations of one source local, found by its declaration in the given function. */
function locationsOf(
  debug: Awaited<ReturnType<typeof buildProfileSource>>["debug"],
  source: string,
  scope: string,
  declaration: string,
) {
  const start = profileSpan(source, declaration).start;
  const indexes = profileRecords(debug.symbols).flatMap(({ kind, scope: owner, origin }, index) =>
    kind === "local" &&
    owner === scope &&
    profileRecord(profileRecord(origin).span).startByte === start
      ? [index]
      : [],
  );
  expect(indexes, declaration).toHaveLength(1);
  return profileRecords(debug.locations).filter(({ symbolIndex }) => symbolIndex === indexes[0]);
}

it("reports locals held only in Y as unavailable and the stored support after its store", async () => {
  const source = (await readFile(room, "utf8")).replace("module Room", "module Game");
  const { costs, debug } = await buildProfileSource(source, target, "size");
  expect(profileRecords(costs.decisions)[0]?.selectedCandidateId).toMatch(
    /:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-boolean-transitions:private-byte-arguments:guarded-support:sprite-between-bodies:known-values$/u,
  );
  const unavailable = { kind: "unavailable", reason: "notMaterialized" };
  for (const [scope, declaration] of [
    ["src/game.blend::Game.main", "let remaining: byte = 4;"],
    ["src/game.blend::Game.movePlayer", "let fire: boolean = c64.input.joystickFire(sample);"],
  ] as const)
    expect(locationsOf(debug, source, scope, declaration)).toEqual([
      expect.objectContaining({ availability: unavailable }),
    ]);
  const support = locationsOf(
    debug,
    source,
    "src/game.blend::Game.movePlayer",
    "let supported: boolean = jumpSteps == 0 && feet == floorAt(playerColumn, feet);",
  );
  expect(support).toEqual([expect.objectContaining({ availability: unavailable })]);
}, 60_000);

it("keeps the counter in memory and still publishes when the loop body reads it", async () => {
  const source = (await readFile(room, "utf8"))
    .replace("module Room", "module Game")
    .replace(
      "      c64.video.waitNextFrame();\n",
      "      c64.video.waitNextFrame();\n      c64.vic.setBorderColor(remaining);\n",
    );
  const { costs, prg } = await buildProfileSource(source, target, "size");
  const [decision] = profileRecords(costs.decisions);
  expect(decision?.selectedCandidateId).not.toMatch(/:frame-register-state/u);
  expect(
    profileRecords(decision?.candidates).some(({ id }) =>
      /:frame-register-state/u.test(String(id)),
    ),
  ).toBe(false);
  expect(prg.readUInt16LE(0)).toBe(0x0801);
}, 60_000);
