import { expect, it } from "vitest";
import { createCompilerCapture } from "./vice-gate-compiler-capture.js";

it("should change the complete file compiler key when escaping other.debug changes", async () => {
  async function prepare(value: number) {
    const capture = createCompilerCapture();
    const compiler = capture.wrap("@blend65/compiler", {
      checkProject: async () => ({ kind: "success", diagnostics: [], extra: { value } }),
    });
    let escaped: object | undefined;
    await compiler.checkProject();
    // Same shape as a library-build continuation exporting another build's debug.
    const other = { debug: { value }, prg: Uint8Array.of(1, 2), memory: { start: 4096 } };
    capture.record("helper:readProfileArtifacts", other);
    await (async () => {
      escaped = other.debug;
    })();
    expect(escaped).toEqual({ value });
    return capture.snapshot();
  }
  const first = await prepare(7);
  expect(first.complete).toBe(true);
  expect(first.calls.map((call) => call.api)).toEqual([
    "@blend65/compiler.checkProject",
    "helper:readProfileArtifacts",
  ]);
  expect((await prepare(7)).digest).toBe(first.digest);
  expect((await prepare(8)).digest).not.toBe(first.digest);
});

it("should preserve synchronous values, promise identity and original failures", async () => {
  const capture = createCompilerCapture();
  const value = Object.freeze({ exact: 7 });
  const failure = new Error("original compiler failure");
  const promise = Promise.resolve(value);
  const compiler = capture.wrap("@blend65/compiler", {
    sync: () => value,
    async: () => promise,
    fail: () => {
      throw failure;
    },
    reject: () => Promise.reject(failure),
  });
  expect(compiler.sync()).toBe(value);
  expect(compiler.async()).toBe(promise);
  expect(() => compiler.fail()).toThrow(failure);
  await expect(compiler.reject()).rejects.toBe(failure);
  await capture.flush();
  expect(capture.snapshot().calls).toHaveLength(4);
});

it("should refuse opaque results and APIs whose complete observations are unavailable", async () => {
  const capture = createCompilerCapture();
  const compiler = capture.wrap("@blend65/compiler", {
    opaque: () => ({ callback: () => 1 }),
    pending: () => new Promise<never>(() => {}),
  });
  compiler.opaque();
  compiler.pending();
  await capture.flush(1);
  expect(capture.snapshot().complete).toBe(false);
  expect(capture.snapshot().digest).toBeNull();
});

it("should require all published build artifacts, not just a generation pointer", () => {
  const capture = createCompilerCapture();
  const built = { kind: "success", generation: { directory: "/ordinary/build" } };
  capture.wrap("@blend65/compiler", { buildProject: () => built }).buildProject();
  expect(capture.snapshot().complete).toBe(false);
  capture.artifacts(built, { debug: { value: 7 }, prg: Uint8Array.of(1, 2) });
  expect(capture.snapshot().complete).toBe(true);
});

it("should never invoke result getters or claim to observe unsupported compiler namespaces", () => {
  let invoked = false;
  const capture = createCompilerCapture();
  capture.wrap("@blend65/compiler", {});
  capture.record("helper:result", {
    get value() {
      invoked = true;
      return 7;
    },
  });
  expect(invoked).toBe(false);
  expect(capture.snapshot().complete).toBe(false);
  const subpath = createCompilerCapture();
  subpath.wrap("@blend65/compiler/frontend", { check: () => ({ value: 7 }) }).check();
  expect(subpath.snapshot().complete).toBe(false);
});

it("should refuse unknown proxies without running their reflection traps", () => {
  let observed = 0;
  const value = new Proxy(
    { value: 7 },
    {
      getPrototypeOf(target) {
        observed++;
        return Reflect.getPrototypeOf(target);
      },
      getOwnPropertyDescriptor(target, key) {
        observed++;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    },
  );
  const capture = createCompilerCapture();
  capture.wrap("@blend65/compiler", {});
  capture.record("helper:result", value);
  expect(capture.snapshot().complete).toBe(false);
  expect(observed).toBe(0);
});

it("should not replace a compiler return when installing its observer fails", () => {
  class UnobservablePromise extends Promise<number> {
    static get [Symbol.species](): PromiseConstructor {
      throw new Error("observer cannot attach");
    }
  }
  const result = new UnobservablePromise((resolve) => resolve(7));
  const capture = createCompilerCapture();
  const compiler = capture.wrap("@blend65/compiler", { result: () => result });
  expect(compiler.result()).toBe(result);
  expect(capture.snapshot().complete).toBe(false);
});
