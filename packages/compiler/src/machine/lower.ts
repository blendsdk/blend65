import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { cycleRegionCatalogue } from "../semantic/cycle-regions.js";
import { deriveFixedLoopFacts } from "../semantic/fixed-loop-facts.js";
import type { ProjectDiagnostic } from "../project/types.js";
import {
  interruptDepthAt,
  interruptExecutionContexts,
  interruptRouteDepths,
  irqPredecessorSlot,
} from "../semantic/interrupt-contexts.js";
import type { InterruptExecutionContext } from "../semantic/interrupt-contexts.js";
import {
  interruptEntrySelection,
  interruptExecutedBlocks,
  interruptRetainedBlocks,
  interruptMaterializations,
  interruptCodeContexts,
  interruptExecutionKey,
} from "../semantic/interrupt-context-facts.js";
import { validFixedLoopFacts } from "../semantic/aggregate-place-proof.js";
import type {
  SemanticFunction,
  SemanticOperation,
  SemanticTerminator,
} from "../semantic/operations.js";
import type {
  HelperCallDemand,
  StorageRequest,
  SelectedHelperUse,
} from "../storage/storage-types.js";
import type { EarlyWriteObligation } from "../storage/early-write-occupancy.js";
import type { DestinationMoves } from "./copy-forward-destinations.js";
import { helperLiveRequestQuery } from "../storage/interference.js";
import { storageInventoryHash } from "../storage/closure.js";
import { foldShiftHome } from "./optimization-shift-home.js";
import { selectBorrowedFillFunctions } from "./borrowed-fill-loop.js";
import { actorEnemyCapture, actorPublicationShape } from "./actor-publication-shape.js";
import { lowerActorPublication, publishWithDirectReads } from "./lower-actor-publication.js";
import {
  byteUnitContinuationsClose,
  memoryUnitUpdates,
  selectByteUnitUpdates,
} from "./byte-unit-updates.js";
import { selectFrameSampleDelivery } from "./frame-sample-delivery.js";
import { callFirstComparisons } from "./call-first-comparisons.js";
import { heldValueForms } from "./held-value-forms.js";
import { guardSupportOnFreshFire } from "./guarded-support.js";
import { specializePrivateByteArguments } from "./private-byte-arguments.js";
import { selectPrivateFloorCarry } from "./private-floor-carry.js";
import { selectPrivateFrameWin } from "./private-frame-win.js";
import {
  narrowResidentAccess,
  narrowResidentAccesses,
  residentLabels,
} from "./zero-page-residents.js";
import { compactFramePrefix } from "./frame-prefix.js";
import { holdFrameRegisters } from "./frame-registers.js";
import { tightenBodies } from "./block-tightening.js";
import { provedPositionLabels } from "./register-carries.js";
import { continuationsIgnoreState } from "./byte-update-continuations.js";
import { inputGuardShape } from "./input-guard-shape.js";
import { lowerInputGuardDelivery, supportTrueLabel } from "./lower-input-guard-delivery.js";
import { retainFixedHighAddress } from "./fixed-address-retention.js";
import { hasHandlerSideIrqInstall } from "../storage/inventory.js";
import { logicalStorageForLowering, projectMachineStorage } from "../storage/selection.js";
import {
  createC64Startup,
  c64StartupStateObjects,
  type C64StartupInitializer,
} from "../layout/startup.js";
import { isPalKernalPrg } from "../target/profile.js";
import { c64InterruptEntryLabel, createC64InterruptEntry, RAW_HANDLER_ENTRY } from "./lower-c64.js";
import { createC64ReferenceInterruptEntry } from "./lower-c64-interrupt.js";
import {
  domainMachineFunction,
  contextFunctionLabel,
  domainRequestId,
  domainStorageRequest,
  provisionalLoweringStorage,
} from "./interrupt-specialize.js";
import type {
  MachineDataObject,
  MachineFunction,
  MachineLoweringInput,
  MachineLoweringResult,
  MachineProgram,
  ZeroPageResident,
} from "./machine-types.js";
import { applyOptimizationRules, validateRuleObligations } from "./optimization-rules.js";
import { transformCachedStoreRegions } from "./result-store-proofs.js";
import { continueIntoRestoration } from "./sole-continuation.js";
import { pendingArgumentReads } from "./optimization-argument-delivery.js";
import {
  loweringFailure,
  isLoweringFailure,
  bindingLabel,
  validateMachineSourceFacts,
} from "./lower-state.js";
import { lowerFunction } from "./lower-function.js";
import { selectBooleanCallFlags } from "./lower-call.js";
import { bindFixedLoopContext } from "./fixed-loop-selection.js";
import { validByteComplementFacts } from "./byte-value-availability.js";
import { lowerData, lowerConstantInitializer } from "./lower-data.js";
import { combineDrawingLoops, reuseHeldDrawingTile } from "./lower-ordered-screen-fill.js";
import { createLoweringProducer } from "./lowering-provenance.js";
import {
  hasDisplayIndependentStartup,
  hasOnlyPalRasterWait,
  omitUnreachableRestore,
} from "./lower-startup.js";
import { createC64NmiEntries } from "./nmi-entry.js";
import type { PendingC64NmiEntry } from "./nmi-entry.js";
export * from "./lower-state.js";

/** Only this private pair can attest results from the compiler's real lowering implementation. */
const loweringProducer = createLoweringProducer(lowerMachineProgramBody);

/**
 * Lower one closed semantic program directly to documented NMOS machine operations.
 * @param input Closed program, logical declarations or actual SFA placement, and exact target facts.
 * @returns Structured machine program plus its finite late-storage binder.
 */
export const lowerMachineProgram = loweringProducer.produce;

/**
 * Verify the real lowerer's unchanged symbolic program, binder and selected inventory.
 * @param program Actual symbolic root returned by this lowering producer.
 * @param binder Its exact selected helper/startup/site demands.
 * @param inventory Complete selected inventory used by final closure.
 * @param target Original target facts, before source zero-page reservation.
 * @returns Whether the same producer inputs, contents and permitted profile derivation remain.
 */
export const validLoweringProvenance = loweringProducer.matches;

/** Build the direct symbolic result before the private producer attaches its immutable receipt. */
function lowerMachineProgramBody(input: MachineLoweringInput): MachineLoweringResult {
  const requests: StorageRequest[] = [];
  const generatedData = new Map<string, MachineDataObject>();
  const helperUses: SelectedHelperUse[] = [];
  const warnings: ProjectDiagnostic[] = [];
  const instructionSites = new Set<SemanticOperation | SemanticTerminator>();
  try {
    const initialInventory = logicalStorageForLowering(input);
    if (initialInventory === null)
      throw loweringFailure("Missing or inconsistent logical storage declarations", null);
    validateMachineSourceFacts(input);
    for (const [fn, facts] of input.sourceFacts?.functions ?? []) {
      if (facts.loops.some((loop) => !validFixedLoopFacts(loop)))
        throw loweringFailure(
          "Flat-eight facts do not match the checked source template",
          fn.source,
        );
      if (
        facts.complements !== undefined &&
        !validByteComplementFacts(facts.complements, facts, input.profile.id)
      )
        throw loweringFailure(
          "Byte complement facts do not match the checked source function",
          fn.source,
        );
    }
    const functionsByKey = new Map(
      input.program.semantic.functions.map((fn) => [bindingIdentityKey(fn.id), fn] as const),
    );
    const executedContexts = interruptExecutionContexts(input.program);
    const retained = interruptMaterializations(input.program);
    const contexts = interruptCodeContexts(executedContexts, retained.contexts);
    const hasNmiRoutes = input.program.interruptRoutes?.some(({ sink }) => sink.domain === "nmi");
    const sharedProof = hasNmiRoutes ? input.program.interruptContextAnalysis : undefined;
    if (hasNmiRoutes && (sharedProof === undefined || sharedProof.diagnostics.length > 0))
      throw loweringFailure("Interrupt wrappers require complete installation-link proof", null);
    const rootAware = hasNmiRoutes || hasHandlerSideIrqInstall(input.program, contexts);
    const rawDependencies = retained.raw;
    const loweringInput = Object.freeze({
      ...input,
      retainedInterrupts: retained,
      ...provisionalLoweringStorage(input),
      elidedLocalBindings: initialInventory.elidedLocalBindings ?? new Set<string>(),
      zeroExtensionValues: initialInventory.zeroExtensionValues ?? new Set<string>(),
      stackRetainedBindings: initialInventory.stackRetainedBindings ?? new Set<string>(),
      stackRetainedLocalKeys: initialInventory.stackRetainedLocalKeys ?? new Set<string>(),
      stackConsumedValues: initialInventory.stackConsumedValues ?? new Set<string>(),
    });
    const routeDepths = interruptRouteDepths(input.program, contexts);
    const routeSlots = new Map<SemanticOperation, Set<string>>();
    if (rootAware && sharedProof === undefined) {
      for (const route of input.program.interruptRoutes ?? []) {
        if (route.sink.domain !== "irq") continue;
        const owner = input.program.semantic.functions.find((fn) =>
          fn.blocks.some((block) => block.operations.includes(route.installation)),
        );
        const entries =
          owner === undefined
            ? input.program.semantic.globals.flatMap((global) => {
                if (!global.blocks.some((block) => block.operations.includes(route.installation)))
                  return [];
                const depth = input.program.interruptOwnership?.initializerEntryDepths.get(
                  bindingIdentityKey(global.id),
                );
                return [{ domain: "main" as const, irq: depth?.irq ?? 0, nmi: depth?.nmi ?? 0 }];
              })
            : (contexts.get(bindingIdentityKey(owner.id)) ?? []);
        const slots = routeSlots.get(route.installation) ?? new Set<string>();
        for (const entry of entries) {
          slots.add(irqPredecessorSlot(interruptDepthAt(entry, route.installation, input.program)));
        }
        routeSlots.set(route.installation, slots);
      }
    }
    const machineFunctions: MachineFunction[] = [];
    const booleanOwners = new Map<string, SemanticFunction>();
    const pendingNmiEntries: PendingC64NmiEntry[] = [];
    const rawHandlerBodies = new Map<string, MachineFunction>();
    for (const functionId of input.program.reachableFunctions) {
      const semantic = functionsByKey.get(bindingIdentityKey(functionId));
      if (semantic === undefined) {
        throw loweringFailure("Reachable semantic function is absent", functionId.span);
      }
      const id = bindingLabel("fn", semantic.id);
      const key = bindingIdentityKey(semantic.id);
      const executed: readonly InterruptExecutionContext[] =
        executedContexts.get(key) ??
        (sharedProof === undefined
          ? [Object.freeze({ domain: "main" as const, irq: 0, nmi: 0 })]
          : []);
      // Raw emission is a retained dependency, not a fabricated invocation.
      // It owns the ordinary source identity and ABI homes. An observed
      // mainline context for that identity must keep its real link choices.
      const raw = rawDependencies.has(key);
      const retainedKeys = new Set(
        (retained.contexts.get(key) ?? []).map((context) => interruptExecutionKey(key, context)),
      );
      const variants = contexts.get(key) ?? executed;
      for (const context of variants) {
        const retainedBody = retainedKeys.has(interruptExecutionKey(key, context));
        const rawBody = raw && retainedBody && context.domain === "main";
        const blocks =
          sharedProof === undefined
            ? semantic.blocks
            : retainedBody
              ? interruptRetainedBlocks(semantic, input.program)
              : interruptExecutedBlocks(
                  semantic,
                  executed.filter((entry) =>
                    semantic.entryKind === "interrupt"
                      ? entry.activationRoot === context.activationRoot
                      : contextFunctionLabel(id, entry, contexts, input.program, rootAware) ===
                        contextFunctionLabel(id, context, contexts, input.program, rootAware),
                  ),
                  sharedProof,
                );
        if (blocks.length === 0) continue;
        const contextInput =
          rootAware && context.activationRoot !== undefined
            ? Object.freeze({
                ...loweringInput,
                retainedInterrupts: retained,
                ...provisionalLoweringStorage(input, context.activationRoot),
              })
            : loweringInput;
        const discovered: StorageRequest[] = [];
        const selectedHelpers: Omit<SelectedHelperUse, "domain" | "activationRoot">[] = [];
        const body = lowerFunction(
          id,
          semantic.id,
          blocks,
          contextInput,
          discovered,
          generatedData,
          selectedHelpers,
          warnings,
          bindingIdentityKey(semantic.id) === bindingIdentityKey(input.program.semantic.main),
          context,
          instructionSites,
        );
        const lowered = semantic.placement
          ? Object.freeze({ ...body, placement: semantic.placement })
          : body;
        requests.push(
          ...discovered.map((request) =>
            domainStorageRequest(
              request,
              context.domain,
              input.program,
              rootAware ? context.activationRoot : undefined,
            ),
          ),
        );
        helperUses.push(
          ...selectedHelpers.map((use) =>
            Object.freeze({
              ...use,
              domain: context.domain,
              id:
                rootAware && context.activationRoot !== undefined
                  ? `${use.id}.${context.domain}.root${Buffer.from(context.activationRoot).toString("hex")}.depth${context.localIrqDepth ?? 0}${context.localNmiDepth === undefined ? "" : `.${context.localNmiDepth}`}`
                  : `${use.id}.${context.domain}.depth${context.irq}.${context.nmi}`,
              ...(rootAware && context.activationRoot !== undefined
                ? { activationRoot: context.activationRoot }
                : {}),
              requestIds: Object.freeze(
                use.requestIds.map((requestId) =>
                  domainRequestId(
                    requestId,
                    context.domain,
                    input.program,
                    rootAware ? context.activationRoot : undefined,
                  ),
                ),
              ),
            }),
          ),
        );
        if (semantic.entryKind === "interrupt") {
          const rawId = bindingLabel("fn", semantic.id);
          if ((sharedProof === undefined || rawBody) && !rawHandlerBodies.has(rawId)) {
            rawHandlerBodies.set(
              rawId,
              domainMachineFunction(lowered, context, contexts, input.program, rootAware),
            );
          }
          for (const route of input.program.interruptRoutes ?? []) {
            if (bindingIdentityKey(route.handler) !== bindingIdentityKey(semantic.id)) continue;
            if (route.sink.domain !== context.domain) continue;
            const depth = context[route.sink.domain] - 1;
            if (depth < 0) continue;
            if (sharedProof !== undefined) {
              const slot = context.entrySlot;
              if (slot === undefined)
                throw loweringFailure(
                  "Selected interrupt entry has no captured word",
                  semantic.id.span,
                );
              const selection = interruptEntrySelection(route, slot, input.program);
              const retainedEntry = retained.links
                .get(slot)
                ?.entries.some(
                  (entry) =>
                    entry.id === selection.id &&
                    interruptExecutionKey(key, entry.context) ===
                      interruptExecutionKey(key, context),
                );
              if (selection.id !== context.activationRoot && !retainedEntry) continue;
              if (
                !sharedProof.bindings
                  .get(slot)
                  ?.captures.some(({ entryIdentity }) => entryIdentity === selection.id) &&
                !retainedEntry
              )
                throw loweringFailure(
                  "Selected interrupt entry has no proved capture",
                  semantic.id.span,
                );
              const entryId = c64InterruptEntryLabel(
                semantic.id,
                route.variant,
                depth,
                selection.tail,
                true,
              );
              if (
                machineFunctions.some(({ id }) => id === entryId) ||
                pendingNmiEntries.some(({ id }) => id === entryId)
              )
                continue;
              const body = domainMachineFunction(
                lowered,
                context,
                contexts,
                input.program,
                rootAware,
              );
              const linkRequestId = selection.tail ?? slot;
              if (route.sink.domain === "nmi") {
                pendingNmiEntries.push({
                  body,
                  id: entryId,
                  variant: route.variant,
                  linkRequestId,
                  handler: semantic.id,
                  contexts: executed.filter(
                    (entry) => entry.activationRoot === context.activationRoot,
                  ),
                });
              } else {
                machineFunctions.push(
                  createC64InterruptEntry(
                    body,
                    entryId,
                    route.variant,
                    route.variant.staticLinkBytes === 0 ? null : linkRequestId,
                    input.profile,
                  ),
                );
              }
              continue;
            }
            const slot =
              route.sink.domain === "irq" &&
              rootAware &&
              context.entrySlot !== undefined &&
              context.entrySlot !== `interrupt-link:irq:${depth}`
                ? context.entrySlot
                : undefined;
            if (slot === undefined && !routeDepths.get(route.installation)?.includes(depth))
              continue;
            if (slot !== undefined && !routeSlots.get(route.installation)?.has(slot)) continue;
            const entryId = c64InterruptEntryLabel(semantic.id, route.variant, depth, slot);
            if (machineFunctions.some(({ id }) => id === entryId)) continue;
            machineFunctions.push(
              createC64InterruptEntry(
                domainMachineFunction(lowered, context, contexts, input.program, rootAware),
                entryId,
                route.variant,
                route.variant.staticLinkBytes === 0
                  ? null
                  : (slot ?? `interrupt-link:${route.sink.domain}:${depth}`),
                input.profile,
              ),
            );
          }
        } else {
          const selected = bindFixedLoopContext(
            domainMachineFunction(lowered, context, contexts, input.program, rootAware),
            lowered.id,
            (requestId) =>
              domainRequestId(
                requestId,
                context.domain,
                input.program,
                rootAware ? context.activationRoot : undefined,
              ),
          );
          if (machineFunctions.some((fn) => fn.id === selected.id)) continue;
          if (context.domain === "main") booleanOwners.set(selected.id, semantic);
          machineFunctions.push(
            semantic.placement
              ? Object.freeze({ ...selected, placement: semantic.placement })
              : selected,
          );
        }
      }
    }

    // Captured selections outlive the question of whether an IRQ could enter.
    // Observed identities already have their real body; only absent entries
    // receive the reference shell, without adding an execution context.
    for (const binding of sharedProof?.bindings.values() ?? []) {
      for (const { entry } of binding.captures) {
        const source = functionsByKey.get(bindingIdentityKey(entry.route.handler));
        if (source === undefined)
          throw loweringFailure("Selected interrupt source is absent", null);
        const entryId = c64InterruptEntryLabel(
          source.id,
          entry.route.variant,
          entry.context[entry.route.sink.domain] - 1,
          entry.tail,
          true,
        );
        if (
          machineFunctions.some((fn) => fn.id === entryId) ||
          pendingNmiEntries.some((fn) => fn.id === entryId)
        )
          continue;
        if (
          contexts
            .get(bindingIdentityKey(source.id))
            ?.some((context) => context.activationRoot === entry.id)
        )
          throw loweringFailure("Observed interrupt entry was not emitted", source.source);
        if (
          entry.route.sink.domain !== "irq" ||
          (entry.route.variant.terminal !== "jump-saved-vector" &&
            entry.route.variant.terminal !== "jump-firmware-tail")
        )
          throw loweringFailure("Reference-only entry lacks its proved CINV ABI", source.source);
        machineFunctions.push(
          createC64ReferenceInterruptEntry(
            source,
            entryId,
            entry.route.variant,
            binding.requestId,
            input.profile,
            input.sourceFacts?.nonLoopBundle !== undefined ||
              input.sourceFacts?.loopPolicy !== undefined,
          ),
        );
      }
    }

    const globalsByKey = new Map(
      input.program.semantic.globals.map(
        (global) => [bindingIdentityKey(global.id), global] as const,
      ),
    );
    const strictStartupIndependent = hasDisplayIndependentStartup(input.program);
    const startupPolicy =
      input.sourceFacts?.startupPolicy ??
      input.startupPolicy ??
      (strictStartupIndependent ? ("compact-unrolled" as const) : ("full" as const));
    const compactStartup = startupPolicy !== "full";
    if (
      compactStartup &&
      !(input.sourceFacts?.startupPolicy !== undefined && input.observerEvidence === true
        ? hasDisplayIndependentStartup(input.program, true)
        : strictStartupIndependent)
    )
      throw loweringFailure("Compact startup selection lacks its display-independence proof", null);
    const startupInitializers: C64StartupInitializer[] = [];
    const initializedResidents = residentLabels(
      input.sourceFacts?.narrowResidentInitializers === true &&
        input.sourceFacts.guardedSupport === true &&
        input.sourceFacts.omitDeadRestore === true &&
        !compactStartup
        ? input.sourceFacts.zeroPageResidents
        : undefined,
    );
    // Full display setup ends with A=0. The compact DDRA transaction retains
    // incoming upper direction bits, so its first initializer has no known A.
    let initializerAccumulator: number | null = compactStartup ? null : 0;
    for (const initializer of input.program.semantic.initializerOrder) {
      const global = globalsByKey.get(bindingIdentityKey(initializer));
      if (global === undefined || global.entry === null) {
        throw loweringFailure("Initializer root is absent", initializer.span);
      }
      const label = bindingLabel("init", initializer);
      const executions = contexts.get(bindingIdentityKey(initializer)) ?? [];
      const blocks =
        sharedProof === undefined
          ? global.blocks
          : interruptExecutedBlocks(global, executions, sharedProof);
      if (blocks.length === 0) continue;
      if (global.runtimeInitialBytes === null) {
        const entry = input.program.interruptOwnership?.initializerEntryDepths.get(
          bindingIdentityKey(initializer),
        );
        const context =
          executions[0] ??
          Object.freeze({
            domain: "main" as const,
            irq: entry?.irq ?? 0,
            nmi: entry?.nmi ?? 0,
          });
        const discovered: StorageRequest[] = [];
        const selectedHelpers: Omit<SelectedHelperUse, "domain" | "activationRoot">[] = [];
        const body = lowerFunction(
          label,
          initializer,
          blocks,
          loweringInput,
          discovered,
          generatedData,
          selectedHelpers,
          warnings,
          false,
          context,
          instructionSites,
        );
        // Startup calls execute in mainline too. Close late pointers and helper
        // scratch with the same domain facts as ordinary function lowering.
        requests.push(
          ...discovered.map((request) =>
            domainStorageRequest(request, context.domain, input.program),
          ),
        );
        helperUses.push(
          ...selectedHelpers.map((use) =>
            Object.freeze({
              ...use,
              domain: context.domain,
              id: `${use.id}.${context.domain}.depth${context.irq}.${context.nmi}`,
              requestIds: Object.freeze(
                use.requestIds.map((requestId) =>
                  domainRequestId(requestId, context.domain, input.program),
                ),
              ),
            }),
          ),
        );
        startupInitializers.push(Object.freeze({ kind: "call", label }));
        machineFunctions.push(domainMachineFunction(body, context, contexts, input.program));
        initializerAccumulator = null;
      } else {
        const lowered = lowerConstantInitializer(global, input, initializerAccumulator);
        startupInitializers.push(
          Object.freeze({
            kind: "inline",
            instructions:
              initializedResidents.size !== 4
                ? lowered.instructions
                : Object.freeze(
                    lowered.instructions.map((instruction) =>
                      instruction.opcode === "sta"
                        ? narrowResidentAccess(instruction, initializedResidents, input.profile.cpu)
                        : instruction,
                    ),
                  ),
          }),
        );
        initializerAccumulator = lowered.accumulator;
      }
    }

    const materializedHandlerLabels = new Set(
      machineFunctions.flatMap((fn) =>
        fn.blocks.flatMap((block) =>
          block.instructions.flatMap((instruction) =>
            instruction.operand?.kind === "label" ? [instruction.operand.label] : [],
          ),
        ),
      ),
    );
    for (const [id, body] of rawHandlerBodies) {
      // Shared proof already closes transitive raw references. Inspecting only
      // the bodies emitted before this loop would miss Q's address of raw R.
      if (sharedProof === undefined && !materializedHandlerLabels.has(id)) continue;
      machineFunctions.push(
        createC64InterruptEntry(body, id, RAW_HANDLER_ENTRY, null, input.profile),
      );
    }
    const nmiEntries = createC64NmiEntries(pendingNmiEntries, machineFunctions, input.profile);
    machineFunctions.push(...nmiEntries.functions);
    const publication = input.sourceFacts?.actorPublication;
    if (publication !== undefined && input.metadataOnly !== true) {
      const shape = actorPublicationShape(input.program, publication);
      const capture = shape === undefined ? undefined : actorEnemyCapture(shape, initialInventory);
      const index = machineFunctions.findIndex(
        ({ sourceFunction, executionContext }) =>
          sourceFunction === publication.id && executionContext?.domain === "main",
      );
      if (shape !== undefined && capture !== undefined && index >= 0) {
        const selected = lowerActorPublication(
          shape,
          machineFunctions[index]!,
          input.profile,
          capture.id,
        );
        if (selected !== undefined) machineFunctions[index] = selected;
      }
    }
    const selectedFunctions =
      input.sourceFacts?.nonLoopBundle === "closed"
        ? selectBooleanCallFlags(machineFunctions, booleanOwners, input.profile.cpu, requests)
        : machineFunctions;

    const mainFunction = functionsByKey.get(bindingIdentityKey(input.program.semantic.main));
    if (mainFunction === undefined) {
      throw loweringFailure("Main function is absent", input.program.semantic.main.span);
    }
    const mainLabel = bindingLabel("fn", mainFunction.id);
    const withoutRestore = omitUnreachableRestore(
      input,
      mainFunction,
      selectedFunctions,
      startupInitializers,
    );
    const mainWithoutRestore = withoutRestore?.[0];
    // Reordering the raster main is only proved together with the sprite publications. The trial can
    // leave a single main without its restoration as well, but it does not prove those.
    const startupFunctions =
      input.optimizationFacts !== undefined &&
      input.sourceFacts?.omitDeadRestore !== true &&
      isPalKernalPrg(input.profile) &&
      withoutRestore?.length === 1 &&
      mainWithoutRestore !== undefined &&
      mainWithoutRestore.placement === undefined &&
      hasOnlyPalRasterWait(input, mainFunction)
        ? [Object.freeze({ ...mainWithoutRestore, mayReorderRasterMain: true as const })]
        : (withoutRestore ?? selectedFunctions);
    const c64Startup = Object.freeze({
      initializerLabels: Object.freeze([]),
      initializers: Object.freeze(startupInitializers),
      mainLabel,
      displayIndependent: compactStartup,
      startupPolicy,
      ...(withoutRestore === null ? {} : { restoreRequired: false }),
      // The unoptimized build keeps every save. So does a program whose initializers run as
      // calls: a shorter entry would move code that startup itself executes.
      ...(withoutRestore !== null &&
      input.optimizationFacts !== undefined &&
      startupInitializers.every(({ kind }) => kind === "inline")
        ? { omitUnreadSaves: true }
        : {}),
    });
    const startup = createC64Startup({ ...c64Startup, profile: input.profile });
    if (startup.kind === "error") {
      throw loweringFailure(startup.reason, null);
    }
    const startupEntries = startup.entries ?? [];

    // Optimized candidates run the explicit rule list after function selection and
    // before storage projection. Direct none lowering passes no facts and stays inert.
    let optimizedFunctions: readonly MachineFunction[] = [...startupFunctions, ...startupEntries];
    let reliedOnSeparation = false;
    // Stores the cleanup moved beyond their home's sealed occupancy; storage
    // checks each record against the code it finally receives.
    let earlyWrites: readonly EarlyWriteObligation[] = [];
    let destinationMoves: DestinationMoves | undefined;
    if (input.optimizationFacts !== undefined) {
      const draft: MachineProgram = Object.freeze({
        ...(input.sourceFacts === undefined
          ? {}
          : {
              storageSelection: Object.freeze({
                originalInventory: initialInventory,
                sourceFacts: input.sourceFacts,
                omitted: Object.freeze([]),
                pendingObservers: true as const,
              }),
            }),
        functions: Object.freeze(startupFunctions),
        data: Object.freeze([]),
        startup: startup.startup,
        c64Startup,
        requiredStorage: requests,
        storageProfileId: input.profile.id,
        storageProfile: input.profile.storage,
      });
      const rules = applyOptimizationRules(input.optimizationFacts, draft, initialInventory);
      if (rules.kind === "failure") throw loweringFailure(rules.reason, rules.source);
      const validation = validateRuleObligations(rules);
      if (validation.kind === "error") throw loweringFailure(validation.reason, validation.source);
      // Only optimized builds may let the entry fall into the restoration;
      // `none` keeps its jump. Authentic store regions follow the same mark.
      const entry = rules.fallsIntoRestoration;
      optimizedFunctions = [
        ...rules.program.functions.map((fn) =>
          fn.id === entry
            ? transformCachedStoreRegions(fn, continueIntoRestoration(fn), continueIntoRestoration)
            : fn,
        ),
        ...startupEntries,
      ];
      reliedOnSeparation = rules.reliedOnSeparation === true;
      earlyWrites = rules.earlyWrites ?? [];
      destinationMoves = rules.destinationMoves;
    }
    // A byte `home = home << 1` becomes one memory read-modify-write in every
    // size layout, so the canonical reference and the candidate stay identical.
    // Observer-evidence lowering is the size mode contract; both the canonical
    // reference and every candidate carry it, so the fold changes neither side
    // relative to the other.
    if (input.observerEvidence === true && input.metadataOnly !== true)
      optimizedFunctions = foldShiftHome(input.profile.cpu, optimizedFunctions);
    if (input.optimizationFacts?.retainFixedHighAddress === true)
      optimizedFunctions = retainFixedHighAddress(
        optimizedFunctions,
        startup.startup,
        [...initialInventory.requests, ...requests],
        input.profile.cpu,
        bindingIdentityKey(input.program.semantic.main),
      );

    const guardSources = input.sourceFacts?.inputGuardFunctions;
    if (guardSources !== undefined)
      optimizedFunctions = optimizedFunctions.map((fn) => {
        const source = guardSources.find(({ id }) => id === fn.sourceFunction);
        if (
          source === undefined ||
          fn.id === mainLabel ||
          fn.observerBlocks === undefined ||
          fn.executionContext?.domain !== "main" ||
          fn.executionContext.activationRoot !== undefined
        )
          return fn;
        const shape = inputGuardShape(source);
        if (shape === undefined) return fn;
        const blocks = lowerInputGuardDelivery(shape, fn.blocks, input.profile.cpu);
        if (blocks === undefined) return fn;
        const observerBlocks = fn.observerBlocks.map(([block, labels]) =>
          block === shape.captureBlock
            ? ([block, Object.freeze([...labels, supportTrueLabel(shape)])] as const)
            : ([block, labels] as const),
        );
        return Object.freeze({ ...fn, blocks, observerBlocks: Object.freeze(observerBlocks) });
      });

    if (input.sourceFacts?.byteUnitUpdates === true) {
      const updates = selectByteUnitUpdates(input.program, optimizedFunctions, input.profile.cpu);
      if (
        byteUnitContinuationsClose(
          { functions: updates.functions, startup: startup.startup },
          updates.sites,
        )
      )
        optimizedFunctions = updates.functions;
    }

    if (input.sourceFacts?.frameDelivery !== undefined) {
      const delivery = selectFrameSampleDelivery(
        { functions: optimizedFunctions, startup: startup.startup },
        input.sourceFacts,
        initialInventory,
        input.profile,
      );
      if (delivery !== undefined) {
        optimizedFunctions = delivery.functions;
        if (input.sourceFacts.frameDelivery !== "sample") {
          const prefix = compactFramePrefix(
            { functions: optimizedFunctions, startup: startup.startup },
            delivery.frame,
            input.sourceFacts,
            input.profile.cpu,
            input.sourceFacts.frameDelivery === "compact-prefix",
          );
          if (
            prefix !== undefined &&
            continuationsIgnoreState({ functions: prefix.functions, startup: startup.startup }, [
              ...prefix.starts,
              delivery.continuation,
            ])
          ) {
            optimizedFunctions = prefix.functions;
            if (input.sourceFacts.frameDelivery === "register-state") {
              const held = holdFrameRegisters(
                { functions: optimizedFunctions, startup: startup.startup },
                input.sourceFacts,
                initialInventory,
                input.profile.cpu,
              );
              if (held !== undefined) {
                optimizedFunctions = held.functions;
                if (input.sourceFacts.tightBodies === true) {
                  const keep = provedPositionLabels(held.carries, [
                    ...held.starts,
                    ...[...prefix.starts, delivery.continuation].map(({ block, index }) => ({
                      label: block.label,
                      index,
                    })),
                  ]);
                  optimizedFunctions = tightenBodies(
                    { functions: optimizedFunctions, startup: startup.startup },
                    initialInventory,
                    input.profile.cpu,
                    keep,
                  );
                  if (input.sourceFacts.memoryUnitUpdates === true) {
                    optimizedFunctions = memoryUnitUpdates(
                      input.program,
                      optimizedFunctions,
                      input.profile.cpu,
                      keep,
                    ).functions;
                    if (input.sourceFacts.callFirstComparisons === true) {
                      optimizedFunctions = callFirstComparisons(
                        input.program,
                        { functions: optimizedFunctions, startup: startup.startup },
                        { requests: [...initialInventory.requests, ...requests] },
                        input.profile.cpu,
                      ).functions;
                      if (input.sourceFacts.actorPublicationReads === true)
                        optimizedFunctions =
                          publishWithDirectReads(
                            optimizedFunctions,
                            input.program,
                            input.sourceFacts.actorPublication,
                            initialInventory,
                            input.profile,
                          ) ?? optimizedFunctions;
                      if (input.sourceFacts.heldValueForms === true)
                        optimizedFunctions = heldValueForms(
                          { functions: optimizedFunctions, startup: startup.startup },
                          input.profile.cpu,
                        ).functions;
                    }
                  }
                }
              }
            }
          }
        }
      }
    }

    // The local rewrites matched absolute forms. The private call contract,
    // if selected, uses the resulting direct zero-page accesses instead.
    if (input.sourceFacts?.zeroPageResidents !== undefined) {
      const residents = residentLabels(input.sourceFacts.zeroPageResidents);
      optimizedFunctions = narrowResidentAccesses(optimizedFunctions, residents, input.profile.cpu);
      if (input.sourceFacts.privateByteArguments === true)
        optimizedFunctions =
          specializePrivateByteArguments(
            input.program,
            { functions: optimizedFunctions, startup: startup.startup },
            initialInventory,
            residents,
            input.profile.cpu,
          )?.functions ?? optimizedFunctions;
      if (
        input.sourceFacts.privateByteArguments === true &&
        input.sourceFacts.guardedSupport === true
      )
        optimizedFunctions =
          guardSupportOnFreshFire(
            input.program,
            { functions: optimizedFunctions, startup: startup.startup },
            input.sourceFacts.inputGuardFunctions ?? [],
            initialInventory,
            input.profile.cpu,
            input.sourceFacts.guardedColumnUpdates === true,
          )?.functions ?? optimizedFunctions;
    }

    if (input.sourceFacts?.reuseHeldDrawingTile === true)
      optimizedFunctions =
        reuseHeldDrawingTile(optimizedFunctions, input.sourceFacts.heldRawRows ?? []) ??
        optimizedFunctions;
    const floorCarry =
      input.sourceFacts?.privateFloorCarry === undefined
        ? undefined
        : selectPrivateFloorCarry(
            input.program,
            { functions: optimizedFunctions, startup: startup.startup },
            input.sourceFacts.privateFloorCarry,
            input.profile.cpu,
          );
    if (floorCarry !== undefined) optimizedFunctions = floorCarry.functions;
    const frameSource = input.sourceFacts?.privateFrameWinCarry;
    const frameWin =
      floorCarry === undefined ||
      frameSource === undefined ||
      input.sourceFacts?.comparisonTailReturns?.includes(frameSource) !== true
        ? undefined
        : selectPrivateFrameWin(
            input.program,
            { functions: optimizedFunctions, startup: startup.startup },
            frameSource,
            floorCarry,
            input.profile.cpu,
            input.sourceFacts.privateBooleanTransitions === true,
          );
    if (frameWin !== undefined) optimizedFunctions = frameWin.functions;
    if (input.sourceFacts?.drawingBiasFill === true)
      optimizedFunctions =
        combineDrawingLoops(
          optimizedFunctions,
          input.sourceFacts.heldRawRows ?? [],
          input.sourceFacts.orderedScreenFills ?? [],
          input.profile.cpu,
        ) ?? optimizedFunctions;

    if (input.borrowedFill !== undefined)
      optimizedFunctions = selectBorrowedFillFunctions(
        input.program,
        optimizedFunctions,
        startup.startup,
        [...initialInventory.requests, ...requests],
        input.profile.cpu,
        input.borrowedFill,
      );

    const uniqueRequests = new Map<string, StorageRequest>();
    for (const request of requests) {
      const existing = uniqueRequests.get(request.id);
      if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(request)) {
        throw loweringFailure(
          `Storage request '${request.id}' differs between fixed code variants`,
          request.source,
        );
      }
      uniqueRequests.set(request.id, request);
    }
    requests.length = 0;
    requests.push(...uniqueRequests.values());
    requests.sort((left, right) => Buffer.compare(Buffer.from(left.id), Buffer.from(right.id)));
    const storage = projectMachineStorage(
      input,
      initialInventory,
      optimizedFunctions,
      startup.startup,
      requests,
      floorCarry?.result,
      frameWin?.result,
      earlyWrites,
    );
    if (storage.kind === "error") throw loweringFailure(storage.reason, storage.source);
    requests.length = 0;
    requests.push(...storage.lateRequests);
    const certifiedStorage = storage.inventory.requests;
    const inventoryHash = storageInventoryHash(storage.inventory);
    const helperCallsById = new Map<string, HelperCallDemand>();
    if (helperUses.length > 0) {
      const helperLiveRequests = helperLiveRequestQuery(
        input.sourceFacts,
        certifiedStorage,
        rootAware,
      );
      for (const use of helperUses) {
        const call: HelperCallDemand = Object.freeze({
          id: use.id,
          caller: use.caller,
          source: use.source,
          helperRequestIds: use.requestIds,
          liveRequestIds: helperLiveRequests(use),
          stackBytes: 2,
        });
        const previous = helperCallsById.get(call.id);
        if (previous !== undefined && JSON.stringify(previous) !== JSON.stringify(call)) {
          throw loweringFailure(
            "Equivalent helper contexts disagree on storage demand",
            use.source,
          );
        }
        helperCallsById.set(call.id, call);
      }
    }
    const helperCalls = [...helperCallsById.values()];
    const pendingReads = pendingArgumentReads(
      storage.inventory,
      optimizedFunctions,
      input.profile.storage,
      input.observerEvidence === true,
      startup.startup,
      reliedOnSeparation,
    );
    // A contradictory proof must reach mandatory closure. A recipe can
    // decline ordinary lowering errors and publish another candidate.
    const binder = Object.freeze({
      ...(() => {
        const relations = [...optimizedFunctions, startup.startup].flatMap((fn) =>
          fn.blocks.flatMap((block) => [
            ...(block.resultCalls?.map((call) => call.relation) ?? []),
            ...block.instructions.flatMap(
              (instruction) => instruction.resultCalls?.map((call) => call.relation) ?? [],
            ),
          ]),
        );
        return relations.length === 0 ? {} : { resultBackings: Object.freeze(relations) };
      })(),
      ...(pendingReads === undefined ? {} : { pendingReads }),
      startupStack: startup.stackDemand,
      candidateRequestIds: Object.freeze(requests.map(({ id }) => id)),
      helperCalls: Object.freeze(helperCalls),
      nmiEntries: nmiEntries.stackDemands,
      instructionSites,
      discover: () => Object.freeze([...requests]),
    });
    // Every build of one source shares these regions; see cycleRegionCatalogue.
    const cycleRegions = cycleRegionCatalogue(input.program);
    return Object.freeze({
      kind: "complete",
      inventory: storage.inventory,
      ...(frameWin === undefined ? {} : { privateFrameWin: frameWin }),
      ...(destinationMoves === undefined ? {} : { destinationMoves }),
      program: Object.freeze({
        ...(storage.evidence === undefined ? {} : { storageSelection: storage.evidence }),
        functions: Object.freeze(optimizedFunctions),
        data: placeZeroPageResidents(
          lowerData(
            input.program,
            generatedData,
            optimizedFunctions,
            startup.startup,
            input.bindingNames,
            c64StartupStateObjects(c64Startup, startup.startup, input.profile.machine.ownership),
            input.observerEvidence === true && input.metadataOnly !== true,
          ),
          input.sourceFacts?.zeroPageResidents,
        ),
        startup: startup.startup,
        c64Startup,
        requiredStorage: Object.freeze([...requests]),
        cycleSource: input.program,
        cycleLoops: deriveFixedLoopFacts(input.program, undefined, "cycle-accounting"),
        ...(cycleRegions === null ? {} : { cycleRegions }),
        certifiedStorage,
        storageInventoryHash: inventoryHash,
        storageProfileId: input.profile.id,
        storageProfile: input.profile.storage,
      }),
      binder,
      diagnostics: Object.freeze(warnings),
    });
  } catch (error) {
    if (isLoweringFailure(error)) {
      return Object.freeze({
        kind: "error",
        reason: error.message,
        source: error.source,
        ...(error.code === undefined ? {} : { code: error.code }),
        ...(error.contributors === undefined ? {} : { contributors: error.contributors }),
        ...(error.help === undefined ? {} : { help: error.help }),
      });
    }
    throw error;
  }
}

/**
 * Give each zero-page resident's data object its fixed zero-page address.
 * Startup then borrows and captures that byte like any other zero-page data,
 * before the resident's initializer runs.
 */
function placeZeroPageResidents(
  data: readonly MachineDataObject[],
  residents: readonly ZeroPageResident[] | undefined,
): readonly MachineDataObject[] {
  if (residents === undefined) return data;
  const addresses = new Map(
    residents.map(({ global, address }) => [bindingLabel("global", global), address]),
  );
  return Object.freeze(
    data.map((object) => {
      const address = addresses.get(object.id);
      return address === undefined
        ? object
        : Object.freeze({
            ...object,
            zeropage: true,
            placement: Object.freeze({ at: address, align: 1, noCross: null, region: null }),
          });
    }),
  );
}
