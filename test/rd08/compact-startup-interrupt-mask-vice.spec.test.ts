import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import {
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { builtAs } from "../rd05/selection-evidence.js";
import { libraryEntry, libraryStartup, withLibraryVice } from "../rd05/source-library-fixture.js";

const SOURCE = `module Game;
let data: byte[8] = [;0];
let seed: byte = 7;
let stop: byte = 0;
function touch(): void { stop += 1; }
function main(): void {
  for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }
  let ordinal: byte = seed;
  if (ordinal >= 64) { return; }
  let column: byte = ordinal >> 3;
  touch();
  data[column] = 42;
}
`;

const PROFILE = "c64-pal-prg-kernal-6581";
const BOOTSTRAP = 0xc000;
const DECIMAL = 0x08;
const INTERRUPT_DISABLE = 0x04;

/** Report each flag separately without preventing the other incoming mask from running. */
function expectStatus(at: string, actual: number, expected: number): void {
  expect.soft(actual & DECIMAL, `${at}: decimal flag (D)`).toBe(expected & DECIMAL);
  expect
    .soft(actual & INTERRUPT_DISABLE, `${at}: interrupt-disable flag (I)`)
    .toBe(expected & INTERRUPT_DISABLE);
}

/** Read the live SYS return address. The 6502 pulls low byte first and adds one on RTS. */
async function sysReturnPc(monitor: ViceMonitor, sp: number): Promise<number> {
  const lowAddress = 0x0100 | ((sp + 1) & 0xff);
  const highAddress = 0x0100 | ((sp + 2) & 0xff);
  const [low] = await monitor.readMemory(lowAddress, lowAddress);
  const [high] = await monitor.readMemory(highAddress, highAddress);
  if (low === undefined || high === undefined) throw new Error("Missing SYS return address");
  return ((low | (high << 8)) + 1) & 0xffff;
}

test("compact startup passes the incoming IRQ mask to main and restores SYS status", async () => {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: "size", boundsChecks: true });
    if (built.kind !== "success") {
      throw new Error(`Expected a successful build: ${JSON.stringify(built.diagnostics)}`);
    }
    const artifacts = await readProfileArtifacts(built);
    const decisions = profileRecords(artifacts.costs.decisions).filter(
      ({ id }) => id === "size.whole-program",
    );
    expect(decisions, "whole-program size decision").toHaveLength(1);
    const [decision] = decisions;
    expect(decision?.mode).toBe("size");
    const selected = decision?.selectedCandidateId;
    if (typeof selected !== "string") throw new Error("Missing selected size candidate ID");
    // The later steps put their own names behind that of the short start-up.
    expect(selected).toMatch(builtAs("closed:original:compact-looped"));

    const startup = libraryStartup(artifacts, "startup.entry");
    const main = libraryEntry(artifacts, "src/game.blend::Game.main");
    expect(startup, "SYS startup entry").toBe(0x080d);

    for (const interruptDisabled of [false, true]) {
      const control = `incoming I=${interruptDisabled ? 1 : 0}`;
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        const original = await monitor.readMemory(startup, startup + 2);
        const restoreEntry: number[] = [];
        for (const [offset, byte] of original.entries()) {
          const address = startup + offset;
          // LDA #byte; STA address
          restoreEntry.push(0xa9, byte, 0x8d, address & 0xff, address >>> 8);
        }
        const flagsSetup = BOOTSTRAP + restoreEntry.length;
        await monitor.writeMemory(
          BOOTSTRAP,
          Uint8Array.of(
            ...restoreEntry,
            0xf8, // SED
            interruptDisabled ? 0x78 : 0x58, // SEI or CLI
            0x4c,
            startup & 0xff,
            startup >>> 8, // JMP startup
          ),
        );
        await monitor.writeMemory(startup, Uint8Array.of(0x4c, BOOTSTRAP & 0xff, BOOTSTRAP >>> 8));

        // The CPU has put the original entry back before we arm its checkpoint.
        await stopAt(flagsSetup);
        expect(await monitor.readMemory(startup, startup + 2), "restored entry bytes").toEqual(
          original,
        );
        await stopAt(startup);
        const incoming = await monitor.readCpuRegisters();
        expectStatus(
          `${control}, startup entry`,
          incoming.p,
          DECIMAL | (interruptDisabled ? INTERRUPT_DISABLE : 0),
        );
        const returnPc = await sysReturnPc(monitor, incoming.sp);

        await stopAt(main);
        const mainEntry = await monitor.readCpuRegisters();
        expectStatus(`${control}, main entry`, mainEntry.p, incoming.p & INTERRUPT_DISABLE);

        await stopAt(returnPc);
        const returned = await monitor.readCpuRegisters();
        expectStatus(`${control}, after SYS returns`, returned.p, incoming.p);
        expect.soft(returned.sp, `${control}, SP after SYS returns`).toBe((incoming.sp + 2) & 0xff);
      });
    }
  });
}, 120_000);
