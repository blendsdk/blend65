import { buildProject, checkProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecords,
  profileSpan,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const WARNING = "W10213";

/** A byte whose ownership must be confirmed by the published CPU memory map. */
interface PlacementWitness {
  readonly address: number;
  readonly interval: { readonly kind: "zeroPage" | "bss" | "reservation"; readonly id?: string };
}

/** One raw write and the private bytes that the diagnostic must name, if any. */
interface RawWriteCase {
  readonly name: string;
  readonly expression: string;
  readonly addresses?: string;
  readonly placement?: readonly PlacementWitness[];
}

const POINTER_LOW = { address: 0x0002, interval: { kind: "zeroPage" } } as const;
const POINTER_HIGH = { address: 0x0003, interval: { kind: "zeroPage" } } as const;

const cases: readonly RawWriteCase[] = [
  {
    name: "warns on a byte write into private zero page",
    expression: "poke($0002, 1)",
    addresses: "$0002",
    placement: [POINTER_LOW],
  },
  {
    name: "warns on a byte write into private ordinary RAM",
    expression: "poke($0AA0, 1)",
    addresses: "$0AA0",
    placement: [{ address: 0x0aa0, interval: { kind: "bss", id: "platform.startup-state" } }],
  },
  {
    name: "warns on only the private second byte of a word write",
    expression: "pokew($0001, 1)",
    addresses: "$0002",
    placement: [
      { address: 0x0001, interval: { kind: "reservation", id: "platform.cpu-low.0000" } },
      POINTER_LOW,
    ],
  },
  {
    name: "warns when every possible computed start is private",
    expression: "poke($0002 + word(peek($C012) & 1), 1)",
    addresses: "$0002–$0003",
    placement: [POINTER_LOW, POINTER_HIGH],
  },
  {
    name: "does not warn for a disjoint constant address",
    expression: "poke($C100, 1)",
  },
  {
    name: "does not warn for a range with both private and non-private starts",
    expression: "poke($0003 + word(peek($C012) & 1), 1)",
    placement: [
      POINTER_HIGH,
      { address: 0x0004, interval: { kind: "reservation", id: "platform.cpu-low.0004" } },
    ],
  },
  {
    name: "does not warn for an unproved runtime address",
    expression: "poke(peekw($C012), 1)",
  },
  {
    name: "does not warn for source-owned storage",
    expression: "poke($C200, 1)",
    placement: [{ address: 0xc200, interval: { kind: "bss" } }],
  },
  {
    name: "does not warn for ordinary I/O",
    expression: "poke($D021, 1)",
  },
];

/** Keep the pointer pair live in every variant, even when the tested write uses a literal. */
function program(expression: string): string {
  return `module Game;
place(at: $C200) let userByte: byte;
function main(): void {
  poke(peekw($C010), 0);
  ${expression};
  poke($C201, userByte);
}
`;
}

/** Fail if a placement change makes the fixed input address test a different byte owner. */
function expectPlacement(
  memory: Record<string, unknown>,
  witnesses: readonly PlacementWitness[],
): void {
  const cpu = profileRecords(memory.intervals).filter((row) => row.addressSpaceId === "cpu16");
  for (const { address, interval } of witnesses) {
    const covering = cpu.filter(
      ({ start, end }) =>
        typeof start === "number" && typeof end === "number" && start <= address && address < end,
    );
    expect(covering, `published CPU interval covering byte ${address}`).toEqual([
      expect.objectContaining(interval),
    ]);
  }
}

describe("raw writes to compiler-private storage", () => {
  // Compile only: the word write crosses the CPU port, and the unknown write can target any byte.
  it.each(cases)("$name", async ({ expression, addresses, placement }) => {
    const source = program(expression);
    await withProfileProject(source, PROFILE, async (project) => {
      const checked = await checkProject({ project });
      const built = await buildProject({ project });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      if (placement !== undefined) {
        expectPlacement((await readProfileArtifacts(built)).memory, placement);
      }

      const expected =
        addresses === undefined
          ? []
          : [
              expect.objectContaining({
                code: WARNING,
                severity: "warning",
                message: `Raw memory write overlaps compiler-private storage at ${addresses}`,
                primarySpan: profileSpan(source, expression),
              }),
            ];
      // Check both public routes even when the first one misses the diagnostic.
      for (const [route, result] of [
        ["checkProject", checked],
        ["buildProject", built],
      ] as const) {
        expect
          .soft(result.kind, `${route} status: ${JSON.stringify(result.diagnostics)}`)
          .toBe("success");
        expect
          .soft(
            result.diagnostics.filter(({ code }) => code === WARNING),
            route,
          )
          .toEqual(expected);
      }
    });
  });
});
