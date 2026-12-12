/**
 * An index computed into A reaches a known array through Y.
 *
 * A mask such as `seed & 7` leaves its result in A. When the array is a known
 * object, or a borrowed array parameter whose every caller passes one, an
 * optimizing build moves that byte to Y and reads or writes the element with
 * `label,y` instead of building a 16-bit pointer. A stored value that must
 * itself pass through A keeps the index in its home, and the unoptimized
 * reference keeps its existing form.
 */
import { describe, expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { routineBody } from "../rd04/routine-reader.js";

const target = "c64-pal-prg-kernal-6581";

/** Globals and a borrowed-array leaf every case shares; `body` is `main`'s. */
function program(body: string): string {
  return `module Game;
let seed: byte = 3;
let other: byte = 5;
let result: byte = 0;
let data: byte[8];
let rows: byte[8];
function row(table: const byte[8], column: word): byte { return table[column & 7]; }
function main(): void { ${body} }
`;
}

/** Instructions of one routine, without labels or operands' generated suffixes. */
async function routine(body: string, mode: "none" | "balanced" | "size", name = "main") {
  const artifacts = await buildProfileSource(program(body), target, mode);
  return routineBody(artifacts.assembly, name).filter((line) => !line.startsWith("falls into"));
}

describe("an index computed into A reaching a known array", () => {
  it.each(["balanced", "size"] as const)(
    "reads a borrowed array's element through Y in %s mode",
    async (mode) => {
      const source = "result = row(rows, word(seed));";
      const body = await routine(source, mode, "row");
      if (mode === "balanced") {
        expect(body).toEqual(await routine(source, "none", "row"));
        return;
      }
      expect(body.slice(1)).toEqual(["and #$07", "tay", "lda b65_Game_rows_,y", "rts"]);
    },
    180_000,
  );

  it.each(["balanced", "size"] as const)(
    "reads a global array's element through Y in %s mode",
    async (mode) => {
      const source = "result = data[seed & 7];";
      const body = await routine(source, mode);
      if (mode === "balanced") {
        expect(body).toEqual(await routine(source, "none"));
        return;
      }
      expect(body.slice(0, 4)).toEqual([
        "lda b65_Game_seed_",
        "and #$07",
        "tay",
        "lda b65_Game_data_,y",
      ]);
    },
    180_000,
  );

  it.each(["balanced", "size"] as const)(
    "moves the index to Y before loading a plain stored value in %s mode",
    async (mode) => {
      const source = "data[seed & 7] = other;";
      const body = await routine(source, mode);
      if (mode === "balanced") {
        expect(body).toEqual(await routine(source, "none"));
        return;
      }
      expect(body.slice(0, 5)).toEqual([
        "lda b65_Game_seed_",
        "and #$07",
        "tay",
        "lda b65_Game_other_",
        "sta b65_Game_data_,y",
      ]);
    },
    180_000,
  );

  it.each(["balanced", "size"] as const)(
    "keeps the index in its home when the stored value passes through A in %s mode",
    async (mode) => {
      const source = "data[seed & 7] = data[other & 7];";
      const body = await routine(source, mode);
      if (mode === "balanced") {
        expect(body).toEqual(await routine(source, "none"));
        return;
      }
      const store = body.findIndex((line) => line === "sta b65_Game_data_,y");
      expect(store).toBeGreaterThan(0);
      expect(body[store - 2]).toMatch(/^ldy /u);
      expect(body.filter((line) => line === "tay")).toHaveLength(1);
    },
    180_000,
  );

  it.each(["balanced", "size"] as const)(
    "keeps an index not proved inside the array on its existing path in %s mode",
    async (mode) => {
      // `seed & 200` leaves the byte in A but may reach 200, past the eight
      // elements; nothing proves the element lies inside the object.
      const body = await routine("result = data[seed & 200];", mode);
      const mask = body.indexOf("and #$c8");
      expect(mask).toBeGreaterThan(0);
      expect(body[mask + 1]).not.toBe("tay");
      expect(body.some((line) => line.endsWith("),y"))).toBe(true);
    },
    180_000,
  );

  it.each(["balanced", "size"] as const)(
    "keeps a counted loop around the borrowed leaf on a selected construction in %s mode",
    async (mode) => {
      // The loop's constructions are checked against the reference access by
      // access; the leaf's direct view must not make them refuse.
      const looped = `module Game;
let seed: byte = 3;
let rows: byte[8];
let out: byte[16];
function row(table: const byte[8], column: word): byte { return table[column & 7]; }
function main(): void {
  for (let i: word = 0; i < 16; i += 1) { out[i] = row(rows, word(seed) + i); }
}
`;
      const artifacts = await buildProfileSource(looped, target, mode);
      const decisions =
        (artifacts.costs as { decisions?: { selectedCandidateId: string }[] }).decisions ?? [];
      const selected = decisions.map(({ selectedCandidateId }) =>
        selectedCandidateId.split(":").slice(2).join(":"),
      );
      if (mode === "balanced") {
        const direct = await buildProfileSource(looped, target, "none");
        expect(selected).toEqual(["none"]);
        expect(artifacts.prg).toEqual(direct.prg);
        return;
      }
      expect(selected).toEqual(["closed:original:compact-unrolled"]);
      expect(artifacts.prg.length).toBe(191);
      expect(routineBody(artifacts.assembly, "row")).toContain("lda b65_Game_rows_,y");
    },
    180_000,
  );

  it("keeps the unoptimized reference's pointer form", async () => {
    const body = await routine("result = data[seed & 7];", "none");
    expect(body).not.toContain("tay");
    expect(body.some((line) => line.endsWith("),y"))).toBe(true);
  }, 180_000);
});
