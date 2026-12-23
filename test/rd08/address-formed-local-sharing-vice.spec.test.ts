import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { withProfileProject } from "../rd05/profile-fixture.js";

/**
 * Locals whose address is used must still compute exactly what the source
 * says, whether or not they share a home. Each program runs once in each
 * mode from seeded inputs, and every output byte is compared with the result
 * worked out from the source's own arithmetic: bytes wrap at 256. When the
 * first local's address is kept and read after the second local is written,
 * a shared home would output the second value twice.
 *
 * The programs are the same as in the storage checks, so the values checked
 * here are those of the builds whose storage is counted there.
 */

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "speed", "balanced"] as const;
type Mode = (typeof MODES)[number];

/** `RUN` executes the program's `SYS 2061`, so its first instruction is at `$080D`. */
const PROGRAM_ENTRY = 0x080d;
/** BASIC's SYS handler continues here, at the first instruction after the program returns. */
const BASIC_SYS_RETURN = 0xe147;
const INPUT_ADDRESS = 0xc000;
const OUTPUT_ADDRESS = 0xc100;
const OUTPUT_LENGTH = 0x10;
/** Output bytes the program never writes keep this value. */
const UNTOUCHED = 0xee;

/** Sixteen different input bytes; an odd step visits every byte value once per 256. */
const INPUT = Uint8Array.from({ length: 16 }, (_, index) => (index * 0x47 + 0x1d) & 0xff);
const b = (offset: number) => INPUT[offset]!;
const byte = (value: number) => value & 0xff;

function program(body: string): string {
  return `module Game;\n${body}\nfunction main(): void { work(); }`;
}

/** Both programs write `first` to `$C100` and `second` to `$C101`, nothing else. */
function expected(): number[] {
  const bytes = new Array<number>(OUTPUT_LENGTH).fill(UNTOUCHED);
  bytes[0] = byte(b(0) + 1);
  bytes[1] = byte(b(1) + 2);
  return bytes;
}

const CASES: readonly { readonly name: string; readonly source: string }[] = [
  {
    name: "two address-formed locals that share one home",
    source: program(`function work(): void {
  let first: byte = peek($C000) + 1;
  poke($C100, peek(&first));
  let second: byte = peek($C001) + 2;
  poke($C101, peek(&second));
}`),
  },
  {
    name: "a local whose stored address is read after the next local",
    source: program(`function work(): void {
  let first: byte = peek($C000) + 1;
  let where: word = &first;
  let second: byte = peek($C001) + 2;
  poke($C101, peek(&second));
  poke($C100, peek(where));
}`),
  },
];

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    const stopped = monitor.waitForStop(30_000);
    await monitor.resume();
    expect(await stopped).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/** Build one program, run it once from seeded inputs, and read its outputs. */
async function run(source: string, mode: Mode): Promise<number[]> {
  return withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: mode });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const runtime = await startVice(
      join(built.generation.directory, built.generation.primaryArtifact),
      100_000_000,
      PROFILE,
      false,
      false,
    );
    if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
    const { monitor } = runtime;
    try {
      await stopAt(monitor, PROGRAM_ENTRY);
      await monitor.writeMemory(INPUT_ADDRESS, INPUT);
      await monitor.writeMemory(OUTPUT_ADDRESS, new Uint8Array(OUTPUT_LENGTH).fill(UNTOUCHED));
      await stopAt(monitor, BASIC_SYS_RETURN);
      return Array.from(
        await monitor.readMemory(OUTPUT_ADDRESS, OUTPUT_ADDRESS + OUTPUT_LENGTH - 1),
      );
    } finally {
      await stopVice(runtime);
    }
  });
}

/** Format bytes for a readable failure message. */
function hex(bytes: readonly number[]): string[] {
  return bytes.map((value) => value.toString(16).padStart(2, "0"));
}

describe.sequential("values of address-formed locals in PAL 6581 VICE", () => {
  for (const { name, source } of CASES) {
    describe.each(MODES)(`${name} in %s`, (mode) => {
      let observed: number[] = [];
      beforeAll(async () => {
        observed = await run(source, mode);
      }, 180_000);

      it("should produce exactly the values the source defines", () => {
        expect(hex(observed)).toEqual(hex(expected()));
      });
    });
  }
});
