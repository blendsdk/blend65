import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { compilerArtifactSnapshot, createCompilerCapture } from "./vice-gate-compiler-capture.js";
import { normalizePublicationManifest } from "./vice-publication-identity.mjs";
import {
  profileFingerprintInputs,
  profileGenerationCapture,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

/** Two real independent publications, without launching an emulator. */
async function prepare(source = "module Game; function main(): void { poke($C000, 7); }") {
  const capture = createCompilerCapture();
  const compiler = capture.wrap("@blend65/compiler", { buildProject });
  return withProfileProject(source, "c64-pal-prg-kernal-8580", async (project) => {
    const built = await compiler.buildProject({ project, optimization: "none" });
    if (built.kind !== "success") throw new Error("Expected complete build");
    const artifacts = await readProfileArtifacts(built);
    const publication = profileGenerationCapture(artifacts.build);
    const files = profileFingerprintInputs(artifacts);
    if (!publication || !files) throw new Error("Expected complete artifact capture");
    const result = { ...artifacts, build: publication.value };
    capture.artifacts(built, result, files);
    await capture.flush();
    return { built, result, files, evidence: capture.snapshot() };
  });
}

it("should give independent builds identical normalized keys while retaining different raw keys", async () => {
  const first = await prepare();
  const second = await prepare();
  expect(first.built.generation.directory).not.toBe(second.built.generation.directory);
  expect(first.evidence.complete).toBe(true);
  expect(first.evidence.digest).not.toBe(second.evidence.digest);
  expect(first.evidence.normalizedDigest).toMatch(/^[a-f0-9]{64}$/u);
  expect(first.evidence.normalizedDigest).toBe(second.evidence.normalizedDigest);
});

it("should retain every semantic result and artifact difference", async () => {
  const first = await prepare();
  /** Re-capture the same result with exactly one deliberate input difference. */
  function key(change: string) {
    const capture = createCompilerCapture();
    const result = structuredClone(first.result);
    result.prg = Buffer.alloc(first.result.prg.length);
    result.prg.set(first.result.prg);
    const built = {
      ...structuredClone(first.built),
      generation: {
        ...structuredClone(first.built.generation),
        buildJsonSha256:
          change === "manifest-hash" ? "0".repeat(64) : first.built.generation.buildJsonSha256,
      },
      measurements: {
        ...structuredClone(first.built.measurements),
        durationMilliseconds:
          change === "duration" ? 17 : first.built.measurements.durationMilliseconds,
        peakRssBytes: change === "rss" ? 99 : first.built.measurements.peakRssBytes,
      },
      diagnostics: change === "diagnostics" ? [{ changedDiagnostic: 1 }] : first.built.diagnostics,
    };
    if (change === "bytes") result.prg[2] ^= 1;
    if (change === "cycles") result.costs.extraCycles = 1;
    if (change === "debug") result.debug.extraRecord = { address: 7 };
    if (change === "timestamp") result.build.extraTimestamp = 42;
    if (change === "path") result.debug.extraPath = "/different/semantic/path";
    const files = first.files.map((entry) => {
      if (change !== "sidecar" || entry.name !== ".debug.json") return entry;
      const bytes = Buffer.alloc(entry.bytes.length + 1);
      bytes[0] = 32;
      bytes.set(entry.bytes, 1);
      return { ...entry, bytes };
    });
    capture.wrap("@blend65/compiler", { buildProject: () => built }).buildProject();
    capture.artifacts(built, result, files);
    return capture.snapshot().normalizedDigest;
  }
  const baseline = key("none");
  expect(baseline).toMatch(/^[a-f0-9]{64}$/u);
  expect(key("duration")).toBe(baseline);
  expect(key("rss")).toBe(baseline);
  expect(key("manifest-hash")).toBeNull();
  for (const change of [
    "bytes",
    "cycles",
    "diagnostics",
    "debug",
    "timestamp",
    "path",
    "sidecar",
  ]) {
    const changed = key(change);
    expect(changed, change).toMatch(/^[a-f0-9]{64}$/u);
    expect(changed, change).not.toBe(baseline);
  }
  expect(
    (await prepare("module Game; function main(): void { poke($C000, 8); }")).evidence
      .normalizedDigest,
  ).not.toBe(first.evidence.normalizedDigest);
});

it("should replace only the one top-level token and reject ambiguous or lossy manifest bytes", () => {
  const text = '{ "generationId" : "fresh", "nested": {"generationId":"semantic"}, "time":17 }\n';
  const first = normalizePublicationManifest(Buffer.from(text));
  const second = normalizePublicationManifest(Buffer.from(text.replace('"fresh"', '"another"')));
  expect(first.normalized.equals(second.normalized)).toBe(true);
  expect(first.normalized.toString()).toBe(text.replace('"fresh"', JSON.stringify(first.identity)));
  expect(() =>
    normalizePublicationManifest(Buffer.from('{"generationId":"one","generationId":"two"}')),
  ).toThrow("Ambiguous");
  expect(() =>
    normalizePublicationManifest(
      Buffer.concat([
        Buffer.from('{"generationId":"fresh","semantic":"'),
        Buffer.from([0xff]),
        Buffer.from('"}'),
      ]),
    ),
  ).toThrow("Non-UTF-8");
});

it("should never inspect accessor or proxy artifact snapshots", () => {
  let observed = 0;
  const entry = {
    name: "program.prg",
    get bytes(): Buffer {
      observed++;
      throw new Error("Unexpected read");
    },
  };
  expect(() => compilerArtifactSnapshot({}, [entry])).toThrow("Opaque");
  const proxy = new Proxy(entry, {
    ownKeys() {
      observed++;
      throw new Error("Unexpected reflection");
    },
  });
  expect(() => compilerArtifactSnapshot({}, [proxy])).toThrow("Opaque");
  expect(observed).toBe(0);
});
