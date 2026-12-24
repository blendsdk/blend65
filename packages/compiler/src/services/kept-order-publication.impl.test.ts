import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "./services.js";
import * as shared from "./shared-storage.js";
import { PROTECTED_ORDER_REFUSAL } from "./size-observer-protected-writes.js";
import * as observers from "./size-observers.js";

/** A record whose build closes only against the reference that kept the order. */
const SOURCE = `module Game;
struct T{x:byte;y:byte;}
function show(s:T):void{poke($C200,s.x);poke($C201,s.y);}
function main():void{
let p:T={x:peek($C300),y:peek($C301)};poke($C204,peek(peekw($C110)));show(p);
}`;

/** Build the source once through the public service. */
async function build() {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "kept-order-pub-"));
  try {
    await mkdir(join(root, "src"));
    await writeFile(join(root, "src/game.blend"), SOURCE);
    const project = join(root, "blend65.json");
    await writeFile(
      project,
      JSON.stringify({
        schemaVersion: 1,
        name: "kept-order-publication",
        sourceRoot: "src",
        entry: "Game",
        target: "c64-pal-prg-kernal-6581",
        outDir: "out",
        optimization: "size",
        boundsCheck: false,
        divisionZeroCheck: false,
      }),
    );
    const result = await buildProject({ project });
    expect(result.kind, JSON.stringify(result.diagnostics)).toBe("success");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the published build of a retried recipe", () => {
  it("should be judged after selection against the reference it was proved against", async () => {
    // The function-order step judges a changed layout with the observers and
    // the reference of the selected build. Here it is asked to judge the
    // published layout itself, which must close against that same reference.
    const judged: boolean[] = [];
    vi.spyOn(shared, "tryPlacedFunctionOrder").mockImplementation(
      (original, _symbolic, _binder, _profile, accept) => {
        judged.push(accept(original));
        return undefined;
      },
    );
    await build();
    expect(judged).toEqual([true]);
  });

  it("should be refused by the order check once, and never again after the retry", async () => {
    const validate = observers.validateSizeObservers;
    const refusals: string[] = [];
    vi.spyOn(observers, "validateSizeObservers").mockImplementation((input) => {
      const result = validate(input);
      if (result.kind === "rejected" && result.reason === PROTECTED_ORDER_REFUSAL)
        refusals.push(result.reason);
      return result;
    });
    await build();
    // Only the first build of the recipe is refused. A later step starting from
    // the retried build carries its mark and is not refused and retried again.
    expect(refusals).toHaveLength(1);
  });
});
