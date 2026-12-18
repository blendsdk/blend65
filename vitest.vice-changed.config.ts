import { defineConfig } from "vitest/config";
import { filesForTier } from "./test/test-tiers";
import ViceGateReporter from "./test/m1/vice-gate-reporter";

/** Dedicated development entry point. The normal and release configurations never load this setup. */
export default defineConfig({
  test: {
    include: [...filesForTier("vice")],
    environment: "node",
    setupFiles: ["test/setup-matchers.ts", "test/m1/vice-gate-setup.ts"],
    reporters: ["dot", new ViceGateReporter()],
    fileParallelism: false,
    maxWorkers: 1,
    minWorkers: 1,
    testTimeout: 180_000,
  },
});
