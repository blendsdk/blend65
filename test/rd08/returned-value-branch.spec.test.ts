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
 * The caller branches on a returned byte and records which arm ran. The
 * branch must follow the returned value in every mode, whatever computation
 * produced it last: a variable shift, a runtime multiply, divide or
 * remainder, or another call whose result is returned unchanged.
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
/** A helper `f` of two input bytes, called directly by the branching caller. */
const direct = (body: string) =>
  `${HEAD}function f(a: byte, b: byte): byte {\n  return ${body};\n}\n${CALLER("f(peek($C100), peek($C101))")}`;
/** `h` returns early for large inputs, otherwise returns the result of `g` unchanged. */
const tail = (body: string) =>
  `${HEAD}function g(x: byte): byte {\n  return ${body};\n}\nfunction h(x: byte): byte {\n  if (x > 9) {\n    return 1;\n  }\n  return g(x);\n}\n${CALLER("h(peek($C100))")}`;

/**
 * Witness programs. Every operand comes from a volatile read, so nothing can
 * be folded at compile time.
 * Keep these sources identical to the serial runtime witness.
 */
const SOURCES = {
  shift: direct("a << b"),
  multiply: direct("a * b"),
  divide: direct("a / b"),
  remainder: direct("a % b"),
  "tail multiply": tail("x * peek($C101)"),
  "tail shift": tail("x << peek($C101)"),
  "forwarded shift": `${HEAD}function f(a: byte, b: byte): byte {\n  return a << b;\n}\nfunction k(a: byte, b: byte): byte {\n  return f(a, b);\n}\n${CALLER("k(peek($C100), peek($C101))")}`,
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
      // Unchecked indexing and division are the defaults; no check alters the branch.
      const options = profileRecord(profileRecord(artifacts.build.semanticInputs).options);
      expect(options.boundsCheck).toBe(false);
      expect(options.divisionZeroCheck).toBe(false);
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
