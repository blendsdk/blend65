import { join } from "node:path";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import type { ViceMonitor } from "../m1/vice-monitor.js";
import { startVice, stopVice } from "../m1/vice-runtime.js";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "./profile-fixture.js";

const TARGET = "c64-pal-prg-kernal-6581";

/** Fixed screen stores expose effects without revealing compiler-private addresses. */
function source(
  control: "positive" | "returning" | "initializer" | "observer" | "IRQ" | "NMI",
): string {
  if (control === "positive") {
    return `module Game;
const MARK: byte[2] = [$A5, $3C];
place(at: $C100) let result: byte;
function helper(): byte { return MARK[0]; }
function halt(): void { while (true) { asm_nop(); } }
function main(): void { result = helper(); halt(); }`;
  }
  const handler = control === "IRQ" || control === "NMI" ? control : undefined;
  const initializer = control === "initializer" || control === "returning";
  return `module Game;
${handler ? `import { set${handler} } from c64.system;` : ""}
zeropage { place(at: $03) scratch: byte = 0; }
${
  initializer
    ? `let initialized: byte = initialize();
function initialize(): byte {
  poke($0400, peek($0400) + 1);
  return $2A;
}`
    : ""
}
${handler ? "interrupt function handler(): void { poke($0406, $77); }" : ""}
function returningHelper(): void {
  scratch = $6B;
  poke($0401, ${initializer ? "initialized" : "$2A"});
  poke($0405, scratch);
  poke($D020, 7);
  poke($D021, 9);
  ${control === "observer" ? "poke($0407, peek(peekw($0408)));" : ""}
}
function terminalHelper(): void {
  while (true) {
    while (peek($D012) != 251) {}
    poke($0402, $5A);
    while (peek($D012) == 251) {}
  }
}
function main(): void {
  ${handler ? `set${handler}(&handler);` : ""}
  returningHelper();
  ${control === "returning" ? "if (peek($0403) == 0) { return; }" : ""}
  terminalHelper();
}`;
}

/** Stop before a named instruction; arm the listener before allowing execution. */
async function stopAt(monitor: ViceMonitor, address: number): Promise<void> {
  const checkpoint = await monitor.setExecuteCheckpoint(address);
  try {
    const stopped = monitor.waitForStop(30_000);
    await monitor.resume();
    expect(await stopped).toBe(address);
  } finally {
    await monitor.deleteCheckpoint(checkpoint);
  }
}

/** A public CPU interval supplies addresses, never an implementation-selected byte decoder. */
function cpuInterval(artifacts: Awaited<ReturnType<typeof readProfileArtifacts>>, id: string) {
  const matches = profileRecords(artifacts.memory.intervals).filter(
    (record) => record.addressSpaceId === "cpu16" && record.id === id,
  );
  expect(matches, id).toHaveLength(1);
  const record = profileRecord(matches[0]);
  const { start, end } = record;
  if (
    typeof start !== "number" ||
    !Number.isInteger(start) ||
    start < 0 ||
    typeof end !== "number" ||
    !Number.isInteger(end) ||
    end > 0x10000 ||
    end <= start
  ) {
    throw new Error(`${id} requires a half-open CPU16 interval`);
  }
  expect(record.size).toBe(end - start);
  return { start, end };
}

describe.sequential("multi-helper startup and retained firmware in PAL 6581 VICE", () => {
  it.each([
    {
      control: "returning",
      incomingP: 0xc1,
      reason: "restores its caller with IRQ service enabled",
    },
    {
      control: "initializer",
      incomingP: 0xc1,
      reason: "runs its startup-only initializer once while retaining safe fallback",
    },
    {
      control: "returning",
      incomingP: 0x4f,
      reason: "restores incoming decimal and masked IRQ flags",
    },
    {
      control: "positive",
      incomingP: 0xc1,
      reason: "runs without restore while firmware keeps ticking",
    },
    {
      control: "observer",
      incomingP: 0xc1,
      reason: "retains fallback for an unknown raw observer",
    },
    {
      control: "IRQ",
      incomingP: 0xc1,
      reason: "retains fallback and executes a chained IRQ entry",
    },
    {
      control: "NMI",
      incomingP: 0xc1,
      reason: "retains fallback and executes a chained NMI entry",
    },
  ] as const)(
    "$control $reason",
    async ({ control, incomingP }) => {
      await withProfileProject(source(control), TARGET, async (project) => {
        const built = await buildProject({ project, target: TARGET, optimization: "size" });
        if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
        const artifacts = await readProfileArtifacts(built);
        const entryAddress = cpuInterval(artifacts, "code.startup.entry").start;
        if (control === "positive") {
          // This program provably never returns, so nobody reads what startup would save.
          const saved = profileRecords(artifacts.memory.intervals).filter(
            (record) => record.addressSpaceId === "cpu16" && record.id === "platform.startup-state",
          );
          expect(saved).toEqual([]);
        } else cpuInterval(artifacts, "platform.startup-state");
        const restore = profileRecords(artifacts.memory.intervals).filter(
          (record) => record.addressSpaceId === "cpu16" && record.id === "code.startup.restore",
        );
        const runtime = await startVice(
          join(built.generation.directory, built.generation.primaryArtifact),
          100_000_000,
          TARGET,
          false,
          false,
        );
        if ("kind" in runtime) throw new Error(`VICE observation is Unknown: ${runtime.reason}`);
        const { monitor } = runtime;
        const checkpoints = new Set<number>();
        try {
          // Stock SYS loads these saved bytes and creates the authentic caller stack frame.
          await stopAt(monitor, 0xe136);
          await monitor.writeMemory(0x030c, Uint8Array.of(0x43, 0x87, 0xa5, incomingP));
          await stopAt(monitor, entryAddress);
          const entry = await monitor.readCpuRegisters();
          expect([entry.a, entry.x, entry.y]).toEqual([0x43, 0x87, 0xa5]);
          expect(entry.p & 0xcf).toBe(incomingP & 0xcf);
          await monitor.writeMemory(0, Uint8Array.of(0xff, 0xa7));
          const ports = await monitor.readMemory(0, 1);
          await monitor.writeIo(0xd020, Uint8Array.of(3, 6));
          await monitor.writeIo(0xdd02, Uint8Array.of(0x3b));
          const colors = await monitor.readIo(0xd020, 0xd021);
          const bank = await monitor.readIo(0xdd00, 0xdd00);
          const direction = await monitor.readIo(0xdd02, 0xdd02);
          const vectors = await monitor.readMemory(0x0314, 0x0319);
          if (control === "NMI") expect([...vectors.subarray(4, 6)]).toEqual([0x47, 0xfe]);
          // SYS uses BASIC workspace; seed the explicitly borrowed byte only after its entry.
          const borrowed = Uint8Array.of(0x53);
          await monitor.writeMemory(0x03, borrowed);
          await monitor.writeMemory(0x0400, Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0x0a, 4, 0x8e));
          await monitor.writeMemory(0xc100, Uint8Array.of(0));
          const zpStores = await monitor.setAccessTracepoint(0x03, "store");
          checkpoints.add(zpStores);
          monitor.takeCheckpointHits();

          if (control === "returning") {
            const restoreAddress = cpuInterval(artifacts, "code.startup.restore").start;
            await stopAt(monitor, restoreAddress);
            expect([...(await monitor.readMemory(0x03, 0x03))]).toEqual([0x6b]);
            expect(monitor.takeCheckpointHits()).toContain(zpStores);
            expect([...(await monitor.readMemory(0x0400, 0x0401))]).toEqual([1, 0x2a]);
            expect([...(await monitor.readMemory(0x0405, 0x0405))]).toEqual([0x6b]);
            expect((await monitor.readIo(0xd020, 0xd020))[0]! & 15).toBe(7);
            expect((await monitor.readIo(0xd021, 0xd021))[0]! & 15).toBe(9);
            await stopAt(monitor, 0xe147);
            const returned = await monitor.readCpuRegisters();
            expect([returned.a, returned.x, returned.y]).toEqual([entry.a, entry.x, entry.y]);
            expect(returned.p & 0xcf).toBe(entry.p & 0xcf);
            expect(returned.sp).toBe((entry.sp + 2) & 0xff);
            expect([...(await monitor.readMemory(0, 1))]).toEqual([...ports]);
            expect([...(await monitor.readMemory(0x03, 0x03))]).toEqual([...borrowed]);
            expect([...(await monitor.readIo(0xd020, 0xd021))]).toEqual([...colors]);
            expect((await monitor.readIo(0xdd00, 0xdd00))[0]! & 3).toBe(bank[0]! & 3);
            expect([...(await monitor.readIo(0xdd02, 0xdd02))]).toEqual([...direction]);
            expect([...(await monitor.readMemory(0x0314, 0x0319))]).toEqual([...vectors]);
            expect(monitor.takeCheckpointHits()).toContain(zpStores);
            return;
          }

          const basicReturn = await monitor.setExecuteCheckpoint(0xe147);
          checkpoints.add(basicReturn);
          let restoreGuard: number | undefined;
          if (restore.length > 0) {
            restoreGuard = await monitor.setExecuteCheckpoint(
              cpuInterval(artifacts, "code.startup.restore").start,
            );
            checkpoints.add(restoreGuard);
          }
          const marker = await monitor.setStoreCheckpoint(control === "positive" ? 0xc100 : 0x0402);
          const handlerStores = await monitor.setAccessTracepoint(0x0406, "store");
          checkpoints.add(marker);
          checkpoints.add(handlerStores);
          let beforeClock: Uint8Array | undefined;
          let handlerRan = false;
          let borrowedWasUsed = false;
          for (let frame = 0; frame < 4; frame += 1) {
            if (control === "positive" && frame > 0) {
              // Observe stock timer service without selecting or decoding a loop instruction.
              expect([...vectors.subarray(0, 2)]).toEqual([0x31, 0xea]);
              await stopAt(monitor, 0xea31);
              await stopAt(monitor, 0xea81);
            } else {
              const stopped = monitor.waitForStop(30_000);
              await monitor.resume();
              await stopped;
            }
            const hits = monitor.takeCheckpointHits();
            if (control !== "positive" || frame === 0)
              expect(hits, "execution must reach the source store, not restore or BASIC").toContain(
                marker,
              );
            expect(hits).not.toContain(basicReturn);
            if (restoreGuard !== undefined) expect(hits).not.toContain(restoreGuard);
            borrowedWasUsed ||= hits.includes(zpStores);
            handlerRan ||= hits.includes(handlerStores);
            if (control === "positive") {
              expect([...(await monitor.readMemory(0xc100, 0xc100))]).toEqual([0xa5]);
            } else {
              expect([...(await monitor.readMemory(0x0400, 0x0402))]).toEqual([
                control === "initializer" ? 1 : 0,
                0x2a,
                0x5a,
              ]);
              expect([...(await monitor.readMemory(0x0405, 0x0405))]).toEqual([0x6b]);
            }
            const registers = await monitor.readCpuRegisters();
            expect(registers.p & 8).toBe(0);
            if (control !== "positive" || frame === 0) expect(registers.p & 4).toBe(0);
            const mapping = await monitor.readMemory(0, 1);
            expect(mapping[0]! & 7).toBe(7);
            expect(mapping[1]! & 7).toBe(6);
            if (frame === 0) {
              beforeClock = await monitor.readMemory(0xa0, 0xa2);
              if (control === "positive") {
                await monitor.deleteCheckpoint(marker);
                checkpoints.delete(marker);
                // The linked source-function entry proves the terminal helper is actually reached.
                const haltLabels = [
                  ...artifacts.labels.matchAll(/^\s*b65_Game_halt_[^_\s]+\s*=\s*\$([0-9a-f]+)/gimu),
                ];
                expect(haltLabels).toHaveLength(1);
                const halt = Number.parseInt(haltLabels[0]?.[1] ?? "", 16);
                expect(Number.isInteger(halt)).toBe(true);
                await stopAt(monitor, halt);
              }
              if (control === "NMI") {
                // Trigger one CIA2 Timer A NMI only after the generated NMINV route is installed.
                await monitor.writeIo(0xdd04, Uint8Array.of(0, 1));
                await monitor.writeIo(0xdd0d, Uint8Array.of(0x81));
                await monitor.writeIo(0xdd0e, Uint8Array.of(0x19));
              }
            }
          }
          if (control !== "positive")
            expect(borrowedWasUsed, "the explicitly borrowed byte must really be used").toBe(true);
          expect([...(await monitor.readMemory(0xa0, 0xa2))]).not.toEqual([...(beforeClock ?? [])]);
          if (control === "IRQ" || control === "NMI") {
            expect(handlerRan).toBe(true);
            expect([...(await monitor.readMemory(0x0406, 0x0406))]).toEqual([0x77]);
          } else {
            expect([...(await monitor.readMemory(0x0314, 0x0319))]).toEqual([...vectors]);
          }
          if (control === "observer")
            expect([...(await monitor.readMemory(0x0407, 0x0407))]).toEqual([0x8e]);
          if (control === "positive") expect(restore).toEqual([]);
          else expect(restore).toHaveLength(1);
        } finally {
          try {
            for (const checkpoint of checkpoints) await monitor.deleteCheckpoint(checkpoint);
          } finally {
            await stopVice(runtime);
          }
        }
      });
    },
    180_000,
  );
});
