import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { expect, it } from "vitest";
import { labels } from "../rd05/boing-ball-fixture.js";
import { profileRecord, profileRecords, readProfileArtifacts } from "../rd05/profile-fixture.js";
import { withLibraryVice } from "../rd05/source-library-fixture.js";

/** Resolve the linked symbol; the expected instruction bytes use its actual placed address. */
function roomAddress(symbols: ReadonlyMap<string, number>, name: string): number {
  const found = [...symbols].filter(
    ([label]) =>
      label.startsWith(`b65_Room_${name}_`) &&
      /^[0-9a-f]+$/u.test(label.slice(`b65_Room_${name}_`.length)),
  );
  expect(found, name).toHaveLength(1);
  return found[0]![1];
}

it("clears the first pointer's carry before delivering the second pointer", async () => {
  const example = new URL("../../examples/ledge-room/", import.meta.url);
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "actor-pointer-wrap-"));
  try {
    await mkdir(join(root, "src"));
    const project = join(root, "blend65.json");
    await copyFile(new URL("blend65.json", example), project);
    await copyFile(new URL("src/room.blend", example), join(root, "src", "room.blend"));
    const built = await buildProject({ project, optimization: "size" });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    expect(artifacts.costs.decisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "size.whole-program",
          selectedCandidateId: expect.stringMatching(
            /:direct-actor-publication:byte-unit-updates:frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms:zero-page-residents:resident-initializers:guarded-column-updates:private-floor-carry:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-boolean-transitions:private-byte-arguments:guarded-support:sprite-between-bodies(?::known-values)?$/u,
          ),
        }),
      ]),
    );
    const symbols = labels(artifacts.labels);
    const publish = roomAddress(symbols, "publishActors");
    const phase = roomAddress(symbols, "animationFrame");
    const spriteBlock = roomAddress(symbols, "SPRITES") / 64;
    const qualifiedActor = "src/room.blend::Room.publishActors";
    const body = profileRecords(artifacts.debug.functions).find(
      ({ qualifiedName }) => qualifiedName === qualifiedActor,
    );
    expect(body?.rangeIndexes, "placed publication ranges").toEqual(expect.any(Array));
    if (!Array.isArray(body?.rangeIndexes)) throw new Error("Missing placed publication ranges");
    const ranges = profileRecords(artifacts.debug.ranges);
    let finish = publish;
    for (const index of body.rangeIndexes) {
      const range = profileRecord(ranges[index]?.machine);
      expect(range.start).toBe(finish);
      if (typeof range.end !== "number") throw new Error("Missing placed publication range end");
      finish = range.end;
    }
    expect(finish - publish).toBe(75);
    const expected = Buffer.from([
      0xa9,
      spriteBlock, // LDA #placed sprite block
      0x6d,
      phase & 255,
      phase >>> 8, // ADC animationFrame
      0x8d,
      0xf8,
      0x07, // STA first pointer
      0x18, // CLC before forming the second pointer from the first
      0x69,
      0x02, // ADC #2
      0x8d,
      0xf9,
      0x07, // STA second pointer
      0x60, // RTS
    ]);
    const end = finish - artifacts.prg.readUInt16LE(0) + 2;
    expect(artifacts.prg.subarray(end - expected.length, end)).toEqual(expected);
    const rule = profileRecords(artifacts.debug.optimizations).find(
      ({ rule }) => rule === "direct-actor-publication",
    );
    expect(rule?.outputRangeIndexes).toEqual(body?.rangeIndexes);
    const locals = profileRecords(artifacts.debug.symbols).flatMap(({ scope, kind }, index) =>
      scope === qualifiedActor && kind === "local" ? [index] : [],
    );
    expect(locals).toHaveLength(4);
    const locations = profileRecords(artifacts.debug.locations);
    for (const index of locals)
      expect(locations.filter(({ symbolIndex }) => symbolIndex === index)).toEqual([
        expect.objectContaining({
          availability: { kind: "unavailable", reason: "notMaterialized" },
        }),
      ]);

    await withLibraryVice(built, artifacts, "c64-pal-prg-kernal-6581", async (monitor, stopAt) => {
      await stopAt(publish);
      const returnAddress = async () => {
        const { sp } = await monitor.readCpuRegisters();
        const stack = await monitor.readMemory(0x0100, 0x01ff);
        return (stack[(sp + 1) & 255]! | (stack[(sp + 2) & 255]! << 8)) + 1;
      };
      // Inject a byte outside the Room's animation cycle. Only the two
      // pointer writes are governed here, not the visibility of that frame.
      await monitor.writeMemory(phase, Uint8Array.of(256 - spriteBlock));
      await stopAt(await returnAddress());
      expect(await monitor.readMemory(0x07f8, 0x07f9)).toEqual(Uint8Array.of(0, 2));
      await monitor.writeMemory(phase, Uint8Array.of(0));
      await stopAt(publish);
      const afterReturn = await returnAddress();
      const reads = [];
      for (const address of ["playerColumn", "feet", "enemyColumn", "animationFrame"].map((name) =>
        roomAddress(symbols, name),
      ))
        reads.push(await monitor.setAccessTracepoint(address, "load"));
      const firstVicStore = await monitor.setAccessTracepoint(0xd000, "store");
      const firstPointer = await monitor.setStoreCheckpoint(0x07f8);
      monitor.takeCheckpointHits();
      const stopped = monitor.waitForStop();
      await monitor.resume();
      await stopped;
      expect(
        monitor.takeCheckpointHits().filter((id) => id === firstVicStore || reads.includes(id)),
      ).toEqual([reads[1], reads[0], firstVicStore, reads[2], reads[3]]);
      await monitor.deleteCheckpoint(firstPointer);

      // The program has no writer of the animation frame between the pointer
      // stores, so both pointers derive from the frame it holds.
      await stopAt(afterReturn);
      const [frame] = await monitor.readMemory(phase, phase);
      expect(await monitor.readMemory(0x07f8, 0x07f9)).toEqual(
        Uint8Array.of(spriteBlock + frame!, spriteBlock + 2 + frame!),
      );
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 120_000);
