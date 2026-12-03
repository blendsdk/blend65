import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { buildProfileSource, withProfileProject } from "../rd05/profile-fixture.js";
import { libraryGlobalAddress } from "../rd05/source-library-fixture.js";

const PROFILES = ["c64-pal-prg-kernal-6581", "c64-ntsc-prg-kernal-8580"] as const;
const PAD_BYTES = 2400;
const LARGE_SHEET = 9000;
const BLOCK_BYTES = 64;
const PAD = `let pad: byte[${PAD_BYTES}];`;
const FILL = "function fill(xs: byte[]): void { xs[0]=lo(&sheet/64); }";
const BORROW = `let xs: byte[1];
  fill(xs);`;
const LOOP_FILL = `let xs: byte[1];
  xs[0] = $A0;
  for (let iteration: byte = 0; iteration < 2; iteration += 1) {
    c64.vic.setSpritePointer(0, xs[0]);
    fill(xs);
  }`;

/** Leave both globals automatic so only the consumer imposes a visibility constraint. */
function program(declaration: string, fill: string, body: string): string {
  return `module Game;
${PAD}
${declaration}
${fill}
function main(): void {
  pad[0]=1;
  ${body}
}
`;
}

describe.each(PROFILES)(
  "block selectors written through a borrowed byte array on %s",
  (profile) => {
    it.each([
      {
        form: "borrowed store followed by a CPU-only read",
        bytes: LARGE_SHEET,
        fill: FILL,
        body: `${BORROW}\n  poke($C000,xs[0]);`,
        sprite: false,
      },
      {
        form: "borrowed store followed by a sprite publication",
        bytes: LARGE_SHEET,
        fill: FILL,
        body: `${BORROW}\n  c64.vic.setSpritePointer(0,xs[0]);`,
        sprite: true,
      },
      {
        form: "a sprite publication that can read the prior iteration's borrowed store",
        bytes: LARGE_SHEET,
        fill: FILL,
        body: LOOP_FILL,
        sprite: true,
      },
      {
        form: "a sprite publication after literal initialization and a prior iteration's borrowed store",
        bytes: LARGE_SHEET,
        fill: FILL,
        body: `let xs: byte[1] = [$A0];
  for (let iteration: byte = 0; iteration < 2; iteration += 1) {
    c64.vic.setSpritePointer(0, xs[0]);
    fill(xs);
  }`,
        sprite: true,
      },
      {
        form: "borrowed store for a one-block sheet",
        bytes: BLOCK_BYTES,
        fill: FILL,
        body: `${BORROW}\n  c64.vic.setSpritePointer(0,xs[0]);`,
        sprite: true,
      },
      {
        form: "direct CPU write",
        bytes: LARGE_SHEET,
        fill: "",
        body: "poke($C000,lo(&sheet/64));",
        sprite: false,
      },
      {
        form: "direct sprite publication",
        bytes: LARGE_SHEET,
        fill: "",
        body: "c64.vic.setSpritePointer(0,lo(&sheet/64));",
        sprite: true,
      },
    ])(
      "$form keeps the complete sheet resident and satisfies its consumer's visibility needs",
      async ({ bytes, fill, body, sprite }) => {
        const declaration = `let sheet: byte[${bytes}];`;
        const source = program(declaration, fill, body);
        const artifacts = await buildProfileSource(source, profile, "none");
        expect(artifacts.memory).toMatchObject({ profileId: profile, acmeReconciled: true });
        libraryGlobalAddress(artifacts, source, PAD, PAD_BYTES, "src/game.blend");
        const start = libraryGlobalAddress(artifacts, source, declaration, bytes, "src/game.blend");
        expect(start, "start of resident writable RAM").toBeGreaterThanOrEqual(0x0801);
        expect(start + bytes, "complete sheet in resident writable RAM").toBeLessThanOrEqual(
          0xd000,
        );

        if (sprite) {
          const end = start + BLOCK_BYTES;
          expect(start % BLOCK_BYTES, "sprite block alignment").toBe(0);
          expect(end, "whole first block in VIC bank zero").toBeLessThanOrEqual(0x4000);
          expect(end <= 0x1000 || start >= 0x2000, "block is not hidden by character ROM").toBe(
            true,
          );
        }
      },
      120_000,
    );

    it("retains the placement refusal when a raw read of the written slot can select another block", async () => {
      // The address is taken in the caller, and the raw byte can select any
      // displacement after adding an unrestricted input.
      const source = program(
        `let sheet: byte[${LARGE_SHEET}];`,
        FILL,
        `${BORROW}
  c64.vic.setSpritePointer(0, peek(&xs[0]) + peek($0400));`,
      );
      await withProfileProject(source, profile, async (project) => {
        const built = await buildProject({ project, optimization: "none" });
        expect(built.kind, JSON.stringify(built.diagnostics)).toBe("failure");
        expect(built.diagnostics).toContainEqual(
          expect.objectContaining({
            code: "E10273",
            severity: "error",
            message: expect.stringMatching(/\bsheet\b/u),
          }),
        );
      });
    }, 120_000);

    it("retains the placement refusal when a second call site lends another slot for raw readback", async () => {
      // The loop repeats one call site. The separate call writes a different
      // actual, whose raw read can select a different block for sprite 1.
      const source = program(
        `let sheet: byte[${LARGE_SHEET}];`,
        FILL,
        `${LOOP_FILL}
  let other: byte[1];
  fill(other);
  c64.vic.setSpritePointer(1, peek(&other[0]) + peek($0400));`,
      );
      await withProfileProject(source, profile, async (project) => {
        const built = await buildProject({ project, optimization: "none" });
        expect(built.kind, JSON.stringify(built.diagnostics)).toBe("failure");
        expect(built.diagnostics.filter(({ severity }) => severity === "error")).toEqual([
          expect.objectContaining({
            code: "E10273",
            severity: "error",
            message: expect.stringMatching(/\bsheet\b/u),
          }),
        ]);
      });
    }, 120_000);
  },
);
