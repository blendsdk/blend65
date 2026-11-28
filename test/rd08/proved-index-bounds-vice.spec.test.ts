/**
 * Bounds proofs and call-surviving indices preserve real stores and returns.
 * Failed instrumentation stops before the invalid access. These cases use one
 * emulator at a time and observe the real startup restoration and BASIC return.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { linkedRoutine } from "./call-linkage-support.js";
import { decodeLine, globalAddress, labelAddresses } from "./emitted-routine-support.js";
import type { Artifacts } from "./emitted-routine-support.js";

const target = "c64-pal-prg-kernal-6581";
const optimizing = ["balanced", "size"] as const;

/** Source variants distinguish proof, mutation and direct/transitive register clobbers. */
type Kind =
  | "guard"
  | "shift"
  | "clobber"
  | "transitive"
  | "indirect"
  | "unguarded"
  | "weaker"
  | "reassigned"
  | "signed"
  | "borrowed"
  | "signed-conversion";

/** Whether this input must reach a failed optional check. */
function fails(kind: Kind, seed: number): boolean {
  return (
    ["unguarded", "weaker", "reassigned", "signed", "borrowed"].includes(kind) ||
    (kind === "signed-conversion" && seed >= 128)
  );
}

/** Preserve the ordinary issue witnesses; refusal cases isolate just the invalid store. */
function source(kind: Kind, seed: number): string {
  if (kind === "signed-conversion") {
    return `module Game;
let data: byte[512] = [;0];
let seed: byte = ${seed};
function main(): void {
  let a: word = seed & 511;
  let i: word = word(sword(sbyte(a)));
  data[i] = 42;
}
`;
  }
  const setup = `module Game;
let data: byte[8] = [;0];
let other: byte[8] = [;0];
let seed: ${kind === "signed" ? "sbyte" : "byte"} = 7;
let replacement: byte = 255;
let stop: byte = 0;
let k: byte = 3;
let choose: byte = 1;
`;
  const invalid = {
    unguarded: "data[seed] = 42;",
    weaker: "let c: byte = seed; if (c >= 9) { return; } data[c] = 42;",
    reassigned: "let c: byte = seed; if (c >= 8) { return; } c = replacement; data[c] = 42;",
    signed: "let c: sbyte = seed; if (c >= 8) { return; } data[c] = 42;",
    borrowed: "put(data, seed);",
  };
  if (
    kind === "unguarded" ||
    kind === "weaker" ||
    kind === "reassigned" ||
    kind === "signed" ||
    kind === "borrowed"
  ) {
    return `${setup}
${kind === "borrowed" ? "function put(rows: byte[], c: byte): void { rows[c] = 42; }" : ""}
function main(): void { ${invalid[kind]} }
`;
  }
  const functions =
    kind === "transitive"
      ? "function child(): void { other[k] = 1; }\nfunction touch(): void { child(); }"
      : kind === "clobber"
        ? "function touch(): void { other[k] = 1; }"
        : `function touch(): void { stop += 1; }
${kind === "indirect" ? "function disturb(): void { other[k] = 1; }" : ""}`;
  const index =
    kind === "guard"
      ? "let column: byte = seed;\n  if (column >= 8) { return; }"
      : "let ordinal: byte = seed;\n  if (ordinal >= 64) { return; }\n  let column: byte = ordinal >> 3;";
  const call =
    kind === "indirect"
      ? "let action: fn(): void = &touch;\n  if (choose != 0) { action = &disturb; }\n  action();"
      : "touch();";
  return `${setup}${functions}
function main(): void {
  for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }
  ${index}
  ${call}
  data[column] = 42;
}
`;
}

/** Resolve one startup phase from its public, stable encoded source identity. */
function startupAddress(labels: Map<string, number>, phase: string): number {
  const suffix = Buffer.from(phase).toString("hex");
  const matching = new Set(
    [...labels].filter(([label]) => label.endsWith(`_${suffix}`)).map(([, address]) => address),
  );
  expect([...matching], `one ${phase} entry`).toHaveLength(1);
  return [...matching][0]!;
}

/**
 * Locate terminal SEI/JMP blocks using both text and final binary bytes.
 * The jump may return to SEI or to the JMP immediately after it.
 * Matching the encoded destination avoids dependence on generated label names.
 */
function safetyEntries(artifacts: Pick<Artifacts, "assembly" | "labels" | "prg">): number[] {
  const labels = labelAddresses(artifacts.labels);
  const instructions = artifacts.assembly.split("\n").flatMap((line) => {
    const instruction = decodeLine(line, labels);
    return instruction === undefined ? [] : [instruction];
  });
  const load = artifacts.prg[0]! | (artifacts.prg[1]! << 8);
  return instructions.flatMap((instruction, position) => {
    const destination = instruction.address;
    if (
      instruction.mnemonic !== "jmp" ||
      instructions[position - 1]?.mnemonic !== "sei" ||
      destination === undefined
    )
      return [];
    return [destination, destination - 1].filter((entry) => {
      const offset = 2 + entry - load;
      return (
        artifacts.prg[offset] === 0x78 &&
        artifacts.prg[offset + 1] === 0x4c &&
        artifacts.prg[offset + 2] === (destination & 0xff) &&
        artifacts.prg[offset + 3] === destination >>> 8
      );
    });
  });
}

describe.sequential("terminal-block byte evidence", () => {
  it.each(["failure", "loop"] as const)(
    "should locate a terminal jump to %s in the PRG",
    (targetLabel) => {
      const destination = targetLabel === "failure" ? 0x3000 : 0x3001;
      expect(
        safetyEntries({
          assembly: `* = $3000
failure:
  sei
loop:
  jmp+2 ${targetLabel}
`,
          labels: "failure = $3000\nloop = $3001\n",
          prg: Buffer.from([0x00, 0x30, 0x78, 0x4c, destination & 0xff, destination >>> 8]),
        }),
      ).toEqual([0x3000]);
    },
  );
});

/** Independent expected input/output cases, including negative signed ordinals. */
const cases: readonly { readonly kind: Kind; readonly seed: number }[] = [
  ...[0, 7, 8, 255].map((seed) => ({ kind: "guard" as const, seed })),
  ...[0, 7, 8, 56, 63, 64, 255].map((seed) => ({ kind: "shift" as const, seed })),
  ...(["clobber", "transitive", "indirect"] as const).map((kind) => ({ kind, seed: 56 })),
  { kind: "unguarded", seed: 8 },
  { kind: "unguarded", seed: 255 },
  { kind: "weaker", seed: 8 },
  { kind: "reassigned", seed: 7 },
  { kind: "signed", seed: 255 },
  { kind: "borrowed", seed: 8 },
  { kind: "signed-conversion", seed: 255 },
  { kind: "signed-conversion", seed: 3 },
];

describe.sequential.each(optimizing)("bounds and register behavior in %s mode", (optimization) => {
  it.each(cases)(
    "should preserve $kind behavior for seed $seed",
    async ({ kind, seed }) => {
      const conversion = kind === "signed-conversion";
      const extent = conversion ? 512 : 8;
      const failure = fails(kind, seed);
      await withProfileProject(source(kind, seed), target, async (project) => {
        await writeFile(
          project,
          JSON.stringify({
            schemaVersion: 1,
            name: "proved-index-bounds-vice",
            sourceRoot: "src",
            entry: "Game",
            target,
            assetPaths: [],
            outDir: "out",
            optimization,
            boundsCheck: true,
          }),
        );
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        const main = linkedRoutine(artifacts, "main");
        const shown = `${kind}, seed ${seed}:\n${main.lines.join("\n")}`;
        const labels = labelAddresses(artifacts.labels);
        const data = globalAddress(labels, "data");
        const restoration = startupAddress(labels, "startup.restore");
        const safety = safetyEntries(artifacts);
        if (failure) expect(safety.length, shown).toBeGreaterThan(0);
        const started = await startVice(
          join(built.generation.directory, built.generation.primaryArtifact),
        );
        if ("kind" in started) throw new Error(`VICE qualification is Unknown: ${started.reason}`);
        const monitor = started.monitor;
        /** Arm the stop wait before allowing the emulated CPU to run. */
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
          const lowAddress = 0x100 + ((caller.sp + 1) & 0xff);
          const highAddress = 0x100 + ((caller.sp + 2) & 0xff);
          const low = (await monitor.readMemory(lowAddress, lowAddress))[0]!;
          const high = (await monitor.readMemory(highAddress, highAddress))[0]!;
          const callerReturn = ((low | (high << 8)) + 1) & 0xffff;
          const entryPorts = [...(await monitor.readMemory(0, 1))];
          await monitor.deleteCheckpoint(atEntry);
          const atMain = await monitor.setExecuteCheckpoint(main.entry);
          expect(await resume(), shown).toBe(main.entry);
          await monitor.deleteCheckpoint(atMain);
          await monitor.writeMemory(globalAddress(labels, "seed"), new Uint8Array([seed]));

          // Trace only program execution, not the initializer or monitor writes.
          const writes = new Map<number, number>();
          for (let index = 0; index < 8; index += 1)
            writes.set(await monitor.setAccessTracepoint(data + index, "store"), data + index);
          // Observe the whole larger array, not only the first eight bytes.
          // This detects any store even if a later write restores the zeros.
          const arrayTrace = conversion
            ? await monitor.setAccessTracepointRange(data, data + extent - 1, "store")
            : undefined;
          const invalidIndex = conversion
            ? 65535
            : kind === "signed"
              ? -1
              : kind === "reassigned"
                ? 255
                : seed;
          if (failure) {
            const invalidAddress = (data + invalidIndex) & 0xffff;
            writes.set(await monitor.setAccessTracepoint(invalidAddress, "store"), invalidAddress);
          }
          monitor.takeCheckpointHits();
          const atRestore = await monitor.setExecuteCheckpoint(restoration);
          for (const address of safety) await monitor.setExecuteCheckpoint(address);
          const destination = await resume();
          const hits = monitor.takeCheckpointHits();
          const touched = hits.flatMap((id) => {
            const address = writes.get(id);
            return address === undefined ? [] : [address];
          });

          if (failure) {
            expect(safety, shown).toContain(destination);
            expect(touched, `no store before a failed check:\n${shown}`).toEqual([]);
            expect([...(await monitor.readMemory(data, data + extent - 1))], shown).toEqual(
              Array(extent).fill(0),
            );
            if (conversion) {
              expect(
                hits.filter((id) => id === arrayTrace),
                shown,
              ).toHaveLength(0);
            }
            // Execute SEI and stop at the terminal JMP, proving IRQ masking too.
            await monitor.setExecuteCheckpoint(destination + 1);
            expect(await resume(), shown).toBe(destination + 1);
            expect((await monitor.readCpuRegisters()).p & 4, shown).toBe(4);
            return;
          }

          expect(destination, shown).toBe(restoration);
          if (conversion) {
            // Positive three stays positive through each cast, so only its
            // own element changes. Check every other byte as well.
            const expected = new Uint8Array(extent);
            expected[3] = 42;
            expect([...(await monitor.readMemory(data, data + extent - 1))], shown).toEqual([
              ...expected,
            ]);
            expect(touched, shown).toEqual([data + 3]);
            expect(
              hits.filter((id) => id === arrayTrace),
              shown,
            ).toHaveLength(1);
          } else {
            const limit = kind === "guard" ? 8 : 64;
            const index = kind === "guard" ? seed : seed >>> 3;
            const accepted = seed < limit;
            const expected = Array.from({ length: 8 }, (_, value) => value);
            if (accepted) expected[index] = 42;
            expect([...(await monitor.readMemory(data, data + 7))], shown).toEqual(expected);
            expect(touched, `store addresses and order:\n${shown}`).toEqual([
              ...Array.from({ length: 8 }, (_, value) => data + value),
              ...(accepted ? [data + index] : []),
            ]);
            const clobbers = ["clobber", "transitive", "indirect"].includes(kind);
            if (clobbers) {
              const other = globalAddress(labels, "other");
              expect([...(await monitor.readMemory(other, other + 7))], shown).toEqual(
                Array.from({ length: 8 }, (_, value) => (accepted && value === 3 ? 1 : 0)),
              );
            } else {
              const stop = globalAddress(labels, "stop");
              expect([...(await monitor.readMemory(stop, stop))], shown).toEqual([
                accepted ? 1 : 0,
              ]);
            }
          }
          await monitor.deleteCheckpoint(atRestore);
          await monitor.setExecuteCheckpoint(callerReturn);
          expect(await resume(), shown).toBe(callerReturn);
          const returned = await monitor.readCpuRegisters();
          expect(returned.sp, shown).toBe((caller.sp + 2) & 0xff);
          expect(returned.p & 0x0c, shown).toBe(caller.p & 0x0c);
          expect([...(await monitor.readMemory(0, 1))], shown).toEqual(entryPorts);
        } finally {
          await stopVice(started);
        }
      });
    },
    180_000,
  );
});
