import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { chooseFillForm, UNKNOWN_FILL_STATE } from "../machine/lower-constant-fill.js";
import { machineCost, machineInstruction, machineState } from "../machine/lower-control.js";
import { bindingLabel } from "../machine/lower-state.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import { NMOS_6510 } from "../target/nmos6510.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import {
  entryGraph,
  fillChains,
  fillEntries,
  fillWriteRanges,
  replayChain,
  replayFill,
} from "./fill-replay.js";
import { buildProject } from "./services.js";

/** The fill candidate's final program for one source module. */
function filled(source: string): MachineProgram {
  const input = effectFixture(source, "size", false, "original", undefined, false, {
    constantFills: true,
  });
  return input.candidate.shared.layout.program;
}

/** Every placed block of a program by label. */
function placed(program: MachineProgram): Map<string, MachineBlock> {
  return new Map(
    [program.startup, ...program.functions].flatMap((fn) =>
      fn.blocks.map((b) => [b.label, b] as const),
    ),
  );
}

/** The program's fills as (head label, function) pairs, in source order. */
function starts(program: MachineProgram): [string, MachineFunction][] {
  return program.functions.flatMap((fn) =>
    [...new Set(fillEntries(fn).values())].map(({ head }): [string, MachineFunction] => [head, fn]),
  );
}

/** Replay the chain of fills that starts at one head, with cycles and where code resumes. */
function measure(
  program: MachineProgram,
  fn: MachineFunction,
  start: string,
  blocks = placed(program),
) {
  const chain = replayChain(
    fn,
    fillEntries(fn).get(start)!,
    new Map(program.cycleData ?? []),
    blocks,
  );
  const last = chain?.fills.at(-1);
  return chain?.cycles === undefined || last === undefined
    ? undefined
    : { cycles: chain.cycles, last: last.last, continuation: last.continuation };
}

/** Whether the branch at the end of a block of `instructionBytes` bytes back to itself crosses a page. */
function selfBranchCrosses(block: MachineBlock, instructionBytes: number): boolean {
  const after = block.origin! + instructionBytes + 2;
  return after >> 8 !== block.origin! >> 8;
}

const RUNS =
  "module Game;let data:byte[300];function main():void{for(let i:word=0;i<300;i+=1){data[i]=7;}}";

const CHAIN =
  "module Game;let a:byte[256];let b:byte[256];function main():void{" +
  "for(let i:word=0;i<256;i+=1){a[i]=5;}for(let j:word=0;j<256;j+=1){b[j]=5;}}";

describe("replaying a fill from its placed code", () => {
  it("should price the run form exactly, by hand count", () => {
    const program = filled(RUNS);
    const [[start, fn]] = starts(program);
    const blocks = placed(program);
    const runs = fn.blocks.filter(({ label }) => label.startsWith(`${start}.fill.`));
    expect(runs).toHaveLength(2);
    expect(runs.some((run) => selfBranchCrosses(run, 4))).toBe(false);
    // LDY #212, LDA #7: 4. A run of n stores: n * (STA abs,Y 5 + INY 2), n - 1 taken BNE at 3
    // and one untaken at 2. 44 bytes, then 256: 4 + 439 + 2559.
    expect(measure(program, fn, start, blocks)).toEqual({
      cycles: 3002,
      last: runs[1]!.label,
      continuation: expect.stringMatching(/for-end$/u),
    });
  });

  it("should charge a taken branch that crosses a page one cycle more", () => {
    const program = filled(RUNS);
    const [[start, fn]] = starts(program);
    const first = fn.blocks.find(({ label }) => label === `${start}.fill.0`)!;
    // Move the function so the first run's branch back to itself crosses a page.
    const delta = 0x08fc - first.origin!;
    const moved: MachineFunction = {
      ...fn,
      blocks: fn.blocks.map((block) => ({ ...block, origin: block.origin! + delta })),
    };
    const blocks = new Map(moved.blocks.map((block) => [block.label, block] as const));
    expect(selfBranchCrosses(blocks.get(`${start}.fill.0`)!, 4)).toBe(true);
    expect(selfBranchCrosses(blocks.get(`${start}.fill.1`)!, 4)).toBe(false);
    // The 44-byte run takes its branch 43 times.
    expect(measure(program, moved, start, blocks)?.cycles).toBe(3002 + 43);
  });

  it("should price the page form exactly, by hand count", () => {
    const program = filled(
      "module Game;let data:byte[8000];function main():void{for(let i:word=0;i<8000;i+=1){data[i]=0;}}",
    );
    const [[start, fn]] = starts(program);
    const page = fn.blocks.find(({ label }) => label === `${start}.fill.page`)!;
    const advance = fn.blocks.find(({ label }) => label === `${start}.fill.advance`)!;
    expect(selfBranchCrosses(page, 3)).toBe(false);
    expect((advance.origin! + 3 + 2) >> 8).toBe(page.origin! >> 8);
    // Pointer setup and LDA, LDX, LDY: 16. The first pass stores 64 bytes, the 31 others 256,
    // each byte STA (p),Y 6 + INY 2. Between passes INC p+1 5 + DEX 2, BNE taken 31 times.
    const pass = (bytes: number) => bytes * 8 + (bytes - 1) * 3 + 2;
    expect(measure(program, fn, start)?.cycles).toBe(
      16 + pass(64) + 31 * pass(256) + 32 * 7 + 31 * 3 + 2,
    );
  });

  it("should price a fill that relies on the previous fill's registers together with it", () => {
    const program = filled(CHAIN);
    const [[first, fn], [second]] = starts(program);
    const loads = fn.blocks.find(({ label }) => label === second)!.instructions;
    expect(loads).toEqual([]);
    // The second fill keeps A = 5 and Y = 0 from the first.
    const run = 256 * 7 + 255 * 3 + 2;
    expect(measure(program, fn, first)?.cycles).toBe(4 + run + run);
    expect(measure(program, fn, second)).toBeUndefined();
  });

  it("should carry a chain across an empty block emitted for another source block", () => {
    const program = filled(CHAIN);
    const [[first, fn]] = starts(program);
    const run = fn.blocks.find(({ label }) => label === `${first}.fill.0`)!;
    if (run.terminator.kind !== "branch")
      throw new Error("Expected the first fill's run to branch");
    // The second fill loads nothing, so the first may continue straight into its run.
    const next = run.terminator.fallthrough;
    const target = fn.blocks.find(({ label }) => label === next)!;
    // Layout may keep the second loop's empty preheader between the two fills.
    const gap: MachineBlock = {
      label: "gap",
      instructions: [],
      terminator: { kind: "fallthrough", target: next },
      origin: target.origin!,
    };
    const preheader = fn.constantFills![1]!.loop.preheader;
    const moved: MachineFunction = {
      ...fn,
      blocks: fn.blocks.flatMap((block) =>
        block === run
          ? [{ ...run, terminator: { ...run.terminator, fallthrough: "gap" } }, gap]
          : [block],
      ),
      observerBlocks: [
        ...(fn.observerBlocks ?? []).filter(([source]) => source !== preheader),
        [preheader, ["gap"]],
      ],
    };
    const blocks = new Map(moved.blocks.map((block) => [block.label, block] as const));
    const runCycles = 256 * 7 + 255 * 3 + 2;
    expect(measure(program, moved, first, blocks)?.cycles).toBe(4 + runCycles + runCycles);
  });

  it("should give the program a measured path through a fill", () => {
    const [path] = deriveProgramPathCycles(filled(RUNS));
    expect(path?.cycles.kind).not.toBe("unknown");
  });

  it("should give an endless main loop a measured iteration through a fill", () => {
    const paths = deriveProgramPathCycles(
      filled(
        "module Game;let data:byte[300];let frame:byte;function main():void{" +
          "while(true){for(let i:word=0;i<300;i+=1){data[i]=0;}frame+=1;}}",
      ),
    );
    expect(paths.map(({ cycles }) => cycles.kind)).not.toContain("unknown");
  });
});

describe("bounding a fill's stores", () => {
  it("should bound each store to the bytes the fill writes", () => {
    const program = filled(RUNS);
    const [[start, fn]] = starts(program);
    const data = new Map(program.cycleData ?? []);
    const array = data.get(bindingLabel("global", fn.constantFills![0]!.object));
    expect(array).toBeDefined();
    const ranges = fillWriteRanges(program, () => true)!;
    const stores = fn.blocks
      .filter(({ label }) => label.startsWith(`${start}.fill.`))
      .map(({ instructions }) => instructions[0]!);
    expect(stores.map((store) => ranges.get(store))).toEqual([
      { start: array!, length: 44 },
      { start: array! + 44, length: 256 },
    ]);
  });

  it("should leave a fill unbounded when other code can enter it inside", () => {
    const program = filled(RUNS);
    const [[start, fn]] = starts(program);
    const entry = fn.blocks[0]!;
    // The entry block may now branch straight into the second run.
    const tampered: MachineProgram = {
      ...program,
      functions: program.functions.map((each) =>
        each !== fn
          ? each
          : {
              ...each,
              blocks: each.blocks.map((block) =>
                block !== entry
                  ? block
                  : {
                      ...block,
                      terminator: {
                        kind: "branch" as const,
                        opcode: "beq",
                        target: `${start}.fill.1`,
                        fallthrough: start,
                        uses: machineState([], ["z"]),
                        cost: machineCost(NMOS_6510, "beq", "relative"),
                      },
                    },
              ),
            },
      ),
    };
    expect(fillWriteRanges(tampered, () => true)!.size).toBe(0);
  });

  it("should refuse when the work budget runs out", () => {
    expect(fillWriteRanges(filled(RUNS), () => false)).toBeNull();
  });

  it("should keep a follower's stores unbounded when another path reaches it", () => {
    const program = filled(CHAIN);
    const [[first, fn], [second]] = starts(program);
    const entry = fn.blocks[0]!;
    // The entry block may now branch straight to the second fill, which relies on the
    // first fill's registers: its replay alone is refused, and the first chain stops before it.
    const tampered: MachineProgram = {
      ...program,
      functions: program.functions.map((each) =>
        each !== fn
          ? each
          : {
              ...each,
              blocks: each.blocks.map((block) =>
                block !== entry
                  ? block
                  : {
                      ...block,
                      terminator: {
                        kind: "branch" as const,
                        opcode: "beq",
                        target: second,
                        fallthrough: first,
                        uses: machineState([], ["z"]),
                        cost: machineCost(NMOS_6510, "beq", "relative"),
                      },
                    },
              ),
            },
      ),
    };
    const ranges = fillWriteRanges(tampered, () => true)!;
    const store = (head: string) =>
      fn.blocks.find(({ label }) => label === `${head}.fill.0`)!.instructions[0]!;
    expect(ranges.has(store(first))).toBe(true);
    expect(ranges.has(store(second))).toBe(false);
  });
});

describe("chaining fills", () => {
  it("should chain into a fill whose first run the previous fill reaches directly", () => {
    // Layout drops the second loop's empty head, so the page fill continues straight
    // into a run that branches back to itself.
    const program = filled(
      "module Game;place(at:$6000) let screen:byte[8000];place(at:$4000) let table:word[256];" +
        "place(at:$4200) let queue:byte[512];function main():void{" +
        "for(let i:word=0;i<8000;i+=1){screen[i]=0;}for(let i:word=0;i<256;i+=1){table[i]=0;}" +
        "for(let i:word=0;i<512;i+=1){queue[i]=0;}}",
    );
    const chains = fillChains(program, new Map(program.cycleData ?? []), entryGraph(program)!);
    expect(chains?.map(({ fills, refused }) => [fills.length, refused])).toEqual([[3, undefined]]);
  });
});

describe("modelling a fill's instructions", () => {
  it("should refuse an instruction no fill emits", () => {
    const program = filled(RUNS);
    const [[start, fn]] = starts(program);
    const head = fn.blocks.find(({ label }) => label === start)!;
    const changed: MachineFunction = {
      ...fn,
      blocks: fn.blocks.map((block) =>
        block !== head
          ? block
          : {
              ...block,
              instructions: [
                ...block.instructions,
                machineInstruction(NMOS_6510, "tax", "implied", null, [], null),
              ],
            },
      ),
    };
    const chain = replayChain(
      changed,
      fillEntries(changed).get(start)!,
      new Map(program.cycleData ?? []),
    );
    expect(chain?.refused?.detail).toBe("A fill runs code its proof does not model");
  });

  it("should give no cycles when an instruction has no single cost", () => {
    const program = filled(RUNS);
    const [[start, fn]] = starts(program);
    const changed: MachineFunction = {
      ...fn,
      blocks: fn.blocks.map((block) =>
        block.label !== start
          ? block
          : {
              ...block,
              instructions: block.instructions.map((instruction, index) =>
                index === 0
                  ? {
                      ...instruction,
                      cost: { ...instruction.cost, maxCycles: instruction.cost.minCycles + 1 },
                    }
                  : instruction,
              ),
            },
      ),
    };
    const blocks = new Map(changed.blocks.map((block) => [block.label, block] as const));
    const replay = replayFill(
      changed,
      start,
      new Map(program.cycleData ?? []),
      UNKNOWN_FILL_STATE,
      blocks,
    );
    expect(typeof replay !== "string" && replay.cycles).toBeUndefined();
  });

  it("should refuse a store of a value the fill did not set", () => {
    const program = filled(CHAIN);
    const [, [second, fn]] = starts(program);
    // The second fill relies on A and Y from the first; here only Y is known.
    const known = { ...UNKNOWN_FILL_STATE, y: 0 };
    expect(replayFill(fn, second, new Map(program.cycleData ?? []), known)).toBe(
      "A fill runs code its proof does not model",
    );
  });

  it("should refuse a branch on a zero flag the fill did not set", () => {
    const program = filled(RUNS);
    const [[start, fn]] = starts(program);
    const run = `${start}.fill.0`;
    // The set-up block is replaced by a branch that the state below leaves undecided.
    const changed: MachineFunction = {
      ...fn,
      blocks: fn.blocks.map((block) =>
        block.label !== start
          ? block
          : {
              ...block,
              instructions: [],
              terminator: {
                kind: "branch" as const,
                opcode: "bne",
                target: run,
                fallthrough: run,
                uses: machineState([], ["z"]),
                cost: machineCost(NMOS_6510, "bne", "relative"),
              },
            },
      ),
    };
    const state = { ...UNKNOWN_FILL_STATE, a: 7, y: 212 };
    expect(replayFill(changed, start, new Map(program.cycleData ?? []), state)).toBe(
      "A fill runs code its proof does not model",
    );
  });

  it("should match each chosen form's own cycle count where no branch crosses a page", () => {
    for (const source of [
      RUNS,
      "module Game;let data:byte[8000];function main():void{for(let i:word=0;i<8000;i+=1){data[i]=0;}}",
      "module Game;let data:byte[100];function main():void{for(let i:byte=0;i<100;i+=1){data[i]=9;}}",
    ]) {
      const program = filled(source);
      const [[start, fn]] = starts(program);
      const fill = fn.constantFills![0]!;
      const form = chooseFillForm(fill.byteCount, fill.value, true);
      expect(measure(program, fn, start)?.cycles, source).toBe(form.cycles);
    }
  });
});

/** Narrow generated evidence without treating malformed or missing fields as defaults. */
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Expected an evidence record");
  return Object.fromEntries(Object.entries(value));
}

describe("choosing a measured fill in speed", () => {
  it("should choose the fill over the slower loop it replaces", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "speed-fill-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src/game.blend"), RUNS);
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "speed-fill",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          outDir: "out",
          optimization: "speed",
          boundsCheck: false,
          divisionZeroCheck: false,
        }),
      );
      const result = await buildProject({ project });
      if (result.kind !== "success") throw new Error(JSON.stringify(result.diagnostics));
      const costs = record(
        JSON.parse(await readFile(join(result.generation.directory, ".costs.json"), "utf8")),
      );
      const decisions = costs.decisions;
      if (!Array.isArray(decisions)) throw new Error("Expected speed decisions");
      const whole = record(decisions[0]);
      expect(whole.selectedCandidateId).toMatch(/:fill$/u);
      // The loop it replaces takes 16,364 to 16,366 cycles in 148 bytes.
      expect(record(costs.totals).programBytes).toBe(100);
      expect(record(costs.totals).pathCycles).toEqual([
        {
          pathId: "program.entry-to-return",
          cycles: { kind: "range", minimum: 3118, maximum: 3120 },
        },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
