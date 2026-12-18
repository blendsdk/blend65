import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";
import { profileFingerprintInputs, profileGenerationCapture } from "../rd05/profile-fixture.js";
import type { ProfileGenerationCapture } from "../rd05/profile-fixture.js";
import { fingerprintInput } from "./vice-fingerprint-dependencies.js";
import { fingerprint } from "./vice-fingerprint-store.mjs";
import type { ViceRuntimeIdentity, ViceLaunchOptions } from "./vice-runtime.js";
import { viceLaunchArguments } from "./vice-runtime.js";
import type { JourneyRecord } from "./vice-fingerprint-session.js";
import { normalizePublicationManifest } from "./vice-publication-identity.mjs";

/**
 * Give publication metadata a content identity, preserving every other input
 * byte. A build's generationId names its containing directory, not machine data.
 * Actual test reads of that token are detected separately and make it ineligible.
 */
export function journeyArtifactInputs(artifacts: LibraryArtifacts) {
  const bytes = profileFingerprintInputs(artifacts);
  const capture = profileGenerationCapture(artifacts.build);
  if (!bytes || !capture) throw new Error("Uncaptured artifact metadata");
  const manifests = bytes.filter((entry) => entry.name === ".build.json");
  if (manifests.length !== 1) throw new Error("Uncaptured publication manifest");
  const { identity: logical, normalized } = normalizePublicationManifest(manifests[0]!.bytes);
  // Keep the live metadata object too, including deliberate in-memory mutations.
  const evidenceBuild = { ...capture.value, generationId: logical };
  return {
    artifacts: bytes
      .map(({ name, bytes: content }) =>
        fingerprintInput(name, name === ".build.json" ? normalized : content),
      )
      .sort((a, b) => a.name.localeCompare(b.name)),
    evidence: fingerprint({ ...artifacts, build: evidenceBuild }),
  };
}

/** Pin executable/ROM contents and logical roles, never installation directories or socket ports. */
export function journeyRuntimeInputs(
  identity: ViceRuntimeIdentity,
  profileId: ViceLaunchOptions["profileId"],
  joysticks: readonly [boolean, boolean],
) {
  const logical = {
    ...identity,
    executable: "executable:x64sc",
    roms: identity.roms.map((rom) => ({ ...rom, path: `rom:${rom.name}` })),
  };
  return {
    identity: logical,
    arguments: viceLaunchArguments(logical, "artifact:primary", {
      profileId,
      maximumCycles: 100_000_000,
      monitorPort: 0,
      enableJoystick1: joysticks[0],
      enableJoystick2: joysticks[1],
    }),
  };
}

/** Retain bounded component hashes for diagnosis, without storing raw inputs or environment values. */
export function journeyComponents(
  inputs: Readonly<Record<string, unknown>>,
  runtime: unknown,
  monitorInputs: string,
): Record<string, string> {
  const components: Record<string, string> = {};
  for (const [name, value] of Object.entries(inputs)) components[name] = fingerprint(value);
  if (Array.isArray(inputs.artifacts)) {
    for (const artifact of inputs.artifacts) {
      if (
        artifact &&
        typeof artifact === "object" &&
        typeof artifact.name === "string" &&
        typeof artifact.sha256 === "string"
      )
        components[`artifact:${artifact.name}`] = artifact.sha256;
    }
  }
  components.runtime = fingerprint(runtime);
  components.monitorInputs = fingerprint(monitorInputs);
  return components;
}

/** Retain a genuinely observed transient identity and explain why it cannot be reused. */
export function applyGenerationObservation(
  record: JourneyRecord,
  capture: ProfileGenerationCapture | undefined,
): void {
  if (!capture?.observed()) return;
  record.eligibility = "ineligible";
  record.reason = "publication generation identity is observed";
  record.fingerprint = null;
  record.components.observedGenerationId = fingerprint(capture.value.generationId);
}
