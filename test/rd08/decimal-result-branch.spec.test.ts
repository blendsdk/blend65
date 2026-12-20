import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-8580";
const MODES = ["none", "balanced", "speed", "size"] as const;

/**
 * The caller branches on a packed-decimal result and records which arm ran.
 * The branch must follow the returned value in every mode. On this processor
 * decimal-mode addition sets the zero flag from the binary sum, not the
 * decimal one, so the processor flags after the arithmetic are not the result.
 */
const CALLER = (call: string) => `function main(): void {
  asm_sei();
  if (${call} == 0) {
    outcome = $11;
  } else {
    outcome = $22;
  }
}
`;
const HEAD = "module Game;\nplace(at: $4300) let outcome: byte;\n";
/** `f` returns one packed-decimal operation of its two arguments. */
const helper = (operation: string) =>
  `function f(a: byte, b: byte): byte {\n  return ${operation}(a, b);\n}\n`;
/** `h` returns `f`'s result unchanged. */
const FORWARD = "function h(a: byte, b: byte): byte {\n  return f(a, b);\n}\n";
/** `h` returns early for one input, otherwise returns `f`'s result unchanged. */
const TAIL =
  "function h(x: byte): byte {\n  if (x == $42) {\n    return 1;\n  }\n  return f(x, peek($C101));\n}\n";

/**
 * Witness programs. Every operand comes from a volatile read, so nothing can
 * be folded at compile time.
 * Keep these sources identical to the serial runtime witness.
 */
const SOURCES = {
  sum: `${HEAD}${helper("bcd_add")}${CALLER("f(peek($C100), peek($C101))")}`,
  difference: `${HEAD}${helper("bcd_sub")}${CALLER("f(peek($C100), peek($C101))")}`,
  "forwarded sum": `${HEAD}${helper("bcd_add")}${FORWARD}${CALLER("h(peek($C100), peek($C101))")}`,
  "tail sum": `${HEAD}${helper("bcd_add")}${TAIL}${CALLER("h(peek($C100))")}`,
  "forwarded difference": `${HEAD}${helper("bcd_sub")}${FORWARD}${CALLER("h(peek($C100), peek($C101))")}`,
  "inline sum": `${HEAD}${CALLER("bcd_add(peek($C100), peek($C101))")}`,
} as const;
type ProgramName = keyof typeof SOURCES;

const CASES = (Object.keys(SOURCES) as ProgramName[]).flatMap((name) =>
  MODES.map((mode) => [name, mode] as const),
);

it.each(CASES)(
  "should build the %s witness in %s and record its selected candidate",
  async (name, mode) => {
    await withProfileProject(SOURCES[name], PROFILE, async (project) => {
      const built = await buildProject({ project, optimization: mode });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const artifacts = await readProfileArtifacts(built);
      const options = profileRecord(profileRecord(artifacts.build.semanticInputs).options);
      expect(options.boundsCheck).toBe(false);
      expect(profileRecord(artifacts.costs.totals).programBytes).toBe(artifacts.prg.length - 2);
      const decisions = profileRecords(artifacts.costs.decisions);
      const selected = decisions.map(
        (decision) => `${String(decision.id)} -> ${String(decision.selectedCandidateId)}`,
      );
      console.info(
        `${name}/${mode}: ${selected.length === 0 ? "no optimizer decision" : selected.join("; ")}`,
      );
      if (mode === "none") expect(decisions).toEqual([]);
      else
        for (const decision of decisions)
          expect(typeof decision.selectedCandidateId).toBe("string");
    });
  },
  60_000,
);
