import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";

const target = "c64-pal-prg-kernal-6581";
const example = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));

/** Resolve only the source routine entry, never a generated internal continuation. */
function entry(labels: string, module: string, routine: string): number {
  const found = [
    ...labels.matchAll(
      new RegExp(`\\bb65_${module}_${routine}_[^\\s_=]+\\s*=\\s*\\$([0-9a-f]+)`, "giu"),
    ),
  ];
  expect(found, `${module}.${routine} entry`).toHaveLength(1);
  return Number.parseInt(found[0]![1]!, 16);
}

/** Stop at a source routine with the wait armed before execution resumes. */
async function reach(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    const stopped = monitor.waitForStop();
    await monitor.resume();
    expect(await stopped).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/** Load the real published image; an unavailable emulator is missing evidence, not a pass. */
async function inspectBuild(
  project: string,
  optimization: "none" | "size",
  inspect: (monitor: ViceMonitor, labels: string) => Promise<void>,
): Promise<void> {
  const built = await buildProject({ project, optimization });
  if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
  const artifacts = await readProfileArtifacts(built);
  const started = await startVice(
    join(built.generation.directory, built.generation.primaryArtifact),
    100_000_000,
    target,
  );
  if ("kind" in started) throw new Error(started.reason);
  try {
    await inspect(started.monitor, artifacts.labels);
  } finally {
    await stopVice(started);
  }
}

/** Trace exact addresses, including out-of-range stores, without interpreting emitted instructions. */
async function watchWrites(monitor: ViceMonitor, count: number): Promise<Map<number, number>> {
  const addresses = new Map<number, number>();
  for (const base of [0x0400, 0xd800]) {
    for (let index = 0; index < count; index++) {
      addresses.set(await monitor.setAccessTracepoint(base + index, "store"), base + index);
    }
    if (count < 1024) {
      addresses.set(
        await monitor.setAccessTracepointRange(base + count, base + 1023, "store"),
        base + count,
      );
    }
  }
  monitor.takeCheckpointHits();
  return addresses;
}

/** Translate only owned access events; execute stops do not stand in for memory writes. */
function writtenAddresses(
  hits: readonly number[],
  addresses: ReadonlyMap<number, number>,
): number[] {
  return hits.flatMap((hit) => {
    const address = addresses.get(hit);
    return address === undefined ? [] : [address];
  });
}

/** Seed after startup so loader text and cursor blinking cannot manufacture or hide writes. */
async function seedDisplay(monitor: ViceMonitor): Promise<void> {
  await monitor.writeMemory(0x00cc, Uint8Array.of(1));
  await monitor.writeMemory(0x0400, new Uint8Array(1024).fill(0x55));
  await monitor.writeIo(0xd800, new Uint8Array(1024).fill(10));
}

/** Produce the semantic address oracle directly from the source loop, not from compiler output. */
function pairs(count: number): number[] {
  return Array.from({ length: count }, (_, index) => [0x0400 + index, 0xd800 + index]).flat();
}

/** Check every touched value and the entire untouched tail, including index 1,000. */
async function expectFill(monitor: ViceMonitor, count: number): Promise<void> {
  const screen = new Uint8Array(1024).fill(0x55);
  screen.fill(32, 0, count);
  const color = new Uint8Array(1024).fill(10);
  color.fill(1, 0, count);
  expect(await monitor.readMemory(0x0400, 0x07ff)).toEqual(screen);
  expect(Uint8Array.from(await monitor.readIo(0xd800, 0xdbff), (value) => value & 15)).toEqual(
    color,
  );
}

/** Keep termination outside the candidate loop and avoid source-level hardware observers. */
function sourceWithFill(body: string, helpers = ""): string {
  return `module Game;
${helpers}
function fill(): void { ${body} }
function finish(): void { while (true) { asm_nop(); } }
function main(): void { asm_sei(); fill(); finish(); }
`;
}

/** Preserve the original word arithmetic and the order of the two volatile stores. */
function fillBody(count: number, extra = "", bound = String(count)): string {
  return `let cell: word = 0;
  while (cell < ${bound}) {
    poke($0400 + cell, 32);
    poke($D800 + cell, 1);
    ${extra}
    cell = cell + 1;
  }`;
}

describe.sequential("ordered screen fills on PAL 6510/6569/6581 in VICE", () => {
  for (const optimization of ["none", "size"] as const) {
    it.each([0, 1, 255, 256, 257, 768, 1000])(
      `${optimization}: preserves every pair and boundary at %i cells`,
      async (count) => {
        await withProfileProject(sourceWithFill(fillBody(count)), target, async (project) => {
          await inspectBuild(project, optimization, async (monitor, labels) => {
            await reach(monitor, entry(labels, "Game", count === 0 ? "main" : "fill"));
            await seedDisplay(monitor);
            const trace = await watchWrites(monitor, count);
            await reach(monitor, entry(labels, "Game", "finish"));
            expect(writtenAddresses(monitor.takeCheckpointHits(), trace)).toEqual(pairs(count));
            await expectFill(monitor, count);
          });
        });
      },
      180_000,
    );

    it(`${optimization}: preserves both row destinations and the live word exits 40 and 16`, async () => {
      const source = sourceWithFill(`let column: word = 0;
        while (column < 40) {
          poke($0720 + column, 160);
          column = column + 1;
        }
        pokew($C000, column);
        column = 11;
        while (column <= 15) {
          poke($06A8 + column, 160);
          column = column + 1;
        }
        pokew($C002, column);`);
      await withProfileProject(source, target, async (project) => {
        await inspectBuild(project, optimization, async (monitor, labels) => {
          await reach(monitor, entry(labels, "Game", "fill"));
          await seedDisplay(monitor);
          const trace = await watchWrites(monitor, 1000);
          await reach(monitor, entry(labels, "Game", "finish"));
          const ground = Array.from({ length: 40 }, (_, column) => 0x0720 + column);
          const ledge = Array.from({ length: 5 }, (_, column) => 0x06b3 + column);
          expect(writtenAddresses(monitor.takeCheckpointHits(), trace)).toEqual([
            ...ground,
            ...ledge,
          ]);
          const screen = new Uint8Array(1024).fill(0x55);
          for (const address of [...ground, ...ledge]) screen[address - 0x0400] = 160;
          expect(await monitor.readMemory(0x0400, 0x07ff)).toEqual(screen);
          expect(
            Uint8Array.from(await monitor.readIo(0xd800, 0xdbff), (value) => value & 15),
          ).toEqual(new Uint8Array(1024).fill(10));
          expect(await monitor.readMemory(0xc000, 0xc003)).toEqual(Uint8Array.of(40, 0, 16, 0));
        });
      });
    }, 180_000);
  }

  it("executes the unchanged example in size mode with fill, ground and ledge effects in order", async () => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "ordered-room-vice-"));
    try {
      await mkdir(join(root, "src"));
      await copyFile(join(example, "blend65.json"), join(root, "blend65.json"));
      await copyFile(join(example, "src/room.blend"), join(root, "src/room.blend"));
      await inspectBuild(join(root, "blend65.json"), "size", async (monitor, labels) => {
        await reach(monitor, entry(labels, "Room", "drawRoom"));
        await seedDisplay(monitor);
        const trace = await watchWrites(monitor, 1000);
        const lastColor = await monitor.setStoreCheckpoint(0xdbe7);
        const filled = monitor.waitForStop();
        await monitor.resume();
        await filled;
        const fillHits = monitor.takeCheckpointHits();
        expect(fillHits).toContain(lastColor);
        const filledAddresses = writtenAddresses(fillHits, trace);
        expect(await monitor.readMemory(0x0400, 0x07e7)).toEqual(new Uint8Array(1000).fill(32));
        expect(
          Uint8Array.from(await monitor.readIo(0xd800, 0xdbe6), (value) => value & 15),
        ).toEqual(new Uint8Array(999).fill(1));
        await monitor.deleteCheckpoint(lastColor);
        await reach(monitor, entry(labels, "Room", "publishActors"));
        const ground = Array.from({ length: 40 }, (_, column) => 0x0720 + column);
        const ledge = Array.from({ length: 5 }, (_, column) => 0x06b3 + column);
        const token = 0x0400 + 16 * 40 + 13;
        const gate = 0x0400 + 19 * 40 + 29;
        expect([
          ...filledAddresses,
          ...writtenAddresses(monitor.takeCheckpointHits(), trace),
        ]).toEqual([...pairs(1000), ...ground, ...ledge, token, gate]);
        const screen = new Uint8Array(1024).fill(0x55);
        screen.fill(32, 0, 1000);
        for (const address of [...ground, ...ledge]) screen[address - 0x0400] = 160;
        screen[token - 0x0400] = 42;
        screen[gate - 0x0400] = 62;
        expect(await monitor.readMemory(0x0400, 0x07ff)).toEqual(screen);
        const color = new Uint8Array(1024).fill(10);
        color.fill(1, 0, 1000);
        expect(
          Uint8Array.from(await monitor.readIo(0xd800, 0xdbff), (value) => value & 15),
        ).toEqual(color);
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 180_000);

  it.each([
    ["side exit", 257, fillBody(1000, "if (cell == 256) { return; }"), ""],
    ["unknown bound", 1000, fillBody(1000, "", "peekw($C100)"), ""],
    [
      "escaping word",
      1000,
      fillBody(1000, "observe(&cell);"),
      "function observe(address: word): void { pokew($C004, peekw(address)); }",
    ],
  ] as const)(
    "keeps ordered behavior with an unproved %s",
    async (kind, count, body, helpers) => {
      await withProfileProject(sourceWithFill(body, helpers), target, async (project) => {
        await inspectBuild(project, "size", async (monitor, labels) => {
          await reach(monitor, entry(labels, "Game", "fill"));
          await seedDisplay(monitor);
          await monitor.writeMemory(0xc100, Uint8Array.of(0xe8, 3));
          const trace = await watchWrites(monitor, count);
          if (kind === "escaping word") {
            for (const address of [0xc004, 0xc005])
              trace.set(await monitor.setAccessTracepoint(address, "store"), address);
          }
          await reach(monitor, entry(labels, "Game", "finish"));
          const expected =
            kind === "escaping word"
              ? Array.from({ length: count }, (_, index) => [
                  0x0400 + index,
                  0xd800 + index,
                  0xc004,
                  0xc005,
                ]).flat()
              : pairs(count);
          expect(writtenAddresses(monitor.takeCheckpointHits(), trace)).toEqual(expected);
          await expectFill(monitor, count);
          if (kind === "escaping word")
            expect(await monitor.readMemory(0xc004, 0xc005)).toEqual(Uint8Array.of(0xe7, 3));
        });
      });
    },
    180_000,
  );

  it.each(["none", "size", "consuming control"] as const)(
    "%s: distinguishes a CIA1 ICR read from the same final CIA2 write",
    async (variant) => {
      const consume = variant === "consuming control" ? "poke($C001, peek($DC0D));" : "";
      const source = sourceWithFill(`let column: word = 0;
        while (column < 15) {
          poke($DCFF + column, 1);
          column = column + 1;
        }
        ${consume}
        poke($C000, peek($DC0D));`);
      await withProfileProject(source, target, async (project) => {
        await inspectBuild(
          project,
          variant === "none" ? "none" : "size",
          async (monitor, labels) => {
            await reach(monitor, entry(labels, "Game", "fill"));
            const writes = new Map<number, number>();
            const expected = Array.from({ length: 15 }, (_, index) => 0xdcff + index);
            for (const address of expected)
              writes.set(await monitor.setAccessTracepoint(address, "store"), address);
            monitor.takeCheckpointHits();
            // A one-shot Timer A expires before index $0E. Its pending bit survives
            // the safe address calculation but not an added $DC0D dummy read.
            await monitor.writeIo(0xdc0e, Uint8Array.of(0));
            await monitor.writeIo(0xdc04, Uint8Array.of(1, 0));
            await monitor.writeIo(0xdc0e, Uint8Array.of(0x19));
            await reach(monitor, entry(labels, "Game", "finish"));
            expect(writtenAddresses(monitor.takeCheckpointHits(), writes)).toEqual(expected);
            const status = (await monitor.readMemory(0xc000, 0xc000))[0]!;
            expect(status & 1).toBe(variant === "consuming control" ? 0 : 1);
            if (variant === "consuming control")
              expect((await monitor.readMemory(0xc001, 0xc001))[0]! & 1).toBe(1);
          },
        );
      });
    },
    60_000,
  );
});
