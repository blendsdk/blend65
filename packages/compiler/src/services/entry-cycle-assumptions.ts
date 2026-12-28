import type { MachineProgram } from "../machine/machine-types.js";
import type { SourceSpan } from "../project/types.js";
import { cycleWriteAddress } from "./entry-write-address.js";
import { sourceVersions, storesTimeReliesOn } from "./entry-store-reliance.js";
import { functionName, globalName } from "./evidence-records.js";

/**
 * One source store whose cycle proof assumes private execution state and stock
 * interrupt-routing configuration are not overwritten. This includes generated
 * code, execution storage, the hardware stack, banking pins and interrupt vectors.
 * It does not preserve arbitrary stored values or general device state.
 */
export interface CycleWriteAssumption {
  /** Cost-entry discriminator; this entry contributes no clocks, bytes or resources. */
  readonly kind: "assumption";
  /** Stable source-site identity, shared by every emitted byte of this store. */
  readonly id: string;
  /** Source function or module value containing the store. */
  readonly owner: {
    /** Source declaration category used by the existing debug-owner table. */
    readonly kind: "function" | "symbol";
    /** Qualified identity resolving in the debug sidecar. */
    readonly id: string;
  };
  /** Exact source bytes of the assumed store. */
  readonly sourceSites: readonly {
    /** Project-relative source path. */
    readonly path: string;
    /** Inclusive first UTF-8 byte of the store expression or statement. */
    readonly startByte: number;
    /** Exclusive byte immediately after the source construct. */
    readonly endByte: number;
  }[];
  /** Other cost-entry identities; these primitive assumptions have no prerequisites. */
  readonly dependencyIds: readonly string[];
}

/** Distinct source sites stay distinct even when their emitted stores share a pointer home. */
function siteKey(span: SourceSpan): string {
  return `${span.sourceId}:${span.start}:${span.end}`;
}

/**
 * Publish only assumptions actually used by the final machine-address query.
 * Physical bounds take priority there, so a known dangerous address cannot be
 * relabelled as an assumption. Multiple emitted bytes/occurrences of one source
 * store share one entry; separate source stores never share an identity.
 *
 * A store into a known array is listed too when its index is not proved to stay
 * inside and a known time relies on a private byte it can reach, such as a loop
 * counter or the saved stack pointer. The time was worked out as if the store
 * stayed inside, so it is only true under this assumption. With only data in
 * reach, or with a proved index, nothing is listed.
 *
 * Every known cycle path uses the same whole-program execution-context closure.
 * Its dependencies therefore include all of these sites, even when a store is
 * outside the particular region being timed. The same published assumption
 * preserves the configuration bytes steering stock firmware interrupt routes.
 * @param program Actual selected placed program, not another candidate's source.
 * @returns Canonically ordered assumption entries with their source owners.
 */
export function cycleWriteAssumptions(program: MachineProgram): readonly CycleWriteAssumption[] {
  const source = program.cycleSource;
  if (source === undefined) return [];
  const owners = new Map<string, { owner: CycleWriteAssumption["owner"]; span: SourceSpan }>();
  for (const semantic of sourceVersions(source))
    for (const { body, owner } of [
      ...semantic.functions.map((body) => ({
        body,
        owner: Object.freeze({ kind: "function" as const, id: functionName(body) }),
      })),
      ...semantic.globals.map((body) => ({
        body,
        owner: Object.freeze({ kind: "symbol" as const, id: globalName(body.id) }),
      })),
    ])
      for (const block of body.blocks)
        for (const operation of block.operations) {
          if (!["store", "memory-write", "aggregate"].includes(operation.kind)) continue;
          const key = siteKey(operation.span);
          const prior = owners.get(key);
          if (
            prior !== undefined &&
            (prior.owner.kind !== owner.kind || prior.owner.id !== owner.id)
          )
            throw new Error("A cycle-write assumption has ambiguous source ownership");
          owners.set(key, { owner, span: operation.span });
        }
  const relied = storesTimeReliesOn(program);
  const entries = new Map<string, CycleWriteAssumption>();
  for (const fn of [program.startup, ...program.functions])
    for (const block of fn.blocks)
      for (const instruction of block.instructions) {
        if (
          !relied.has(instruction) &&
          cycleWriteAddress(program, instruction).kind !== "unbounded"
        )
          continue;
        const origins = instruction.observerOrigins?.flatMap((origin) =>
          origin.kind === "raw" && origin.operation.kind === "memory-write"
            ? [origin.operation.span]
            : [],
        );
        const spans = origins?.length
          ? origins
          : [instruction.storeLabel?.span ?? instruction.source];
        for (const span of spans) {
          const site = span === null || span === undefined ? undefined : owners.get(siteKey(span));
          if (site === undefined)
            throw new Error("A cycle-write assumption has no authentic source store");
          const id = `assumption:unbounded-write:${site.owner.id}:${site.span.start}:${site.span.end}`;
          entries.set(
            id,
            Object.freeze({
              kind: "assumption",
              id,
              owner: site.owner,
              sourceSites: Object.freeze([
                Object.freeze({
                  path: site.span.sourceId,
                  startByte: site.span.start,
                  endByte: site.span.end,
                }),
              ]),
              dependencyIds: Object.freeze([]),
            }),
          );
        }
      }
  return Object.freeze(
    [...entries.values()].sort((left, right) =>
      Buffer.compare(
        Buffer.from(`${left.owner.kind}\0${left.owner.id}\0${left.id}`),
        Buffer.from(`${right.owner.kind}\0${right.owner.id}\0${right.id}`),
      ),
    ),
  );
}
