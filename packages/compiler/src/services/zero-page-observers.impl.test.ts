import { beforeAll, describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { closedRoom, zeroPageRoomSource } from "../../test-support/zero-page-room-fixture.js";
import { bindingLabel, machineInstruction } from "../machine/lower-control.js";
import type { MachineInstruction } from "../machine/machine-types.js";
import { tryActorPublicationCandidates } from "./size-actor-publication.js";
import { tryByteUnitUpdateCandidates } from "./size-byte-unit-updates.js";
import { validateActorPublication } from "./size-observer-actor-publication.js";
import { validateOriginalC64Effects } from "./size-observer-c64-effects.js";
import { validateInputGuardDelivery } from "./size-observer-input-guards.js";
import type { FinalObserverInput } from "./size-observers.js";
import { validateSizeObservers } from "./size-observers.js";

type Room = ReturnType<typeof closedRoom>;
type Layout = FinalObserverInput["candidate"]["shared"]["layout"];

/** The machine label of one of the Room's module variables. */
function label(room: Room, name: string): string {
  const global = room.checked.program.semantic.globals.find(
    (row) => row.name?.replace(/^Game\./u, "") === name,
  );
  if (global === undefined) throw new Error(`Missing the Room's ${name}`);
  return bindingLabel("global", global.id);
}

/** Rewrite the reference layout, the candidate layout, or both. */
function withLayouts(
  room: Room,
  edit: (layout: Layout) => Layout,
  which: "reference" | "candidate" | "both" = "both",
): Room {
  const { reference, candidate } = room;
  return {
    ...room,
    reference:
      which === "candidate"
        ? reference
        : { ...reference, shared: { ...reference.shared, layout: edit(reference.shared.layout) } },
    candidate:
      which === "reference"
        ? candidate
        : { ...candidate, shared: { ...candidate.shared, layout: edit(candidate.shared.layout) } },
  };
}

/** Move one module variable to another single byte. */
const relocate = (id: string, start: number) => (layout: Layout) => ({
  ...layout,
  intervals: layout.intervals.map((row) => (row.id === id ? { ...row, start, end: start } : row)),
});

/** Rewrite the instructions of the startup entry block. */
const startup =
  (edit: (instructions: readonly MachineInstruction[]) => readonly MachineInstruction[]) =>
  (layout: Layout) => {
    const [entry, ...rest] = layout.program.startup.blocks;
    if (entry === undefined) throw new Error("Missing the startup entry");
    return {
      ...layout,
      program: {
        ...layout.program,
        startup: {
          ...layout.program.startup,
          blocks: [{ ...entry, instructions: edit(entry.instructions) }, ...rest],
        },
      },
    };
  };

/**
 * The same closed candidate, observed for a program that also writes one byte
 * through a constant address. The observers read the program from two places,
 * so both carry the extra function.
 */
function withPoke(room: Room, address: number): Room {
  const { checked: other } = effectFixture(
    `module Game;\nfunction alias(): void { poke(${address}, 1); }\nfunction main(): void { alias(); }`,
  );
  const alias = other.program.semantic.functions.find(({ name }) => name === "Game.alias");
  if (alias === undefined) throw new Error("Missing the aliasing function");
  const program = {
    ...room.checked.program,
    semantic: {
      ...room.checked.program.semantic,
      functions: [...room.checked.program.semantic.functions, alias],
    },
  };
  const { lowered } = room.candidate;
  const selection = lowered.program.storageSelection;
  if (selection === undefined) throw new Error("Missing the size selection");
  return {
    ...room,
    checked: { ...room.checked, program },
    candidate: {
      ...room.candidate,
      lowered: {
        ...lowered,
        program: {
          ...lowered.program,
          storageSelection: {
            ...selection,
            sourceFacts: { ...selection.sourceFacts, program },
          },
        },
      },
    },
  };
}

const STARTUP = "The selected program changes the executed C64 startup";
const STALE_INPUTS =
  "Direct sprite publication inputs are not ordinary RAM outside the stock screen";

describe("startup stores into lent zero page", () => {
  let room: Room;
  beforeAll(() => {
    room = closedRoom(zeroPageRoomSource, "publication");
  });

  /** The startup check's verdict, separate from the device checks that follow it. */
  const startupFails = (input: Room) =>
    validateOriginalC64Effects(input, new Set(), new Set())?.reason === STARTUP;

  it("authenticates the zero-page initializer stores of the unchanged startup", () => {
    expect(validateSizeObservers(room).kind).toBe("complete");
    expect(startupFails(room)).toBe(false);
  });

  it("refuses a store when a later startup instruction touches the same byte", () => {
    const read = (address: number) =>
      machineInstruction(room.checked.profile.cpu, "lda", "zero-page", {
        kind: "absolute",
        value: address,
      });
    // `feet` lives at $03; $10 is lent but holds nothing.
    expect(
      startupFails(
        withLayouts(
          room,
          startup((rows) => [...rows, read(0x03)]),
        ),
      ),
    ).toBe(true);
    expect(
      startupFails(
        withLayouts(
          room,
          startup((rows) => [...rows, read(0x10)]),
        ),
      ),
    ).toBe(false);
  });

  it("refuses a store in front of the original startup's own save of that byte", () => {
    // The selected startup has no saves, so only the original one shows the later access.
    const feet = label(room, "feet");
    const storeFirst = startup((rows) => {
      const at = rows.findIndex(
        ({ opcode, operand }) =>
          opcode === "sta" && operand?.kind === "label" && operand.label === feet,
      );
      expect(rows[at - 1]?.opcode).toBe("lda");
      return [...rows.slice(at - 1, at + 1), ...rows.slice(0, at - 1), ...rows.slice(at + 1)];
    });
    expect(startupFails(withLayouts(room, storeFirst))).toBe(true);
  });

  it("initializes zero page only with stores", () => {
    const asLoad = (name: string) =>
      startup((rows) =>
        rows.map((row) =>
          row.opcode === "sta" && row.operand?.kind === "label" && row.operand.label === name
            ? machineInstruction(room.checked.profile.cpu, "lda", row.mode, row.operand)
            : row,
        ),
      );
    expect(startupFails(withLayouts(room, asLoad(label(room, "feet"))))).toBe(true);
    expect(startupFails(withLayouts(room, asLoad(label(room, "animationFrame"))))).toBe(false);
  });

  it("refuses a store outside the zero-page window the profile lends", () => {
    const feet = label(room, "feet");
    expect(startupFails(withLayouts(room, relocate(feet, 0x01)))).toBe(true);
    expect(startupFails(withLayouts(room, relocate(feet, 0x10)))).toBe(false);
  });

  it("checks the selected startup's own homes as well as the original ones", () => {
    const feet = label(room, "feet");
    const moved = (start: number) =>
      startupFails(withLayouts(room, relocate(feet, start), "candidate"));
    expect(moved(0x01)).toBe(true);
    // `enemyColumn` lives at $04 and startup stores it after `feet`.
    expect(moved(0x04)).toBe(true);
    expect(moved(0x10)).toBe(false);
  });
});

describe("direct sprite publication of zero-page inputs", () => {
  let room: Room;
  beforeAll(() => {
    room = closedRoom(zeroPageRoomSource, "publication");
  });

  it("accepts inputs in the lent zero page", () => {
    expect(validateActorPublication(room)).toBeNull();
  });

  it("refuses an input that a constant poke reaches, not one beside it", () => {
    expect(validateActorPublication(withPoke(room, 0x02))).not.toBeNull();
    expect(validateActorPublication(withPoke(room, 0x06))).toBeNull();
  });

  it("checks each layout's input home where that layout placed it", () => {
    const moved = withLayouts(
      withPoke(room, 0x06),
      relocate(label(room, "playerColumn"), 0x06),
      "reference",
    );
    expect(validateActorPublication(moved)?.reason).toBe(STALE_INPUTS);
  });

  it("refuses an input home in neither the lent zero page nor admitted RAM", () => {
    const moved = withLayouts(room, relocate(label(room, "playerColumn"), 0x0300));
    expect(validateActorPublication(moved)?.reason).toBe(STALE_INPUTS);
  });
});

describe("saved-input guards with a zero-page column", () => {
  let room: Room;
  beforeAll(() => {
    room = closedRoom(zeroPageRoomSource, "input-guards");
  });

  it("accepts the column in the lent zero page", () => {
    expect(validateInputGuardDelivery(room)).toBeNull();
  });

  it("refuses the column when a constant poke reaches it, not when one is beside it", () => {
    expect(validateInputGuardDelivery(withPoke(room, 0x02))?.kind).toBe("rejected");
    expect(validateInputGuardDelivery(withPoke(room, 0x06))).toBeNull();
  });

  it("refuses a column in neither the lent zero page nor admitted RAM", () => {
    const moved = withLayouts(room, relocate(label(room, "playerColumn"), 0x0300), "candidate");
    expect(validateInputGuardDelivery(moved)?.kind).toBe("rejected");
  });
});

describe("raw accesses only known at run time", () => {
  it("refuse a zero-page Room candidate that writes through a run-time address", () => {
    // The plain-byte predicate ignores such accesses; the raw-access observer
    // refuses them before any rewrite that relies on the predicate is kept.
    const enable = "  poke(VIC_SPRITE_ENABLE, 3);\n";
    if (!zeroPageRoomSource.includes(enable)) throw new Error("Missing the sprite enable");
    const source = zeroPageRoomSource
      .replace("let enemyMovingRight", "let pokeTarget: word = $0002;\nlet enemyMovingRight")
      .replace(enable, `${enable}  poke(pokeTarget, START_COLUMN);\n`);
    expect(() => closedRoom(source, "publication")).toThrow(
      "Raw address has no proved ordinary-RAM envelope",
    );
  });
});

describe("size rewrites chained from a zero-page Room", () => {
  /** Byte sizes of the candidates that closed, and the outcome kind of the rest. */
  const outcomes = (results: ReturnType<typeof tryByteUnitUpdateCandidates>) =>
    results
      .map((result) => (result.kind === "complete" ? result.value.cost.programBytes : result.kind))
      .join(", ");

  it("offers direct publication of zero-page inputs after the saved-input guards", () => {
    const room = closedRoom(zeroPageRoomSource, "input-guards");
    const results = tryActorPublicationCandidates(
      room.closed,
      room.checked,
      room.reference,
      room.optimizationFacts,
    );
    expect(results.some(({ kind }) => kind === "complete")).toBe(true);
  });

  it("selects unit updates of zero-page bytes after the direct publication", () => {
    const room = closedRoom(zeroPageRoomSource, "publication");
    const results = tryByteUnitUpdateCandidates(
      room.closed,
      room.checked,
      room.reference,
      room.optimizationFacts,
    );
    const [closed] = results.flatMap((result) =>
      result.kind === "complete" ? [result.value] : [],
    );
    if (closed === undefined) throw new Error(`No update candidate closed: ${outcomes(results)}`);
    // The sprite block starts on a 64-byte boundary, so a few saved bytes may only become fill.
    expect(closed.cost.programBytes).toBeLessThanOrEqual(room.closed.cost.programBytes);
    const codeBytes = ({ intervals }: Layout) =>
      intervals
        .filter(({ kind }) => kind === "code")
        .reduce((sum, { start, end }) => sum + end - start + 1, 0);
    expect(codeBytes(closed.shared.layout)).toBeLessThan(codeBytes(room.closed.shared.layout));
    const hot = new Set(
      ["playerColumn", "feet", "enemyColumn", "jumpSteps"].map((name) => label(room, name)),
    );
    // The updates take the register form, LDX/INX/STX, in zero-page mode.
    const registerStores = (layout: Layout) =>
      layout.program.functions.flatMap(({ blocks }) =>
        blocks.flatMap(({ instructions }) =>
          instructions.filter(
            ({ opcode, mode, operand }) =>
              opcode === "stx" &&
              mode === "zero-page" &&
              operand?.kind === "label" &&
              hot.has(operand.label),
          ),
        ),
      );
    expect(registerStores(room.closed.shared.layout)).toHaveLength(0);
    expect(registerStores(closed.shared.layout).length).toBeGreaterThan(0);
  });
});
