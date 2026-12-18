import type { CompilerEvidence } from "./vice-gate-compiler-capture.js";

let active = false;
let prepare = false;

declare module "@vitest/runner" {
  interface TaskMeta {
    /** Complete file-wide runtime observations of compiler API and harness results. */
    viceCompiler?: CompilerEvidence;
    /** Journey count is transported independently of best-effort filesystem records. */
    viceJourneys?: number;
    /** Marks a body that completed discovery but deliberately did not execute its inspections. */
    vicePrepared?: boolean;
  }
}

/** Activate only from the dedicated gate setup; return a restoration function for isolated tests. */
export function activateViceGate(prepareOnly: boolean): () => void {
  const previous = { active, prepare };
  active = true;
  prepare = prepareOnly;
  return () => {
    active = previous.active;
    prepare = previous.prepare;
  };
}

/** An environment flag alone cannot alter the normal or release runner. */
export function isVicePreparation(): boolean {
  return active && prepare;
}

/** Diagnostic observation runs are never promoted to gate baselines. */
export function viceGatePhase(): "observe" | "prepare" | "execute" {
  return active ? (prepare ? "prepare" : "execute") : "observe";
}

/** Preparation deliberately does not inspect or simulate emulator results. */
export async function runJourneyInspection(inspect: () => Promise<void>): Promise<void> {
  if (!isVicePreparation()) await inspect();
}
