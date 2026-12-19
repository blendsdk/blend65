import { expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { bindMachineProgram } from "../machine/bind.js";
import { layoutC64Program } from "../layout/c64-layout.js";
import { closeStorage } from "../storage/closure.js";
import { resultBackingWrites } from "./entry-result-backings.js";

/** Reallocate actual proof inputs under BASIC; the other endpoint keeps only unbanked inputs. */
function bankedInputs(address: number, mapping: number | undefined, endpoint: "caller" | "callee") {
  const caller = endpoint === "caller";
  const source = `module Game;
struct Pair { x: byte; y: byte; }
place(at: $4000) let first: ${caller ? "Pair[4]" : "Pair"};
place(at: $4100) let second: ${caller ? "Pair[4]" : "Pair"};
${
  caller
    ? "function make(): Pair { return { x: 20, y: 21 }; }"
    : "function make(seed: byte): Pair { return { x: seed, y: seed + 1 }; }"
}
function main(): void {
  asm_sei();
  poke($01, ${mapping === undefined ? "peek($C110)" : `$${(0x30 | mapping).toString(16)}`});
  ${
    caller
      ? "let index: byte = peek($C100);\n  first[index & 3] = make();\n  second[index & 3] = make();"
      : "first = make(20);\n  second = make(30);"
  }
}`;
  const input = effectFixture(source, "none", false);
  const { lowered } = input.candidate;
  const request = lowered.inventory.requests.find((request) =>
    caller
      ? request.id.endsWith(":aggregate-index-candidate")
      : request.reason === "Semantic value retained across later machine clobbers",
  );
  if (!request) throw new Error("Missing actual address/result proof input");
  expect(request.bytes).toBe(caller ? 2 : 1);
  const allocate = (start: number) => {
    const closed = closeStorage(
      lowered.inventory,
      {
        ...lowered.program.storageProfile!,
        ram: [{ start, end: 0xbfff }],
      },
      lowered.binder,
    );
    if (closed.kind !== "complete") throw new Error(JSON.stringify(closed));
    return closed;
  };
  const trial = allocate(0x9000);
  const original = trial.certificate.homes.find((home) => home.requestId === request.id);
  if (!original) throw new Error("Missing real allocated index home");
  const closed = allocate(address - (original.address - 0x9000));
  const home = closed.certificate.homes.find((home) => home.requestId === request.id);
  expect(home?.address).toBe(address);
  expect(
    closed.inventory.requests
      .filter((other) => other.owner !== request.owner)
      .every((other) => {
        const home = closed.certificate.homes.find((home) => home.requestId === other.id);
        return home !== undefined && home.address < 0x9fff;
      }),
  ).toBe(true);
  const bound = bindMachineProgram(lowered.program, closed.certificate);
  if (bound.kind !== "complete") throw new Error(JSON.stringify(bound));
  const layout = layoutC64Program({
    program: bound.program,
    certificate: closed.certificate,
    profile: input.checked.profile,
  });
  if (layout.kind !== "complete") throw new Error(JSON.stringify(layout));
  const reads = layout.program.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.instructions.filter(
        (step) =>
          (caller ? step.opcode === "adc" : step.opcode === "lda") &&
          step.operand?.kind === "absolute" &&
          (caller ? [address, address + 1] : [address]).includes(step.operand.value),
      ),
    ),
  );
  expect(
    new Set(reads.map((step) => (step.operand?.kind === "absolute" ? step.operand.value : -1))),
  ).toEqual(new Set(caller ? [address, address + 1] : [address]));
  return layout.program;
}

it.each(
  (["caller", "callee"] as const).flatMap((endpoint) =>
    [0xa000, 0x9fff].flatMap((address) =>
      [6, 7, undefined].map((mapping) => ({ address, mapping, endpoint })),
    ),
  ),
)(
  "should require mapping $mapping to expose $endpoint proof inputs starting at $address",
  ({ address, mapping, endpoint }) => {
    const program = bankedInputs(address, mapping, endpoint);
    const envelopes = resultBackingWrites(program, () => true, mapping).envelopes;
    if (mapping === 6) expect(envelopes.length).toBeGreaterThan(0);
    else expect(envelopes).toHaveLength(0);
  },
);
