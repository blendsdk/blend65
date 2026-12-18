import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileFingerprintInputs,
  profileGenerationCapture,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import {
  applyGenerationObservation,
  journeyArtifactInputs,
  journeyComponents,
  journeyRuntimeInputs,
} from "./vice-fingerprint-inputs.js";
import { fingerprintInput } from "./vice-fingerprint-dependencies.js";
import { fingerprint } from "./vice-fingerprint-store.mjs";
import { newJourneyRecord } from "./vice-fingerprint-session.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const SOURCE = "module Game; function main(): void { poke($C000, 7); }";

/** Prepare identical source in independently allocated project/generation directories. */
async function prepare() {
  return withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: "none" });
    if (built.kind !== "success") throw new Error("Expected a complete preparation");
    const artifacts = await readProfileArtifacts(built);
    const bytes = profileFingerprintInputs(artifacts);
    const capture = profileGenerationCapture(artifacts.build);
    if (!bytes || !capture) throw new Error("Expected captured artifact bytes");
    return { artifacts, bytes, capture, directory: built.generation.directory };
  });
}

/** Same admitted contents installed in a different directory are the same machine input. */
function runtime(directory: string) {
  return journeyRuntimeInputs(
    {
      executable: `${directory}/bin/x64sc`,
      executableSha256: "a".repeat(64),
      roms: ["kernal", "basic", "chargen"].map((name) => ({
        name,
        path: `${directory}/rom/${name}`,
        bytes: 8192,
        sha256: fingerprint(name),
      })),
    },
    PROFILE,
    [false, false],
  );
}

it("should fingerprint two independent preparations of the same journey identically", async () => {
  const first = await prepare();
  const second = await prepare();
  expect(first.directory).not.toBe(second.directory);
  expect(first.capture.value.generationId).not.toBe(second.capture.value.generationId);
  // This is the exact differing producer field; every other manifest field and
  // every other raw artifact stays equal before normalization.
  const { generationId: firstId, ...firstMetadata } = first.capture.value;
  const { generationId: secondId, ...secondMetadata } = second.capture.value;
  expect(firstId).not.toBe(secondId);
  expect(firstMetadata).toEqual(secondMetadata);
  const raw = (value: Awaited<ReturnType<typeof prepare>>) =>
    value.bytes
      .filter((entry) => entry.name !== ".build.json")
      .map(({ name, bytes }) => fingerprintInput(name, bytes));
  expect(raw(first)).toEqual(raw(second));
  const a = journeyArtifactInputs(first.artifacts);
  const b = journeyArtifactInputs(second.artifacts);
  expect(a).toEqual(b);
  const monitor = fingerprint([
    ["setExecuteCheckpoint", [0x1234]],
    ["writeMemory", [0xc000, [7]]],
  ]);
  const partsA = journeyComponents(
    { journey: "same-test:1", ...a },
    runtime("/install/one"),
    monitor,
  );
  const partsB = journeyComponents(
    { journey: "same-test:1", ...b },
    runtime("/install/two"),
    monitor,
  );
  expect(partsA).toEqual(partsB);
  expect(fingerprint(partsA)).toBe(fingerprint(partsB));
  expect(first.capture.observed()).toBe(false);
  expect(second.capture.observed()).toBe(false);
}, 60_000);

it("should preserve every other manifest field and byte while normalizing only its publication token", async () => {
  const prepared = await prepare();
  const manifest = prepared.bytes.find((entry) => entry.name === ".build.json");
  if (!manifest) throw new Error("Missing captured manifest");
  const original = manifest.bytes;
  const before = fingerprint(journeyArtifactInputs(prepared.artifacts));
  // Even semantically irrelevant whitespace remains part of the consumed bytes.
  manifest.bytes = Buffer.concat([Buffer.from(" "), original]);
  expect(fingerprint(journeyArtifactInputs(prepared.artifacts))).not.toBe(before);
  manifest.bytes = Buffer.from(JSON.stringify({ ...prepared.capture.value, extraInput: 7 }));
  expect(fingerprint(journeyArtifactInputs(prepared.artifacts))).not.toBe(before);
  // An ambiguous duplicate cannot be silently discarded by JSON parsing.
  manifest.bytes = Buffer.from(
    `{"generationId":"first",${original.toString("utf8").trim().slice(1)}`,
  );
  expect(() => journeyArtifactInputs(prepared.artifacts)).toThrow("Ambiguous");
}, 60_000);

it("should detect genuine observations of the publication identity without changing its value", async () => {
  const prepared = await prepare();
  journeyArtifactInputs(prepared.artifacts);
  expect(prepared.capture.observed()).toBe(false);
  expect(prepared.artifacts.build.generationId).toBe(prepared.capture.value.generationId);
  expect(prepared.capture.observed()).toBe(true);
  const record = newJourneyRecord("observes identity");
  record.eligibility = "eligible";
  record.reason = "";
  record.fingerprint = fingerprint("before observation");
  applyGenerationObservation(record, prepared.capture);
  expect(record.eligibility).toBe("ineligible");
  expect(record.reason).toBe("publication generation identity is observed");
  expect(record.fingerprint).toBeNull();
  expect(record.components.observedGenerationId).toBe(
    fingerprint(prepared.capture.value.generationId),
  );
}, 60_000);

it("should retain runtime content, profile and joystick changes despite installation-path normalization", () => {
  const same = runtime("/install/one");
  expect(same).toEqual(runtime("/install/two"));
  const changed = structuredClone(same);
  changed.identity.executableSha256 = "b".repeat(64);
  expect(fingerprint(changed)).not.toBe(fingerprint(same));
  const romChanged = structuredClone(same);
  romChanged.identity.roms[0]!.sha256 = "c".repeat(64);
  expect(fingerprint(romChanged)).not.toBe(fingerprint(same));
  expect(same.arguments).toContain("rom:kernal");
  expect(same.arguments).not.toContain("/install/one/rom/kernal");
});
