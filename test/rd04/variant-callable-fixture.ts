import { buildProject } from "@blend65/compiler";
import { expect } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";

/** Install the fixture's handler through the ordinary cooperative route. */
export const INSTALL = "c64.system.setIRQ(&onIRQ);";
/** Allow a pending IRQ to arrive, then mask again with the old-I delay settled. */
export const ARRIVAL = "asm_cli(); asm_nop(); asm_sei(); asm_nop();";
/** Restore the fixture's previous IRQ vector. */
export const RESTORE = "c64.system.restoreIRQ();";
/** Invoke the shared function from an IRQ with a runtime choice. */
export const IRQ_CALL = "poke($C111, dispatch(peek($C011)));";
/** A disjoint word store whose address the fixture can later retarget. */
export const RAW = "pokew($C100, 0)";
/** First typed callable target in the shared body. */
export const HOOK = "let hook: fn(): byte = &chosen;";
/** Give the callable an independent second target. */
export const CHOICE = "if (choice != 0) { hook = &alternate; }";
/** Shared dispatch with an earlier disjoint word store. */
export const DISPATCH = `${HOOK} ${CHOICE} ${RAW}; return hook();`;

/** Build the source shape of a helper with foreground and IRQ homes. */
export function fixture(
  body: string,
  handler = IRQ_CALL,
  main = `poke($C110, dispatch(peek($C010))); ${INSTALL} ${ARRIVAL} ${RESTORE}`,
  extra = "",
  parameters = "choice: byte",
): string {
  return `module Game;
function chosen(): byte { return 37; }
function alternate(): byte { return 11; }
${extra}
function dispatch(${parameters}): byte {
  ${body}
}
interrupt function onIRQ(): void { ${handler} }
function main(): void { ${main} }`;
}

/** Use the binding's published source location to distinguish similarly typed locals. */
function frameHome(
  debug: Record<string, unknown>,
  source: string,
  declaration: string,
  domain: "main" | "irq",
): number {
  const locations = debug.locations;
  expect(Array.isArray(locations)).toBe(true);
  if (!Array.isArray(locations)) throw new Error("Missing debug locations");
  const symbols = profileRecords(debug.symbols).filter(({ qualifiedName, scope }) => {
    if (typeof qualifiedName !== "string" || scope !== "src/game.blend::Game.dispatch")
      return false;
    if ((domain === "irq") !== /@irq[:@]/.test(qualifiedName)) return false;
    const [start, end] = qualifiedName.split(":").slice(-2).map(Number);
    return (
      start !== undefined && end !== undefined && source.slice(start, end).includes(declaration)
    );
  });
  expect(symbols, declaration).toHaveLength(1);
  const indexes = symbols[0]?.locationIndexes;
  if (!Array.isArray(indexes) || indexes.length !== 1 || typeof indexes[0] !== "number")
    throw new Error(`Missing unique location for ${declaration}`);
  const availability = profileRecord(profileRecord(locations[indexes[0]]).availability);
  const pieces = profileRecords(availability.pieces);
  expect(pieces).toHaveLength(1);
  const { start } = profileRecord(pieces[0]?.machine);
  if (typeof start !== "number") throw new Error(`Missing address for ${declaration}`);
  return start;
}

/** Rebuild the same shape with the raw writes aimed at their published homes. */
export async function aimedBuild(
  source: string,
  declaration: string,
  domain: "main" | "irq",
  offset = 0,
  { boundsCheck = true, guard }: { readonly boundsCheck?: boolean; readonly guard?: string } = {},
) {
  const control = await withProfileProject(source, PROFILE, async (project) => {
    const built = await buildProject({ project, boundsCheck });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const { debug } = await readProfileArtifacts(built);
    const main = frameHome(debug, source, declaration, "main");
    const irq = frameHome(debug, source, declaration, "irq");
    expect(irq).not.toBe(main);
    return {
      home: domain === "irq" ? irq : main,
      guard: guard === undefined ? undefined : frameHome(debug, source, guard, domain),
    };
  });
  const literal = (address: number) => `$${address.toString(16).padStart(4, "0").toUpperCase()}`;
  const selected = literal(control.home + offset);
  const aimed = source
    .replaceAll("$C100", selected)
    .replaceAll("$C101", control.guard === undefined ? "$C101" : literal(control.guard));
  return withProfileProject(aimed, PROFILE, async (project) => {
    const result = await buildProject({ project, boundsCheck });
    if (result.kind === "success") {
      const { debug } = await readProfileArtifacts(result);
      expect(frameHome(debug, aimed, declaration, domain)).toBe(control.home);
      if (guard !== undefined) expect(frameHome(debug, aimed, guard, domain)).toBe(control.guard);
    }
    return {
      result,
      source: aimed,
      selected,
      errors: result.diagnostics.filter(({ severity }) => severity === "error"),
    };
  });
}
