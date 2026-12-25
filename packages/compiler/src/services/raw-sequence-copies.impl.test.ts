import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { validateResidualEffects } from "../../test-support/observer-fill-proofs.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction, MachineInstruction } from "../machine/machine-types.js";
import type { SemanticBlock, SemanticOperation } from "../semantic/operations.js";
import { buildProject } from "./services.js";

/**
 * `mix` is called from the main program and from an interrupt, so it is
 * emitted twice: once per execution domain. Both copies perform the same
 * source read of `$C021`, each as a complete one-instruction sequence. The
 * final raw check must hold each copy to its own sequence instead of reading
 * the two as one duplicated sequence.
 */
const SOURCE = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
function mix(v: byte): byte { let t: byte = v + 5; return t + peek($C021); }
interrupt function tick(): void {
  let count: byte = peek($C1F0) + 1;
  let mark: word = peekw($C020) + mix(count);
  pokew($C120, mark);
  poke($C1F0, count);
}
function work(): void {
  setIRQ(&tick);
  let held: word = peekw($C000) + 1;
  let start: byte = peek($C1F0);
  poke($C102, mix(start));
  while (peek($C1F0) - start < 3) { }
  pokew($C100, held);
  poke($C103, start);
  restoreIRQ();
}
function main(): void { work(); }`;

/**
 * The same two copies without the waiting loop. The direct check below builds
 * one candidate by itself, without the loop facts a full build derives, so it
 * uses a body whose only open question is the shared raw read.
 */
const STRAIGHT_SOURCE = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
function mix(v: byte): byte { let t: byte = v + 5; return t + peek($C021); }
interrupt function tick(): void {
  let count: byte = peek($C1F0) + 1;
  poke($C120, mix(count));
  poke($C1F0, count);
}
function main(): void {
  setIRQ(&tick);
  let start: byte = peek($C1F0);
  poke($C102, mix(start));
  restoreIRQ();
}`;

/**
 * The same two copies reading declared data instead of a fixed address. A
 * read of the program's own data may carry no effective byte and still pass
 * the setup check, so only the per-copy byte comparison can catch its loss.
 */
const DATA_SOURCE = `module Game;
import { setIRQ, restoreIRQ } from c64.system;
let table: byte[1];
function mix(v: byte): byte { let t: byte = v + 5; return t + peek(&table[0]); }
interrupt function tick(): void {
  let count: byte = peek($C1F0) + 1;
  poke($C120, mix(count));
  poke($C1F0, count);
}
function main(): void {
  setIRQ(&tick);
  let start: byte = peek($C1F0);
  poke($C102, mix(start));
  restoreIRQ();
}`;

/** The optimized candidate and the read inside `mix` that both copies carry, with its block. */
function fixture(source = STRAIGHT_SOURCE) {
  const input = effectFixture(source, "size", true, "original", undefined, true);
  const copy = input.candidate.shared.layout.program.functions.find(({ id }) =>
    id.endsWith(".irq"),
  );
  const origin = copy?.blocks
    .flatMap(({ instructions }) => instructions)
    .flatMap(({ observerOrigins }) => observerOrigins ?? [])
    .find(({ kind, operation }) => kind === "raw" && operation.kind === "memory-read");
  const facts = input.candidate.lowered.program.storageSelection!.sourceFacts;
  const block = [...facts.functions.keys()]
    .flatMap(({ blocks }) => blocks)
    .find(({ operations }) => origin !== undefined && operations.includes(origin.operation));
  if (origin === undefined || block === undefined) throw new Error("Expected the read in `mix`");
  return { input, operation: origin.operation, block };
}

/** The candidate with every block of the interrupt copy rewritten by `edit`. */
function editInterruptCopy(
  input: ReturnType<typeof fixture>["input"],
  edit: (instructions: readonly MachineInstruction[]) => readonly MachineInstruction[],
) {
  const shared = input.candidate.shared;
  const program = shared.layout.program;
  const functions = program.functions.map(
    (fn): MachineFunction =>
      !fn.id.endsWith(".irq")
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => ({
              ...block,
              instructions: edit(block.instructions),
            })),
          },
  );
  const changed = { ...shared, layout: { ...shared.layout, program: { ...program, functions } } };
  return { ...input, candidate: { ...input.candidate, shared: changed } };
}

/** Every emitted copy whose instructions carry a raw association for the read. */
function copiesOf(functions: readonly MachineFunction[], read: SemanticOperation) {
  return functions.filter((fn) =>
    fn.blocks.some((block) =>
      block.instructions.some((instruction) =>
        instruction.observerOrigins?.some(({ operation }) => operation === read),
      ),
    ),
  );
}

/**
 * The candidate with the read's associations removed from the chosen copies,
 * and, when given, their claim to emit the read's source block as well.
 */
function withoutRead(
  input: ReturnType<typeof fixture>["input"],
  read: SemanticOperation,
  chosen: (id: string) => boolean,
  block?: SemanticBlock,
) {
  const shared = input.candidate.shared;
  const program = shared.layout.program;
  const targets = new Set(copiesOf(program.functions, read).filter(({ id }) => chosen(id)));
  const functions = program.functions.map(
    (fn): MachineFunction =>
      !targets.has(fn)
        ? fn
        : {
            ...fn,
            observerBlocks: (fn.observerBlocks ?? []).filter(([source]) => source !== block),
            blocks: fn.blocks.map((emitted) => ({
              ...emitted,
              instructions: emitted.instructions.map((instruction) => ({
                ...instruction,
                observerOrigins: (instruction.observerOrigins ?? []).filter(
                  ({ operation }) => operation !== read,
                ),
              })),
            })),
          },
  );
  const changed = { ...shared, layout: { ...shared.layout, program: { ...program, functions } } };
  return { ...input, candidate: { ...input.candidate, shared: changed } };
}

describe("a raw read inside a body emitted once per execution domain", () => {
  it("accepts one complete sequence in each copy", () => {
    const { input, operation: read } = fixture();
    const shared = input.candidate.shared;
    expect(copiesOf(shared.layout.program.functions, read).map(({ id }) => id)).toEqual([
      expect.not.stringMatching(/\.irq$/u),
      expect.stringMatching(/\.irq$/u),
    ]);
    expect(validateResidualEffects(input)).toMatchObject({ kind: "complete" });
  });

  it("still refuses a copy that lost its read", () => {
    const { input, operation: read } = fixture();
    const result = validateResidualEffects(withoutRead(input, read, (id) => id.endsWith(".irq")));
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Raw source operation has no complete emitted association",
    });
  });

  it("refuses a copy that carries a position twice", () => {
    const { input, operation: read } = fixture();
    // The instruction after the read also claims to be its position 0.
    const doubled = editInterruptCopy(input, (instructions) =>
      instructions.map((instruction, index) => {
        const origin = instructions[index - 1]?.observerOrigins?.find(
          ({ operation }) => operation === read,
        );
        return origin === undefined
          ? instruction
          : {
              ...instruction,
              observerOrigins: [...(instruction.observerOrigins ?? []), { ...origin, byte: null }],
            };
      }),
    );
    expect(validateResidualEffects(doubled)).toMatchObject({
      kind: "error",
      reason: "Raw producer sequence is missing, duplicated or reordered",
    });
  });

  it("refuses a copy that lost its effective byte while the other is complete", () => {
    const { input, operation: read } = fixture(DATA_SOURCE);
    expect(validateResidualEffects(input)).toMatchObject({ kind: "complete" });
    const lost = editInterruptCopy(input, (instructions) =>
      instructions.map((instruction) => ({
        ...instruction,
        observerOrigins: (instruction.observerOrigins ?? []).map((origin) =>
          origin.operation === read ? { ...origin, byte: null } : origin,
        ),
      })),
    );
    expect(validateResidualEffects(lost)).toMatchObject({
      kind: "error",
      reason: "Raw source byte count or order changed",
    });
  });

  it("still refuses when no copy emits the read's block", () => {
    const { input, operation: read, block } = fixture();
    const result = validateResidualEffects(withoutRead(input, read, () => true, block));
    expect(result).toMatchObject({
      kind: "rejected",
      reason: "Raw source operation has no complete emitted association",
    });
  });

  it.each(["none", "size", "speed", "balanced"] as const)("builds in %s", async (optimization) => {
    const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "raw-copies-"));
    try {
      await mkdir(join(root, "src"));
      await writeFile(join(root, "src/game.blend"), SOURCE);
      const project = join(root, "blend65.json");
      await writeFile(
        project,
        JSON.stringify({
          schemaVersion: 1,
          name: "raw-copies",
          sourceRoot: "src",
          entry: "Game",
          target: "c64-pal-prg-kernal-6581",
          assetPaths: [],
          outDir: "out",
          optimization: "none",
        }),
      );
      const built = await buildProject({ project, optimization });
      expect(built.kind, JSON.stringify(built.diagnostics)).toBe("success");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/**
 * A write whose store lost its association, with the remaining setup load
 * renumbered as a complete one-member sequence, still owes its effective
 * byte. Its block is emitted by one copy only, so nothing else in that block
 * vouches for the byte; the check must refuse it rather than accept a
 * sequence that no longer performs the write.
 */
const PUT_SOURCE = `module Game;
function put(v: byte): void { poke($C130, v); }
function main(): void { put(peek($C000)); }`;

describe("a raw write renumbered without its store", () => {
  it("is refused", () => {
    const input = effectFixture(PUT_SOURCE, "size", true, "original", undefined, true);
    expect(validateResidualEffects(input)).toMatchObject({ kind: "complete" });
    const shared = input.candidate.shared;
    const program = shared.layout.program;
    const functions = program.functions.map(
      (fn): MachineFunction => ({
        ...fn,
        blocks: fn.blocks.map((block) => ({
          ...block,
          instructions: block.instructions.map((instruction) => {
            const origins = instruction.observerOrigins ?? [];
            const write = origins.find(
              ({ kind, operation }) => kind === "raw" && operation.kind === "memory-write",
            );
            if (write === undefined) return instruction;
            return {
              ...instruction,
              observerOrigins:
                write.byte === null
                  ? origins.map((origin) =>
                      origin === write ? { ...origin, position: 0, length: 1 } : origin,
                    )
                  : origins.filter((origin) => origin !== write),
            };
          }),
        })),
      }),
    );
    const changed = { ...shared, layout: { ...shared.layout, program: { ...program, functions } } };
    expect(
      validateResidualEffects({ ...input, candidate: { ...input.candidate, shared: changed } }),
    ).toMatchObject({ kind: "error", reason: "Raw source byte count or order changed" });
  });
});
