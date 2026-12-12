import { readFile, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  withProfileProject,
  readProfileArtifacts,
  profileRecords,
  profileRecord,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";

/** Exercise aggregate-return stack pressure, with optional fixed placement and counted work. */
function aggregateChainSource(placed: boolean, counted = false): string {
  const functions = Array.from({ length: 72 }, (_, index) =>
    index === 0
      ? "function f0(): Pair { return { a: 7, b: 9 }; }"
      : `function f${index}(): Pair { return f${index - 1}(); }`,
  );
  return [
    "module Game;",
    "struct Pair { a: byte; b: byte; }",
    `${placed ? "place(at: $3200) " : ""}let item: Pair = { a: 0, b: 0 };`,
    ...(counted ? ["let rows: byte[8] = [;0];"] : []),
    ...functions,
    "function main(): void {",
    ...(counted ? ["  for (let i: word = 0; i < 8; i += 1) { rows[i] = 7; }"] : []),
    "  item = f71();",
    "}",
  ].join("\n");
}

/** Check loaded bytes and hardware-stack demand without depending on resource order. */
function expectResources(
  vector: Record<string, unknown>,
  programBytes: number,
  hardwareStack: number,
): void {
  expect(vector.programBytes).toBe(programBytes);
  const resources = profileRecords(vector.resources);
  const stack = resources.filter(({ id }) => id === "hardwareStack");
  expect(stack).toHaveLength(1);
  expect(stack[0]?.value).toBe(hardwareStack);
}

it("reports an unresolved bytes/stack tradeoff without replacing a published size build", async () => {
  await withProfileProject(aggregateChainSource(false), PROFILE, async (project, root) => {
    const none = await buildProject({ project, optimization: "none" });
    expect(none.kind).toBe("failure");

    const size = await buildProject({ project, optimization: "size" });
    if (size.kind !== "success") throw new Error("The feasible size build must publish");
    const artifacts = await readProfileArtifacts(size);
    expect(artifacts.prg.length).toBe(101);
    expectResources(profileRecord(artifacts.costs.totals), 99, 145);

    const currentPath = join(root, "out", "current.json");
    const generationsDirectory = dirname(size.generation.directory);
    const current = await readFile(currentPath);
    const generations = (await readdir(generationsDirectory)).sort();

    const balanced = await buildProject({ project, optimization: "balanced" });
    expect(balanced.kind).toBe("failure");
    if (balanced.kind !== "failure") throw new Error("An unresolved tradeoff must not publish");
    const messages = balanced.diagnostics.map(({ message }) => message).join("\n");
    expect(messages, "identify the loaded-byte conflict").toMatch(/\b(?:bytes|B)\b/i);
    expect(messages, "identify the hardware-stack conflict").toMatch(/hardware[\s-]*stack/i);
    expect(messages, "recommend explicit speed mode").toMatch(/\bspeed\b/);
    expect(messages, "recommend explicit size mode").toMatch(/\bsize\b/);
    expect(await readFile(currentPath)).toEqual(current);
    expect((await readdir(generationsDirectory)).sort()).toEqual(generations);
  });
}, 180_000);

it("publishes the sole feasible balanced recipe with a rejected, vector-free direct baseline", async () => {
  await withProfileProject(aggregateChainSource(true), PROFILE, async (project, root) => {
    const none = await buildProject({ project, optimization: "none" });
    expect(none.kind).toBe("failure");

    const balanced = await buildProject({ project, optimization: "balanced" });
    if (balanced.kind !== "success") throw new Error("The universal feasible winner must publish");
    const artifacts = await readProfileArtifacts(balanced);
    expect(artifacts.prg.length).toBe(637);
    const totals = profileRecord(artifacts.costs.totals);
    expectResources(totals, 635, 144);

    const decisions = profileRecords(artifacts.costs.decisions).filter(
      ({ id }) => id === "balanced.whole-program",
    );
    expect(decisions).toHaveLength(1);
    const decision = profileRecord(decisions[0]);
    expect(decision.mode).toBe("balanced");
    expect(decision.baselineCandidateId).toEqual(expect.any(String));
    expect(decision.selectedCandidateId).toEqual(expect.any(String));
    expect(decision.selectedCandidateId).not.toBe(decision.baselineCandidateId);
    const candidates = profileRecords(decision.candidates);
    const baselines = candidates.filter(({ id }) => id === decision.baselineCandidateId);
    expect(baselines).toHaveLength(1);
    const baseline = profileRecord(baselines[0]?.feasibility);
    expect(baseline.kind).toBe("rejected");
    expect(baseline).not.toHaveProperty("vector");
    expect(profileRecords(baseline.reasons)).toMatchObject([
      { kind: "memory", detail: expect.stringMatching(/\S/), sourceSites: expect.any(Array) },
    ]);

    const selected = candidates.filter(({ id }) => id === decision.selectedCandidateId);
    expect(selected).toHaveLength(1);
    const feasible = profileRecord(selected[0]?.feasibility);
    expect(feasible.kind).toBe("feasible");
    expect(feasible.vector).toEqual(totals);
    const feasibleCandidates = candidates.filter(
      ({ feasibility }) => profileRecord(feasibility).kind === "feasible",
    );
    expect(feasibleCandidates.length).toBeGreaterThan(0);
    for (const candidate of feasibleCandidates) {
      expectResources(profileRecord(profileRecord(candidate.feasibility).vector), 635, 144);
    }

    const current = await readFile(join(root, "out", "current.json"));
    expect(
      current.length,
      "the winning build publishes the current generation pointer",
    ).toBeGreaterThan(0);
    expect(await readdir(dirname(balanced.generation.directory))).toContain(
      basename(balanced.generation.directory),
    );
  });
}, 180_000);

it.each([false, true])(
  "preserves the original failure when no recipe fits (fixed placement: %s)",
  async (placed) => {
    await withProfileProject(aggregateChainSource(placed, true), PROFILE, async (project) => {
      const none = await buildProject({ project, optimization: "none" });
      if (none.kind !== "failure") throw new Error("The direct recipe must fail to allocate");
      const balanced = await buildProject({ project, optimization: "balanced" });
      expect(balanced.kind).toBe("failure");
      if (balanced.kind !== "failure") throw new Error("No feasible recipe may publish");
      expect(balanced.category).toBe(none.category);
      expect(balanced.diagnostics).toEqual(none.diagnostics);
    });
  },
  180_000,
);
