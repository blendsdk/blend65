import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticGlobal } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { reserveZeroPageGlobals } from "../services/zero-page-globals.js";
import { plainModuleBytes } from "./plain-module-bytes.js";

/** The checked program and the program lowering receives, with zero-page addresses. */
function programs(declarations: string, body: string) {
  const { checked } = effectFixture(
    `module Game;\n${declarations}\nfunction main(): void { ${body} }`,
  );
  const reserved = reserveZeroPageGlobals(checked.program, checked.profile.storage);
  if (reserved.kind !== "complete") throw new Error("The zero-page bytes do not fit");
  return { checked: checked.program, reserved: reserved.program };
}

/** Short names of the qualifying bytes, sorted. */
function plainNames(
  program: WholeProgram,
  placedAt?: (global: SemanticGlobal) => number | undefined,
): string[] {
  const plain = plainModuleBytes(program, placedAt);
  return program.semantic.globals
    .filter(({ id }) => plain.has(bindingIdentityKey(id)))
    .map(({ name }) => name?.replace(/^Game\./u, "") ?? "?")
    .sort();
}

/** Place every global named in `addresses` there, as a final layout would. */
const placed =
  (addresses: Record<string, number>) =>
  (global: SemanticGlobal): number | undefined =>
    addresses[global.name?.replace(/^Game\./u, "") ?? ""];

const zeroPageByte = "zeropage { c: byte = 0; }";

describe("plain module bytes", () => {
  it("admits a private unplaced byte and refuses exported, placed and wide globals", () => {
    const { reserved } = programs(
      "let a: byte = 0; export let e: byte = 0; place(at: $C000) let p: byte = 0; let w: word = 0;",
      "a = a + 1; e = e + 1; p = p + 1; w = w + 1;",
    );
    expect(plainNames(reserved)).toEqual(["a"]);
  });

  it("admits a zero-page byte only once its address is known", () => {
    const { checked, reserved } = programs(zeroPageByte, "c = c + 1;");
    expect(reserved.semantic.globals[0]?.placement?.at).toBe(0x02);
    expect(plainNames(checked)).toEqual([]);
    expect(plainNames(reserved)).toEqual(["c"]);
    expect(plainNames(checked, placed({ c: 0x02 }))).toEqual(["c"]);
  });

  it("gives a constrained zero-page byte the same answer before and after reservation", () => {
    const constrained = "zeropage { place(region: c64.vic.bank0) c: byte = 0; }";
    const { checked, reserved } = programs(constrained, "c = c + 1;");
    expect(plainNames(checked, placed({ c: 0x02 }))).toEqual(["c"]);
    expect(plainNames(reserved)).toEqual(["c"]);
    const fixed = programs("zeropage { place(at: $10) c: byte = 0; }", "c = c + 1; poke($10, 1);");
    expect(plainNames(fixed.checked)).toEqual([]);
    expect(plainNames(fixed.reserved)).toEqual([]);
  });

  it("refuses a zero-page byte that a constant poke or peek reaches, not its neighbour's", () => {
    expect(plainNames(programs(zeroPageByte, "c = c + 1; poke($02, 1);").reserved)).toEqual([]);
    expect(plainNames(programs(zeroPageByte, "c = c + 1; poke($03, 1);").reserved)).toEqual(["c"]);
    expect(
      plainNames(programs(zeroPageByte, "c = c + 1; poke($d020, peek($02));").reserved),
    ).toEqual([]);
  });

  it("counts every byte of a word-wide raw access", () => {
    expect(plainNames(programs(zeroPageByte, "c = c + 1; pokew($01, 1000);").reserved)).toEqual([]);
    expect(plainNames(programs(zeroPageByte, "c = c + 1; pokew($03, 1000);").reserved)).toEqual([
      "c",
    ]);
  });

  it("reads raw accesses in module initializers too", () => {
    const { reserved } = programs(`${zeroPageByte} let seed: byte = peek($02);`, "c = seed;");
    expect(plainNames(reserved)).toEqual(["seed"]);
  });

  it("refuses a zero-page byte whose address the program takes", () => {
    const { reserved } = programs(zeroPageByte, "c = c + 1; let at: word = &c; pokew($c000, at);");
    expect(plainNames(reserved)).toEqual([]);
  });

  it("checks a byte that final layout put in zero page at its placed address", () => {
    const { checked } = programs("let a: byte = 0;", "a = a + 1; poke($06, 1);");
    expect(plainNames(checked)).toEqual(["a"]);
    expect(plainNames(checked, placed({ a: 0x06 }))).toEqual([]);
    expect(plainNames(checked, placed({ a: 0x07 }))).toEqual(["a"]);
  });

  it("leaves ordinary RAM above zero page to the existing raw-access proofs", () => {
    const { checked } = programs("let a: byte = 0;", "a = a + 1; poke($c000, 1);");
    expect(plainNames(checked, placed({ a: 0xc000 }))).toEqual(["a"]);
  });

  it("does not resolve a raw address only known at run time", () => {
    const { reserved } = programs(
      `${zeroPageByte} let target: word = $c000;`,
      "c = c + 1; poke(target, 1);",
    );
    expect(plainNames(reserved)).toEqual(["c"]);
  });
});
