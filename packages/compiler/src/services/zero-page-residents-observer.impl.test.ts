import { beforeAll, describe, expect, it } from "vitest";
import { spriteSuffixCostFixture } from "../../test-support/sprite-suffix-cost-fixture.js";
import { roomSource } from "../../test-support/actor-publication-fixture.js";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindingLabel, machineInstruction } from "../machine/lower-control.js";
import type { FinalObserverInput } from "./size-observers.js";
import {
  releasedToResident,
  validateZeroPageResidents,
} from "./size-observer-zero-page-residents.js";
import { chooseZeroPageResidents } from "./size-zero-page-residents.js";

const chain =
  ":frame-register-state:tight-bodies:memory-unit-updates:call-first-comparisons:actor-publication-reads:held-value-forms";

let fixture: ReturnType<typeof spriteSuffixCostFixture>;
let input: FinalObserverInput;
beforeAll(() => {
  fixture = spriteSuffixCostFixture(roomSource.replace(/^module Game;/mu, "module Room;"));
  const closed = fixture.frameCandidate(`${chain}:zero-page-residents:sprite-between-bodies`);
  input = {
    checked: fixture.checked,
    reference: fixture.reference,
    candidate: { lowered: closed.pipeline.lowered, shared: closed.shared },
  };
}, 120_000);

/** The Room global a label belongs to, by its short name. */
const checked = () => fixture.checked;
const nameOf = (global: Parameters<typeof bindingLabel>[1]) =>
  fixture.checked.program.semantic.globals
    .find(({ id }) => bindingLabel("global", id) === bindingLabel("global", global))
    ?.name?.split(".")
    .at(-1);

type Shared = FinalObserverInput["candidate"]["shared"];

/** The same input with one part of the final shared closure replaced. */
function withShared(change: (shared: Shared) => Partial<Shared>): FinalObserverInput {
  const shared: Shared = { ...input.candidate.shared, ...change(input.candidate.shared) };
  return { ...input, candidate: { ...input.candidate, shared } };
}
describe("choosing zero-page residents", () => {
  it("moves the four hottest Room bytes into the four released borrowed bytes", () => {
    const winner = fixture.frameCandidate(`${chain}:sprite-between-bodies`);
    const residents = chooseZeroPageResidents(winner, fixture.checked);
    expect(residents.map(({ global, address }) => [nameOf(global), address])).toEqual([
      ["playerColumn", 0x06],
      ["feet", 0x07],
      ["enemyColumn", 0x09],
      ["jumpSteps", 0x0b],
    ]);
    for (const { released } of residents) expect(released).toHaveLength(1);
  });

  it("offers nothing to a program that may restore BASIC zero page", () => {
    const winner = fixture.frameCandidate(`${chain}:sprite-between-bodies`);
    const { omitDeadRestore: _omitted, ...facts } = winner.plan.sourceFacts;
    const returning = { ...winner, plan: { ...winner.plan, sourceFacts: facts } };
    expect(chooseZeroPageResidents(returning, fixture.checked)).toEqual([]);
  });
});

describe("authenticating zero-page residents", () => {
  const refused = "A zero-page resident does not own a released borrowed byte";

  it("accepts the residents of the selected Room build", () => {
    expect(validateZeroPageResidents(input)).toBeNull();
  });

  it("refuses a released home that is still certified", () => {
    const [{ released }] =
      input.candidate.lowered.program.storageSelection!.sourceFacts.zeroPageResidents!;
    const changed = withShared(({ certificate }) => ({
      certificate: {
        ...certificate,
        certificate: {
          ...certificate.certificate,
          homes: [
            ...certificate.certificate.homes,
            { requestId: released[0]!, address: 0x0c00, bytes: 1, region: "ram" },
          ],
        },
      },
    }));
    expect(validateZeroPageResidents(changed)?.reason).toBe(refused);
  });

  it("refuses a resident whose byte another home still covers", () => {
    const changed = withShared(({ certificate }) => ({
      certificate: {
        ...certificate,
        certificate: {
          ...certificate.certificate,
          homes: [
            ...certificate.certificate.homes,
            { requestId: "other", address: 0x06, bytes: 1, region: "zero-page" },
          ],
        },
      },
    }));
    expect(validateZeroPageResidents(changed)?.reason).toBe(refused);
  });

  it("refuses a resident placed anywhere but its byte", () => {
    const [{ global }] =
      input.candidate.lowered.program.storageSelection!.sourceFacts.zeroPageResidents!;
    const label = bindingLabel("global", global);
    const changed = withShared(({ layout }) => ({
      layout: {
        ...layout,
        intervals: layout.intervals.map((row) =>
          row.id === label ? { ...row, start: 0x10, end: 0x10 } : row,
        ),
      },
    }));
    expect(validateZeroPageResidents(changed)?.reason).toBe(refused);
  });

  it("refuses residents in a program whose restoration is reachable", () => {
    const changed = withShared(({ layout }) => ({
      layout: {
        ...layout,
        program: {
          ...layout.program,
          c64Startup: { ...layout.program.c64Startup!, restoreRequired: true },
        },
      },
    }));
    expect(validateZeroPageResidents(changed)?.kind).toBe("rejected");
  });

  it("refuses a release the projection did not record", () => {
    const { lowered } = input.candidate;
    const selection = lowered.program.storageSelection!;
    const changed: FinalObserverInput = {
      ...input,
      candidate: {
        ...input.candidate,
        lowered: {
          ...lowered,
          program: { ...lowered.program, storageSelection: { ...selection, omitted: [] } },
        },
      },
    };
    expect(validateZeroPageResidents(changed)?.reason).toBe(refused);
  });

  it("refuses a resident that a constant poke reaches at its byte", () => {
    const { checked: other } = effectFixture(
      "module Game;\nfunction alias(): void { poke($06, 1); }\nfunction main(): void { alias(); }",
    );
    const alias = other.program.semantic.functions.find(({ name }) => name === "Game.alias")!;
    const program = {
      ...input.checked.program,
      semantic: {
        ...input.checked.program.semantic,
        functions: [...input.checked.program.semantic.functions, alias],
      },
    };
    const { lowered } = input.candidate;
    const selection = lowered.program.storageSelection!;
    const changed: FinalObserverInput = {
      ...input,
      checked: { ...input.checked, program },
      candidate: {
        ...input.candidate,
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
    expect(validateZeroPageResidents(changed)?.reason).toBe(refused);
  });

  it("refuses a released home that the lowered program still names", () => {
    const { lowered } = input.candidate;
    const [{ released }] = lowered.program.storageSelection!.sourceFacts.zeroPageResidents!;
    const [first, ...rest] = lowered.program.functions;
    const [entry, ...blocks] = first!.blocks;
    const named = machineInstruction(checked().profile.cpu, "lda", "storage", {
      kind: "storage",
      requestId: released[0]!,
      offset: 0,
    });
    const changed: FinalObserverInput = {
      ...input,
      candidate: {
        ...input.candidate,
        lowered: {
          ...lowered,
          program: {
            ...lowered.program,
            functions: [
              {
                ...first!,
                blocks: [{ ...entry!, instructions: [named, ...entry!.instructions] }, ...blocks],
              },
              ...rest,
            ],
          },
        },
      },
    };
    expect(validateZeroPageResidents(changed)?.reason).toBe(refused);
  });

  it("reports which homes a resident took over", () => {
    const [{ released }] =
      input.candidate.lowered.program.storageSelection!.sourceFacts.zeroPageResidents!;
    expect(releasedToResident(input, released[0]!)).toBe(true);
    expect(releasedToResident(input, "not-a-home")).toBe(false);
    // A home the plan names but the projection kept was not released.
    const { lowered } = input.candidate;
    const selection = lowered.program.storageSelection!;
    const kept: FinalObserverInput = {
      ...input,
      candidate: {
        ...input.candidate,
        lowered: {
          ...lowered,
          program: { ...lowered.program, storageSelection: { ...selection, omitted: [] } },
        },
      },
    };
    expect(releasedToResident(kept, released[0]!)).toBe(false);
  });
});
