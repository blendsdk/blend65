import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { withProfileProject } from "../rd05/profile-fixture.js";
import { sourceLibraryProfiles } from "../rd05/source-library-fixture.js";

const bounded = `module Game;
let answer: byte = 0;
function main(): void {
  let i: byte = peek($0400) & 3;
  poke($0400 + i, 7);
}`;

const unbounded = `module Game;
function main(): void {
  let i: byte = peek($0400);
  poke($0400 + i, 7);
}`;

const device = `module Game;
function main(): void {
  let i: byte = peek($0400) & 3;
  poke($D800 + i, 7);
}`;

/**
 * The profiles whose optimized builds keep a value already held in a register
 * instead of loading it again. The other profiles keep the earlier output.
 */
const KNOWN_VALUE_PROFILES: readonly string[] = [
  "c64-pal-prg-kernal-6581",
  "c64-pal-prg-kernal-8580",
];

/** Read the assembled `Game.main` routine body without neighbouring routines. */
async function mainBody(asmPath: string): Promise<readonly string[]> {
  const lines = (await readFile(asmPath, "utf8")).split("\n");
  const start = lines.findIndex((line) => /^b65_Game_main_[0-9a-f]+:/u.test(line));
  if (start < 0) throw new Error("Missing Game.main routine");
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^b65_/u.test(line) && !line.includes("_main_")) break;
    const text = line.trim();
    if (text.length === 0 || text.startsWith(";") || text.startsWith("*")) continue;
    body.push(text);
  }
  return body;
}

/**
 * Why X at the indexed store would not be `peek($0400) & 3` copied from A, or
 * `undefined` when it is: the read of `$0400`, `and #$03`, only plain stores,
 * `tax`, and then no call, label, branch or other write of X before the store.
 */
function maskedIndexFault(body: readonly string[]): string | undefined {
  const store = body.findIndex((line) => /^sta\+2 \$0400,x$/u.test(line));
  const transfer = body.slice(0, Math.max(store, 0)).lastIndexOf("tax");
  if (transfer < 0) return "no tax before the indexed store";
  for (const line of body.slice(transfer + 1, store)) {
    if (
      line.endsWith(":") ||
      /^(?:jsr|jmp|rts|rti|brk|b(?:cc|cs|eq|ne|mi|pl|vc|vs)|ldx|inx|dex|tsx)\b/u.test(line)
    )
      return `${line} between tax and the store`;
  }
  const mask = body.slice(0, transfer).lastIndexOf("and #$03");
  if (mask < 1 || !/^lda(?:\+2)? \$0400$/u.test(body[mask - 1]!))
    return "A is not the read of $0400 masked with #$03";
  const between = body
    .slice(mask + 1, transfer)
    .find((line) => !/^sta(?:\+[12])? [^,(]+$/u.test(line));
  return between === undefined ? undefined : `${between} between the mask and tax`;
}

/** Build one witness in one optimization mode and return its main body. */
async function buildBody(source: string, profile: string, optimization: "none" | "size") {
  return withProfileProject(source, profile, async (project) => {
    const built = await buildProject({ project, optimization });
    expect(built.kind, built.kind === "failure" ? JSON.stringify(built.diagnostics) : "").toBe(
      "success",
    );
    if (built.kind !== "success") return [];
    return mainBody(join(built.generation.directory, ".asm"));
  });
}

describe.each(sourceLibraryProfiles)("straight-line ordinal write on %s", (profile) => {
  it("should use the absolute indexed store in size mode", async () => {
    const body = await buildBody(bounded, profile, "size");
    expect(body.some((line) => /^sta\+2 \$0400,x$/u.test(line))).toBe(true);
    expect(body.some((line) => /^sta \(/u.test(line))).toBe(false);
    if (KNOWN_VALUE_PROFILES.includes(profile) && body.includes("tax")) {
      // The masked index is still in A, so it may be copied to X instead of loaded.
      expect(maskedIndexFault(body)).toBeUndefined();
    } else {
      expect(body.some((line) => /^ldx/u.test(line))).toBe(true);
    }
  }, 120_000);

  it("should keep the canonical indirect store in none mode", async () => {
    const body = await buildBody(bounded, profile, "none");
    expect(body.some((line) => /^sta \(/u.test(line))).toBe(true);
    expect(body.some((line) => /^sta\+2 \$0400,x$/u.test(line))).toBe(false);
  }, 120_000);

  it("should keep the indirect store for an unbounded index", async () => {
    const body = await buildBody(unbounded, profile, "size");
    expect(body.some((line) => /^sta \(/u.test(line))).toBe(true);
    expect(body.some((line) => /^sta\+2 \$0400,x$/u.test(line))).toBe(false);
  }, 120_000);

  it("should keep the indirect store for a device-window base", async () => {
    const body = await buildBody(device, profile, "size");
    expect(body.some((line) => /^sta \(/u.test(line))).toBe(true);
    expect(body.some((line) => /^sta\+2 \$d800,x$/iu.test(line))).toBe(false);
  }, 120_000);
});

it("refuses a copied index that is not the masked read of $0400 reaching the store", () => {
  const store = ["lda #$07", "sta+2 $0400,x"];
  expect(maskedIndexFault(["lda+2 $0400", "and #$03", "tax", ...store])).toBeUndefined();
  for (const wrong of [
    ["lda #$07", "and #$03", "tax", ...store],
    ["lda+2 $0400", "and #$03", "tax", "jsr b65_Game_other_1", ...store],
    ["lda+2 $0400", "and #$03", "tax", "again:", ...store],
    ["lda+2 $0400", "and #$03", "tax", "beq again", ...store],
  ])
    expect(maskedIndexFault(wrong), wrong.join("; ")).toBeDefined();
});
