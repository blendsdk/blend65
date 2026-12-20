import {
  createImmutableArray,
  createImmutableMap,
  createImmutableRecord,
  createImmutableSet,
} from "../internal/sealed-data.js";
import type { ProjectDiagnostic } from "../project/types.js";
import type { InterruptContextAnalysis, InterruptLinkBinding } from "./interrupt-context-facts.js";
import { interruptExecutionContexts } from "./interrupt-contexts.js";
import { interruptVariantBindings } from "./interrupt-context-walk.js";
import type { WholeProgram } from "./whole-program.js";

/** Completed source facts; publication preserves the discovered objects and their aliases. */
interface InterruptContextPublication {
  /** Conservative stock-arrival union discovered independently of source-body invocation. */
  readonly stockFirmware?: InterruptContextAnalysis["stockFirmware"];
  /** Source/helper execution descriptors in discovery order. */
  readonly contexts: InterruptContextAnalysis["contexts"];
  /** Correlated physical-word capture choices. */
  readonly bindings: InterruptContextAnalysis["bindings"];
  /** Actually reached source operation and terminator indexes. */
  readonly reached: InterruptContextAnalysis["reached"];
  /** Terminal failures prohibit publishing discovered bindings and reached points. */
  readonly diagnostics: InterruptContextAnalysis["diagnostics"];
  /** Closed code policies, when an exclusive device route required them. */
  readonly code: Required<
    Pick<
      InterruptContextAnalysis,
      "contexts" | "reached" | "cia2Restores" | "cia2Calls" | "diagnostics"
    >
  > | null;
}

/**
 * Publish the source-execution context catalogue when no ordered NMI proof is needed.
 * @param program Source program whose ordinary execution contexts are already available.
 * @returns Immutable empty binding/reachability evidence with the original context catalogue.
 */
export function emptyInterruptContextAnalysis(program: WholeProgram): InterruptContextAnalysis {
  return createImmutableRecord({
    contexts: interruptExecutionContexts(program),
    bindings: createImmutableMap<string, InterruptLinkBinding>([]).value,
    reached: createImmutableMap<string, ReadonlyMap<string, ReadonlySet<number>>>([]).value,
    diagnostics: createImmutableArray<ProjectDiagnostic>([]).value,
    // Both stock routes are possible at the modeled BASIC entry. With no
    // typed vector routes, later masking cannot remove that earlier interval.
    stockFirmware: createImmutableRecord({ irq: true, nmi: true }).value,
  }).value;
}

/**
 * Publish completed source proof containers without replaying analysis or copying borrowed facts.
 * @param facts Completed discovery state; failures suppress binding and reachability publication.
 * @param program Original source program needed to select variant-specific predecessor bindings.
 * @returns The same immutable proof projection consumed by source and machine owners.
 */
export function publishInterruptContextAnalysis(
  { contexts, bindings, reached, diagnostics, code, stockFirmware }: InterruptContextPublication,
  program: WholeProgram,
): InterruptContextAnalysis {
  return createImmutableRecord({
    contexts:
      code?.contexts ??
      createImmutableMap(
        [...contexts].map(([key, entries]) => [key, createImmutableArray(entries).value] as const),
      ).value,
    bindings:
      diagnostics.length === 0
        ? code === null
          ? createImmutableMap(bindings).value
          : interruptVariantBindings(bindings, code.contexts, program)
        : createImmutableMap<string, InterruptLinkBinding>([]).value,
    reached:
      diagnostics.length === 0
        ? (code?.reached ??
          createImmutableMap(
            [...reached].map(
              ([key, blocks]) =>
                [
                  key,
                  createImmutableMap(
                    [...blocks].map(
                      ([block, indexes]) => [block, createImmutableSet(indexes).value] as const,
                    ),
                  ).value,
                ] as const,
            ),
          ).value)
        : createImmutableMap<string, ReadonlyMap<string, ReadonlySet<number>>>([]).value,
    diagnostics: createImmutableArray(diagnostics).value,
    ...(diagnostics.length > 0 || stockFirmware === undefined
      ? {}
      : { stockFirmware: createImmutableRecord(stockFirmware).value }),
    ...(code === null || diagnostics.length > 0
      ? {}
      : { cia2Restores: code.cia2Restores, cia2Calls: code.cia2Calls }),
  }).value;
}
