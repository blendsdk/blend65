import { expect, it } from "vitest";
import { buildProfileSource, profileRecord, profileRecords } from "../rd05/profile-fixture.js";
import { libraryBytes, libraryEntry } from "../rd05/source-library-fixture.js";
import { routineBody } from "../rd04/routine-reader.js";

const SOURCE = `
module Game;

function deliver(first: byte, second: byte): void {
  poke($C120, first);
  poke($C121, second);
}

function adjust(value: byte): byte {
  return value + 1;
}

function main(): void {
  deliver(byte(peek($C100)), byte(peek($0002)));
}
`;

it.each(["size", "speed", "balanced"] as const)(
  "%s samples the second argument before overwriting its source byte",
  async (optimization) => {
    const artifacts = await buildProfileSource(SOURCE, "c64-pal-prg-kernal-6581", optimization);
    const entry = libraryEntry(artifacts, "src/game.blend::Game.main");

    // Start at the linked instruction boundary, never at an operand that
    // happens to contain the same bytes as a load of $C100 into A, X or Y.
    const [first, ...source] = libraryBytes(artifacts, entry, 3);
    expect([0xad, 0xae, 0xac]).toContain(first);
    expect(source).toEqual([0x00, 0xc1]);

    let pc = entry + 3;
    const [opcode] = libraryBytes(artifacts, pc, 1);

    // A single direct STA may preserve the first argument, but its destination
    // must not alias the byte that the second argument still needs to read.
    if (opcode === 0x85 || opcode === 0x8d) {
      const aliasingStore = opcode === 0x85 ? [0x85, 0x02] : [0x8d, 0x02, 0x00];
      const store = libraryBytes(artifacts, pc, aliasingStore.length);
      expect(store).toHaveLength(aliasingStore.length);
      expect(store).not.toEqual(aliasingStore);
      pc += aliasingStore.length;
    }

    // Only LDA $02 or LDA $0002 is valid at this instruction boundary.
    const [loadOpcode] = libraryBytes(artifacts, pc, 1);
    const expectedLoad = loadOpcode === 0xa5 ? [0xa5, 0x02] : [0xad, 0x02, 0x00];
    expect(libraryBytes(artifacts, pc, expectedLoad.length)).toEqual(expectedLoad);

    // Size and speed can choose the smaller, faster form despite its extra zero page.
    if (optimization !== "balanced") expect(artifacts.prg.byteLength).toBeLessThanOrEqual(656);
  },
);

/** The published code by the label it stands at. Its place in the file and its length are left out. */
function codeByLabel(assembly: string): Map<string, string[]> {
  const code = new Map<string, string[]>();
  let lines: string[] = [];
  for (const line of assembly.split("\n")) {
    const text = line.replace(/;.*$/u, "").trim();
    if (text === "" || /^(?:\*|!cpu|!to)/u.test(text)) continue;
    if (text.endsWith(":")) code.set(text, (lines = []));
    else lines.push(text);
  }
  return code;
}

it("retains direct argument capture in balanced mode when the faster form needs more zero page", async () => {
  const balanced = await buildProfileSource(SOURCE, "c64-pal-prg-kernal-6581", "balanced");
  const reference = await buildProfileSource(SOURCE, "c64-pal-prg-kernal-6581", "none");

  // The reference reads each value into a byte of its own and then passes on what is in there.
  const [readFirst, keepFirst, readSecond, keepSecond, ...passing] = routineBody(
    reference.assembly,
    "main",
  );
  const [again, passFirst, andAgain, passSecond, call, leave, ...more] = passing;
  expect([readFirst, readSecond]).toEqual(["lda $c100", "lda $02"]);
  const load = (store?: string) => store?.replace("sta", "lda");
  expect([again, andAgain]).toEqual([load(keepFirst), load(keepSecond)]);
  expect(leave).toMatch(/^jmp b65_startup_block_1_/u);
  expect(more).toEqual([]);

  // Balanced leaves out exactly those two bytes and the jump to the next address. The first value
  // waits in X, both reads keep their order, and both arguments go where they went.
  const inX = (line?: string) => line?.replace("lda", "ldx").replace("sta", "stx");
  const next = leave!.replace("jmp", "falls into");
  expect(routineBody(balanced.assembly, "main")).toEqual([
    ...[inX(readFirst), readSecond, inX(passFirst), passSecond, call, next],
  ]);

  // All other code is the same, whichever part of the file it stands in.
  const others = ({ assembly }: { readonly assembly: string }) =>
    [...codeByLabel(assembly)].filter(([label]) => !label.startsWith("b65_Game_main_")).sort();
  expect(others(balanced)).toEqual(others(reference));
  expect(others(reference).flatMap(([, code]) => code).length).toBeGreaterThan(100);
  const zeroPage = ({ costs }: { readonly costs: Record<string, unknown> }) =>
    profileRecords(profileRecord(costs["totals"])["resources"]).find(
      ({ id }) => id === "zeroPage",
    )?.["value"];
  expect(zeroPage(reference)).toEqual(expect.any(Number));
  expect(zeroPage(balanced)).toBe(zeroPage(reference));
});
