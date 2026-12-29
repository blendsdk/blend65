import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPrg } from "../../test-support/mos6502-model.js";
import { namedBuildSelection } from "../../test-support/named-build-selection.js";
import * as costs from "../machine/optimization-cost.js";
import * as profiles from "../target/profile.js";
import {
  buildBoingBall,
  buildSource,
  wholeProgramDecision,
} from "./boing-ball-output-test-support.js";
import type { PublishedArtifacts } from "./boing-ball-output-test-support.js";

/**
 * The SID model changes no address, clock count or firmware entry, so a program that does not ask
 * for the model has to come out the same for both. Each program depends on at least one PAL-only
 * rule. Where the selected build names the step of its fact, that step is checked too; the raster
 * rules act after the selection and have no name there.
 */

const SID_6581 = "c64-pal-prg-kernal-6581";
const SID_8580 = "c64-pal-prg-kernal-8580";

const file = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

/** Ledge Room under the module name that `buildSource` selects as the entry. */
const room = async () =>
  (await file("../../../../examples/ledge-room/src/room.blend")).replace(
    /^module Room;/mu,
    "module Game;",
  );

const PREDICATE = `module Game;
let data: byte[8] = [; 0]; let seed: byte = 1; let other: byte = 3; let answer: byte = 0;
function work(): byte {
  for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }
  if (other == 0 && seed >= 5) { return 0; }
  if (seed == 0) { if (other >= 5) { return 0; } } else if (other != 0) { return 2; }
  if (seed >= 5) { return 0; }
  return 2;
}
function main(): void { answer = work(); }`;

/** The pictures' block comes from memory, so no picture address is known to the compiler. */
const BORROWED_PICTURES = `module Game;
function main(): void {
  poke($D018, $14);
  let block: byte = peek($C100);
  let frame: byte = peek($C101);
  c64.vic.setSpritePointer(0, block + frame);
  c64.vic.setSpritePointer(1, block + 2 + frame);
}`;

/** One sprite of two pictures moves to the right; a tone changes in the middle of each move. */
const SOUNDING_SPRITE = `module Game;
const ART: byte[2][64] = [[$FF; 0], [$7E; 0]];
let column: byte = 28;
let frame: byte = 0;
function publish(): void {
  let x: word = 24 + word(column) * 8;
  let block: byte = c64.vic.vicSpriteBlock(&ART);
  poke($D404, $10);
  c64.vic.setSpritePosition(0, x, 189);
  poke($D400, column);
  c64.vic.setSpritePointer(0, block + frame);
  poke($D404, $11);
}
function main(): void {
  poke($D418, 15);
  publish();
  while (true) { column = column + 1; frame = frame ^ 1; publish(); }
}`;

/** The registers this program writes; the ninth bit of X shares one register for all sprites. */
const SOUND_AND_SPRITE: Readonly<Record<number, string>> = {
  0xd400: "pitch",
  0xd404: "gate",
  0xd418: "volume",
  0xd000: "x",
  0xd001: "y",
  0xd010: "ninth",
  0x07f8: "pointer",
};

type Build = (target: string) => Promise<PublishedArtifacts>;

const PROGRAMS: readonly {
  readonly fact: string;
  readonly mode: "speed" | "size";
  readonly build: Build;
  readonly steps: readonly string[];
  /** The build to publish on purpose where a better one, without the step of the fact, would win. */
  readonly publish?: string;
}[] = [
  {
    fact: "PAL raster timing",
    mode: "speed",
    build: (target) => buildBoingBall("speed", undefined, undefined, target),
    steps: [],
  },
  {
    fact: "startup, zero page, VIC, screen and joystick",
    mode: "size",
    build: async (target) => buildSource(await room(), target, "size"),
    steps: [
      "dead-restore",
      "sprite-pointers",
      "ordered-screen-fill",
      "held-raw-rows",
      "direct-actor-publication",
      "resident-initializers",
      "drawing-bias-fill",
    ],
  },
  {
    fact: "sprite registers without a known picture address",
    mode: "size",
    build: (target) => buildSource(BORROWED_PICTURES, target, "size"),
    steps: ["sprite-pointers"],
    publish: "direct:original:full:sprite-pointers",
  },
  {
    fact: "values that memory is known to hold",
    mode: "size",
    build: (target) => buildSource(BORROWED_PICTURES, target, "size"),
    steps: ["known-values"],
  },
  {
    fact: "the KERNAL NMI route",
    mode: "size",
    build: async (target) =>
      buildSource(await file("../../../../test/rd05/fixtures/input-caller.blend"), target, "size"),
    steps: ["wrapping-result-clear"],
  },
  {
    fact: "CPU flags and ordinary RAM",
    mode: "size",
    build: (target) => buildSource(PREDICATE, target, "size"),
    steps: ["predicate-return"],
  },
];

/** The steps of the selected build, in the order in which they were added. */
const selectedSteps = ({ costs }: PublishedArtifacts, mode: "speed" | "size") =>
  String(wholeProgramDecision(costs, mode).selectedCandidateId).split(":");

/** Publish the named build wherever it is offered, until the mocks are restored. */
function publishOnPurpose(name: string | undefined): void {
  if (name === undefined) return;
  // Capture the real rule before the spy replaces the export it is read from.
  const select = costs.selectOptimizationCandidate;
  vi.spyOn(costs, "selectOptimizationCandidate").mockImplementation(
    namedBuildSelection(select, name),
  );
}

/** The two steps for sprite registers, in the order in which they are added. */
const SPRITE_STEPS = ["sprite-coordinates", "sprite-pointers"] as const;

describe("a KERNAL program on PAL machines with either SID", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(PROGRAMS)(
    "should come out the same when it depends on $fact",
    async ({ build, mode, steps, publish }) => {
      publishOnPurpose(publish);
      const original = await build(SID_6581);
      const other = await build(SID_8580);
      expect(other.prg.equals(original.prg), "the same program for both SID models").toBe(true);
      expect(selectedSteps(other, mode)).toEqual(expect.arrayContaining([...steps]));

      // Without the PAL facts the program differs, so the comparison above does test their rules.
      const facts = vi.spyOn(profiles, "isPalKernalPrg").mockReturnValue(false);
      const plain = await build(SID_8580);
      expect(facts).toHaveBeenCalled();
      expect(plain.prg.equals(original.prg), "the program without the facts").toBe(false);
      for (const step of steps) expect(selectedSteps(plain, mode)).not.toContain(step);
    },
    180_000,
  );

  // In size several builds cost the same, and the one that wins need not have the sprite steps in
  // its name. The build with both steps is therefore published on purpose as well.
  it.each([
    { optimization: "none", steps: [], label: "none" },
    { optimization: "speed", steps: SPRITE_STEPS, label: "speed" },
    { optimization: "size", steps: [], label: "size" },
    {
      optimization: "size",
      steps: SPRITE_STEPS,
      label: "size with both sprite steps",
      publish: `closed:original:full:dead-restore:${SPRITE_STEPS.join(":")}`,
    },
  ] as const)(
    "should keep every SID and sprite write in source order in $label",
    async ({ optimization, steps, ...rest }) => {
      publishOnPurpose("publish" in rest ? rest.publish : undefined);
      const built = await buildSource(SOUNDING_SPRITE, SID_8580, optimization);
      if (optimization !== "none")
        expect(selectedSteps(built, optimization)).toEqual(expect.arrayContaining([...steps]));

      const isSid = (address: number) => address >= 0xd400 && address <= 0xd7ff;
      const events: string[] = [];
      const { memory } = runPrg(built.prg, 0x080d, {}, undefined, {
        until: 12_000,
        read: (address) => {
          // The model counts one write for an instruction that reads, writes and writes again.
          if (isSid(address)) throw new Error(`SID read at ${address.toString(16)}`);
          return undefined;
        },
        write: (address, value) => {
          const name = SOUND_AND_SPRITE[address];
          if (name !== undefined) events.push(`${name}=${value}`);
          else if (isSid(address)) throw new Error(`Other SID write at ${address.toString(16)}`);
        },
      });
      // A pointer is the address of the picture divided by 64.
      const block = Number(events.find((event) => event.startsWith("pointer="))?.split("=")[1]);
      expect([memory[block * 64], memory[(block + 1) * 64]]).toEqual([0xff, 0x7e]);
      const start = events.indexOf("volume=15");
      // Columns 28 to 31: from 29 on, X needs its ninth bit.
      const expected = [28, 29, 30, 31].flatMap((column, move) => {
        const x = 24 + column * 8;
        return [
          `gate=${0x10}`,
          `x=${x & 0xff}`,
          "y=189",
          `ninth=${x >> 8}`,
          `pitch=${column}`,
          `pointer=${block + (move % 2)}`,
          `gate=${0x11}`,
        ];
      });
      expect(events.slice(start, start + 1 + expected.length)).toEqual(["volume=15", ...expected]);
    },
    180_000,
  );
});
