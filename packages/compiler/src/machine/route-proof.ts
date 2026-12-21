import type { OptimizationCandidate } from "./optimization-cost.js";

/** Source location of work compared between two final constructions. */
export interface RouteProofSourceSite {
  /** Project-relative source path. */
  readonly path: string;
  /** Inclusive first UTF-8 byte. */
  readonly startByte: number;
  /** Inclusive last UTF-8 byte. */
  readonly endByte: number;
}

/** One priced contribution to a worst route difference, including its occurrence count. */
export interface RouteProofLeaf {
  /** How the two constructions' work was related. */
  readonly kind: "exact" | "matched" | "opaque";
  /** Original source occurrences, not generated block names. */
  readonly sourceSites: readonly RouteProofSourceSite[];
  /** Signed candidate-minus-baseline clocks contributed by this leaf. */
  readonly delta: number;
}

/** Bounded relative timing for one complete named semantic path. */
export interface RouteProofPath {
  /** Path identity shared by both published cost vectors. */
  readonly pathId: string;
  /** Worst summed route difference; an admitted candidate never has a positive value. */
  readonly maxDelta: number;
  /** Contributions to that upper bound, in deterministic traversal order. */
  readonly leaves: readonly RouteProofLeaf[];
}

/** Optional public explanation used only when relative route timing admitted the winner. */
export interface RouteProofRecord {
  /** Corresponding input-read occurrences return equal values; their sampling times need not match. */
  readonly inputModel: "per-input-value";
  /** Exactly the complete named paths compared against the direct build. */
  readonly paths: readonly RouteProofPath[];
}

/** Internal association keeps one proof tied to the exact pair being compared. */
export interface RouteAdmissionProof {
  /** Actual published direct construction, not an earlier optimization reference. */
  readonly baselineCandidateId: string;
  /** Closed challenger whose final layout supplied this proof. */
  readonly candidateId: string;
  /** Public part of the proof, retained only when this challenger wins. */
  readonly record: RouteProofRecord;
}

/** Lazily construct relative timing only after conservative interval admission fails. */
export type RouteAdmissionProver = (
  candidate: OptimizationCandidate,
  baseline: OptimizationCandidate,
) => RouteAdmissionProof | undefined;
