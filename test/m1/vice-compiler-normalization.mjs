import { isProxy } from "node:util/types";
import { fingerprint } from "./vice-fingerprint-store.mjs";
import { normalizePublicationManifest } from "./vice-publication-identity.mjs";

/** Opt-in review policy. It never grants membership or normalizes arbitrary paths/timestamps. */
export const COMPILER_NORMALIZATION_POLICY = "unobserved-publication-and-measurements-v1";

/** Inspect only ordinary data objects; never invoke a proxy or accessor. */
function data(value) {
  if (
    !value ||
    typeof value !== "object" ||
    isProxy(value) ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error("Unknown result shape");
  if (
    Reflect.ownKeys(value).some(
      (key) => typeof key !== "string" || !("value" in Object.getOwnPropertyDescriptor(value, key)),
    )
  )
    throw new Error("Opaque result property");
  return value;
}

/** Replace exact data properties, retaining all other values and property flags. */
function replace(value, fields) {
  const descriptors = Object.getOwnPropertyDescriptors(data(value));
  for (const [name, content] of Object.entries(fields)) {
    if (!descriptors[name]) throw new Error("Missing normalization field");
    descriptors[name] = { ...descriptors[name], value: content };
  }
  return Object.defineProperties(Object.create(Object.getPrototypeOf(value)), descriptors);
}

/** Only these service boundaries expose the documented service-result schema. */
export function needsPublicationProof(api, value) {
  return (
    ["@blend65/compiler.buildProject", "helper:cachedBuildProject"].includes(api) &&
    data(value).kind === "success"
  );
}

/**
 * Build a content proof from every consumed artifact byte. Only .build.json's
 * publication token changes; costs, cycles, diagnostics/debug bytes and even
 * unrelated whitespace stay significant.
 */
export function compilerArtifactProof(payload) {
  const { result, files } = data(payload);
  const artifact = data(result);
  if (
    !Array.isArray(files) ||
    files.length < 1 ||
    files.length > 128 ||
    !files.every(
      (entry) => data(entry) && typeof entry.name === "string" && entry.bytes instanceof Uint8Array,
    )
  )
    throw new Error("Incomplete artifact bytes");
  const manifests = files.filter((entry) => entry.name === ".build.json");
  if (manifests.length !== 1) throw new Error("Missing publication manifest");
  const manifest = normalizePublicationManifest(Buffer.from(manifests[0].bytes));
  if (data(artifact.build).generationId !== manifest.generationId)
    throw new Error("Publication metadata differs from bytes");
  const normalizedFiles = files.map((entry) =>
    entry.name === ".build.json" ? replace(entry, { bytes: manifest.normalized }) : entry,
  );
  const normalizedResult = replace(artifact, {
    build: replace(artifact.build, { generationId: manifest.identity }),
  });
  return {
    ...manifest,
    directoryIdentity: `publication:${fingerprint(normalizedFiles)}`,
    normalizedPayload: replace(payload, { result: normalizedResult, files: normalizedFiles }),
  };
}

/**
 * Exact approved fields:
 * - generation.directory/generationId locate a publication, not emulator data;
 *   replace them with identities of its complete normalized artifact contents.
 * - generation.buildJsonSha256 is verified against the raw manifest, then
 *   recomputed after replacing that manifest's publication token.
 * - measurements.durationMilliseconds/peakRssBytes describe the build host,
 *   not generated cycles or machine resources. They may be ignored only for
 *   files whose pinned review confirms no assertions/observations consume them.
 * - helper artifact result.build.generationId and files[.build.json].generationId
 *   use the same content identity. No other ID, path or timestamp is changed.
 *
 * This function produces a separate candidate digest. Raw evidence is retained;
 * only an allowlist entry explicitly approving this policy may select it.
 */
export function normalizeCompilerResult(api, value, proof) {
  if (api === "helper:readProfileArtifacts") return compilerArtifactProof(value).normalizedPayload;
  if (
    ![
      "@blend65/compiler.buildProject",
      "@blend65/compiler.checkProject",
      "helper:cachedBuildProject",
    ].includes(api)
  )
    return value;
  const result = data(value);
  if (result.kind !== "success") return value;
  let normalized = result;
  if (needsPublicationProof(api, result)) {
    const generation = data(result.generation);
    if (
      !proof ||
      typeof generation.directory !== "string" ||
      generation.generationId !== proof.generationId ||
      generation.buildJsonSha256 !== proof.rawSha256
    )
      throw new Error("Unproved publication");
    normalized = replace(result, {
      generation: replace(generation, {
        directory: proof.directoryIdentity,
        generationId: proof.identity,
        buildJsonSha256: proof.normalizedSha256,
      }),
    });
  }
  const measurements = data(result.measurements);
  for (const name of ["durationMilliseconds", "peakRssBytes"])
    if (
      measurements[name] !== "Unknown" &&
      !(
        typeof measurements[name] === "number" &&
        Number.isFinite(measurements[name]) &&
        measurements[name] >= 0
      )
    )
      throw new Error("Unknown measurement");
  return replace(normalized, {
    measurements: replace(measurements, {
      durationMilliseconds: "unobserved-host-duration",
      peakRssBytes: "unobserved-host-rss",
    }),
  });
}
