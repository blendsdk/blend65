import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { resultBackingWrites } from "../services/entry-result-backings.js";

it.each([2, 8, 300])(
  "should label a nested %i-byte construction relative to the complete returned object",
  (bytes) => {
    const source = `module Game;
struct Packet { prefix: byte; child: byte[${bytes}]; }
function make(seed: byte): Packet {
  let value: Packet = { prefix: 0, child: ${bytes === 2 ? "[7, 8]" : "[;7]"} };
  value.prefix = seed;
  return value;
}
function main(): void {
  asm_sei();
  let first: Packet = make(20);
  let second: Packet = make(30);
  poke($C200, first.prefix);
  poke($C201, second.prefix);
  poke($C202, first.child[0]);
  poke($C203, second.child[0]);
}`;
    const program = effectFixture(source, "size", false, "original").candidate.shared.layout
      .program;
    const writes = resultBackingWrites(program, () => true, 6);
    const childStores = program.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .filter((step) => {
        const operation = step.storeLabel?.result?.operation;
        return operation?.kind === "aggregate" && operation.type.kind === "array";
      });
    expect(childStores).toHaveLength(bytes === 2 ? 2 : Math.ceil(bytes / 256));
    for (const step of childStores) {
      const proof = step.storeLabel!.result!;
      expect(proof.start).toBe(1 + proof.byte);
      expect(proof.end).toBe(bytes === 2 ? 1 + proof.byte : bytes);
      const body = program.functions.find((fn) =>
        fn.blocks.some((block) => block.instructions.includes(step)),
      );
      const backing = body ? writes.bodies.get(body.id) : undefined;
      if (!backing) throw new Error("Missing actual caller-owned local backing");
      const envelope = writes.envelopes.find((entry) => entry.instruction === step);
      expect(envelope).toBeDefined();
      const ranges = envelope ? [envelope.range, ...(envelope.range.alternatives ?? [])] : [];
      expect(ranges.map((range) => range.start).sort((a, b) => a - b)).toEqual(
        [backing.range, ...(backing.range.alternatives ?? [])]
          .map((range) => range.start + 1 + proof.byte)
          .sort((a, b) => a - b),
      );
      expect(ranges.every((range) => range.length === proof.end - proof.start + 1)).toBe(true);
    }
  },
);
