import { asynchronousWritersPossible } from "./fixed-loop-selection.js";
import { bindingLabel, BYTE_WINDOW_CHANGED, machineInstruction } from "./lower-control.js";
import type { MachineFunction, MachineInstruction, MachineProgram } from "./machine-types.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { CpuFacts } from "../target/nmos6510.js";
import { isDeepStrictEqual } from "node:util";
import { continuationsIgnoreState } from "./byte-update-continuations.js";
import { directCallSites, plainEntryLabel } from "./call-site-facts.js";

/** A complete selected window and its exact symbolic and continuation owners. */
interface ByteUnitUpdate {
  readonly owner: string;
  readonly label: string;
  readonly index: number;
  readonly operand: string;
  readonly instructions: readonly MachineInstruction[];
}

/** Match an untransformed direct access to one complete module byte. */
function moduleByte(
  instruction: MachineInstruction | undefined,
  opcode: string,
): string | undefined {
  const operand = instruction?.operand;
  return instruction?.opcode === opcode &&
    instruction.mode === "absolute" &&
    instruction.memory.length === 0 &&
    operand?.kind === "label" &&
    (operand.offset ?? 0) === 0 &&
    operand.addressByte === undefined &&
    operand.transform === undefined &&
    operand.addressTransform === undefined
    ? operand.label
    : undefined;
}

/**
 * Ordinary module bytes and the plain main-domain void bodies whose code may
 * change how it reads or updates them. Undefined when an interrupt route or an
 * outside entry could write program storage between two instructions.
 * @param program Checked source.
 */
export function ordinaryByteScope(program: WholeProgram) {
  if (asynchronousWritersPossible(program)) return;
  const bytes = new Set(
    program.semantic.globals
      .filter(
        (global) =>
          global.storage === "module" &&
          global.exported === false &&
          global.placement == null &&
          global.zeropage !== true &&
          global.vicFetch == null &&
          global.type.kind === "scalar" &&
          global.type.name === "byte",
      )
      .map(({ id }) => bindingLabel("global", id)),
  );
  const voidBodies = new Set(
    program.semantic.functions
      .filter(
        (fn) =>
          fn.id !== program.semantic.main &&
          fn.entryKind !== "interrupt" &&
          fn.result.kind === "scalar" &&
          fn.result.name === "void",
      )
      .map(({ id }) => id),
  );
  const owns = (fn: MachineFunction) =>
    fn.sourceFunction !== undefined &&
    voidBodies.has(fn.sourceFunction) &&
    fn.executionContext?.domain === "main" &&
    fn.executionContext.activationRoot === undefined &&
    fn.observerBodies === undefined;
  return { bytes, owns };
}

/**
 * Replace only complete binary in-place unit updates of ordinary module bytes.
 * The replacement still reads once and writes once, with the original spans.
 * It changes A/X/C/V at the exit; the final caller proof must discharge them
 * together for every window. The unchanged form remains independently feasible.
 */
export function selectByteUnitUpdates(
  program: WholeProgram,
  functions: readonly MachineFunction[],
  cpu: CpuFacts,
) {
  const sites: ByteUnitUpdate[] = [];
  const scope = ordinaryByteScope(program);
  if (scope === undefined) return { functions, sites };
  const selected = functions.map((fn) => {
    if (!scope.owns(fn)) return fn;
    let replaced = false;
    const blocks = fn.blocks.map((block) => {
      const start = sites.length;
      const instructions: MachineInstruction[] = [];
      for (let index = 0; index < block.instructions.length; index += 1) {
        const load = block.instructions[index]!;
        const operand = moduleByte(load, "lda");
        const carry = block.instructions[index + 1];
        const step = block.instructions[index + 2];
        const store = block.instructions[index + 3];
        const subtract = step?.opcode === "sbc";
        if (
          operand === undefined ||
          !scope.bytes.has(operand) ||
          carry?.opcode !== (subtract ? "sec" : "clc") ||
          carry.mode !== "implied" ||
          carry.operand !== null ||
          carry.memory.length !== 0 ||
          step?.opcode !== (subtract ? "sbc" : "adc") ||
          step.mode !== "immediate" ||
          step.operand?.kind !== "immediate" ||
          step.operand.value !== 1 ||
          step.memory.length !== 0 ||
          store === undefined ||
          moduleByte(store, "sta") !== operand
        ) {
          instructions.push(load);
          continue;
        }
        const replacement = Object.freeze([
          machineInstruction(cpu, "ldx", load.mode, load.operand, load.memory, load.source),
          machineInstruction(cpu, subtract ? "dex" : "inx", "implied", null, [], step.source),
          machineInstruction(cpu, "stx", store.mode, store.operand, store.memory, store.source),
        ]);
        sites.push({
          owner: fn.id,
          label: block.label,
          index: instructions.length,
          operand,
          instructions: replacement,
        });
        instructions.push(...replacement);
        index += 3;
      }
      if (sites.length === start) return block;
      replaced = true;
      return Object.freeze({ ...block, instructions: Object.freeze(instructions) });
    });
    return replaced ? Object.freeze({ ...fn, blocks: Object.freeze(blocks) }) : fn;
  });
  return { functions: sites.length === 0 ? functions : Object.freeze(selected), sites };
}

/**
 * Check every selected window in the combined program before binding and again
 * after placement. Every source site is a seed; no window can use a definition
 * removed by another selected update to justify its own continuation.
 */
export function byteUnitContinuationsClose(
  program: Pick<MachineProgram, "functions" | "startup">,
  sites: readonly ByteUnitUpdate[],
): boolean {
  const bodies = [...program.functions, program.startup];
  const entry = program.startup.blocks[0]?.instructions ?? [];
  const binary = entry.findIndex(({ opcode }) => opcode === "cld");
  const bodyById = new Map(program.functions.map((body) => [body.id, body]));
  const entries = new Set(
    program.functions.flatMap(({ id, blocks }) =>
      blocks[0] === undefined ? [id] : [id, blocks[0].label],
    ),
  );
  if (
    binary < 0 ||
    entry.slice(0, binary).some(({ opcode }) => opcode === "jsr" || opcode === "jmp") ||
    bodies.some(({ blocks }) =>
      blocks.some(({ instructions }) =>
        instructions.some((instruction) => {
          if (instruction.opcode === "sed" || instruction.opcode === "plp") return true;
          if (instruction.opcode !== "jsr") return false;
          const label = plainEntryLabel(instruction);
          return label === undefined || !entries.has(label);
        }),
      ),
    ) ||
    [...new Set(sites.map(({ owner }) => owner))].some((id) => {
      const owner = bodyById.get(id);
      return owner === undefined || directCallSites(bodies, owner) === null;
    })
  )
    return false;
  const blocks = new Map(
    program.functions.flatMap(({ blocks }) => blocks.map((block) => [block.label, block] as const)),
  );
  const starts = [];
  const { a, x, c, v } = BYTE_WINDOW_CHANGED;
  for (const { label, index, instructions } of sites) {
    const block = blocks.get(label);
    const end = index + instructions.length;
    if (
      block === undefined ||
      !isDeepStrictEqual(block.instructions.slice(index, end), instructions)
    )
      return false;
    starts.push({ block, index: end, changed: a | x | c | v });
  }
  return starts.length > 0 && continuationsIgnoreState(program, starts);
}

/** An instruction that carries no observer association, so it may be folded away. */
function plain(instruction: MachineInstruction | undefined) {
  return instruction !== undefined && instruction.observerOrigins === undefined;
}

/**
 * Fold each register unit update of an ordinary module byte into one memory
 * `INC` or `DEC`. The NMOS read-modify-write reads the byte once and writes it
 * twice, the old value and then the new one; ordinary RAM that no interrupt
 * or device can read between those writes cannot tell them apart. N/Z still
 * describe the result and A, C and V are untouched, but X keeps its old value
 * instead of the result, so the final proof discharges the same A/X/C/V
 * differences as the register form does.
 * @param program Checked source, used only for the shared eligibility.
 * @param functions Bodies that already carry the register form.
 * @param cpu Selected CPU facts.
 * @param keep Labels of blocks that hold proved instruction positions; never shortened.
 * @returns Rewritten bodies and one window per memory update.
 */
export function memoryUnitUpdates(
  program: WholeProgram,
  functions: readonly MachineFunction[],
  cpu: CpuFacts,
  keep: ReadonlySet<string>,
) {
  const sites: ByteUnitUpdate[] = [];
  const scope = ordinaryByteScope(program);
  if (scope === undefined) return { functions, sites };
  const selected = functions.map((fn) => {
    if (!scope.owns(fn)) return fn;
    let replaced = false;
    const blocks = fn.blocks.map((block) => {
      if (keep.has(block.label)) return block;
      const start = sites.length;
      const instructions: MachineInstruction[] = [];
      for (let index = 0; index < block.instructions.length; index += 1) {
        const load = block.instructions[index]!;
        const operand = moduleByte(load, "ldx");
        const step = block.instructions[index + 1];
        const store = block.instructions[index + 2];
        if (
          operand === undefined ||
          !scope.bytes.has(operand) ||
          !plain(load) ||
          !plain(step) ||
          (step?.opcode !== "inx" && step?.opcode !== "dex") ||
          step.mode !== "implied" ||
          step.memory.length !== 0 ||
          !plain(store) ||
          moduleByte(store, "stx") !== operand
        ) {
          instructions.push(load);
          continue;
        }
        const update = machineInstruction(
          cpu,
          step.opcode === "inx" ? "inc" : "dec",
          store!.mode,
          store!.operand,
          store!.memory,
          store!.source,
        );
        sites.push({
          owner: fn.id,
          label: block.label,
          index: instructions.length,
          operand,
          instructions: Object.freeze([update]),
        });
        instructions.push(update);
        index += 2;
      }
      if (sites.length === start) return block;
      replaced = true;
      return Object.freeze({ ...block, instructions: Object.freeze(instructions) });
    });
    return replaced ? Object.freeze({ ...fn, blocks: Object.freeze(blocks) }) : fn;
  });
  return { functions: sites.length === 0 ? functions : Object.freeze(selected), sites };
}
