import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { buildProfileSource } from "./profile-fixture.js";

test(
  "the PAL 6581 input caller saves status before masking IRQ and fits the linked size budget",
  async () => {
    const source = await readFile(new URL("./fixtures/input-caller.blend", import.meta.url), "utf8");
    const { assembly, prg } = await buildProfileSource(source, "c64-pal-prg-kernal-6581", "size");

    const lines = assembly.split(/\r?\n/).map((line) => line.replace(/;.*/, "").trimEnd());
    const entry = lines.findIndex((line) =>
      /^b65_\w*c64_input_readInputSnapshot_\w+:?$/.test(line.trim()),
    );
    expect(entry, "readInputSnapshot entry").toBeGreaterThanOrEqual(0);

    const instruction = /^[ \t]+([a-z]{3})(?:\+[12])?(?:[ \t]+(.+))?$/i;
    const mnemonics = lines.slice(entry + 1).flatMap((line) => {
      const mnemonic = instruction.exec(line)?.[1];
      return mnemonic === undefined ? [] : [mnemonic.toLowerCase()];
    });
    const firstStatus = mnemonics.findIndex((mnemonic) => mnemonic === "php" || mnemonic === "sei");
    expect(firstStatus, "first acquisition status instruction").toBeGreaterThanOrEqual(0);
    expect(mnemonics.slice(firstStatus, firstStatus + 2)).toEqual(["php", "sei"]);

    // The PRG starts with a two-byte load address. Everything after it is loaded.
    expect(prg.subarray(0, 2)).toEqual(Buffer.from([0x01, 0x08]));
    expect(
      prg.length,
      `Complete PRG: ${prg.length} bytes; loaded payload: ${prg.length - 2} bytes (limit 881)`,
    ).toBeLessThanOrEqual(883);
  },
  180_000,
);
