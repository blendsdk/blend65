import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticPlace } from "../semantic/operations.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageClosureResult, StorageRequest } from "./storage-types.js";

/**
 * What a read of a run-time address may find.
 *
 * Such a read has no proved range, so it may land on any byte the program
 * declared or exposed. The build check that compares two builds of one program
 * lists, block by block, every store to such a byte and every access that
 * marks a point in time, and both builds must list the same events in the same
 * order. The optimizer that moves a store earlier asks the same questions
 * before it moves one, so both read their answers from this module and cannot
 * disagree about what is protected.
 */

/**
 * Opcodes that can store to memory in a non-accumulator form. When the
 * decoder cannot bound one of them, the store may reach protected data.
 */
export const STORE_OPCODES: ReadonlySet<string> = new Set([
  "sta",
  "stx",
  "sty",
  "inc",
  "dec",
  "asl",
  "lsr",
  "rol",
  "ror",
  "sax",
  "dcp",
  "isc",
  "slo",
  "rla",
  "sre",
  "rra",
  "shx",
  "shy",
  "sha",
  "tas",
]);

/**
 * CPU-state changes that an access or a decimal region must not move across.
 * A source `asm_nop()` is an ordered timing barrier as well and is kept too.
 */
export const CONTROL_OPCODES: ReadonlySet<string> = new Set([
  "sei",
  "cli",
  "php",
  "plp",
  "sed",
  "cld",
]);

/**
 * Bindings whose address the program forms anywhere: their homes are protected.
 * @param semantic The checked program's functions and module initializers.
 * @returns Binding identity keys of every root whose address some operation forms.
 * @example const formed = addressFormedBindings(program.semantic);
 */
export function addressFormedBindings(semantic: WholeProgram["semantic"]): ReadonlySet<string> {
  const formed = new Set<string>();
  for (const body of [...semantic.functions, ...semantic.globals])
    for (const block of body.blocks)
      for (const operation of block.operations)
        if (operation.kind === "place-address")
          formed.add(bindingIdentityKey(operation.place.root));
  return formed;
}

/**
 * Whether a read of a run-time address may find this request's bytes. An aggregate local's
 * home is the aggregate's own bytes, which a borrow can reach; any other aggregate request
 * holds a pointer to storage protected where it lives. A scalar's home holds its value,
 * exposed once its address is formed.
 * @param request Declaration from the storage inventory.
 * @param formed Bindings whose address the program forms.
 * @returns Whether the request's bytes must be compared at such a read.
 * @example const protectedHome = isExposed(request, formed);
 */
export function isExposed(request: StorageRequest, formed: ReadonlySet<string>): boolean {
  if (request.binding === null) return false;
  return request.type?.kind === "array" || request.type?.kind === "struct"
    ? request.storageClass === "local"
    : formed.has(bindingIdentityKey(request.binding));
}

/**
 * Whether some private value lies on a byte that a read of a run-time address may find. Only
 * then can keeping the two apart change a build.
 * @param storage Requests of one finished layout, their program and the place each one got.
 * @returns Whether a private and an exposed request share a byte.
 * @example if (sharesExposedByte(reference.shared.certificate)) retry();
 */
export function sharesExposedByte({
  inventory: { program, requests },
  certificate: { homes },
}: Extract<StorageClosureResult, { readonly kind: "complete" }>): boolean {
  const formed = addressFormedBindings(program.semantic);
  const exposed = new Set(requests.filter((one) => isExposed(one, formed)).map(({ id }) => id));
  const found = homes.filter(({ requestId }) => exposed.has(requestId));
  return homes.some(
    ({ requestId, address, bytes }) =>
      !exposed.has(requestId) &&
      found.some((home) => address < home.address + home.bytes && home.address < address + bytes),
  );
}

/**
 * Whether a store to this place is one such a read may observe: declared module
 * data, any aggregate (a borrow can reach it), or a scalar whose address is formed.
 * @param place The place a store's lowering recorded.
 * @param globals Binding identity keys of every module variable.
 * @param formed Bindings whose address the program forms.
 * @returns Whether stores to the place are compared.
 * @example const compared = isProtectedPlace(label.place, globals, formed);
 */
export function isProtectedPlace(
  place: SemanticPlace,
  globals: ReadonlySet<string>,
  formed: ReadonlySet<string>,
): boolean {
  const root = bindingIdentityKey(place.root);
  const aggregate = place.rootType?.kind === "array" || place.rootType?.kind === "struct";
  return aggregate || globals.has(root) || formed.has(root);
}
