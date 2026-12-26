import { describe, expect, it } from "vitest";
import { machineInstruction } from "../machine/lower-control.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import { selectTargetProfile } from "../target/profile.js";
import { startupStateInstruction } from "./startup-status.js";
import { c64StartupStateObjects, createC64Startup } from "./startup.js";
import type { C64StartupPolicy } from "./startup.js";
import { withoutUnreadSaves } from "./startup-unread-saves.js";

const selected = selectTargetProfile("c64-pal-prg-kernal-6581");
if (selected.kind !== "complete") throw new Error("Expected the cooperative profile");
const { profile } = selected;
const { cpu } = profile;

const hex = (value: number, digits: number) => `$${value.toString(16).padStart(digits, "0")}`;

/** Write instructions the way the expected entries below are written. */
function text(instructions: readonly MachineInstruction[]): readonly string[] {
  return instructions.map(({ opcode, mode, operand }) => {
    if (operand === null) return opcode;
    if (operand.kind === "immediate") return `${opcode} #${hex(operand.value, 2)}`;
    if (operand.kind === "label") return `${opcode} save+${operand.offset ?? 0}`;
    if (operand.kind !== "absolute") throw new Error(`Unexpected operand ${operand.kind}`);
    const address = hex(operand.value, mode === "zero-page" ? 2 : 4);
    return `${opcode} ${address}${mode === "absolute-x" ? ",x" : ""}`;
  });
}

const implied = (opcode: string) => machineInstruction(cpu, opcode, "implied", null);
const fixed = (opcode: string, value: number) =>
  machineInstruction(cpu, opcode, value < 0x100 ? "zero-page" : "absolute", {
    kind: "absolute",
    value,
  });
const clearA = machineInstruction(cpu, "lda", "immediate", { kind: "immediate", value: 0 });
const clearX = machineInstruction(cpu, "ldx", "immediate", { kind: "immediate", value: 0 });
const save = (opcode: "sta" | "stx" | "sty", byte: number) =>
  startupStateInstruction(cpu, opcode, byte);

/** Bank KERNAL and I/O in, make both port bits outputs and select video bank zero. */
const MAPPING = [
  "and #$f8",
  "ora #$06",
  "sta $01",
  "txa",
  "ora #$07",
  "sta $00",
  "lda $dd02",
  "and #$fc",
  "sta $dd02",
];

/** The status byte stays on the stack, and main starts with exactly that status. */
const HELD = [
  "php",
  "sei",
  "cld",
  "ldx $00",
  "lda $01",
  ...MAPPING,
  "tsx",
  "inx",
  "lda $0100,x",
  "pha",
  "plp",
  "cld",
];

/** The status byte is saved in memory and read back before main starts. */
const stored = (status: number) => [
  "php",
  "sei",
  "pla",
  `sta save+${status}`,
  "cld",
  "ldx $00",
  "lda $01",
  ...MAPPING,
  `lda save+${status}`,
  "pha",
  "plp",
  "cld",
];

/** Everything the program needs is set; nothing of the caller is kept. */
const FULL = [
  "cld",
  "ldx $00",
  "ldy $01",
  "tya",
  ...MAPPING,
  "lda #$14",
  "sta $d018",
  "lda #$00",
  "sta $d015",
  "sta $d017",
  "sta $d01b",
  "sta $d01c",
  "sta $d01d",
  "sta $d020",
  "sta $d021",
];

/** Startup without a restoration, with or without the saves that nothing reads. */
function startup(startupPolicy: C64StartupPolicy, omitUnreadSaves: boolean, preserveY = false) {
  const input = {
    profile,
    startupPolicy,
    displayIndependent: startupPolicy !== "full",
    preserveY,
    initializerLabels: [],
    mainLabel: "main",
    borrowedZeroPage: [2, 3, 4],
    restoreRequired: false,
    ...(omitUnreadSaves ? { omitUnreadSaves } : {}),
  };
  const result = createC64Startup(input);
  if (result.kind !== "complete") throw new Error(result.reason);
  const { ownership } = profile.machine;
  return { ...result.startup, saved: c64StartupStateObjects(input, result.startup, ownership) };
}

describe("a startup entry without unread saves", () => {
  it.each([
    { policy: "full", preserveY: false, entry: FULL, bytes: [] },
    { policy: "compact-unrolled", preserveY: false, entry: HELD, bytes: [] },
    { policy: "compact-looped", preserveY: false, entry: HELD, bytes: [] },
    { policy: "compact-stored", preserveY: false, entry: stored(3), bytes: [4] },
    { policy: "compact-stored", preserveY: true, entry: stored(2), bytes: [3] },
  ] as const)("should leave exactly this for $policy, preserveY $preserveY", (expected) => {
    const { blocks, saved } = startup(expected.policy, true, expected.preserveY);
    expect(blocks.map(({ label }) => label)).toEqual(["startup.entry"]);
    expect(text(blocks[0]!.instructions)).toEqual(expected.entry);
    expect(saved.map(({ bytes }) => bytes.length)).toEqual(expected.bytes);
    // Without the request the same startup still fills its save area.
    const complete = startup(expected.policy, false, expected.preserveY);
    const instructions = complete.blocks.flatMap((block) => block.instructions);
    expect(instructions.length).toBeGreaterThan(expected.entry.length);
    expect(complete.saved).toHaveLength(1);
  });
});

describe("removing unread saves from an entry", () => {
  it("should keep a save that is read later, with its load", () => {
    const entry = [
      fixed("lda", 0xd020),
      save("sta", 0),
      fixed("lda", 0xd021),
      save("sta", 1),
      startupStateInstruction(cpu, "lda", 0),
    ];
    expect(text(withoutUnreadSaves(entry))).toEqual(["lda $d020", "sta save+0", "lda save+0"]);
  });

  it("should remove both halves of a status copy, or neither", () => {
    const copy = [implied("php"), implied("pla"), save("sta", 3), clearA];
    expect(text(withoutUnreadSaves(copy))).toEqual(["lda #$00"]);
    const lone = [implied("pla"), save("sta", 3), clearA];
    expect(text(withoutUnreadSaves(lone))).toEqual(["pla", "lda #$00"]);
    const apart = [implied("php"), implied("sei"), implied("pla"), save("sta", 3), clearA];
    expect(text(withoutUnreadSaves(apart))).toEqual(["php", "sei", "pla", "lda #$00"]);
    const held = [implied("php"), save("sta", 0), clearA];
    expect(text(withoutUnreadSaves(held))).toEqual(["php", "lda #$00"]);
  });

  it("should keep a load whose value set-up still uses", () => {
    const entry = [fixed("ldx", 0x00), save("stx", 5), implied("txa")];
    expect(text(withoutUnreadSaves(entry))).toEqual(["ldx $00", "txa"]);
    // The next code may use whatever the entry leaves in its registers and flags.
    expect(text(withoutUnreadSaves(entry.slice(0, 2)))).toEqual(["ldx $00"]);
  });

  it("should keep a device read that feeds no save, although its value is unused", () => {
    const alone = [fixed("lda", 0xdc0d), clearA];
    expect(text(withoutUnreadSaves(alone))).toEqual(["lda $dc0d", "lda #$00"]);
    // The save behind it takes another register, or does not follow directly.
    const other = [fixed("lda", 0xdc0d), save("stx", 1), clearX, clearA];
    expect(text(withoutUnreadSaves(other))).toEqual(["lda $dc0d", "ldx #$00", "lda #$00"]);
    const later = [fixed("lda", 0xdc0d), implied("sei"), save("sta", 0), clearA];
    expect(text(withoutUnreadSaves(later))).toEqual(["lda $dc0d", "sei", "lda #$00"]);
    const twice = [fixed("lda", 0xdc0d), fixed("lda", 0xd020), save("sta", 0), clearA];
    expect(text(withoutUnreadSaves(twice))).toEqual(["lda $dc0d", "lda #$00"]);
  });
});
