import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { literalResolver, valueDefinitions } from "../semantic/aggregate-place-proof.js";
import type { SemanticBlock, SemanticGlobal } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";

/** Every body whose operations can address memory: functions and global initializers. */
function bodies(program: WholeProgram): readonly (readonly SemanticBlock[])[] {
  return [
    ...program.semantic.functions.map(({ blocks }) => blocks),
    ...program.semantic.globals.map(({ blocks }) => blocks),
  ];
}

/**
 * What the program can do to memory without naming a module variable: the
 * variables whose address it takes, and the constant addresses its raw reads
 * and writes can reach.
 */
function unnamedAccesses(program: WholeProgram) {
  const addressed = new Set<string>();
  const constants: { readonly start: number; readonly end: number }[] = [];
  for (const blocks of bodies(program)) {
    const literal = literalResolver(valueDefinitions(blocks));
    for (const { operations } of blocks)
      for (const operation of operations) {
        if (operation.kind === "place-address")
          addressed.add(bindingIdentityKey(operation.place.root));
        if (operation.kind !== "memory-read" && operation.kind !== "memory-write") continue;
        const address = literal(operation.address);
        if (address === undefined) continue;
        const start = Number(BigInt.asUintN(16, address));
        constants.push({ start, end: start + operation.width - 1 });
      }
  }
  return { addressed, constants };
}

/** Last address of the 6502 zero page. */
const ZERO_PAGE_END = 0xff;

/**
 * Module bytes that a size rewrite may treat as ordinary RAM, as far as the
 * program's names and constant addresses show. Such a rewrite may change how
 * and when the byte is read.
 *
 * The byte is a private, unexported scalar `byte` that the video chip does not
 * fetch. It lives in ordinary RAM at an address the compiler chooses, or in a
 * `zeropage` block, whatever placement constraints that block's byte carries.
 * Programs commonly address zero page by number, so a byte that ends up in
 * zero page also qualifies only when the program never takes its address and
 * no raw read or write reaches it through a constant address. That check needs
 * the byte's address. A `zeropage` byte whose address is not known yet
 * therefore does not qualify.
 *
 * This set is necessary, not sufficient. It does not consider raw accesses
 * whose address is only known at run time, or interrupt handlers. A rewrite
 * that relies on it also needs proof that no asynchronous writer exists and
 * that every raw access stays clear of the byte; the size observers'
 * raw-access check supplies the latter.
 * @param program Checked source. The program that lowering receives already
 * carries the address of every `zeropage` byte.
 * @param placedAt Address final layout gave a module byte, when known. A byte
 * placed in zero page is checked at that address.
 * @returns Binding identity keys of the qualifying module bytes.
 * @example
 * const plain = plainModuleBytes(program);
 * if (plain.has(bindingIdentityKey(global.id))) offerRewrite(global);
 */
export function plainModuleBytes(
  program: WholeProgram,
  placedAt?: (global: SemanticGlobal) => number | undefined,
): ReadonlySet<string> {
  let unnamed: ReturnType<typeof unnamedAccesses> | undefined;
  const reachedUnnamed = (global: SemanticGlobal, at: number): boolean => {
    unnamed ??= unnamedAccesses(program);
    return (
      unnamed.addressed.has(bindingIdentityKey(global.id)) ||
      unnamed.constants.some(({ start, end }) => start <= at && at <= end)
    );
  };
  const qualifies = (global: SemanticGlobal): boolean => {
    if (
      global.storage !== "module" ||
      global.exported !== false ||
      global.vicFetch != null ||
      global.type.kind !== "scalar" ||
      global.type.name !== "byte" ||
      (global.zeropage !== true && global.placement != null)
    )
      return false;
    const at = global.placement?.at ?? placedAt?.(global);
    if (at === undefined) return global.zeropage !== true;
    return at > ZERO_PAGE_END || !reachedUnnamed(global, at);
  };
  return new Set(
    program.semantic.globals.filter(qualifies).map(({ id }) => bindingIdentityKey(id)),
  );
}
