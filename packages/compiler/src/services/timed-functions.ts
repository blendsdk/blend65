import { reachableFrom } from "../machine/control-walk.js";
import { machineSuccessors } from "../machine/lower-control.js";
import type {
  MachineFunction,
  MachineInstruction,
  MachineProgram,
} from "../machine/machine-types.js";
import { C64_BASIC_FIRMWARE_ENTRY, C64_FIRMWARE_EFFECTS } from "../target/c64-firmware-effects.js";
import { findWaits } from "./known-values-gain.js";
import { clockReads } from "./known-values-timing.js";

/** First and last address of some bytes. */
type Span = readonly [first: number, last: number];

/** Every byte the KERNAL's own interrupt routine may write, such as its clock at $A0 to $A2. */
const KERNAL_WRITES: readonly Span[] = C64_FIRMWARE_EFFECTS.filter(
  ({ address }) => address === C64_BASIC_FIRMWARE_ENTRY.irq.serviceAddress,
).flatMap(({ writes }) => writes.map(({ start, end }) => [start, end] as const));

/** Whether an instruction reads the keyboard or a joystick, and nothing else. */
const readsPlayer = ({ memory, mode }: MachineInstruction) =>
  mode === "absolute" &&
  memory.every(
    ({ address, width }) =>
      address.kind === "absolute" && address.value >= 0xdc00 && address.value + width <= 0xdc02,
  );

/**
 * Find the functions whose clocks can show on the screen or be heard: interrupt handlers with
 * everything they call, and every function that reads something which changes by itself, with what
 * it calls, what calls it, and what those call. The code between a wait and the accesses it waits
 * for is in there. What changes by itself is every hardware register, everything outside ordinary
 * memory, the bytes that the KERNAL's interrupt or a handler of the program writes, and a raw read
 * at an address that is not known. In a program with a handler every read at such an address counts.
 * A look at the keyboard or a joystick counts only where the program may be waiting for it; a game
 * that looks once per frame is not timed by the player.
 * @param program Placed program.
 * @returns Identities of the timed functions; the start-up code is not one of them.
 * @example timedFunctions(layout.program).has(fn.id)
 */
export function timedFunctions(program: MachineProgram): ReadonlySet<string> {
  const { functions } = program;
  const placed = new Map(program.cycleData);
  const owners = new Map(
    functions.flatMap(({ id, blocks }) => [id, ...blocks.map((b) => b.label)].map((l) => [l, id])),
  );
  const touched = (fn: MachineFunction, wanted: "read" | "write"): readonly Span[] =>
    fn.blocks.flatMap(({ instructions }) =>
      instructions.flatMap(({ memory, mode }) =>
        memory.flatMap(({ kind, volatile, address, width }): readonly Span[] => {
          if (kind !== wanted) return [];
          const base = address.kind === "absolute" ? address.value : undefined;
          const at = address.kind === "symbolic" ? placed.get(address.label) : base;
          // Ordinary data behind a pointer is a signal only when a handler may have written it.
          if (at === undefined)
            return volatile || kind === "write" || handlers.size > 0 ? [[0, 0xffff]] : [];
          const first = at + (address.kind === "symbolic" ? (address.offset ?? 0) : 0);
          return [[first, first + (/-[xy]$/u.test(mode) ? 0xff : width - 1)]];
        }),
      ),
    );
  const calls = new Map(
    functions.map(({ id, blocks }) => {
      const labels = blocks.flatMap((block) => [
        ...machineSuccessors(block),
        ...(block.indirectTargets ?? []),
        ...block.instructions.map(({ operand }) =>
          operand?.kind === "label" ? operand.label : "",
        ),
      ]);
      return [id, new Set(labels.flatMap((label) => owners.get(label) ?? []))] as const;
    }),
  );
  const called = (id: string) => calls.get(id)!;
  const interrupts = functions.filter(
    ({ executionContext }) => (executionContext?.domain ?? "main") !== "main",
  );
  const handlers = reachableFrom(
    interrupts.map(({ id }) => id),
    called,
  );
  const signals = [
    ...KERNAL_WRITES,
    ...functions.flatMap((fn) => (handlers.has(fn.id) ? touched(fn, "write") : [])),
  ];
  const { reached, waiting } = findWaits(program);
  const clocks = new Set(
    clockReads(program).flatMap(([block, at]) =>
      readsPlayer(block.instructions[at]!) && reached.has(block) && !waiting.has(block)
        ? []
        : [block],
    ),
  );
  const timed = functions.filter(
    (fn) =>
      fn.blocks.some((block) => clocks.has(block)) ||
      touched(fn, "read").some(([a, b]) => signals.some(([c, d]) => a <= d && c <= b)),
  );
  const around = reachableFrom(
    timed.map(({ id }) => id),
    (id) => [...calls].flatMap(([caller, to]) => (to.has(id) ? [caller] : [])),
  );
  return reachableFrom([...handlers, ...around], called);
}
