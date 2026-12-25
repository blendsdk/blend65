import { describe, expect, it } from "vitest";
import { effectFixture } from "../../test-support/size-observer-effects-fixture.js";
import { deriveClosedObjectFacts } from "./closed-object-facts.js";
import { constantFillLoops } from "./constant-fill-loops.js";
import { deriveFixedLoopFacts, fixedLoopValueBounds } from "./fixed-loop-facts.js";

/** The recognized fills of one complete source module. */
function fills(source: string) {
  const { checked } = effectFixture(source);
  const program = checked.program;
  const objects = deriveClosedObjectFacts(
    program,
    checked.profile.storage,
    fixedLoopValueBounds(program, deriveFixedLoopFacts(program)),
  );
  return constantFillLoops(program, objects);
}

/** The single fill one source module has. */
function only(source: string) {
  const found = fills(source);
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** A main body around one statement list, with the module's declarations first. */
function program(declarations: string, body: string, extra = "") {
  return `module Game;${declarations}${extra}function main():void{${body}}`;
}

describe("recognizing fill loops", () => {
  it("should recognize a byte array fill with its range and value", () => {
    const fill = only(program("let data:byte[300];", "for(let i:word=0;i<300;i+=1){data[i]=7;}"));
    expect(fill).toMatchObject({ value: 7, firstByte: 0, byteCount: 300 });
  });

  it("should recognize a fill that starts inside the array and a placed array", () => {
    const fill = only(
      program("place(at:$4000) let data:byte[300];", "for(let i:word=10;i<300;i+=1){data[i]=0;}"),
    );
    expect(fill).toMatchObject({ firstByte: 10, byteCount: 290 });
  });

  it("should recognize word elements whose bytes are equal", () => {
    const fill = only(
      program("let data:word[100];", "for(let i:word=0;i<100;i+=1){data[i]=$FFFF;}"),
    );
    expect(fill).toMatchObject({ value: 0xff, firstByte: 0, byteCount: 200 });
  });

  it("should refuse word elements whose bytes differ", () => {
    expect(
      fills(program("let data:word[100];", "for(let i:word=0;i<100;i+=1){data[i]=$1234;}")),
    ).toEqual([]);
  });

  it("should recognize a loop that runs no trips as an empty fill", () => {
    const fill = only(program("let data:byte[300];", "for(let i:word=20;i<20;i+=1){data[i]=1;}"));
    expect(fill).toMatchObject({ byteCount: 0 });
  });

  it("should leave small word-counter loops to counter narrowing", () => {
    expect(fills(program("let data:byte[300];", "for(let i:word=0;i<8;i+=1){data[i]=1;}"))).toEqual(
      [],
    );
  });

  // Narrowing only rewrites word counters, so a byte counter has no other owner.
  it("should recognize a small byte-counter loop, which narrowing does not own", () => {
    const fill = only(program("let data:byte[300];", "for(let i:byte=0;i<8;i+=1){data[i]=1;}"));
    expect(fill).toMatchObject({ value: 1, firstByte: 0, byteCount: 8 });
  });

  it("should leave a word-counter loop just above the narrowing bound to the fill", () => {
    const fill = only(program("let data:byte[300];", "for(let i:word=0;i<9;i+=1){data[i]=1;}"));
    expect(fill).toMatchObject({ byteCount: 9 });
  });

  it("should refuse a counter that does not step up by one", () => {
    expect(
      fills(program("let data:byte[300];", "for(let i:word=0;i<300;i+=2){data[i]=1;}")),
    ).toEqual([]);
  });

  it("should refuse a store that runs past the array", () => {
    expect(
      fills(program("let data:byte[300];", "for(let i:word=0;i<301;i+=1){data[i]=1;}")),
    ).toEqual([]);
  });

  // A truncated counter wraps at 256 and writes the low bytes twice, so the
  // stored bytes are not one consecutive run.
  it("should refuse an index other than the counter", () => {
    expect(
      fills(program("let data:byte[300];", "for(let i:word=0;i<299;i+=1){data[byte(i)]=1;}")),
    ).toEqual([]);
  });

  it("should refuse an index computed from the counter", () => {
    expect(
      fills(program("let data:byte[300];", "for(let i:word=0;i<299;i+=1){data[i+1]=1;}")),
    ).toEqual([]);
  });

  it("should refuse a loop that also reads", () => {
    const source = program(
      "let data:byte[300];let other:byte[300];let probe:byte;",
      "for(let i:word=0;i<300;i+=1){data[i]=1;probe=other[i];}",
    );
    expect(fills(source)).toEqual([]);
  });

  it("should refuse a loop with a break", () => {
    const source = program(
      "let data:byte[300];let stop:boolean;",
      "for(let i:word=0;i<300;i+=1){data[i]=1;if(stop){break;}}",
    );
    expect(fills(source)).toEqual([]);
  });

  it("should refuse a counter whose value is used after the loop", () => {
    const source = program(
      "let data:byte[300];let probe:word;",
      "let i:word=0;while(i<300){data[i]=1;i+=1;}probe=i;",
    );
    expect(fills(source)).toEqual([]);
  });

  it("should refuse a local array", () => {
    expect(
      fills(program("", "let data:byte[300];for(let i:word=0;i<300;i+=1){data[i]=1;}")),
    ).toEqual([]);
  });

  it("should take the one module array every caller lends", () => {
    const source =
      "module Game;let data:byte[300];function clear(values:byte[300]):void{" +
      "for(let i:word=0;i<300;i+=1){values[i]=0;}}function main():void{clear(data);}";
    expect(only(source)).toMatchObject({ byteCount: 300 });
  });

  it("should refuse a borrowed array lent by two callers", () => {
    const source =
      "module Game;let a:byte[300];let b:byte[300];function clear(values:byte[300]):void{" +
      "for(let i:word=0;i<300;i+=1){values[i]=0;}}function main():void{clear(a);clear(b);}";
    expect(fills(source)).toEqual([]);
  });

  it("should refuse an array an interrupt handler reads", () => {
    const source =
      "module Game;let data:byte[300];let probe:byte;" +
      "interrupt function handler():void{probe=data[3];}" +
      "function main():void{c64.system.setIRQ(&handler);" +
      "for(let i:word=0;i<300;i+=1){data[i]=1;}c64.system.restoreIRQ();}";
    expect(fills(source)).toEqual([]);
  });

  it("should never treat a raw store loop to a device as a fill", () => {
    expect(fills(program("", "for(let i:word=0;i<25;i+=1){poke($D400+i,0);}"))).toEqual([]);
  });
});
