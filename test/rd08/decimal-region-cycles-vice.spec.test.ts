import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { libraryStartup, withLibraryVice } from "../rd05/source-library-fixture.js";
import {
  calibrateClock,
  CALIBRATION_CLOCKS,
  clock,
  prepareClock,
  settleVideo,
} from "./calibrated-clock.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const PATH = "program.entry-to-return";

// Keep the runtime operands and eight-trip word loop identical to the host witness.
const SOURCE = `module Game;
place(at: $C100) let cells: byte[8];
function main(): void {
  asm_sei();
  poke($C280, bcd_add(peek($C300), peek($C301)));
  poke($C281, bcd_sub(peek($C302), peek($C303)));
  pokew($C282, bcd_add(peekw($C304), peekw($C306)));
  pokew($C284, bcd_sub(peekw($C308), peekw($C30A)));
  for (let i: word = 0; i < 8; i += 1) { cells[i] = 7; }
}
`;

it.sequential(
  "should calibrate the uninterrupted CIA clock across timer-A rollovers",
  async () => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: "none" });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await prepareClock(monitor);
        const entry = libraryStartup(artifacts, "startup.entry");
        await settleVideo(monitor, stopAt, entry);
        expect(await calibrateClock(monitor, stopAt, entry)).toBe(CALIBRATION_CLOCKS);
      });
    });
  },
  60_000,
);

const CASES = [
  {
    name: "byte wrap and word decimal carry/borrow",
    input: [0x99, 0x01, 0x00, 0x01, 0x99, 0x12, 0x01, 0x00, 0x00, 0x12, 0x01, 0x00],
    expected: [0x00, 0x99, 0x00, 0x13, 0x99, 0x11],
  },
  {
    name: "ordinary byte arithmetic and word wrap",
    input: [0x45, 0x27, 0x72, 0x27, 0x99, 0x99, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00],
    expected: [0x72, 0x45, 0x00, 0x00, 0x99, 0x99],
  },
];

// Each operation owns its carry input. The expected bytes come from decimal
// arithmetic modulo 100/10,000, not from another compiler mode's output.
it.sequential.each(["none", "balanced", "speed", "size"] as const)(
  "should match decimal results and the complete entry-to-return bound in serial VICE in %s",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project) => {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      for (const sample of CASES) {
        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await prepareClock(monitor);
          await settleVideo(monitor, stopAt, libraryStartup(artifacts, "startup.entry"));
          const entry = await monitor.readCpuRegisters();
          const lowAddress = 0x100 + ((entry.sp + 1) & 0xff);
          const highAddress = 0x100 + ((entry.sp + 2) & 0xff);
          const low = await monitor.readMemory(lowAddress, lowAddress);
          const high = await monitor.readMemory(highAddress, highAddress);
          const returnedTo = (low[0]! + high[0]! * 0x100 + 1) & 0xffff;
          await monitor.writeMemory(0xc300, Uint8Array.from(sample.input));
          await monitor.writeMemory(0xc27f, new Uint8Array(8).fill(0xa5));
          await monitor.writeMemory(0xc0ff, new Uint8Array(10).fill(0xa5));
          const before = await clock(monitor);
          await stopAt(returnedTo);
          const measured = (before - (await clock(monitor)) + 0x100000000) % 0x100000000;
          expect(measured).toBeGreaterThan(0);
          expect(await monitor.readMemory(0xc27f, 0xc286), sample.name).toEqual(
            Uint8Array.of(0xa5, ...sample.expected, 0xa5),
          );
          expect(await monitor.readMemory(0xc0ff, 0xc108)).toEqual(
            Uint8Array.of(0xa5, 7, 7, 7, 7, 7, 7, 7, 7, 0xa5),
          );
          expect((await monitor.readCpuRegisters()).sp).toBe((entry.sp + 2) & 0xff);
          const entries = profileRecords(artifacts.costs.entries).filter(
            (row) => row.kind === "cycles" && row.pathId === PATH,
          );
          expect(entries).toHaveLength(1);
          const cycles = profileRecord(entries[0]!.cycles);
          expect(profileRecord(artifacts.costs.totals).pathCycles).toEqual([
            { pathId: PATH, cycles },
          ]);
          console.info(`${optimization}/${sample.name}: entry-to-return=${measured}`);
          // A soft failure still fails this test, while allowing both independently
          // seeded decimal cases to execute on a compiler with missing timing proof.
          expect
            .soft(cycles.kind, `${sample.name}: the decimal/loop path must be known`)
            .toMatch(/^(exact|range)$/u);
          if (cycles.kind === "exact" || cycles.kind === "range") {
            const bound = cycles.kind === "exact" ? cycles.value : cycles.maximum;
            expect(bound, `${sample.name}: the bound must equal measured foreground clocks`).toBe(
              measured,
            );
            if (cycles.kind === "range") {
              expect(cycles.minimum).toBeGreaterThan(0);
              expect(cycles.minimum).toBeLessThanOrEqual(measured);
            }
          }
        });
      }
    });
  },
  180_000,
);
