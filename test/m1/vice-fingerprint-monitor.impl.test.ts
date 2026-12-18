import { expect, it } from "vitest";
import { monitorFingerprint, observeMonitor } from "./vice-fingerprint-monitor.js";

it("should delegate frozen monitor methods with exact arguments, receiver and return identity", async () => {
  const calls: unknown[] = [];
  const bytes = Uint8Array.of(1, 2);
  const promise = Promise.resolve(7);
  const monitor = Object.freeze({
    value: 3,
    write(address: number, input: Uint8Array) {
      expect(this).toBe(monitor);
      expect(input).toBe(bytes);
      calls.push(["executed", address]);
      return promise;
    },
  });
  const observed = observeMonitor(monitor, (method, args) => calls.push([method, args]));
  expect(observed.value).toBe(3);
  expect(observed.write(123, bytes)).toBe(promise);
  expect(await promise).toBe(7);
  expect(calls).toEqual([
    ["write", [123, bytes]],
    ["executed", 123],
  ]);
});

it("should preserve original synchronous errors and asynchronous rejections", async () => {
  const failure = new Error("original");
  const monitor = Object.freeze({
    sync() {
      throw failure;
    },
    async async() {
      throw failure;
    },
  });
  const observed = observeMonitor(monitor, () => {});
  expect(() => observed.sync()).toThrow(failure);
  await expect(observed.async()).rejects.toBe(failure);
});

it("should keep executing when report collection fails", () => {
  const observed = observeMonitor(Object.freeze({ read: () => 42 }), () => {
    throw new Error("report unavailable");
  });
  expect(observed.read()).toBe(42);
});

it("should locate differing monitor methods without weakening the complete request fingerprint", () => {
  const first = monitorFingerprint();
  const second = monitorFingerprint();
  for (const recorder of [first, second])
    recorder.record("writeMemory", [0xc000, Uint8Array.of(7)]);
  first.record("deleteCheckpoint", [1]);
  second.record("deleteCheckpoint", [2]);
  const a = first.finish();
  const b = second.finish();
  expect(a.all).not.toBe(b.all);
  expect(a.methods["monitor:writeMemory"]).toBe(b.methods["monitor:writeMemory"]);
  expect(a.methods["monitor:deleteCheckpoint"]).not.toBe(b.methods["monitor:deleteCheckpoint"]);
  expect(a.methods["monitor:deleteCheckpoint:arg0"]).not.toBe(
    b.methods["monitor:deleteCheckpoint:arg0"],
  );
  expect(a.methods["monitor:writeMemory:arg0"]).toBe(b.methods["monitor:writeMemory:arg0"]);
  expect(a.methods["monitor:writeMemory:arg1"]).toBe(b.methods["monitor:writeMemory:arg1"]);
});
