import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  profileRecord,
  profileRecords,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import {
  libraryBytes,
  libraryEntry,
  sourceLibraryProfiles,
  type LibraryArtifacts,
} from "../rd05/source-library-fixture.js";

const SOURCE = `
module Game;
import { setNMIExclusive, restoreNMI } from c64.system;
import { readAndClearPendingSources } from c64.cia2;
place(at: $C000) let flag: boolean = false;
place(at: $C001) let out: byte = 0;
interrupt function handler(): void {
  let sample: byte = readAndClearPendingSources();
  if (flag) { out = sample; } else { out = 0; }
  poke($0410, sample);
}
function main(): void {
  setNMIExclusive(&handler);
  restoreNMI();
}
`;

const HANDLER = "src/game.blend::Game.handler";
const OPTIMIZED_MODES = ["size", "balanced", "speed"] as const;
const HARDWARE_NMI_CLOCKS = 7;
const KERNAL_DISPATCH_CLOCKS = 7; // SEI; JMP ($0318). These four ROM bytes are not emitted.
const HARDWARE_FRAME_BYTES = 3;

/** Separate the emitted handler variant from startup, its installer, and the ROM dispatch. */
function linkedHandler(artifacts: LibraryArtifacts) {
  const start = libraryEntry(artifacts, HANDLER);
  const [handler] = profileRecords(artifacts.debug.functions).filter(
    (entry) => entry.qualifiedName === HANDLER,
  );
  const [variant] = profileRecords(handler!.entryVariants);
  const indexes = variant!.rangeIndexes;
  if (!Array.isArray(indexes) || indexes.length === 0)
    throw new Error("Missing emitted NMI variant ranges");

  const ranges = profileRecords(artifacts.debug.ranges);
  const spans = indexes.map((index: unknown) => {
    if (typeof index !== "number" || !Number.isInteger(index) || ranges[index] === undefined)
      throw new Error("NMI variant range index does not resolve");
    const machine = profileRecord(ranges[index]!.machine);
    if (
      typeof machine.start !== "number" ||
      typeof machine.end !== "number" ||
      !Number.isInteger(machine.start) ||
      !Number.isInteger(machine.end) ||
      machine.end <= machine.start
    )
      throw new Error("NMI variant requires nonempty linked machine ranges");
    return { start: machine.start, end: machine.end };
  });
  expect(Math.min(...spans.map((span) => span.start))).toBe(start);
  const end = Math.max(...spans.map((span) => span.end));
  return { start, bytes: libraryBytes(artifacts, start, end - start) };
}

/** Read the bounded frame for one generated entry, not a whole-machine overlap bound. */
function reportedStackPeak(artifacts: LibraryArtifacts) {
  const domains = profileRecords(artifacts.memory.stackDomains).filter(
    ({ id, route }) =>
      typeof id === "string" &&
      id.startsWith("nmi-entry:") &&
      Array.isArray(route) &&
      route[0] === "per-entry:generated-nmi",
  );
  expect(domains).toHaveLength(1);
  return domains[0]!.peakBytes;
}

/**
 * Time one linked NMOS 6510 path through RTI. Only instructions relevant to this
 * byte-consuming handler are admitted. VICE independently checks its effects.
 */
function traceArm({ start, bytes }: ReturnType<typeof linkedHandler>, flag: 0 | 1) {
  const memory = new Uint8Array(0x10000);
  memory[0xc000] = flag;
  memory[0xdd0d] = 0x81;
  let pc = start;
  let clocks = 0;
  let branchPageCrossings = 0;
  let depth = HARDWARE_FRAME_BYTES;
  let peak = depth;
  let a = 0x5a;
  let x = 0xa5;
  let y = 0x3c;
  let zero = false;
  let carry = false;
  let decimal = true;

  const next = () => {
    const byte = bytes[pc++ - start];
    if (byte === undefined) throw new Error("Execution left the linked NMI handler before RTI");
    return byte;
  };
  const absolute = () => next() | (next() << 8);
  const stackPointer = () => 0xff - depth;
  const setZero = (value: number) => {
    const byte = value & 0xff;
    zero = byte === 0;
    return byte;
  };
  const read = (address: number) => {
    const value = memory[address]!;
    if (address === 0xdd0d) {
      expect(decimal, "decimal mode at the generated handler's device read").toBe(false);
      memory[address] = 0; // Reading the CIA interrupt control register consumes its pending bits.
    }
    return value;
  };
  const indexedAddress = (index: number) => {
    const base = absolute();
    const address = (base + index) & 0xffff;
    return { address, penalty: Number((base & 0xff00) !== (address & 0xff00)) };
  };
  const branch = (taken: boolean) => {
    const offset = next();
    if (!taken) return 2;
    const target = pc + (offset < 0x80 ? offset : offset - 0x100);
    const crossing = Number((pc & 0xff00) !== (target & 0xff00));
    branchPageCrossings += crossing;
    pc = target;
    return 3 + crossing;
  };

  // Neither arm needs to revisit an opcode.
  const visited = new Set<number>();
  while (!visited.has(pc)) {
    const instruction = pc;
    visited.add(instruction);
    const opcode = next();
    switch (opcode) {
      case 0x48: // PHA
        memory[0x100 + stackPointer()] = a;
        depth++;
        peak = Math.max(peak, depth);
        clocks += 3;
        break;
      case 0x68: // PLA
        if (depth <= HARDWARE_FRAME_BYTES) throw new Error("PLA consumed the hardware NMI frame");
        depth--;
        a = setZero(read(0x100 + stackPointer()));
        clocks += 4;
        break;
      case 0xd8: // CLD
        decimal = false;
        clocks += 2;
        break;
      case 0xa9: // LDA #immediate
        a = setZero(next());
        clocks += 2;
        break;
      case 0xa5: // LDA zero page
        a = setZero(read(next()));
        clocks += 3;
        break;
      case 0xad: // LDA absolute
        a = setZero(read(absolute()));
        clocks += 4;
        break;
      case 0xbd: // LDA absolute,X
      case 0xb9: {
        // LDA absolute,Y
        const { address, penalty } = indexedAddress(opcode === 0xbd ? x : y);
        a = setZero(read(address));
        clocks += 4 + penalty;
        break;
      }
      case 0x85: // STA zero page
        memory[next()] = a;
        clocks += 3;
        break;
      case 0x8d: // STA absolute
        memory[absolute()] = a;
        clocks += 4;
        break;
      case 0x9d: // STA absolute,X
      case 0x99: // STA absolute,Y
        memory[indexedAddress(opcode === 0x9d ? x : y).address] = a;
        clocks += 5;
        break;
      case 0xba: // TSX
        x = setZero(stackPointer());
        clocks += 2;
        break;
      case 0xaa: // TAX
        x = setZero(a);
        clocks += 2;
        break;
      case 0x8a: // TXA
        a = setZero(x);
        clocks += 2;
        break;
      case 0xa8: // TAY
        y = setZero(a);
        clocks += 2;
        break;
      case 0x98: // TYA
        a = setZero(y);
        clocks += 2;
        break;
      case 0xc9: {
        // CMP #immediate
        const operand = next();
        carry = a >= operand;
        setZero(a - operand);
        clocks += 2;
        break;
      }
      case 0xf0:
      case 0xd0: // BEQ / BNE
        clocks += branch(opcode === 0xf0 ? zero : !zero);
        break;
      case 0x90:
      case 0xb0: // BCC / BCS
        clocks += branch(opcode === 0xb0 ? carry : !carry);
        break;
      case 0x4c: // JMP absolute
        pc = absolute();
        clocks += 3;
        break;
      case 0x40: // RTI
        expect(depth, "stack depth before RTI consumes the hardware frame").toBe(
          HARDWARE_FRAME_BYTES,
        );
        return { clocks: clocks + 6, peak, branchPageCrossings };
      default:
        throw new Error(
          `No timing rule for opcode $${opcode.toString(16)} at $${instruction.toString(16)}`,
        );
    }
  }
  throw new Error("The generated NMI path repeated an instruction before RTI");
}

/** Measure the two executions from the same complete linked generation. */
async function measure(profile: string, optimization: "none" | (typeof OPTIMIZED_MODES)[number]) {
  return withProfileProject(SOURCE, profile, async (project) => {
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
    const artifacts = await readProfileArtifacts(built);
    expect(artifacts.memory).toMatchObject({ profileId: profile, acmeReconciled: true });

    const handler = linkedHandler(artifacts);
    const thenArm = traceArm(handler, 1);
    const elseArm = traceArm(handler, 0);
    const stack = Math.max(thenArm.peak, elseArm.peak);
    expect(reportedStackPeak(artifacts), "published per-entry stack bound").toBe(stack);
    return { codeBytes: handler.bytes.length, stack, thenArm, elseArm };
  });
}

describe.each(sourceLibraryProfiles)("CIA2 read across an NMI branch join (%s)", (profile) => {
  it("keeps the exact unoptimized code, stack and longest-path control", async () => {
    const { codeBytes, stack, thenArm, elseArm } = await measure(profile, "none");
    expect({ codeBytes, stack, longest: Math.max(thenArm.clocks, elseArm.clocks) }).toEqual({
      codeBytes: 36,
      stack: 6,
      longest: 61,
    });
  });

  it.each(OPTIMIZED_MODES)(
    "%s meets the linked handler and both expert path budgets",
    async (mode) => {
      const { codeBytes, stack, thenArm, elseArm } = await measure(profile, mode);
      expect.soft(codeBytes, "emitted NMI bytes").toBe(27);
      expect.soft(stack, "hardware frame plus generated stack at peak").toBeLessThanOrEqual(5);

      // Saving A, clearing D, retaining the sample, storing both results and executing RTI
      // take at most 43 generated clocks on the true arm and 41 on the false arm.
      // Only a linked taken branch crossing a page can add a clock to the false-arm budget.
      const falseArmAllowance = Number(elseArm.branchPageCrossings !== 0);
      const dispatch = HARDWARE_NMI_CLOCKS + KERNAL_DISPATCH_CLOCKS;
      expect
        .soft(dispatch + thenArm.clocks, "full true arm clocks (43 generated + 14 entry)")
        .toBeLessThanOrEqual(57);
      expect
        .soft(
          dispatch + elseArm.clocks,
          "full false arm clocks (41 generated + 14 entry, plus page penalty)",
        )
        .toBeLessThanOrEqual(55 + falseArmAllowance);
    },
  );
});
