import { bindingIdentityKey as nameOf } from "../frontend/semantic-types.js";
import { C64_STARTUP_STATE_ID } from "../layout/startup-status.js";
import { bindingLabel } from "../machine/lower-control.js";
import type { MachineInstruction, MachineProgram } from "../machine/machine-types.js";
import { storeStaysInside } from "../machine/typed-store-range.js";
import type { SourceSpan } from "../project/types.js";
import { placeUses } from "../semantic/aggregate-place-proof.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import { operationValueUses } from "../semantic/lower-control.js";
import type { SemanticProgram } from "../semantic/operations.js";
import { placeInputs } from "../semantic/value-lifetimes.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import type { StorageRequest } from "../storage/storage-types.js";
import { closedExecutionContext } from "./entry-execution-context.js";
import { deriveProgramPathCycles } from "./entry-path-cycles.js";
import {
  storedDirectAddress,
  storedWriterFootprints,
  storedWriters,
} from "./entry-stored-writers.js";

/**
 * Every version of the source an emitted store can belong to: the lowered one,
 * and the one from before code that never runs was left out.
 * @param source Complete source program of a build.
 * @returns One or two versions; stores and their owners are looked up in all of them.
 */
export function sourceVersions(source: WholeProgram): readonly SemanticProgram[] {
  return [...new Set([source.semantic, source.semanticBeforeProjection ?? source.semantic])];
}

/** Whether a type is passed and copied as a whole object. */
const wholeObject = (type: { readonly kind: string } | null) =>
  type?.kind === "array" || type?.kind === "struct";

/**
 * Names of the variables, functions and values that steer the program: loop
 * counters, call targets, and everything an index or address of a write is
 * worked out from. Order does not count, so a variable steers even where it is
 * no longer read.
 * @param source The program as it was lowered.
 */
function steering(source: WholeProgram): ReadonlySet<string> {
  const functions = sourceVersions(source).flatMap((version) => version.functions);
  const globals = sourceVersions(source).flatMap((version) => version.globals);
  const loops = deriveFixedLoopFacts(source, undefined, "cycle-accounting");
  // A loop's comparison leads to its counter, and to a copy of it that is kept meanwhile.
  const names = new Set(loops.map((l) => `${nameOf(l.function.id)} ${l.comparison.result}`));
  const parameters = new Map(functions.map((fn) => [nameOf(fn.id), fn.parameters]));
  for (let size = -1; size !== names.size; ) {
    size = names.size;
    for (const { id, blocks } of [...functions, ...globals]) {
      const name = (value: string) => `${nameOf(id)} ${value}`;
      for (const { operations, terminator } of blocks) {
        if (terminator.kind === "return" && terminator.value !== null && names.has(nameOf(id)))
          names.add(name(terminator.value));
        for (const o of operations) {
          const targets = o.kind === "indirect-call" ? (source.indirectTargets?.get(o) ?? []) : [];
          const callees = (o.kind === "call" ? [o.callee] : targets).map(nameOf);
          const made = "result" in o && o.result !== null ? [name(o.result), ...callees] : callees;
          const places = placeUses(o).map(({ place }) => place);
          const roots = places.map(({ root }) => nameOf(root));
          const reads = o.kind === "load" && !wholeObject(o.type);
          const known = [...made, ...(reads ? [] : roots)].some((item) => names.has(item));
          const steers = known || o.kind === "platform";
          if (steers) for (const item of [...made, ...roots]) names.add(item);
          const used = steers ? [...operationValueUses(o)] : [];
          // A place also reads what its loop prepared for it; its original index does not lead there.
          if (steers || o.kind !== "load") used.push(...places.flatMap(placeInputs));
          if (o.kind === "memory-write") used.push(o.address);
          if (o.kind === "indirect-call") used.push(o.target);
          for (const value of used) names.add(name(value));
          if (o.kind === "call" || o.kind === "indirect-call")
            for (const callee of callees)
              parameters.get(callee)?.forEach((parameter, index) => {
                const pair = [name(o.arguments[index]!), nameOf(parameter.id)];
                if (pair.some((item) => names.has(item))) pair.forEach((item) => names.add(item));
              });
        }
      }
    }
  }
  return names;
}

/** Whether a home holds only a source value, and none that steers the program. */
function holdsData(request: StorageRequest | undefined, steers: ReadonlySet<string>): boolean {
  if (!request || request.storageClass === "pointer") return false;
  // The home of a borrowed object holds its address.
  if (request.storageClass === "parameter" && wholeObject(request.type)) return false;
  const { id, binding, owner, value } = request;
  // Of what lowering keeps for itself, only a retained source value has a name to look up.
  if (id.startsWith("machine:") && !value?.startsWith("retained-value:")) return false;
  const name = `${nameOf(owner)} ${value?.replace("retained-value:", "")}`;
  return !steers.has(binding === null ? name : nameOf(binding));
}

/** Mark the stack page and every placed variable, pointer or table that steers the program. */
function steeringBytes(program: MachineProgram, source: WholeProgram): Uint8Array {
  const steers = steering(source);
  const marked = new Uint8Array(0x10000).fill(1, 0x100, 0x200);
  const mark = (start: number, length: number) => marked.fill(1, start, start + length);
  const requests = new Map(program.certifiedStorage?.map((request) => [request.id, request]));
  for (const { requestId, address, bytes } of program.cycleStorage?.homes ?? [])
    if (!holdsData(requests.get(requestId), steers)) mark(address, bytes);
  const harmless = new Set([
    C64_STARTUP_STATE_ID,
    ...sourceVersions(source)
      .flatMap(({ globals }) => globals)
      .filter(({ id }) => !steers.has(nameOf(id)))
      .map(({ id }) => bindingLabel("global", id)),
  ]);
  const addresses = new Map(program.cycleData);
  for (const { id, bytes } of program.data)
    if (!harmless.has(id)) mark(addresses.get(id) ?? 0, bytes.length);
  // Of the saved start-up state only the stack pointer decides where a return goes.
  const startup = program.startup.blocks.flatMap(({ instructions }) => instructions);
  const restore = Math.max(
    0,
    startup.findLastIndex(({ opcode }) => opcode === "txs"),
  );
  const load = startup.slice(0, restore).findLast((i) => i.defines.registers.includes("x"));
  const address = load && storedDirectAddress(program, load);
  if (address !== undefined) mark(address, 1);
  return marked;
}

/**
 * Find the stores a published time relies on: their index is not proved to stay
 * inside the array, and they can reach a byte that steers the program. Such a
 * byte is a loop counter, an index or pointer of another store, a call target,
 * the saved stack pointer, the stack or code. Only data in reach is no reason,
 * because a time already allows for every value of ordinary data.
 *
 * A store that is safe only while others stay inside is left out. That is sound
 * because every index steers: a store that can change one is found here itself.
 * Two stores that can change each other's index are therefore both found.
 * @param program Complete placed program with its source.
 * @returns Emitted stores; none while every time is unknown.
 * @example storesTimeReliesOn(program).has(store); // `list[a] = 1` before a saved stack pointer
 */
export function storesTimeReliesOn(program: MachineProgram): ReadonlySet<MachineInstruction> {
  const source = program.cycleSource;
  const context = closedExecutionContext(program);
  const times = deriveProgramPathCycles(program);
  if (!source || !context || times.every(({ cycles }) => cycles.kind === "unknown"))
    return new Set();
  const key = (span: SourceSpan) => `${span.sourceId}:${span.start}:${span.end}`;
  const open = new Set(
    sourceVersions(source)
      .flatMap(({ functions, globals }) => [...functions, ...globals])
      .flatMap(({ blocks }) => blocks.flatMap(({ operations }) => operations))
      .filter((o) => placeUses(o).length > 0 && !storeStaysInside(source, o))
      .flatMap((o) => (o.kind === "load" ? [] : [key(o.span)])),
  );
  const writers = storedWriters(program, () => true)!.filter(({ instruction: i }) => {
    const span = i.storeLabel?.span ?? i.source;
    return /indirect|-[xy]$/u.test(i.mode) && span !== null && open.has(key(span));
  });
  const reaches = storedWriterFootprints(program, writers, context.guarded.writes, () => true);
  const marked = steeringBytes(program, source);
  for (const { start, length } of context.code) marked.fill(1, start, start + length);
  const found = new Set<MachineInstruction>();
  for (const { instruction } of writers)
    for (const { start, length } of reaches?.get(instruction) ?? [{ start: 0, length: 0x10000 }])
      if (marked.subarray(start, start + length).includes(1)) found.add(instruction);
  return found;
}
