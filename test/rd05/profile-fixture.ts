import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeProjectOverlay, loadProject } from "@blend65/compiler/frontend";
import type { SourceSpan } from "@blend65/compiler/frontend";
import type { BuildSuccess } from "@blend65/compiler";
import { cachedBuildProject } from "../build-cache.js";
import { observeCompilerArtifacts } from "../m1/vice-gate-compiler-capture.js";

/** Original bytes retained by object identity, so reporting adds no sidecar reads. */
const artifactInputBytes = new WeakMap<object, readonly { name: string; bytes: Buffer }[]>();

/** Detached metadata and an observation flag for the producer's per-publication identity. */
export interface ProfileGenerationCapture {
  /** Original parsed object, used by reporting without observing the publication token. */
  readonly value: Record<string, unknown>;
  /** Whether test code has read or changed the publication token. */
  readonly observed: () => boolean;
}

const generationCaptures = new WeakMap<object, ProfileGenerationCapture>();

/** Find producer metadata without making a test-visible read of its generation identity. */
export function profileGenerationCapture(build: object): ProfileGenerationCapture | undefined {
  return generationCaptures.get(build);
}

/** Preserve metadata behavior while detecting tests that actually observe its transient identity. */
function observeGeneration(value: Record<string, unknown>): Record<string, unknown> {
  let observed = false;
  const exposed = new Proxy(value, {
    get(target, property, receiver) {
      if (property === "generationId") observed = true;
      return Reflect.get(target, property, receiver);
    },
    getOwnPropertyDescriptor(target, property) {
      if (property === "generationId") observed = true;
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
    set(target, property, next, receiver) {
      if (property === "generationId") observed = true;
      return Reflect.set(target, property, next, receiver);
    },
    deleteProperty(target, property) {
      if (property === "generationId") observed = true;
      return Reflect.deleteProperty(target, property);
    },
    defineProperty(target, property, descriptor) {
      if (property === "generationId") observed = true;
      return Reflect.defineProperty(target, property, descriptor);
    },
  });
  generationCaptures.set(exposed, { value, observed: () => observed });
  return exposed;
}

/** Return the exact consumed artifact bytes, or undefined for a synthetic artifact object. */
export function profileFingerprintInputs(artifacts: object) {
  return artifactInputBytes.get(artifacts);
}

/** Analyze a real temporary project with an explicit selected target and optional profile module. */
export async function analyzeProfileSource(source: string, target: string, profileModule?: string) {
  const root = await mkdtemp(join(tmpdir(), "blend65-profile-source-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    if (profileModule !== undefined)
      await writeFile(join(root, "src/profile.blend"), profileModule);
    await writeFile(
      join(root, "blend65.json"),
      JSON.stringify({
        schemaVersion: 1,
        name: "profile-source",
        sourceRoot: "src",
        entry: "Game",
        target,
        assetPaths: [],
        outDir: "out",
        optimization: "none",
      }),
    );
    const loaded = await loadProject({ cwd: root });
    if (loaded.kind !== "success") throw new Error(JSON.stringify(loaded.diagnostics));
    return await analyzeProjectOverlay(loaded.snapshot, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Locate an exact source proof using UTF-8 byte offsets and a zero-based occurrence. */
export function profileSpan(
  source: string,
  proof: string,
  occurrence = 0,
  sourceId = "src/game.blend",
): SourceSpan {
  let index = -1;
  for (let n = 0; n <= occurrence; n += 1) index = source.indexOf(proof, index + 1);
  if (index < 0) throw new Error(`Missing source proof: ${proof}`);
  const start = Buffer.byteLength(source.slice(0, index));
  return { sourceId, start, end: start + Buffer.byteLength(proof) };
}

/** Keep a real build project alive for inspection, then remove its owned temporary tree. */
export async function withProfileProject<T>(
  source: string,
  target: string,
  inspect: (project: string, root: string) => Promise<T>,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "blend65-profile-build-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "profile-build",
        sourceRoot: "src",
        entry: "Game",
        target,
        assetPaths: [],
        outDir: "out",
        optimization: "none",
      }),
    );
    return await inspect(project, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Narrow untrusted JSON before reading a public evidence record. */
export function profileRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Expected a profile evidence record");
  return value as Record<string, unknown>;
}

/** Require an actual array of records instead of accepting missing evidence. */
export function profileRecords(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new TypeError("Expected profile evidence records");
  // VIC projections duplicate CPU addresses in a dedicated address space; the
  // profile suites inspect the CPU/resident ledger only.
  return value.map(profileRecord).filter((record) => record.addressSpaceId !== "cpu16-vic");
}

/** Read artifacts only from the exact successful generation returned by the public build. */
export async function readProfileArtifacts(built: BuildSuccess) {
  const directory = built.generation.directory;
  const inputs: { name: string; bytes: Buffer }[] = [];
  const read = async (name: string) => {
    const bytes = await readFile(join(directory, name));
    inputs.push({ name, bytes: Buffer.from(bytes) });
    return bytes;
  };
  const json = async (name: string) =>
    profileRecord(JSON.parse((await read(name)).toString("utf8")));
  const artifacts = {
    assembly: (await read(".asm")).toString("utf8"),
    labels: (await read(".labels")).toString("utf8"),
    prg: await read(built.generation.primaryArtifact),
    build: observeGeneration(await json(".build.json")),
    memory: await json(".memory.json"),
    costs: await json(".costs.json"),
    debug: await json(".debug.json"),
  };
  artifactInputBytes.set(artifacts, inputs);
  // Capture the complete backing metadata, not our observation facade. Reflecting
  // on that facade would itself look like a test observing the publication token.
  const rawBuild = profileGenerationCapture(artifacts.build)?.value;
  observeCompilerArtifacts(built, rawBuild ? { ...artifacts, build: rawBuild } : artifacts, inputs);
  return artifacts;
}

/** Build with real ACME in the requested mode, defaulting to none, and retain detached artifacts. */
export async function buildProfileSource(
  source: string,
  target: string,
  optimization: "none" | "balanced" | "speed" | "size" = "none",
) {
  return withProfileProject(source, target, async (project) => {
    const built = await cachedBuildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return readProfileArtifacts(built);
  });
}
