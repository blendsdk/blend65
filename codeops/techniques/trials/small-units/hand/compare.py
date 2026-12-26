#!/usr/bin/env python3
"""Compare the hand-written ladder units with the compiler's builds on the same inputs.
compare.py            all units, writes results.json
compare.py unit...    some units
compare.py --errors   plant one error per unit and check that the comparison notices it
Checked: result, every global at the end, stores to placed arrays, every access to $C000-$C011, $0400-$07FF and
$D000-$DFFF in order, stack balance, decimal flag, and that nothing else is written."""
import ctypes, json, os, random, re, statistics, subprocess, sys
H = os.path.dirname(os.path.abspath(__file__)); T = '/tmp/opencode/ladder'; os.makedirs(T, exist_ok=True)
B = os.environ['LADDER_BUILDS']; TAG = 'c64-pal-prg-kernal-6581'
so = f'{T}/sim.so'
if not os.path.exists(so) or os.path.getmtime(so) < os.path.getmtime(f'{H}/sim.c'):
    subprocess.run(['gcc', '-O2', '-shared', '-fPIC', '-o', so, f'{H}/sim.c'], check=True)
L = ctypes.CDLL(so); L.sim_new.restype = ctypes.c_void_p
for f, t in (('mem', ctypes.c_uint8), ('watch', ctypes.c_uint8), ('touched', ctypes.c_uint8), ('vol', ctypes.c_uint32), ('st', ctypes.c_uint32)):
    g = getattr(L, 'sim_' + f); g.restype = ctypes.POINTER(t); g.argtypes = [ctypes.c_void_p]
L.sim_run.argtypes = [ctypes.c_void_p] + [ctypes.c_int] * 7 + [ctypes.POINTER(ctypes.c_int)]
STOP = 0x3f00
PLACED = {'cell-address': (0x8800, 1000), 'copy-text': (0x8800, 1000), 'fill-tile': (0xa000, 8000), 'fixed-offsets': (0xa000, 256), 'table-lookup': (0xc100, 40)}


class Machine:
    def __init__(s, image, base, writable):
        s.h = L.sim_new(); s.m = L.sim_mem(s.h); s.w = L.sim_watch(s.h); s.t = L.sim_touched(s.h); s.v = L.sim_vol(s.h); s.s = L.sim_st(s.h)
        R = random.Random(9)
        for i in range(65536): s.m[i] = R.randrange(256)
        for i, b in enumerate(image): s.m[base + i] = b
        for a in list(range(0x4000, 0xc000)) + list(range(0xc100, 0xc200)): s.w[a] = 2
        for a in list(range(0xc000, 0xc012)) + list(range(0xd000, 0xe000)) + list(range(0x400, 0x800)): s.w[a] = 1
        for a in list(range(0x100, 0x200)) + list(writable): s.w[a] = 4
        s.out = (ctypes.c_int * 11)(); s.reg = (7, 99, 201, 0x81)

    def run(s, pc, stop, call, regs=None):
        a, x, y, p = regs or s.reg
        r = L.sim_run(s.h, pc, stop, a, x, y, p, call, s.out); o = s.out
        s.reg = tuple(o[0:4])
        err = f'stopped wrong ({r})' if r else 'wrote outside its memory at $%04x from $%04x' % (o[10], o[9]) if o[8] else 'stack' if o[4] != (2 if call else 0) else 'decimal' if o[3] & 8 else ''
        return err, s.v[0:o[6]], s.s[0:o[7]], o[5]

    def get(s, a, n): return sum(s.m[a + i] << 8 * i for i in range(n))
    def put(s, a, n, v):
        for i in range(n): s.m[a + i] = v >> 8 * i & 255


class Ours:
    """The compiler's build: addresses come from its memory report, names from the source text."""
    def __init__(s, u, mode):
        f = f'{B}/{u}-{TAG}-{mode}'; src = open(f'{H}/../units/{u}.blend').read()
        prg = open(f + '.prg', 'rb').read(); s.param = {}; s.glob = {}; s.code = {}; s.table = 0; ram = set()
        for i in json.load(open(f + '.memory.json'))['intervals']:
            if i['addressSpaceId'] != 'cpu16': continue
            a, b = i['start'], i['end']; q = re.search(r'game\.blend:(\d+):(\d+)$', i['id']); text = src[int(q[1]):int(q[2])] if q else ''
            if i['kind'] == 'code' and '.fn.' in i['id']: s.code[re.match(r'(?:export )?function (\w+)', text)[1]] = (a, b)
            elif ':parameter:' in i['id']:   # one slot may be shared by a parameter and a local: '...:parameter:file:from:to+...'
                for f0, f1 in re.findall(r':parameter:src/game\.blend:(\d+):(\d+)', i['id']): s.param[src[int(f0):int(f1)].split(':')[0]] = (a, b - a)
            elif i['id'].startswith('global.'):
                n = re.match(r'(?:place\(.*?\) )?(?:let|const) (\w+)', text)[1]
                if text.startswith('const') or 'const' in text[:30]: s.table += b - a
                elif not text.startswith('place'): s.glob[n] = (a, b - a); ram |= set(range(a, b))
            if i['kind'] in ('sfa', 'zeroPage', 'bss') and a < 0x4000: ram |= set(range(a, b))
        s.ram = ram; s.m = Machine(prg[2:], prg[0] | prg[1] << 8, ram)
        s.fn = next(n for n in s.code if n != 'main'); s.loop = s.code['main'][0]
        s.bytes_main = s.code['main'][1] - s.code['main'][0]; s.bytes_fn = s.code[s.fn][1] - s.code[s.fn][0]


class Hand:
    def __init__(s, u, text=None):
        path = f'{H}/{u}.asm'
        if text is not None: path = f'{T}/planted.asm'; open(path, 'w').write(text)
        r = subprocess.run(['acme', '--format', 'cbm', '-o', f'{T}/h.prg', '--symbollist', f'{T}/h.sym', path], capture_output=True, text=True)
        if r.returncode or 'Warning' in r.stderr: sys.exit(r.stderr)
        s.sym = {m[1]: int(m[2], 16) for m in re.finditer(r'^\s*(\w+)\s*=\s*\$([0-9a-f]+)', open(f'{T}/h.sym').read(), re.M)}
        prg = open(f'{T}/h.prg', 'rb').read()
        s.image = prg[2:]; s.base = prg[0] | prg[1] << 8

    def machine(s): return Machine(s.image, s.base, list(range(2, 0x90)) + list(range(0xc00, 0xc12)))
    def size(s, form):
        a = s.sym.get(form + '_entry', s.sym[form]); e = s.sym[form + '_end']; t = s.sym.get(form + '_tab', e)
        return e - a, e - t


w8 = lambda R: R.randrange(256); w16 = lambda R: R.choice([R.randrange(65536), R.randrange(1024), 65535 - R.randrange(300), 0x7fff + R.randrange(-200, 200) & 65535])
lo = lambda v: v & 255
hi = lambda v: v >> 8 & 255


def outside(u, a):  # the store must not land in program, stack or logged I/O: keep it in $4000-$BFFF
    return not 0x4000 <= a & 65535 < 0xbff0


# unit: globals {name: hand symbol}, arguments(R, k) -> dict or None, typical(R) -> dict, globals in range(R), hand registers, result
def U(glob, args, typical, regs, ret=None, gany=None, gtyp=None, zp=None):
    return dict(glob=glob, args=args, typical=typical, regs=regs, ret=ret, gany=gany or (lambda R: {}), gtyp=gtyp or gany or (lambda R: {}), zp=zp or {})


def cell(R, k): return dict(column=(k >> 8) * 7 + w8(R) & 255 if k > 2047 else [0, 1, 39, 40, 127, 128, 254, 255][k >> 8], row=k & 255, code=w8(R))
def en(R, alive): return {'enemies': sum((w8(R) if i % 3 < 2 else alive(R)) << 8 * i for i in range(18))}
EDGE = [0, 1, 7, 8, 63, 64, 65, 255, 256, 257, 1983, 1984, 2039, 2040, 2047, 2048, 32767, 32768, 65535]


def near(R, k):
    e = k & 255; base = [e * 8, (e + 8 & 255) * 8]
    pick = lambda b: R.choice([b + R.randrange(-2, 3) & 65535, R.choice(EDGE), w16(R)])
    return dict(left=pick(base[0]) if R.random() < .5 else base[0] + R.randrange(600), right=pick(base[1]), edge=e)


UNITS = {
    'cell-address': U({}, cell, lambda R: dict(column=R.randrange(40), row=R.randrange(25), code=w8(R)), lambda a: (a['row'], a['code'], a['column'])),
    'clamp-signed': U({'speed': 'speed'}, lambda R, k: dict(amount=w16(R)), lambda R: dict(amount=R.randrange(-64, 192) & 65535), lambda a: (lo(a['amount']), hi(a['amount']), 77),
                      gany=lambda R: {'speed': R.choice([w16(R), R.randrange(-100, 165) & 65535, 160, 159, 161, 65440, 65439, 65441])}, gtyp=lambda R: {'speed': R.randrange(-96, 161) & 65535}),
    'copy-text': U({}, lambda R, k: dict(at=w16(R)), lambda R: dict(at=R.randrange(992)), lambda a: (lo(a['at']), hi(a['at']), 77)),
    'fill-tile': U({}, lambda R, k: dict(cell=w16(R) if k > 1200 else k, pattern=w8(R)), lambda R: dict(cell=R.randrange(1000), pattern=w8(R)), lambda a: (lo(a['cell']), hi(a['cell']), a['pattern'])),
    'fixed-offsets': U({}, lambda R, k: dict(cell=k & 255), lambda R: dict(cell=R.randrange(32)), lambda a: (a['cell'], 5, 77)),
    'hit-test': U({}, lambda R, k: dict(ax=k & 255, ay=(q := w8(R)), bx=k >> 8 & 255 if k > 9000 else (k + R.randrange(-14, 15)) & 255, by=(q + R.randrange(-18, 19)) & 255 if k & 1 else w8(R)),
                  lambda R: dict(ax=w8(R), ay=w8(R), bx=w8(R), by=w8(R)), lambda a: (a['ax'], 5, a['ay']), ret='C0', zp={'bx': 'bx', 'by': 'by'}),
    'joystick': U({'shipX': 'shipX', 'shots': 'shots'}, lambda R, k: dict(stick=k & 255), lambda R: dict(stick=w8(R)), lambda a: (a['stick'], 5, 77),
                  gany=lambda R: {'shipX': R.choice([0, 1, 254, 255, w8(R)]), 'shots': R.choice([0, 1, 2, 3, 4, w8(R)])}, gtyp=lambda R: {'shipX': w8(R), 'shots': R.randrange(4)}),
    'move-enemies': U({'enemies': 'enemies'}, lambda R, k: dict(amount=w8(R)), lambda R: dict(amount=w8(R)), lambda a: (99, 5, a['amount']),
                      gany=lambda R: en(R, lambda R: R.choice([0, 1, w8(R)])), gtyp=lambda R: en(R, lambda R: R.randrange(2))),
    'move-fraction': U({'x': 'x', 'drift': 'drift'}, lambda R, k: {}, lambda R: {}, lambda a: (99, 5, 77), ret='A', gany=lambda R: {'x': w16(R), 'drift': w16(R)}, gtyp=lambda R: {'x': w16(R), 'drift': R.randrange(-128, 128) & 65535}),
    'range-test': U({}, near, lambda R: dict(left=R.randrange(320), right=R.randrange(320), edge=R.randrange(32)), lambda a: (99, 5, a['edge']), ret='C1', zp={'left': 'left', 'right': 'right'}),
    'sound': U({}, lambda R, k: dict(pitch=w16(R), wave=k & 255), lambda R: dict(pitch=w16(R), wave=w8(R)), lambda a: (lo(a['pitch']), hi(a['pitch']), a['wave'])),
    'table-lookup': U({}, lambda R, k: dict(x=k & 255), lambda R: dict(x=w8(R)), lambda a: (a['x'], 5, 77)),
    'timer-state': U({'state': 'state', 'timer': 'timer'}, lambda R, k: {}, lambda R: {}, lambda a: (99, 5, 77),
                     gany=lambda R: {'state': R.choice([0, 1, 2, 3, 254, 255, w8(R)]), 'timer': R.choice([0, 0, 1, w8(R)])}, gtyp=lambda R: {'state': R.randrange(3), 'timer': R.randrange(61)}),
    'two-digits': U({}, lambda R, k: dict(points=k & 255), lambda R: dict(points=R.randrange(100)), lambda a: (a['points'], 5, 77)),
}


def words(log): return ' '.join('%s%04x%s' % ('?rwd'[v >> 24], v & 65535, '=%02x' % (v >> 16 & 255) if v >> 24 == 2 else '') for v in log[:8])


def compare(u, form, ours, hand, n, seed, typical=False, stop_at=1):
    """Return (cases, failures, first failure, our cycles, hand cycles)."""
    d = UNITS[u]; R = random.Random(seed); h = hand.machine(); size = hand.size(form)[0]; o = ours.m; fails = 0; first = ''; co = []; ch = []; cases = 0
    fn = form.startswith('fn'); entry = hand.sym.get(form + '_entry', hand.sym[form]); head = hand.sym[form]
    reorder = u in ('copy-text', 'fill-tile') and form.endswith('size')   # declared: same stores, other order
    def setg(vals):
        for g, v in vals.items():
            a, k = ours.glob[g]; o.put(a, k, v); h.put(hand.sym[d['glob'][g]], k, v)
    setg(d['gany'](R))
    if u in PLACED:
        a, k = PLACED[u]
        for i in range(k): v = w8(R); o.m[a + i] = v; h.m[a + i] = v
    for k in range(n):
        if fn:
            args = d['typical'](R) if typical else d['args'](R, k)
            if u == 'copy-text' and any(outside(u, 0x8800 + args['at'] + i) for i in (0, 8)) or u == 'fill-tile' and outside(u, 0xa000 + args['cell'] * 8): continue
            setg((d['gtyp'] if typical else d['gany'])(R))
            for p, v in args.items(): o.put(*ours.param[p], v)
            for p, z in d['zp'].items(): h.put(hand.sym[z], ours.param[p][1], args[p])
            regs = d['regs'](args) + (R.choice([0, 1, 0x81, 0x42, 0xc3]),)
            eo, vo, so_, c1 = o.run(ours.code[ours.fn][0], STOP, 1, (R.randrange(256), 3, 5, 0x81))
            eh, vh, sh, c2 = h.run(entry, STOP, 1, regs)
            what = str(args)
        else:
            if not typical and R.random() < .4: setg(d['gany'](R))
            if k < 1024 and not typical: inp = ((k & 255), [w8(R), k >> 2 & 255, 255 - (k & 255), 90 + R.randrange(-20, 21)][k >> 8], w8(R))
            elif u == 'hit-test' and not typical: a = w8(R); inp = (a, 90 + R.randrange(-20, 21), a + R.randrange(-14, 15) & 255)
            elif u == 'range-test' and not typical: c = w8(R); inp = ((c & 31) * 8 + R.randrange(-3, 4) & 255 if k & 1 else w8(R), (c & 31) * 8 + 64 + R.randrange(-3, 4) & 255 if k & 2 else w8(R), c)
            else: inp = (w8(R), w8(R), w8(R))
            for i, v in enumerate(inp): o.m[0xc000 + i] = v; h.m[0xc000 + i] = v
            eo, vo, so_, c1 = o.run(ours.loop, ours.loop, 0)
            if k == 0 and entry != head: h.run(entry, head, 0)   # what stands once before the loop
            eh, vh, sh, c2 = h.run(head, head, 0)
            what = 'input %d %d %d' % inp
        cases += 1; why = ''
        if reorder: so_ = sorted(so_); sh = sorted(sh)
        if eo: why = 'COMPILER VERSION ' + eo
        elif eh: why = eh
        elif vo != vh: why = f'accesses {words(vo)} / {words(vh)}'
        elif so_ != sh: why = f'stores {words(so_)} / {words(sh)}'
        else:
            for g, (a, w) in ours.glob.items():
                if o.get(a, w) != h.get(hand.sym[d['glob'][g]], w): why = f'{g} {o.get(a, w):x} / {h.get(hand.sym[d["glob"][g]], w):x}'
            if fn and d['ret']:
                r = h.reg[0] if d['ret'] == 'A' else (h.reg[3] & 1) == int(d['ret'][1])
                want = o.reg[0] if d['ret'] == 'A' else o.reg[0] != 0
                if r != want: why = f'result {want} / {r}'
        if why:
            fails += 1; first = first or f'{what}: {why}'
            if fails >= stop_at: break
        if not (k == 0): co.append(c1); ch.append(c2)
    return cases, fails, first, co, ch, o, h


PLANT = {  # one wrong instruction per unit, present in every form that is named
    'cell-address': ('  and #31', '  and #30', 'loop'), 'clamp-signed': ('cpy #$a0', 'cpy #$9f', ''), 'copy-text': ('bcc +\n  inx', 'bcc +\n  nop', 'loop'),
    'fill-tile': ('ldy #7', 'ldy #6', 'size'), 'fixed-offsets': ('lda #$3c', 'lda #$3d', ''), 'hit-test': ('cmp #12', 'cmp #13', ''), 'joystick': ('cpx #3', 'cpx #4', ''),
    'move-enemies': ('  clc\n  adc', '  sec\n  adc', ''), 'move-fraction': ('cpy #$80', 'cpy #$81', ''), 'range-test': ('  asl\n  asl\n  asl', '  asl\n  asl\n  nop', ''),
    'sound': ('ora #1', 'ora #2', ''), 'table-lookup': ('and #7', 'and #3', ''), 'timer-state': ('cpy #3', 'cpy #4', ''), 'two-digits': ('ldx #47', 'ldx #46', 'size'),
}


def main():
    names = [a for a in sys.argv[1:] if a in UNITS] or list(UNITS); res = {}
    if '--errors' in sys.argv:
        ok = True
        for u in names:
            old, new, only = PLANT[u]; good = open(f'{H}/{u}.asm').read()
            text = re.sub(re.sub(r'\\\n(\\ )+', r'[^\\n]*\\n\\s+', re.escape(old)), new, good)
            assert text != good, u
            g, b = Hand(u), Hand(u, text)
            for form in sorted(k[:-4] for k in g.sym if re.match(r'(fn|loop)_(size|speed)_end$', k)):
                a, e = g.sym.get(form + '_entry', g.sym[form]) - g.base, g.sym[form + '_end'] - g.base
                if g.image[a:e] == b.image[a:e]: continue
                c, f, why, *_ = compare(u, form, Ours(u, 'size'), b, 20000, 5, stop_at=10**9); ok &= f > 0
                print(f'{u:14} {form:10} {"noticed" if f else "MISSED "} in {f} of {c} cases   {why[:90]}')
        print('every planted error noticed' if ok else 'SOMETHING MISSED'); sys.exit(not ok)
    allok = True
    for u in names:
        hand = Hand(u); forms = [k[:-4] for k in hand.sym if re.match(r'(fn|loop)_(size|speed)_end$', k)]; res[u] = {}
        assert {'fn_size', 'loop_size'} <= set(forms), f'{u}: a form is missing'
        for mode in ('none', 'size', 'speed'):
            for form in sorted(forms):
                ours = Ours(u, mode); n = 20000
                c, f, why, co, ch, o, h = compare(u, form, ours, hand, n, 1); allok &= not f
                if f: print(f'{u} {mode} {form}: DIFFERENT {why}')
                ours2 = Ours(u, mode); c2, f2, why2, to, th, o2, h2 = compare(u, form, ours2, hand, 6000, 2, typical=True); allok &= not f2
                if f2: print(f'{u} {mode} {form} typical: DIFFERENT {why2}')
                fn = form.startswith('fn'); b, t = hand.size(form)
                og = {a + i for a, k in ours.glob.values() for i in range(k)}; hg = {hand.sym[s] + i for g, s in UNITS[u]['glob'].items() for i in range(ours.glob[g][1])}
                used = lambda m, state, rng: sum(1 for a in rng if m.t[a] and a not in state)   # working storage, program state not counted
                res[u][f'{mode}/{form}'] = dict(cases=c + c2, fails=f + f2, ours_bytes=ours.bytes_fn if fn else ours.bytes_fn + ours.bytes_main, ours_table=ours.table, hand_bytes=b - t, hand_table=t,
                    ours_typ=statistics.mean(to), hand_typ=statistics.mean(th), ours_worst=max(co + to), hand_worst=max(ch + th),
                    ours_zp=used(o, og, range(2, 256)), hand_zp=used(h, hg, range(2, 256)), ours_ram=used(o, og, range(0x800, 0x4000)), hand_ram=used(h, hg, range(0x800, 0x4000)))
    old = json.load(open(f'{H}/results.json')) if len(names) < len(UNITS) and os.path.exists(f'{H}/results.json') else {}
    old.update(res); json.dump(old, open(f'{H}/results.json', 'w'), indent=1)
    for u in names:
        for k, r in res[u].items():
            if k.split('/')[0] == 'none': continue
            print(f"{u:14} {k:17} cases {r['cases']:6} bytes {r['ours_bytes']:3}+{r['ours_table']} / {r['hand_bytes']:3}+{r['hand_table']:<3} typ {r['ours_typ']:6.1f} / {r['hand_typ']:5.1f} worst {r['ours_worst']:4} / {r['hand_worst']:3}  zp {r['ours_zp']}/{r['hand_zp']} ram {r['ours_ram']}/{r['hand_ram']}")
    print('ALL EQUAL' if allok else 'DIFFERENCES FOUND'); sys.exit(not allok)


if __name__ == '__main__': main()
