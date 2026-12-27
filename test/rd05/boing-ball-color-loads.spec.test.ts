import { describe, expect, it } from "vitest";
import { routineBody } from "../rd04/routine-reader.js";
import { buildProfileSource } from "./profile-fixture.js";

const TARGET = "c64-pal-prg-kernal-6581";
const SAME_COLORS = `module Game;
function main():void {
  poke($D027,2);
  poke($D028,2);
  poke($D029,2);
  poke($D02A,2);
}`;
const CHANGED_COLOR = `module Game;
function main():void {
  poke($D027,2);
  poke($D028,2);
  poke($D029,1);
  poke($D02A,1);
}`;
const INTERRUPTED_COLORS = `module Game;
function main():void {
  poke($D027,2);
  poke($D020,2);
  poke($D028,2);
}`;
const BORDER_OTHER_COLOR = `module Game;
function main():void {
  poke($D027,2);
  poke($D020,0);
  poke($D028,2);
}`;

/**
 * Keep the full window bounded by immediate accumulator loads and accumulator
 * stores in main. Including all intervening instructions catches clobbers or
 * extra work between VIC writes.
 */
async function colorStoreWindow(source: string, goal: "none" | "balanced" | "size") {
  const { assembly } = await buildProfileSource(source, TARGET, goal);
  const body = routineBody(assembly, "main").map((line) => line.toLowerCase());
  const isLoadOrStore = (line: string) => /^(?:lda #|sta )/u.test(line);
  const first = body.findIndex(isLoadOrStore);
  const last = body.findLastIndex(isLoadOrStore);
  return first === -1 ? [] : body.slice(first, last + 1);
}

/**
 * The hardware writes of main as `$address=value`, in order, from immediate
 * register loads and absolute register stores. Any other instruction between
 * the first load and the last store fails, so no register can change unseen.
 */
async function hardwareWrites(source: string, goal: "balanced" | "size") {
  const { assembly } = await buildProfileSource(source, TARGET, goal);
  const body = routineBody(assembly, "main").map((line) => line.toLowerCase());
  const first = body.findIndex((line) => /^ld[axy] #/u.test(line));
  const last = body.findLastIndex((line) => /^st[axy] /u.test(line));
  const registers: Record<string, number | undefined> = {};
  const writes: string[] = [];
  for (const line of body.slice(first, last + 1)) {
    const load = /^ld([axy]) #\$([0-9a-f]{2})$/u.exec(line);
    const store = /^st([axy]) \$([0-9a-f]{4})$/u.exec(line);
    if (load !== null) registers[load[1]!] = Number.parseInt(load[2]!, 16);
    else if (store !== null) writes.push(`$${store[2]}=${registers[store[1]!]}`);
    else throw new Error(`Unexpected instruction among the writes: ${line}`);
  }
  return writes;
}

describe.each(["balanced", "size"] as const)(
  "VIC sprite-color loads with %s optimization",
  (goal) => {
    it("loads one color for four consecutive writes without changing their order", async () => {
      // One 2-byte, 2-cycle load and four 3-byte, 4-cycle stores: 14 bytes and 18 nominal cycles.
      expect(await colorStoreWindow(SAME_COLORS, goal)).toEqual([
        "lda #$02",
        "sta $d027",
        "sta $d028",
        "sta $d029",
        "sta $d02a",
      ]);
    });

    it("loads the new color before the first write that needs it", async () => {
      expect(await colorStoreWindow(CHANGED_COLOR, goal)).toEqual([
        "lda #$02",
        "sta $d027",
        "sta $d028",
        "lda #$01",
        "sta $d029",
        "sta $d02a",
      ]);
    });

    it("shares the sprite-color load across a border-color write of the same value", async () => {
      // A store to a hardware register leaves A unchanged, so the same colour is
      // still there for the next write; all three writes keep their order.
      expect(await colorStoreWindow(INTERRUPTED_COLORS, goal)).toEqual([
        "lda #$02",
        "sta $d027",
        "sta $d020",
        "sta $d028",
      ]);
    });

    it("writes each register its own value when the border colour differs", async () => {
      expect(await hardwareWrites(BORDER_OTHER_COLOR, goal)).toEqual([
        "$d027=2",
        "$d020=0",
        "$d028=2",
      ]);
    });
  },
);

it("loads each color separately when optimization is off", async () => {
  // Four immediate loads and four absolute stores: 20 bytes and 24 nominal cycles.
  expect(await colorStoreWindow(SAME_COLORS, "none")).toEqual([
    "lda #$02",
    "sta $d027",
    "lda #$02",
    "sta $d028",
    "lda #$02",
    "sta $d029",
    "lda #$02",
    "sta $d02a",
  ]);
});
