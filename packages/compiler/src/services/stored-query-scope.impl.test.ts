import { describe, expect, it } from "vitest";
import { storedQueryScope } from "./entry-stored-cycles.js";

/** Three queries that depend on each other in a ring: a needs b, b needs c, c needs a. */
function ring() {
  const query = storedQueryScope();
  const cache = new Map<string, string | undefined>();
  const computed: string[] = [];
  const next: Record<string, string> = { a: "b", b: "c", c: "a" };
  const ask = (key: string): string | undefined =>
    query(cache, key, () => {
      computed.push(key);
      // A cut dependency is shown as "?" so the result records what was assumed.
      return `${ask(next[key]!) ?? "?"}${key}`;
    });
  return { ask, cache, computed };
}

describe("stored-value query cycles", () => {
  it("should cache only the query whose own cycle was cut", () => {
    const { ask, cache } = ring();
    expect(ask("a")).toBe("?cba");
    // b and c depended on the unfinished a, so their answers were provisional.
    expect([...cache.keys()]).toEqual(["a"]);
  });

  it("should recompute a provisional answer from the facts finished since", () => {
    const { ask, cache, computed } = ring();
    ask("a");
    computed.length = 0;
    // c now reads a's finished answer instead of the cut it saw inside a.
    expect(ask("c")).toBe("?cbac");
    expect(computed).toEqual(["c"]);
    expect(cache.get("c")).toBe("?cbac");
  });

  it("should keep a self-dependent query Unknown without assuming a value", () => {
    const query = storedQueryScope();
    const cache = new Map<string, number | undefined>();
    const ask = (): number | undefined =>
      query(cache, "self", () => {
        const before = ask();
        return before === undefined ? undefined : before + 1;
      });
    expect(ask()).toBeUndefined();
    expect(cache.has("self")).toBe(true);
  });

  it("should not let a cut in one cache leak into an unrelated finished query", () => {
    const { ask } = ring();
    const query = storedQueryScope();
    const other = new Map<string, number | undefined>();
    expect(query(other, "a", () => 1)).toBe(1);
    expect(ask("b")).toBe("?acb");
    expect(other.get("a")).toBe(1);
  });
});
