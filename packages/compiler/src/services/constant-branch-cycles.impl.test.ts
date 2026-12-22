import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { machineInstruction, machineState } from "../machine/lower-control.js";
import type {
  MachineBlock,
  MachineFlag,
  MachineInstruction,
  MachineTerminator,
} from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { measureCooperativeCycles } from "../../test-support/cooperative-cycle-fixture.js";

const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
const cycleSource = effectFixture("module Game; function main():void {}", "none", false).checked
  .program;
if (selected.kind !== "complete") throw new Error("Missing CPU");
const cpu = selected.profile.cpu;
const immediate = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, "immediate", { kind: "immediate", value });
const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
const memory = (opcode: string) =>
  machineInstruction(cpu, opcode, "absolute", { kind: "absolute", value: 0xc200 });
const call = machineInstruction(cpu, "jsr", "absolute", { kind: "label", label: "helper" });
const rts = {
  kind: "return",
  opcode: "rts",
  cost: { bytes: 1, minCycles: 6, maxCycles: 6 },
} as const;
const jump = (target: string): MachineTerminator => ({
  kind: "jump",
  opcode: "jmp",
  target,
  cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
});
const flags: Readonly<Record<string, MachineFlag>> = {
  beq: "z",
  bne: "z",
  bmi: "n",
  bpl: "n",
  bcc: "c",
  bcs: "c",
  bvc: "v",
  bvs: "v",
};

/**
 * Put an unpriced infinite loop on the impossible arm. A successful measurement
 * therefore proves that arm was not walked, not merely that a shorter bound won.
 * The ordinary helper deliberately overwrites A/N/Z with an unknown memory byte.
 */
function measure(
  instructions: readonly MachineInstruction[],
  opcode: string,
  goodIsTaken: boolean,
  long = false,
  origin = 0x1000,
) {
  const flag = flags[opcode];
  if (!flag) throw new Error("Missing branch flag");
  const after = origin + instructions.reduce((sum, i) => sum + i.cost.bytes, 0) + (long ? 5 : 2);
  const target = goodIsTaken ? "done" : "never";
  const fallthrough = goodIsTaken ? "never" : "done";
  // For a relaxed branch, the actual opcode's taken arm is fallthrough.
  const physicalTaken = target;
  const physicalOther = fallthrough;
  const destination = long ? 0x2000 : origin < 0x10fd ? 0x1010 : 0x10f0;
  const terminator: MachineTerminator = long
    ? {
        kind: "long-branch",
        opcode,
        uses: machineState([], [flag]),
        fallthrough: physicalTaken,
        jump: {
          opcode: "jmp",
          target: physicalOther,
          cost: { bytes: 3, minCycles: 3, maxCycles: 3 },
        },
        cost: { bytes: 5, minCycles: 3, maxCycles: 5 },
      }
    : {
        kind: "branch",
        opcode,
        target,
        fallthrough,
        uses: machineState([], [flag]),
        cost: { bytes: 2, minCycles: 2, maxCycles: 4 },
      };
  const end = (label: string, at: number): MachineBlock =>
    label === "done"
      ? { label, origin: at, instructions: [], terminator: rts }
      : { label, origin: at, instructions: [implied("nop")], terminator: jump("never") };
  return measureCooperativeCycles({
    cycleSource,
    startup: {
      id: "startup",
      blocks: [
        { label: "entry", origin, instructions, terminator },
        end(physicalOther, long ? destination : after),
        end(physicalTaken, long ? after : destination),
      ],
    },
    functions: [
      {
        id: "helper",
        blocks: [
          { label: "helper-entry", origin: 0x3000, instructions: [memory("lda")], terminator: rts },
        ],
      },
    ],
    data: [],
    requiredStorage: [],
  });
}

/** Expected clocks include each executed producer, its real branch edge and RTS. */
type KnownCase = readonly [
  label: string,
  instructions: readonly MachineInstruction[],
  opcode: string,
  taken: boolean,
  cycles: number,
];
const known: readonly KnownCase[] = [
  ["LDA zero / BEQ", [immediate("lda", 0)], "beq", true, 11],
  ["LDA zero / BNE", [immediate("lda", 0)], "bne", false, 10],
  ["LDY nonzero / BNE", [immediate("ldy", 7)], "bne", true, 11],
  ["LDX negative / BMI", [immediate("ldx", 128)], "bmi", true, 11],
  ["LDA positive / BPL", [immediate("lda", 7)], "bpl", true, 11],
  ["LDA positive / BMI", [immediate("lda", 7)], "bmi", false, 10],
  ["LDX negative / BPL", [immediate("ldx", 128)], "bpl", false, 10],
  ["CMP equality", [immediate("lda", 7), immediate("cmp", 7)], "beq", true, 13],
  ["CMP inequality", [immediate("lda", 7), immediate("cmp", 8)], "bne", true, 13],
  ["CMP borrow / BCS", [immediate("lda", 0), immediate("cmp", 255)], "bcs", false, 12],
  ["CMP borrow / BCC", [immediate("lda", 0), immediate("cmp", 255)], "bcc", true, 13],
  ["CMP no borrow", [immediate("lda", 255), immediate("cmp", 1)], "bcs", true, 13],
  ["CMP equality has no borrow", [immediate("lda", 7), immediate("cmp", 7)], "bcs", true, 13],
  ["CMP wrapped sign", [immediate("lda", 255), immediate("cmp", 1)], "bmi", true, 13],
  ["CPX equality", [immediate("ldx", 7), immediate("cpx", 7)], "bne", false, 12],
  ["CPY negative difference", [immediate("ldy", 1), immediate("cpy", 2)], "bmi", true, 13],
  ["CLV / BVC", [implied("clv")], "bvc", true, 11],
  ["CLV / BVS", [implied("clv")], "bvs", false, 10],
  ["carry survives LDA", [implied("sec"), immediate("lda", 0)], "bcs", true, 13],
  ["carry survives LDX", [implied("clc"), immediate("ldx", 0)], "bcc", true, 13],
  ["store preserves Z", [immediate("lda", 0), memory("sta")], "bne", false, 14],
  ["new producer after call", [call, immediate("lda", 0)], "bne", false, 26],
  [
    "known A survives INX for CMP",
    [immediate("lda", 7), implied("inx"), immediate("cmp", 7)],
    "beq",
    true,
    15,
  ],
];

describe("same-block constant flags in cycle accounting", () => {
  it.each(known)(
    "should skip the impossible edge for %s",
    (_, instructions, opcode, taken, clocks) => {
      expect(measure(instructions, opcode, taken)).toEqual({ kind: "exact", value: clocks });
    },
  );

  it.each(["beq", "bne"])(
    "should preserve both %s edges after an unproved flag change",
    (opcode) => {
      for (const taken of [false, true])
        expect(measure([immediate("lda", 0), implied("inx")], opcode, taken)).toEqual({
          kind: "unknown",
        });
    },
  );

  it.each([
    ["no local producer", [implied("nop")]],
    ["memory flag producer", [immediate("lda", 0), memory("bit")]],
    ["status restore", [immediate("lda", 0), implied("plp")]],
    ["callee flag clobber", [immediate("lda", 0), call]],
    ["callee register clobber before CMP", [immediate("lda", 7), call, immediate("cmp", 7)]],
    ["register reload before CPX", [immediate("ldx", 7), memory("ldx"), immediate("cpx", 7)]],
    ["out-of-byte immediate", [immediate("lda", 256)]],
    ["negative immediate", [immediate("lda", -1)]],
    ["fractional immediate", [immediate("lda", 0.5)]],
    [
      "symbolic immediate",
      [{ ...immediate("lda", 0), operand: { kind: "label" as const, label: "data", value: 0 } }],
    ],
    ["non-immediate mode", [{ ...immediate("lda", 0), mode: "absolute" }]],
    ["unknown instruction", [immediate("lda", 0), { ...implied("nop"), opcode: "unproved" }]],
    [
      "missing clobber metadata",
      [immediate("lda", 0), { ...implied("inx"), defines: machineState() }],
    ],
    [
      "missing register-clobber metadata",
      [immediate("lda", 7), { ...memory("lda"), defines: machineState() }, immediate("cmp", 7)],
    ],
    [
      "declared flag clobber",
      [immediate("lda", 0), { ...implied("nop"), defines: machineState([], ["z"]) }],
    ],
    [
      "declared register clobber",
      [
        immediate("lda", 7),
        { ...implied("nop"), defines: machineState(["a"]) },
        immediate("cmp", 7),
      ],
    ],
    ["overflow is not supplied by CMP", [immediate("lda", 7), immediate("cmp", 7)]],
  ] as const)("should keep an unproved branch unknown for %s", (label, instructions) => {
    for (const taken of [false, true])
      expect(measure(instructions, label.startsWith("overflow") ? "bvs" : "beq", taken)).toEqual({
        kind: "unknown",
      });
  });

  it("should preserve the actual taken-branch page-crossing cost", () => {
    expect(measure([immediate("lda", 0)], "beq", true, false, 0x10fd)).toEqual({
      kind: "exact",
      value: 12,
    });
  });

  it.each([
    ["inverse branch taken", 0, true, 11],
    ["inverse branch not taken", 1, false, 13],
  ] as const)("should price the relaxed branch when %s", (_, value, taken, clocks) => {
    expect(measure([immediate("lda", value)], "beq", taken, true)).toEqual({
      kind: "exact",
      value: clocks,
    });
  });
});
