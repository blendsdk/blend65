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

it("reports the removed input stage as unavailable in the public debug locations", async () => {
  const source = (await readFile(room, "utf8")).replace("module Room", "module Game");
  const { costs, debug } = await buildProfileSource(source, target, "size");
  expect(profileRecords(costs.decisions)[0]?.selectedCandidateId).toMatch(
    /:frame-(?:compact-prefix:|register-state(?:$|:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-boolean-transitions:private-byte-arguments:guarded-support:sprite-between-bodies:known-values$))/u,
  );
  const stage = profileSpan(source, "let sample: byte = c64.input.readJoystick2();");
  const symbols = profileRecords(debug.symbols);
  const indexes = symbols.flatMap(({ kind, scope, origin }, index) => {
    if (kind !== "local" || scope !== "src/game.blend::Game.playFrame") return [];
    const span = profileRecord(profileRecord(origin).span);
    return span.startByte === stage.start ? [index] : [];
  });
  expect(indexes).toHaveLength(1);
  expect(
    profileRecords(debug.locations).filter(({ symbolIndex }) => symbolIndex === indexes[0]),
  ).toEqual([
    expect.objectContaining({
      availability: { kind: "unavailable", reason: "notMaterialized" },
    }),
  ]);
}, 60_000);
