import { expect, it } from "vitest";
import { cachedBuildProject } from "../build-cache.js";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { readProfileArtifacts, withProfileProject } from "./profile-fixture.js";
import { libraryEntry, libraryFunctionBytes, withLibraryVice } from "./source-library-fixture.js";

const profile = "c64-pal-prg-kernal-6581";
const source = `module Game;
place(at: $3300) let guard: boolean;
place(at: $3303) let rawTail: boolean;
place(at: $3304) let selectedCase: byte;
place(at: $3200) let result: boolean;

function single(): boolean {
    return guard && (peek($3301) == 29);
}

function chain(): boolean {
    return guard && (peek($3301) == 29) && (peek($3302) == 20);
}

function raw(): boolean {
    return guard && rawTail;
}

function main(): void {
    while (true) {
        let mode: byte = selectedCase;
        if (mode == 0) { result = single(); }
        else if (mode == 1) { result = chain(); }
        else { result = raw(); }
    }
}`;

const modes = { single: 0, chain: 1, raw: 2 } as const;
const operands = [
  ["guard", 0x3300],
  ["column", 0x3301],
  ["feet", 0x3302],
  ["rawTail", 0x3303],
] as const;
const resultAddress = 0x3200;
const modeAddress = 0x3304;

/** Expected A and exact operand-read order are given separately for each input row. */
type ReturnCase = readonly [
  scenario: string,
  predicate: keyof typeof modes,
  inputs: readonly [guard: number, column: number, feet: number, rawTail: number],
  accumulator: number,
  reads: readonly (typeof operands)[number][0][],
];

const cases: readonly ReturnCase[] = [
  ["single: zero guard skips a matching column", "single", [0, 29, 20, 0], 0, ["guard"]],
  ["single: nonzero guard, mismatched column", "single", [0x80, 28, 20, 0], 0, ["guard", "column"]],
  [
    "single: noncanonical guard, matching column",
    "single",
    [0xff, 29, 20, 0],
    1,
    ["guard", "column"],
  ],
  ["chain: zero guard skips both comparisons", "chain", [0, 29, 20, 0], 0, ["guard"]],
  ["chain: column mismatch skips matching feet", "chain", [1, 30, 20, 0], 0, ["guard", "column"]],
  ["chain: only feet mismatch", "chain", [0x80, 29, 21, 0], 0, ["guard", "column", "feet"]],
  [
    "chain: all comparisons match, noncanonical guard",
    "chain",
    [0x02, 29, 20, 0],
    1,
    ["guard", "column", "feet"],
  ],
  [
    "chain: all comparisons match, high-bit guard",
    "chain",
    [0xff, 29, 20, 0],
    1,
    ["guard", "column", "feet"],
  ],
  ["raw: zero guard skips a nonzero byte", "raw", [0, 29, 20, 0xff], 0, ["guard"]],
  ["raw: selected zero", "raw", [0x80, 29, 20, 0], 0, ["guard", "rawTail"]],
  ["raw: selected $80", "raw", [1, 29, 20, 0x80], 0x80, ["guard", "rawTail"]],
  ["raw: selected $FF", "raw", [0xff, 29, 20, 0xff], 0xff, ["guard", "rawTail"]],
];

/** Read the JSR return word from page one and apply RTS's increment to locate the resume PC. */
async function callerContinuation(monitor: ViceMonitor, sp: number): Promise<number> {
  const lowAddress = 0x0100 | ((sp + 1) & 0xff);
  const highAddress = 0x0100 | ((sp + 2) & 0xff);
  const low = (await monitor.readMemory(lowAddress, lowAddress))[0]!;
  const high = (await monitor.readMemory(highAddress, highAddress))[0]!;
  return ((low | (high << 8)) + 1) & 0xffff;
}

it("returns guarded comparison and raw Boolean bytes with ordered reads on PAL C64", async () => {
  await withProfileProject(source, profile, async (project) => {
    const built = await cachedBuildProject({ project, optimization: "size" });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    expect(artifacts.memory).toMatchObject({ profileId: profile, acmeReconciled: true });

    const chain = "src/game.blend::Game.chain";
    // Three absolute loads, two compares, three branches and both immediate-load/RTS exits.
    // Check the VICE artifact itself, but still collect its behavior if it misses the byte bound.
    expect.soft(libraryFunctionBytes(artifacts, chain).length).toBeLessThanOrEqual(25);
    const entries = {
      single: libraryEntry(artifacts, "src/game.blend::Game.single"),
      chain: libraryEntry(artifacts, chain),
      raw: libraryEntry(artifacts, "src/game.blend::Game.raw"),
    };

    await withLibraryVice(built, artifacts, profile, async (monitor, stopAt) => {
      const firstPredicate = cases[0]![1];
      await monitor.writeMemory(modeAddress, Uint8Array.of(modes[firstPredicate]));
      await stopAt(entries[firstPredicate]);

      const events = new Map<number, string>();
      const trace = () =>
        monitor.takeCheckpointHits().flatMap((id) => {
          const event = events.get(id);
          return event === undefined ? [] : [event];
        });
      try {
        for (const [name, address] of operands) {
          for (const operation of ["load", "store"] as const) {
            events.set(
              await monitor.setAccessTracepoint(address, operation),
              `${operation}:${name}`,
            );
          }
        }
        events.set(await monitor.setAccessTracepoint(resultAddress, "store"), "store:result");

        for (const [index, [scenario, predicate, inputs, accumulator, reads]] of cases.entries()) {
          const nextPredicate = cases[index + 1]?.[1] ?? predicate;
          // Choose the next call after dispatch has already selected the current predicate.
          await monitor.writeMemory(modeAddress, Uint8Array.of(modes[nextPredicate]));
          await monitor.writeMemory(0x3300, Uint8Array.from(inputs));
          const before = await monitor.readCpuRegisters();
          const resumePc = await callerContinuation(monitor, before.sp);
          trace();

          // Stop before the caller can change A or consume the result.
          await stopAt(resumePc);
          const after = await monitor.readCpuRegisters();
          expect(after.a, scenario).toBe(accumulator);
          expect(after.sp, scenario).toBe((before.sp + 2) & 0xff);
          expect(after.p & 0x0c, `${scenario}: interrupt-disable and decimal flags`).toBe(
            before.p & 0x0c,
          );
          expect(trace(), scenario).toEqual(reads.map((name) => `load:${name}`));

          await stopAt(entries[nextPredicate]);
          expect(trace(), `${scenario}: caller activity`).toEqual(["store:result"]);
        }
      } finally {
        for (const checkpoint of events.keys()) await monitor.deleteCheckpoint(checkpoint);
      }
    });
  });
}, 180_000);
