import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "./profile-fixture.js";
import { expectMachineSetup } from "./startup-model.js";

const TARGET = "c64-pal-prg-kernal-6581";
const MODES = ["none", "balanced", "speed", "size"] as const;
type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

/** Observable stores keep both helpers live without observing movable compiler storage. */
function source(
  options: {
    returning?: boolean;
    observer?: boolean;
    initializer?: boolean;
    handler?: "IRQ" | "NMI";
  } = {},
): string {
  const { returning, observer, initializer, handler } = options;
  return `module Game;
${handler ? `import { set${handler} } from c64.system;` : ""}
${
  initializer
    ? `let initialized: byte = initialize();
function initialize(): byte {
  poke($0400, peek($0400) + 1);
  return $2A;
}`
    : ""
}
${handler ? "interrupt function handler(): void { poke($0406, $77); }" : ""}
function returningHelper(): void {
  poke($0401, ${initializer ? "initialized" : "$2A"});
  ${observer ? "poke($0407, peek(peekw($0408)));" : ""}
}
function terminalHelper(): void {
  while (true) {
    while (peek($D012) != 251) {}
    poke($0402, $5A);
    while (peek($D012) == 251) {}
  }
}
function main(): void {
  ${handler ? `set${handler}(&handler);` : ""}
  returningHelper();
  ${returning ? "if (peek($0403) == 0) { return; }" : ""}
  terminalHelper();
}`;
}

/** A live final constant exposes the difference between removed code and a smaller loaded image. */
function costSource(fixedEnd: boolean): string {
  return `module Game;
${fixedEnd ? "place(at: $1800) " : ""}const MARK: byte[2] = [$A5, $3C];
place(at: $C100) let result: byte;
function helper(): byte { return MARK[0]; }
function halt(): void { while (true) { asm_nop(); } }
function main(): void { result = helper(); halt(); }`;
}

/** Detach real public artifacts before the existing fixture removes its temporary project. */
async function build(text: string, optimization: (typeof MODES)[number]): Promise<Artifacts> {
  return withProfileProject(text, TARGET, async (project) => {
    const built = await buildProject({ project, target: TARGET, optimization });
    expect(built.kind, "legal source must not be refused when optional admission fails").toBe(
      "success",
    );
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    return readProfileArtifacts(built);
  });
}

/** Only CPU intervals describe the resident bytes; their ends are exclusive. */
function intervals(artifacts: Artifacts, id: string) {
  return profileRecords(artifacts.memory.intervals).filter(
    (record) => record.addressSpaceId === "cpu16" && record.id === id,
  );
}

/** Require a unique nonempty public interval before using its size or loaded bytes. */
function interval(artifacts: Artifacts, id: string) {
  const matches = intervals(artifacts, id);
  expect(matches, id).toHaveLength(1);
  const record = profileRecord(matches[0]);
  const { start, end } = record;
  if (
    typeof start !== "number" ||
    !Number.isInteger(start) ||
    start < 0 ||
    typeof end !== "number" ||
    !Number.isInteger(end) ||
    end > 0x10000 ||
    end <= start
  ) {
    throw new Error(`${id} requires a half-open CPU16 interval`);
  }
  expect(record.size).toBe(end - start);
  return { start, end, size: end - start };
}

/** Source names identify live functions without depending on generated suffix identities. */
function helperAddress(artifacts: Artifacts, name: string): number {
  const labels = [...artifacts.labels.matchAll(/^\s*(\S+)\s*=\s*\$([0-9a-f]+)/gimu)].filter(
    (match) =>
      match[1]?.startsWith(`b65_Game_${name}_`) &&
      !match[1].slice(`b65_Game_${name}_`.length).includes("_"),
  );
  expect(labels, `the live ${name} function must survive selection`).toHaveLength(1);
  const address = Number.parseInt(labels[0]?.[2] ?? "", 16);
  expect(Number.isInteger(address)).toBe(true);
  expect(
    profileRecords(artifacts.memory.intervals).some(
      (record) =>
        record.addressSpaceId === "cpu16" &&
        record.kind === "code" &&
        typeof record.start === "number" &&
        typeof record.end === "number" &&
        record.start <= address &&
        address < record.end,
    ),
  ).toBe(true);
  return address;
}

/** A selected feasible vector must account for the actual loaded PRG, excluding its header. */
function sizeDecision(artifacts: Artifacts) {
  const decisions = profileRecords(artifacts.costs.decisions).filter(
    (record) => record.id === "size.whole-program",
  );
  expect(decisions).toHaveLength(1);
  const decision = profileRecord(decisions[0]);
  const candidates = profileRecords(decision.candidates).flatMap((candidate) => {
    const feasibility = profileRecord(candidate.feasibility);
    if (feasibility.kind !== "feasible") return [];
    expect(typeof candidate.id).toBe("string");
    const vector = profileRecord(feasibility.vector);
    expect(Number.isSafeInteger(vector.programBytes)).toBe(true);
    expect(vector).toHaveProperty("resources");
    expect(vector).toHaveProperty("pathCycles");
    return [{ id: candidate.id, vector }];
  });
  expect(new Set(candidates.map((candidate) => candidate.id)).size).toBe(candidates.length);
  const selected = candidates.find((candidate) => candidate.id === decision.selectedCandidateId);
  const baseline = candidates.find((candidate) => candidate.id === decision.baselineCandidateId);
  if (!selected || !baseline) throw new Error("Selected and baseline candidates must be feasible");
  expect(selected.vector.programBytes).toBe(artifacts.prg.length - 2);
  expect(profileRecord(artifacts.costs.totals).programBytes).toBe(artifacts.prg.length - 2);
  return { candidates, selected, baseline };
}

/** One standard resource of a published cost vector. */
function resource(vector: Record<string, unknown>, id: string): number {
  const matches = profileRecords(vector.resources).filter((row) => row.id === id);
  expect(matches, id).toHaveLength(1);
  return Number(matches[0]?.value);
}

/** RAM a build occupies according to its own memory list; reservations only keep space free. */
function listedRam(artifacts: Artifacts): number {
  return profileRecords(artifacts.memory.intervals)
    .filter(({ addressSpaceId, kind }) => addressSpaceId === "cpu16" && kind !== "reservation")
    .reduce((total, { size }) => total + Number(size), 0);
}

describe("multi-helper startup restoration through public ACME builds", () => {
  it.each(MODES)(
    "%s keeps both typed helpers; only an unoptimized build keeps the unreachable restore and its save area",
    async (mode) => {
      const artifacts = await build(costSource(false), mode);
      helperAddress(artifacts, "helper");
      helperAddress(artifacts, "halt");
      interval(artifacts, "code.startup.entry");
      if (mode === "none") {
        interval(artifacts, "platform.startup-state");
        interval(artifacts, "code.startup.restore");
      } else {
        // This program never returns, so nobody reads what startup would save.
        expect(intervals(artifacts, "platform.startup-state")).toEqual([]);
        expect(intervals(artifacts, "code.startup.restore")).toEqual([]);
      }
      expect(profileRecord(artifacts.costs.totals).programBytes).toBe(artifacts.prg.length - 2);
    },
    120_000,
  );

  it.each(MODES)(
    "%s retains both called helpers and safe fallback for a raw terminal raster loop",
    async (mode) => {
      const artifacts = await build(source(), mode);
      helperAddress(artifacts, "returningHelper");
      helperAddress(artifacts, "terminalHelper");
      interval(artifacts, "code.startup.entry");
      interval(artifacts, "platform.startup-state");
      interval(artifacts, "code.startup.restore");
    },
    120_000,
  );

  it("size selects a smaller restore-free alternative while a larger full contender remains feasible", async () => {
    const text = costSource(false);
    const canonical = await build(text, "none");
    const optimized = await build(text, "size");
    interval(canonical, "code.startup.restore");
    helperAddress(optimized, "helper");
    helperAddress(optimized, "halt");
    expect(intervals(optimized, "code.startup.restore")).toEqual([]);
    expect(interval(canonical, "code.startup.entry").size).toBe(326);
    expect(interval(canonical, "platform.startup-state").size).toBe(49);
    // Without the saves nobody reads, 53 bytes are enough for the complete machine setup.
    const entry = interval(optimized, "code.startup.entry");
    expect(entry.size).toBeLessThanOrEqual(53);
    expectMachineSetup(optimized.prg, entry.start, entry.end);
    expect(intervals(optimized, "platform.startup-state")).toEqual([]);
    expect(optimized.prg.length).toBeLessThan(canonical.prg.length);
    const { candidates, selected } = sizeDecision(optimized);
    const incumbents = candidates.filter((candidate) => candidate.id !== selected.id);
    expect(
      incumbents.some(
        (candidate) =>
          typeof candidate.vector.programBytes === "number" &&
          typeof selected.vector.programBytes === "number" &&
          candidate.vector.programBytes > selected.vector.programBytes,
      ),
    ).toBe(true);
  }, 120_000);

  it("size selects the build without unread saves for its RAM when live fixed final data hides the removed code in fill", async () => {
    const artifacts = await build(costSource(true), "size");
    expect(intervals(artifacts, "code.startup.restore")).toEqual([]);
    expect(intervals(artifacts, "platform.startup-state")).toEqual([]);
    helperAddress(artifacts, "helper");
    helperAddress(artifacts, "halt");
    const loadedEnd = artifacts.prg.readUInt16LE(0) + artifacts.prg.length - 2;
    expect(loadedEnd).toBe(0x1802);
    expect([...artifacts.prg.subarray(-2)]).toEqual([0xa5, 0x3c]);
    const { candidates, selected } = sizeDecision(artifacts);
    expect(
      candidates.length,
      "both retained contenders and the new attempt must be feasible",
    ).toBeGreaterThanOrEqual(3);

    // The unoptimized build keeps the saves. It is one of the contenders and can be read itself.
    const saving = await build(costSource(true), "none");
    interval(saving, "code.startup.restore");
    const saveArea = interval(saving, "platform.startup-state").size;
    expect(saveArea).toBe(49);
    const reference = candidates.find(({ id }) => String(id).endsWith(":none"));
    if (reference === undefined) throw new Error("The unoptimized build must be a contender");
    expect(resource(reference.vector, "residentRam")).toBe(listedRam(saving));
    expect(resource(selected.vector, "residentRam")).toBe(listedRam(artifacts));

    // Files are equal, then zero page is equal, and only then does RAM decide.
    expect(selected.vector.programBytes).toBe(reference.vector.programBytes);
    expect(saving.prg).toHaveLength(artifacts.prg.length);
    expect(resource(selected.vector, "zeroPage")).toBe(resource(reference.vector, "zeroPage"));
    expect(
      resource(reference.vector, "residentRam") - resource(selected.vector, "residentRam"),
    ).toBe(saveArea);
  }, 120_000);

  it.each(MODES)(
    "%s keeps a startup-only initializer and the safe fallback instead of pruning its effects",
    async (mode) => {
      const artifacts = await build(source({ initializer: true }), mode);
      helperAddress(artifacts, "initialize");
      helperAddress(artifacts, "returningHelper");
      helperAddress(artifacts, "terminalHelper");
      interval(artifacts, "code.startup.entry");
      interval(artifacts, "platform.startup-state");
      interval(artifacts, "code.startup.restore");
    },
    120_000,
  );

  describe.each([
    { name: "a reachable conditional main return", options: { returning: true } },
    { name: "a runtime raw-address observer", options: { observer: true } },
    { name: "an installed IRQ entry", options: { handler: "IRQ" as const } },
    { name: "an installed NMI entry", options: { handler: "NMI" as const } },
  ])("$name", ({ options }) => {
    it.each(MODES)(
      "%s accepts the source and retains the safe restoration path",
      async (mode) => {
        const artifacts = await build(source(options), mode);
        interval(artifacts, "code.startup.restore");
        interval(artifacts, "code.startup.entry");
        helperAddress(artifacts, "returningHelper");
        helperAddress(artifacts, "terminalHelper");
      },
      120_000,
    );
  });
});
