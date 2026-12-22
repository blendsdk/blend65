import { isDeepStrictEqual } from "node:util";
import type { PlatformOperation } from "../semantic/operations.js";
import type { StorageHome } from "../storage/storage-types.js";
import type { MachineInstruction, MachineOperand, MachineProgram } from "./machine-types.js";
import { selectTargetProfile } from "../target/profile.js";

/** Original typed transaction; matching a vector store alone grants no authority. */
interface Publication {
  readonly operation: PlatformOperation;
  readonly link: string;
  readonly entry: string | null;
}

const publications = new WeakMap<readonly MachineInstruction[], Publication>();

/** A startup-owned pair publishes one labelled hardware vector beneath ROM. */
interface StartupPublication {
  /** First hardware-vector byte written by the original constructor. */
  readonly vector: number;
  /** Compiler-owned raw entry whose function must survive final placement. */
  readonly entry: string;
}

const startupPublications = new WeakMap<readonly MachineInstruction[], StartupPublication>();

/** Attach the producer's opaque recipe identity without changing emitted instructions. */
function taggedPublication(recipe: readonly MachineInstruction[]): readonly MachineInstruction[] {
  return Object.freeze(
    recipe.map((step) => Object.freeze({ ...step, interruptPublication: recipe })),
  );
}

/**
 * Capture the complete typed vector transaction before binding its saved link.
 * Only the interrupt lowerer supplies these sequences and their selected entry.
 * @returns Identical instructions carrying an opaque original recipe.
 * @example const proved = recordInterruptPublication(steps, operation, linkRequest, entryLabel);
 */
export function recordInterruptPublication(
  instructions: readonly MachineInstruction[],
  operation: PlatformOperation,
  link: string,
  entry: string | null,
): readonly MachineInstruction[] {
  const recipe = Object.freeze([...instructions]);
  publications.set(recipe, Object.freeze({ operation, link, entry }));
  return taggedPublication(recipe);
}

/**
 * Capture the startup constructor's complete low/high hardware-vector publication.
 * The final consumer also requires this pair before the first port write, its
 * real entry function, unique physical occurrences and active RAM-vector mapping.
 * @returns Identical instructions tagged with the original private recipe.
 * @example const steps = recordTakeoverPublication(pair, vector, entryLabel);
 */
export function recordTakeoverPublication(
  instructions: readonly MachineInstruction[],
  vector: number,
  entry: string,
): readonly MachineInstruction[] {
  const recipe = Object.freeze([...instructions]);
  startupPublications.set(recipe, Object.freeze({ vector, entry }));
  return taggedPublication(recipe);
}

/** The actual transaction writes and the saved predecessor bytes they alone may update. */
export interface InterruptPublicationWrites {
  /** Final instructions belonging to complete, authenticated typed or startup transactions. */
  readonly instructions: ReadonlySet<MachineInstruction>;
  /** Saved-vector homes, protected against every writer outside those transactions. */
  readonly links: readonly { readonly start: number; readonly length: number }[];
  /** Complete startup vector pairs, published beneath ROM before the mapping transaction. */
  readonly startupVectors: ReadonlySet<number>;
}

/** Resolve only the saved-link storage operands emitted by this producer. */
function boundStepMatches(
  expected: MachineInstruction,
  actual: MachineInstruction,
  homes: ReadonlyMap<string, StorageHome>,
): boolean {
  let operand: MachineOperand | null = expected.operand;
  let mode = expected.mode;
  if (operand?.kind === "storage") {
    const home = homes.get(operand.requestId);
    const offset = operand.offset ?? 0;
    if (!home || operand.addressByte !== undefined || offset < 0 || offset >= home.bytes)
      return false;
    operand = { kind: "absolute", value: home.address + offset };
    mode = home.region === "zero-page" ? "zero-page" : "absolute";
  }
  return (
    expected.opcode === actual.opcode &&
    mode === actual.mode &&
    expected.source === actual.source &&
    isDeepStrictEqual(operand, actual.operand)
  );
}

/**
 * Authenticate startup pairs in the first straight-line block, before any port
 * data write can expose the underlying vectors. Later copies cannot inherit
 * authority from that original site, even when they share an instruction object.
 */
function startupPublicationWrites(
  program: MachineProgram,
  charge: (amount: number) => boolean,
): { readonly instructions: Set<MachineInstruction>; readonly startupVectors: Set<number> } {
  const instructions = new Set<MachineInstruction>();
  const startupVectors = new Set<number>();
  const empty = { instructions, startupVectors };
  const selected = selectTargetProfile(program.storageProfileId ?? "");
  const first = program.startup.blocks[0];
  if (selected.kind !== "complete" || selected.profile.machine.ownership !== "takeover" || !first)
    return empty;
  const profile = selected.profile;
  const portWrite = first.instructions.findIndex(
    (i) =>
      ["sta", "stx", "sty", "inc", "dec", "asl", "lsr", "rol", "ror"].includes(i.opcode) &&
      (i.mode === "absolute" || i.mode === "zero-page") &&
      i.operand?.kind === "absolute" &&
      i.operand.value === profile.cpu.portDataAddress,
  );
  if (portWrite < 0) return empty;
  const occurrences = new Map<MachineInstruction, number>();
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length))
        return { instructions: new Set(), startupVectors: new Set() };
      for (const step of block.instructions)
        occurrences.set(step, (occurrences.get(step) ?? 0) + 1);
    }
  for (let at = 0; at < portWrite; at++) {
    if (!charge(1)) return { instructions: new Set(), startupVectors: new Set() };
    const recipe = first.instructions[at]!.interruptPublication;
    const fact = recipe && startupPublications.get(recipe);
    if (
      !recipe ||
      !fact ||
      recipe.length !== 4 ||
      at + recipe.length > portWrite ||
      (fact.vector !== profile.machine.rawNmiVector &&
        fact.vector !== profile.machine.rawIrqVector) ||
      !program.functions.some((fn) => fn.id === fact.entry)
    )
      continue;
    const actual = first.instructions.slice(at, at + recipe.length);
    if (
      actual.some(
        (step, index) =>
          step.interruptPublication !== recipe ||
          occurrences.get(step) !== 1 ||
          !boundStepMatches(recipe[index]!, step, new Map()),
      )
    )
      continue;
    const [low, storeLow, high, storeHigh] = actual;
    if (
      low?.opcode !== "lda" ||
      high?.opcode !== "lda" ||
      low.mode !== "immediate" ||
      high.mode !== "immediate" ||
      low.operand?.kind !== "label" ||
      high.operand?.kind !== "label" ||
      low.operand.label !== fact.entry ||
      high.operand.label !== fact.entry ||
      low.operand.addressByte !== "low" ||
      high.operand.addressByte !== "high" ||
      storeLow?.opcode !== "sta" ||
      storeHigh?.opcode !== "sta" ||
      storeLow.operand?.kind !== "absolute" ||
      storeHigh.operand?.kind !== "absolute" ||
      storeLow.operand.value !== fact.vector ||
      storeHigh.operand.value !== fact.vector + 1
    )
      continue;
    for (const step of actual) instructions.add(step);
    startupVectors.add(fact.vector);
    at += recipe.length - 1;
  }
  return { instructions, startupVectors };
}

/**
 * Authenticate complete generated vector updates on the final bound instructions.
 * No source span, opcode or public packet copy can authorize an altered sequence.
 * The caller still protects every link, all encoded code and read visibility.
 * @param program Actual placed construction with its original checked source.
 * @param charge Owning analysis's finite allowance.
 * @returns Startup and typed transaction instructions, with complete predecessor homes.
 * @example const publications = interruptPublicationWrites(program, charge);
 */
export function interruptPublicationWrites(
  program: MachineProgram,
  charge: (amount: number) => boolean,
): InterruptPublicationWrites {
  const startup = startupPublicationWrites(program, charge);
  const instructions = new Set(startup.instructions);
  const { startupVectors } = startup;
  const links = new Map<string, { readonly start: number; readonly length: number }>();
  const empty = { instructions: startup.instructions, links: [], startupVectors };
  const source = program.cycleSource;
  const certificate = program.cycleStorage;
  if (
    !source ||
    !certificate?.closed ||
    certificate.inventoryHash !== program.storageInventoryHash ||
    certificate.profileId !== program.storageProfileId
  )
    return empty;
  if (!charge(certificate.homes.length)) return empty;
  const homes = new Map(certificate.homes.map((home) => [home.requestId, home]));
  const semantic = source.semanticBeforeProjection ?? source.semantic;
  const operations = new Set(
    [...semantic.functions, ...semantic.globals].flatMap((fn) =>
      fn.blocks.flatMap((block) => block.operations),
    ),
  );
  if (!charge(operations.size)) return empty;
  for (const fn of program.functions)
    for (const block of fn.blocks) {
      if (!charge(1 + block.instructions.length)) return empty;
      for (let at = 0; at < block.instructions.length; at++) {
        const recipe = block.instructions[at]!.interruptPublication;
        const publication = recipe && publications.get(recipe);
        if (
          !recipe ||
          !publication ||
          !operations.has(publication.operation) ||
          block.instructions[at]!.source !== publication.operation.span
        )
          continue;
        const home = homes.get(publication.link);
        if (
          !home ||
          home.bytes !== 2 ||
          !Number.isInteger(home.address) ||
          home.address < 2 ||
          home.address + home.bytes > 65536 ||
          (home.address & 255) === 255
        )
          continue;
        if (
          publication.entry !== null &&
          (!(source.interruptRoutes ?? []).some(
            (route) => route.installation === publication.operation,
          ) ||
            !program.functions.some((body) => body.id === publication.entry))
        )
          continue;
        if (!charge(recipe.length)) return empty;
        const actual = block.instructions.slice(at, at + recipe.length);
        if (
          actual.length !== recipe.length ||
          actual.some(
            (step, index) =>
              step.interruptPublication !== recipe ||
              !boundStepMatches(recipe[index]!, step, homes),
          )
        )
          continue;
        for (const step of actual) instructions.add(step);
        links.set(publication.link, { start: home.address, length: home.bytes });
        at += recipe.length - 1;
      }
    }
  return { instructions, links: [...links.values()], startupVectors };
}
