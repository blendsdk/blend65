import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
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
const ROUTINE = "src/game.blend::Game.computeRemainder";
const EXPRESSION = "peekw($C004) % peekw($C006)";
const READY = 0xc001;
const DONE = 0xc002;
const DIVIDEND = 0xc004;
const DIVISOR = 0xc006;
const RESULT = 0xc008;
const SENTINEL = Uint8Array.of(0xad, 0xde);
const JSR = 0x20;
const SEI = 0x78;
const JMP_ABSOLUTE = 0x4c;
const INTERRUPT_DISABLE = 0x04;

const SOURCE = `module Game;
place(at: $C008) let result: word;

function computeRemainder(): void {
  result = ${EXPRESSION};
}

function main(): void {
  poke($C001, 1);
  computeRemainder();
  poke($C002, 1);
}`;

/** Resolve the linked stop and divider call through source attribution and raw PRG bytes. */
function linkedSites(artifacts: LibraryArtifacts) {
  const wanted = profileSpan(SOURCE, EXPRESSION);
  const sourceIndex = profileRecords(artifacts.debug.sources).findIndex(
    ({ path }) => path === wanted.sourceId,
  );
  const functionIndex = profileRecords(artifacts.debug.functions).findIndex(
    ({ qualifiedName }) => qualifiedName === ROUTINE,
  );
  expect(sourceIndex, "Published remainder source").toBeGreaterThanOrEqual(0);
  expect(functionIndex, "Published remainder routine").toBeGreaterThanOrEqual(0);

  const addresses = new Set<number>();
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
      throw new TypeError("Expected a linked address for a remainder range");
    }
    addresses.add(start);
  }

  const startsWith = (opcode: number) =>
    [...addresses].filter((start) => libraryBytes(artifacts, start, 1)[0] === opcode);
  // Find SEI without looking at the jump target, so incorrect loop bytes still reach the oracle.
  const stops = startsWith(SEI);
  const calls = startsWith(JSR);
  expect(stops, "One safety stop attributed to the remainder").toHaveLength(1);
  expect(calls, "One divider call attributed to the remainder").toHaveLength(1);
  const [stop] = stops;
  const [call] = calls;
  if (stop === undefined || call === undefined) throw new Error("Missing linked remainder sites");

  const labels = [...artifacts.labels.matchAll(/^\s*\S+\s*=\s*\$([0-9a-f]+)/gimu)];
  expect(
    labels.some((label) => Number.parseInt(label[1]!, 16) === stop),
    "The source-owned stop has a linked entry label",
  ).toBe(true);
  const instructionOffset = 2 + call - artifacts.prg.readUInt16LE(0);
  const divider = artifacts.prg.readUInt16LE(instructionOffset + 1);
  return { stop, call, divider, routine: libraryEntry(artifacts, ROUTINE) };
}

/** Resume until the expected checkpoint and return every access recorded before it. */
async function observe(
  monitor: ViceMonitor,
  checkpoint: number,
  description: string,
  address?: number,
): Promise<readonly number[]> {
  const [pc] = await Promise.all([monitor.waitForStop(), monitor.resume()]);
  if (address !== undefined) expect(pc, description).toBe(address);
  const hits = monitor.takeCheckpointHits();
  expect(hits.at(-1), description).toBe(checkpoint);
  return hits.slice(0, -1);
}

/** Read the continuation PC from the hardware stack; JSR pushes one less than that PC. */
async function continuation(monitor: ViceMonitor, sp: number): Promise<number> {
  const lowAddress = 0x100 + ((sp + 1) & 0xff);
  const highAddress = 0x100 + ((sp + 2) & 0xff);
  const [low] = await monitor.readMemory(lowAddress, lowAddress);
  const [high] = await monitor.readMemory(highAddress, highAddress);
  return (((high! << 8) | low!) + 1) & 0xffff;
}

/** Run one divisor against the linked PRG with the divider, stop, and caller all watched. */
async function runRemainder(
  prgPath: string,
  sites: ReturnType<typeof linkedSites>,
  divisor: 0x0000 | 0x0100,
): Promise<void> {
  const runtime = await startVice(prgPath, 100_000_000, PROFILE);
  if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
  const { monitor } = runtime;
  try {
    const ready = await monitor.setStoreCheckpoint(READY);
    expect(await observe(monitor, ready, "Ready marker")).toEqual([]);
    await monitor.deleteCheckpoint(ready);
    await monitor.writeMemory(DIVIDEND, Uint8Array.of(0x34, 0x12));
    await monitor.writeMemory(DIVISOR, Uint8Array.of(divisor & 0xff, divisor >> 8));
    await monitor.writeMemory(RESULT, SENTINEL);
    await monitor.writeMemory(DONE, Uint8Array.of(0));

    const dividendReads = [
      await monitor.setAccessTracepoint(DIVIDEND, "load"),
      await monitor.setAccessTracepoint(DIVIDEND + 1, "load"),
    ];
    const divisorReads = [
      await monitor.setAccessTracepoint(DIVISOR, "load"),
      await monitor.setAccessTracepoint(DIVISOR + 1, "load"),
    ];
    const publish = await monitor.setAccessTracepointRange(RESULT, RESULT + 1, "store");
    const entry = await monitor.setExecuteCheckpoint(sites.routine);
    const divide = await monitor.setExecuteCheckpoint(sites.divider);
    const stop = await monitor.setExecuteCheckpoint(sites.stop);
    const loop = await monitor.setExecuteCheckpoint(sites.stop + 1);
    const done = await monitor.setStoreCheckpoint(DONE);
    expect(await observe(monitor, entry, "Remainder routine entry", sites.routine)).toEqual([]);
    await monitor.deleteCheckpoint(entry);
    const { sp: entrySp } = await monitor.readCpuRegisters();
    const caller = await continuation(monitor, entrySp);
    const returned = await monitor.setExecuteCheckpoint(caller);

    const reads =
      divisor === 0x0000
        ? await observe(monitor, stop, "Zero reaches SEI before division or return", sites.stop)
        : await observe(monitor, divide, "$0100 reaches the linked divider", sites.divider);
    expect(reads, "Only four operand reads before division or the stop").toHaveLength(4);
    // The expression fixes operand order, not the order of the two RAM reads within a word.
    expect(new Set(reads.slice(0, 2)), "Dividend is read first").toEqual(new Set(dividendReads));
    expect(new Set(reads.slice(2)), "Divisor is read second").toEqual(new Set(divisorReads));
    expect(await monitor.readMemory(RESULT, RESULT + 1), "Result is not yet published").toEqual(
      SENTINEL,
    );

    if (divisor === 0x0100) {
      const { sp } = await monitor.readCpuRegisters();
      expect(await continuation(monitor, sp), "The source-attributed JSR called the divider").toBe(
        sites.call + 3,
      );
      await monitor.deleteCheckpoint(publish);
      expect(await observe(monitor, returned, "Nonzero returns to the caller", caller)).toEqual([]);
      expect(await observe(monitor, done, "Nonzero caller completion")).toEqual([]);
      expect(await monitor.readMemory(RESULT, RESULT + 1), "$1234 % $0100").toEqual(
        Uint8Array.of(0x34, 0x00),
      );
      return;
    }

    expect((await monitor.readCpuRegisters()).sp, "Stack pointer at SEI").toBe(entrySp);
    expect(await continuation(monitor, entrySp), "Caller return address at SEI").toBe(caller);
    // Keep SEI armed: jumping back to SEI must fail instead of looking like a JMP self-loop.
    // An interrupt already in flight can use free stack bytes without changing the live return link.
    for (const description of ["SEI reaches JMP", "JMP reaches itself"]) {
      expect(await observe(monitor, loop, description, sites.stop + 1)).toEqual([]);
      const { p, sp } = await monitor.readCpuRegisters();
      expect(p & INTERRUPT_DISABLE, "Maskable IRQs disabled at JMP").toBe(INTERRUPT_DISABLE);
      expect(sp, "Stack pointer at JMP").toBe(entrySp);
      expect(await continuation(monitor, sp), "Caller return address at JMP").toBe(caller);
    }
    expect(await monitor.readMemory(RESULT, RESULT + 1), "Unchanged result sentinel").toEqual(
      SENTINEL,
    );
    expect(await monitor.readMemory(DONE, DONE), "Caller never writes completion").toEqual(
      Uint8Array.of(0),
    );
  } finally {
    await stopVice(runtime);
  }
}

it("checks both divisor bytes before running a word remainder or publishing its result", async () => {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({
      project,
      optimization: "none",
      boundsCheck: false,
      divisionZeroCheck: true,
    });
    if (built.kind !== "success") {
      throw new Error(`Checked public ACME build failed: ${JSON.stringify(built.diagnostics)}`);
    }
    const artifacts = await readProfileArtifacts(built);
    const sites = linkedSites(artifacts);
    const loop = sites.stop + 1;
    // Still run the native checkpoints if the linked jump bytes are wrong.
    expect
      .soft(libraryBytes(artifacts, sites.stop, 4), "Linked safety stop bytes")
      .toEqual([SEI, JMP_ABSOLUTE, loop & 0xff, loop >> 8]);

    const { directory, primaryArtifact } = built.generation;
    const prgPath = join(directory, primaryArtifact);
    await runRemainder(prgPath, sites, 0x0100);
    await runRemainder(prgPath, sites, 0x0000);
  });
}, 120_000);
