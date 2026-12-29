import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import { readProfileArtifacts, withProfileProject } from "../rd05/profile-fixture.js";
import { sourceLibraryProfiles } from "../rd05/source-library-fixture.js";
import { storesTo } from "./instruction-walk-support.js";

/**
 * A `balanced` build leaves out code that can only follow an endless loop,
 * like the `size` and `speed` builds checked beside the other endless-main
 * cases. `balanced` keeps the unoptimized build unless another one is no worse
 * in every respect, so this holds only once the build without the dead code is
 * shown to be no worse; it is kept apart for that reason.
 *
 * The same program without the dead statements is the yardstick: the build
 * may not store to $D021, which only the dead statements do, more often than
 * that program, and may not be longer.
 */

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

/** Build in `balanced` for the requested machine. */
function build(source: string, profile: string): Promise<Artifacts> {
  return withProfileProject(source, profile, async (project) => {
    const built = await buildProject({ project, optimization: "balanced" });
    if (built.kind !== "success")
      throw new Error(`${profile} balanced: ${JSON.stringify(built.diagnostics)}`);
    const artifacts = await readProfileArtifacts(built);
    expect(artifacts.memory.profileId).toBe(profile);
    return artifacts;
  });
}

const game = (body: string) => `module Game;\nplace(at: $C100) let out: byte[4];\n${body}`;

/** Border colours 0, 1 and 2, then an endless loop; the statements after it can never run. */
const DEAD_TAIL = game(`function main(): void {
  let n: byte = 0;
  while (true) {
    if (n < 3) { poke($D020, n); n += 1; }
  }
  poke($D021, 5);
  out[0] = n;
}`);
const NO_TAIL = DEAD_TAIL.replace("  poke($D021, 5);\n  out[0] = n;\n", "");

describe.each(sourceLibraryProfiles)("an endless main on %s", (profile) => {
  it("leaves the statements after an endless loop out of the balanced image", async () => {
    const [tail, none] = await Promise.all([build(DEAD_TAIL, profile), build(NO_TAIL, profile)]);
    // Start-up may store to the same register, so only a store the tail adds is refused.
    expect(storesTo(tail, 0xd021), "stores to $D021").toBe(storesTo(none, 0xd021));
    expect(tail.prg.length).toBeLessThanOrEqual(none.prg.length);
  }, 120_000);
});
