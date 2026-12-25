import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import type { MachineFunction, MachineProgram } from "../machine/machine-types.js";
import type { SemanticOperation } from "../semantic/operations.js";
import { protectedWriteFailure } from "../../test-support/observer-fill-proofs.js";
import type { FinalObserverInput } from "./size-observers.js";
import { validateSizeObservers } from "./size-observers.js";
import { bindingIdentityKey } from "../frontend/semantic-types.js";

/** Opcodes that store their register to memory. */
const STORES = new Set(["sta", "stx", "sty"]);

const SOURCE =
  "module Game;let data:byte[8];function main():void{for(let i:word=0;i<8;i+=1){data[i]=peek(peekw($C110));}}";

/** Build the real reference and candidate for one source. */
function fixture(source = SOURCE): FinalObserverInput {
  return effectFixture(source, "size", false, "original");
}

/** Every raw read in the checked source whose address is not a literal. */
function unknownReads(input: FinalObserverInput): ReadonlySet<SemanticOperation> {
  const reads = input.checked.program.semantic.functions.flatMap((fn) =>
    fn.blocks.flatMap((block) =>
      block.operations.filter((operation) => operation.kind === "memory-read"),
    ),
  );
  return new Set(reads.filter((read) => read.kind === "memory-read" && read.width === 1));
}

/** Replace the candidate's final program without touching its reference. */
function withCandidateProgram(input: FinalObserverInput, program: MachineProgram) {
  const shared = input.candidate.shared;
  return {
    ...input,
    candidate: { ...input.candidate, shared: { ...shared, layout: { ...shared.layout, program } } },
  };
}

/** Rewrite one machine function of the candidate's final program. */
function mapMain(
  input: FinalObserverInput,
  change: (fn: MachineFunction) => MachineFunction,
): FinalObserverInput {
  const program = input.candidate.shared.layout.program;
  const main = program.functions.find(({ sourceName }) => sourceName === "Game.main");
  if (main === undefined) throw new Error("Expected the final main routine");
  return withCandidateProgram(input, {
    ...program,
    functions: program.functions.map((fn) => (fn === main ? change(fn) : fn)),
  });
}

/** The instruction that performs the source store into declared data. */
function isDataStore(instruction: MachineFunction["blocks"][number]["instructions"][number]) {
  return (
    instruction.opcode === "sta" &&
    (instruction.observerOrigins ?? []).some((origin) => origin.kind === "typed")
  );
}

/** Instruction type of the candidate's final machine code. */
type FinalInstruction = MachineFunction["blocks"][number]["instructions"][number];

/** Rewrite the first matching instruction of one routine in the candidate's final program. */
function mapFirstIn(
  input: FinalObserverInput,
  sourceName: string,
  matches: (instruction: FinalInstruction) => boolean,
  change: (instruction: FinalInstruction) => FinalInstruction,
): { readonly changed: FinalObserverInput; readonly count: number } {
  let count = 0;
  const program = input.candidate.shared.layout.program;
  const changed = withCandidateProgram(input, {
    ...program,
    functions: program.functions.map((fn) =>
      fn.sourceName !== sourceName
        ? fn
        : {
            ...fn,
            blocks: fn.blocks.map((block) => ({
              ...block,
              instructions: block.instructions.map((instruction) => {
                if (count > 0 || !matches(instruction)) return instruction;
                count += 1;
                return change(instruction);
              }),
            })),
          },
    ),
  });
  return { changed, count };
}

/** Rewrite the first matching instruction of the candidate's main routine. */
function mapFirst(
  input: FinalObserverInput,
  matches: (instruction: FinalInstruction) => boolean,
  change: (instruction: FinalInstruction) => FinalInstruction,
): { readonly changed: FinalObserverInput; readonly count: number } {
  return mapFirstIn(input, "Game.main", matches, change);
}

/** Addressing modes whose operand is a base the index register adds to. */
const INDEXED = new Set(["absolute-x", "absolute-y", "zero-page-x", "zero-page-y"]);

describe("protected memory beside a run-time-address read", () => {
  it("should admit a candidate that only changes compiler-private homes", () => {
    const input = fixture();
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    expect(validateSizeObservers(input).kind).toBe("complete");
  });

  it("should refuse a candidate that drops a store to declared data", () => {
    const input = fixture();
    let removed = 0;
    const changed = mapMain(input, (fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.filter((instruction) => {
          const drop = isDataStore(instruction);
          if (drop) removed += 1;
          return !drop;
        }),
      })),
    }));
    expect(removed).toBe(1);
    const result = protectedWriteFailure(changed, unknownReads(input));
    expect(result?.kind).toBe("rejected");
    expect(result?.reason).toContain("protected memory");
  });

  it("should refuse a candidate that moves a store to declared data past the raw read", () => {
    const input = fixture();
    let moved = false;
    const changed = mapMain(input, (fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => {
        const store = block.instructions.findIndex(isDataStore);
        const read = block.instructions.findIndex((instruction) =>
          (instruction.observerOrigins ?? []).some((origin) => origin.kind === "raw"),
        );
        if (store < 0 || read < 0 || read > store) return block;
        moved = true;
        const instructions = [...block.instructions];
        const [storeInstruction] = instructions.splice(store, 1);
        instructions.splice(read, 0, storeInstruction!);
        return { ...block, instructions };
      }),
    }));
    expect(moved).toBe(true);
    expect(protectedWriteFailure(changed, unknownReads(input))?.kind).toBe("rejected");
  });

  it("should refuse changed initial contents of declared data", () => {
    const source =
      "module Game;let data:byte[2]=[3,4];function main():void{poke($C100,peek(peekw($C110)));poke($C101,data[1]);}";
    const input = fixture(source);
    const program = input.candidate.shared.layout.program;
    const declared = program.data.find(({ id }) => id.startsWith("global"));
    if (declared === undefined) throw new Error("Expected the declared data object");
    const changed = withCandidateProgram(input, {
      ...program,
      data: program.data.map((object) =>
        object === declared ? { ...object, bytes: object.bytes.map((byte) => byte ^ 1) } : object,
      ),
    });
    const result = protectedWriteFailure(changed, unknownReads(input));
    expect(result?.kind).toBe("rejected");
    expect(result?.objectId).toBe(declared.id);
  });

  it("should ignore compiler-created data such as the startup save area", () => {
    const input = fixture();
    const program = input.candidate.shared.layout.program;
    const generated = program.data.filter(({ id }) => !id.startsWith("global"));
    expect(generated.length).toBeGreaterThan(0);
    const changed = withCandidateProgram(input, {
      ...program,
      data: program.data.map((object) =>
        generated.includes(object) ? { ...object, bytes: [...object.bytes, 0] } : object,
      ),
    });
    expect(protectedWriteFailure(changed, unknownReads(input))).toBeNull();
  });

  // An unchecked index that may leave its array keeps its exact accesses and order.
  it("should admit an unproved typed index whose accesses keep their place", () => {
    const input = fixture(
      "module Game;let data:byte[8];function main():void{let k:word=peekw($C110);data[k]=1;poke($C200,2);}",
    );
    expect(validateSizeObservers(input).kind).toBe("complete");
  });

  it("should refuse an unproved typed store moved past another protected access", () => {
    const source =
      "module Game;let data:byte[8];function main():void{let k:word=peekw($C110);data[k]=1;poke($C200,2);}";
    const input = fixture(source);
    const unproved = new Set(
      input.checked.program.semantic.functions
        .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
        .filter((operation) => operation.kind === "store" && operation.place.path.length > 0),
    );
    expect(unproved.size).toBe(1);
    let moved = false;
    const changed = mapMain(input, (fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => {
        const store = block.instructions.findIndex((instruction) =>
          (instruction.observerOrigins ?? []).some(
            (origin) => origin.kind === "typed" && unproved.has(origin.operation),
          ),
        );
        const raw = block.instructions.findLastIndex((instruction) =>
          (instruction.observerOrigins ?? []).some((origin) => origin.kind === "raw"),
        );
        if (store < 0 || raw < store) return block;
        moved = true;
        const instructions = [...block.instructions];
        const [storeInstruction] = instructions.splice(store, 1);
        instructions.splice(raw, 0, storeInstruction!);
        return { ...block, instructions };
      }),
    }));
    expect(moved).toBe(true);
    expect(protectedWriteFailure(input, unproved)).toBeNull();
    expect(protectedWriteFailure(changed, unproved)?.kind).toBe("rejected");
  });

  it("should refuse a candidate that drops one byte of a word store", () => {
    const source =
      "module Game;let total:word;function main():void{let v:byte=peek(peekw($C110));total=word(v)+300;poke($C200,v);}";
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    let removed = 0;
    const changed = mapMain(input, (fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.filter((instruction) => {
          const high =
            removed === 0 &&
            STORES.has(instruction.opcode) &&
            instruction.operand?.kind === "label" &&
            instruction.operand.label.startsWith("global") &&
            instruction.operand.offset === 1;
          if (high) removed += 1;
          return !high;
        }),
      })),
    }));
    expect(removed).toBe(1);
    expect(protectedWriteFailure(changed, unknownReads(input))?.kind).toBe("rejected");
  });

  it.each(["substitutes the low byte for the high byte", "swaps the two byte stores"])(
    "should refuse a word store whose candidate %s",
    (change) => {
      const source =
        "module Game;let total:word;function main():void{let v:byte=peek(peekw($C110));total=word(v)+300;poke($C200,v);}";
      const input = fixture(source);
      expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
      const isTotal = (instruction: MachineFunction["blocks"][number]["instructions"][number]) =>
        STORES.has(instruction.opcode) &&
        instruction.operand?.kind === "label" &&
        instruction.operand.label.startsWith("global");
      let changed = false;
      const mutated = mapMain(input, (fn) => ({
        ...fn,
        blocks: fn.blocks.map((block) => {
          const stores = block.instructions.flatMap((instruction, i) =>
            isTotal(instruction) ? [i] : [],
          );
          if (stores.length !== 2) return block;
          changed = true;
          const instructions = [...block.instructions];
          const [low, high] = stores as [number, number];
          if (change.startsWith("substitutes")) {
            const store = instructions[high]!;
            if (store.operand?.kind !== "label") throw new Error("Expected a label operand");
            instructions[high] = { ...store, operand: { ...store.operand, offset: 0 } };
          } else {
            [instructions[low], instructions[high]] = [instructions[high]!, instructions[low]!];
          }
          return { ...block, instructions };
        }),
      }));
      expect(changed).toBe(true);
      expect(protectedWriteFailure(mutated, unknownReads(input))?.kind).toBe("rejected");
    },
  );

  it("should refuse an extra store with no source attribution", () => {
    const input = fixture();
    const changed = mapMain(input, (fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => {
        const store = block.instructions.find(isDataStore);
        if (store === undefined) return block;
        const { observerOrigins: _origins, ...bare } = store;
        return { ...block, instructions: [...block.instructions, { ...bare, source: null }] };
      }),
    }));
    expect(protectedWriteFailure(changed, unknownReads(input))?.kind).toBe("rejected");
  });

  it("should keep an exposed local protected when a private home overlays it", () => {
    const source =
      "module Game;function main():void{let a:byte=1;let p:word=&a;let v:byte=peek(peekw($C110));a=v;poke($C201,peek(p));}";
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    // Give both builds a private scratch home over the local's bytes.
    const overlay = (shared: FinalObserverInput["candidate"]["shared"]) => {
      const local = shared.certificate.inventory.requests.find(
        (request) =>
          request.binding !== null &&
          input.checked.bindingNames.get(bindingIdentityKey(request.binding)) === "a",
      );
      const home = shared.certificate.certificate.homes.find(
        ({ requestId }) => requestId === local?.id,
      );
      if (local === undefined || home === undefined) throw new Error("Expected the local's home");
      const scratch = { ...local, id: `${local.id}:scratch`, binding: null };
      return {
        ...shared,
        certificate: {
          ...shared.certificate,
          inventory: {
            ...shared.certificate.inventory,
            requests: [...shared.certificate.inventory.requests, scratch],
          },
          certificate: {
            ...shared.certificate.certificate,
            homes: [...shared.certificate.certificate.homes, { ...home, requestId: scratch.id }],
          },
        },
      };
    };
    if (input.reference.kind !== "feasible") throw new Error("Expected a feasible reference");
    const homeAddress = input.candidate.shared.certificate.certificate.homes.find(
      ({ requestId }) =>
        requestId ===
        input.candidate.shared.certificate.inventory.requests.find(
          (request) =>
            request.binding !== null &&
            input.checked.bindingNames.get(bindingIdentityKey(request.binding)) === "a",
        )?.id,
    )!.address;
    const overlaid = {
      ...input,
      reference: { ...input.reference, shared: overlay(input.reference.shared) },
      candidate: { ...input.candidate, shared: overlay(input.candidate.shared) },
    };
    let removed = 0;
    const dropped = mapMain(overlaid, (fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.filter((instruction) => {
          const drop =
            removed === 0 &&
            STORES.has(instruction.opcode) &&
            instruction.operand?.kind === "absolute" &&
            instruction.operand.value === homeAddress;
          if (drop) removed += 1;
          return !drop;
        }),
      })),
    }));
    expect(removed).toBe(1);
    expect(protectedWriteFailure(dropped, unknownReads(input))?.kind).toBe("rejected");
  });

  it.each([
    ["an interrupt-mask change", "asm_sei();", "sei"],
    ["a timing barrier", "asm_nop();", "nop"],
  ])("should refuse a raw read moved across %s", (_name, barrier, opcode) => {
    const source = `module Game;let data:byte[8];function main():void{let v:byte=peek(peekw($C110));${barrier}data[1]=v;asm_cli();}`;
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    let moved = false;
    const changed = mapMain(input, (fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => {
        const sei = block.instructions.findIndex((instruction) => instruction.opcode === opcode);
        const raw = block.instructions.findIndex((instruction) =>
          (instruction.observerOrigins ?? []).some((origin) => origin.kind === "raw"),
        );
        if (sei < 0 || raw < 0 || raw > sei) return block;
        moved = true;
        const instructions = [...block.instructions];
        const [seiInstruction] = instructions.splice(sei, 1);
        instructions.splice(raw, 0, seiInstruction!);
        return { ...block, instructions };
      }),
    }));
    expect(moved).toBe(true);
    expect(protectedWriteFailure(changed, unknownReads(input))?.kind).toBe("rejected");
  });

  it("should refuse a protected store redirected into a private home", () => {
    const source =
      "module Game;let data:byte[8];function main():void{let v:byte=peek(peekw($C110));data[0]=v;poke($C200,peek(&data[0]));}";
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    const shared = input.candidate.shared;
    const privateHome = shared.certificate.certificate.homes.find(({ requestId }) => {
      const request = shared.certificate.inventory.requests.find(({ id }) => id === requestId);
      return (
        request !== undefined && request.binding === null && request.storageClass === "temporary"
      );
    });
    if (privateHome === undefined) throw new Error("Expected a private temporary home");
    let redirected = 0;
    const changed = mapMain(input, (fn) => ({
      ...fn,
      blocks: fn.blocks.map((block) => ({
        ...block,
        instructions: block.instructions.map((instruction) => {
          if (redirected > 0 || !isDataStore(instruction)) return instruction;
          redirected += 1;
          return {
            ...instruction,
            mode: "absolute",
            operand: { kind: "absolute" as const, value: privateHome.address },
            cost: { ...instruction.cost, bytes: 3 },
          };
        }),
      })),
    }));
    expect(redirected).toBe(1);
    expect(protectedWriteFailure(changed, unknownReads(input))?.kind).toBe("rejected");
  });

  it("should refuse a typed store redirected to another byte of its protected object", () => {
    const source =
      "module Game;let data:byte[2];function main():void{let v:byte=peek(peekw($C110));data[0]=v;poke($C200,peek(&data[1]));}";
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    const { changed, count } = mapFirst(input, isDataStore, (instruction) => {
      if (instruction.operand?.kind !== "label") throw new Error("Expected a label operand");
      return {
        ...instruction,
        operand: { ...instruction.operand, offset: (instruction.operand.offset ?? 0) + 1 },
      };
    });
    expect(count).toBe(1);
    const result = protectedWriteFailure(changed, unknownReads(input));
    expect(result?.kind).toBe("rejected");
    expect(result?.reason).toContain("does not write the byte its lowering recorded");
  });

  it("should refuse a protected scalar store that carries no recorded destination", () => {
    const source =
      "module Game;let total:word;function main():void{let v:byte=peek(peekw($C110));total=word(v)+300;poke($C200,v);}";
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    const { changed, count } = mapFirst(
      input,
      (instruction) =>
        instruction.storeLabel?.kind === "store" &&
        instruction.operand?.kind === "label" &&
        instruction.operand.label.startsWith("global"),
      ({ storeLabel: _label, ...instruction }) => instruction,
    );
    expect(count).toBe(1);
    const result = protectedWriteFailure(changed, unknownReads(input));
    expect(result?.kind).toBe("rejected");
    expect(result?.reason).toContain("has no recorded destination");
  });

  it("should refuse a construction store that names another byte of its object", () => {
    const source =
      "module Game;struct Pair{low:byte;high:byte;}function main():void{let v:byte=peek(peekw($C110));let pair:Pair={low:v,high:2};poke($C200,peek(&pair.high));}";
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    const { changed, count } = mapFirst(
      input,
      (instruction) =>
        instruction.storeLabel?.kind === "aggregate" && instruction.operand?.kind === "absolute",
      (instruction) => {
        if (instruction.operand?.kind !== "absolute") throw new Error("Expected an address");
        return {
          ...instruction,
          operand: { kind: "absolute" as const, value: instruction.operand.value + 1 },
        };
      },
    );
    expect(count).toBe(1);
    expect(protectedWriteFailure(changed, unknownReads(input))?.reason).toContain(
      "does not write the byte its lowering recorded",
    );
  });

  it("should trust the recorded destination of a store through a result pointer, and only that", () => {
    const source =
      "module Game;struct Pair{low:byte;high:byte;}function make(v:byte):Pair{return {low:v,high:2};}function main():void{let v:byte=peek(peekw($C110));let pair:Pair=make(v);poke($C200,peek(&pair.high));}";
    const input = fixture(source);
    const isPointerStore = (instruction: FinalInstruction) =>
      instruction.mode === "indirect-indexed-y" && instruction.storeLabel !== undefined;
    const make = input.candidate.shared.layout.program.functions.find(
      ({ sourceName }) => sourceName === "Game.make",
    );
    expect(make?.blocks.some((block) => block.instructions.some(isPointerStore)) ?? false).toBe(
      true,
    );
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    const program = input.candidate.shared.layout.program;
    let stripped = 0;
    const changed = withCandidateProgram(input, {
      ...program,
      functions: program.functions.map((fn) =>
        fn !== make
          ? fn
          : {
              ...fn,
              blocks: fn.blocks.map((block) => ({
                ...block,
                instructions: block.instructions.map((instruction) => {
                  if (stripped > 0 || !isPointerStore(instruction)) return instruction;
                  stripped += 1;
                  const { storeLabel: _label, ...unlabelled } = instruction;
                  return unlabelled;
                }),
              })),
            },
      ),
    });
    expect(stripped).toBe(1);
    expect(protectedWriteFailure(changed, unknownReads(input))?.reason).toContain(
      "has no recorded destination",
    );
  });

  it("should refuse a labelled store replaced by an instruction that does not store", () => {
    const source =
      "module Game;let total:word;function main():void{let v:byte=peek(peekw($C110));total=word(v)+300;poke($C200,v);}";
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    const { changed, count } = mapFirst(
      input,
      (instruction) =>
        instruction.storeLabel?.kind === "store" &&
        instruction.operand?.kind === "label" &&
        instruction.operand.label.startsWith("global"),
      (instruction) => ({ ...instruction, opcode: "lda" }),
    );
    expect(count).toBe(1);
    expect(protectedWriteFailure(changed, unknownReads(input))?.reason).toContain(
      "does not write the byte its lowering recorded",
    );
  });

  it.each([
    ["through a run-time pointer", "indirect-indexed-y"],
    ["with an index register its lowering did not choose", "absolute-y"],
  ] as const)("should refuse a labelled scalar store rewritten to address %s", (_, mode) => {
    const source =
      "module Game;let total:word;function main():void{let v:byte=peek(peekw($C110));total=word(v)+300;poke($C200,v);}";
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    const { changed, count } = mapFirst(
      input,
      (instruction) =>
        instruction.storeLabel?.kind === "store" &&
        instruction.operand?.kind === "label" &&
        instruction.operand.label.startsWith("global"),
      (instruction) =>
        mode === "indirect-indexed-y"
          ? { ...instruction, mode, operand: { kind: "absolute" as const, value: 2 } }
          : { ...instruction, mode },
    );
    expect(count).toBe(1);
    expect(protectedWriteFailure(changed, unknownReads(input))?.reason).toContain(
      "does not write the byte its lowering recorded",
    );
  });

  it("should check the address of a typed store whose index is not proved", () => {
    const source =
      "module Game;let data:byte[8];function main():void{let i:byte=peek(peekw($C110));data[i]=1;poke($C200,peek(&data[0]));}";
    const input = fixture(source);
    const store = input.checked.program.semantic.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.operations))
      .find((operation) => operation.kind === "store" && operation.place.path.length > 0);
    if (store === undefined) throw new Error("Expected the indexed store");
    const watched = new Set([...unknownReads(input), store]);
    expect(protectedWriteFailure(input, watched)).toBeNull();
    const { changed, count } = mapFirst(
      input,
      (instruction) => isDataStore(instruction) && INDEXED.has(instruction.mode),
      (instruction) => {
        if (instruction.operand?.kind !== "label") throw new Error("Expected a label operand");
        return {
          ...instruction,
          operand: { ...instruction.operand, offset: (instruction.operand.offset ?? 0) + 1 },
        };
      },
    );
    expect(count).toBe(1);
    expect(protectedWriteFailure(changed, watched)?.reason).toContain(
      "does not write the byte its lowering recorded",
    );
  });

  it.each([
    ["field store", "p.low=v;", "typed"],
    ["construction", "p={low:v,high:1};", "aggregate"],
  ] as const)(
    "should refuse a by-reference %s redirected into the parameter's pointer slot",
    (_, body, kind) => {
      const source = `module Game;struct Pair{low:byte;high:byte;}function set(p:Pair,v:byte):void{${body}}function main():void{let pair:Pair={low:0,high:0};let other:Pair={low:0,high:0};set(pair,peek(peekw($C110)));set(other,3);poke($C200,peek(&pair.low));poke($C201,peek(&other.low));}`;
      const input = fixture(source);
      expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
      const shared = input.candidate.shared;
      const slot = shared.certificate.certificate.homes.find(({ requestId }) => {
        const request = shared.certificate.inventory.requests.find(({ id }) => id === requestId);
        return request?.type?.kind === "struct" && request.storageClass === "parameter";
      });
      if (slot === undefined) throw new Error("Expected the by-reference parameter's pointer slot");
      const { changed, count } = mapFirstIn(
        input,
        "Game.set",
        (instruction) =>
          instruction.mode === "indirect-indexed-y" &&
          (kind === "typed"
            ? (instruction.observerOrigins ?? []).some((origin) => origin.kind === "typed")
            : instruction.storeLabel?.kind === "aggregate"),
        (instruction) => ({
          ...instruction,
          mode: "absolute",
          operand: { kind: "absolute" as const, value: slot.address },
        }),
      );
      expect(count).toBe(1);
      expect(protectedWriteFailure(changed, unknownReads(input))?.reason).toContain(
        "does not write the byte its lowering recorded",
      );
    },
  );

  it("should admit an indexed word store whose high byte advances the index", () => {
    const source =
      "module Game;let words:word[8];function main():void{for(let i:byte=0;i<8;i+=1){words[i]=word(peek(peekw($C110)));}}";
    // An element stride of two is only indexed directly when bounds are checked.
    const input = effectFixture(source, "size", true, "original");
    const stores = input.candidate.shared.layout.program.functions
      .flatMap((fn) => fn.blocks.flatMap((block) => block.instructions))
      .filter((instruction) => isDataStore(instruction) && INDEXED.has(instruction.mode));
    const offsetOf = (byte: number) =>
      stores
        .filter((instruction) =>
          (instruction.observerOrigins ?? []).some((origin) => origin.byte === byte),
        )
        .map((instruction) =>
          instruction.operand?.kind === "label" ? (instruction.operand.offset ?? 0) : -1,
        );
    expect(offsetOf(1).some((offset) => offsetOf(0).includes(offset))).toBe(true);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
  });

  it("should refuse an indexed word store whose high-byte operand moves by one", () => {
    const source =
      "module Game;let words:word[8];function main():void{for(let i:byte=0;i<8;i+=1){words[i]=word(peek(peekw($C110)));}}";
    const input = effectFixture(source, "size", true, "original");
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    const { changed, count } = mapFirst(
      input,
      (instruction) =>
        isDataStore(instruction) &&
        INDEXED.has(instruction.mode) &&
        (instruction.observerOrigins ?? []).some((origin) => origin.byte === 1),
      (instruction) => {
        if (instruction.operand?.kind !== "label") throw new Error("Expected a label operand");
        return {
          ...instruction,
          operand: { ...instruction.operand, offset: (instruction.operand.offset ?? 0) + 1 },
        };
      },
    );
    expect(count).toBe(1);
    expect(protectedWriteFailure(changed, unknownReads(input))?.reason).toContain(
      "does not write the byte its lowering recorded",
    );
  });

  it("should refuse a raw store moved to another fixed address", () => {
    const source =
      "module Game;let data:byte[2];function main():void{let v:byte=peek(peekw($C110));data[0]=v;poke($C200,v);}";
    const input = fixture(source);
    expect(protectedWriteFailure(input, unknownReads(input))).toBeNull();
    const { changed, count } = mapFirst(
      input,
      (instruction) =>
        instruction.operand?.kind === "absolute" && instruction.operand.value === 0xc200,
      (instruction) => ({ ...instruction, operand: { kind: "absolute" as const, value: 0xc201 } }),
    );
    expect(count).toBe(1);
    expect(protectedWriteFailure(changed, unknownReads(input))?.kind).toBe("rejected");
  });

  it("should keep refusing a write to an address known only at run time", () => {
    const input = fixture(
      "module Game;let data:byte[8];function main():void{for(let i:word=0;i<8;i+=1){poke(peekw($C110),byte(i));}}",
    );
    const result = validateSizeObservers(input);
    expect(result.kind).toBe("rejected");
    if (result.kind !== "complete")
      expect(result.reason).toContain("no proved ordinary-RAM envelope");
  });
});
