import { bindingLabel } from "../machine/lower-control.js";
import { directCallSites, plainEntryLabel } from "../machine/call-site-facts.js";
import type { MachineBlock, MachineFunction, MachineProgram } from "../machine/machine-types.js";
import type { CallResultBacking, ResultCallEndpoint } from "../storage/result-backing-types.js";
import { validResultBackingCertificate } from "../storage/result-backings.js";
import { resultStoreRegion, validResultStoreProof } from "../machine/result-store-proofs.js";
import type { FixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { LoopBorrow } from "./entry-loop-borrows.js";
import type { LoopWriteRange } from "./entry-loop-memory.js";
import { loopRamVisible } from "./entry-loop-state.js";
import { storeFormationMatches } from "./entry-store-formation.js";
import type { TypedStoreEnvelope } from "./entry-typed-store-ranges.js";
import { resultRegionUpdates } from "./entry-result-regions.js";
import { validResultCall } from "../machine/result-backing.js";
import { proofInputsVisible } from "./entry-proof-inputs.js";

/** Result pointer and every distinct caller alternative; no enclosing-interval approximation. */
export interface ResultBodyBacking extends LoopBorrow {
  /** Source premises at their actual caller occurrences, not at a callee's unrelated store block. */
  readonly premiseSites: readonly {
    readonly premise: FixedLoopFacts;
    readonly block: string;
  }[];
}

/** Separate results for this one joint closure; no provisional fact enters another query's cache. */
export interface ResultBackingWrites {
  /** Generated pointer writes, scoped to the particular body and pointer they advance or restore. */
  readonly updates: ReadonlyMap<
    MachineBlock["instructions"][number],
    {
      readonly bodyId: string;
      readonly home: number;
    }
  >;
  /** Actual result stores whose caller and recipe evidence still need joint writer closure. */
  readonly envelopes: readonly TypedStoreEnvelope[];
  /** Incoming result slots, including wrappers which only forward their destination. */
  readonly bodies: ReadonlyMap<string, ResultBodyBacking>;
}

/** Compare plain invocation descriptors without inferring invocation from an emitted name. */
function sameContext(left: ResultCallEndpoint["context"], right: ResultCallEndpoint["context"]) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Body sharing must retain the exact original source/context association. */
function represents(body: MachineFunction, endpoint: ResultCallEndpoint): boolean {
  return (
    (body.id === endpoint.bodyId &&
      body.sourceFunction === endpoint.function &&
      sameContext(body.executionContext ?? { domain: "main", irq: 0, nmi: 0 }, endpoint.context)) ||
    body.observerBodies?.some(
      (origin) =>
        origin.sourceFunction === endpoint.function &&
        sameContext(origin.executionContext, endpoint.context),
    ) === true
  );
}

/** Protect the complete physical caller setup, including its call and control transfer. */
function codeRange(block: MachineBlock): LoopWriteRange | undefined {
  const end = block.terminator;
  const length =
    block.instructions.reduce((sum, i) => sum + i.cost.bytes, 0) +
    (end.kind === "return" ? 1 : "cost" in end ? end.cost.bytes : 0);
  return block.origin !== undefined &&
    Number.isSafeInteger(block.origin) &&
    block.origin >= 0 &&
    length > 0 &&
    block.origin + length <= 65536
    ? { start: block.origin, length }
    : undefined;
}

/**
 * Resolve only retained symbolic destinations. No pointer setup is interpreted to reconstruct
 * source ownership; the existing setup matcher only checks the recipe lowering actually chose.
 */
export function resultBackingWrites(
  program: MachineProgram,
  charge: (amount: number) => boolean,
  mapping?: number,
): ResultBackingWrites {
  const empty: ResultBackingWrites = { envelopes: [], bodies: new Map(), updates: new Map() };
  const source = program.cycleSource;
  const certificate = program.cycleStorage;
  if (
    !source ||
    !certificate ||
    !validResultBackingCertificate(certificate, source) ||
    certificate.inventoryHash !== program.storageInventoryHash ||
    certificate.profileId !== program.storageProfileId
  )
    return empty;
  const relations = certificate.resultBackings;
  if (!relations || !charge(relations.length)) return empty;
  const requests = program.certifiedStorage ?? [];
  const homes = new Map(certificate.homes.map((home) => [home.requestId, home]));
  if (homes.size !== requests.length || homes.size !== certificate.homes.length) return empty;
  const functions = [program.startup, ...program.functions];
  const resolved = new Map<string, ResultBodyBacking>();
  const failed = new Set<string>();
  const visiting = new Set<string>();
  const visibility = new Map<MachineFunction, boolean>();
  /** Reuse one input check for each actual caller/callee in this mapping and work budget. */
  const inputsVisible = (fn: MachineFunction): boolean => {
    let visible = visibility.get(fn);
    if (visible === undefined) {
      visible = proofInputsVisible(fn, requests, homes, charge, mapping);
      visibility.set(fn, visible);
    }
    return visible;
  };

  /** A finite source function word is not an opaque external call route. */
  const admittedAddress = (instruction: MachineBlock["instructions"][number]): boolean => {
    const operand = instruction.operand;
    if (operand?.kind !== "label" || operand.addressByte === undefined || !instruction.source)
      return false;
    const bodies = [...source.semantic.functions, ...source.semantic.globals];
    if (
      instruction.opcode === "cmp" &&
      bodies.some((fn) =>
        fn.blocks.some((block) =>
          block.operations.some(
            (operation) =>
              operation.kind === "indirect-call" &&
              operation.span === instruction.source &&
              source.indirectTargets
                ?.get(operation)
                ?.some((target) => bindingLabel("fn", target) === operand.label),
          ),
        ),
      )
    )
      return true;
    // Function addresses emit at their consumer (for example a declaration or
    // merge), not necessarily at the address expression's own span. The closed
    // target sets enumerate the executed arms; this predicate only admits the
    // original typed address materialization, never another control transfer.
    return (
      bodies.some((fn) =>
        fn.blocks.some((block) =>
          block.operations.some(
            (operation) =>
              "type" in operation &&
              operation.type.kind === "function" &&
              operation.span === instruction.source,
          ),
        ),
      ) &&
      bodies.some((fn) =>
        fn.blocks.some((block) =>
          block.operations.some(
            (operation) =>
              operation.kind === "function-address" &&
              bindingLabel("fn", operation.function) === operand.label,
          ),
        ),
      ) &&
      relevantIndirectTarget(operand.label)
    );
  };
  const relevantIndirectTarget = (label: string): boolean =>
    [...(source.indirectTargets?.values() ?? [])].some((targets) =>
      targets.some((target) => bindingLabel("fn", target) === label),
    );

  const resolve = (body: MachineFunction): ResultBodyBacking | undefined => {
    const cached = resolved.get(body.id);
    if (cached) return cached;
    if (failed.has(body.id) || visiting.has(body.id) || !charge(1)) return undefined;
    visiting.add(body.id);
    const reject = () => {
      visiting.delete(body.id);
      failed.add(body.id);
      return undefined;
    };
    if (
      !body.sourceFunction ||
      (body.executionContext?.domain ?? "main") !== "main" ||
      body.executionContext?.activationRoot !== undefined ||
      body.observerBodies?.some((origin) => origin.executionContext.domain !== "main") ||
      !inputsVisible(body)
    )
      return reject();
    const relevant = relations.filter((relation) => represents(body, relation.callee));
    if (relevant.length === 0) return reject();
    const slotIds = new Set(relevant.map((relation) => relation.pointerRequestId));
    if (slotIds.size !== 1) return reject();
    const slot = homes.get(relevant[0]!.pointerRequestId);
    if (
      !slot ||
      slot.bytes !== 2 ||
      !loopRamVisible(slot.address, mapping) ||
      !loopRamVisible(slot.address + 1, mapping)
    )
      return reject();
    const sites = directCallSites(
      functions,
      body,
      (caller, block) =>
        block.resultCalls?.some(
          (call) => relevant.includes(call.relation) && represents(caller, call.relation.caller),
        ) === true,
      admittedAddress,
    );
    if (!sites) return reject();
    const covered = new Set<CallResultBacking>();
    const ranges: LoopWriteRange[] = [];
    const setup: LoopWriteRange[] = [];
    const premiseSites: ResultBodyBacking["premiseSites"][number][] = [];
    for (const site of sites) {
      if (!charge(1 + site.index + requests.length + relations.length)) return reject();
      const instruction = site.block.instructions[site.index];
      const end = site.block.terminator;
      const target =
        instruction === undefined
          ? end.kind === "jump" || end.kind === "fallthrough"
            ? end.target
            : undefined
          : plainEntryLabel(instruction);
      if (target !== body.id && target !== body.blocks[0]?.label) return reject();
      const calls = (instruction?.resultCalls ?? site.block.resultCalls)?.filter(
        (call) => relevant.includes(call.relation) && represents(site.caller, call.relation.caller),
      );
      if (!calls?.length || !inputsVisible(site.caller)) return reject();
      const code = codeRange(site.block);
      if (!code) return reject();
      for (const call of calls) {
        const relation = call.relation;
        if (
          !validResultCall(call, certificate.homes) ||
          covered.has(relation) ||
          !storeFormationMatches(site.block.instructions, site.index - 1, call.setup, charge)
        )
          return reject();
        const sourceBlock =
          source.semantic.functions
            .find((fn) => fn.id === relation.call.owner)
            ?.blocks.find((block) => block.id === relation.call.position.block) ??
          source.semantic.globals
            .find((fn) => fn.id === relation.call.owner)
            ?.blocks.find((block) => block.id === relation.call.position.block);
        const labels = (site.caller.cycleBlocks ?? site.caller.observerBlocks)?.find(
          ([block]) => block === sourceBlock,
        )?.[1];
        if (!sourceBlock || !(labels ?? [sourceBlock.id]).includes(site.block.label))
          return reject();
        if (relation.call.operation.kind === "indirect-call") {
          const targets = source.indirectTargets?.get(relation.call.operation);
          const arms = site.caller.blocks.flatMap((block) => {
            const calls = block.instructions.flatMap(
              (i) => i.resultCalls?.map((call) => ({ call, target: plainEntryLabel(i) })) ?? [],
            );
            const end = block.terminator;
            calls.push(
              ...(block.resultCalls?.map((call) => ({
                call,
                target: end.kind === "jump" || end.kind === "fallthrough" ? end.target : undefined,
              })) ?? []),
            );
            return calls
              .filter(
                ({ call: candidate, target }) =>
                  candidate.relation.call.operation === relation.call.operation &&
                  candidate.relation.occurrence === relation.occurrence &&
                  represents(site.caller, candidate.relation.caller) &&
                  relations.includes(candidate.relation) &&
                  target === candidate.relation.callee.bodyId,
              )
              .map(({ call }) => call);
          });
          if (
            !targets?.length ||
            arms.length !== targets.length ||
            targets.some(
              (target) =>
                arms.filter((arm) => arm.relation.callee.function === target).length !== 1,
            )
          )
            return reject();
        }
        covered.add(relation);
        setup.push(code);
        const destination = relation.destination;
        if (destination.kind === "caller") {
          const forwarded = resolve(site.caller);
          const incoming = homes.get(destination.callerPointerRequestId);
          if (
            !forwarded ||
            incoming?.address !== forwarded.home ||
            forwarded.length !== relation.bytes
          )
            return reject();
          ranges.push(
            ...[forwarded.range, ...(forwarded.range.alternatives ?? [])].map(
              ({ start, length }) => ({ start, length }),
            ),
          );
          setup.push(...forwarded.setupCode);
          premiseSites.push(...forwarded.premiseSites);
        } else if (destination.kind === "temporary") {
          const home = homes.get(destination.requestId);
          if (!home || home.bytes !== relation.bytes) return reject();
          ranges.push({ start: home.address, length: relation.bytes });
        } else {
          const offsets = destination.offsets;
          if (!offsets) return reject();
          const global = source.semantic.globals.find(
            (global) => global.id === destination.place.root,
          );
          const label = global === undefined ? undefined : bindingLabel("global", global.id);
          const data = program.data.find((data) => data.id === label);
          const address = program.cycleData?.find(([id]) => id === label)?.[1];
          const locals = requests.filter(
            (request) =>
              request.binding === destination.place.root &&
              request.owner === relation.caller.function &&
              (request.domain ?? "main") === relation.caller.context.domain &&
              request.activationRoot === relation.caller.context.activationRoot &&
              request.storageClass === "local",
          );
          const local = locals.length === 1 ? homes.get(locals[0]!.id) : undefined;
          const base = data?.bytes.length === destination.rootBytes ? address : local?.address;
          const bytes = data?.bytes.length ?? local?.bytes;
          if (
            base === undefined ||
            bytes !== destination.rootBytes ||
            offsets.maximum + relation.bytes > bytes
          )
            return reject();
          ranges.push({
            start: base + offsets.minimum,
            length: offsets.maximum - offsets.minimum + relation.bytes,
          });
          premiseSites.push(
            ...offsets.premises.map((premise) => ({ premise, block: site.block.label })),
          );
        }
      }
    }
    if (covered.size !== relevant.length || !ranges.length) return reject();
    const own = requests.filter(
      (request) =>
        request.owner === body.sourceFunction &&
        (request.domain ?? "main") === "main" &&
        request.activationRoot === undefined,
    );
    if (
      ranges.some(
        (range) =>
          !Number.isSafeInteger(range.start) ||
          !Number.isSafeInteger(range.length) ||
          range.start < 2 ||
          range.length <= 0 ||
          range.start + range.length > 65536 ||
          own.some((request) => {
            const home = homes.get(request.id);
            return (
              !home ||
              (range.start < home.address + home.bytes && range.start + range.length > home.address)
            );
          }),
      )
    )
      return reject();
    const result: ResultBodyBacking = {
      home: slot.address,
      length: relevant[0]!.bytes,
      range: { ...ranges[0]!, alternatives: ranges.slice(1) },
      setupCode: setup,
      premiseSites,
    };
    visiting.delete(body.id);
    resolved.set(body.id, result);
    return result;
  };
  for (const fn of program.functions) resolve(fn);
  const envelopes: TypedStoreEnvelope[] = [];
  const updates = new Map<
    MachineBlock["instructions"][number],
    {
      readonly bodyId: string;
      readonly home: number;
    }
  >();
  for (const fn of program.functions) {
    const backing = resolved.get(fn.id);
    if (!backing) continue;
    const owner = source.semantic.functions.find((owner) => owner.id === fn.sourceFunction);
    if (!owner) continue;
    for (const block of fn.blocks)
      for (const [index, instruction] of block.instructions.entries()) {
        if (!charge(1)) return empty;
        const label = instruction.storeLabel;
        const proof = label?.result;
        if (
          !proof ||
          !validResultStoreProof(proof, label.byte, label.formation, certificate.homes) ||
          proof.program !== source ||
          proof.owner !== owner.id ||
          homes.get(proof.pointerRequestId)?.address !== backing.home ||
          instruction.opcode !== "sta" ||
          instruction.mode !== "indirect-indexed-y" ||
          proof.start < 0 ||
          proof.end < proof.start ||
          proof.end >= backing.length
        )
          continue;
        const region = resultStoreRegion(proof, label.formation, certificate.homes);
        const allowed =
          region === undefined ? undefined : resultRegionUpdates(region, program, charge);
        if (
          !storeFormationMatches(block.instructions, index, label.formation, charge) ||
          (region !== undefined &&
            (allowed === null || !region.blocks.some((entry) => entry.label === block.label)))
        )
          continue;
        const sourceBlock = owner.blocks.find(
          (block) =>
            block.operations.some((operation) => operation === proof.operation) ||
            block.terminator === proof.operation,
        );
        const labels = (fn.cycleBlocks ?? fn.observerBlocks)?.find(
          ([block]) => block === sourceBlock,
        )?.[1];
        if (!sourceBlock || !(labels ?? [sourceBlock.id]).includes(block.label)) continue;
        for (const update of allowed ?? [])
          updates.set(update, { bodyId: fn.id, home: backing.home });
        const ranges = [backing.range, ...(backing.range.alternatives ?? [])].map((range) => ({
          start: range.start + proof.start,
          length: range.length - backing.length + proof.end - proof.start + 1,
        }));
        envelopes.push({
          block,
          instruction,
          range: { ...ranges[0]!, alternatives: ranges.slice(1) },
          premises: [
            ...new Set([...proof.premises, ...backing.premiseSites.map(({ premise }) => premise)]),
          ],
          premiseSites: backing.premiseSites,
        });
      }
  }
  return { envelopes, bodies: resolved, updates };
}
