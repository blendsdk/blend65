/** Small ordinary programs whose SID writes must survive public optimization. */
export const SID_PUBLIC_PROGRAMS = [
  {
    name: "straight-line",
    target: "c64-pal-prg-kernal-6581",
    source: "module Game;function main():void{poke($D400,7);}",
    maxBytes: 256,
    expectsRawAdmission: true,
  },
  {
    name: "voice-setup",
    target: "c64-pal-prg-kernal-6581",
    source: `module Game;
function main():void{
  poke($D400,$50);poke($D401,$20);poke($D402,0);poke($D403,8);
  poke($D405,4);poke($D406,$80);poke($D418,15);poke($D404,$11);
}`,
    maxBytes: 384,
    expectsRawAdmission: true,
  },
  {
    name: "typed-loop",
    target: "c64-pal-prg-kernal-6581",
    source: `module Game;
let data:byte[8]=[;0];
function main():void{
  poke($D400,7);
  let i:byte=0;
  while(i<8){data[i]=i;i=i+1;}
  poke($C000,data[7]);
}`,
    maxBytes: 768,
    expectsRawAdmission: true,
  },
  {
    name: "parameter-helper",
    target: "c64-ntsc-prg-kernal-8580",
    source: `module Game;
function voice(value:byte):void{poke($D400,value);}
function main():void{voice(17);}`,
    maxBytes: 320,
    expectsRawAdmission: true,
  },
  {
    name: "indexed-loop",
    target: "c64-pal-prg-kernal-8580",
    source: `module Game;
function main():void{
  let i:word=0;
  while(i<25){poke($D400+i,0);i=i+1;}
}`,
    maxBytes: 512,
    expectsRawAdmission: true,
  },
  {
    // The last write reaches a read-only register, one byte past the writable ones.
    name: "indexed-loop-past-writable-registers",
    target: "c64-pal-prg-kernal-8580",
    source: `module Game;
function main():void{
  let i:word=0;
  while(i<26){poke($D400+i,0);i=i+1;}
}`,
    maxBytes: 512,
    expectsRawAdmission: false,
  },
] as const;
