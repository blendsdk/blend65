import { describe, expect, it } from "vitest";
import { profileSpan } from "../rd05/profile-fixture.js";
import {
  ARRIVAL,
  CHOICE,
  DISPATCH,
  HOOK,
  INSTALL,
  IRQ_CALL,
  RAW,
  RESTORE,
  aimedBuild,
  fixture,
} from "./variant-callable-fixture.js";

// Exercise buildProject through the fixture and aim writes using its published locations.
describe("selected split-frame execution", () => {
  const mainCall = "poke($C110, dispatch(peek($C010)));";
  const masked = `asm_php(); asm_sei(); asm_nop(); ${INSTALL} asm_nop(); ${RESTORE} asm_plp(); asm_nop();`;

  it("only checks the active main home while the IRQ install stays masked", async () => {
    const source = fixture(DISPATCH, IRQ_CALL, `${mainCall} ${masked}`);
    expect((await aimedBuild(source, "hook:", "irq")).result.kind).toBe("success");
    expect((await aimedBuild(source, "hook:", "main")).errors.map(({ code }) => code)).toEqual([
      "E10277",
    ]);
  });

  it("does not revive a helper call after a nonreturning IRQ call", async () => {
    const source = fixture(
      DISPATCH,
      `never(); ${IRQ_CALL}`,
      undefined,
      "function never(): void { for (;;) { asm_nop(); } }",
    );
    expect((await aimedBuild(source, "hook:", "irq")).result.kind).toBe("success");
  });

  it.each([false, true])(
    "does not enter an uncalled address-taken foreground body (NMI selected: %s)",
    async (withNmi) => {
      const source = fixture(
        DISPATCH,
        IRQ_CALL,
        `${withNmi ? "c64.system.setNMI(&silent);" : ""}
${INSTALL} ${ARRIVAL} ${RESTORE}
${withNmi ? "c64.system.restoreNMI();" : ""}`,
        `function retained(): void { let call: fn(byte): byte = &dispatch; poke($C112, call(0)); }
${withNmi ? "interrupt function silent(): void {}" : ""}`,
      );
      expect((await aimedBuild(source, "hook:", "main")).result.kind).toBe("success");
      expect((await aimedBuild(source, "hook:", "irq")).errors.map(({ code }) => code)).toEqual([
        "E10277",
      ]);
    },
  );

  it.each([false, true])("uses the IRQ call's actual Boolean write guard (%s)", async (write) => {
    const source = fixture(
      `${HOOK} ${CHOICE} if (writes) { ${RAW}; } return hook();`,
      `poke($C111, dispatch(peek($C011), ${write}));`,
      `poke($C110, dispatch(peek($C010), true)); ${INSTALL} ${ARRIVAL} ${RESTORE}`,
      "",
      "choice: byte, writes: boolean",
    );
    const outcome = await aimedBuild(source, "hook:", "irq");
    if (write) expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
    else expect(outcome.result.kind).toBe("success");
  });

  it("does not join a write from one invocation with the call from another", async () => {
    const source = fixture(
      `${HOOK} ${CHOICE} if (writes) { ${RAW}; } if (writes) { return 0; } return hook();`,
      "poke($C111, dispatch(peek($C011), true)); poke($C112, dispatch(peek($C011), false));",
      `poke($C110, dispatch(peek($C010), false)); ${INSTALL} ${ARRIVAL} ${RESTORE}`,
      "",
      "choice: byte, writes: boolean",
    );
    expect((await aimedBuild(source, "hook:", "irq")).result.kind).toBe("success");
  });

  it("checks a chained IRQ reached through a returning handler-side install", async () => {
    const source = fixture(
      DISPATCH,
      IRQ_CALL,
      `${mainCall} asm_sei(); asm_nop(); ${INSTALL} c64.system.setIRQ(&above); ${ARRIVAL} ${RESTORE} ${RESTORE}`,
      `interrupt function dormant(): void {}
interrupt function above(): void { c64.system.setIRQ(&dormant); ${RESTORE} }`,
    );
    expect((await aimedBuild(source, "hook:", "irq")).errors.map(({ code }) => code)).toEqual([
      "E10277",
    ]);
  });

  it("uses the context-specific IRQ home when a cooperative NMI is also selected", async () => {
    const source = fixture(
      DISPATCH,
      IRQ_CALL,
      `${mainCall} c64.system.setNMI(&silent); ${INSTALL} ${ARRIVAL} ${RESTORE} c64.system.restoreNMI();`,
      "interrupt function silent(): void {}",
    );
    expect((await aimedBuild(source, "hook:", "irq")).errors.map(({ code }) => code)).toEqual([
      "E10277",
    ]);
  });

  it.each([false, true])(
    "uses the exact handler selected at one conditional install (%s)",
    async (selected) => {
      const source = fixture(
        DISPATCH,
        IRQ_CALL,
        `${mainCall} window(${selected});`,
        `
interrupt function other(): void {}
function window(select: boolean): void {
  c64.system.setIRQ(select ? &onIRQ : &other); ${ARRIVAL} ${RESTORE}
}`,
      );
      const outcome = await aimedBuild(source, "hook:", "irq");
      if (selected) expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
      else expect(outcome.result.kind).toBe("success");
    },
  );

  it("keeps a masked vector source separate from an enabled sibling branch", async () => {
    const source = fixture(
      DISPATCH,
      IRQ_CALL,
      `${mainCall}
asm_php(); asm_sei(); asm_nop();
if (peek($C012) == 0) { ${INSTALL} }
else { c64.system.setIRQ(&other); asm_cli(); asm_nop(); }
asm_sei(); asm_nop(); ${RESTORE} asm_plp(); asm_nop();`,
      "interrupt function other(): void {}",
    );
    expect((await aimedBuild(source, "hook:", "irq")).result.kind).toBe("success");
  });

  it.each([0, 1])(
    "rechecks a captured parameter home after the raw guard write (%s)",
    async (value) => {
      const source = fixture(
        `${HOOK} ${CHOICE} poke($C101, ${value}); if (gate != 0) { ${RAW}; return hook(); } return 0;`,
        "poke($C111, dispatch(peek($C011), 0));",
        `poke($C110, dispatch(peek($C010), 0)); ${INSTALL} ${ARRIVAL} ${RESTORE}`,
        "",
        "choice: byte, gate: byte",
      );
      const outcome = await aimedBuild(source, "hook:", "irq", 0, { guard: "gate:" });
      if (value !== 0) expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
      else expect(outcome.result.kind).toBe("success");
    },
  );

  it("uses known actual arguments even while a cooperative NMI is installed", async () => {
    const source = fixture(
      `${HOOK} ${CHOICE} if (writes) { ${RAW}; } return hook();`,
      "poke($C111, dispatch(peek($C011), false));",
      `c64.system.setNMI(&silent); poke($C110, dispatch(peek($C010), true)); ${INSTALL} ${ARRIVAL} ${RESTORE} c64.system.restoreNMI();`,
      "interrupt function silent(): void {}",
      "choice: byte, writes: boolean",
    );
    expect((await aimedBuild(source, "hook:", "irq")).result.kind).toBe("success");
  });
});

describe("ordered split-frame callable values", () => {
  it("checks a callable passed by value in its selected parameter home", async () => {
    const source = fixture(
      `${RAW}; return hook();`,
      "poke($C111, dispatch(peek($C011) != 0 ? &alternate : &chosen));",
      `poke($C110, dispatch(peek($C010) != 0 ? &alternate : &chosen)); ${INSTALL} ${ARRIVAL} ${RESTORE}`,
      "",
      "hook: fn(): byte",
    );
    expect((await aimedBuild(source, "hook:", "irq")).errors.map(({ code }) => code)).toEqual([
      "E10277",
    ]);
  });

  it.each([
    ["captured before the write", `let copy: fn(): byte = hook; ${RAW};`, true],
    ["copied after the write", `${RAW}; let copy: fn(): byte = hook;`, false],
    ["overwritten after the copy", `${RAW}; let copy: fn(): byte = hook; copy = &chosen;`, true],
  ])("keeps the correct provenance when the target is %s", async (_name, body, valid) => {
    const source = fixture(`${HOOK} ${CHOICE} ${body} return copy();`);
    const outcome = await aimedBuild(source, "hook:", "irq");
    if (valid) expect(outcome.result.kind).toBe("success");
    else expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
  });

  it("carries killed callable bytes through a runtime-indexed aggregate construction", async () => {
    const source = fixture(
      `${HOOK} ${CHOICE}
let slots: Slot[2] = [{ cb: &chosen }, { cb: &alternate }];
${RAW};
slots[choice & 1] = { cb: hook };
return slots[1].cb();`,
      undefined,
      undefined,
      "struct Slot { cb: fn(): byte; }",
    );
    expect((await aimedBuild(source, "hook:", "irq")).errors.map(({ code }) => code)).toEqual([
      "E10277",
    ]);
  });

  it("includes the unknown first arm of an index merge", async () => {
    const source = fixture(
      `let hooks: (fn(): byte)[2] = [&chosen, &alternate];
${RAW};
return hooks[choice != 0 ? peek($C012) : 0]();`,
    );
    expect((await aimedBuild(source, "hooks:", "irq", 2)).errors.map(({ code }) => code)).toEqual([
      "E10277",
    ]);
  });

  it.each([true, false])(
    "follows a bounded index into a packed sibling when bounds checking is %s",
    async (boundsCheck) => {
      const source = fixture(
        `let hooks: (fn(): byte)[2][1] = [[&chosen], [&alternate]];
${RAW};
return hooks[0][choice & 1]();`,
      );
      const outcome = await aimedBuild(source, "hooks:", "irq", 2, { boundsCheck });
      if (boundsCheck) expect(outcome.result.kind).toBe("success");
      else expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
    },
  );

  it.each([true, false])(
    "restores a checked singleton index only when bounds checking is %s",
    async (boundsCheck) => {
      const source = fixture(
        `let hooks: (fn(): byte)[1] = [&alternate];
${RAW};
hooks[peek($C012)] = &chosen;
return hooks[0]();`,
      );
      const outcome = await aimedBuild(source, "hooks:", "irq", 0, { boundsCheck });
      if (boundsCheck) expect(outcome.result.kind).toBe("success");
      else expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
    },
  );

  it("reports the reached byte write and excludes a later write", async () => {
    const source = fixture(
      `${HOOK} ${CHOICE} poke($C100, 0); let result: byte = hook(); poke($C100, 1); return result;`,
    );
    const outcome = await aimedBuild(source, "hook:", "irq", 1);
    expect(outcome.errors.map(({ code }) => code)).toEqual(["E10277"]);
    const notes = outcome.errors[0]?.related.filter(({ message }) =>
      message.startsWith("A raw memory write"),
    );
    expect(notes).toHaveLength(1);
    expect(notes?.[0]?.span).toEqual(profileSpan(outcome.source, `poke(${outcome.selected}, 0)`));
    expect(notes?.[0]?.message).toContain(
      `${outcome.selected.toLowerCase()}–${outcome.selected.toLowerCase()}`,
    );
  });
});
