import { expect, it } from "vitest";
import { buildSidProgram, sidRecords } from "../../test-support/sid-public-build.js";

const SOURCE = `module Game;
import {setIRQ,restoreIRQ} from c64.system;
let shared:byte=1;
interrupt function handler():void{poke($D404,shared);shared=shared+1;}
function main():void{
  setIRQ(&handler);poke($D404,shared);shared=3;asm_nop();restoreIRQ();
}`;

it.each(["none", "balanced", "speed", "size"] as const)(
  "should retain SID writes and shared typed state through a recognized IRQ sink in %s",
  async (optimization) => {
    const { costs, debug, asm } = await buildSidProgram(
      "shared-irq",
      SOURCE,
      "c64-pal-prg-kernal-6581",
      optimization,
    );
    expect(costs.totals.programBytes).toBeLessThanOrEqual(1600);
    const handler = debug.functions.find(
      ({ qualifiedName }) => qualifiedName === "src/game.blend::Game.handler",
    );
    expect(handler).toBeDefined();
    expect(sidRecords(handler?.entryVariants)).toHaveLength(1);
    // Both source bodies must remain present. This is a build/ABI check, not an
    // assertion that asynchronous shared updates are atomic or runtime-qualified.
    expect(asm.match(/\bsta\s+\$d404\b/giu)?.length).toBeGreaterThanOrEqual(2);
    const globals = debug.symbols.filter(
      ({ scope, kind }) => scope === "src/game.blend" && kind === "global",
    );
    expect(globals).toHaveLength(1);
    expect(globals[0]).toMatchObject({ type: "byte", byteWidth: 1 });
  },
);
