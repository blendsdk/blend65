import { buildProject } from "@blend65/compiler";
import { describe, expect, test } from "vitest";

import type { ViceMonitor } from "../m1/vice-monitor.js";
import type { Cia2Instruction } from "../rd05/cia2-output-fixture.js";
import { cia2FunctionVariants, cia2Instructions } from "../rd05/cia2-output-fixture.js";
import {
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { builtAs } from "../rd05/selection-evidence.js";
import { libraryEntry, withLibraryVice } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const ROWS = 0x30fc;
const INPUT = 0x3200;
const RESULT = 0x3202;
const SENTINEL = 0xee;
const ROW_VALUES = Uint8Array.of(0x17, 0x3d, 0x52, 0x68, 0x8b, 0xa6, 0xc1, 0xf4);

// These words select columns 3, 4, 0, and 7. Both bytes change on every lap.
const INPUT_WORDS = [0xabf3, 0x12ec, 0xef08, 0x7dff] as const;

const CASES = (["balanced", "size"] as const).flatMap((optimization) => [
  { optimization, input: "undeclared", declared: false },
  { optimization, input: "declared", declared: true },
]);

function gameSource(declared: boolean): string {
  return `module Game;
place(at: $30FC) let rows: byte[8];
${declared ? "place(at: $3200) let input: word;\n" : ""}place(at: $3202) let result: byte;
export function row(data: const byte[8], column: word): byte {
  return data[column & 7];
}
export function observed(): void {}
export function main(): void {
  while (true) {
    let column: word = peekw($3200);
    result = row(rows, column);
    observed();
  }
}
`;
}

/** A decoded caller instruction at its loaded CPU address. */
interface CallerInstruction extends Cia2Instruction {
  readonly pc: number;
}

function exactlyOne<T>(matches: readonly T[], description: string): T {
  expect(matches, description).toHaveLength(1);
  return matches[0]!;
}

function isFixedLoad(instruction: CallerInstruction, address: number): boolean {
  return (
    instruction.operand === address &&
    (instruction.opcode === 0xac || instruction.opcode === 0xad || instruction.opcode === 0xae)
  );
}

/** Use the callee's live JSR stack frame to identify the call and its continuation. */
async function callerReturnPc(
  monitor: ViceMonitor,
  caller: readonly CallerInstruction[],
  callee: string,
  calleePc: number,
): Promise<number> {
  const { sp } = await monitor.readCpuRegisters();
  const loAddress = 0x100 | ((sp + 1) & 0xff);
  const hiAddress = 0x100 | ((sp + 2) & 0xff);
  const [lo] = await monitor.readMemory(loAddress, loAddress);
  const [hi] = await monitor.readMemory(hiAddress, hiAddress);
  if (lo === undefined || hi === undefined) throw new Error(`Missing ${callee} return address`);

  // JSR saves the address of its last operand byte; RTS advances past it.
  const saved = lo | (hi << 8);
  const callIndex = caller.findIndex(({ pc }) => pc === saved - 2);
  expect(caller[callIndex], `${callee} was called from main`).toMatchObject({
    opcode: 0x20,
    operand: calleePc,
  });
  const next = caller[callIndex + 1];
  if (next === undefined) throw new Error(`Missing caller continuation after ${callee}`);
  expect(next.pc, `${callee} returns to the next decoded instruction`).toBe(saved + 1);
  return next.pc;
}

describe.sequential("unconditional fixed-address word reads", () => {
  test.each(CASES)(
    "$optimization with $input input storage",
    async ({ optimization, declared }) => {
      await withProfileProject(gameSource(declared), PROFILE, async (project) => {
        const built = await buildProject({
          project,
          optimization,
          boundsCheck: false,
        });
        if (built.kind !== "success") {
          throw new Error(`Expected legal source to build: ${JSON.stringify(built.diagnostics)}`);
        }

        const artifacts = await readProfileArtifacts(built);
        expect(artifacts.memory).toMatchObject({
          profileId: PROFILE,
          acmeReconciled: true,
        });
        const selection = exactlyOne(
          profileRecords(artifacts.costs.decisions).filter(
            (decision) =>
              decision.id === `${optimization}.whole-program` && decision.mode === optimization,
          ),
          `whole-program ${optimization} selection`,
        );
        const candidate = selection.selectedCandidateId;
        // Balanced either keeps the direct build or selects the same full
        // construction as size; the host oracle checks its bytes and routes.
        if (optimization === "balanced" && candidate === selection.baselineCandidateId) {
          expect(candidate).toMatch(/:none$/u);
        } else {
          expect
            .soft(
              typeof candidate === "string" &&
                builtAs("closed:original:full(?::dead-restore)?").test(candidate),
              `selected whole-program candidate: ${String(candidate)}`,
            )
            .toBe(true);
        }

        const mainEntry = libraryEntry(artifacts, "src/game.blend::Game.main");
        const rowEntry = libraryEntry(artifacts, "src/game.blend::Game.row");
        const observedEntry = libraryEntry(artifacts, "src/game.blend::Game.observed");
        const main = exactlyOne(
          cia2FunctionVariants(artifacts, "main").filter(
            ({ start, end }) => start <= mainEntry && mainEntry < end,
          ),
          "assembled main entry range",
        );

        const caller = cia2Instructions(main.bytes).map((instruction) => ({
          ...instruction,
          pc: main.start + instruction.offset,
        }));
        expect(
          caller.some(({ pc }) => pc === mainEntry),
          "main entry is an instruction boundary",
        ).toBe(true);

        const head = exactlyOne(
          caller.filter((instruction) => isFixedLoad(instruction, INPUT)),
          "fixed low-byte load in main",
        );
        const high = exactlyOne(
          caller.filter((instruction) => isFixedLoad(instruction, INPUT + 1)),
          "fixed high-byte load in main",
        );
        expect(head.pc).toBeLessThan(high.pc);
        // Only the compact loop promises a jump straight to the low-byte load.
        const backEdge =
          optimization === "size"
            ? exactlyOne(
                caller.filter(
                  ({ pc, opcode, operand }) =>
                    pc > head.pc && opcode === 0x4c && operand === head.pc,
                ),
                "backward JMP to the physical low-byte load",
              )
            : undefined;

        await withLibraryVice(built, artifacts, PROFILE, async (monitor, stopAt) => {
          await stopAt(mainEntry);
          const traces: number[] = [];
          try {
            traces.push(await monitor.setAccessTracepoint(INPUT, "load"));
            traces.push(await monitor.setAccessTracepoint(INPUT + 1, "load"));
            traces.push(await monitor.setAccessTracepointRange(INPUT, INPUT + 1, "store"));
            traces.push(await monitor.setAccessTracepoint(RESULT, "store"));
            const [loadLow, loadHigh, , storeResult] = traces;

            if (mainEntry !== head.pc) await stopAt(head.pc);
            expect(monitor.takeCheckpointHits(), "main entry to first loop head").toEqual([]);
            await monitor.writeMemory(ROWS, ROW_VALUES);

            for (const word of INPUT_WORDS) {
              const context = `input $${word.toString(16)}`;
              const expected = ROW_VALUES[word & 7]!;
              const { sp } = await monitor.readCpuRegisters();
              await monitor.writeMemory(RESULT, Uint8Array.of(SENTINEL));
              await monitor.writeMemory(INPUT, Uint8Array.of(word & 0xff, word >>> 8));

              await stopAt(high.pc);
              await stopAt(rowEntry);
              const rowReturn = await callerReturnPc(monitor, caller, "row", rowEntry);
              await stopAt(rowReturn);
              expect(
                await monitor.readMemory(RESULT, RESULT),
                `${context}: after row returns`,
              ).toEqual(Uint8Array.of(SENTINEL));

              await stopAt(observedEntry);
              await callerReturnPc(monitor, caller, "observed", observedEntry);
              expect(
                await monitor.readMemory(RESULT, RESULT),
                `${context}: at observed entry`,
              ).toEqual(Uint8Array.of(expected));

              if (backEdge !== undefined) await stopAt(backEdge.pc);
              await stopAt(head.pc);
              expect(
                await monitor.readMemory(RESULT, RESULT),
                `${context}: at next loop head`,
              ).toEqual(Uint8Array.of(expected));
              expect((await monitor.readCpuRegisters()).sp, `${context}: caller stack`).toBe(sp);

              // VICE can deliver an access hit after the immediately following
              // execute stop. Check the ordered trace only after the full lap.
              expect(monitor.takeCheckpointHits(), `${context}: full loop access order`).toEqual([
                loadLow,
                loadHigh,
                storeResult,
              ]);
            }
          } finally {
            for (const trace of traces) await monitor.deleteCheckpoint(trace);
          }
        });
      });
    },
    120_000,
  );
});
