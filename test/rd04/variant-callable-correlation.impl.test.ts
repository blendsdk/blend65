import { describe, expect, it } from "vitest";
import {
  ARRIVAL,
  CHOICE,
  DISPATCH,
  HOOK,
  INSTALL,
  RAW,
  RESTORE,
  aimedBuild,
  fixture,
} from "./variant-callable-fixture.js";

// Exercise buildProject with placed arguments and targets from distinct paths.
describe("correlated split-frame execution", () => {
  const IRQ_WITH_GATE = "poke($C111, dispatch(peek($C011), peek($C012)));";
  const MAIN_WITH_GATE = `poke($C110, dispatch(peek($C010), 0)); ${INSTALL} ${ARRIVAL} ${RESTORE}`;

  it.each([0, 1])("acquires an exact guard from a full placed overwrite (%s)", async (value) => {
    const source = fixture(
      `${HOOK} ${CHOICE} poke($C101, ${value}); if (gate != 0) { ${RAW}; return hook(); } return 0;`,
      IRQ_WITH_GATE,
      MAIN_WITH_GATE,
      "",
      "choice: byte, gate: byte",
    );
    const outcome = await aimedBuild(source, "hook:", "irq", 0, { guard: "gate:" });
    if (value === 0) expect(outcome.result.kind).toBe("success");
    else expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
  });

  it.each([false, true])(
    "keeps the kill facts paired with the guard branch (%s)",
    async (reaches) => {
      const source = fixture(
        `${HOOK} ${CHOICE}
if (choice != 0) { poke($C101, 1); ${RAW}; }
if (gate ${reaches ? "==" : "!="} 0) { return 0; }
return hook();`,
        "poke($C111, dispatch(peek($C011), 0));",
        MAIN_WITH_GATE,
        "",
        "choice: byte, gate: byte",
      );
      const outcome = await aimedBuild(source, "hook:", "irq", 0, { guard: "gate:" });
      if (reaches) expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
      else expect(outcome.result.kind).toBe("success");
    },
  );

  it.each([false, true])(
    "uses the evaluated target of a conditional indirect call (%s)",
    async (reaches) => {
      const source = fixture(
        DISPATCH,
        `poke($C111, relay(${reaches}));`,
        undefined,
        `function other(choice: byte): byte { return choice; }
function relay(select: boolean): byte {
  return (select ? &dispatch : &other)(peek($C011));
}`,
      );
      const outcome = await aimedBuild(source, "hook:", "irq");
      if (reaches) expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
      else expect(outcome.result.kind).toBe("success");
    },
  );
});

describe("exact indexed callable bytes", () => {
  it.each([0, 1])("reads only the element selected by the actual ordinal (%s)", async (index) => {
    const source = fixture(
      `let hooks: (fn(): byte)[2] = [&chosen, &alternate];
${RAW};
return hooks[index]();`,
      `poke($C111, dispatch(${index}));`,
      `poke($C110, dispatch(0)); ${INSTALL} ${ARRIVAL} ${RESTORE}`,
      "",
      "index: byte",
    );
    const outcome = await aimedBuild(source, "hooks:", "irq", 2);
    if (index === 0) expect(outcome.result.kind).toBe("success");
    else expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
  });

  it.each([
    [0, true, false],
    [1, true, true],
    [2, true, true],
    [2, false, false],
  ])(
    "follows the destination or bounds stop for ordinal %s (checked: %s)",
    async (index, boundsCheck, valid) => {
      const source = fixture(
        `let hooks: (fn(): byte)[2] = [&alternate, &alternate];
${RAW};
poke($C101, ${index});
hooks[gate] = &chosen;
return hooks[1]();`,
        "poke($C111, dispatch(peek($C012)));",
        `poke($C110, dispatch(0)); ${INSTALL} ${ARRIVAL} ${RESTORE}`,
        "",
        "gate: byte",
      );
      const outcome = await aimedBuild(source, "hooks:", "irq", 2, { guard: "gate:", boundsCheck });
      if (valid) expect(outcome.result.kind).toBe("success");
      else expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
    },
  );

  it("does not mistake narrowing a signed ordinal for a definite restore", async () => {
    const source = fixture(
      `let hooks: (fn(): byte)[2] = [&alternate, &alternate];
${RAW};
hooks[byte(choice != 0 ? NEG : sword(0))] = &chosen;
return hooks[0]();`,
      undefined,
      undefined,
      "const NEG: sword = -255;",
    );
    expect((await aimedBuild(source, "hooks:", "irq")).errors.map(({ code }) => code)).toEqual([
      "E10277",
    ]);
  });

  it("follows a negative bounded ordinal into an earlier packed sibling when unchecked", async () => {
    const source = fixture(
      `let hooks: (fn(): byte)[2][1] = [[&chosen], [&alternate]];
${RAW};
return hooks[1][sword(sbyte(peek($C012))) % sword(2)]();`,
    );
    const outcome = await aimedBuild(source, "hooks:", "irq", 0, { boundsCheck: false });
    expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
  });

  it("restores a provably zero ordinal even when unchecked", async () => {
    const source = fixture(
      `let hooks: (fn(): byte)[1] = [&alternate];
${RAW};
hooks[peek($C012) % 1] = &chosen;
return hooks[0]();`,
    );
    expect((await aimedBuild(source, "hooks:", "irq", 0, { boundsCheck: false })).result.kind).toBe(
      "success",
    );
  });

  it("uses the unsigned value after converting an exact signed argument", async () => {
    const source = fixture(
      `let hooks: (fn(): byte)[256] = [&chosen; &alternate];
${RAW};
return hooks[byte(index)]();`,
      "poke($C111, dispatch(NEG));",
      `poke($C110, dispatch(sbyte(0))); ${INSTALL} ${ARRIVAL} ${RESTORE}`,
      "const NEG: sbyte = -1;",
      "index: sbyte",
    );
    expect((await aimedBuild(source, "hooks:", "irq", 510)).errors.map(({ code }) => code)).toEqual(
      ["E10277"],
    );
  });

  it("preserves a zero remainder through sign extension in unchecked mode", async () => {
    const source = fixture(
      `let hooks: (fn(): byte)[1] = [&alternate];
${RAW};
hooks[sword(sbyte(peek($C012)) % sbyte(1))] = &chosen;
return hooks[0]();`,
    );
    expect((await aimedBuild(source, "hooks:", "irq", 0, { boundsCheck: false })).result.kind).toBe(
      "success",
    );
  });
});
