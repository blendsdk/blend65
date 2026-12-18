import { afterAll, afterEach, vi } from "vitest";
import { activateViceGate, isVicePreparation } from "./vice-gate-mode.js";
import { compilerCapture, startCompilerCapture } from "./vice-gate-compiler-capture.js";
import type * as ChildProcess from "node:child_process";
import type * as Compiler from "@blend65/compiler";
import type * as Frontend from "@blend65/compiler/frontend";
import type * as Tools from "@blend65/compiler/tools";

vi.mock("@blend65/compiler", async (original) => {
  const actual = await original<typeof Compiler>();
  return compilerCapture()?.wrap("@blend65/compiler", actual) ?? actual;
});
vi.mock("@blend65/compiler/frontend", async (original) => {
  const actual = await original<typeof Frontend>();
  return compilerCapture()?.wrap("@blend65/compiler/frontend", actual) ?? actual;
});
vi.mock("@blend65/compiler/tools", async (original) => {
  const actual = await original<typeof Tools>();
  return compilerCapture()?.wrap("@blend65/compiler/tools", actual) ?? actual;
});

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof ChildProcess>();
  const { guardPreparationProcess } = await import("./vice-gate-process.js");

  /** Guard both ordinary calls and Node's custom promisified launch functions. */
  function guardedCall<T extends (...args: never[]) => unknown>(method: T, shell = false): T {
    const check = (args: unknown[]) =>
      guardPreparationProcess(
        args[0],
        shell ||
          args.some(
            (arg) =>
              arg !== null && typeof arg === "object" && "shell" in arg && Boolean(arg.shell),
          ),
      );
    return new Proxy(method, {
      apply(target, receiver, args) {
        check(args);
        return Reflect.apply(target, receiver, args);
      },
      get(target, property, receiver) {
        const value: unknown = Reflect.get(target, property, receiver);
        if (
          property === Symbol.for("nodejs.util.promisify.custom") &&
          typeof value === "function"
        ) {
          // Node freezes this property. A proxy cannot replace its value.
          // Refuse the unguarded native shortcut in preparation, while returning
          // the exact original function in normal execution.
          guardPreparationProcess(undefined, true);
        }
        return value;
      },
    });
  }
  const guarded = {
    spawn: guardedCall(actual.spawn),
    spawnSync: guardedCall(actual.spawnSync),
    execFile: guardedCall(actual.execFile),
    execFileSync: guardedCall(actual.execFileSync),
    exec: guardedCall(actual.exec, true),
    execSync: guardedCall(actual.execSync, true),
    fork: guardedCall(actual.fork, true),
  };
  const defaultExport =
    "default" in actual && actual.default && typeof actual.default === "object"
      ? actual.default
      : actual;
  return { ...actual, ...guarded, default: { ...defaultExport, ...guarded } };
});

activateViceGate(process.env.VICE_PREPARE_ONLY === "1");
startCompilerCapture();

// Runtime module-control calls can evade the installed namespace proxies. Do
// not try to recognize their source spelling or argument construction: any such
// call makes the file non-reusable, while retaining the original tool behavior.
const restoreModuleControls: (() => void)[] = [];
for (const name of [
  "importActual",
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "resetModules",
  "spyOn",
] as const) {
  const original = vi[name];
  const guarded = new Proxy(original, {
    apply(method, receiver, args) {
      compilerCapture()?.unobserved("compiler observer bypass requested");
      return Reflect.apply(method, receiver, args);
    },
  });
  if (!Reflect.set(vi, name, guarded))
    compilerCapture()?.unobserved("compiler module controls could not be guarded");
  restoreModuleControls.push(() => {
    Reflect.set(vi, name, original);
  });
}

// Setup hooks run after file-owned teardown, so later compiler calls made by
// those hooks also enter the complete file key. Collection failures lack this
// evidence and are therefore never reusable.
afterAll(async (suite) => {
  const capture = compilerCapture();
  try {
    if (!capture) return;
    await capture.flush();
    suite.file.meta.viceCompiler = capture.snapshot();
  } finally {
    for (const restore of restoreModuleControls) restore();
  }
});

// Let discovery continue through all withLibraryVice calls first. Only after the
// body completes do we mark it skipped, so preparation cannot look like a pass.
afterEach((context) => {
  if (isVicePreparation() && context.task.result?.state === "pass") {
    context.task.meta.vicePrepared = true;
    context.skip();
  }
});
