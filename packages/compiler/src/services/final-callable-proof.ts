import { semanticTypeSize } from "../frontend/semantic-type-relations.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import type { SemanticType } from "../frontend/semantic-types.js";
import type { ProjectDiagnostic, SourceSpan } from "../project/types.js";
import type { C64LayoutResult } from "../layout/c64-layout.js";
import { bindingLabel } from "../machine/lower-control.js";
import {
  finalPlacementProof,
  variantPlacementTransfer,
} from "../semantic/final-placement-proof.js";
import type { FinalPlacementProof, StorageDescriptor } from "../semantic/final-placement-proof.js";
import { interruptMaterializations } from "../semantic/interrupt-context-facts.js";
import type { InterruptContextInvocation } from "../semantic/interrupt-context-facts.js";
import { analyzeInterruptContexts } from "../semantic/interrupt-context-proof.js";
import { interruptCodeContexts } from "../semantic/interrupt-context-walk.js";
import { interruptExecutionContexts } from "../semantic/interrupt-contexts.js";
import type { VariantKillTransfer } from "../semantic/variant-callable-kills.js";
import type { PlacedRange } from "../semantic/raw-write-kills.js";
import type { WholeProgram } from "../semantic/whole-program.js";
import { isCallableFrameRequest } from "../storage/callable-frame-requests.js";
import { hasHandlerSideIrqInstall, privateOwnerKey } from "../storage/inventory.js";
import type { StorageClosureResult } from "../storage/storage-types.js";
import type { TargetProfile } from "../target/profile.js";

/** Complete layout of one representation, after its storage closed for the last time. */
type CompleteLayout = Extract<C64LayoutResult, { readonly kind: "complete" }>;

/** Function storage re-closed against the real free RAM of the representation under test. */
type ClosedStorage = Extract<StorageClosureResult, { readonly kind: "complete" }>;

/** Frame storage admitted into the proof, with the bytes each root actually owns. */
export interface FinalFrameStorage {
  /** Half-open absolute intervals keyed by source binding identity. */
  readonly ranges: ReadonlyMap<string, PlacedRange>;
  /** The same roots described so a lost proof can name where they were declared. */
  readonly descriptors: readonly StorageDescriptor[];
  /** Source roots which have different final homes and need separate checks. */
  readonly split: ReadonlySet<string>;
}

/** One admitted home, kept while the binding's remaining requests are still being read. */
interface FrameCandidate {
  /** Chosen first byte of the home. */
  readonly address: number;
  /** Width of the home, which must equal the declared type's own size. */
  readonly bytes: number;
  /** Declared type of the binding that owns the home. */
  readonly type: SemanticType;
  /** Declaration of that binding. */
  readonly declaration: SourceSpan;
}

/**
 * Join each local and parameter to the frame bytes its own representation gave it.
 *
 * Only storage a source binding names can be described here, and only when the
 * home really holds the value. A struct or array parameter is borrowed: its home
 * reserves the caller object's address, so it says nothing about where callable
 * bytes live, and comparing widths would not catch an aggregate that happens to
 * pack into the same two bytes an address needs. A binding whose requests
 * resolved to different homes is checked separately in each selected variant;
 * it cannot be described by a single interval. A binding with no home adds
 * no interval to either proof.
 * @param certificate Re-closed function storage belonging to the representation under test.
 * @returns Intervals and descriptors for every binding whose home describes it exactly.
 * @example projectFinalFrameRanges(shared.certificate)
 */
export function projectFinalFrameRanges(certificate: ClosedStorage): FinalFrameStorage {
  const homes = new Map(certificate.placement.homes.map((home) => [home.requestId, home] as const));
  const candidates = new Map<string, FrameCandidate>();
  const excluded = new Set<string>();
  const split = new Set<string>();
  for (const request of certificate.inventory.requests) {
    if (!isCallableFrameRequest(request)) continue;
    const root = bindingIdentityKey(request.binding);
    const home = homes.get(request.id);
    const known = candidates.get(root);
    if (
      home === undefined ||
      (known !== undefined && (home.address !== known.address || home.bytes !== known.bytes))
    ) {
      excluded.add(root);
      if (home !== undefined && known !== undefined && home.address !== known.address)
        split.add(root);
      continue;
    }
    if (known === undefined) {
      candidates.set(root, {
        address: home.address,
        bytes: home.bytes,
        type: request.type,
        declaration: request.binding.span,
      });
    }
  }
  const ranges = new Map<string, PlacedRange>();
  const descriptors: StorageDescriptor[] = [];
  for (const [root, candidate] of candidates) {
    if (excluded.has(root)) continue;
    if (candidate.bytes !== semanticTypeSize(candidate.type)) continue;
    ranges.set(
      root,
      Object.freeze({ start: candidate.address, end: candidate.address + candidate.bytes }),
    );
    descriptors.push({ root, type: candidate.type, declaration: candidate.declaration });
  }
  return { ranges, descriptors, split };
}

/** Placed homes of one storage namespace; no fact is shared with another namespace. */
interface VariantFrame {
  /** Source function whose activation can use these intervals. */
  readonly owner: string;
  /** Chosen byte intervals indexed by source binding. */
  readonly ranges: Map<string, PlacedRange>;
  /** Types and source locations of the same bindings. */
  readonly descriptors: Map<string, StorageDescriptor>;
}

/** Join the split declarations to their selected homes by exact request identity. */
function splitVariantFrames(
  certificate: ClosedStorage,
  split: ReadonlySet<string>,
): ReadonlyMap<string, VariantFrame> | null {
  const homes = new Map(certificate.placement.homes.map((home) => [home.requestId, home]));
  const frames = new Map<string, VariantFrame>();
  for (const request of certificate.inventory.requests) {
    if (request.binding === null) continue;
    const root = bindingIdentityKey(request.binding);
    if (!split.has(root) || !isCallableFrameRequest(request)) continue;
    const home = homes.get(request.id);
    if (home === undefined || home.bytes !== semanticTypeSize(request.type)) continue;
    const key = privateOwnerKey(request.owner, request.domain, request.activationRoot);
    const frame = frames.get(key) ?? {
      owner: bindingIdentityKey(request.owner),
      ranges: new Map(),
      descriptors: new Map(),
    };
    const end = home.address + home.bytes;
    const previous = frame.ranges.get(root);
    // Two different physical homes cannot represent one declaration in the same ABI.
    if (previous !== undefined && (previous.start !== home.address || previous.end !== end))
      return null;
    frame.ranges.set(root, { start: home.address, end });
    frame.descriptors.set(root, { root, type: request.type, declaration: request.binding.span });
    frames.set(key, frame);
  }
  return frames;
}

/** Reuse the canonical diagnostic and combine its distinct notes for shared source calls. */
function recordVariantDiagnostic(
  output: Map<string, ProjectDiagnostic>,
  diagnostic: ProjectDiagnostic,
): void {
  const key = JSON.stringify(diagnostic.primarySpan);
  const previous = output.get(key);
  if (previous === undefined) output.set(key, diagnostic);
  else {
    const seen = new Set(previous.related.map((note) => JSON.stringify(note)));
    output.set(key, {
      ...previous,
      related: [
        ...previous.related,
        ...diagnostic.related.filter((note) => !seen.has(JSON.stringify(note))),
      ],
    });
  }
}

/** Check reached execution contexts against the storage namespace used by lowering. */
function validateSplitFrameProof(
  program: WholeProgram,
  profile: TargetProfile,
  certificate: ClosedStorage,
  split: ReadonlySet<string>,
): FinalPlacementProof {
  if (split.size === 0) return { kind: "valid" };
  const projected = splitVariantFrames(certificate, split);
  if (projected === null)
    return {
      kind: "invariant",
      reason: "One callable binding has conflicting homes in the same ABI",
    };
  const functions = new Map(
    program.semantic.functions.map((body) => [bindingIdentityKey(body.id), body]),
  );
  const diagnostics = new Map<string, ProjectDiagnostic>();
  const boundsChecked = program.semantic.boundsChecked ?? true;
  const transfers = new Map<string, VariantKillTransfer>();
  for (const [key, frame] of projected) {
    const body = functions.get(frame.owner);
    if (body === undefined)
      return { kind: "invariant", reason: "Placed callable frame has no source body" };
    const transfer = variantPlacementTransfer(
      body,
      frame.ranges,
      [...frame.descriptors.values()],
      boundsChecked,
      (diagnostic) => recordVariantDiagnostic(diagnostics, diagnostic),
    );
    if (transfer !== undefined) transfers.set(key, transfer);
  }
  if (transfers.size === 0) return { kind: "valid" };
  const hasNmi = program.interruptRoutes?.some(({ sink }) => sink.domain === "nmi") === true;
  const rootAware =
    hasNmi ||
    hasHandlerSideIrqInstall(
      program,
      interruptCodeContexts(
        interruptExecutionContexts(program),
        interruptMaterializations(program).contexts,
      ),
    );
  const namespace = ({ body, context, activeEntry }: InterruptContextInvocation): string =>
    privateOwnerKey(
      body.id,
      context.domain,
      hasNmi
        ? context.activationRoot
        : rootAware && activeEntry !== undefined
          ? bindingIdentityKey(activeEntry.route.handler)
          : undefined,
    );
  const homes = new Map(certificate.placement.homes.map((home) => [home.requestId, home]));
  const parameters = new Map<string, Map<string, PlacedRange>>();
  for (const request of certificate.inventory.requests) {
    if (
      request.storageClass !== "parameter" ||
      request.binding === null ||
      (request.type?.kind !== "scalar" && request.type?.kind !== "enum")
    )
      continue;
    const home = homes.get(request.id);
    if (home === undefined) continue;
    const key = privateOwnerKey(request.owner, request.domain, request.activationRoot);
    const ranges = parameters.get(key) ?? new Map<string, PlacedRange>();
    ranges.set(bindingIdentityKey(request.binding), {
      start: home.address,
      end: home.address + home.bytes,
    });
    parameters.set(key, ranges);
  }
  const execution = analyzeInterruptContexts(program, profile.storage, {
    ...(certificate.instructionSites === undefined
      ? {}
      : { instructionSites: new Set(certificate.instructionSites) }),
    afterMemoryWrite(invocation, operation, address, value, facts) {
      const ranges = parameters.get(namespace(invocation));
      if (ranges === undefined) return facts;
      const start = Number(BigInt.asUintN(16, address));
      const updated = new Map(facts.parameters);
      for (const [binding, range] of ranges) {
        const old = facts.parameters.get(binding);
        let next = old ?? 0n;
        let covered = 0;
        for (let index = 0; index < operation.width; index++) {
          const written = (start + index) & 0xffff;
          if (written < range.start || written >= range.end) continue;
          covered += 1;
          if (value === undefined) continue;
          const bit = BigInt((written - range.start) * 8);
          const byte = (value >> BigInt(index * 8)) & 0xffn;
          next = (next & ~(0xffn << bit)) | (byte << bit);
        }
        if (covered === 0) continue;
        // A full known write establishes even a previously unknown parameter.
        // A partial write needs the previous bytes to preserve a scalar fact.
        if (value !== undefined && (old !== undefined || covered === range.end - range.start))
          updated.set(binding, next);
        else updated.delete(binding);
      }
      return { ...facts, parameters: updated };
    },
    transferFor: (invocation) => transfers.get(namespace(invocation)),
  });
  if (execution.diagnostics.length > 0)
    return { kind: "invariant", reason: "Cannot replay the selected callable execution routes" };
  return diagnostics.size === 0
    ? { kind: "valid" }
    : { kind: "invalid", diagnostics: [...diagnostics.values()] };
}

/** Absolute intervals of the materialized globals, or a producer disagreement. */
export type FinalGlobalRanges =
  | {
      /** Every materialized global was matched to exactly one placed interval. */
      readonly kind: "complete";
      /** Half-open absolute intervals keyed by source binding identity. */
      readonly ranges: ReadonlyMap<string, PlacedRange>;
    }
  | {
      /** Data lowering and layout disagree, which no source change can repair. */
      readonly kind: "invariant";
      /** Plain description of the disagreement for an internal failure. */
      readonly reason: string;
    };

/**
 * Join each source global to the bytes the selected layout actually gave it.
 *
 * Data lowering decides which globals are materialized at all, so a global its
 * output does not contain simply has no storage to write over. A global it does
 * contain must be placed exactly once at its declared size; anything else means
 * the two producers disagree and no interval may be assumed.
 * @param program Closed whole program whose globals are being placed.
 * @param layout Complete layout and the exact machine program it placed.
 * @returns Absolute half-open intervals, or the producer disagreement found.
 * @example projectFinalGlobalRanges(program, shared.layout)
 */
export function projectFinalGlobalRanges(
  program: WholeProgram,
  layout: CompleteLayout,
): FinalGlobalRanges {
  const materialized = new Set(layout.program.data.map(({ id }) => id));
  const wanted = new Set(
    program.semantic.globals.map((global) => bindingLabel("global", global.id)),
  );
  const placed = new Map<string, { readonly start: number; readonly end: number }>();
  for (const interval of layout.intervals) {
    if (!wanted.has(interval.id)) continue;
    if (placed.has(interval.id))
      return { kind: "invariant", reason: `Layout placed '${interval.id}' more than once` };
    placed.set(interval.id, { start: interval.start, end: interval.end });
  }
  const ranges = new Map<string, PlacedRange>();
  for (const global of program.semantic.globals) {
    const label = bindingLabel("global", global.id);
    // A global of no bytes occupies nothing, and layout places no interval for it.
    const size = semanticTypeSize(global.type);
    if (size === 0) continue;
    if (!materialized.has(label)) {
      if (placed.has(label))
        return {
          kind: "invariant",
          reason: `Global '${label}' is placed although it was never materialized`,
        };
      continue;
    }
    const interval = placed.get(label);
    if (interval === undefined)
      return { kind: "invariant", reason: `Materialized global '${label}' has no placed interval` };
    // Layout keeps an inclusive last address; the byte analysis is half-open.
    const start = interval.start;
    const end = interval.end + 1;
    if (end - start !== size)
      return {
        kind: "invariant",
        reason: `Global '${label}' occupies ${end - start} bytes but its type needs ${size}`,
      };
    ranges.set(bindingIdentityKey(global.id), Object.freeze({ start, end }));
  }
  return { kind: "complete", ranges: ranges };
}

/**
 * Prove that one representation's calls survive the addresses it actually chose.
 *
 * Checking happens per representation because each one may place its globals
 * differently; a result proved for another layout says nothing about this one.
 * @param program Closed whole program belonging to this representation.
 * @param profile Selected target profile, for its interrupt sink capabilities.
 * @param layout Complete layout and the machine program it placed.
 * @param certificate Re-closed function storage of the same representation, whose homes decide
 * which frame bytes each local and parameter owns.
 * @returns Validity, the source errors that prevent publication, or a producer fault.
 * @example validateFinalCallableProof(checked.program, profile, shared.layout, shared.certificate)
 */
export function validateFinalCallableProof(
  program: WholeProgram,
  profile: TargetProfile,
  layout: CompleteLayout,
  certificate: ClosedStorage,
): FinalPlacementProof {
  const projection = projectFinalGlobalRanges(program, layout);
  if (projection.kind === "invariant") return projection;
  const frame = projectFinalFrameRanges(certificate);
  const ranges = new Map(projection.ranges);
  for (const [root, range] of frame.ranges) ranges.set(root, range);
  const common = finalPlacementProof(
    program,
    ranges,
    new Set(profile.interrupts?.sinks.map(({ capability }) => capability) ?? []),
    frame.descriptors,
  );
  return common.kind === "valid"
    ? validateSplitFrameProof(program, profile, certificate, frame.split)
    : common;
}
