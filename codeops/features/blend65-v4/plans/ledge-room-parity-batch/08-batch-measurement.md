# Ledge Room batch measurement

## Pinned controls

Baseline compiler `d9730df3`, plan checkpoint `52d2236a` (documentation
only), ACME 0.97, VICE 3.10
`f148b33869c634964a75bcf3055f7415a6e87ef5984b66ecd486541a51c3fd74`.
`yarn build` succeeded before the public CLI builds.

| Room artifact | Complete PRG | SHA-256 |
|---|---:|---|
| Public `size` | 1,196 B | `dba5ea73b61d9e4e85418064fe731a3d701917717b3265de36a072ac546b30b6` |
| Frozen expert | 1,106 B | `4e364c74fee291269a61e569e0161a713160c23c1a0f3e07b8791e3633212fe5` |
| Public `none` | 2,335 B | `c89bd57c89eb43cb30837f80af589b4455280ed42ebb546b0903742ef7f32327` |
| Public `balanced` and `speed` | 1,589 B each | `cc599d2cab102975d92eb79613131a08ad98b28e47e7c3db210a40967f2c5ccc` |

Use the public CLI `build --project <copy>/blend65.json --optimization
<mode>`. The generated Room `size` listing has SHA-256
`b57a512b4d5d3ea4b8f29a2dc076ab2015f303b5c22b981efb7a0e645d87a23a`.
`acme --strict-segments -f cbm -o <prg> -r <report> -l <symbols> <listing>`
reproduced the public PRG byte for byte and independently assembled the
frozen expert. The generated whole-program cost record confirms all three
separate feasible recipes: held tile 1,209 B, floor carry 1,203 B, and
frame carry with right reversal 1,196 B, including their 2 B headers.

The 32 rows are the eight examples `boing-ball`, `foundation`, `ledge-room`,
`m1`, `rd06-assets`, `rd06-charpad`, `rd06-spritepad` and `rd07-loadable`,
each in order `none`, `balanced`, `speed`, `size`. The compact JSON array
of `[example, mode, primary name, byte length, SHA-256]` rows with no
whitespace or final newline hashes to
`723648aa995a04b5eecdbdad8c5f9e26305655c20018f4c653adc3ff21fe7e5a`.

| Primary artifact | `none` / `balanced` / `speed` / `size`, complete bytes | SHA-256 by mode |
|---|---|---|
| `boing-ball.prg` | 7169 / 7169 / 7169 / 7169 | none `2cba40b864f8bc4b0db8cf5988850c06b06a3d27fa2bec9f063994b699f56cbd`; balanced/speed `02dcc5d489f0f4623f63b9886a12f010b63f674fbc85856623546a353ae6860a`; size `25de6c42a32a29e7e9c32e9116fd064e75446b72b16402bdaa2a01cbf37285fc` |
| `foundation.prg` | 86 / 86 / 86 / 86 | all `282e280d643d13cbdb937b1dedcb2dccf218c0964f11825a1e0ac6b8585f145a` |
| `ledge-room.prg` | 2335 / 1589 / 1589 / 1196 | See pinned Room controls above. |
| `m1.prg` | 6657 / 6657 / 6657 / 6657 | none `d78aba55dbc61860bca1f9502291ede5b88741c36deb51acedfdccda0b4df158`; balanced/speed/size `ef36392e325fe40ab7568554b88ce4621b02ef1395e6cfd75c3e61ffd3dc851a` |
| `rd06-assets.prg` | 47113 / 47113 / 47113 / 47113 | all `2ccc3759607b8def483755c552cee9839d4ff3331df5d484fb3e0edac6a193a1` |
| `rd06-charpad.prg` | 6153 / 6153 / 6153 / 6153 | all `64ef41c282f1676718c9767a0eb4d627588d3b2fae98465ddc7a20ee81654ea2` |
| `rd06-spritepad.prg` | 6209 / 6209 / 6209 / 6209 | all `e21c2e34f736cd5c2907cca0d6fae73e8358d76bb9b538b7aff3df08ab99b62f` |
| `rd07-loadable.d64` | 174848 / 174848 / 174848 / 174848 | none `d95f15033b61f825cec8aa6ae9053c4fddc64f7957be868f22cafc0ea1bdf4e8`; balanced/speed/size `36eb22a99a9776f3f250301b0414a30773ee35a202fc3f37fba3b4a5291aa4c4` |

## Prices

Each entry is `complete PRG bytes / art address (hex) / fill bytes /
taken branch page crossings`. Strict ACME rejects an overlapping sheet.
The control reassembled with the same hand-pricing process is byte-equal
to the pinned public PRG. All produce one load with 2 bytes of header,
12 bytes of BASIC and the original 256 sprite bytes. Subtract these and
the recorded fill and tables to obtain executable code bytes. Existing
homes stay in the hand images; the public baseline cost vector is 1,194
loaded, 1,271 resident, 10 reserved zero-page, 6 peak generated stack and
0 helper scratch bytes. Hand resident cost is that baseline plus the
loaded byte delta and any new home; add 1 B for the direct-token-mirror
contrast. This arithmetic does not certify a hand encoding that overlaps
a home or erases a generated proof. Generated stack excludes ROM/retained
interrupt stack.

| Trial and changed sites in the control | Incumbent partition | Earliest priced partition | Disposition |
|---|---|---|---|
| A1 one saved direction decision, `$0A82–$0AA3` | 1196/B00/0/0 | 1196/B00/0/0 | Already masks one saved sample with `$0C`. |
| A1 share one column read in X, `$0A86–$0AA7` | 1196/B00/2/0 | 1194/B00/0/0 | Still pays a load and memory updates that the expert's retained X avoids. |
| A1 right `JMP → BCC`, `$0AAD` | 1196/B00/1/0 | 1195/B00/0/0 | `CMP #29` non-taken `BCS` supplies clear C and `INC` preserves it. Expert right path falls through after `INX`; this retains a branch and is below the admission bar. |
| A2 share a movement return, `$0AA0/$0AB4` | Overlap | 1197/AC0/0/1 | No saving. A `BNE` after decrementing `jumpSteps` is also false on the last ascent update, so cannot serve as an unconditional transfer. |
| A2 publication's C clear + `BEQ` at win token, `$0C99/$0C9A` | 1195/B00/0/0 | 1195/B00/0/0 | Shorter only with a new proof of C clear at the bound call's return. The second-pointer overflow produces C set; ordinary phase values would have to be proved. The complete equivalent win path still exceeds the expert cost. |
| A2 same-width floor predicate, `$0C0D/$0C0F` | 1196/B00/0/0 | 1196/B00/0/0 | `EOR #$FF; CMP #$EC` ties the selected 4-byte ground arm; the one-byte floor saving instead appears in C3. |
| A3 terminal adjacency, `$09D5` | Overlap | 1193/A80/0/4 | Page crossings and no marked terminal continuation in the ordinary lowering. |
| A3 keep X=3 across initial publication, `$09A6/$09A8/$09B3/$09B5` | 1196/B00/2/0 | 1196/B00/2/0 | Same complete bytes; otherwise needs a preserved X proof. |
| A3 both terminal and held enable | 1192/B00/1/0 | 1192/B00/1/0 | Exact adjacency is hand-imposed. The current sole-continuation producer requires a restoring caller and a returning callee. |
| A4 hold compare value across both polls, `$09B8–$09C6` | 1196/B00/2/0 | 1196/B00/2/0 | Nominal retry 9 → 7 clocks; no standalone size win, existing observer does not admit it. |
| B1 keep zero in A while X stores the column, `$099A/$099C/$099E` | 1196/B00/2/0 | 1196/B00/2/0 | Two code bytes, no complete saving, no initializer reordering. |
| B2 unsigned carried ledge index, `$0A2C/$0A2E/$0A32` | 1196/B00/2/0 | 1195/A40/1/1 | Eligible when combined with the fill below. |
| B2 signed ledge exit, `$0A2C–$0A34` | 1196/B00/2/0 | 1195/A40/1/1 | `$05B8 + $FB…$FF` writes the right places but reads `$05B3…$05B7` on the discarded access. Declined. |
| B2 share page advance with bootstrap, `$0A05–$0A16/$0A5F–$0A66` | 1196/B00/5/0 | 1192/A40/1/2 | Eligible when combined with unsigned carried index. |
| B3 omit enemy high-bit merge, `$0AEA/$0AEC` | 1196/B00/4/0 | 1192/AC0/0/2 | Enemy column 29 requires bit 1. The source-range shortcut loses the publication mutation and can propagate unwanted carry to the first pointer. |
| B3 omit initial height `CLC`, `$0ABA` | 1196/B00/1/0 | 1195/B00/0/0 | At feet 60 the third shift leaves bit 5 in C. The altered Y is off by one. |
| B3 omit second pointer `CLC`, `$0AF9` | 1196/B00/1/0 | 1195/B00/0/0 | First-pointer wrap gives `[0,3]` instead of `[0,2]`. |
| C1 note/token tri-state in the token home, `$0C53–$0C9A` | 1190/B00/0/0 | 1190/A80/0/1 | Old `$10` ungated token is nonzero but has bit 0 clear. Replacement uses zero comparison and explicit C clear; old debugger locations cannot advertise both source Booleans. |
| C1 tri-state plus both direct Boolean mirrors | Overlap | 1208/A80/0/1 | One extra resident byte and stores to seed/set/clear mirrors. Loaded extent also overlaps the hand image's original BSS. |
| C2 ten-state phase + column table, `$0987/$0C12–$0C42/$0C8B–$0C8E` | 1189/B00/0/0 | 1189/B00/0/0 | Ten table bytes. The old direction home ceases to be a Boolean at the turns; no truthful existing projection. |
| C2 phase + column and X-pixel tables | 1199/B00/5/0 | 1195/A80/1/1 | Twenty table bytes. Direct table selection ignores the seeded enemy-column publication mutation. Fixed split also overlaps BSS. |
| C3 X across both calls to `floorAt`, `$0A67–$0AAB/$0C06` | 1195/B00/0/0 | 1195/B00/0/0 | `TXA` removes one floor byte. Home remains truthful, but the comparable expert movement already keeps X beyond this window. |
| C3 extend through enemy, token and win, plus the floor byte | 1190/B00/0/0 | 1190/B00/0/0 | Keep the memory read at actor entry for direct mutation and keep movement/collision stores. Move token's literal to Y; `CPX` serves its guard and the win guard. No independent proof of all X continuations or local equal-work floor; the B2 combination adds two page penalties. |

### Linked combinations

| Tuple | Incumbent partition | Earliest priced partition | First stop or recommendation |
|---|---|---|---|
| A1 shared X + right + A2 carry | 1195/B00/3/0 | 1192/A80/0/4 | Pages and expert floor. |
| A1 shared X + A2 carry + B2 biased index | 1195/B00/4/0 | 1191/B00/0/0 | A2 carry and movement obligations. |
| A1 shared X + A2 carry + B2 fill | 1195/B00/7/0 | 1188/AC0/0/0 | Same. |
| A1 shared X + right + A2 carry + both B2 | 1195/B00/10/0 | 1185/A80/0/3 | Pages. |
| A2 carry + C3 floor-only window | 1194/B00/0/0 | 1194/B00/0/0 | A2 carry and frame obligations. |
| A1 shared X + right + A2 carry + held enable + B2 biased index | 1195/B00/7/0 | 1188/A80/0/4 | Pages. |
| Add terminal to preceding tuple | 1191/B00/6/0 | 1186/A80/1/4 | Pages and unproved terminal adjacency. |
| Also add A4 | 1191/B00/8/0 | 1184/AC0/1/0 | Raster observer and terminal continuation refusal. |
| A2 carry + B2 bias / fill, respectively | 1195/B00/2/0; 1195/B00/5/0 | 1195/A40/2/1; 1191/AC0/1/2 | Pages. |
| A2 carry + A3 combined | 1191/B00/1/0 | 1191/B00/1/0 | Unproved terminal continuation. |
| A2 carry + A3 combined + B2 bias / fill, respectively | 1191/B00/3/0; 1191/B00/6/0 | 1191/A80/3/4; 1185/B40/0/0 | Same; bias leg also has page crossings. |
| B1 + B2 bias | 1196/B00/4/0 | 1192/AC0/0/2 | Pages. |
| B1 + both B2 | 1196/B00/9/0 | 1188/AC0/1/2 | Pages. |
| A3 combined + both B2 | 1192/B00/8/0 | 1185/AC0/1/0 | Exact terminal placement is hand-imposed. |
| Also add B1 to preceding tuple | 1192/B00/10/0 | 1182/A80/0/4 | Pages and terminal. |
| Both B2 + A1 right | 1196/B00/8/0 | 1188/B40/0/0 | Right update still loses to fallthrough. |
| Both B2 + C3 floor-only window, then also A1 right | 1195/B00/7/0; 1195/B00/8/0 | 1188/AC0/0/2; 1187/AC0/0/3 | Pages. |
| Both B2 + C3 full X window | 1190/B00/7/0 | 1183/AC0/0/2 | Pages and unproved X continuations. |
| C1 tri-state + C2 phase + C3 floor-only window | 1182/B00/0/0 | 1182/AC0/0/3 | Debug evidence and pages. C2 replaces the existing reversal; C1 replaces the existing token predicate. |
| Previous tuple + A3 combined + A4 + B1 + B2 bias + narrow B3 heights and enemy bit | 1178/B00/12/0 | 1166/A00/0/0 | Smallest linked lower bound, still 60 B over target. Requires unapproved debug/terminal/raster changes and fails actor controls. Not an admissible combination. |
| **B2 unsigned bias + shared page advance** | **1196/B00/7/0** | **1189/AC0/0/0** | **Only recommendation**, subject to exact production approval and public reclosure. The measured residual after this partial improvement would be 83 B. |

### Price identities

The SHA-256 values below are the earliest-placement hand assemblies,
including the price-only and invalid-behavior contrasts. The body list
is the prefix before the sheet. All unlisted bodies follow in source
order. These images do not change the pinned 1,196 B control.

```text
A1 saved mask        dba5ea73b61d9e4e85418064fe731a3d701917717b3265de36a072ac546b30b6  main drawRoom movePlayer publishActors
A1 shared read       a60a5e773883ea427eac1e0672c347d2ce398ec01c1aba2b292a0df65736d024  main drawRoom moveEnemy playFrame finishRoom
A1 right BCC         a4dbfd9453fcf754aa8e6e4c328d50eec70e37b31e9ceb795d073cddece38f11  main drawRoom moveEnemy playFrame finishRoom
A2 movement return   532e0b25aba0775801accdba3ca7f65d2dba003100a8b08622a09af3b77df73c  main movePlayer moveEnemy playFrame
A2 frame carry       f9a7f15709161ba3cf824bed3a556e97d6ebbf0b69e85775ae2af6105d6ecc74  main drawRoom movePlayer publishActors
A2 same-size floor   f30c99c0f3ccddbdbf9a2ea8b36d9ed0cc1a386748553dee1aa39f3caf07cdee  main drawRoom movePlayer publishActors
A3 terminal          d5ab715ee58ce36afcbc0837722a62670d9fa8934247a0eef9b85b410a9e5690  main finishRoom floorAt moveEnemy playFrame
A3 held enable       2c749348f60ff68ca255ff44e94ac1293b35daa67a66b32a3f931c6e09d12352  main drawRoom movePlayer publishActors
A3 combined          435dcf3f3280dbf2f82ac6abd4ba086e802987e71c12ff03a1621c5fca57ce01  main finishRoom drawRoom movePlayer publishActors
A4 raster            35ca169f6de6de522737b00a0626bff2e29057aa70a365a9dfddd4f13b9948ef  main drawRoom movePlayer publishActors
B1 keep zero         66be89d2bf872e3926c4d3790fb5898bb7394275cd02f150453e9d4ea8c94727  main drawRoom movePlayer publishActors
B2 biased index      e6ecc36e258d9909b56e21e49492301885a62e1640634ff3940a925c8bbd1cba  main playFrame finishRoom
B2 signed index      42951be12724784440ba07311b11f219d0b90c0afd3a31873bdae2bb75fe981e  main playFrame finishRoom
B2 page advance      b7619e21fdd76842b5e2e962125655ca8ef0a3f813faab594ef5ef692f9c2fd6  main playFrame finishRoom
B3 enemy high bit    d115ed87e7f91b43a8a925649cf448f9635046683ee43187c0aaff74cd78fa8a  main floorAt drawRoom publishActors
B3 height carry      41784d0e32a1469ce0d392d3fb46e40055bb5017f7faa5e4abe1b715b948afa2  main drawRoom moveEnemy playFrame finishRoom
B3 pointer carry     963e7dcf5d71ff3e438cac1abd006ea42507aaa973140bbad906908d40843b13  main drawRoom moveEnemy playFrame finishRoom
C1 three states      26621602317dd5e40c9622fef8bb6e8e00132c50bf58b4586c0f9b2cc3ad8273  main publishActors playFrame
C1 mirrored          21b7983cc5aee8fee0e3ad85b1d039368f1857f03f0b16389835f50da48c8337  main floorAt drawRoom finishRoom
C2 phase             d00ad4c1a8e975833eeb8c2ec6ecd0a41cf089a0cec5bb2dadd6e82b53ab711e  main drawRoom movePlayer publishActors
C2 phase plus pixels f513674736c20c8c099c8857e2def4e5deb13b9e46c74ff2d28656c62e533522  main publishActors playFrame
C3 floor-only X      9986eb9398585392840c3046b0b4ba8639971db9e40f6c7702a540575feb4a05  main drawRoom movePlayer publishActors
C3 full X window     c40fe34a70e606ad9fd4a6f390020e322651d64972272f1c173027dd13fe50f6  main drawRoom movePlayer publishActors
```

In the linked-combination table's order, with paired rows read
left-to-right within each row:

```text
899ab7df1589d17f82357c9595e56c543b25edeefdd17e2d2d147991ac179851  main floorAt movePlayer publishActors
f69550dee5395624c24adb37f820f8d51237887ddc1f155dd4ae316d420ecc22  main drawRoom movePlayer publishActors finishRoom
33b469db53339e92c9abbcf856f77836bf16df6c1cba2a43cf6eff4ce2b27740  main floorAt drawRoom movePlayer
86733df346e17b633e4beb7ca6b47900033321b40a8d6b9322750aacd3d702a7  main floorAt movePlayer publishActors
be87e055f85d72c59a752d5fc17bde2941371523e264c2c00636f0bca0a3e8f4  main drawRoom movePlayer publishActors
6592e4ae8737321acd4bed668d14180e7372f81808decded9df86b70d2195c93  main floorAt moveEnemy playFrame finishRoom
2ac4edd5515ef1d119f5e061f2050e345abee8d8c9727812fa7fbd8f63711e46  main finishRoom floorAt movePlayer publishActors
113e39c4f768e881425e730f0b48bf43c0b9574e7791c0b882f04607e08cd17d  main finishRoom floorAt drawRoom movePlayer
7bf3c7e27f98ee797a442e61e64de31a43a7a8b54aef8b88d7a3416b58052d08  main playFrame finishRoom
e467e122bf0135ad6424667d6763ce9563c8539b1b1435f2508b496c56fbdbad  main floorAt drawRoom publishActors
c427038854048c525363b58bfe8a1ec1590275fff36519eb4943e204f7a5cb97  main finishRoom drawRoom movePlayer publishActors
0e8f8fe874d81b197aa54929e1d9fda240a5a23f3c78c91516a68201604f336e  main finishRoom floorAt moveEnemy playFrame
bda1056bf36b71cb2f7a77c1653ef5faac9acce0dd8e384d1ae2bf7e34458680  main finishRoom drawRoom moveEnemy publishActors playFrame
0e268db6c5d432b38cdbc160843e76fdad462259f6b0baa499b876d58295be44  main floorAt drawRoom publishActors
ba60d26cc5d4a324366ef231af785c4f91d21b04fcc90a3f3add761c5c049e28  main floorAt drawRoom publishActors finishRoom
1a9060c146c37bb9a968c80be5bb750768f89629118cde8bc86576bec47d7eb3  main finishRoom floorAt drawRoom movePlayer
c400c0c654c631dd37ece7805ada4a5ecea2590a16664a6c34f03cd909a2b69d  main finishRoom floorAt movePlayer publishActors
4e352b85648f1c57bccd285afa1359898fbdc8252eaf0341efdfaafe9d5fcf90  main drawRoom moveEnemy publishActors playFrame
7f4ef08cf6b622e105358ae4762c9c2b930c31815dfcefd029300a855a06980f  main floorAt drawRoom publishActors finishRoom
55964b9292216b5ce85023f98bad03ca6871b11c519f42774ca5b44b87af5dc4  main floorAt drawRoom publishActors finishRoom
d9b3812bf36b43b8fa10e5a8d30bcd494b16684256d8ac2f53e40e3050280d98  main floorAt drawRoom publishActors finishRoom
7b98dd2884ea019b9f01e184837b183400d041c706cc2674258a2e11a8a1cf05  main floorAt moveEnemy publishActors playFrame finishRoom
cc4c514d7eeda4c37b18cc8552e81a2482ff87113143ea0a3f5e342167b6191f  main finishRoom moveEnemy
e169189035160691f81c11023bd2a18d3361bc21abd400af2e9b00089b2260a7  main floorAt drawRoom movePlayer
```

## Reconstruct the recommended drawing probe

From the pinned public listing, resolve the following old PCs using its
strict ACME report. Keep all labels unless named below. Use the same
`--strict-segments -f cbm` invocation with scratch paths only.

| Old PC | Exact edit |
|---|---|
| `$0A05`, `$0A07`, `$0A09` | `LDX #$03`; delete `STX $05`; `LDA #$D7`. |
| `$0A0B` | After `STA $03` insert `pb_fill_advance: INX; STX $05; INC $03` with no branch between the seed and increment, or between the increment and the first store pair. |
| `$0A16` | `BEQ pb_fill_advance`. Delete the old instructions at `$0A5F`, `$0A60`, `$0A62`, `$0A64`. |
| `$0A2C`, `$0A2E`, `$0A32` | Delete `LDX #$0B`; use `STA+2 $068B,X`; use `CPX #$2D`. The ledge still writes `$06B3–$06B7`, and the hardware exit `$2D` maps to source 16. |
| `$0AF1` | Use `LDA #(<existing sprite label> / 64)`, changing only the selector byte from `$2C` to `$2B` for this placement. |

Keep the BASIC and entry origins `$0801` and `$080D`. Remove redundant
`* =` directives within and between code blocks and preserve their labels.
After entry, order `main`, `floorAt`, `drawRoom`, `movePlayer`, then
place the original 256 sprite bytes at `$0AC0`. Follow the sheet with
`moveEnemy`, `publishActors`, `playFrame`, `finishRoom` in that order.
Retain every empty BSS label as an absolute assignment to its original
address. The completely loaded extent ends at `$0CA3` inclusive; the
original first upper BSS home is `$0CAB`. No new homes or pointer aliases.
Source listing whitespace may differ; the fresh reconstruction independently
assembled byte-identically to the original hand probe:
SHA-256 `e169189035160691f81c11023bd2a18d3361bc21abd400af2e9b00089b2260a7`.

### Existing placement rule and local cost

In the ordinary sequence the exact same changed bodies occupy
`$09A3–$0BA3`; the automatic sheet aligns to `$0BC0`, with 28 bytes of
fill and 1,217 complete bytes. That hand arithmetic leg retains the old
labels, so its sheet overlaps old BSS at `$0CAB`. Ordinary compiler
closure binds those homes after the loaded extent; the ordinary hand
leg is layout evidence only. A second ordinary assembly retargets the
six upper labels from `$0CAB…$0CB0` to `$0CC0…$0CC5`. It still costs
1,217 B (`6b75ca1812adf1f313083ba1cbca4997ac45f05df17d9e9c6e30e4be83b0fa8c`).
That establishes room for the original homes at their original widths;
the compiler's closed resource vector still needs verification.
Feed the ordinary addresses, lengths and
block labels/offsets from ACME to the current `bodySpriteReservation`
and `bodiesKeepShape`: the rule returns `before = [floorAt, drawRoom,
movePlayer]`, `start = $0AC0`, `currentFill = 28`, `fill = 0`, and shape
comparison passes. `main` stays first. Nothing has to fall into a
different body. The table puts the existing first-fit choices in order.

| Body | Ordinary | Reserved | Bytes |
|---|---|---|---:|
| `main` | `$09A3` | `$09A3` | 53 |
| `floorAt` | `$09D8` | `$09D8` | 18 |
| `drawRoom` | `$09EA` | `$09EA` | 136 |
| `movePlayer` | `$0A72` | `$0A72` | 78 |
| `moveEnemy` | `$0AC0` | `$0BC0` | 50 |
| `publishActors` | `$0AF2` | `$0BF2` | 75 |
| `playFrame` | `$0B3D` | `$0C3D` | 99 |
| `finishRoom` | `$0BA0` | `$0CA0` | 4 |

All 34 relative displacements were decoded from the linked PRG and
reconciled to the assembled labels, including paths not taken by the
replay. Branches remain on their pages. The complete cost is 2 header +
12 BASIC + 919 code + 256 art + 0 fill = 1,189 B. The hand resource
vector is 1,187 loaded, 1,264 resident, 10 zero-page, 6 generated stack
and 0 helper scratch bytes. It creates no whole-path clock estimate.

| Operation | Baseline → probe | Equal-work expert |
|---|---|---|
| Initial high-pointer setup plus three page advances | 16 → 11 B; 49 → 47 nominal clocks | 11 B / 47 clocks, same 1,000 pairs and two aligned pointers. The unchanged low bytes are set to zero; bootstrap cannot reach the first store pair before both high bytes become `$04/$D8`. Subsequent wraps enter after the seeds. |
| Ledge setup and five writes | 10 → 8 B; 61 → 59 nominal clocks | 8 B / 59 clocks. The preceding ground exit supplies X=40. The old and new indexed bases have the same low-page effective and discarded read addresses; neither indexed form carries across the page. A genuinely live source counter must still observe 40/16 in the existing controls. The unchanged Room's local counter is already `notMaterialized`. |

Reference: [frozen expert, fill and ledge](../../../../../test/measurements/ledge-room-equivalent.asm#L174-L217).
These comparisons cover B2's transformed operations. The remaining draw
and whole-artifact gap is not part of this local parity result.

The branch receipt below records `PC:encoded bytes→decoded target`.
The source page is the page of `PC+2`, not the page of the opcode.

```text
09BF:F0F9→09BA 09C6:D0F9→09C1 09C9:D0EF→09BA 09CE:90E8→09B8 09DC:D007→09E5
0A2B:F0F0→0A1D 0A2F:D0F1→0A22 0A33:D0ED→0A22 0A3F:D0F8→0A39 0A47:D0F8→0A41
0A78:D013→0A8D 0A7E:D00D→0A8D 0A82:D009→0A8D 0A87:B004→0A8D 0A93:D017→0AAC
0A99:9002→0A9D 0AA2:D017→0ABB 0AA7:9002→0AAB 0AAE:D0ED→0A9D 0AB4:B0E7→0A9D
0BC3:D020→0BE5 0BCB:D005→0BD2 0BD6:D00C→0BE4 0BDC:D006→0BE4 0BEB:D0E5→0BD2
0BF0:F0E0→0BD2 0C27:9002→0C2B 0C4F:F00A→0C5B 0C5E:D024→0C84 0C64:D01E→0C84
0C6A:B018→0C84 0C70:D012→0C84 0C93:900A→0C9F 0C99:9004→0C9F
```

### Exact probe behavior and timing

The original and independently reconstructed hashes both passed the
serial binary-monitor drawing, startup and actor controls. Use the
existing `test/m1/vice-runtime.ts` PAL/6581 runtime helper with 100,000,000
cycle bound for stopped probes. Resolve source labels from the ACME
symbols; do not build a replacement PRG. At `$080D` seed `$07F8–$07FF`
with `93 91 72 41 35 26 17 08`. At drawing entry seed `$07E8=$68` and
the Color RAM nibble at `$DBE8=$D`. Stop at the actual return address
read as stack return word plus one. The canaries survive, the complete
screen and color values match, and all nine startup globals at first
publication equal `[4,20,18,1,0,0,0,0,0]` in the order player column,
feet, enemy column, enemy direction, jump steps, has token, note playing,
previous fire, animation frame. A wrong-base sizing contrast with the
same pair counts failed the exact map check before publication.

Stop at publication and use the exact ST-5 stimuli
`[player,feet,enemy,phase]`:
`[4,20,18,0]`, `[28,28,29,0]`, `[29,29,28,1]`, `[60,60,61,0]`,
`[61,61,60,1]`, `[253,253,255,0]`, `[255,255,253,1]`,
`[4,20,18,256−$2B]`, `[4,20,18,$FE−$2B]`.
Seed `$D010` with `$A4` at startup and alternate `$54/$A8` for
later observations. Restore the four seeded homes at return.
Each trace is X, Y, read/write `$D010` for the first actor, then the
same four observations for the second actor, then `$07F8` and `$07F9`.
The checks cover the source X/Y byte values, both high-X bits and
unchanged sibling bits. Both wrap pairs were `[0,2]` and `[$FE,0]`.
These stopped experiments do not measure cadence.

For clock and ordered address/value evidence use serial VICE 3.10 with
these separate arguments (the ROM files are the attested runtime
resources; `.mon`, `.log` and PRG are in the same disposable root):

```text
-default -model c64 -pal -VICIImodel 6569 -sidmodel 0 -ciamodel 0
-kernal <kernal-901227-03.bin> -basic <basic-901226-01.bin> -chargen <chargen-901225-01.bin>
-console +sound -warp +autostart-warp +autostart-delay-random -autostartprgmode 1
-controlport2device 37 -limitcycles 5030000
-moncommands <stock.mon> -monlog -monlogname <stock.log> -autostart <rebuild.prg>
```

ROM SHA-256, respectively:
`83c60d47047d7beab8e5b7bf6f67f80daa088b7a6a27de0d7e016f6484042721`,
`89878cea0a268734696de11c4bae593eaaa506465d2029d619c0e0cbccdfa62d`,
`fd0d53b8480e86163ac98998976c72cc58d5dd8eb824ed7b829774e74213b420`.
Stock monitor input:

```text
sidefx off
dummy off
trace exec $080d
trace exec $09c8
trace exec $ff48
trace exec $ea31
trace exec $ea86
trace load $d012
condition 6 if ( RL >= $f7 ) && ( RL <= $ff )
trace load $dc00
trace store $07f9
trace store $0400 $07e7
trace store $d800 $dbe7
trace store $d000 $d03f
trace store $d400 $d418
trace load $d010
trace load $dd02
trace store $dd02
x
```

For retained NMI, insert before `trace store $dd02`: `trace exec $fe43`,
`trace exec $c800`, `trace store $c100 $c101`. Immediately before `x`
add `break exec $080d` and `command 19 "playback \"<absolute scratch>/seed.mon\""`.
Resolve that playback path under the same scratch root before launch.
Exact `seed.mon`:

```text
sidefx on
bank ram
> $07f8 $93 $91 $72 $41 $35 $26 $17 $08
> $0318 $00 $c8
> $c100 $00 $00
> $c800 $48 $ad $0d $dd $8d $01 $c1 $ad $02 $dd $29 $df $8d $02 $dd $ee $00 $c1 $68 $40
bank io
> $dd02 $a7
> $dd0e $00
> $dd04 $bc $01
> $dd0d $81
> $dd0e $19
bank cpu
sidefx off
x
```

Use the same seed with `$C6 $01` instead of `$BC $01` for the separate
after-capture case. At latch 444 the handler entered at 2,971,063 and
the room subsequently read `$87` and wrote `$84`. With latch 454 the
room read `$A7` at 2,971,053, the handler entered at 2,971,071 and
wrote `$87` at 2,971,092, and the room wrote the original captured
value masked to `$A4` at 2,971,114. The 1,196 B control matched these
four after-capture clock/value observations. The handler acknowledged
`$81` exactly once and returned to the original code. This is diagnostic
retained-entry evidence, not a bound for arbitrary future interrupts.

With the same BASIC stub, the calibration body at `$080D` is
`SEI; LDA #0; STA $D011; STA $D015; LDA $DC00; LDX #16`, then
`outer: LDY #0`, `inner: DEY; BNE inner; DEX; BNE outer`,
`finish: JMP finish`. For calibration use cycle limit 2,995,000 with
`sidefx off`, `dummy off`, `trace exec $080d`, `trace load $dc00`,
`trace exec $0819`, `trace exec $0823`, `x`. The read at `$0816` and the
next opcode both stamp **2,970,613**. The first `$0823` stamp is
**2,991,190**: exactly 20,577 clocks for the decoded loop, across a PAL
frame without wrap. The program and controls enter SYS at 2,970,597.

The stock candidate separately recorded 2,047 exact drawing
address/value stores: `(0400,32),(D800,1)` at the start; `(07E7,32),
(DBE7,1)` at the end of the fill; `0720–0747` and `06B3–06B7` all 160;
then `(068D,42),(0715,62)`. Address sequence and written register were
checked at each tracepoint; dummy accesses are reconciled separately
from the final indexed operands. Candidate stock initial last-pointer
store: 2,999,214 (control: 2,999,216). After-capture retained candidate:
2,999,263 (control: 2,999,269).

Both candidate traces below had 102 line-251 acceptances, 25 distinct
foreground samples and a two-accept tail at the cycle limit. Actual
`$09C1` reads at line 251 precede the matching `$09C8` by four clocks,
and each `$0C3D` sampler follows its fourth accepting read by 18
clocks within that frame. Stock first/last sample clocks were
3,062,512/4,988,807. After-capture retained they were
3,062,516/4,988,803. Both show exactly these covered misses:

| Candidate run | Physical frame / line-251 clock window | Active `$09C1` poll before/after | `$FF48` entry / `$EA31` dispatch / `$EA86` RTI |
|---|---|---|---|
| Stock | 160 / `[3160773,3160836)` | 3160698 / 3160919 | 3160698 / 3160727 / 3160904 |
| Stock | 226 / `[4458069,4458132)` | 4458036 / 4458257 | 4458036 / 4458065 / 4458242 |
| Retained after capture | 160 / `[3160773,3160836)` | 3160686 / 3160914 | 3160695 / 3160724 / 3160901 |
| Retained after capture | 226 / `[4458069,4458132)` | 4458033 / 4458254 | 4458033 / 4458062 / 4458239 |

| Decisive trace | SHA-256 |
|---|---|
| Calibration | `6fa9a6c445686e265a479124d3b99da68118ddeadfbea9143ec83229a1944fd3` |
| Reconstructed hash, stock | `a9aece81a4949ac91105c6d3df497610f34186c2d91f00f5a090237f4b70db20` |
| Reconstructed hash, retained latch 444 | `1b377e74ae7be960d74b249c1042020645ca3014751546b88d10e2dbab75553c` |
| Reconstructed hash, retained after capture | `e021c1703bfa3e57ec3b811b15c428c7e96d78a69bf105ce9506df88e0d2e50d` |
| 1,196 B control, retained after capture | `445b9e37804b0b398d4e885011422d374b3d0f2577246cc14e96301c93c2c421` |

This is **VICE-verified / hardware-unverified** for the measured
hand image. No hand price is proof of public compiler closure. The
final public hold, fallback and matrix gates remain in Phase 2,
and parent 7.3.1/7.3.3 stay open.

Independent machine-code review checked the two equal-work instruction
costs, decoded all 34 recorded branches, evaluated the earliest split
and reviewed the decisive ST-4/5/6 observations and monitor inputs.
No finding blocked the measured scope decision. The reviewer used the
repository receipts after native permission denied scratch reads;
this was an independent review of the record, not a second run.
GPT-6.2 Sol Fast; effective effort unverified. Expert lineage:
2.0.4 at `0e2a6280ddf77e42252b7a50b85cf9ea3d732b15`, *Equivalent-Work
Accounting*, *Relative Branches and Repair Ownership* and *Transformation
Proof* (`MOS-PGM-1976`, `ACME-097-R266`, `VICE-310-MANUAL`).

## Measured production decision

**Recommended: approve B2 only**, as the single tuple that shares the
page-advance block and carries the unsigned ground exit X into the ledge
loop. The 1,189 B probe matches the frozen expert on those two operations,
removes 7 B from the complete incumbent, and uses the existing earliest
strict improvement. The ordinary placement, source checks and public
binary must still close. Any partial tuple or larger change returns to
the decision gate. The incumbent remains the measured public output
until implementation and qualification pass.

Use the existing pointer requests, fixed-loop analysis, observer and
placement transaction. Derive values from the admitted loops:
the shared increment is reachable only from exact seeds or Y wrap;
the second row receives the first row's single proven exit; the
source index bias is reversible across the entire range; both bus
addresses and live-exit eligibility must still match. No new storage,
debug representation, user-language restriction, branch repair or
placement retry. Preserve the existing frame and floor proof mirrors
and re-run their final consumers. Use one new candidate suffix
`:drawing-bias-fill` immediately after `:enemy-reversal-branch`, after
the unchanged 1,196 B entrant is independently known feasible.

**Exact production scope requested** (paths relative to repo):

| Path | Edit boundary | File-size assessment |
|---|---|---|
| `packages/compiler/src/machine/lower-pointer-screen-fill.ts` | Exact symbolic bootstrap and wrap splice for the existing two-pointer fill. | 118 lines, under threshold. |
| `packages/compiler/src/machine/lower-ordered-screen-fill.ts` | Exact carried index after the matched held-tile producer, including operand/bound translation; keep the old held-tile form. | 178, under threshold. |
| `packages/compiler/src/machine/machine-types.ts` | One explicit candidate fact in the existing machine source facts. | 952, existing keep-whole decision for the shared representation. |
| `packages/compiler/src/machine/lower.ts` | Invoke the two exact changes only for the new tuple. | 1,029, existing keep-whole decision for the single lowering transaction. |
| `packages/compiler/src/services/size-observer-screen-fill.ts` | Separate exact bootstrap and carried-index checks, preserving original proofs, byte/effect/span accounting and certified access checks. | 650, under threshold. |
| `packages/compiler/src/services/size-frame-delivery.ts` | Thread the tuple through the exact expected-body mirror and offer one successor through the existing closer. | 768, existing keep-whole decision for the sealed candidate sequence. |
| `test/rd06/drawing-bias-fill-size.spec.test.ts` (new) | Independent public cost/placement witness and an earlier-proof-preserving refusal control. | New focused witness. |
| `packages/compiler/src/services/size-observer-screen-fill.impl.test.ts` | Add narrow mutation checks for alias, first page, bypass and wrap paths, and mismatched indexed discard/final addresses. | 220, under threshold. |

Use the negative variant changing only the ledge destination expression
from `SCREEN + LEDGE * SCREEN_WIDTH + column` to `$0700 + column`.
The disposable control actually selected the 1,196 B frame/reversal
predecessor and contains `STA $0700,X`. Carrying the index would encode
`$06E3 + X` for X=40…44 and discard reads at `$060B…$060F`, whereas
the existing recipe discards at `$070B…$070F`. The post-change control
must preserve that predecessor, demonstrate that this precise mismatch
refused the new guard, and keep invariant failure separate. The existing
`none` and `size` live counter tests passed 2/2 with source exits 40/16.

**Exact existing-oracle edits requested**, only after independently
qualifying the new public hash and clearing the applicable scoped
reviews:

1. In `test/rd05/vic-sprite-cost-reversal.impl.test.ts`, retain
   `frameWin`'s current assembly, regex and feasible entrant. Rename its
   regex variable to `frameWinIncumbent` without altering its pattern.
   Use identical full regex text for the new `selected` except insert
   `:drawing-bias-fill` after `:enemy-reversal-branch`. Add `drawing`
   to `assemble` with the existing cost fixture and add
   `entrant(selected, drawing.bytes)`. Replace the winner equality
   `expect(published.equals(frameWin.bytes)).toBe(true)` with
   `expect(published.equals(drawing.bytes)).toBe(true)` and retain the
   earlier result as `expect(frameWin.bytes).toHaveLength(1196)` plus
   `expect(published.length).toBeLessThan(frameWin.bytes.length)`.
   Keep every other named entrant, comparison and assertion.
2. In `packages/compiler/test-support/sprite-suffix-cost-fixture.ts`,
   add one accessor `drawingBiasFillPlacement()` requiring the exact
   new feasible tuple and serializing its own closed layout for that
   test's independent strict ACME run, following `privateFrameWinPlacement()`.
   Preserve existing fixture accessors and fallback predicates.
3. In `test/rd06/actor-publication-wrap-vice.impl.test.ts`,
   `test/rd06/frame-delivery-evidence.impl.test.ts`,
   `test/rd06/frame-register-evidence.impl.test.ts` and the positive
   winner in `test/rd06/held-drawing-tile-placement.impl.test.ts`,
   insert only `:drawing-bias-fill` after `:enemy-reversal-branch` in
   the unchanged Room winner arm. Preserve the actor body length 75,
   exact tail and wrap assertions, all debug location reads, both
   held-tile candidates and the exact timing refusal, counts, negative
   selectors and all other assertions. The actor body relocates and its
   art operand remains relative to the existing linked sprite symbol.

Both existing test-support files are below their applicable size signals.
File-size decisions for larger production files already live in
`codeops/file-size-decisions.md`. The frozen ST-10 source still has SHA-256
`a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`.
Room, both twins, `spec/`, artifact formats and all other test oracles
stay under their existing authority.

## Public implementation result

The approved tuple reclosed through the existing guarded frame recipe and
sprite-body reservation. The unchanged public example selects
`:frame-win-carry:enemy-reversal-branch:drawing-bias-fill:private-byte-arguments:guarded-support:sprite-between-bodies`.
Strict ACME independently reproduced its emitted PRG:
`596269879d3dd106bdcbc491af7b4112e9aa986412877f98d46cdedc3464d477`.
The generated listing hashes to
`36a94fbfa861d48e57b091023d6d85486b6a96db1c1d2a5b85b14f006ab16df7`.

The public image has 1,189 complete bytes, the same `$0AC0` split and
all 34 branch encodings as the hand trial. It differs from that trial in
exactly 77 low operand bytes in absolute instructions, each addressing
a resident home or startup snapshot field moved down 7 bytes from the
old `$0CAB…$0CE9` range. The load header, code lengths and origins,
zero-page operands, sprite data, branch pages and timing paths all
match the hand trial. This is 1,187 loaded, 1,264 resident, 10 ZP, 6 peak
generated stack and 0 helper scratch bytes. The separately feasible
1,196, 1,203 and 1,209 B recipes remain in the cost record. Rebuilding
the 32 public cases changed only Room `size`.

The `$0700` control reaches the carried-index check and gets
`Carried row index changes a discarded read or effective write`;
the 1,196 B frame/reversal incumbent remains its winner. The ground exit
alias resolves to the same linked address as the carried ledge loop.
The X difference at the ledge exit is checked across actual callers
using the existing frame continuation proof. Using the raw graph would
follow the already disproved enemy reversal edge and reject this probe.

The public SHA passed pin-free PAL VICE replay: map and two canaries,
nine initial globals, and nine actor cases that check ordered `$D010`
accesses, coordinates, sibling bits and pointers, including `[0,2]`
and `[$FE,0]`. Stock and both retained-entry traces matched all 2,047
ordered drawing addresses and values on this exact hash. The fresh
20,577-clock calibration, 102 line-251 acceptances, 25 samples and
two fully covered IRQ windows match the hand receipt above. The
latch-444 and latch-454 startup observations also match their recorded
read/write order and clocks. The exact public native trace digests:

| Trace | SHA-256 |
|---|---|
| Stock | `554903bc6c29f848f8c19a80eb8f4c9861f3d17cf2d9d5a5176f6ec65d1c8627` |
| Retained before capture | `7249ac837cb029399621c7f96ae6ddb2ca269aba0895be02efccfe4736d4406f` |
| Retained after capture | `a7eae13fcfb5176a683c03d51497115053b93fe77e8bef25d2f304258e4bb1dc` |

This is **VICE-verified / hardware-unverified** for the measured
public paths. It is not the eventual parity image.

### Verification before updating the approved winner assertions

- The independent public witness went RED only at `1196 <= 1189`.
  The earlier-proof-preserving control passed at 1,196 B. Both passed
  after implementation.
- Ten placed drawing observer tests passed. Six distinct injections
  exercise the first page, aliased advance, first-entry bypass, wrap,
  tail and wrong effective ledge address. The exact `$0700` source
  control exercises the separate discarded-read mismatch. On the
  closed frame graph, adding `TXA` immediately after drawing's single
  counted `JSR` invalidates the carried-X continuation check.
- Another 28 directed compiler cases covering held rows and tile,
  sprite placement and frame carry passed. Three existing injected
  invariant/no-publication controls passed; they test terminal
  publication handling separately from the `$0700` fallback.
- Three serial ordered-drawing VICE cases passed: both 40/16 logical
  exit controls and the selected original Room fill/ground/ledge case.
- Independent correctness, machine-code, SFA/ABI and platform reviews
  cleared the scoped linked proof. Correctness finding RV-001 identified the missing
  wrong-effective-address mutation; the new distinct case now passes.
  The reviewers checked code and recorded public receipts; none
  launched a second emulator or modified the frozen inputs.

### Remaining complete-PRG gap

On compiler checkpoint `be89f943`, the frozen ST-10 source was copied byte
for byte to an isolated Vitest directory. Its source SHA-256 remained
`a48c18737ccfe1594beed70215c9eaa03f2d8ab3a15f20e72949b42cd2fc9c4c`.
The single test reached line 89 and failed only at `expected 1189 to be
less than or equal to 1106`. Both Room source pins, the frozen expert
SHA-256 and length, and both PRG load-header checks passed. The public
SHA-256 above was reconfirmed against independent strict ACME.
ST-10 remains outside normal discovery.

| Cost bucket | Public above expert |
|---|---:|
| Player, frame and `main`/terminal control | 50 B |
| Game-state initialization | 14 B |
| Drawing after the shared advance and carried index | 3 B |
| Actor publication | 11 B |
| Enemy movement including reference tables | 7 B |
| Floor helper | 1 B |
| Loaded fill | −3 B |
| **Total** | **83 B** |

The first larger control obstacle is the terminal call: no existing
ordinary continuation producer marks that nonreturning tail for the
adjacent fallthrough. The private-state trials need truthful debug
locations, and the short actor forms fail the byte-coordinate or pointer
mutations. The measured 1,166 B cross-batch contrast remains
non-equivalent and is still 60 B over the ceiling. T-304 remains 36/37;
DEF-21 and final-hash parent reviews and cadence stay open.
This closes the bounded measurement and approved promotion plan at
14/14 tasks. The complete release gate was not run for this checkpoint.

### Ordered-fill oracle decision

Before AR-P2, the expanded checkpoint ran the unchanged
[`ordered-screen-fill.spec.test.ts`](../../../../../test/rd06/ordered-screen-fill.spec.test.ts).
Twenty cases passed. The public Room case failed at the pointer high-byte
assertion: `pointer high byte is not set up for every cell: expected [ 5, 3 ]
to not include 5`. This is a separate, protected specification test
outside the six AR-P1 oracle edits.

`innerLoops` treats each physical span between a backward branch and its
target as an inner loop. In the actual public image `BEQ $0A1D` at
`$0A2B` is immediately after `INY`. It reaches `INX; STX $05; INC $03`
only when Y wraps. The per-cell `BNE` instructions at `$0A2F/$0A33` both
return to `$0A22`, after those writes. Serial VICE ran the unchanged
ordered-drawing test; all 1,000 pairs and both live-exit controls passed.
This is a mismatch between the intended no-per-cell-setup assertion and
the lexical span it uses, not an observed per-cell pointer update.

The six AR-P1 oracle edits passed independent scope review and their
protected checkpoints: five integration files, 8/8 cases, and two
serial actor VICE files, 3/3 cases. Those cases reached the monitor
checks; the wrap implementation test also checked the selected suffix
and its unchanged 75-byte actor body and tail. The ordered-fill failure
was the sole observed blocker. Build and typecheck passed.

**Approved in AR-P2, exact path and boundary:** edit only
`test/rd06/ordered-screen-fill.spec.test.ts`. Let only the unchanged
Room case use the exception in `expectIndexedCells`. Exclude only the
two matched pointer **high-byte instruction positions** from the
per-cell write check after recognizing this shared page-advance loop:
`INX; STX <screen high>; INC <color high>` immediately before the
two ordered indirect stores, with no different Y definition before
`INY; BEQ <advance>`. Require the seeded initial fallthrough, and
require ordinary cell repeats to target the store body after the
advance. Reject additional transfers into either update (including
through aliases) and into the `BEQ` without executing `INY`.
Confirm the operands resolve to those stores' distinct `pointer+1`
addresses. Keep `innerLoops`, the low-byte assertion, unrecognized-shape
rejection, store-coverage, scalar-store and size assertions, all other
callers, and existing fixture expectations. Add a positive exact wrap
fragment and three one-change negatives: invert `BEQ`, redirect an
ordinary repeat through an alias onto a high-byte write, or add a
same-address write on the per-cell path. Re-run the entire 21-case
suite plus the new contrasts and independently review the exact diff.
This scope adds no production code, runtime contract or changed PRG.

The new positive fragment reproduced the original assertion failure.
Independent review finding RV-002 found that text-only recognition could miss a
flag-setting instruction between segments or a transfer through an
equated address. A further control entered the routine at `BEQ`,
bypassing `INY`. All three reproduced before their fixes. The correction
compares contiguous linked bytes from the resolved `drawRoom` entry
through both cell repeats and rejects alternate local transfers into
that guarded range. Independent review cleared that exact correction.
The full ordered-fill integration file passed **28/28**, including
all original checks and seven new fragment controls. A fresh public
build and strict independent ACME again matched the exact 1,189 B hash
above. The three selected drawing VICE cases ran serially and passed,
including the unchanged original Room path and both 40/16 live-exit
controls.
