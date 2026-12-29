import { expect, it } from "vitest";
import { buildProfileSource } from "../rd05/profile-fixture.js";
import { libraryBytes, libraryEntry } from "../rd05/source-library-fixture.js";

const PROFILE = "c64-pal-prg-kernal-6581";
const SOURCE =
  "module Game;let data:byte[8]=[;0];let seed:byte=1;let other:byte=3;let answer:byte=0;function work():byte{for(let i:word=0;i<8;i+=1){data[i]=byte(i);}if(other==0&&seed>=5){return 0;}if(seed==0){if(other>=5){return 0;}}else if(other!=0){return 2;}if(seed>=5){return 0;}return 2;}function main():void{answer=work();}";
const FALLTHROUGH_SOURCE =
  "module Game;let seed:byte=1;let answer:byte=0;function work():byte{if(seed!=0){return 0;}if(seed>=5){return 0;}return 2;}function main():void{answer=work();}";

it("returns byte 2 directly from the placed seed-zero, other-below-five edge", async () => {
  const artifacts = await buildProfileSource(SOURCE, PROFILE, "size");

  // This exact fixture places the qualifying edge $5C bytes into the routine. A direct
  // LDA #$02; RTS occupies the same three bytes as the linked absolute JMP.
  const work = libraryEntry(artifacts, "src/game.blend::Game.work");
  expect(libraryBytes(artifacts, work + 0x5c, 3)).toEqual([0xa9, 0x02, 0x60]);
});

it("does not grow the complete PRG when replacing the three-byte jump", async () => {
  const { prg } = await buildProfileSource(SOURCE, PROFILE, "size");

  // The linked jump version is 237 bytes including the load word.
  expect(prg.length).toBeLessThanOrEqual(237);
});

it("does not grow a different PRG whose proved edge already falls through for free", async () => {
  const { prg } = await buildProfileSource(FALLTHROUGH_SOURCE, PROFILE, "size");

  // The linked control falls straight into the second comparison, with no
  // jump bytes to reclaim. Other legal changes may still reduce the PRG.
  expect(prg.length).toBeLessThanOrEqual(120);
});
