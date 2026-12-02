import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";
import { readProfileArtifacts, withProfileProject } from "./profile-fixture.js";
import { libraryStartup, withLibraryVice } from "./source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const CINV = 0x0314;
const CHOICES = 0xc010;
const WORD = 0xc100;
const RESULTS = 0xc110;

const SOURCE = `
module Game;

function chosen(): byte { return 37; }
function alternate(): byte { return 11; }

function dispatch(choice: byte): byte {
  let hook: fn(): byte = &chosen;
  if (choice != 0) { hook = &alternate; }
  pokew($C100, 0);
  return hook();
}

interrupt function onIRQ(): void {
  poke($C111, dispatch(peek($C011)));
}

function main(): void {
  poke($C110, dispatch(peek($C010)));
  c64.system.setIRQ(&onIRQ);
  asm_cli();
  asm_nop();
  while (peek($C111) == 0) { asm_nop(); }
  asm_sei();
  asm_nop();
  c64.system.restoreIRQ();
}
`;

test("calls the selected function after a disjoint word store in foreground and chained IRQ execution", async () => {
  await withProfileProject(SOURCE, PROFILE, async (project) => {
    const built = await buildProject({ project, optimization: "none" });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);

    await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
      const originalCinv = await monitor.readMemory(CINV, CINV + 1);
      await monitor.writeMemory(CHOICES, Uint8Array.of(0, 1));
      await monitor.writeMemory(WORD, Uint8Array.of(0x5a, 0xa5));
      await monitor.writeMemory(RESULTS, Uint8Array.of(0, 0));

      // Main waits for the IRQ to write its result before restoring the vector.
      await stopAt(libraryStartup(artifacts, "startup.restore"));

      expect(Array.from(await monitor.readMemory(RESULTS, RESULTS + 1))).toEqual([37, 11]);
      expect(Array.from(await monitor.readMemory(WORD, WORD + 1))).toEqual([0, 0]);
      expect(await monitor.readMemory(CINV, CINV + 1)).toEqual(originalCinv);
    });
  });
}, 120_000);
