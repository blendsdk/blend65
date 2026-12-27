import { buildProject } from "@blend65/compiler";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import {
  applyGdbInjection,
  prepareGdbInjection,
  startGdbVice,
  stopGdbVice,
} from "../rd05/gdb-vice-fixture.js";
import {
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { libraryEntry, libraryStartup } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
/** Where the program reports its sum, the byte it writes after that, and its ring. */
const [SUM, REPORTED, RING] = [0xc000, 0xc002, 0xc100];
/** KERNAL: NMI handler, its part for RESTORE only, and its warm start after RUN/STOP. */
const [NMI, RESTORE_ONLY, WARM_START] = [0xfe47, 0xfe56, 0xfe66];
/** BASIC waits for the next line here, after it has printed READY. */
const BASIC_READY = 0xa483;

/** Add up the passes; `pointer` also fills a ring whose 16-bit index needs a pointer in zero page. */
const source = (helper: boolean, pointer: boolean) => `module Game;
place(at: $C010) let sum: word; place(at: $C012) let passes: word;
${pointer ? "place(at: $C100) let ring: byte[512];" : ""}
${helper ? "let steps: byte;\nfunction step(): void { steps += 1; }" : ""}
function main(): void {
  sum = 0; passes = 0;
  while (true) {
    passes += 1;
    sum += passes;
    ${pointer ? "ring[passes & 511] = byte(passes);" : ""}
    ${helper ? "step(); step();" : ""}
    if (passes == 5000 || passes == 10000) { pokew($C000, sum); poke($C002, 1); }
  }
}`;
const total = (passes: number) => ((passes * (passes + 1)) / 2) & 0xffff;

async function word(monitor: ViceMonitor, address: number): Promise<number> {
  const [low = 0, high = 0] = await monitor.readMemory(address, address + 1);
  return low | (high << 8);
}

/** The KERNAL counts its timer interrupts here, highest byte first. */
async function clock(monitor: ViceMonitor): Promise<number> {
  const [high = 0, middle = 0, low = 0] = await monitor.readMemory(0xa0, 0xa2);
  return (high << 16) | (middle << 8) | low;
}

/** Stack pointer, decimal and interrupt flags, processor port, and the vectors $0314-$0319. */
async function machineState(monitor: ViceMonitor) {
  const { sp, p } = await monitor.readCpuRegisters();
  const port = [...(await monitor.readMemory(0x00, 0x01))];
  return { sp, flags: p & 0x0c, port, vectors: [...(await monitor.readMemory(0x0314, 0x0319))] };
}

/** Run one program from RUN to RUN/STOP+RESTORE, and return the state in which main started. */
async function journey(helper: boolean, pointer: boolean) {
  return withProfileProject(source(helper, pointer), PROFILE, async (project, root) => {
    const built = await buildProject({ project, optimization: "size" });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    const decisions = profileRecords(artifacts.costs.decisions);
    const selected = decisions.find(({ id }) => id === "size.whole-program")?.selectedCandidateId;
    expect(selected, "the short start-up").toMatch(/:dead-restore/u);
    const borrowed = profileRecords(artifacts.memory.intervals).filter(
      ({ addressSpaceId, id, start }) =>
        addressSpaceId === "cpu16" && Number(start) < 0x90 && !String(id).startsWith("platform."),
    );
    expect(borrowed.length > 0, "zero page borrowed from BASIC").toBe(pointer);

    const session = await startGdbVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      PROFILE,
      { injection: join(root, "keys"), script: join(root, "gdb"), log: join(root, "log") },
      false,
    );
    const { monitor } = session;
    const next = async () => {
      const stopped = monitor.waitForStop(60_000);
      await monitor.resume();
      return stopped;
    };
    const stopAt = async (address: number) => {
      const checkpoint = await monitor.setExecuteCheckpoint(address);
      expect(await next()).toBe(address);
      await monitor.deleteCheckpoint(checkpoint);
    };
    /** Press the real RESTORE key, alone or while RUN/STOP is held. */
    const restore = async (runStop: boolean) => {
      const matrix = Array.from({ length: 16 }, (_, line) => (runStop && line === 7 ? 0x80 : 0));
      await prepareGdbInjection(session, { matrix, restore: 1 });
      await applyGdbInjection(session);
    };
    try {
      await stopAt(libraryStartup(artifacts, "startup.entry"));
      const before = await machineState(monitor);
      expect(before).toMatchObject({ flags: 0, vectors: [0x31, 0xea, 0x66, 0xfe, 0x47, 0xfe] });
      await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
      const atMain = await machineState(monitor);
      // Only BASIC ROM is switched off: the program may use its memory.
      expect(before.port).toEqual([0x2f, 0x37]);
      expect(atMain).toEqual({ ...before, port: [0x2f, 0x36] });

      const started = await clock(monitor);
      await monitor.setStoreCheckpoint(REPORTED);
      await next();
      const halfway = await clock(monitor);
      expect(await word(monitor, SUM)).toBe(total(5000));
      expect(halfway, "timer interrupts while main runs").toBeGreaterThan(started);

      for (const address of [NMI, RESTORE_ONLY, WARM_START])
        await monitor.setExecuteCheckpoint(address);
      await restore(false);
      expect(await next()).toBe(NMI);
      const { a, x, y, sp } = await monitor.readCpuRegisters();
      const [status = 0] = await monitor.readMemory(0x0101 + sp, 0x0101 + sp);
      const interrupted = await word(monitor, 0x0102 + sp);
      expect(interrupted, "RESTORE interrupts the program itself").toBeLessThan(0xa000);
      const back = await monitor.setExecuteCheckpoint(interrupted);
      expect([await next(), await next()]).toEqual([RESTORE_ONLY, interrupted]);
      const resumed = await monitor.readCpuRegisters();
      expect(resumed).toMatchObject({ a, x, y, sp: sp + 3 });
      expect(resumed.p & 0xcf, "all flags").toBe(status & 0xcf);
      await monitor.deleteCheckpoint(back);
      await next();
      expect(await word(monitor, SUM)).toBe(total(10000));
      if (pointer) {
        const [last] = await monitor.readMemory(RING + (10000 & 511), RING + (10000 & 511));
        expect(last, "the ring after RESTORE").toBe(10000 & 0xff);
      }
      expect(await clock(monitor), "timer interrupts after RESTORE").toBeGreaterThan(halfway);

      await restore(true);
      expect([await next(), await next(), await next()]).toEqual([NMI, RESTORE_ONLY, WARM_START]);
      await stopAt(BASIC_READY);
      expect((await machineState(monitor)).vectors).toEqual(before.vectors);
      return atMain;
    } finally {
      await stopGdbVice(session);
    }
  });
}

describe.sequential("the short start-up of a program with only main", () => {
  it.each([
    ["memory outside the zero page", false],
    ["borrowed zero page", true],
  ])(
    "should start and run the program as one with a helper does, using %s",
    async (_memory, pointer) => {
      expect(await journey(false, pointer)).toEqual(await journey(true, pointer));
    },
    360_000,
  );
});
