import { describe, expect, it } from "vitest";
import { isSealedData } from "../internal/sealed-data.js";
import {
  BYTE,
  VOID,
  semanticBlock,
  semanticFunction,
  sourceSpan,
  wholeProgramFor,
} from "../machine/lowering-test-support.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";
import { valueLifetimes } from "./value-lifetimes.js";
import { interruptDepthAt } from "./interrupt-contexts.js";
import { walkInterruptExecutionContexts } from "./interrupt-context-walk.js";
import { analyzeInterruptContexts } from "./interrupt-context-proof.js";

/** Reuse an ordinary semantic body in analyses which do not publish a WholeProgram graph. */
function source() {
  const fn = semanticFunction(1, "main", [], VOID, [
    semanticBlock(
      "entry",
      [
        {
          kind: "constant",
          result: "value",
          type: BYTE,
          integer: null,
          value: 7n,
          span: sourceSpan(2),
        },
      ],
      { kind: "return", value: null },
    ),
  ]);
  return { fn, program: wholeProgramFor([fn]) };
}

describe("sealing restricted to source publication", () => {
  it("should not register generic lifetime analyses also consumed by storage and binder proofs", () => {
    const lifetime = valueLifetimes(source().fn, new Set())[0]!;
    expect(Object.isFrozen(lifetime.definition)).toBe(true);
    expect(isSealedData(lifetime.definition)).toBe(false);
    expect(isSealedData(lifetime.liveAt)).toBe(false);
    expect(lifetime.liveAt.every((position) => !isSealedData(position))).toBe(true);
  });

  it("should leave per-use depth views outside a source publication unregistered", () => {
    const { fn, program } = source();
    const view = interruptDepthAt(
      { domain: "main", irq: 0, nmi: 0 },
      fn.blocks[0]!.operations[0]!,
      program,
    );
    expect(Object.isFrozen(view)).toBe(true);
    expect(isSealedData(view)).toBe(false);
  });

  it("should not register a retained-code catalogue or its newly derived ABI descriptors", () => {
    const { program } = source();
    const contexts = walkInterruptExecutionContexts(program, [program.semantic.main]);
    const entries = contexts.get(bindingIdentityKey(program.semantic.main));
    if (entries === undefined || entries.length === 0)
      throw new Error("Missing retained descriptor");
    expect(isSealedData(contexts)).toBe(false);
    expect(isSealedData(entries)).toBe(false);
    expect(entries.every((context) => !isSealedData(context))).toBe(true);
  });

  it("should leave a callable-observer query outside the published source graph unregistered", () => {
    const result = analyzeInterruptContexts(source().program, undefined, {
      afterMemoryWrite: (_invocation, _operation, _address, _value, facts) => facts,
      transferFor: () => undefined,
    });
    expect(result.diagnostics).toEqual([]);
    for (const value of [
      result,
      result.contexts,
      result.bindings,
      result.reached,
      result.diagnostics,
    ])
      expect(isSealedData(value)).toBe(false);
  });
});
