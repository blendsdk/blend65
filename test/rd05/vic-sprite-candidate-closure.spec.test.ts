import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { buildProject } from "@blend65/compiler";
import { describe, expect, it } from "vitest";
import {
  buildProfileSource,
  profileRecord,
  profileRecords,
  readProfileArtifacts,
} from "./profile-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const MODES = ["none", "size", "balanced", "speed"] as const;
const ROOM_DIRECTORY = fileURLToPath(new URL("../../examples/ledge-room/", import.meta.url));

// Unique bytes expose corruption, duplication and truncation in either record,
// including the final byte of each 64-byte frame.
const SPRITE_BYTES = Buffer.from(
  Array.from({ length: 128 }, (_, index) => (19 + index * 73) & 255),
);
const SPRITE_DECLARATION = `const SPRITES: byte[2][64] = [
  [${[...SPRITE_BYTES.subarray(0, 64)].join(", ")}],
  [${[...SPRITE_BYTES.subarray(64)].join(", ")}]
];`;

/** Keep the selector's only use at the named VIC consumer unless a control adds one. */
function spriteSource(body: string, placement = ""): string {
  return `module Game;
${placement}${SPRITE_DECLARATION}
function main(): void {
  c64.vic.setSpritePointer(0, c64.vic.vicSpriteBlock(&SPRITES) + 1);
  ${body}
}
`;
}

// These are ordinary source operations, not a replacement page/tail loop or a
// reordered device trace. Admission must close over their existing lowering.
const MIXED_SOURCE = spriteSource(`
  let cell: word = 0;
  while (cell < 1000) {
    poke($0400 + cell, 32);
    poke($D800 + cell, 1);
    cell = cell + 1;
  }
  let column: word = 0;
  while (column < 40) {
    poke($0720 + column, 160);
    column = column + 1;
  }
  column = 11;
  while (column <= 15) {
    poke($06A8 + column, 160);
    column = column + 1;
  }
  pokew($D400, $2050);
  poke($D405, $04);
  poke($D406, $80);
  poke($D404, $10);
  poke($D418, 15);
  let sample: byte = c64.input.readJoystick2();
  c64.vic.setSpritePosition(0, word(sample), 189);
  c64.video.waitNextFrame();
  poke($D404, $11);
  poke($D404, $10);
`);

const FALLBACK_CONTROLS = [
  {
    name: "a selector also published as an ordinary number",
    source: spriteSource(`
      poke($C000, c64.vic.vicSpriteBlock(&SPRITES) + 1);
    `),
  },
  {
    name: "an expansion-device write outside the admitted device window",
    source: spriteSource("poke($DE00, 1);"),
  },
  {
    name: "a raw-loop counter published outside the loop",
    source: spriteSource(`
      let cell: word = 0;
      while (cell < 1000) {
        poke($0400 + cell, 32);
        poke($D800 + cell, 1);
        cell = cell + 1;
      }
      pokew($C000, cell);
    `),
  },
  {
    name: "a raw loop with an input-dependent, possibly zero step",
    source: spriteSource(`
      let step: word = word(c64.input.readJoystick2());
      let cell: word = 0;
      while (cell < 1000) {
        poke($0400 + cell, 32);
        poke($D800 + cell, 1);
        cell = cell + step;
      }
    `),
  },
];

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;

/** Build byte-identical room inputs only inside this test's disposable project. */
async function buildRoomArtifacts(optimization: (typeof MODES)[number]) {
  const root = await mkdtemp(join(process.env.CODEOPS_TMPDIR ?? tmpdir(), "vic-sprite-closure-"));
  try {
    const manifest = await readFile(join(ROOM_DIRECTORY, "blend65.json"));
    const source = await readFile(join(ROOM_DIRECTORY, "src/room.blend"));
    const project = join(root, "blend65.json");
    const copiedSource = join(root, "src/room.blend");
    await mkdir(join(root, "src"));
    await writeFile(project, manifest);
    await writeFile(copiedSource, source);
    expect(await readFile(project)).toEqual(manifest);
    expect(await readFile(copiedSource)).toEqual(source);
    const built = await buildProject({ project, optimization });
    if (built.kind !== "success") {
      throw new Error(JSON.stringify(built.diagnostics));
    }
    return await readProfileArtifacts(built);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Reconcile the loaded-byte measure with the actual two-byte-header PRG. */
function assertLoadedBytes(artifacts: Artifacts): void {
  const totals = profileRecord(artifacts.costs.totals);
  expect(typeof totals.programBytes).toBe("number");
  expect(totals.programBytes).toBe(artifacts.prg.length - 2);
}

/** Compare cost coordinates only, without treating any extra metadata as a win. */
function closedVector(value: unknown) {
  const vector = profileRecord(value);
  expect(typeof vector.programBytes).toBe("number");
  expect(Number.isInteger(vector.programBytes)).toBe(true);
  expect(vector.programBytes).toBeGreaterThanOrEqual(0);
  expect(vector).toHaveProperty("pathCycles");
  expect(vector).toHaveProperty("resources");
  return {
    programBytes: vector.programBytes,
    pathCycles: vector.pathCycles,
    resources: vector.resources,
  };
}

/**
 * Inspect only the public, fully closed size comparison. A successful build alone
 * does not establish that an optional recipe survived its proof obligations.
 */
function sizeComparison(artifacts: Artifacts) {
  const matches = profileRecords(artifacts.costs.decisions).filter(
    (decision) => decision.id === "size.whole-program",
  );
  expect(matches).toHaveLength(1);
  const decision = profileRecord(matches[0]);
  expect(decision.mode).toBe("size");
  expect(decision.closurePoint).toBe("postLayout");
  expect(typeof decision.baselineCandidateId).toBe("string");
  expect(typeof decision.selectedCandidateId).toBe("string");
  const candidates = profileRecords(decision.candidates);
  const baseline = candidates.filter((candidate) => candidate.id === decision.baselineCandidateId);
  const selected = candidates.filter((candidate) => candidate.id === decision.selectedCandidateId);
  expect(baseline).toHaveLength(1);
  expect(selected).toHaveLength(1);
  const baselineFeasibility = profileRecord(profileRecord(baseline[0]).feasibility);
  const selectedFeasibility = profileRecord(profileRecord(selected[0]).feasibility);
  expect(baselineFeasibility.kind).toBe("feasible");
  expect(selectedFeasibility.kind).toBe("feasible");
  const selectedVector = closedVector(selectedFeasibility.vector);
  expect(selectedVector.programBytes).toBe(artifacts.prg.length - 2);
  return {
    decision,
    candidates,
    baselineVector: closedVector(baselineFeasibility.vector),
  };
}

/** Only the unchanged room requires an unequal cost; equal-cost proofs remain eligible. */
function assertRecipeAdmission(artifacts: Artifacts, requireUnequalVector = false): void {
  const { decision, candidates, baselineVector } = sizeComparison(artifacts);
  const admitted = candidates.filter((candidate) => {
    if (typeof candidate.id !== "string" || candidate.id.endsWith(":canonical")) {
      return false;
    }
    const feasibility = profileRecord(candidate.feasibility);
    return (
      feasibility.kind === "feasible" &&
      (!requireUnequalVector ||
        (candidate.id !== decision.baselineCandidateId &&
          !isDeepStrictEqual(closedVector(feasibility.vector), baselineVector)))
    );
  });
  expect(
    admitted.length,
    requireUnequalVector
      ? "An optimization recipe with an unequal closed vector must be feasible"
      : "An optimization recipe, not only the canonical fallback, must be feasible",
  ).toBeGreaterThan(0);
}

/** Allow either proof to refuse first, but require a rejection tied to this source. */
function assertSourceRejection(artifacts: Artifacts, source: string): void {
  const { decision, candidates } = sizeComparison(artifacts);
  const sourceBytes = Buffer.byteLength(source);
  const rejected = candidates.filter((candidate) => {
    if (candidate.id === decision.baselineCandidateId) return false;
    const feasibility = profileRecord(candidate.feasibility);
    if (feasibility.kind !== "rejected") return false;
    return profileRecords(feasibility.reasons).some((reason) =>
      profileRecords(reason.sourceSites).some((site) => {
        if (typeof site.path !== "string") return false;
        const path = site.path.replaceAll("\\", "/");
        return (
          (path === "game.blend" || path.endsWith("/game.blend")) &&
          typeof site.startByte === "number" &&
          typeof site.endByte === "number" &&
          site.startByte >= 0 &&
          site.startByte <= site.endByte &&
          site.endByte <= sourceBytes
        );
      }),
    );
  });
  expect(rejected.length, "A noncanonical refusal must identify this source").toBeGreaterThan(0);
}

/**
 * Check emitted data against independently supplied source bytes, not another
 * compiler mode. The full second frame must fit in the active bank.
 */
function assertSpriteBytes(artifacts: Artifacts): void {
  expect(artifacts.prg.length).toBeGreaterThan(2);
  const payload = artifacts.prg.subarray(2);
  const offset = payload.indexOf(SPRITE_BYTES);
  expect(offset).toBeGreaterThanOrEqual(0);
  expect(payload.lastIndexOf(SPRITE_BYTES)).toBe(offset);
  const address = artifacts.prg.readUInt16LE(0) + offset;
  expect(address % 64).toBe(0);
  expect(address + SPRITE_BYTES.length).toBeLessThanOrEqual(0x4000);
}

/**
 * Recognize constant pointer delivery, directly or through one ordinary RAM byte.
 * The staged form must reload the exact address just written, with no intervening
 * instruction. This proves the value without requiring the compiler to remove its
 * existing temporary. No general instruction interpretation or control-flow proof
 * is attempted here.
 */
function hasPointerDelivery(payload: Buffer, selector: number, spriteBase: number): boolean {
  const registers = [
    { immediate: 0xa9, store: 0x8d, storeZp: 0x85, load: 0xad, loadZp: 0xa5 },
    { immediate: 0xa2, store: 0x8e, storeZp: 0x86, load: 0xae, loadZp: 0xa6 },
    { immediate: 0xa0, store: 0x8c, storeZp: 0x84, load: 0xac, loadZp: 0xa4 },
  ];
  for (let offset = 0; offset + 5 <= payload.length; offset += 1) {
    for (const producer of registers) {
      if (payload[offset] !== producer.immediate || payload[offset + 1] !== selector) continue;
      const direct = Buffer.from([producer.immediate, selector, producer.store, 0xf8, 0x07]);
      if (payload.subarray(offset, offset + direct.length).equals(direct)) return true;
      const opcode = payload[offset + 2];
      let home: number;
      let store: Buffer;
      if (opcode === producer.store) {
        home = payload.readUInt16LE(offset + 3);
        store = payload.subarray(offset + 2, offset + 5);
      } else if (opcode === producer.storeZp) {
        home = payload.readUInt8(offset + 3);
        store = payload.subarray(offset + 2, offset + 4);
      } else {
        continue;
      }
      // Ports, ROM and I/O are not ordinary staging memory. A temporary must
      // neither overwrite the sprite pointer nor alter either immutable frame.
      const ordinaryRam = home >= 2 && (home < 0xa000 || (home >= 0xc000 && home < 0xd000));
      if (!ordinaryRam || home === 0x07f8 || (home >= spriteBase && home < spriteBase + 128)) {
        continue;
      }
      for (const consumer of registers) {
        const reloads = [[consumer.load, home & 255, home >> 8]];
        if (home < 256) reloads.push([consumer.loadZp, home]);
        for (const reload of reloads) {
          const staged = Buffer.from([
            producer.immediate,
            selector,
            ...store,
            ...reload,
            consumer.store,
            0xf8,
            0x07,
          ]);
          if (payload.subarray(offset, offset + staged.length).equals(staged)) return true;
        }
      }
    }
  }
  return false;
}

/** Check the delivered selector and the actual bytes selected from its placed frame. */
function assertPlacedPointer(artifacts: Artifacts, base: number, selector: number): void {
  assertSpriteBytes(artifacts);
  const origin = artifacts.prg.readUInt16LE(0);
  const payload = artifacts.prg.subarray(2);
  expect(origin + payload.indexOf(SPRITE_BYTES)).toBe(base);
  expect(
    hasPointerDelivery(payload, selector, base),
    "The emitted pointer must select the second frame, directly or through a matching RAM temporary",
  ).toBe(true);
  const fetchedAddress = selector * 64;
  expect(fetchedAddress).toBe(base + 64);
  const frameOffset = fetchedAddress - origin;
  expect(payload.subarray(frameOffset, frameOffset + 64)).toEqual(SPRITE_BYTES.subarray(64));
}

describe("public VIC sprite candidate closure", () => {
  it.each([
    { placement: "$0C00", base: 0x0c00, selector: 0x31 },
    { placement: "$0F00", base: 0x0f00, selector: 0x3d },
  ])(
    "selects the second frame at explicit placement $placement in size mode",
    async ({ placement, base, selector }) => {
      const source = spriteSource("", `place(at: ${placement}) `);
      const artifacts = await buildProfileSource(source, PROFILE, "size");
      assertLoadedBytes(artifacts);
      assertPlacedPointer(artifacts, base, selector);
    },
    120_000,
  );

  it.each(MODES)(
    "preserves the unchanged public Ledge Room project in %s mode",
    async (optimization) => {
      const artifacts = await buildRoomArtifacts(optimization);
      assertLoadedBytes(artifacts);
      if (optimization === "size") assertRecipeAdmission(artifacts, true);
    },
    120_000,
  );

  const fixtures = [
    { name: "pure field consumer", source: spriteSource(""), admits: true },
    { name: "bounded ordered mixed devices", source: MIXED_SOURCE, admits: true },
    ...FALLBACK_CONTROLS.map((control) => ({ ...control, admits: false })),
  ];
  for (const fixture of fixtures) {
    it.each(MODES)(
      `${fixture.name}: preserves bytes and closes admission or fallback in %s mode`,
      async (optimization) => {
        const artifacts = await buildProfileSource(fixture.source, PROFILE, optimization);
        assertLoadedBytes(artifacts);
        assertSpriteBytes(artifacts);
        // Other sound recipes may still compete; no particular winner or first
        // rejection text is required.
        if (optimization === "size") {
          if (fixture.admits) assertRecipeAdmission(artifacts);
          else assertSourceRejection(artifacts, fixture.source);
        }
      },
      120_000,
    );
  }
});
