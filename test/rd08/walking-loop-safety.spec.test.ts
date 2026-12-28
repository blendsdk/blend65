import { describe, it } from "vitest";
import { expectTraces, MODES, type Program, read, records, store } from "./walking-loop-support.js";

/**
 * Walks through arrays and records that must stay right however the
 * compiler advances their addresses: a store that can reach the element a
 * later trip tests, a call that changes the walked array, a counter used
 * after the loop, a value the caller keeps across a walking call, a walk
 * that ends right below the I/O area, and a counter that ends at the
 * largest value of its type. Each is checked by its results and by the
 * order and number of the stores the program can see; none carries a cost
 * limit.
 *
 * Each program walks a placed array whose contents the test writes into
 * memory before `main` runs. Every published program, in every mode, runs
 * from `main` on a plain 6502 model; it has no KERNAL ROM, I/O chips or
 * interrupts, so each program ends in an endless loop and the run stops
 * after a fixed clock budget. The run records the volatile reads, the
 * stores to the program's arrays and outputs, and every store to the I/O
 * area, in order. A read from an I/O register the source does not read is
 * refused, so the walk below the I/O area cannot touch a device unseen.
 * The exact order of stores to the placed arrays is required here; whether ordinary stores may be
 * reordered has not been decided yet, so this order is not a language rule.
 *
 * A walk beside decimal arithmetic is not here: the model refuses decimal
 * arithmetic.
 */

// ---------------------------------------------------------------------------
// Walks that must stay right

const ENEMY = `struct Enemy {
  x: byte;
  hp: byte;
  frame: byte;
}
place(at: $C100) let enemies: Enemy[10];`;

const XS = [3, 8, 12, 5, 20, 7, 9, 14, 30, 1];
const MIXED_HP = [5, 0, 3, 0, 0, 7, 1, 0, 2, 9];
const FRAMES = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
const GOLD = [20, 21, 22, 23, 24, 25, 26, 27, 28];

/** The frame stores of `enemies[i].frame += 1` for every element with hit points left. */
function frameStores(hp: readonly number[]): string[] {
  return hp.flatMap((points, index) =>
    points === 0 ? [] : [store(0xc102 + 3 * index, (FRAMES[index] ?? 0) + 1)],
  );
}

const STORE_REACHES_CONDITION: Program = {
  name: "a store that can reach the element a later trip tests",
  source: `module Game;
place(at: $C100) let flags: byte[16];
function main(): void {
  let shift: byte = peek($C010);
  for (let i: byte = 0; i < 8; i += 1) {
    if (flags[i] != 0) {
      flags[i + shift] = 0;
    }
  }
  while (true) {}
}`,
  watched: [[0xc100, 0xc10f]],
  runs: [
    {
      label: "each store clears the next element",
      memory: [[0xc100, [1, 1, 1, 0, 1, 1, 0, 1]]],
      inputs: { 0xc010: [1] },
      trace: [read(0xc010), store(0xc101, 0), store(0xc103, 0), store(0xc105, 0), store(0xc108, 0)],
    },
    {
      label: "each store clears its own element",
      memory: [[0xc100, [1, 1, 0, 0, 0, 0, 0, 1]]],
      inputs: { 0xc010: [0] },
      trace: [read(0xc010), store(0xc100, 0), store(0xc101, 0), store(0xc107, 0)],
    },
  ],
};

const CALL_CHANGES_ARRAY: Program = {
  name: "a call inside the walk that changes the walked array",
  source: `module Game;
place(at: $C100) let cells: byte[8];
function spread(at: byte): void {
  cells[at + 1] = cells[at];
}
function main(): void {
  for (let i: byte = 0; i < 7; i += 1) {
    if (cells[i] == 5) {
      spread(i);
    }
  }
  while (true) {}
}`,
  watched: [[0xc100, 0xc107]],
  runs: [
    {
      label: "the value spreads to the end",
      memory: [[0xc100, [5, 0, 0, 7, 5, 0, 1, 0]]],
      inputs: {},
      trace: [1, 2, 3, 4, 5, 6, 7].map((index) => store(0xc100 + index, 5)),
    },
    {
      label: "the value starts in the middle",
      memory: [[0xc100, [0, 0, 5, 0, 0, 0, 0, 0]]],
      inputs: {},
      trace: [3, 4, 5, 6, 7].map((index) => store(0xc100 + index, 5)),
    },
  ],
};

const COUNTER_AFTER_THE_LOOP: Program = {
  name: "a counter used after the loop ends or breaks",
  source: `module Game;
place(at: $C100) let cells: byte[16];
function main(): void {
  let i: byte = 0;
  while (i < 10) {
    if (cells[i] == 0) {
      break;
    }
    cells[i] = cells[i] - 1;
    i += 1;
  }
  poke($C000, i);
  while (true) {}
}`,
  watched: [
    [0xc000, 0xc000],
    [0xc100, 0xc10f],
  ],
  runs: [
    {
      label: "a break at the fifth element",
      memory: [[0xc100, [3, 3, 3, 3, 0, 3, 3, 3, 3, 3]]],
      inputs: {},
      trace: [0, 1, 2, 3].map((index) => store(0xc100 + index, 2)).concat(store(0xc000, 4)),
    },
    {
      label: "the loop runs to its end",
      memory: [[0xc100, [9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 0]]],
      inputs: {},
      trace: Array.from({ length: 10 }, (_, index) => store(0xc100 + index, 8)).concat(
        store(0xc000, 10),
      ),
    },
  ],
};

// Three-byte records from $C135: no record or field address has the
// counter as its low byte, so publishing an address instead of the counter
// cannot pass.
const COUNTER_AFTER_A_RECORD_WALK: Program = {
  name: "a counter used after a walk through records that ends or breaks",
  source: `module Game;
struct Slot {
  hp: byte;
  gold: byte;
  level: byte;
}
place(at: $C135) let slots: Slot[12];
function main(): void {
  let i: byte = 0;
  while (i < 8) {
    if (slots[i].hp == 0) {
      break;
    }
    slots[i].gold = slots[i].gold + 1;
    i += 1;
  }
  poke($C000, i);
  while (true) {}
}`,
  watched: [
    [0xc000, 0xc000],
    [0xc135, 0xc158],
  ],
  runs: [
    {
      label: "a break at the sixth record",
      memory: [[0xc135, records([4, 4, 4, 4, 4, 0, 4, 4, 4], GOLD, GOLD)]],
      inputs: {},
      trace: [0, 1, 2, 3, 4]
        .map((index) => store(0xc136 + 3 * index, (GOLD[index] ?? 0) + 1))
        .concat(store(0xc000, 5)),
    },
    {
      label: "the walk runs to its end",
      memory: [[0xc135, records([4, 4, 4, 4, 4, 4, 4, 4, 0], GOLD, GOLD)]],
      inputs: {},
      trace: [0, 1, 2, 3, 4, 5, 6, 7]
        .map((index) => store(0xc136 + 3 * index, (GOLD[index] ?? 0) + 1))
        .concat(store(0xc000, 8)),
    },
  ],
};

const VALUE_ACROSS_A_WALKING_CALL: Program = {
  name: "a caller's value kept across a call that walks records",
  source: `module Game;
${ENEMY}
function tick(): void {
  for (let i: byte = 0; i < 10; i += 1) {
    if (enemies[i].hp > 0) {
      enemies[i].frame += 1;
    }
  }
}
function main(): void {
  let colour: byte = peek($C010);
  poke($D020, colour);
  tick();
  poke($D021, colour);
  while (true) {}
}`,
  watched: [[0xc100, 0xc11d]],
  runs: [
    {
      label: "colour 6",
      memory: [[0xc100, records(XS, MIXED_HP, FRAMES)]],
      inputs: { 0xc010: [6] },
      trace: [read(0xc010), store(0xd020, 6), ...frameStores(MIXED_HP), store(0xd021, 6)],
    },
  ],
};

// $CFF0-$CFFF is the last RAM below the I/O area at $D000. On the KERNAL
// profile used here the program's RAM ends there; only takeover profiles
// expose RAM above the I/O area, at $E000.
const WALK_BELOW_IO: Program = {
  name: "a walk that ends right below the I/O area",
  source: `module Game;
place(at: $CFF0) let tail: byte[16];
function main(): void {
  let count: byte = 0;
  for (let i: byte = 0; i < 16; i += 1) {
    if (tail[i] != 0) {
      count += 1;
      tail[i] = 0;
    }
  }
  poke($C000, count);
  while (true) {}
}`,
  watched: [
    [0xc000, 0xc000],
    [0xcff0, 0xcfff],
  ],
  runs: [
    {
      label: "the last byte below the I/O area set",
      memory: [[0xcff0, [0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7, 9]]],
      inputs: {},
      trace: [store(0xcff1, 0), store(0xcffe, 0), store(0xcfff, 0), store(0xc000, 3)],
    },
  ],
};

const COUNTER_TO_THE_TOP: Program = {
  name: "a counter that ends at the largest byte value",
  source: `module Game;
place(at: $C200) let table: byte[256];
function main(): void {
  let i: byte = 200;
  while (true) {
    table[i] = i ^ $FF;
    if (i == 255) {
      break;
    }
    i += 1;
  }
  poke($C000, i);
  while (true) {}
}`,
  watched: [
    [0xc000, 0xc000],
    [0xc200, 0xc2ff],
  ],
  runs: [
    {
      label: "200 to 255",
      memory: [],
      inputs: {},
      trace: Array.from({ length: 56 }, (_, index) =>
        store(0xc200 + 200 + index, (200 + index) ^ 0xff),
      ).concat(store(0xc000, 255)),
    },
  ],
};

const SAFETY = [
  STORE_REACHES_CONDITION,
  CALL_CHANGES_ARRAY,
  COUNTER_AFTER_THE_LOOP,
  COUNTER_AFTER_A_RECORD_WALK,
  VALUE_ACROSS_A_WALKING_CALL,
  WALK_BELOW_IO,
  COUNTER_TO_THE_TOP,
];

// ---------------------------------------------------------------------------
// Checks

describe("walking loop safety: stores and reads keep the source's order", () => {
  for (const program of SAFETY)
    describe(program.name, () => {
      it.each(MODES)(
        "should make the source's reads and stores in %s",
        async (mode) => {
          await expectTraces(program, mode);
        },
        180_000,
      );
    });
});
