/* NMOS 6502 simulator for the ladder: documented opcodes, page crossings included, bus log per address class.
 * Built as a shared library and driven by compare.py. Core shared with the Slither trial, where it was checked against VICE. */
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
typedef uint8_t u8; typedef uint16_t u16; typedef uint32_t u32;
#define LOGMAX 4096
typedef struct { u8 m[65536], w[65536]; u8 a,x,y,s,p; u16 pc; unsigned long cyc,bx; int bad; u16 badpc,badad; int nv,ns; u32 vol[LOGMAX],st[LOGMAX]; u8 touched[65536]; } M;
/* w[]: 1 = volatile (reads and writes logged in order), 2 = placed array (writes logged), 4 = may be written, 0 = writing is an error */
static int dummy;
static u8 rd(M*c,u16 a){ if((c->w[a]&1)&&c->nv<LOGMAX) c->vol[c->nv++]=a|(dummy?0x3000000:0x1000000); if((c->w[a]&4)&&!dummy)c->touched[a]=1; return c->m[a]; }
static void wt(M*c,u16 a,u8 v){ if((c->w[a]&1)&&c->nv<LOGMAX) c->vol[c->nv++]=a|(v<<16)|0x2000000; if((c->w[a]&2)&&c->ns<LOGMAX) c->st[c->ns++]=a|(v<<16);
  if(!c->w[a]&&!c->bad){c->bad=1;c->badpc=c->pc;c->badad=a;} if(c->w[a]&4)c->touched[a]=1; c->m[a]=v; }
#define N 0x80
#define V 0x40
#define D 8
#define I 4
#define Z 2
#define C 1
static void nz(M*c,u8 v){ c->p=(c->p&~(N|Z))|(v&N)|(v?0:Z); }
static void push(M*c,u8 v){ c->m[0x100|c->s]=v; c->s--; }
static u8 pull(M*c){ c->s++; return c->m[0x100|c->s]; }
static void adc(M*c,u8 b){ u8 a=c->a; int cy=c->p&C; int bin=a+b+cy;
  if(!(c->p&D)){ c->p&=~(C|V); if(bin>255)c->p|=C; if(~(a^b)&(a^bin)&0x80)c->p|=V; c->a=bin; nz(c,c->a); return; }
  int al=(a&15)+(b&15)+cy; if(al>=10) al=((al+6)&15)+16; int s=(a&0xf0)+(b&0xf0)+al;
  int ss=(int8_t)(a&0xf0)+(int8_t)(b&0xf0)+al;
  c->p&=~(N|V|Z|C); if(!(bin&255))c->p|=Z; if(s&0x80)c->p|=N; if(ss<-128||ss>127)c->p|=V;
  if(s>=0xa0) s+=0x60;
  if(s>=0x100) c->p|=C;
  c->a=s; }
static void sbc(M*c,u8 b){ u8 a=c->a; int cy=c->p&C; int bin=a-b-(1-cy); u8 r=bin;
  int al=(a&15)-(b&15)-(1-cy); c->p&=~(C|V); if(bin>=0)c->p|=C; if((a^b)&(a^r)&0x80)c->p|=V; nz(c,r);
  if(c->p&D){ if(al<0) al=((al-6)&15)-16; int s=(a&0xf0)-(b&0xf0)+al; if(s<0)s-=0x60; c->a=s; } else c->a=r; }
static void cmp_(M*c,u8 r,u8 b){ c->p=(c->p&~C)|(r>=b?C:0); nz(c,r-b); }
static u8 sh(M*c,int op,u8 v){ int o=c->p&C; switch(op){
  case 0: c->p=(c->p&~C)|(v>>7); v<<=1; break; case 1: c->p=(c->p&~C)|(v>>7); v=v<<1|o; break;
  case 2: c->p=(c->p&~C)|(v&1); v>>=1; break; default: c->p=(c->p&~C)|(v&1); v=v>>1|o<<7; } nz(c,v); return v; }
static u8 fe(M*c){ return c->m[c->pc++]; }
/* returns 0 on unknown opcode */
static int step(M*c){
  u16 pc0=c->pc; u8 op=c->m[c->pc]; u16 ad=0; int x=0; (void)pc0;
  u16 save=c->pc; c->pc++;
  #define AT c->pc-- /* */
  int cc=op&3, bbb=(op>>2)&7, aaa=op>>5;
  u16 t; u8 zp;
  #define ZP(i) (zp=fe(c)+(i),ad=zp)
  #define ABSI(i) (t=fe(c),t|=fe(c)<<8,ad=t+(i),x=(ad>>8)!=(t>>8))
  #define EXEC(stmt) { u16 nx=c->pc; c->pc=save; stmt; c->pc=nx; }
  if(cc==1){ int cy=0,st=aaa==4; u8 v;
    if(op==0x89) return 0;
    switch(bbb){
     case 0: ZP(c->x); ad=c->m[zp]|c->m[(u8)(zp+1)]<<8; cy=6; break;
     case 1: ZP(0); cy=3; break;
     case 2: ad=c->pc++; cy=2; break;
     case 3: ABSI(0); cy=4; break;
     case 4: { ZP(0); EXEC(rd(c,zp);rd(c,(u8)(zp+1))) t=c->m[zp]|c->m[(u8)(zp+1)]<<8; ad=t+c->y; x=(ad>>8)!=(t>>8);
        if(x||st) { u16 d=(t&0xff00)|(ad&255); if(d!=ad) EXEC(dummy=1;rd(c,d);dummy=0) }
        cy=st?6:5+x; break; }
     case 5: ZP(c->x); cy=4; break;
     default: ABSI(bbb==6?c->y:c->x); if(x) EXEC(dummy=1;rd(c,(t&0xff00)|(ad&255));dummy=0) cy=st?5:4+x; }
    c->cyc+=cy;
    if(st){ EXEC(wt(c,ad,c->a)); return 1; }
    if(bbb==2) v=c->m[ad]; else EXEC(v=rd(c,ad));
    switch(aaa){ case 0:c->a|=v;nz(c,c->a);break; case 1:c->a&=v;nz(c,c->a);break; case 2:c->a^=v;nz(c,c->a);break;
      case 3:adc(c,v);break; case 5:c->a=v;nz(c,v);break; case 6:cmp_(c,c->a,v);break; case 7:sbc(c,v);break; }
    return 1; }
  if((op&0x1f)==0x10){ int f[4]={N,V,C,Z}; int want=(op>>5)&1; int8_t r=fe(c); c->cyc+=2;
    if(!!(c->p&f[op>>6])==want){ u16 n=c->pc+r; c->cyc++; c->bx+=(n>>8)!=(c->pc>>8); c->pc=n; } return 1; }
  u8 v;
  switch(op){
   case 0x0a:case 0x2a:case 0x4a:case 0x6a: c->a=sh(c,aaa,c->a); c->cyc+=2; return 1;
   case 0x06:case 0x26:case 0x46:case 0x66: ZP(0); c->cyc+=5; goto rmw;
   case 0x16:case 0x36:case 0x56:case 0x76: ZP(c->x); c->cyc+=6; goto rmw;
   case 0x0e:case 0x2e:case 0x4e:case 0x6e: ABSI(0); c->cyc+=6; goto rmw;
   case 0x1e:case 0x3e:case 0x5e:case 0x7e: ABSI(c->x); c->cyc+=7; goto rmw;
   rmw: EXEC(v=rd(c,ad); v=sh(c,aaa,v); wt(c,ad,v)); return 1;
   case 0xc6:case 0xe6: ZP(0); c->cyc+=5; goto id; case 0xd6:case 0xf6: ZP(c->x); c->cyc+=6; goto id;
   case 0xce:case 0xee: ABSI(0); c->cyc+=6; goto id; case 0xde:case 0xfe: ABSI(c->x); c->cyc+=7; goto id;
   id: EXEC(v=rd(c,ad); v+=(op&0x20)?1:-1; wt(c,ad,v)); nz(c,v); return 1;
   case 0xa2: c->x=fe(c); nz(c,c->x); c->cyc+=2; return 1; case 0xa0: c->y=fe(c); nz(c,c->y); c->cyc+=2; return 1;
   case 0xa6: ZP(0); c->cyc+=3; goto lx; case 0xb6: ZP(c->y); c->cyc+=4; goto lx; case 0xae: ABSI(0); c->cyc+=4; goto lx;
   case 0xbe: ABSI(c->y); c->cyc+=4+x; goto lx; lx: EXEC(c->x=rd(c,ad)); nz(c,c->x); return 1;
   case 0xa4: ZP(0); c->cyc+=3; goto ly; case 0xb4: ZP(c->x); c->cyc+=4; goto ly; case 0xac: ABSI(0); c->cyc+=4; goto ly;
   case 0xbc: ABSI(c->x); c->cyc+=4+x; goto ly; ly: EXEC(c->y=rd(c,ad)); nz(c,c->y); return 1;
   case 0x86: ZP(0); c->cyc+=3; goto sx; case 0x96: ZP(c->y); c->cyc+=4; goto sx; case 0x8e: ABSI(0); c->cyc+=4; goto sx; sx: EXEC(wt(c,ad,c->x)); return 1;
   case 0x84: ZP(0); c->cyc+=3; goto sy; case 0x94: ZP(c->x); c->cyc+=4; goto sy; case 0x8c: ABSI(0); c->cyc+=4; goto sy; sy: EXEC(wt(c,ad,c->y)); return 1;
   case 0xe0: cmp_(c,c->x,fe(c)); c->cyc+=2; return 1; case 0xc0: cmp_(c,c->y,fe(c)); c->cyc+=2; return 1;
   case 0xe4: ZP(0); c->cyc+=3; EXEC(v=rd(c,ad)); cmp_(c,c->x,v); return 1; case 0xec: ABSI(0); c->cyc+=4; EXEC(v=rd(c,ad)); cmp_(c,c->x,v); return 1;
   case 0xc4: ZP(0); c->cyc+=3; EXEC(v=rd(c,ad)); cmp_(c,c->y,v); return 1; case 0xcc: ABSI(0); c->cyc+=4; EXEC(v=rd(c,ad)); cmp_(c,c->y,v); return 1;
   case 0x24: ZP(0); c->cyc+=3; goto bt; case 0x2c: ABSI(0); c->cyc+=4; goto bt;
   bt: EXEC(v=rd(c,ad)); c->p=(c->p&~(N|V|Z))|(v&(N|V))|((v&c->a)?0:Z); return 1;
   case 0xaa: c->x=c->a; nz(c,c->x); break; case 0xa8: c->y=c->a; nz(c,c->y); break;
   case 0x8a: c->a=c->x; nz(c,c->a); break; case 0x98: c->a=c->y; nz(c,c->a); break;
   case 0xba: c->x=c->s; nz(c,c->x); break; case 0x9a: c->s=c->x; break;
   case 0xe8: c->x++; nz(c,c->x); break; case 0xc8: c->y++; nz(c,c->y); break;
   case 0xca: c->x--; nz(c,c->x); break; case 0x88: c->y--; nz(c,c->y); break;
   case 0x18: c->p&=~C; break; case 0x38: c->p|=C; break; case 0xd8: c->p&=~D; break; case 0xf8: c->p|=D; break;
   case 0x58: c->p&=~I; break; case 0x78: c->p|=I; break; case 0xb8: c->p&=~V; break; case 0xea: break;
   case 0x48: push(c,c->a); c->cyc+=1; break; case 0x08: push(c,c->p|0x30); c->cyc+=1; break;
   case 0x68: c->a=pull(c); nz(c,c->a); c->cyc+=2; break; case 0x28: c->p=(pull(c)&~0x10)|0x20; c->cyc+=2; break;
   case 0x4c: t=fe(c); t|=fe(c)<<8; c->pc=t; c->cyc+=3; return 1;
   case 0x6c: t=fe(c); t|=fe(c)<<8; c->pc=c->m[t]|c->m[(t&0xff00)|((t+1)&255)]<<8; c->cyc+=5; return 1;
   case 0x20: t=fe(c); t|=c->m[c->pc]<<8; push(c,c->pc>>8); push(c,c->pc&255); c->pc=t; c->cyc+=6; return 1;
   case 0x60: t=pull(c); t|=pull(c)<<8; c->pc=t+1; c->cyc+=6; return 1;
   default: c->pc--; return 0; }
  c->cyc+=2; return 1; }

M* sim_new(void){ return calloc(1,sizeof(M)); }
u8* sim_mem(M*c){ return c->m; } u8* sim_watch(M*c){ return c->w; } u8* sim_touched(M*c){ return c->touched; }
u32* sim_vol(M*c){ return c->vol; } u32* sim_st(M*c){ return c->st; }
/* out: a x y p s cycles nv ns bad badpc badad. Runs until pc == stop (after at least one step). return 0 when it got there */
int sim_run(M*c,int pc,int stop,int a,int x,int y,int p,int call,int*out){ c->nv=c->ns=c->bad=0; c->cyc=c->bx=0; c->pc=pc; c->a=a;c->x=x;c->y=y;c->p=(p&~D)|0x20; 
  if(call){ c->s=0xf0; push(c,(stop-1)>>8); push(c,(stop-1)&255); }
  int s0=c->s, r=1; for(long n=0;n<200000;n++){ if(!step(c)){r=2;break;} if(c->pc==stop){r=0;break;} }
  out[0]=c->a;out[1]=c->x;out[2]=c->y;out[3]=c->p;out[4]=(u8)(c->s-s0);out[5]=c->cyc+c->bx;out[6]=c->nv;out[7]=c->ns;out[8]=c->bad;out[9]=c->badpc;out[10]=c->badad; return r; }
