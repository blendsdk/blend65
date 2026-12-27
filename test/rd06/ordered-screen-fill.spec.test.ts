import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  buildProfileSource,
  profileRecords,
  readProfileArtifacts,
} from "../rd05/profile-fixture.js";

const target = "c64-pal-prg-kernal-6581";
const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));

/** Ignore ACME mnemonic width hints, preserving operand arithmetic such as pointer+1. */
function instructionText(assembly: string): string {
  return assembly
    .split("\n")
    .map((line) => line.split(";")[0]!.replace(/^(\s*[a-z]{3})\+[12](?=\s)/iu, "$1"))
    .join("\n");
}

/** Resolve a source routine without relying on its generated identity suffix. */
function routineName(labels: string, module: string, name: string): string {
  const found = [
    ...labels.matchAll(
      new RegExp(`\\b(b65_${module}_${name}_[^\\s_=]+)\\s*=\\s*\\$[0-9a-f]+`, "giu"),
    ),
  ];
  expect(found, `${module}.${name} has one emitted entry`).toHaveLength(1);
  return found[0]![1]!;
}

/** Attribute shape to one emitted source routine, excluding adjacent routines. */
function routineBody(assembly: string, name: string): string {
  const lines = assembly.split("\n");
  const start = lines.findIndex((line) => line.trim().replace(/:$/u, "") === name);
  expect(start, `assembly entry ${name}`).toBeGreaterThanOrEqual(0);
  const next = lines.findIndex(
    (line, index) =>
      index > start && /^\s*b65_[A-Za-z0-9]+_[A-Za-z0-9]+_[^_\s:]+\s*:?\s*$/u.test(line),
  );
  return instructionText(lines.slice(start + 1, next < 0 ? undefined : next).join("\n"));
}

/** Keep inner-loop line identities so overlaps cannot duplicate stores or hide per-cell setup. */
function innerLoops(body: string) {
  const lines = instructionText(body)
    .split("\n")
    .map((line) => line.trim().toLowerCase());
  const labels = new Map<string, number>();
  lines.forEach((line, index) => {
    if (/^[a-z_][a-z0-9_]*:?$/u.test(line)) labels.set(line.replace(/:$/u, ""), index);
  });
  const ranges = lines.flatMap((line, end) => {
    const branch = /^(?:bne|beq|bcc|bcs|bmi|bpl|bvc|bvs|jmp)\s+([a-z_][a-z0-9_]*)$/u.exec(line);
    const start = branch === null ? undefined : labels.get(branch[1]!);
    return start !== undefined && start < end ? [{ start, end }] : [];
  });
  return ranges
    .filter(
      (outer) =>
        !ranges.some(
          (inner) =>
            inner.start >= outer.start &&
            inner.end <= outer.end &&
            (inner.start > outer.start || inner.end < outer.end),
        ),
    )
    .map(({ start, end }) => ({ start, text: lines.slice(start, end + 1).join("\n") }));
}

/** Resolve a public assembler symbol or address expression to compare pointer homes exactly. */
function operandAddress(operand: string, labels: string): number {
  const compact = operand.replace(/\s+/gu, "").toLowerCase();
  const expression = /^([^+]+)(?:\+(\$[0-9a-f]+|[0-9]+))?$/u.exec(compact);
  if (expression === null) throw new Error(`Unsupported public address expression: ${operand}`);
  const literal = (text: string): number | undefined =>
    /^\$[0-9a-f]+$/u.test(text)
      ? Number.parseInt(text.slice(1), 16)
      : /^[0-9]+$/u.test(text)
        ? Number(text)
        : undefined;
  const base = expression[1]!;
  const symbol = [...labels.matchAll(/([^\s=]+)\s*=\s*\$([0-9a-f]+)/giu)].find(
    (match) => match[1]!.toLowerCase() === base,
  );
  const address =
    literal(base) ?? (symbol === undefined ? undefined : Number.parseInt(symbol[2]!, 16));
  if (address === undefined) throw new Error(`Unresolved public pointer home: ${operand}`);
  return address + (expression[2] === undefined ? 0 : literal(expression[2])!);
}

/**
 * Find the two high-byte writes that belong to Room's shared page advance.
 * The seeded first entry falls through. Each later entry follows INY setting
 * Z on wrap, while the ordinary repeats start at the stores after the advance.
 * Any other shape gets no exception to the per-cell check.
 */
function roomPageAdvanceWrites(
  body: string,
  labels: string,
  room: { readonly entry: number; readonly prg: Uint8Array },
): ReadonlySet<number> {
  const lines = body
    .split("\n")
    .map((text, line) => ({ text: text.trim().toLowerCase(), line }))
    .filter(({ text }) => text !== "" && !/^\*\s*=\s*\$[0-9a-f]+$/u.test(text));
  const normalized = lines.map(({ text }) => text).join("\n");
  const pattern = new RegExp(
    [
      "^tay",
      "sty (?<screenLow>\\S+)",
      "sty (?<colorLow>\\S+)",
      "ldx #\\$03",
      "lda #\\$d7",
      "sta (?<colorSeed>\\S+)",
      "(?<advance>[a-z_]\\w*):",
      "inx",
      "(?<screenStep>stx (?<screenHigh>\\S+))",
      "(?<colorStep>inc (?<colorHigh>\\S+))",
      "(?<cells>[a-z_]\\w*):",
      "lda #\\$20",
      "sta \\((?<screen>[^)\\n]+)\\),\\s*y",
      "lda #\\$01",
      "sta \\((?<color>[^)\\n]+)\\),\\s*y",
      "iny",
      "beq \\k<advance>",
      "(?:[a-z_]\\w*:\\n)*cpy #\\$e8",
      "bne \\k<cells>",
      "(?:[a-z_]\\w*:\\n)*cpx #\\$07",
      "bne \\k<cells>$",
    ].join("\n"),
    "dgm",
  );
  const [match, other] = [...normalized.matchAll(pattern)];
  const names = match?.groups;
  const spans = match?.indices?.groups;
  if (match === undefined || other !== undefined || names === undefined || spans === undefined)
    return new Set();
  const atLine = (offset: number) => normalized.slice(0, offset).split("\n").length - 1;
  const first = atLine(match.index);
  const setup = lines.slice(0, first);

  // Encode the straight-line setup and follow the constants it puts in A and
  // X. TAY must copy a zero, whichever register the zero came through; the
  // encoding is compared with the linked bytes below, so this is what runs.
  const prefix: number[] = [];
  const known: { a: number | undefined; x: number | undefined } = { a: undefined, x: undefined };
  for (const { text } of setup) {
    if (text.endsWith(":")) continue;
    const load = /^ld([ax]) #\$([0-9a-f]{2})$/u.exec(text);
    const store = /^st([ax]) \$([0-9a-f]{4})$/u.exec(text);
    if (load !== null) {
      const value = Number.parseInt(load[2]!, 16);
      known[load[1] === "a" ? "a" : "x"] = value;
      prefix.push(load[1] === "a" ? 0xa9 : 0xa2, value); // LDA or LDX #imm
    } else if (text === "txa") {
      known.a = known.x;
      prefix.push(0x8a); // TXA
    } else if (store !== null) {
      // STA or STX absolute; a store leaves both registers alone.
      const address = Number.parseInt(store[2]!, 16);
      prefix.push(store[1] === "a" ? 0x8d : 0x8e, address & 0xff, address >> 8);
    } else return new Set();
  }
  if (known.a !== 0) return new Set();

  const screen = operandAddress(names.screen!, labels);
  const color = operandAddress(names.color!, labels);
  if (
    screen < 0 ||
    color < 0 ||
    screen >= 0xff ||
    color >= 0xff ||
    Math.abs(screen - color) < 2 ||
    operandAddress(names.screenLow!, labels) !== screen ||
    operandAddress(names.colorLow!, labels) !== color ||
    operandAddress(names.screenHigh!, labels) !== screen + 1 ||
    operandAddress(names.colorHigh!, labels) !== color + 1 ||
    operandAddress(names.colorSeed!, labels) !== color + 1
  )
    return new Set();

  // Match linked bytes from the routine entry through the last cell repeat.
  // This proves that the initial path sets Y to zero and that nothing can
  // separate INY and BEQ, even if the listing uses multiple origins.
  const bootstrap = [0xa8, 0x84, screen, 0x84, color, 0xa2, 0x03, 0xa9, 0xd7, 0x85, color + 1];
  const advance = [0xe8, 0x86, screen + 1, 0xe6, color + 1]; // INX; STX; INC
  const storePair = [0xa9, 0x20, 0x91, screen, 0xa9, 0x01, 0x91, color];
  const step = [0xc8, 0xf0, 0xf0]; // INY; BEQ -16 to the advance
  const tail = [0xc0, 0xe8, 0xd0, 0xf1, 0xe0, 0x07, 0xd0, 0xed]; // Both BNEs target the stores.
  const advanceAddress = operandAddress(names.advance!, labels);
  const { entry, prg } = room;
  const expected = [...prefix, ...bootstrap, ...advance, ...storePair, ...step, ...tail];
  const loadAddress = (prg[0] ?? 0) | ((prg[1] ?? 0) << 8);
  const prgOffset = entry - loadAddress + 2;
  if (
    prgOffset < 2 ||
    advanceAddress !== entry + prefix.length + bootstrap.length ||
    operandAddress(names.cells!, labels) !== advanceAddress + advance.length ||
    expected.some((byte, index) => prg[prgOffset + index] !== byte)
  )
    return new Set();

  // Resolve other branch destinations rather than comparing their names.
  // An equated symbol can land at an opcode which has no inline label.
  const last = atLine(match.index + match[0].length);
  for (const { text } of lines.slice(last + 1)) {
    const edge = /^(?:bne|beq|bcc|bcs|bmi|bpl|bvc|bvs|jmp|jsr)\s+(.+)$/u.exec(text);
    if (edge === null) continue;
    try {
      const target = operandAddress(edge[1]!, labels);
      if (target >= entry && target < entry + expected.length) return new Set();
    } catch {
      return new Set();
    }
  }
  return new Set([
    lines[atLine(spans.screenStep![0])]!.line,
    lines[atLine(spans.colorStep![0])]!.line,
  ]);
}

/** Accept indexed absolute stores or stable pointer pages, not rebuilt word addresses per cell. */
function expectIndexedCells(
  body: string,
  labels: string,
  room?: { readonly entry: number; readonly prg: Uint8Array },
): void {
  body = instructionText(body);
  const advanceWrites =
    room === undefined ? new Set<number>() : roomPageAdvanceWrites(body, labels, room);
  const loops = innerLoops(body).filter(({ text }) => /\bsta\b/u.test(text));
  expect(loops.length, "real bounded loops, not an unrolled strip").toBeGreaterThan(0);
  const indexedStores = (text: string) =>
    text.match(/\bsta\s+(?:[^()\n,;]+\s*,\s*[xy]|\([^)]+\)\s*,\s*y)\b/giu) ?? [];
  const loopStoreLines = new Set<number>();
  for (const { start, text } of loops) {
    text.split("\n").forEach((line, index) => {
      if (indexedStores(line).length > 0) loopStoreLines.add(start + index);
    });
  }
  expect(indexedStores(body).length, "indexed cell stores belong to bounded loops").toBe(
    loopStoreLines.size,
  );
  const scalarCells = [...body.matchAll(/\bsta\s+\$([0-9a-f]+)\s*(?:;[^\n]*)?$/gimu)].filter(
    (match) => {
      const address = Number.parseInt(match[1]!, 16);
      return (address >= 0x0400 && address < 0x07e8) || (address >= 0xd800 && address < 0xdbe8);
    },
  );
  expect(scalarCells.length, "no unrolled strip of constant cell addresses").toBeLessThanOrEqual(2);
  for (const { start, text: loop } of loops) {
    const indexed = [...loop.matchAll(/\bsta\s+(?:[^()\n,;]+\s*,\s*[xy]|\(([^)]+)\)\s*,\s*y)\b/gu)];
    expect(indexed.length, "each cell loop has a native indexed destination").toBeGreaterThan(0);
    for (const store of indexed) {
      const pointer = store[1];
      if (pointer === undefined) continue;
      const home = operandAddress(pointer, labels);
      const writes = loop.split("\n").flatMap((line, index) => {
        const match = /\b(?:sta|stx|sty|inc|dec)\s+([^\n]+)/u.exec(line);
        const operand = match?.[1];
        return operand === undefined || /[(),]/u.test(operand)
          ? []
          : [{ address: operandAddress(operand, labels), line: start + index }];
      });
      expect(
        writes.map(({ address }) => address),
        "pointer low byte stays fixed within an indexed page",
      ).not.toContain(home);
      expect(
        writes.filter(({ line }) => !advanceWrites.has(line)).map(({ address }) => address),
        "pointer high byte is not set up for every cell",
      ).not.toContain(home + 1);
    }
  }
}

/** Keep the source counter a word; termination is legal without adding address observers. */
function fillSource(count: number, extra = "", bound = String(count)): string {
  return `module Game;
function fill(): void {
  let cell: word = 0;
  while (cell < ${bound}) {
    poke($0400 + cell, 32);
    poke($D800 + cell, 1);
    ${extra}
    cell = cell + 1;
  }
}
function main(): void { fill(); }
`;
}

/** Compare the complete serialized image, including startup, helpers, assets and padding. */
function expectClosedSize(
  selected: Awaited<ReturnType<typeof readProfileArtifacts>>,
  baseline: Awaited<ReturnType<typeof readProfileArtifacts>>,
): void {
  expect([...selected.prg.subarray(0, 2)]).toEqual([1, 8]);
  expect(selected.prg.length - 2).toBeLessThanOrEqual(51_199);
  expect(selected.prg.length).toBeLessThan(baseline.prg.length);
  const code = profileRecords(selected.costs.entries).filter(
    (entry) => entry.kind === "bytes" && entry.component === "code",
  );
  expect(code.length, "public cost report attributes emitted code").toBeGreaterThan(0);
  for (const entry of code) {
    expect(typeof entry.bytes).toBe("number");
    expect(entry.bytes).toBeGreaterThan(0);
  }
}

describe("ordered cell shape oracle with hand-written ACME fragments", () => {
  it("counts overlapping loop stores by source position, not by text or repeated membership", () => {
    expectIndexedCells(
      `first:
        sta+2 $0400,x
second:
        sta+2 $D800,x
        bne first
        sta+2 $0400,x
        jmp+2 second`,
      "",
    );
  });

  it("still rejects an indexed store outside every loop even when its text repeats inside", () => {
    expect(() =>
      expectIndexedCells(
        `sta+2 $0400,x
loop:
        sta+2 $0400,x
        dex
        bne loop`,
        "",
      ),
    ).toThrow(/indexed cell stores belong to bounded loops/u);
  });

  it.each(["plain", "width overrides"])("accepts word-counter indexed writes with %s", (syntax) => {
    const zp = syntax === "plain" ? "" : "+1";
    const absolute = syntax === "plain" ? "" : "+2";
    expectIndexedCells(
      `loop:
      ldx${zp} counter
      lda #$a0
      sta${absolute} $0720,x
      inc${zp} counter
      bne carryDone
      inc${zp} counter+1
carryDone:
      lda${zp} counter
      cmp #$28
      beq exit
      jmp${absolute} loop
exit:
      rts`,
      "counter = $30",
    );
  });

  it.each(["plain", "width overrides"])("rejects per-cell pointer setup with %s", (syntax) => {
    const zp = syntax === "plain" ? "" : "+1";
    const absolute = syntax === "plain" ? "" : "+2";
    for (const destination of ["pointer", "pointer+1"]) {
      const body = `loop:
        lda #$04
        sta${zp} ${destination}
        ldy #$00
        lda #$20
        sta${zp} (pointer),y
        jmp${absolute} loop`;
      expect(() => expectIndexedCells(body, "pointer = $02")).toThrow(
        destination === "pointer" ? /pointer low byte/u : /pointer high byte/u,
      );
    }
  });

  // The ordinary repeats enter at the store pair. Only Y wrapping reaches the advance.
  const sharedPage = `lda #$00
    tay
    sty $04
    sty $02
    ldx #$03
    lda #$d7
    sta $03
  advance:
    inx
    stx $05
    inc $03
  cells:
    lda #$20
    sta ($04),y
    lda #$01
    sta ($02),y
    iny
    beq advance
    cpy #$e8
    bne cells
    cpx #$07
    bne cells
    rts`;
  const sharedPageLabels = "advance = $090d\ncells = $0912\nwrapAlias = $091b";
  const sharedPagePrg = Uint8Array.of(
    0x00,
    0x09, // PRG load address
    0xa9,
    0x00,
    0xa8,
    0x84,
    0x04,
    0x84,
    0x02,
    0xa2,
    0x03,
    0xa9,
    0xd7,
    0x85,
    0x03,
    0xe8,
    0x86,
    0x05,
    0xe6,
    0x03,
    0xa9,
    0x20,
    0x91,
    0x04,
    0xa9,
    0x01,
    0x91,
    0x02,
    0xc8,
    0xf0,
    0xf0,
    0xc0,
    0xe8,
    0xd0,
    0xf1,
    0xe0,
    0x07,
    0xd0,
    0xed,
    0x60,
  );
  const sharedPageRoom = { entry: 0x0900, prg: sharedPagePrg };

  it("allows the Room page advance on Y wrap", () => {
    expectIndexedCells(sharedPage, sharedPageLabels, sharedPageRoom);
  });

  it.each([
    ["inverts the wrap branch", sharedPage.replace("beq advance", "bne advance")],
    [
      "routes a cell repeat through an alias onto a pointer update",
      sharedPage.replace("stx $05", "update:\n    stx $05").replace("bne cells", "bne update"),
    ],
    ["writes to the same high byte per cell", sharedPage.replace("cells:", "cells:\n    stx $05")],
  ])("rejects a Room page advance that %s", (_fault, body) => {
    expect(() => expectIndexedCells(body, sharedPageLabels, sharedPageRoom)).toThrow(
      /pointer high byte/u,
    );
  });

  // The zero for TAY may come through X: the setup loads it there and copies it to A.
  const zeroThroughX = (setup: string, bytes: readonly number[]) => {
    const entry = 0x0902 - bytes.length; // The bootstrap keeps its address.
    const prg = Uint8Array.of(entry & 0xff, entry >> 8, ...bytes, ...sharedPagePrg.subarray(4));
    return [sharedPage.replace("lda #$00", setup), { entry, prg }] as const;
  };

  it("allows the Room page advance when the zero reaches A from X", () => {
    const [body, room] = zeroThroughX("ldx #$00\n    txa", [0xa2, 0x00, 0x8a]);
    expectIndexedCells(body, sharedPageLabels, room);
  });

  it.each([
    ["copies a non-zero X", "ldx #$01\n    txa", [0xa2, 0x01, 0x8a]],
    ["copies an X the setup never set", "txa", [0x8a]],
    [
      "reads as a zero in the listing but links a non-zero X",
      "ldx #$00\n    txa",
      [0xa2, 0x01, 0x8a],
    ],
  ])("rejects a Room page advance whose setup %s", (_fault, setup, bytes) => {
    const [body, room] = zeroThroughX(setup, bytes);
    expect(() => expectIndexedCells(body, sharedPageLabels, room)).toThrow(/pointer high byte/u);
  });

  it("rejects an equated target on the Room wrap branch", () => {
    const body = sharedPage.replace("rts", "jmp wrapAlias");
    const prg = Uint8Array.of(...sharedPagePrg.subarray(0, -1), 0x4c, 0x1b, 0x09);
    expect(() => expectIndexedCells(body, sharedPageLabels, { ...sharedPageRoom, prg })).toThrow(
      /pointer high byte/u,
    );
  });

  it("rejects a Room routine entry at the wrap branch", () => {
    const body = `* = $0900\n${sharedPage}`;
    const symbols = `${sharedPageLabels}\ndrawRoom = $091b`;
    const room = { ...sharedPageRoom, entry: operandAddress("drawRoom", symbols) };
    expect(() => expectIndexedCells(body, symbols, room)).toThrow(/pointer high byte/u);
  });

  it("rejects a split segment that leaves room for a flag clobber before the Room wrap branch", () => {
    const body = sharedPage
      .replace("beq advance", "* = $091d\n    beq advance")
      .concat("\n    * = $091b\n    cmp #$01");
    const prg = Uint8Array.of(
      ...sharedPagePrg.subarray(0, 2 + 0x1b),
      0xc9,
      0x01, // The gap contains CMP #1, which makes the wrap branch take every time.
      0xf0,
      0xee,
      0xc0,
      0xe8,
      0xd0,
      0xef,
      0xe0,
      0x07,
      0xd0,
      0xeb,
      0x60,
    );
    expect(() => expectIndexedCells(body, sharedPageLabels, { ...sharedPageRoom, prg })).toThrow(
      /pointer high byte/u,
    );
  });
});

describe("ordered screen and Color RAM address selection", () => {
  it("selects the unchanged public room and wins on complete image size", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "ordered-room-"));
    try {
      await mkdir(join(root, "src"));
      await copyFile(join(example, "blend65.json"), join(root, "blend65.json"));
      await copyFile(join(example, "src/room.blend"), join(root, "src/room.blend"));
      const artifacts = [];
      for (const optimization of ["none", "size"] as const) {
        const built = await buildProject({ project: join(root, "blend65.json"), optimization });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        artifacts.push(await readProfileArtifacts(built));
      }
      const [baseline, selected] = artifacts;
      if (baseline === undefined || selected === undefined)
        throw new Error("Missing public builds");
      const name = routineName(selected.labels, "Room", "drawRoom");
      const body = routineBody(selected.assembly, name);
      expectIndexedCells(body, selected.labels, {
        entry: operandAddress(name, selected.labels),
        prg: selected.prg,
      });
      expectClosedSize(selected, baseline);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["ground", "0", "column < 40", "$0720"],
    ["ledge after a dominating reset", "40; column = 11", "column <= 15", "$06A8"],
  ])(
    "selects native indexing for the word counter at %s",
    async (_site, initial, condition, base) => {
      const source = `module Game;
function row(): void {
  let column: word = ${initial};
  while (${condition}) {
    poke(${base} + column, 160);
    column = column + 1;
  }
}
function main(): void { row(); }
`;
      const built = await buildProfileSource(source, target, "size");
      expectIndexedCells(
        routineBody(built.assembly, routineName(built.labels, "Game", "row")),
        built.labels,
      );
    },
  );

  it("selects bounded pages and a tail without per-cell full-width setup", async () => {
    const source = fillSource(1000);
    const baseline = await buildProfileSource(source, target, "none");
    const selected = await buildProfileSource(source, target, "size");
    expectIndexedCells(
      routineBody(selected.assembly, routineName(selected.labels, "Game", "fill")),
      selected.labels,
    );
    expectClosedSize(selected, baseline);
  });

  it.each([0, 1, 255, 256, 257, 768, 1000])(
    "builds the exact %i-cell boundary without requiring a setup-dominated cost win",
    async (count) => {
      const built = await buildProfileSource(fillSource(count), target, "size");
      expect([...built.prg.subarray(0, 2)]).toEqual([1, 8]);
      if (count >= 255) {
        expectIndexedCells(
          routineBody(built.assembly, routineName(built.labels, "Game", "fill")),
          built.labels,
        );
      }
    },
  );

  it.each([
    ["side exit", fillSource(1000, "if (cell == 256) { return; }")],
    ["unknown bound", fillSource(1000, "", "peekw($C100)")],
    [
      "escaping counter",
      fillSource(1000, "observe(&cell);").replace(
        "function fill",
        "function observe(address: word): void { pokew($C004, peekw(address)); }\nfunction fill",
      ),
    ],
  ])("keeps ordinary runtime address delivery for an unproved %s", async (_case, source) => {
    const built = await buildProfileSource(source, target, "size");
    const body = routineBody(built.assembly, routineName(built.labels, "Game", "fill"));
    expect(body).toMatch(/\bsta\s+\([^)]+\)\s*,\s*y\b/iu);
  });

  it("does not introduce the CIA interrupt-consuming wrong-page read", async () => {
    const source = `module Game;
function main(): void {
  let column: word = 0;
  while (column < 15) {
    poke($DCFF + column, 1);
    column = column + 1;
  }
}
`;
    const built = await buildProfileSource(source, target, "size");
    const body = routineBody(built.assembly, routineName(built.labels, "Game", "main"));
    // At index $0E this base would read CIA1 ICR at $DC0D before writing $DD0D.
    for (const store of body.matchAll(/\bsta\s+([^()\n,;]+)\s*,\s*[xy]\b/giu)) {
      expect(operandAddress(store[1]!, built.labels)).not.toBe(0xdcff);
    }
  });
});
