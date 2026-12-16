import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryFunctionBytes } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
/** Constant RAM writes in either arm do not require a pointer to a single fixed record. */
const LIBRARY = `module Library;
export struct Rec { a: byte; b: byte; c: byte; }
export function select(r: const Rec): void {
  if (r.b == 0) { poke($C200, r.a); poke($C201, r.c); }
  else { poke($C200, r.c); poke($C201, r.a); }
}
`;
const SOURCE = `module Game;
import { Rec, select } from Library;
place(at: $C100) let object: Rec;
function main(): void {
  object.a = peek($C300); object.b = peek($C301); object.c = peek($C302);
  select(object);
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

// A returning branch with disjoint constant writes retains fixed-address field selection.
it.each(["size", "balanced"] as const)(
  "%s should read fixed fields directly when both branch arms write constant RAM addresses",
  async (optimization) => {
    await withProfileProject(SOURCE, PROFILE, async (project, root) => {
      await writeFile(join(root, "src/library.blend"), LIBRARY);
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      const code = decode(libraryFunctionBytes(artifacts, "src/library.blend::Library.select"));
      expect(
        code.map(({ opcode }) => opcode),
        "a single fixed record needs no indirect indexed field read",
      ).not.toContain(0xb1);
      for (const address of [0xc100, 0xc101, 0xc102]) {
        expect(
          code.some(({ opcode, operand }) => opcode === 0xad && operand === address),
          `read the fixed field at $${address.toString(16)} with absolute LDA`,
        ).toBe(true);
      }
    });
  },
  120_000,
);
