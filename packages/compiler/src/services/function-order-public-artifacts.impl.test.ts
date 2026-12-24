import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { validateCostsEvidence } from "../artifacts/evidence.js";
import { isEvidenceRecord } from "../artifacts/evidence-validation.js";
import { buildProject } from "./services.js";

/** Ordinary source whose original hot routine crosses a page in the selected build. */
function source() {
  const stores = (base: number, count: number, first: number) =>
    Array.from(
      { length: count },
      (_, n) => `poke($${(base + n).toString(16)}, ${first + n});`,
    ).join(" ");
  return `module Game;
place(at: $C000) let buffer: byte[256];
function front():void { ${stores(0xc200, 14, 1)} }
function hot():void { for(let i:byte=0;i<200;i+=1) {
 if(buffer[i]<128){buffer[i]=buffer[i]+3;}else{buffer[i]=buffer[i]-1;} } }
${[1, 2, 3, 4, 5].map((n) => `function f${n}():void { ${stores(0xc300 + n * 16, n, 91 + n * 10)} }`).join("\n")}
function main():void{front();hot();f1();f2();f3();f4();f5();}`;
}

it("publishes placement evidence matching linked labels and physical branch bytes, leaving none unchanged", async () => {
  const root = await mkdtemp(
    join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "function-order-artifacts-"),
  );
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source());
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "order-artifacts",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        assetPaths: [],
        outDir: "out",
        optimization: "none",
      }),
    );
    let none: Buffer | undefined;
    for (const optimization of ["none", "size", "speed", "none"] as const) {
      const built = await buildProject({ project, optimization });
      if (built.kind !== "success") throw new Error(JSON.stringify(built.diagnostics));
      const directory = built.generation.directory;
      const costs = validateCostsEvidence(await readFile(join(directory, ".costs.json")));
      if (costs.kind !== "complete") throw new Error(costs.diagnostic);
      const prg = await readFile(join(directory, built.generation.primaryArtifact));
      if (optimization === "none") {
        expect(costs.value.decisions).toEqual([]);
        if (none) expect(prg).toEqual(none);
        none = prg;
        continue;
      }
      const decision = costs.value.decisions[0]!;
      const proof = decision.functionOrder;
      if (!isEvidenceRecord(proof) || !Array.isArray(proof.fasterBranches))
        throw new Error("Expected an actual selected placement, not a vacuous artifact check");
      const files = await readdir(directory);
      const labelFile = files.find((name) => name.endsWith(".labels"));
      if (!labelFile) throw new Error("Missing public linked label file");
      const labels = new Map(
        [
          ...String(await readFile(join(directory, labelFile))).matchAll(
            /^\s*(\S+)\s*=\s*\$([0-9a-f]+)/gimu,
          ),
        ].map((match) => {
          const suffix = /_([0-9a-f]+)$/iu.exec(match[1]!);
          const identity = suffix ? Buffer.from(suffix[1]!, "hex").toString("utf8") : match[1]!;
          return [identity, Number.parseInt(match[2]!, 16)] as const;
        }),
      );
      const load = prg.readUInt16LE(0);
      for (const edge of proof.fasterBranches) {
        if (!isEvidenceRecord(edge)) throw new Error("Invalid branch evidence");
        const address = Number(edge.afterAddress);
        const block = labels.get(String(edge.blockLabel));
        expect(block).toBeDefined();
        expect(address).toBeGreaterThanOrEqual(block!);
        const offset = address - load + 2;
        const opcodes: Readonly<Record<string, number>> = {
          bcc: 0x90,
          bcs: 0xb0,
          beq: 0xf0,
          bne: 0xd0,
          bmi: 0x30,
          bpl: 0x10,
          bvc: 0x50,
          bvs: 0x70,
        };
        expect(prg[offset]).toBe(opcodes[String(edge.opcode)]);
        const target = address + 2 + prg.readInt8(offset + 1);
        expect(target).toBe(edge.afterTarget);
        expect((address + 2) >>> 8).toBe(target >>> 8);
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120000);
