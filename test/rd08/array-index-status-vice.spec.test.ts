import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { encodedLength } from "../rd04/routine-reader.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { linkedRoutine } from "./call-linkage-support.js";
import type { LinkedRoutine } from "./call-linkage-support.js";

const target = "c64-pal-prg-kernal-6581";
const source = `module Game;
place(at: $30FC) let data: byte[8] = [11, 23, 37, 49, 61, 73, 89, 101];
let seed: byte = 7;
function main(): void {
  asm_php();
  asm_sei();
  poke($C102, peek($C100) + $81);
  poke($C101, data[seed & 7]);
  asm_php();
  poke($C103, peek(peekw($C104)) & $41);
  asm_plp();
  asm_plp();
}
`;

/** Locate the stack operations at instruction boundaries without assuming nearby stores. */
function statusCheckpoints(prg: Buffer, main: LinkedRoutine) {
  let address = main.entry;
  let phpCount = 0;
  let saveStatus: number | undefined;
  let restoreStatus: number | undefined;
  for (const { address: origin, instruction } of main.decoded) {
    address = origin ?? address;
    if (instruction.mnemonic === "php") {
      phpCount += 1;
      if (phpCount === 2) saveStatus = address;
    }
    if (instruction.mnemonic === "plp" && saveStatus !== undefined) {
      restoreStatus = address;
      break;
    }
    address += encodedLength(instruction.text);
  }
  if (saveStatus === undefined || restoreStatus === undefined)
    throw new Error("Expected a second PHP and a following PLP in main");

  const loadAddress = prg.readUInt16LE(0);
  for (const [checkpoint, opcode, mnemonic] of [
    [saveStatus, 0x08, "PHP"],
    [restoreStatus, 0x28, "PLP"],
  ] as const) {
    const offset = checkpoint - loadAddress + 2;
    expect(offset, `${mnemonic} is inside the PRG payload`).toBeGreaterThanOrEqual(2);
    expect(prg[offset], `assembled ${mnemonic} at $${checkpoint.toString(16)}`).toBe(opcode);
  }
  return { saveStatus, restoreStatus };
}

describe.sequential("typed array indexing and explicit status saves in VICE", () => {
  it.each(["none", "size"] as const)(
    "should preserve what PHP observes when the typed array read crosses a page (%s)",
    async (optimization) => {
      await withProfileProject(source, target, async (project) => {
        const built = await buildProject({ project, optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        const main = linkedRoutine(artifacts, "main");
        const { saveStatus, restoreStatus } = statusCheckpoints(artifacts.prg, main);

        const started = await startVice(
          join(built.generation.directory, built.generation.primaryArtifact),
        );
        if ("kind" in started) throw new Error(`VICE qualification is Unknown: ${started.reason}`);
        const { monitor } = started;

        /** Arm the wait before resuming so a short instruction sequence cannot outrun it. */
        async function resumeTo(address: number, description: string): Promise<void> {
          const checkpoint = await monitor.setExecuteCheckpoint(address);
          const stopped = monitor.waitForStop(20_000);
          await monitor.resume();
          expect(await stopped, description).toBe(address);
          await monitor.deleteCheckpoint(checkpoint);
        }

        try {
          await resumeTo(main.entry, "stop at main before setting the input");
          // Seed the output bytes too, so an omitted store cannot pass on zero-filled RAM.
          await monitor.writeMemory(0xc100, new Uint8Array([0x80, 0xff, 0xff, 0xff]));

          await resumeTo(saveStatus, "stop at the second PHP before it changes SP");
          const { sp } = await monitor.readCpuRegisters();
          // PHP writes to $0100 + SP before decrementing SP. Supply that raw read address.
          await monitor.writeMemory(0xc104, new Uint8Array([sp, 0x01]));
          await resumeTo(restoreStatus, "stop at the first PLP after the status result store");

          const [data, sum, status] = await monitor.readMemory(0xc101, 0xc103);
          expect(data, "byte at $30FC + 7").toBe(0x65);
          expect(sum, "low byte of $80 + $81").toBe(0x01);
          // The sum sets C and V. In the original address calculation, the high-byte
          // addition $30 + $00 + 1 clears both. The explicit PHP and raw stack read
          // make this difference observable; ordinary arithmetic does not promise flags.
          expect(status, "carry and overflow saved by the second PHP").toBe(0x00);
        } finally {
          await stopVice(started);
        }
      });
    },
    180_000,
  );
});
