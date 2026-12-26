import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { serializeAcme } from "../artifacts/acme-serializer.js";
import { analyzeProject } from "../frontend/service.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { retainFixedHighAddress } from "../machine/fixed-address-retention.js";
import { machineInstruction } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFunction,
  MachineInstruction,
} from "../machine/machine-types.js";
import { deriveOptimizationFacts } from "../machine/optimization-facts.js";
import { loadProjectWithControls } from "../project/snapshot.js";
import { buildSemanticProgram } from "../semantic/lower.js";
import { closeWholeProgram } from "../semantic/whole-program.js";
import { selectTargetProfile } from "../target/profile.js";
import { resourceSourceSpans } from "./resource-diagnostics.js";
import { tryRetainedAddressFallback } from "./size-fallback-address.js";
import { closeCanonicalReference, closeCanonicalStorage } from "./size-selection.js";
import type { CheckedSourceInput } from "./size-selection.js";

const PAL = "c64-pal-prg-kernal-6581";
const SOURCE = `module Game;
struct Snapshot { rows: byte[8]; raw1: byte; raw2: byte; quality: byte; }
function sample(): Snapshot {
  return { rows: [$13, $27, $3B, $4F, $63, $77, $8B, $9F], raw1: $42, raw2: $68, quality: $AC };
}
function query(snapshot: const Snapshot, column: byte): byte {
  return snapshot.rows[column & 7];
}
place(at: $3300) let qualityOut: byte;
place(at: $3301) let queryOut: byte;
place(at: $3302) let marker: byte;
place(at: $3303) let markerOut: byte;
function main(): void {
  markerOut = peek($3302);
  let snapshot: Snapshot = sample();
  qualityOut = snapshot.quality;
  queryOut = query(snapshot, 0);
}`;

/** Reproduce checked source and canonical closure without selecting a public winner. */
async function prepare(project: string) {
  const loaded = await loadProjectWithControls({ project });
  if (loaded.kind !== "success") throw new Error(JSON.stringify(loaded.diagnostics));
  const selected = selectTargetProfile(loaded.snapshot.effectiveTarget);
  if (selected.kind !== "complete") throw new Error("Missing fixture profile");
  const analysis = analyzeProject(loaded.snapshot);
  if (analysis.kind !== "complete") throw new Error(JSON.stringify(analysis));
  const semantic = buildSemanticProgram(analysis, {
    boundsCheck: false,
    cpuId: selected.profile.cpu.id,
  });
  if (semantic.kind !== "complete") throw new Error(JSON.stringify(semantic));
  const closed = closeWholeProgram(
    semantic.program,
    selected.profile.interrupts,
    selected.profile.storage,
  );
  if (closed.kind !== "complete") throw new Error(JSON.stringify(closed.diagnostics));
  const checked: CheckedSourceInput = {
    snapshot: { ...loaded.snapshot, ...analysis.inputs },
    profile: selected.profile,
    program: closed.program,
    bindingNames: new Map(
      analysis.program.bindings.map((binding) => [
        bindingIdentityKey(binding.id),
        binding.qualifiedName ?? binding.name,
      ]),
    ),
    resourceSpans: resourceSourceSpans(analysis.program),
    diagnostics: [],
    sourceText: (span) =>
      Buffer.from(
        analysis.inputs.sources.find((source) => source.sourceId === span.sourceId)?.text ?? "",
      )
        .subarray(span.start, span.end)
        .toString(),
  };
  const mode = loaded.snapshot.manifest.optimization;
  if (mode !== "size" && mode !== "speed") throw new Error("Expected optimized fixture");
  const facts = deriveOptimizationFacts({ checked, mode });
  const storage = closeCanonicalStorage(checked, facts);
  if (storage.kind !== "complete") throw new Error(JSON.stringify(storage));
  const reference = closeCanonicalReference(storage.value);
  if (reference.kind !== "feasible") throw new Error(JSON.stringify(reference));
  return { checked, facts, reference };
}

/** Own filesystem artifacts for one real frontend fixture and remove them even on failure. */
async function withFixture(
  text: string,
  inspect: (fixture: Awaited<ReturnType<typeof prepare>>, root: string) => void | Promise<void>,
  mode: "size" | "speed" = "size",
  target = PAL,
) {
  const root = await mkdtemp(join(tmpdir(), "blend65-retained-high-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), text);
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
        optimization: mode,
        boundsCheck: false,
        divisionZeroCheck: true,
      }),
    );
    await inspect(await prepare(project), root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Resolve each physical operand without treating a delivered pointer as the object's home. */
function operand(instruction: MachineInstruction, labels: ReadonlyMap<string, number>): number {
  const value = instruction.operand;
  if (value?.kind === "absolute" || value?.kind === "immediate") return value.value;
  if (value?.kind === "label" && value.addressByte === undefined) {
    const start = labels.get(value.label);
    if (start !== undefined) return start + (value.offset ?? 0);
  }
  throw new Error("Expected a complete placed operand");
}

/**
 * Decode the real caller with independent NMOS instruction sizes and nominal
 * clocks, up to the restoration, which must follow it directly.
 */
function callerWindow(prg: Buffer, address: number, end: number) {
  const formats = new Map<number, readonly [number, number]>([
    [0xa9, [2, 2]],
    [0xa2, [2, 2]],
    [0xad, [3, 4]],
    [0x85, [2, 3]],
    [0x86, [2, 3]],
    [0x8d, [3, 4]],
    [0x8e, [3, 4]],
    [0x20, [3, 6]],
  ]);
  const instructions: [number, number][] = [];
  let bytes = 0;
  let cycles = 0;
  while (bytes < 40 && address + bytes < end) {
    const offset = 2 + address - prg.readUInt16LE(0) + bytes;
    const opcode = prg[offset]!;
    const format = formats.get(opcode);
    if (!format) throw new Error("Unexpected caller opcode");
    const [width, clocks] = format;
    instructions.push([opcode, prg[offset + 1]! + (width === 3 ? 256 * prg[offset + 2]! : 0)]);
    bytes += width;
    cycles += clocks;
  }
  if (address + bytes !== end) throw new Error("The restoration must follow the caller");
  return { instructions, bytes, cycles };
}

/** Replace one test block without modifying any frozen producer-owned graph member. */
function withInstructions(
  fn: MachineFunction,
  block: MachineBlock,
  instructions: readonly MachineInstruction[],
): MachineFunction {
  return {
    ...fn,
    blocks: fn.blocks.map((candidate) =>
      candidate === block ? { ...candidate, instructions } : candidate,
    ),
  };
}

it.each(["size", "speed"] as const)(
  "should retain X across the two canonical address deliveries in %s",
  async (mode) =>
    withFixture(
      SOURCE,
      async ({ checked, facts, reference }, root) => {
        const candidate = tryRetainedAddressFallback(checked, reference, facts);
        expect(candidate).not.toBeNull();
        if (candidate?.kind !== "feasible")
          throw new Error("Expected a feasible retained candidate");
        const { layout, certificate } = candidate.shared;
        const functions = layout.program.functions;
        /** Find actual source owners independently of delivered pointer operands. */
        const named = (name: string) => {
          const fn = functions.find(
            (fn) =>
              fn.sourceFunction !== undefined &&
              checked.bindingNames.get(bindingIdentityKey(fn.sourceFunction)) === `Game.${name}`,
          );
          if (!fn) throw new Error(`Missing ${name}`);
          return fn;
        };
        const [main, sample, query] = [named("main"), named("sample"), named("query")];
        /** Use the declaration's certified home as the independent ABI oracle. */
        const home = (marker: string, storageClass: string) => {
          const requests = certificate.inventory.requests.filter(
            (request) =>
              request.storageClass === storageClass &&
              request.source?.start === SOURCE.indexOf(marker),
          );
          expect(requests).toHaveLength(1);
          const found = certificate.certificate.homes.find(
            (home) => home.requestId === requests[0]!.id,
          );
          if (!found) throw new Error("Missing declaration home");
          return found;
        };
        const local = home("let snapshot: Snapshot = sample();", "local");
        const borrowed = home("snapshot: const Snapshot", "parameter");
        const column = home("column: byte", "parameter");
        expect([local.bytes, borrowed.bytes, column.bytes]).toEqual([11, 2, 1]);
        expect(local.address).toBeGreaterThanOrEqual(0x100);
        expect(borrowed.address).toBeGreaterThanOrEqual(local.address + local.bytes);
        expect(column.address).toBe(4);
        const pointer = certificate.inventory.requests.filter(
          (request) =>
            request.owner === sample.sourceFunction &&
            request.value === "aggregate-return-destination",
        );
        expect(pointer).toHaveLength(1);
        expect(
          certificate.certificate.homes.find((home) => home.requestId === pointer[0]!.id),
        ).toMatchObject({ address: 6, bytes: 2, region: "zero-page" });
        for (const callee of [sample, query])
          expect(
            callee.blocks
              .flatMap(({ instructions }) => instructions)
              .filter(
                (step) =>
                  step.uses.registers.includes("x") ||
                  step.defines.registers.includes("x") ||
                  step.mode.endsWith("-x") ||
                  step.opcode === "jsr",
              ),
          ).toEqual([]);
        const serialization = serializeAcme({
          layout,
          certificate: certificate.certificate,
          profile: checked.profile,
        });
        if (serialization.kind !== "complete") throw new Error(serialization.diagnostic);
        await writeFile(join(root, "candidate.asm"), serialization.source);
        execFileSync(
          "acme",
          [
            "--format",
            "cbm",
            "--outfile",
            join(root, "candidate.prg"),
            join(root, "candidate.asm"),
          ],
          { timeout: 30_000, maxBuffer: 1_048_576 },
        );
        const prg = await readFile(join(root, "candidate.prg"));
        expect(prg.length).toBeLessThanOrEqual(914);
        const labels = new Map(
          serialization.expectedLabels.map(({ id, address }) => [id, address]),
        );
        const block = main.blocks[0]!;
        // Main falls into the restoration placed right after it, so its jump is gone.
        expect(block.terminator).toMatchObject({ kind: "fallthrough", target: "startup.restore" });
        const caller = block.instructions.slice(2);
        const { instructions, bytes, cycles } = callerWindow(
          prg,
          labels.get(main.id)! + 6,
          labels.get("startup.restore")!,
        );
        expect({ bytes, cycles }).toEqual({ bytes: 35, cycles: 49 });
        expect(instructions).toEqual([
          [0xa9, local.address & 255],
          [0x85, 6],
          [0xa2, local.address >>> 8],
          [0x86, 7],
          [0x20, labels.get(sample.id)],
          [0xad, local.address + 10],
          [0x8d, 0x3300],
          [0xa9, local.address & 255],
          [0x8d, borrowed.address],
          [0x8e, borrowed.address + 1],
          [0xa9, 0],
          [0x85, column.address],
          [0x20, labels.get(query.id)],
          [0x8d, 0x3301],
        ]);
        expect(caller.filter(({ opcode }) => opcode === "ldx")).toHaveLength(1);
        expect(
          caller.filter(
            (step) =>
              step.opcode === "lda" &&
              step.mode === "immediate" &&
              operand(step, labels) === local.address >>> 8,
          ),
        ).toHaveLength(0);
        const startup = layout.program.startup;
        const entry = startup.blocks.find(({ label }) => label === "startup.entry")!;
        const restore = startup.blocks.find(({ label }) => label === "startup.restore")!;
        const state = labels.get("platform.startup-state")!;
        expect([entry.instructions[1]!.opcode, operand(entry.instructions[1]!, labels)]).toEqual([
          "stx",
          state + 1,
        ]);
        expect(
          restore.instructions
            .slice(-4)
            .map((step) => [step.opcode, step.operand === null ? null : operand(step, labels)]),
        ).toEqual([
          ["lda", state],
          ["ldx", state + 1],
          ["ldy", state + 2],
          ["plp", null],
        ]);
        expect(restore.terminator.kind).toBe("return");
      },
      mode,
    ),
);

/** Add the original selection probes while keeping each access before sampling. */
function eligibilitySource(before: string, marker = "place(at: $3302) let marker: byte;") {
  return SOURCE.replace("place(at: $3302) let marker: byte;", marker).replace(
    "function main(): void {",
    `place(at: $3400) let probe: byte[1];
place(at: $3500) let ordinal: word;
place(at: $3502) let probeOut: byte;
function main(): void { ${before}`,
  );
}

it.each([
  ["unchecked read", eligibilitySource("probeOut = probe[ordinal];"), PAL, false],
  ["unchecked write", eligibilitySource("probe[ordinal] = 1;"), PAL, false],
  ["bounded access", eligibilitySource("probeOut = probe[0];"), PAL, true],
  ["second raw read", eligibilitySource("probeOut = peek($3400);"), PAL, false],
  [
    "initialized raw home",
    eligibilitySource("", "place(at: $3302) let marker: byte = 1;"),
    PAL,
    false,
  ],
  ["other SID model", eligibilitySource(""), "c64-pal-prg-kernal-8580", true],
  ["other profile", eligibilitySource(""), "c64-ntsc-prg-kernal-6581", false],
] as const)("should retain fallback eligibility for %s", async (_name, text, target, expected) =>
  withFixture(
    text,
    ({ checked, reference, facts }) => {
      const candidate = tryRetainedAddressFallback(checked, reference, facts);
      if (expected) {
        expect(candidate).not.toBeNull();
        expect(candidate?.kind).toBe("feasible");
      } else expect(candidate).toBeNull();
    },
    "size",
    target,
  ),
);

it.each([
  "sample reads X",
  "sample clobbers X",
  "query clobbers X",
  "caller reads X",
  "caller clobbers X",
  "restore reads X",
  "missing N kill",
  "missing Z kill",
] as const)("should refuse retention when %s", async (reason) =>
  withFixture(SOURCE, ({ checked, reference }) => {
    const original = reference.checked.lowered.program;
    const functions = original.functions;
    const named = (name: string) => functions.find((fn) => fn.sourceName === `Game.${name}`)!;
    const main = named("main");
    const first = main.blocks[0]!;
    const cpu = checked.profile.cpu;
    const instruction = reason.includes("reads")
      ? machineInstruction(cpu, "stx", "absolute", { kind: "absolute", value: 0x3400 })
      : machineInstruction(cpu, "inx", "implied", null);
    let startup = original.startup;
    let changed = functions;
    if (reason.startsWith("missing")) {
      const second = first.instructions.findLastIndex(({ opcode }) => opcode === "jsr");
      const flag = reason === "missing N kill" ? "n" : "z";
      // Missing N/Z evidence must not be reconstructed from the opcode alone.
      const instructions = first.instructions.map((step, index) =>
        index !== second - 2
          ? step
          : {
              ...step,
              defines: {
                ...step.defines,
                flags: step.defines.flags.filter((value) => value !== flag),
              },
            },
      );
      const edited = withInstructions(main, first, instructions);
      changed = functions.map((fn) => (fn === main ? edited : fn));
    } else if (reason.startsWith("restore")) {
      const restore = startup.blocks.find((block) => block.label === "startup.restore")!;
      startup = withInstructions(startup, restore, [instruction, ...restore.instructions]);
    } else {
      const target = named(
        reason.startsWith("sample") ? "sample" : reason.startsWith("query") ? "query" : "main",
      );
      const insert =
        target === main ? first.instructions.findIndex(({ opcode }) => opcode === "jsr") + 1 : 1;
      const block = target.blocks[0]!;
      const edited = withInstructions(target, block, [
        ...block.instructions.slice(0, insert),
        instruction,
        ...block.instructions.slice(insert),
      ]);
      changed = functions.map((fn) => (fn === target ? edited : fn));
    }
    expect(
      retainFixedHighAddress(
        changed,
        startup,
        reference.checked.lowered.inventory.requests,
        cpu,
        bindingIdentityKey(checked.program.semantic.main),
      ),
    ).toBe(changed);
  }),
);
