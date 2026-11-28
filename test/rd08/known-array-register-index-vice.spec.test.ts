/**
 * Known-array byte indexing must preserve values across a page boundary,
 * independent source/destination indices, neighbours and normal startup return.
 * Word elements and signed indices remain semantic controls, not byte fast paths.
 */
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { routineBody } from "../rd04/routine-reader.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { linkedRoutine } from "./call-linkage-support.js";
import { globalAddress, labelAddresses } from "./emitted-routine-support.js";

const target = "c64-pal-prg-kernal-6581";
const optimizing = ["balanced", "size"] as const;
const values = [11, 23, 37, 49, 61, 73, 89, 101];

/** Input globals avoid introducing volatile polling into the indexing witnesses. */
function source(seed: number): string {
  return `module Game;
place(at: $30FB) let before: byte = 165;
place(at: $30FC) let data: byte[8] = [11, 23, 37, 49, 61, 73, 89, 101];
place(at: $3104) let after: byte = 90;
let seed: byte = ${seed};
let other: byte = ${seed ^ 7};
let value: byte = 213;
let direct: byte = 0;
let borrowed: byte = 0;
let words: word[8] = [$1234, $2345, $3456, $4567, $5678, $6789, $789A, $89AB];
let wide: word = 0;
let signedSeed: sbyte = -1;
let signedRead: byte = 0;
function row(table: const byte[8], column: word): byte { return table[column & 7]; }
function main(): void {
  direct = data[seed & 7];
  borrowed = row(data, word(seed));
  data[seed & 7] = data[other & 7];
  data[other & 7] = value;
  wide = words[seed & 7];
  signedRead = data[signedSeed];
}
`;
}

/** Resolve the startup identity without depending on its generated hash. */
function startupAddress(labels: Map<string, number>, phase: string): number {
  const suffix = Buffer.from(phase).toString("hex");
  const addresses = new Set(
    [...labels].filter(([label]) => label.endsWith(`_${suffix}`)).map(([, address]) => address),
  );
  expect([...addresses], `one ${phase} address`).toHaveLength(1);
  return [...addresses][0]!;
}

describe.sequential.each(optimizing)("known-array execution in %s mode", (optimization) => {
  it.each([0, 3, 4, 7, 128, 255])(
    "should preserve all stores, crossing reads and restoration for seed %i",
    async (seed) => {
      await withProfileProject(source(seed), target, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        const labels = labelAddresses(artifacts.labels);
        const main = linkedRoutine(artifacts, "main");
        const shown = [
          routineBody(artifacts.assembly, "main").join("\n"),
          routineBody(artifacts.assembly, "row").join("\n"),
        ].join("\n");
        const data = globalAddress(labels, "data");
        expect(data, shown).toBe(0x30fc);
        const restoration = startupAddress(labels, "startup.restore");
        const started = await startVice(
          join(built.generation.directory, built.generation.primaryArtifact),
        );
        if ("kind" in started) throw new Error(`VICE qualification is Unknown: ${started.reason}`);
        const monitor = started.monitor;
        /** Arm the wait before resuming so a short routine cannot outrun it. */
        const resume = async () => {
          const stopped = monitor.waitForStop(20_000);
          await monitor.resume();
          return stopped;
        };
        try {
          const entry = startupAddress(labels, "startup.entry");
          const atEntry = await monitor.setExecuteCheckpoint(entry);
          expect(await resume(), shown).toBe(entry);
          const caller = await monitor.readCpuRegisters();
          const lowAddress = 0x100 + ((caller.sp + 1) & 255);
          const highAddress = 0x100 + ((caller.sp + 2) & 255);
          const low = (await monitor.readMemory(lowAddress, lowAddress))[0]!;
          const high = (await monitor.readMemory(highAddress, highAddress))[0]!;
          const callerReturn = ((low | (high << 8)) + 1) & 0xffff;
          const ports = [...(await monitor.readMemory(0, 1))];
          await monitor.deleteCheckpoint(atEntry);
          const atMain = await monitor.setExecuteCheckpoint(main.entry);
          expect(await resume(), shown).toBe(main.entry);
          await monitor.deleteCheckpoint(atMain);
          const writes = new Map<number, number>();
          for (let offset = -1; offset <= 8; offset += 1) {
            const address = data + offset;
            writes.set(await monitor.setAccessTracepoint(address, "store"), address);
          }
          monitor.takeCheckpointHits();
          const atRestore = await monitor.setExecuteCheckpoint(restoration);
          expect(await resume(), shown).toBe(restoration);
          const index = seed & 7;
          const other = (seed ^ 7) & 7;
          const expected = [...values];
          expected[index] = values[other]!;
          expected[other] = 213;
          expect([...(await monitor.readMemory(data - 1, data + 8))], shown).toEqual([
            165,
            ...expected,
            90,
          ]);
          expect(
            monitor.takeCheckpointHits().flatMap((id) => {
              const address = writes.get(id);
              return address === undefined ? [] : [address];
            }),
            `array stores in source order:\n${shown}`,
          ).toEqual([data + index, data + other]);
          for (const name of ["direct", "borrowed"]) {
            const address = globalAddress(labels, name);
            expect([...(await monitor.readMemory(address, address))], shown).toEqual([
              values[index],
            ]);
          }
          const signed = globalAddress(labels, "signedRead");
          expect([...(await monitor.readMemory(signed, signed))], shown).toEqual([165]);
          const wordValues = [0x1234, 0x2345, 0x3456, 0x4567, 0x5678, 0x6789, 0x789a, 0x89ab];
          const wide = globalAddress(labels, "wide");
          const word = wordValues[index]!;
          expect([...(await monitor.readMemory(wide, wide + 1))], shown).toEqual([
            word & 255,
            word >>> 8,
          ]);
          const words = globalAddress(labels, "words");
          expect([...(await monitor.readMemory(words, words + 15))], shown).toEqual(
            wordValues.flatMap((value) => [value & 255, value >>> 8]),
          );
          await monitor.deleteCheckpoint(atRestore);
          await monitor.setExecuteCheckpoint(callerReturn);
          expect(await resume(), shown).toBe(callerReturn);
          const returned = await monitor.readCpuRegisters();
          expect(returned.sp, shown).toBe((caller.sp + 2) & 255);
          expect(returned.p & 0x0c, shown).toBe(caller.p & 0x0c);
          expect([...(await monitor.readMemory(0, 1))], shown).toEqual(ports);
        } finally {
          await stopVice(started);
        }
      });
    },
    180_000,
  );
});
