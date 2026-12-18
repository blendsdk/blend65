import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { fingerprintFixture } from "./vice-fingerprint-test-fixture.js";
import { journeyDependencies } from "./vice-fingerprint-dependencies.js";
import { fingerprint } from "./vice-fingerprint-store.mjs";
import { selectViceFiles, updateFileState } from "./vice-gate-selection.mjs";

/** Even hypothetical complete, identical runtime evidence cannot replace review. */
async function reasons(source: string, helper?: string, reviewed = false) {
  const root = await fingerprintFixture();
  await mkdir(join(root, "test"));
  await writeFile(join(root, "test/setup-matchers.ts"), "");
  const file = join(root, "test/journey.impl.test.ts");
  await writeFile(file, source);
  if (helper) await writeFile(join(root, "test/helper.ts"), helper);
  const closure = fingerprint(journeyDependencies(root, file).inputs);
  const path = "test/journey.impl.test.ts";
  const baseline = {
    version: 2,
    file: path,
    run: "pass",
    date: "2026-12-18T00:00:00.000Z",
    mode: "execute",
    fileOutcome: "pass",
    complete: true,
    closure,
    fileKey: "e".repeat(64),
    compiler: { version: 1, complete: true, calls: [], digest: "f".repeat(64), reasons: [] },
    tests: [{ id: "one", outcome: "pass" }],
    journeys: [
      {
        id: "one",
        testId: "one",
        prelaunch: "a".repeat(64),
        runtime: "b".repeat(64),
        eligibility: "eligible",
        reason: "",
        execution: "completed",
      },
    ],
  };
  const prepared = {
    ...baseline,
    mode: "prepare",
    fileOutcome: "prepared",
    tests: [{ id: "one", outcome: "prepared" }],
    journeys: [{ ...baseline.journeys[0]!, execution: "not-run" }],
  };
  const result = selectViceFiles(
    [path],
    [prepared],
    new Map([[path, updateFileState(null, baseline)]]),
    reviewed ? new Map([[path, { reviewedClosure: closure }]]) : new Map(),
  );
  return result.selected.flatMap((entry) => entry.reasons).join("; ");
}

it.each([
  `import { checkProject } from "@blend65/compiler";
   const checked = await checkProject(project);
   await withLibraryVice(built, artifacts, profile, async () => { expect(checked).toEqual(expected); });`,
  `import { checkProject as check } from "@blend65/compiler";
   const checked = await check(project);
   await withLibraryVice(built, artifacts, profile, async () => { expect(checked).toEqual(expected); });`,
  `import * as compiler from "@blend65/compiler";
   await withLibraryVice(built, artifacts, profile, async () => { expect(await compiler.checkProject(project)).toEqual(expected); });`,
  `const compiler = await import("@blend65/compiler");
   const extra = await compiler.checkProject(project);
   await withLibraryVice(built, artifacts, profile, async () => { expect(extra).toEqual(expected); });`,
  `import { buildProject } from "@blend65/compiler";
   await withLibraryVice(built, artifacts, profile, async () => { await buildProject({ project }); });`,
  `import { buildProject as build } from "@blend65/compiler";
   const built = await build({ project });
   const extra = built.diagnostics;
   await withLibraryVice(built, artifacts, profile, async () => { expect(extra).toEqual([]); });`,
  `import { buildProject } from "@blend65/compiler";
   const alias = buildProject;
   const extra = await alias({ project });
   await withLibraryVice(built, artifacts, profile, async () => { expect(extra).toBeDefined(); });`,
  `import { buildProfileSource } from "./rd05/profile-fixture.js";
   const extra = await buildProfileSource(otherSource, profile);
   await withLibraryVice(built, artifacts, profile, async () => { expect(extra.debug).toEqual(expected); });`,
  `import * as fixture from "./rd05/profile-fixture.js";
   const extra = await fixture.analyzeProfileSource(otherSource, profile);
   await withLibraryVice(built, artifacts, profile, async () => { expect(extra).toEqual(expected); });`,
  `const read = readProfileArtifacts;
   const extra = await read(otherBuilt);
   await withLibraryVice(built, artifacts, profile, async () => { expect(extra.debug).toEqual(expected); });`,
  `import { analyzeProfileSource } from "./rd05/profile-fixture.ts";
   const extra = await analyzeProfileSource(source, profile);
   await withLibraryVice(built, artifacts, profile, async () => { expect(extra).toEqual(expected); });`,
  `import { buildProject } from "@blend65/compiler";
   const built = await buildProject({ project });
   const artifacts = await readProfileArtifacts(built);
   const other = await readProfileArtifacts(built);
   const extra = other.debug;
   await withLibraryVice(built, artifacts, profile, async () => { expect(extra).toEqual(expected); });`,
  `import { buildProject } from "@blend65/compiler";
   const built = await buildProject({ project });
   const artifacts = await readProfileArtifacts(built);
   const other = await readProfileArtifacts(built);
   await withLibraryVice(built, artifacts, profile, async () => { expect(other.debug).toEqual(expected); });`,
])(
  "should require reviewed membership regardless of compiler-result syntax: %s",
  async (source) => {
    expect(await reasons(source)).toContain("allowlist");
  },
);

it("should require reviewed membership for compiler-result helper closures", async () => {
  expect(
    await reasons(
      `import { extra } from "./helper.js";
     await withLibraryVice(built, artifacts, profile, async () => { expect(extra).toBeDefined(); });`,
      `import { checkProject } from "@blend65/compiler"; export const extra = await checkProject(project);`,
    ),
  ).toContain("allowlist");
});

it("should require reviewed membership for compiler helper re-exports", async () => {
  expect(
    await reasons(
      `import { extra } from "./helper.js";
     const checked = await extra(source, profile);
     await withLibraryVice(built, artifacts, profile, async () => { expect(checked).toEqual(expected); });`,
      `export { analyzeProfileSource as extra } from "./rd05/profile-fixture.js";`,
    ),
  ).toContain("allowlist");
});

it.each([
  `let sample;
   await withLibraryVice(built, artifacts, profile, async (monitor) => {
     sample = await monitor.readMemory(0xc000, 0xc000);
   });
   await withLibraryVice(built, artifacts, profile, async (monitor) => {
     await monitor.writeMemory(0xc000, sample);
   });`,
  `const shared = { sample: 0 };
   await withLibraryVice(built, artifacts, profile, async (m) => {
     shared.sample = (await m.readMemory(0xc000, 0xc000))[0];
   });`,
  `const samples = [];
   await withLibraryVice(built, artifacts, profile, async (m) => {
     samples.push(await m.readMemory(0xc000, 0xc000));
   });`,
  `await withLibraryVice(built, artifacts, profile, async (m) => {
     const bytes = await m.readMemory(0xc000, 0xc000);
     await m.writeMemory(0xc100, bytes);
   });`,
  `await withLibraryVice(built, artifacts, profile, async (m) => {
     await m.writeMemory(0xc100, await m.readMemory(0xc000, 0xc000));
   });`,
  `await withLibraryVice(built, artifacts, profile, async (m) => {
     const regs = await m.readCpuRegisters(); await stopAt(regs.pc);
   });`,
  `await withLibraryVice(built, artifacts, profile, inspect);
   async function inspect(m) { state.push(await m.readMemory(0xc000, 0xc000)); }`,
  `await withLibraryVice(built, artifacts, profile, async (m) => {
     const pc = await m.waitForStop(); await m.writeMemory(pc, Uint8Array.of(7));
   });`,
  `await withLibraryVice(built, artifacts, profile, async (m) => {
     await m.writeMemory(await m.waitForStop(), Uint8Array.of(7));
   });`,
  `let exported;
   const matcher = { asymmetricMatch(bytes) { exported = bytes; return true; } };
   await withLibraryVice(built, artifacts, profile, async (m) => {
     expect(await m.readMemory(0xc000, 0xc000)).toEqual(matcher);
   });
   await withLibraryVice(built, artifacts, profile, async (m) => {
     await m.writeMemory(0xc100, exported);
   });`,
])(
  "should run unlisted feedback or matcher code even with identical saved keys: %s",
  async (source) => {
    expect(await reasons(source)).toContain("allowlist");
  },
);

it("should admit an explicitly reviewed control, not infer independence from syntax", async () => {
  expect(
    await reasons(
      `
    import { buildProject } from "@blend65/compiler";
    const built = await buildProject({ project });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    await withLibraryVice(built, artifacts, profile, async (monitor, stopAt) => {
      await stopAt(0x1000);
      await monitor.writeMemory(0xc000, Uint8Array.of(7));
      expect(await monitor.readMemory(0xc000, 0xc000)).toEqual(Uint8Array.of(7));
    });
  `,
      undefined,
      true,
    ),
  ).toBe("");
});
