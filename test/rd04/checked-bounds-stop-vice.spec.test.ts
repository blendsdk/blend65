import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import {
  profileRecord,
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import type { LibraryArtifacts } from "../rd05/source-library-fixture.js";
import { libraryBytes, libraryEntry } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const BASE = 0x4801;
const EXTENT = 8;
const READY = 0xc001;
const DONE = 0xc002;
const INPUT = 0xc006;
const SAMPLE = "src/game.blend::Game.sample";
const SEI = 0x78;
const JMP_ABSOLUTE = 0x4c;
const INTERRUPT_DISABLE = 0x04;
const GUARDS_AND_DATA = Uint8Array.of(0x39, 0x10, 0x21, 0x32, 0x43, 0x54, 0x65, 0x76, 0x87, 0x6b);

const SOURCE = `module Game;
place(at: $4801) let buffer: byte[8];

function sample(data: byte[8], index: sword): void {
  data[index] = $a5;
}

function main(): void {
  poke($C001, 1);
  let selector: byte = peek($C006);
  let index: sword = 7;
  if (selector == $ff) {
    index = -1;
  }
  if (selector == 8) {
    index = 8;
  }
  sample(buffer, index);
  poke($C002, 1);
}`;

/** Build the same public checked fixture for the linked-byte and execution assertions. */
async function withCheckedBuild(
  inspect: (artifacts: LibraryArtifacts, prgPath: string) => Promise<void>,
): Promise<void> {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({
      project,
      optimization: "none",
      boundsCheck: true,
      divisionZeroCheck: false,
    });
    if (built.kind !== "success") {
      throw new Error(`Checked public ACME build failed: ${JSON.stringify(built.diagnostics)}`);
    }
    const { directory, primaryArtifact } = built.generation;
    await inspect(await readProfileArtifacts(built), join(directory, primaryArtifact));
  });
}

/** Resolve the linked stop for the indexed store without using the JMP operand to find it. */
function checkedStopEntry(artifacts: LibraryArtifacts): number {
  const wanted = profileSpan(SOURCE, "data[index]");
  const sourceIndex = profileRecords(artifacts.debug.sources).findIndex(
    ({ path }) => path === wanted.sourceId,
  );
  const functionIndex = profileRecords(artifacts.debug.functions).findIndex(
    ({ qualifiedName }) => qualifiedName === SAMPLE,
  );
  expect(sourceIndex, "Published source for the checked store").toBeGreaterThanOrEqual(0);
  expect(functionIndex, "Published routine for the checked store").toBeGreaterThanOrEqual(0);

  const entries = new Set<number>();
  const loadAddress = artifacts.prg.readUInt16LE(0);
  for (const range of profileRecords(artifacts.debug.ranges)) {
    const owner = profileRecord(range.owner);
    if (owner.kind !== "function" || owner.functionIndex !== functionIndex) continue;
    const origin = profileRecord(range.origin);
    const attributedSpan = origin.kind === "source" ? origin.span : origin.sourceSpan;
    if (attributedSpan === undefined || attributedSpan === null) continue;
    const { sourceIndex: index, startByte, endByte } = profileRecord(attributedSpan);
    if (
      index !== sourceIndex ||
      typeof startByte !== "number" ||
      typeof endByte !== "number" ||
      startByte > wanted.start ||
      endByte < wanted.end
    ) {
      continue;
    }

    const { start } = profileRecord(range.machine);
    if (typeof start !== "number" || !Number.isInteger(start)) {
      throw new TypeError("Expected a linked address for a checked store range");
    }
    // SEI and JMP can occupy separate debug ranges. The linked bytes are adjacent.
    const offset = 2 + start - loadAddress;
    if (
      offset >= 2 &&
      artifacts.prg[offset] === SEI &&
      artifacts.prg[offset + 1] === JMP_ABSOLUTE
    ) {
      entries.add(start);
    }
  }
  expect(entries.size, "One linked safety stop attributed to data[index]").toBe(1);
  const [entry] = entries;
  if (entry === undefined) throw new Error("Missing linked safety stop");
  const labels = [...artifacts.labels.matchAll(/^\s*\S+\s*=\s*\$([0-9a-f]+)/gimu)];
  expect(
    labels.some((label) => Number.parseInt(label[1]!, 16) === entry),
    "The source-owned stop has a linked entry label",
  ).toBe(true);
  return entry;
}

/** Resume with the existing checkpoints armed and account for every intervening hit. */
async function observe(
  monitor: ViceMonitor,
  checkpoint: number,
  accesses: readonly number[] = [],
  address?: number,
): Promise<void> {
  const [pc] = await Promise.all([monitor.waitForStop(), monitor.resume()]);
  if (address !== undefined) expect(pc, "Next stopped CPU address").toBe(address);
  expect(monitor.takeCheckpointHits(), "Accesses before the expected stop").toEqual([
    ...accesses,
    checkpoint,
  ]);
}

/** Read the JSR return address without assuming where the compiler places the caller. */
async function callerContinuation(monitor: ViceMonitor, sp: number): Promise<number> {
  const lowAddress = 0x100 + ((sp + 1) & 0xff);
  const highAddress = 0x100 + ((sp + 2) & 0xff);
  const [low] = await monitor.readMemory(lowAddress, lowAddress);
  const [high] = await monitor.readMemory(highAddress, highAddress);
  // JSR pushes the address just before the instruction that RTS resumes.
  return (((high! << 8) | low!) + 1) & 0xffff;
}

/** Stop at the borrowed routine with the selector consumed and both guards watched. */
async function withStoreAttempt(
  selector: number,
  inspect: (
    monitor: ViceMonitor,
    artifacts: LibraryArtifacts,
    attempt: {
      readonly guardedStore: number;
      readonly caller: number;
      readonly returned: number;
      readonly done: number;
      readonly entrySp: number;
    },
  ) => Promise<void>,
): Promise<void> {
  await withCheckedBuild(async (artifacts, prgPath) => {
    const runtime = await startVice(prgPath, 100_000_000, PROFILE);
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    const { monitor } = runtime;
    try {
      const ready = await monitor.setStoreCheckpoint(READY);
      await observe(monitor, ready);
      await monitor.deleteCheckpoint(ready);
      await monitor.writeMemory(BASE - 1, GUARDS_AND_DATA);
      await monitor.writeMemory(INPUT, Uint8Array.of(selector));
      await monitor.writeMemory(DONE, Uint8Array.of(0));

      const indexLoad = await monitor.setAccessTracepoint(INPUT, "load");
      await monitor.setAccessTracepointRange(BASE - 1, BASE + EXTENT, "load");
      const guardedStore = await monitor.setAccessTracepointRange(BASE - 1, BASE + EXTENT, "store");
      const entryAddress = libraryEntry(artifacts, SAMPLE);
      const entry = await monitor.setExecuteCheckpoint(entryAddress);
      await observe(monitor, entry, [indexLoad], entryAddress);
      await monitor.deleteCheckpoint(entry);

      const { sp: entrySp } = await monitor.readCpuRegisters();
      const caller = await callerContinuation(monitor, entrySp);
      const returned = await monitor.setExecuteCheckpoint(caller);
      const done = await monitor.setStoreCheckpoint(DONE);
      await inspect(monitor, artifacts, { guardedStore, caller, returned, done, entrySp });
    } finally {
      await stopVice(runtime);
    }
  });
}

describe.sequential("C64 checked bounds safety stop", () => {
  it("links exactly one SEI followed by an absolute JMP to itself", async () => {
    await withCheckedBuild(async (artifacts) => {
      const entry = checkedStopEntry(artifacts);
      const loop = entry + 1;
      // These four 6510 instruction bytes cost two clocks on entry and three per loop turn.
      // Neither instruction touches writable storage or the hardware stack.
      expect(libraryBytes(artifacts, entry, 4), "Linked safety stop bytes").toEqual([
        SEI,
        JMP_ABSOLUTE,
        loop & 0xff,
        loop >> 8,
      ]);
    });
  }, 120_000);

  it.each([
    { index: -1, selector: 0xff },
    { index: EXTENT, selector: EXTENT },
  ])(
    "stops before memory access and never resumes the caller for index $index",
    async ({ selector }) => {
      await withStoreAttempt(selector, async (monitor, artifacts, { caller, entrySp }) => {
        const entry = checkedStopEntry(artifacts);
        const loop = entry + 1;
        const enterStop = await monitor.setExecuteCheckpoint(entry);
        const loopStop = await monitor.setExecuteCheckpoint(loop);

        await observe(monitor, enterStop, [], entry);
        expect((await monitor.readCpuRegisters()).sp, "Stack pointer at SEI").toBe(entrySp);
        expect(await callerContinuation(monitor, entrySp), "Return address at SEI").toBe(caller);
        await observe(monitor, loopStop, [], loop);
        const stack = await monitor.readMemory(0x0100, 0x01ff);

        // Keep both execution stops armed so a jump back to SEI cannot masquerade as a self-loop.
        for (let turn = 0; turn <= 2; turn++) {
          if (turn > 0) await observe(monitor, loopStop, [], loop);
          const { p, sp } = await monitor.readCpuRegisters();
          expect(p & INTERRUPT_DISABLE, "Maskable IRQs disabled at JMP").toBe(INTERRUPT_DISABLE);
          expect(sp, "Stack pointer at JMP").toBe(entrySp);
        }
        expect(
          await monitor.readMemory(0x0100, 0x01ff),
          "Stack page across JMP iterations",
        ).toEqual(stack);
        expect(await monitor.readMemory(BASE - 1, BASE + EXTENT), "Guards and array").toEqual(
          GUARDS_AND_DATA,
        );
        expect(await monitor.readMemory(DONE, DONE), "Caller completion marker").toEqual(
          Uint8Array.of(0),
        );
      });
    },
    120_000,
  );

  it("writes only the last element and returns for the highest valid index", async () => {
    await withStoreAttempt(
      EXTENT - 1,
      async (monitor, _artifacts, { guardedStore, caller, returned, done }) => {
        await observe(monitor, returned, [guardedStore], caller);
        const expected = GUARDS_AND_DATA.slice();
        expected[EXTENT] = 0xa5;
        expect(await monitor.readMemory(BASE - 1, BASE + EXTENT), "Guards and array").toEqual(
          expected,
        );
        await observe(monitor, done);
      },
    );
  }, 120_000);
});
