import { isVicePreparation } from "./vice-gate-mode.js";
import { newJourneyRecord, publishJourney } from "./vice-fingerprint-session.js";

/**
 * Preparation may invoke the assembler, never an emulator, debugger, shell or
 * arbitrary subprocess. Unknown launchers stop discovery and select their file.
 * The ordinary runner never imports this process interception setup.
 */
export function guardPreparationProcess(command: unknown, shell: boolean): void {
  if (!isVicePreparation()) return;
  if (!shell && typeof command === "string" && /^(?:\/[a-zA-Z0-9_-]+)*\/?acme$/u.test(command))
    return;
  publishJourney(newJourneyRecord("direct subprocess launch during preparation"));
  throw new Error("Preparation cannot fingerprint this direct subprocess launch");
}
