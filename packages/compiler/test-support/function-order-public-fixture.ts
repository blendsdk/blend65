import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildProject } from "../src/services/services.js";

/** Source variants exercise the same movable code without fabricating a layout or certificate. */
export function functionOrderSource(
  front: number,
  kind: "ordinary" | "canonical" | "fill" | "route" | "object" = "ordinary",
): string {
  const stores = (base: number, count: number, first: number) =>
    Array.from(
      { length: count },
      (_, n) => `poke($${(base + n).toString(16)}, ${first + n});`,
    ).join(" ");
  const extra =
    kind === "canonical"
      ? `
function borrow(data:byte[256]):void { poke($C112, data[0]); }`
      : kind === "fill"
        ? `
place(at:$4801) let cells:byte[300];
function clear(data:byte[300]):void { for(let i:word=0;i<300;i+=1){data[i]=$a5;} }`
        : kind === "route"
          ? "let seed:byte=7;let answer:byte=0;"
          : kind === "object"
            ? `
struct Sample { values:byte[8]; first:byte; second:byte; quality:byte; }
function sample():Sample {
 let result:Sample={values:[0,0,0,0,0,0,0,0],first:0,second:0,quality:2};
 result.values[0]=peek($D020);
 return result;
}`
            : "";
  const calls =
    kind === "canonical"
      ? "poke(peekw($C110),42);borrow(buffer);"
      : kind === "fill"
        ? "clear(cells);"
        : kind === "route"
          ? "answer=1<<seed;"
          : kind === "object"
            ? "let received:Sample=sample();poke($D021,received.values[0]);"
            : "";
  const hot =
    kind === "ordinary"
      ? `for(let i:byte=0;i<200;i+=1) {
 if(buffer[i]<128){buffer[i]=buffer[i]+3;}else{buffer[i]=buffer[i]-1;}}`
      : `if(peek($C100)!=0){${stores(0xc400, 12, 31)}}else{poke($C480,99);}`;
  return `module Game;
place(at:$C000) let buffer:byte[256];
function front():void {${stores(0xc200, front, 1)}}
function hot():void {${hot}}
${[1, 2, 3, 4, 5].map((n) => `function f${n}():void{${stores(0xc300 + n * 16, n, 91 + n * 10)}}`).join("\n")}
${extra}
function main():void{${calls}front();hot();f1();f2();f3();f4();f5();}`;
}

/**
 * Keep one real temporary public build alive through its inspection.
 * @param source Complete source module.
 * @param mode Requested optimized mode.
 * @param inspect Assertions against the actual build result.
 * @param boundsCheck Preserve the witness's intended bounds policy.
 * @returns The inspection result, after removing only this fixture's owned output.
 * @example await withFunctionOrderBuild(source, "size", inspect);
 */
export async function withFunctionOrderBuild<T>(
  source: string,
  mode: "size" | "speed" | "balanced",
  inspect: (built: Awaited<ReturnType<typeof buildProject>>) => Promise<T>,
  boundsCheck = false,
): Promise<T> {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "function-order-guard-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), source);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "order-guard",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        assetPaths: [],
        outDir: "out",
        optimization: mode,
        boundsCheck,
        divisionZeroCheck: false,
      }),
    );
    return await inspect(await buildProject({ project }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
