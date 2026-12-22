import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import * as serializer from "../artifacts/acme-serializer.js";
import * as costs from "../machine/optimization-cost.js";
import * as acme from "../tools/acme.js";
import { canonicalSelection } from "./boing-ball-output-test-support.js";
import { buildProject } from "./services.js";

it("keeps the accepted raster order if the optional layout fails a late serialization check", async () => {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "raster-fallback-"));
  const serialize = serializer.serializeAcme;
  // Size may publish the unoptimized build, which has no raster alternate. Force
  // the optimized canonical construction so the late refusal is exercised.
  // Capture the real rule before the spy replaces the export it is read from.
  const rule = costs.selectOptimizationCandidate;
  const select = vi
    .spyOn(costs, "selectOptimizationCandidate")
    .mockImplementation(canonicalSelection(rule));
  const run = vi.spyOn(acme, "runAcme");
  let baselineSource: string | undefined;
  let refused = 0;
  const check = vi.spyOn(serializer, "serializeAcme").mockImplementation((input) => {
    const result = serialize(input);
    const dispatch = input.layout.program.functions[0]?.blocks.find(
      ({ origin }) => origin === 0x0a68,
    );
    if (dispatch?.terminator.kind === "branch") {
      // Force the last pure gate to refuse only after the actual moved body
      // reached it. The normal assembler and publication still run.
      expect(result.kind).toBe("complete");
      refused += 1;
      return { kind: "error", reason: "invalid-layout", diagnostic: "Injected alternate refusal" };
    }
    if (dispatch?.terminator.kind === "long-branch" && result.kind === "complete") {
      baselineSource = result.source;
    }
    return result;
  });
  try {
    const example = fileURLToPath(new URL("../../../../examples/boing-ball/", import.meta.url));
    await mkdir(join(root, "src"));
    await mkdir(join(root, "assets"));
    for (const file of ["blend65.json", "src/main.blend", "assets/ball.bin"]) {
      await copyFile(join(example, file), join(root, file));
    }
    const result = await buildProject({
      project: join(root, "blend65.json"),
      optimization: "size",
      boundsCheck: false,
    });
    if (result.kind !== "success") throw Error(JSON.stringify(result.diagnostics));
    expect(refused).toBe(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(result.diagnostics).toEqual([]);
    expect(baselineSource).toBeDefined();
    expect(await readFile(join(result.generation.directory, ".asm"), "utf8")).toBe(baselineSource);
    const prg = await readFile(
      join(result.generation.directory, result.generation.primaryArtifact),
    );
    expect(createHash("sha256").update(prg).digest("hex")).toBe(
      "feeed71e9ee02d97b41d1ce6008920fb0f2e9b60144cb08d2434116da932352a",
    );
  } finally {
    check.mockRestore();
    run.mockRestore();
    select.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
