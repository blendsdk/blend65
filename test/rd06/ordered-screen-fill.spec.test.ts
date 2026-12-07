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

/** Accept indexed absolute stores or stable pointer pages, not rebuilt word addresses per cell. */
function expectIndexedCells(body: string, labels: string): void {
  body = instructionText(body);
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
  for (const { text: loop } of loops) {
    const indexed = [...loop.matchAll(/\bsta\s+(?:[^()\n,;]+\s*,\s*[xy]|\(([^)]+)\)\s*,\s*y)\b/gu)];
    expect(indexed.length, "each cell loop has a native indexed destination").toBeGreaterThan(0);
    for (const store of indexed) {
      const pointer = store[1];
      if (pointer === undefined) continue;
      const home = operandAddress(pointer, labels);
      const writes = [...loop.matchAll(/\b(?:sta|stx|sty|inc|dec)\s+([^\n]+)/gu)]
        .filter((match) => !/[(),]/u.test(match[1]!))
        .map((match) => operandAddress(match[1]!, labels));
      expect(writes, "pointer low byte stays fixed within an indexed page").not.toContain(home);
      expect(writes, "pointer high byte is not set up for every cell").not.toContain(home + 1);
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
      const body = routineBody(selected.assembly, routineName(selected.labels, "Room", "drawRoom"));
      expectIndexedCells(body, selected.labels);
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
