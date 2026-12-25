import { effectFixture } from "./size-observer-effects-fixture.js";

/** Dynamic raw-owning loop followed by a separate typed conditional store. */
export const RAW_BODY_SOURCE = `module Game;
function main():void{
  let count:word=peekw($C000);
  while(count!=0){poke($D404,1);count=count-1;}
  if(count==0){count=1;}
}`;

/** A changed cyclic body needs another control proof, not an unchanged-body admission. */
export const RAW_CONTROL_REFUSAL =
  "Raw indirect calls, control flow, platform or asynchronous observations remain unproved";

/** A producer fault is rejected before the full observer can consume its source associations. */
export const RAW_PRODUCER_REFUSAL =
  "Final output no longer belongs to the actual lowering/shared producers";

/**
 * Close two genuine, independently lowered ordinary constructions.
 * @returns Their exact observer input and checked source owner.
 * @example const { input, owner } = rawBodyFixture();
 */
export function rawBodyFixture() {
  const input = effectFixture(RAW_BODY_SOURCE, "size", false, "original");
  if (input.reference.kind !== "feasible") throw new Error("Missing actual reference");
  const before = input.reference.shared.layout.program.functions.find(
    (fn) => fn.sourceFunction?.sourceId === "src/game.blend",
  );
  const after = input.candidate.shared.layout.program.functions.find(
    (fn) => fn.sourceFunction?.sourceId === "src/game.blend",
  );
  if (!before?.sourceFunction || !after) throw new Error("Missing actual constructions");
  return { input, before, after, owner: before.sourceFunction };
}
