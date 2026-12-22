import type { MachineContentObservation } from "../machine/lowering-provenance.js";
import { canCutOffSealedData, isSealedData } from "../internal/sealed-data.js";

/** Debit actual validation work against the owning analysis's finite allowance. */
type Charge = (amount: number) => boolean;

/** A bounded check of every mutable edge retained by the original observation. */
export interface ContextReuseCheck {
  /** Recheck contents and authority, refusing any unpaid or changed dependency. */
  (charge: Charge): boolean;
  /** Exact work needed when all retained dependencies are unchanged. */
  readonly work: number;
}

/**
 * Capture the mutable frontier of an already authenticated content observation.
 * Frozen records and arrays cannot replace their children. Native Maps/Sets
 * remain mutable even when frozen, so their ordered entries are always checked.
 * Changed edges refuse reuse rather than admitting newly discovered contents.
 * This grants no producer authority and does not replace certificate validation.
 * @param content Exact original observation, including its complete reference list.
 * @param charge Finite work reservation for constructing the dependency checks.
 * @returns A metered check with its unchanged-input price, or null for unsupported/unpaid capture.
 * @example const check = captureContextReuse(content, charge); // reserve check.work before reuse
 */
export function captureContextReuse(
  content: MachineContentObservation,
  charge: Charge,
): ContextReuseCheck | null {
  const checks: ((charge: Charge) => boolean)[] = [];
  let validationWork = 1;
  try {
    for (const reference of content.references) {
      if (!charge(1)) return null;
      if (typeof reference === "function") continue;
      if (isSealedData(reference)) {
        validationWork += 1;
        checks.push((reserve) => reserve(1) && canCutOffSealedData(reference));
        continue;
      }
      const prototype: unknown = Object.getPrototypeOf(reference);
      if (reference instanceof Map) {
        if (!charge(1 + 2 * reference.size)) return null;
        const entries: readonly (readonly [unknown, unknown])[] = [...reference.entries()];
        validationWork += 1 + 2 * entries.length;
        checks.push((reserve) => {
          if (!reserve(1 + 2 * reference.size)) return false;
          if (Object.getPrototypeOf(reference) !== prototype || reference.size !== entries.length)
            return false;
          let index = 0;
          for (const [key, value] of reference.entries()) {
            const before = entries[index++];
            if (!before || !Object.is(key, before[0]) || !Object.is(value, before[1])) return false;
          }
          return index === entries.length;
        });
        continue;
      }
      if (reference instanceof Set) {
        if (!charge(1 + reference.size)) return null;
        const entries: readonly unknown[] = [...reference.values()];
        validationWork += 1 + entries.length;
        checks.push((reserve) => {
          if (!reserve(1 + reference.size)) return false;
          if (Object.getPrototypeOf(reference) !== prototype || reference.size !== entries.length)
            return false;
          let index = 0;
          for (const value of reference.values())
            if (!Object.is(value, entries[index++])) return false;
          return index === entries.length;
        });
        continue;
      }
      if (Array.isArray(reference)) {
        if (!charge(1 + reference.length)) return null;
        const values: unknown[] | undefined = Object.isFrozen(reference) ? undefined : [];
        for (let index = 0; index < reference.length; index++) {
          const descriptor = Object.getOwnPropertyDescriptor(reference, index);
          if (descriptor?.get !== undefined || descriptor?.set !== undefined) return null;
          values?.push(descriptor?.value);
        }
        // Frozen slots are immutable only when they are data properties. A
        // frozen getter could still return a changing value from its closure.
        if (values === undefined) continue;
        validationWork += 1 + values.length;
        checks.push((reserve) => {
          if (!reserve(1 + reference.length)) return false;
          if (Object.getPrototypeOf(reference) !== prototype || reference.length !== values.length)
            return false;
          for (let index = 0; index < values.length; index++) {
            const descriptor = Object.getOwnPropertyDescriptor(reference, index);
            if (
              descriptor?.get !== undefined ||
              descriptor?.set !== undefined ||
              !Object.is(descriptor?.value, values[index])
            )
              return false;
          }
          return true;
        });
        continue;
      }
      const keys = Object.keys(reference).sort();
      if (!charge(1 + 3 * keys.length)) return null;
      const values: unknown[] | undefined = Object.isFrozen(reference) ? undefined : [];
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(reference, key);
        if (!descriptor || descriptor.get !== undefined || descriptor.set !== undefined)
          return null;
        values?.push(descriptor.value);
      }
      if (values === undefined) continue;
      validationWork += 1 + 3 * keys.length;
      checks.push((reserve) => {
        if (!reserve(1)) return false;
        const current = Object.keys(reference).sort();
        if (!reserve(3 * current.length)) return false;
        if (Object.getPrototypeOf(reference) !== prototype || current.length !== keys.length)
          return false;
        for (const [index, key] of current.entries()) {
          if (key !== keys[index]) return false;
          const descriptor = Object.getOwnPropertyDescriptor(reference, key);
          if (
            !descriptor ||
            descriptor.get !== undefined ||
            descriptor.set !== undefined ||
            !Object.is(descriptor.value, values[index])
          )
            return false;
        }
        return true;
      });
    }
  } catch {
    return null;
  }
  const matches = (reserve: Charge): boolean => {
    try {
      return reserve(1) && checks.every((check) => check(reserve));
    } catch {
      return false;
    }
  };
  return Object.freeze(Object.assign(matches, { work: validationWork }));
}
