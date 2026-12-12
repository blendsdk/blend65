import { createHash } from "node:crypto";
import { buildProject } from "@blend65/compiler";
import { expect, test } from "vitest";
import {
  profileRecord,
  readProfileArtifacts,
  withProfileProject,
} from "../rd05/profile-fixture.js";
import { linkedRoutine } from "./call-linkage-support.js";
import { cost, globalAddress } from "./emitted-routine-support.js";

const TARGET = "c64-pal-prg-kernal-6581";
const MAIN = "src/game.blend::Game.main";
const DECLARATION = "let column: byte = ordinal >> 3;";
const NONE_SHA256 =
  "731ec29c70acc7e004d46cee3fb964dfd64d32d83ac55a8569794486d3582dcc";

const SOURCE = `module Game;
let data: byte[8] = [;0];
let seed: byte = 7;
let stop: byte = 0;
function touch(): void { stop += 1; }
function main(): void {
  for (let i: word = 0; i < 8; i += 1) { data[i] = byte(i); }
  let ordinal: byte = seed;
  if (ordinal >= 64) { return; }
  let column: byte = ordinal >> 3;
  touch();
  data[column] = 42;
}
`;

type Artifacts = Awaited<ReturnType<typeof readProfileArtifacts>>;
type Row = ReturnType<typeof profileRecord>;
type Optimization = "balanced" | "size" | "speed" | "none";
/** A half-open interval of machine addresses. */
type PcRange = { start: number; end: number };

/** Build the exact witness and read artifacts from that successful generation. */
async function buildWitness(optimization: Optimization, boundsChecks: boolean) {
  return withProfileProject(SOURCE, TARGET, async (project) => {
    const built = await buildProject({ project, optimization, boundsChecks });
    if (built.kind !== "success")
      throw new Error(JSON.stringify(built.diagnostics));
    return readProfileArtifacts(built);
  });
}

/** Read a public table without filtering or changing its index order. */
function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) throw new TypeError("Expected an artifact table");
  return value.map(profileRecord);
}

/** Resolve artifact indexes against their original table, rejecting dangling references. */
function references(value: unknown, table: readonly Row[]): Row[] {
  if (!Array.isArray(value)) throw new TypeError("Expected artifact indexes");
  return value.map((index: unknown) => {
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0)
      throw new TypeError("Expected a nonnegative artifact index");
    const row = table[index];
    if (row === undefined) throw new Error(`No artifact row at index ${index}`);
    return row;
  });
}

/** Require exactly one match so a duplicate cannot hide behind the first row. */
function only<T>(matches: readonly T[], label: string): T {
  const first = matches[0];
  if (matches.length !== 1 || first === undefined)
    throw new Error(`Expected one ${label}; found ${matches.length}`);
  return first;
}

/** Read an inclusive start and exclusive end from a public debug range. */
function machineRange(row: Row): PcRange {
  const { start, end } = profileRecord(row.machine);
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start
  )
    throw new TypeError("Expected a nonempty machine address range");
  return { start, end };
}

/** Locate the actual instruction bytes in main and return the PCs where Y must be live. */
function expectRegisterWindow(artifacts: Artifacts, ranges: readonly Row[]) {
  expect
    .soft(artifacts.prg.length, "complete PRG, including its load address")
    .toBeLessThanOrEqual(229);
  const main = linkedRoutine(artifacts, "main");
  const touch = linkedRoutine(artifacts, "touch").entry;
  const data = globalAddress(main.labels, "data");
  const mainFunction = only(
    rows(artifacts.debug.functions).filter((row) => row.qualifiedName === MAIN),
    "debug function for main",
  );
  const entry = only(
    rows(mainFunction.entryVariants),
    "entry variant for main",
  );
  const codeRanges = references(entry.rangeIndexes, ranges).map(machineRange);
  expect(codeRanges, "serialized ranges for main").not.toHaveLength(0);
  const start = Math.min(...codeRanges.map((range) => range.start));
  const end = Math.max(...codeRanges.map((range) => range.end));
  expect(start, "debug start agrees with the resolved main label").toBe(
    main.entry,
  );

  const loadAddress = artifacts.prg.readUInt16LE(0);
  const payload = artifacts.prg.subarray(2);
  expect(start).toBeGreaterThanOrEqual(loadAddress);
  expect(end - loadAddress).toBeLessThanOrEqual(payload.length);
  const mainBytes = payload.subarray(start - loadAddress, end - loadAddress);
  const window = Buffer.from([
    0xa8, // TAY
    0x20,
    touch & 0xff,
    touch >> 8, // JSR touch
    0xa9,
    0x2a, // LDA #42
    0x99,
    data & 0xff,
    data >> 8, // STA data,Y
  ]);
  const offset = mainBytes.indexOf(window);
  expect(
    offset,
    "TAY; JSR touch; LDA #42; STA data,Y in main",
  ).toBeGreaterThanOrEqual(0);
  expect(
    mainBytes.indexOf(window, offset + 1),
    "no second copy of the window",
  ).toBe(-1);

  const transferAndCall = main.decoded.flatMap(
    ({ instruction: transfer }, index) => {
      const call = main.decoded[index + 1]?.instruction;
      const load = main.decoded[index + 2]?.instruction;
      const store = main.decoded[index + 3]?.instruction;
      if (
        transfer.mnemonic !== "tay" ||
        transfer.mode !== "implied" ||
        call?.mnemonic !== "jsr" ||
        call.mode !== "absolute" ||
        call.address !== touch ||
        load?.mnemonic !== "lda" ||
        load.mode !== "immediate" ||
        load.immediate !== 42 ||
        store?.mnemonic !== "sta" ||
        store.mode !== "absoluteIndexed" ||
        store.index !== "y" ||
        store.address !== data
      )
        return [];
      const previous = main.decoded[index - 1]?.instruction;
      const hasDirectStore =
        previous?.mnemonic === "sta" &&
        (previous.mode === "zeroPage" || previous.mode === "absolute");
      expect
        .soft(
          hasDirectStore,
          "the final LSR leaves column in A; no direct STA is needed before TAY",
        )
        .toBe(false);
      const transferCost = cost(transfer);
      const callCost = cost(call);
      return [
        {
          bytes: transferCost.bytes + callCost.bytes,
          cycles: transferCost.cycles + callCost.cycles,
        },
      ];
    },
  );
  expect(
    transferAndCall,
    "transfer and JSR only, without time spent in touch",
  ).toEqual([{ bytes: 4, cycles: 8 }]);

  const tay = start + offset;
  return {
    start: tay + 1,
    end: tay + window.length,
    entries: [tay + 1, tay + 4, tay + 6],
  };
}

/** Match the source declaration, then prove its only available location is Y in main. */
function expectColumnDebug(
  artifacts: Artifacts,
  ranges: readonly Row[],
  window: PcRange & { entries: readonly number[] },
) {
  const column = only(
    rows(artifacts.debug.symbols).filter((row) => {
      if (row.kind !== "local" || row.type !== "byte" || row.scope !== MAIN)
        return false;
      const origin = profileRecord(row.origin);
      if (origin.kind !== "source") return false;
      const { startByte, endByte } = profileRecord(origin.span);
      // The witness is ASCII, so its byte offsets are also string offsets.
      return (
        typeof startByte === "number" &&
        typeof endByte === "number" &&
        Number.isSafeInteger(startByte) &&
        Number.isSafeInteger(endByte) &&
        startByte >= 0 &&
        endByte <= SOURCE.length &&
        SOURCE.slice(startByte, endByte) === DECLARATION
      );
    }),
    "source symbol for column",
  );
  const yRanges: PcRange[] = [];
  const locations = references(
    column.locationIndexes,
    rows(artifacts.debug.locations),
  );
  for (const location of locations) {
    const availability = profileRecord(location.availability);
    const unavailable = availability.kind === "unavailable";
    if (!unavailable) {
      expect(
        availability,
        "column has one register piece and no memory piece",
      ).toMatchObject({
        kind: "available",
        pieces: [
          { kind: "register", register: "Y", valueOffset: 0, byteLength: 1 },
        ],
      });
    }
    for (const row of references(location.liveRangeIndexes, ranges)) {
      const range = machineRange(row);
      if (unavailable) {
        expect(range.end <= window.start || range.start >= window.end).toBe(
          true,
        );
      } else {
        expect(
          range.start,
          "Y is not live until TAY has run",
        ).toBeGreaterThanOrEqual(window.start);
        expect(
          range.end,
          "Y does not extend past the indexed STA",
        ).toBeLessThanOrEqual(window.end);
        if ("contextIndex" in row)
          expect(location.contextIndex).toBe(row.contextIndex);
        yRanges.push(range);
      }
    }
  }
  for (const pc of window.entries) {
    expect(
      yRanges.some(({ start, end }) => start <= pc && pc < end),
      `column is in Y on entry to instruction at $${pc.toString(16)}`,
    ).toBe(true);
  }

  const prefix = `${MAIN}::`;
  const qualifiedName = column.qualifiedName;
  if (typeof qualifiedName !== "string" || !qualifiedName.startsWith(prefix))
    throw new Error(
      "Column's qualified name does not identify its storage request",
    );
  const requestId = qualifiedName.slice(prefix.length);
  expect(requestId).not.toBe("");
  expect(
    rows(artifacts.memory.intervals).map(
      (interval) => profileRecord(interval.origin).identity,
    ),
    "no allocated memory interval for column's source storage request",
  ).not.toContain(requestId);
}

for (const boundsChecks of [false, true]) {
  for (const optimization of ["size", "speed"] as const) {
    test(`${optimization}, bounds checks ${boundsChecks}: column stays in Y across touch`, async () => {
      const artifacts = await buildWitness(optimization, boundsChecks);
      const ranges = rows(artifacts.debug.ranges);
      const window = expectRegisterWindow(artifacts, ranges);
      expectColumnDebug(artifacts, ranges, window);
    });
  }

  test(`balanced, bounds checks ${boundsChecks}: retains direct column storage without a proved timing win`, async () => {
    const artifacts = await buildWitness("balanced", boundsChecks);
    const reference = await buildWitness("none", boundsChecks);
    expect(artifacts.prg).toEqual(reference.prg);
    expect(createHash("sha256").update(artifacts.prg).digest("hex")).toBe(NONE_SHA256);
  });

  test(`none, bounds checks ${boundsChecks}: preserves the canonical PRG`, async () => {
    const { prg } = await buildWitness("none", boundsChecks);
    expect(createHash("sha256").update(prg).digest("hex")).toBe(NONE_SHA256);
  });
}
