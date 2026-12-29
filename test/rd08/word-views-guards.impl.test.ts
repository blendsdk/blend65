import { describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";

/** The one selected target these guard witnesses are built for. */
const target = "c64-pal-prg-kernal-6581";

/** The emitted text of one routine, up to the next routine or the end. */
function routineText(assembly: string, name: string): string {
  const start = assembly.indexOf(`; routine "Game.${name}"`);
  expect(start, `routine ${name}`).toBeGreaterThanOrEqual(0);
  const next = assembly.indexOf("; routine ", start + 1);
  return assembly.slice(start, next < 0 ? undefined : next);
}

/** Every operand stored to by `sta`, `stx` or `sty` in one routine, in order. */
function storedOperands(text: string): string[] {
  return [...text.matchAll(/^\s+st[axy]\S*\s+(.+?)\s*$/gmu)].map((match) => match[1]!);
}

describe("guards on reusing an index byte and forwarding a word update", () => {
  it("keeps separate index and value reads when an interrupt handler is installed", async () => {
    // A handler could write the counter between the two reads, so a single
    // read is no longer the same as two. The program must keep both loads.
    const source = `module Game;
import { setNMI, restoreNMI } from c64.system;
let data: byte[8];
let pulse: byte = 0;
interrupt function handler(): void { pulse = 1; }
function scan(seed: word): void { for (let i: word = seed; i < 8; i += 1) { data[i] = byte(i); } }
function main(): void { setNMI(&handler); scan(0); restoreNMI(); }
`;
    const artifacts = await buildProfileSource(source, target, "balanced");
    const scan = routineText(artifacts.assembly, "scan");
    expect(scan, "no transfer of a single read into Y").not.toMatch(/^\s+tay\s*$/mu);
    expect(scan, "the index is loaded into Y on its own").toMatch(/^\s+ldy\s/mu);
  }, 180_000);

  it("computes a module word from a different module word straight into it", async () => {
    // The in-place update forwarding admits only the destination itself or a
    // constant as an operand. A sum of another variable is instead computed
    // into its destination byte by byte: nothing between the two stores reads
    // or writes `total`, and no interrupt handler can see it half written.
    const source = `module Game;
let total: word = 0;
let other: word = 5;
function touch(): void { total = other + 1; }
function main(): void { touch(); }
`;
    const artifacts = await buildProfileSource(source, target, "balanced");
    const touch = routineText(artifacts.assembly, "touch");
    // The startup restore block can follow the body in the same section, and
    // when `main` continues into `touch`, `touch` continues into it rather than
    // returning. Only the stores before that boundary belong to the update.
    const restoration = Buffer.from("startup.restore").toString("hex");
    const end = touch.search(new RegExp(`^\\s+rts\\s*$|_${restoration}:`, "mu"));
    const body = touch.slice(0, end);
    const stores = storedOperands(body);
    expect(stores, "the two destination stores and no scratch").toHaveLength(2);
    expect(stores[0]).toMatch(/^b65_Game_total_[0-9a-f]+$/u);
    expect(stores[1]).toBe(`${stores[0]} + $0001`);
    expect(body, "the sum reads only `other`").not.toMatch(/^\s+lda\S*\s+b65_Game_total/mu);
  }, 180_000);

  it("stages a module word update when an IRQ handler is installed", async () => {
    // A handler could write the variable between the low store and the high
    // read, giving an outcome the staged update never produces. Until a proof
    // can say which variables a handler writes, any asynchronous entry keeps
    // the scratch copy.
    const source = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
let total: word = 0;
let pulse: byte = 0;
interrupt function onIRQ(): void { pulse = 1; }
function touch(): void { total += 1; }
function main(): void { setIRQ(&onIRQ); touch(); restoreIRQ(); }
`;
    const artifacts = await buildProfileSource(source, target, "balanced");
    const touch = routineText(artifacts.assembly, "touch");
    const stores = storedOperands(touch.slice(0, touch.search(/^\s+rts\s*$/mu)));
    expect(stores, "two scratch stores, then the two destination stores").toHaveLength(4);
    expect(stores.slice(0, 2).some((operand) => operand.startsWith("b65_Game_total"))).toBe(false);
  }, 180_000);

  it("never steps a module word with an increment instruction", async () => {
    // An update that closes a loop body would select the in-place increment
    // for a private home. A module word keeps ordinary stores: an increment
    // writes the old value back first and writes the high byte only on carry.
    const source = `module Game;
let total: word = 0;
function main(): void {
  for (let k: byte = 0; k < 10; k += 1) { total += 1; }
}
`;
    const artifacts = await buildProfileSource(source, target, "balanced");
    const main = routineText(artifacts.assembly, "main");
    expect(main, "no read-modify-write of the module word").not.toMatch(
      /^\s+(inc|dec)\S*\s+b65_Game_total/mu,
    );
    const totalStores = storedOperands(main).filter((operand) =>
      operand.startsWith("b65_Game_total"),
    );
    expect(totalStores, "both bytes stored once, low then high").toHaveLength(2);
    expect(totalStores[1], "high byte second").toMatch(/\+\s*\$0001$/u);
  }, 180_000);
});
