import { effectFixture } from "./size-observer-effects-fixture.js";

/** Source variations for real borrowed-array lowering and final storage closure. */
export interface BorrowedLoopFixtureOptions {
  /** Which complete objects are lent, including two distinct calling routines. */
  readonly callers?: "placed" | "local" | "both" | "distinct";
  /** Exact declared array extent; the loop still attempts 2000 iterations. */
  readonly length?: number;
  /** Source ordinal expression, normally the loop counter. */
  readonly index?: string;
  /** Pass the same object through a second independent parameter. */
  readonly second?: boolean;
  /** Also build the real Closed original-loop candidate. */
  readonly closed?: boolean;
  /** Preserve the requested runtime bounds-check policy. */
  readonly boundsCheck?: boolean;
}

/**
 * Lend complete array subobjects with adjacent real guard bytes. All pointer,
 * source, layout and certificate facts come from the compiler, never fabricated
 * homes. The two-caller form uses separate callers, not just repeated calls.
 * @param options Source and construction variations.
 * @returns Real checked source, canonical reference and optional Closed candidate.
 * @example const input = borrowedLoopFixture({ callers: "local" });
 */
export function borrowedLoopFixture(options: BorrowedLoopFixtureOptions = {}) {
  const {
    callers = "both",
    length = 2000,
    index = "i",
    second = false,
    closed = false,
    boundsCheck = false,
  } = options;
  const placedCall = `fill(placed.cells,7${second ? ",placed.cells" : ""});`;
  const localCall = `fill(local.cells,9${second ? ",local.cells" : ""});`;
  const source = `module Game;
struct Guarded { before: byte; cells: byte[${length}]; after: byte; }
place(at:$4000) let placed: Guarded;
function fill(cells:byte[${length}],value:byte${second ? `,other:byte[${length}]` : ""}):void{
  for(let i:word=0;i<2000;i+=1){
    cells[${index}]=value;
    ${second ? "other[i]=11;" : ""}
  }
}
${
  callers === "distinct"
    ? `
function first():void { ${placedCall} }
function second():void { let local: Guarded; ${localCall} }`
    : ""
}
function main():void{
  asm_sei();
  ${
    callers === "distinct"
      ? "first();second();"
      : `
    ${callers === "placed" ? "" : "let local: Guarded;"}
    ${callers !== "local" ? placedCall : ""}
    ${callers !== "placed" ? localCall : ""}`
  }
}`;
  return effectFixture(
    source,
    closed ? "size" : "none",
    boundsCheck,
    closed ? "original" : undefined,
  );
}
