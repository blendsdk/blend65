import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import {
  libraryEntry,
  libraryFunctionBytes,
  withLibraryVice,
} from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
/** Both branch outcomes cover every combination of zero and maximum field values. */
const INPUTS = [0, 255].flatMap((a) =>
  [0, 1, 128, 255].flatMap((b) => [0, 255].map((c) => ({ a, b, c }))),
);
/** Only the selected arm writes, and reading through a const parameter preserves the record. */
const LIBRARIES = {
  RAM: `module Library;
export struct Rec { a: byte; b: byte; c: byte; }
export function select(r: const Rec): void {
  if (r.b == 0) { poke($C200, r.a); poke($C201, r.c); }
  else { poke($C200, r.c); poke($C201, r.a); }
}
`,
  VIC: `module Library;
export struct Rec { a: byte; b: byte; c: byte; }
export function select(r: const Rec): void {
  if (r.b == 0) { poke($C200, r.a); poke($D020, 3); poke($C201, r.c); }
  else { poke($C200, r.c); poke($D021, 12); poke($C201, r.a); }
}
`,
} as const;
const SOURCE = `module Game;
import { Rec, select } from Library;
place(at: $C100) let object: Rec;
function main(): void {
  asm_sei();
  ${INPUTS.map(
    () => `object.a = peek($C300); object.b = peek($C301); object.c = peek($C302);
  select(object); poke($C2FF, 1);`,
  ).join("\n  ")}
}
`;

/** Official NMOS opcode widths; dots reject undocumented encodings. */
const WIDTHS = [
  "12.. .22. 121. .33.",
  "22.. .22. 13.. .33.",
  "32.. 222. 121. 333.",
  "22.. .22. 13.. .33.",
  "12.. .22. 121. 333.",
  "22.. .22. 13.. .33.",
  "12.. .22. 121. 333.",
  "22.. .22. 13.. .33.",
  ".2.. 222. 1.1. 333.",
  "22.. 222. 131. .3..",
  "222. 222. 121. 333.",
  "22.. 222. 131. 333.",
  "22.. 222. 121. 333.",
  "22.. .22. 13.. .33.",
  "22.. 222. 121. 333.",
  "22.. .22. 13.. .33.",
]
  .join("")
  .replaceAll(" ", "");

/** Decode instruction boundaries so an address byte cannot masquerade as an opcode. */
function decode(bytes: readonly number[]) {
  const code: { opcode: number; operand: number | undefined }[] = [];
  for (let offset = 0; offset < bytes.length; ) {
    const opcode = bytes[offset]!;
    const width = Number(WIDTHS[opcode]);
    if (!Number.isInteger(width) || width < 1 || offset + width > bytes.length)
      throw new Error(`Invalid official NMOS instruction at function+${offset}`);
    const operand =
      width === 1 ? undefined : bytes[offset + 1]! + (width === 3 ? 256 * bytes[offset + 2]! : 0);
    code.push({ opcode, operand });
    offset += width;
  }
  return code;
}

// Fixed raw writes preserve values and source order in the exact artifact executed in VICE.
it.sequential.each(
  (["none", "size", "balanced", "speed"] as const).flatMap((optimization) =>
    (["RAM", "VIC"] as const).map((output) => ({ optimization, output })),
  ),
)(
  "$optimization should preserve field values and store order when branch arms write $output",
  async ({ optimization, output }) => {
    await withProfileProject(SOURCE, PROFILE, async (project, root) => {
      await writeFile(join(root, "src/library.blend"), LIBRARIES[output]);
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      if (optimization !== "none") {
        const code = decode(libraryFunctionBytes(artifacts, "src/library.blend::Library.select"));
        expect(
          code.map(({ opcode }) => opcode),
          "the executed optimized routine needs no indirect indexed field read",
        ).not.toContain(0xb1);
        for (const address of [0xc100, 0xc101, 0xc102]) {
          expect(
            code.some(({ opcode, operand }) => opcode === 0xad && operand === address),
            `read the fixed field at $${address.toString(16)} with absolute LDA`,
          ).toBe(true);
        }
      }
      await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
        await stopAt(libraryEntry(artifacts, "src/game.blend::Game.main"));
        const done = await monitor.setStoreCheckpoint(0xc2ff);
        const first = await monitor.setAccessTracepointRange(0xc200, 0xc200, "store");
        const second = await monitor.setAccessTracepointRange(0xc201, 0xc201, "store");
        const devices =
          output === "VIC"
            ? {
                border: await monitor.setAccessTracepointRange(0xd020, 0xd020, "store"),
                background: await monitor.setAccessTracepointRange(0xd021, 0xd021, "store"),
              }
            : undefined;
        try {
          for (const input of INPUTS) {
            await monitor.writeMemory(0xc300, Uint8Array.of(input.a, input.b, input.c));
            await monitor.writeMemory(0xc200, new Uint8Array(2).fill(0xa5));
            if (devices !== undefined) await monitor.writeMemory(0xd020, Uint8Array.of(5, 6));
            monitor.takeCheckpointHits();
            const stopped = monitor.waitForStop(20_000);
            await monitor.resume();
            expect(await stopped).toBeGreaterThan(0);
            expect(await monitor.readMemory(0xc200, 0xc201), JSON.stringify(input)).toEqual(
              input.b === 0 ? Uint8Array.of(input.a, input.c) : Uint8Array.of(input.c, input.a),
            );
            expect(
              monitor.takeCheckpointHits(),
              "only the selected arm writes, in source order before completion",
            ).toEqual(
              devices === undefined
                ? [first, second, done]
                : [first, input.b === 0 ? devices.border : devices.background, second, done],
            );
            if (devices !== undefined) {
              // Only the low nibble of each VIC colour register carries colour data.
              const colours = await monitor.readMemory(0xd020, 0xd021);
              expect(
                Uint8Array.from(colours, (value) => value & 0x0f),
                "the selected device gets its value and the untaken device is unchanged",
              ).toEqual(input.b === 0 ? Uint8Array.of(3, 6) : Uint8Array.of(5, 12));
            }
            expect(
              await monitor.readMemory(0xc100, 0xc102),
              "reads do not modify the borrowed object",
            ).toEqual(Uint8Array.of(input.a, input.b, input.c));
          }
        } finally {
          await monitor.deleteCheckpoint(done);
          await monitor.deleteCheckpoint(first);
          await monitor.deleteCheckpoint(second);
          if (devices !== undefined) {
            await monitor.deleteCheckpoint(devices.border);
            await monitor.deleteCheckpoint(devices.background);
          }
        }
      });
    });
  },
  180_000,
);
