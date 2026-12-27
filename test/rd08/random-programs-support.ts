/**
 * Random small Blend65 programs whose results are known without a compiler:
 * `generate` makes a program as a small tree, `render` writes it as source,
 * `evaluate` works out what the language says it does, `execute` runs a
 * finished program image, and `smaller` lists simpler versions of a program.
 * `join` puts several programs into one, to get more out of each slow build.
 */

type Width = "byte" | "word";
type Type = Width | "boolean";
/** What a function gives back; `Pair` is the one record, `{ a: byte; b: word; }`. */
type Result = Type | "Pair" | "void";
/** Names are unique in the whole program, so nothing here needs scopes. */
export type Expr =
  | { k: "lit"; v: number; flag?: true }
  | { k: "var"; t: Type; name: string }
  | { k: "at"; t: Width; name: string; index: Expr }
  | { k: "bin"; op: string; a: Expr; b: Expr }
  | { k: "cast"; to: "byte" | "word" | "lo" | "hi"; a: Expr }
  | { k: "peek"; a: Expr }
  | { k: "call"; t: Result; name: string; args: Expr[] }
  /** The address of byte `at` of a module variable, only used to peek and poke. */
  | { k: "ref"; t: Width; name: string; at: Expr }
  | { k: "pair"; a: Expr; b: Expr };
type Place = Extract<Expr, { k: "var" | "at" }>;
/**
 * A field of a local record is a variable named `record.field`. `for` counts
 * upward from `from` and stops at `below`.
 */
type Stmt =
  | { k: "let"; t: Type | "Pair"; name: string; e: Expr }
  | { k: "set"; op: string; to: Place; e: Expr }
  | { k: "poke"; a: Expr; e: Expr }
  | { k: "if"; c: Expr; then: Stmt[]; else: Stmt[] }
  | { k: "for"; t: Width; name: string; from: number; below: number; step: number; body: Stmt[] }
  | { k: "do"; e: Expr }
  | { k: "return"; e: Expr };
type Named = { name: string; t: Type };
type Fn = { name: string; t: Result; params: Named[]; body: Stmt[] };
/** Module variables, and functions that call only earlier ones; `main` is last. */
export type Program = {
  globals: (Named & { array: boolean; init: number[] })[];
  functions: Fn[];
};

/** Ordinary RAM the programs poke and peek; the image stays far below it. */
const RAM = 0xc000;
/** Reads here return a new value every time, so a repeated or moved read shows. */
const READ_PORTS = [0xd012, 0xdc01, 0xc100];
const WRITE_PORTS = [0xd020, 0xd021, 0xd400, 0xc101];
export const PORTS = [...READ_PORTS, ...WRITE_PORTS];
const watched = (address: number) => (address & 0xff00) === RAM || PORTS.includes(address);

const lit = (v: number): Expr => ({ k: "lit", v });
const bin = (op: string, a: Expr, b: Expr): Expr => ({ k: "bin", op, a, b });
const cast = (to: "byte" | "word" | "lo" | "hi", a: Expr): Expr => ({ k: "cast", to, a });

/** Repeatable random integers below a bound. */
function randomSource(seed: number): (below: number) => number {
  let state = Math.imul(seed + 1, 0x9e3779b1);
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

/** Memory full of junk, and the ordered accesses to `RAM` and the ports. */
export class Bus {
  readonly memory = new Uint8Array(0x10000);
  readonly log: string[] = [];
  /** Set while platform start-up code runs, which saves and restores some ports. */
  quiet = false;
  readonly seed: number;
  private readonly port: (below: number) => number;

  constructor(seed: number) {
    this.seed = seed;
    const junk = randomSource(~seed);
    for (let at = 0; at < this.memory.length; at += 1) this.memory[at] = junk(256);
    this.port = randomSource(seed ^ 0x5eed);
  }

  read(address: number): number {
    if (!this.quiet && READ_PORTS.includes(address)) this.memory[address] = this.port(256);
    return this.note("read", address);
  }

  write(address: number, value: number): void {
    this.memory[address] = value;
    this.note("write", address);
  }

  private note(kind: string, address: number): number {
    if (!this.quiet && watched(address))
      this.log.push(`${kind} $${address.toString(16)} = ${this.memory[address]}`);
    return this.memory[address]!;
  }
}

/** Is a value fixed by literals alone? Their arithmetic has rules of its own. */
const constant = (e: Expr): boolean =>
  e.k === "lit" ||
  (e.k === "bin" && constant(e.a) && constant(e.b)) ||
  (e.k === "cast" && constant(e.a));

/** Type of an integer expression: decided by its operands, a shift by its left one. */
export function widthOf(e: Expr): Width {
  if (e.k === "lit") return e.v > 0xff ? "word" : "byte";
  if (e.k === "peek") return "byte";
  if (e.k === "cast") return e.to === "word" ? "word" : "byte";
  if (e.k === "pair") throw new Error("A record is not an integer");
  if (e.k !== "bin") return e.t === "word" ? "word" : "byte";
  return widthOf(e.a) === "word" || e.op === "<<" || e.op === ">>" ? widthOf(e.a) : widthOf(e.b);
}

/** Write a program as source, with parentheses around every operation. */
export function render(program: Program): string {
  const expr = (e: Expr): string => {
    if (e.k === "lit") return String(e.flag ? e.v !== 0 : e.v);
    if (e.k === "var") return e.name;
    if (e.k === "at") return `${e.name}[${expr(e.index)}]`;
    if (e.k === "call") return `${e.name}(${e.args.map(expr).join(", ")})`;
    if (e.k === "peek") return `peek(${expr(e.a)})`;
    if (e.k === "ref") return `(&${e.name} + ${expr(e.at)})`;
    if (e.k === "pair") return `{ a: ${expr(e.a)}, b: ${expr(e.b)} }`;
    if (constant(e)) throw new Error("Arithmetic on literals alone is outside this test");
    if (e.k === "cast") return `${e.to}(${expr(e.a)})`;
    if (isDecimal(e.op)) return `${e.op}(${expr(e.a)}, ${expr(e.b)})`;
    return `(${expr(e.a)} ${e.op} ${expr(e.b)})`;
  };
  const block = (body: Stmt[], pad: string): string =>
    `{\n${body.map((s) => `${pad}  ${stmt(s, `${pad}  `)}\n`).join("")}${pad}}`;
  const stmt = (s: Stmt, pad: string): string => {
    if (s.k === "let") return `let ${s.name}: ${s.t} = ${expr(s.e)};`;
    if (s.k === "set") return `${expr(s.to)} ${s.op}= ${expr(s.e)};`;
    if (s.k === "poke") return `poke(${expr(s.a)}, ${expr(s.e)});`;
    if (s.k === "do" || s.k === "return") return `${s.k === "do" ? "" : "return "}${expr(s.e)};`;
    if (s.k === "for") {
      const start = `let ${s.name}: ${s.t} = ${s.from}`;
      return `for (${start}; ${s.name} < ${s.below}; ${s.name} += ${s.step}) ${block(s.body, pad)}`;
    }
    const other = s.else.length > 0 ? ` else ${block(s.else, pad)}` : "";
    return `if (${expr(s.c)}) ${block(s.then, pad)}${other}`;
  };
  const globals = program.globals.map(({ name, t, array, init }) => {
    if (array) return `let ${name}: ${t}[${init.length}] = [${init}];`;
    return `let ${name}: ${t} = ${t === "boolean" ? init[0] !== 0 : init[0]};`;
  });
  const functions = program.functions.map(({ name, t, params, body }) => {
    const list = params.map((p) => `${p.name}: ${p.t}`).join(", ");
    return `function ${name}(${list}): ${t} ${block(body, "")}`;
  });
  const text = [...globals, ...functions, ""].join("\n");
  return `module Game;\n${text.includes("Pair") ? "struct Pair { a: byte; b: word; }\n" : ""}${text}`;
}

const isDecimal = (op: string) => op.startsWith("bcd");
/** Arithmetic on packed decimal digits; other digits than 0 to 9 are outside this test. */
function decimal(a: number, b: number, bits: number, sign: 1 | -1): number {
  const digits = [a, b].map((value) => value.toString(16));
  if (digits.some((text) => !/^\d+$/u.test(text))) throw new Error("Not decimal digits");
  const limit = 10 ** (bits / 4);
  const sum = Number(digits[0]) + sign * Number(digits[1]);
  return Number.parseInt(String((sum + limit) % limit), 16);
}

/** Every operator on unsigned values, before the result wraps to its width. */
const OPERATORS: Record<string, (a: number, b: number, bits: number) => number | boolean> = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "&": (a, b) => a & b,
  "|": (a, b) => a | b,
  "^": (a, b) => a ^ b,
  "<<": (a, b, bits) => (b >= bits ? 0 : a << b),
  ">>": (a, b, bits) => (b >= bits ? 0 : a >> b),
  "==": (a, b) => a === b,
  "!=": (a, b) => a !== b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
  bcd_add: (a, b, bits) => decimal(a, b, bits, 1),
  bcd_sub: (a, b, bits) => decimal(a, b, bits, -1),
};
function operate(op: string, a: number, b: number, width: Width): number {
  const bits = width === "word" ? 16 : 8;
  return Number(OPERATORS[op]!(a, b, bits)) & (2 ** bits - 1);
}

/** Perform a program as the language rules describe it, on a bus of its own. */
export function evaluate(program: Program, bus: Bus): void {
  const globals = new Map(program.globals.map(({ name, init }) => [name, [...init]]));
  let steps = 0;
  const call = (name: string, args: number[]): number => {
    const fn = program.functions.find((candidate) => candidate.name === name)!;
    const locals = new Map(fn.params.map((p, at) => [p.name, [args[at]!]]));
    const cells = (of: string) => (locals.get(of) ?? globals.get(of))!;
    /** Directly inside an array index, byte arithmetic is done as word arithmetic. */
    const value = (e: Expr, inIndex = false): number => {
      if (e.k === "lit") return e.v;
      if (e.k === "var" || e.k === "at") return cells(e.name)[element(e)]!;
      if (e.k === "pair") return value(e.a) + 0x100 * value(e.b);
      if (e.k === "peek" && e.a.k === "ref") {
        const { cells, at, shift } = behind(e.a);
        return (cells[at]! >> shift) & 0xff;
      }
      if (e.k === "peek") return bus.read(raw(e.a));
      if (e.k === "ref") throw new Error("Where the build puts a variable is not settled");
      if (e.k === "call") {
        const values = e.args.map((arg) => value(arg));
        return call(e.name, values);
      }
      // Arguments of the decimal operations are no longer directly inside the index.
      const wide = inIndex && e.k === "bin" && !isDecimal(e.op);
      const a = value(e.a, wide);
      if (e.k === "cast") return e.to === "hi" ? a >> 8 : e.to === "word" ? a : a & 0xff;
      if (e.op === "&&" || e.op === "||") return (a !== 0) === (e.op === "||") ? a : value(e.b);
      return operate(e.op, a, value(e.b, wide), wide ? "word" : widthOf(e));
    };
    /** A raw address; other memory may belong to the build, so nothing settles its use. */
    const raw = (e: Expr): number => {
      const address = value(e);
      if (!watched(address)) throw new Error("Raw access outside the watched addresses");
      return address;
    };
    /** The byte of a module variable that an address stands for; words start with the low one. */
    const behind = ({ t, name, at }: Extract<Expr, { k: "ref" }>) => {
      const byte = value(at);
      const place = { cells: cells(name), at: byte >> (t === "word" ? 1 : 0) };
      if (place.at >= place.cells.length) throw new Error("Address outside its variable");
      return { ...place, shift: t === "word" && byte % 2 === 1 ? 8 : 0 };
    };
    /** Element number a place names; a plain variable is element 0. */
    const element = (e: Place): number => {
      const index = e.k === "at" ? value(e.index, true) : 0;
      if (index >= cells(e.name).length) throw new Error("Index outside its array");
      return index;
    };
    /** Run statements. A number is a returned value, which ends the function. */
    const run = (body: Stmt[]): number | undefined => {
      for (const s of body) {
        if ((steps += 1) > 20_000) throw new Error("The program runs too long");
        let returned: number | undefined;
        if (s.k === "let" && s.t === "Pair") {
          const pair = value(s.e);
          locals.set(`${s.name}.a`, [pair & 0xff]).set(`${s.name}.b`, [pair >> 8]);
        } else if (s.k === "let") locals.set(s.name, [value(s.e)]);
        else if (s.k === "do") value(s.e);
        else if (s.k === "return") return value(s.e);
        else if (s.k === "if") returned = run(value(s.c) !== 0 ? s.then : s.else);
        else if (s.k === "poke" && s.a.k === "ref") {
          const { cells, at, shift } = behind(s.a);
          const byte = value(s.e);
          cells[at] = (cells[at]! & (0xff00 >> shift)) | (byte << shift);
        } else if (s.k === "poke") {
          const address = raw(s.a);
          bus.write(address, value(s.e));
        } else if (s.k === "set") {
          // The place, then its old value, then the right-hand side.
          const at = element(s.to);
          const old = cells(s.to.name)[at]!;
          const right = value(s.e);
          const width = s.to.t === "word" ? "word" : widthOf(s.e);
          cells(s.to.name)[at] = s.op === "" ? right : operate(s.op, old, right, width);
        } else
          for (let i = s.from; i < s.below && returned === undefined; i += s.step) {
            locals.set(s.name, [i]);
            returned = run(s.body);
          }
        if (returned !== undefined) return returned;
      }
      return undefined;
    };
    return run(fn.body) ?? 0;
  };
  call("main", []);
}

/** Values near the edges of a byte and of a shift are chosen more often. */
const EDGES = [0, 1, 2, 3, 7, 8, 15, 16, 127, 128, 254, 255];
const WIDTHS: readonly Width[] = ["byte", "word"];
const TYPES: readonly Type[] = [...WIDTHS, ...WIDTHS, "boolean"];
/** Constants that are packed decimal digits. */
const DECIMALS = { byte: [1, 5, 0x10, 0x15, 0x99], word: [0x100, 0x999, 0x1234, 0x9999] };
/** Variables in reach; `end` marks a loop counter, which is never assigned. */
type Scope = (Named & { end?: number })[];

/** One program that does the work of several, one after the other. */
export function join(pieces: readonly Program[]): Program {
  const all = pieces.flatMap(({ functions }) => functions.slice(0, -1));
  const mains = pieces.map(({ functions }, at) => ({ ...functions.at(-1)!, name: `piece${at}` }));
  const last = mains.pop()!;
  const calls = mains.map(({ name }): Stmt => {
    return { k: "do", e: { k: "call", t: "void", name, args: [] } };
  });
  const main = { ...last, name: "main", body: [...calls, ...last.body] };
  return { globals: pieces.flatMap(({ globals }) => globals), functions: [...all, ...mains, main] };
}

/**
 * Make one valid program; the same seed always gives the same program. Names
 * differ between a hundred seeds in a row, so that those can be joined.
 */
export function generate(seed: number): Program {
  const random = randomSource(seed);
  const chance = (percent: number) => random(100) < percent;
  const pick = <T>(items: readonly T[]): T => items[random(items.length)]!;
  const times = <T>(length: number, make: () => T): T[] => Array.from({ length }, make);
  let names = (seed % 100) * 100;
  const fresh = (prefix: string) => `${prefix}${(names += 1)}`;
  const named = <T extends Type>(prefix: string, types: readonly T[]) => {
    return { name: fresh(prefix), t: pick(types) };
  };
  const functions: Fn[] = [];
  /** Functions with a module variable that every call stores to. */
  const changers: { fn: Fn; to: Place & { t: Type } }[] = [];
  /** The function being made. One that loops is not called from a loop, to stay short. */
  let current: { name: string; t: Result };
  let loops = 0;
  const looping = new Set<string>();
  const called = new Set<string>();

  const globals: Program["globals"] = times(1 + random(3), () => {
    const array = chance(35);
    const made = array ? named("table", WIDTHS) : named("global", TYPES);
    const top = { word: 0x10000, byte: 0x100, boolean: 2 }[made.t];
    return { ...made, array, init: times(array ? pick([2, 4, 4]) : 1, () => random(top)) };
  });
  globals.push({ name: fresh("global"), t: "byte", array: false, init: [random(256)] });
  const scalars: Scope = globals.filter(({ array }) => !array);
  const fromInput: Expr = { k: "peek", a: lit(READ_PORTS[2]!) };

  const literal = (t: Type): Expr => {
    if (t === "boolean") return { k: "lit", v: random(2), flag: true };
    return lit(chance(60) ? pick(EDGES) : random(t === "word" ? 0x10000 : 0x100));
  };
  const variable = (scope: Scope, t: Type): Expr => {
    const usable = [...scope, ...scalars].filter((candidate) => candidate.t === t);
    if (usable.length === 0 && t === "word") return cast("word", variable(scope, "byte"));
    if (usable.length === 0) return bin("!=", variable(scope, "byte"), literal("byte"));
    return { k: "var", t, name: pick(usable).name };
  };
  /** A table element: at a loop counter, at a fixed place, or at a masked value. */
  const element = (scope: Scope, t: Type, depth: number): Place | undefined => {
    const tables = globals.filter((candidate) => candidate.array && candidate.t === t);
    if (tables.length === 0 || t === "boolean") return undefined;
    const { name, init } = pick(tables);
    const counters = scope.filter(({ end }) => end !== undefined && end <= init.length);
    if (counters.length > 0 && chance(70)) {
      const counter = pick(counters);
      return { k: "at", t, name, index: { k: "var", t: counter.t, name: counter.name } };
    }
    if (chance(50)) return { k: "at", t, name, index: lit(random(init.length)) };
    const index = bin("&", varying(scope, "byte", depth), lit(init.length - 1));
    return { k: "at", t, name, index };
  };
  const callOf = (scope: Scope, { name, t, params }: Fn, depth: number): Expr => {
    called.add(name);
    if (looping.has(name)) looping.add(current.name);
    return { k: "call", t, name, args: params.map((p) => expr(scope, p.t, depth)) };
  };
  const callable = () => functions.filter(({ name }) => loops === 0 || !looping.has(name));
  const call = (scope: Scope, t: Result, depth: number): Expr | undefined => {
    const usable = callable().filter((fn) => fn.t === t);
    return usable.length === 0 ? undefined : callOf(scope, pick(usable), depth);
  };
  const address = (scope: Scope, ports: readonly number[]): Expr => {
    if (chance(60)) return lit(pick(ports));
    return chance(60) ? lit(RAM + random(16)) : bin("+", lit(RAM), variable(scope, "byte"));
  };
  /** An expression that is not made of literals alone. */
  const varying = (scope: Scope, t: Type, depth: number): Expr => {
    const e = expr(scope, t, depth);
    return constant(e) ? variable(scope, t) : e;
  };
  /** Decimal arithmetic; the mask leaves only digits from 0 to 7 of any value. */
  const digits = (scope: Scope, t: Width): Expr => {
    const mask = lit(t === "word" ? 0x7777 : 0x77);
    const [left, right] = times(2, () => bin("&", variable(scope, t), mask)) as [Expr, Expr];
    return bin(pick(["bcd_add", "bcd_sub"]), left, chance(60) ? lit(pick(DECIMALS[t])) : right);
  };
  /** An expression that may be stored in the given type. */
  const expr = (scope: Scope, t: Type, depth: number): Expr => {
    if (t === "boolean") return chance(25) ? literal(t) : condition(scope, Math.min(depth, 1));
    const roll = random(depth === 0 ? 35 : 100);
    if (roll < 9) return literal(t);
    if (roll < 24) return variable(scope, t);
    if (roll < 31) return element(scope, t, 0) ?? variable(scope, t);
    if (roll < 35) return { k: "peek", a: address(scope, READ_PORTS) };
    if (roll < 68) {
      const left = varying(scope, t, depth - 1);
      // Masking with a constant is everyday code: a few flags, or one byte of a word.
      if (chance(20)) return bin("&", left, lit(pick(EDGES.slice(1))));
      return bin(pick(["+", "+", "-", "-", "&", "|", "^"]), left, expr(scope, t, depth - 1));
    }
    if (roll < 78) {
      const count = chance(80) ? lit(1 + random(9)) : bin("&", variable(scope, "byte"), lit(7));
      return bin(pick(["<<", ">>"]), varying(scope, t, depth - 1), count);
    }
    if (roll >= 88) return call(scope, t, depth - 1) ?? variable(scope, t);
    if (t === "word") return cast("word", varying(scope, "byte", depth - 1));
    return cast(pick(["byte", "lo", "hi"]), varying(scope, "word", depth - 1));
  };
  const condition = (scope: Scope, depth: number): Expr => {
    if (depth > 0 && chance(20))
      return bin(pick(["&&", "||"]), condition(scope, 0), condition(scope, 0));
    if (chance(25)) return call(scope, "boolean", 0) ?? variable(scope, "boolean");
    const t = pick(WIDTHS);
    const op = pick(["==", "!=", "<", "<=", ">", ">="]);
    return bin(op, varying(scope, t, 1), expr(scope, t, 1));
  };

  /** Keep a value in a new local variable. */
  const hold = (scope: Scope, t: Type | "Pair", e: Expr): Stmt => {
    const name = fresh("v");
    if (t !== "Pair") scope.push({ name, t });
    else scope.push({ name: `${name}.a`, t: "byte" }, { name: `${name}.b`, t: "word" });
    return { k: "let", t, name, e };
  };
  const invoke = (scope: Scope, fn: Fn, depth: number): Stmt => {
    const e = callOf(scope, fn, depth);
    return fn.t === "void" ? { k: "do", e } : hold(scope, fn.t, e);
  };
  /** Write a value where it can be seen. */
  const show = (scope: Scope, t: Type, e: Expr): Stmt => {
    const poke = (value: Expr): Stmt => ({ k: "poke", a: address(scope, WRITE_PORTS), e: value });
    if (e.k === "lit") return poke(lit(e.v & 0xff));
    if (t === "boolean") return { k: "if", c: e, then: [poke(lit(1))], else: [poke(lit(0))] };
    return poke(t === "word" ? cast(pick(["lo", "hi"]), e) : e);
  };
  /** A variable that may be assigned, or a table element at a fixed place. */
  const target = (candidates: Scope, percent = 40): Place & { t: Type } => {
    const tables = globals.filter(({ array }) => array);
    if (tables.length > 0 && chance(percent)) {
      const { name, t, init } = pick(tables);
      return { k: "at", t: t as Width, name, index: lit(random(init.length)) };
    }
    const { name, t } = pick(candidates.filter(({ end }) => end === undefined));
    return { k: "var", t, name };
  };
  const reference = (scope: Scope, { t, name }: Place): Expr => {
    const { init } = globals.find((candidate) => candidate.name === name)!;
    const bytes = init.length * (t === "word" ? 2 : 1);
    const chosen = bin("&", variable(scope, "byte"), lit(bytes - 1));
    return { k: "ref", t: t as Width, name, at: chance(50) ? chosen : lit(random(bytes)) };
  };
  /** Statements that belong together: what a compiler may do in one go, or must not. */
  const shape = (scope: Scope): Stmt[] => {
    const set = (op: string, to: Place, e: Expr): Stmt => ({ k: "set", op, to, e });
    const to = target([...scope, ...scalars]);
    const roll = random(100);
    if (roll < 20) {
      // One value for several places.
      const value = chance(60) ? literal(to.t) : variable(scope, to.t);
      const places = [to, ...times(2 + random(3), () => target([...scope, ...scalars]))];
      const used = new Set(value.k === "var" ? [value.name] : []);
      return places.map((place) => {
        if (place.t !== to.t || used.has(place.name)) return show(scope, to.t, value);
        used.add(place.name);
        return set("", place, value);
      });
    }
    if (roll < 32 && to.t !== "boolean")
      // A counter that is stored and shown.
      return [set(pick(["+", "-"]), to, lit(1 + random(3))), show(scope, to.t, to)];
    if (roll < 42 && to.t !== "boolean")
      // A score in decimal digits, stored and shown.
      return [set("", to, digits(scope, to.t)), show(scope, to.t, to)];
    if (roll < 52) {
      const pair = { k: "pair", a: expr(scope, "byte", 1), b: expr(scope, "word", 1) } as const;
      return [hold(scope, "Pair", call(scope, "Pair", 1) ?? pair)];
    }
    if (roll < 58) return [hold(scope, "boolean", condition(scope, 1))];
    // A module variable that something else may change between its store and its use:
    // a store to a table at a place only known at run time, a poke by address, or a call.
    const able = callable();
    const calls = changers.filter(({ fn }) => able.includes(fn));
    const changer = calls.length > 0 && chance(50) ? pick(calls) : undefined;
    const kept = changer?.to ?? target(scalars, 60);
    const value = chance(60) ? literal(kept.t) : expr(scope, kept.t, 1);
    const again: Expr =
      kept.t === "byte" && chance(20) ? { k: "peek", a: reference(scope, kept) } : kept;
    const between: Stmt[] = [];
    if (changer !== undefined) between.push(invoke(scope, changer.fn, 0));
    else if (kept.k === "at" && chance(60)) {
      const { length } = globals.find(({ name }) => name === kept.name)!.init;
      // The input often decides, so that with some inputs it is the same element.
      const place = chance(60) ? fromInput : variable(scope, "byte");
      const index = bin("&", place, lit(length - 1));
      between.push(
        set("", { ...kept, index }, chance(50) ? literal(kept.t) : expr(scope, kept.t, 0)),
      );
    } else if (kept.t !== "boolean" && chance(30))
      between.push({ k: "poke", a: reference(scope, kept), e: expr(scope, "byte", 0) });
    else if (able.length > 0) between.push(invoke(scope, pick(able), 0));
    return [set("", kept, value), ...between, show(scope, kept.t, again)];
  };

  const statement = (scope: Scope, depth: number): Stmt => {
    const roll = random(depth === 0 ? 70 : 100);
    if (roll < 30) {
      const t = pick(TYPES);
      return hold(scope, t, expr(scope, t, 2));
    }
    if (roll < 42) return { k: "poke", a: address(scope, WRITE_PORTS), e: expr(scope, "byte", 2) };
    const nothing = roll < 48 ? call(scope, "void", 1) : undefined;
    if (nothing !== undefined) return { k: "do", e: nothing };
    if (roll < 70) {
      const plain = pick([...scope.filter(({ end }) => end === undefined), ...scalars]);
      const table = chance(35) ? element(scope, pick(WIDTHS), 1) : undefined;
      const to = table ?? ({ k: "var", t: plain.t, name: plain.name } as const);
      const op = to.t === "boolean" ? "" : pick(["", "", "+", "-", "^", "&"]);
      return { k: "set", op, to, e: expr(scope, to.t, 2) };
    }
    // A second loop makes a build several times slower, so it stays rare.
    if (roll < 96 || (looping.size > 0 && chance(75))) {
      const c = condition(scope, 1);
      const then = body(scope, depth - 1, 1 + random(2));
      if (current.t !== "void" && chance(30)) then.push(result(scope, current.t, 1));
      return { k: "if", c, then, else: chance(50) ? body(scope, depth - 1, 1) : [] };
    }
    looping.add(current.name);
    const counter = named("i", WIDTHS);
    // Some counters end just under a byte's limit, some words pass it.
    const from = pick([0, 0, 0, 1, counter.t === "word" ? 253 : 248]);
    const below = from + 2 + random(6);
    loops += 1;
    const inner = body([...scope, { ...counter, end: below }], depth - 1, 1 + random(2));
    loops -= 1;
    return { k: "for", ...counter, from, below, step: from > 1 ? 1 : pick([1, 1, 2]), body: inner };
  };
  const body = (scope: Scope, depth: number, count: number): Stmt[] => {
    const own = [...scope];
    return several(own, depth, count);
  };
  const several = (scope: Scope, depth: number, count: number): Stmt[] =>
    times(count, () => (chance(40) ? shape(scope) : [statement(scope, depth)])).flat();
  const result = (scope: Scope, t: Type | "Pair", depth: number): Stmt => {
    if (t !== "Pair") return { k: "return", e: expr(scope, t, depth) };
    const pair = { k: "pair", a: expr(scope, "byte", 1), b: expr(scope, "word", 1) } as const;
    return { k: "return", e: pair };
  };

  for (let left = random(3); left > 0; left -= 1) {
    const { name, t } = (current = {
      name: fresh("f"),
      t: pick([...TYPES, "Pair", "void"] as const),
    });
    const params = times(random(3), () => named("p", TYPES));
    const scope: Scope = [...params];
    const statements = several(scope, 2, 1 + random(2));
    const to = chance(70) ? target(scalars) : undefined;
    if (to !== undefined)
      statements.unshift({ k: "set", op: "", to, e: expr([...params], to.t, 1) });
    if (t !== "void") statements.push(result(scope, t, 2));
    const fn: Fn = { name, t, params, body: statements };
    functions.push(fn);
    if (to !== undefined) changers.push({ fn, to });
  }
  current = { name: "main", t: "void" };
  const scope: Scope = [];
  // Often one variable starts from the input, so that each input goes its own way.
  const start = { k: "var", t: "byte", name: globals.at(-1)!.name } as const;
  const input: Stmt = { k: "set", op: "", to: start, e: fromInput };
  const statements = [...(chance(60) ? [input] : []), ...several(scope, 2, 2 + random(3))];
  // A function that nothing calls would be compiled but never run.
  for (const fn of functions.filter(({ name }) => !called.has(name)))
    statements.push(invoke(scope, fn, 1));
  // Every value still alive is written out, so no wrong result stays hidden.
  const results: Place[] = [...scope, ...scalars].map(({ name, t }) => ({ k: "var", t, name }));
  for (const { name, t, array, init } of globals)
    if (array && t !== "boolean")
      results.push(...init.map((_, at): Place => ({ k: "at", t, name, index: lit(at) })));
  let at = RAM + 0x80;
  const write = (e: Expr): Stmt => ({ k: "poke", a: lit((at += 1)), e });
  for (const e of results)
    if (e.t === "word") statements.push(write(cast("lo", e)), write(cast("hi", e)));
    else if (e.t === "byte") statements.push(write(e));
    else statements.push({ k: "if", c: e, then: [write(lit(1))], else: [write(lit(0))] });
  functions.push({ name: "main", t: "void", params: [], body: statements });
  return { globals, functions };
}

/** Every version of a tree that is one step simpler, the largest cuts first. */
export function smaller<T>(node: T): T[] {
  const found: unknown[] = [];
  if (typeof node === "number") found.push(...[0, 1, node >> 1].filter((v) => v < node));
  else if (Array.isArray(node)) {
    for (let size = node.length; size > 0; size >>= 1)
      for (let at = 0; at < node.length; at += size) found.push(node.toSpliced(at, size));
    // A statement may also be replaced by the statements inside it.
    node.forEach((child, at) => {
      for (const next of smaller(child)) found.push(node.toSpliced(at, 1, ...[next].flat()));
    });
  } else if (typeof node === "object" && node !== null) {
    const kind = "k" in node ? String(node.k) : "";
    const parts: [string, unknown][] = Object.entries(node);
    if (kind === "if" || kind === "for")
      found.push(...parts.flatMap(([, part]) => (Array.isArray(part) ? [part] : [])));
    if (["var", "at", "bin", "cast", "peek", "call"].includes(kind))
      found.push(lit(1), ...parts.flatMap(([, part]) => part).filter((e) => typeof e === "object"));
    for (const [key, part] of parts)
      for (const next of smaller(part)) found.push({ ...node, [key]: next });
  }
  return found as T[];
}

/**
 * Documented NMOS opcodes as `mode:code`. This is a copy of the 6502 model
 * inside `test/rd08/fill-loop-lowering.spec.test.ts`, which does not export it
 * and also counts cycles. A mistake found in one of them must be repaired in
 * both. The model in `packages/compiler/test-support/mos6502-model.ts` cannot
 * serve here: it refuses decimal arithmetic and does not keep the order of
 * accesses.
 */
const TABLE = `adc imm:69 zp:65 zpx:75 abs:6d abx:7d aby:79 izx:61 izy:71
and imm:29 zp:25 zpx:35 abs:2d abx:3d aby:39 izx:21 izy:31
ora imm:09 zp:05 zpx:15 abs:0d abx:1d aby:19 izx:01 izy:11
eor imm:49 zp:45 zpx:55 abs:4d abx:5d aby:59 izx:41 izy:51
cmp imm:c9 zp:c5 zpx:d5 abs:cd abx:dd aby:d9 izx:c1 izy:d1
sbc imm:e9 zp:e5 zpx:f5 abs:ed abx:fd aby:f9 izx:e1 izy:f1
lda imm:a9 zp:a5 zpx:b5 abs:ad abx:bd aby:b9 izx:a1 izy:b1
sta zp:85 zpx:95 abs:8d abx:9d aby:99 izx:81 izy:91
ldx imm:a2 zp:a6 zpy:b6 abs:ae aby:be|ldy imm:a0 zp:a4 zpx:b4 abs:ac abx:bc
stx zp:86 zpy:96 abs:8e|sty zp:84 zpx:94 abs:8c|bit zp:24 abs:2c
cpx imm:e0 zp:e4 abs:ec|cpy imm:c0 zp:c4 abs:cc|jmp abs:4c ind:6c|jsr abs:20
asl acc:0a zp:06 zpx:16 abs:0e abx:1e|lsr acc:4a zp:46 zpx:56 abs:4e abx:5e
rol acc:2a zp:26 zpx:36 abs:2e abx:3e|ror acc:6a zp:66 zpx:76 abs:6e abx:7e
inc zp:e6 zpx:f6 abs:ee abx:fe|dec zp:c6 zpx:d6 abs:ce abx:de|rts imp:60|nop imp:ea
pha imp:48|php imp:08|pla imp:68|plp imp:28|inx imp:e8|iny imp:c8|dex imp:ca|dey imp:88
tax imp:aa|txa imp:8a|tay imp:a8|tya imp:98|tsx imp:ba|txs imp:9a|clc imp:18|sec imp:38
cli imp:58|sei imp:78|clv imp:b8|cld imp:d8|sed imp:f8|bpl rel:10|bmi rel:30|bvc rel:50
bvs rel:70|bcc rel:90|bcs rel:b0|bne rel:d0|beq rel:f0`;
const OPCODES = new Map<number, readonly [op: string, mode: string]>();
for (const [op, ...forms] of TABLE.split(/[|\n]/u).map((line) => line.split(" ")))
  for (const form of forms)
    OPCODES.set(Number.parseInt(form.slice(-2), 16), [op!, form.slice(0, -3)]);
const BRANCHES: Record<string, readonly [flag: string, taken: boolean]> = {
  ...{ bpl: ["n", false], bmi: ["n", true], bvc: ["v", false], bvs: ["v", true] },
  ...{ bcc: ["c", false], bcs: ["c", true], bne: ["z", false], beq: ["z", true] },
};

/**
 * Run machine code as if BASIC had called it, until it returns there. Outside
 * this model are interrupts, timing and the extra bus accesses real indexed and
 * read-modify-write instructions make.
 *
 * @param quiet Marks the addresses of platform start-up code.
 * @returns How far the stack pointer is from where the caller left it.
 */
export function execute(bus: Bus, entry: number, quiet: Uint8Array): number {
  const { memory } = bus;
  const start = 0xf6;
  const r = { a: 0xa5, x: 0x5a, y: 0xc3, s: start } as Record<string, number>;
  const f: Record<string, boolean> = { n: false, v: false, d: false, i: false, z: false, c: false };
  const status = [0x80, 0x40, 8, 4, 2, 1];
  let [pc, mode, target] = [entry, "", 0];
  const push = (value: number) => {
    memory[0x100 + r.s!] = value;
    r.s = (r.s! - 1) & 0xff;
  };
  const pull = () => memory[0x100 + (r.s = (r.s! + 1) & 0xff)]!;
  const flagged = (value: number) => {
    f.n = (value & 0x80) !== 0;
    f.z = (value & 0xff) === 0;
    return value & 0xff;
  };
  const pair = (low: number, high: number) => memory[low]! | (memory[high]! << 8);
  const read = () => (mode === "acc" ? r.a! : mode === "imm" ? memory[target]! : bus.read(target));
  const write = (value: number) =>
    mode === "acc" ? (r.a = flagged(value)) : bus.write(target, flagged(value));
  const add = (operand: number, subtract: boolean) => {
    const [a, carry, value] = [r.a!, Number(f.c), subtract ? operand ^ 0xff : operand];
    const sum = a + value + carry;
    f.v = (~(a ^ value) & (a ^ sum) & 0x80) !== 0;
    f.c = sum > 0xff;
    r.a = flagged(sum);
    if (!f.d) return;
    // The NMOS decimal rules; Z, and after SBC every flag, still describe the binary sum.
    if (subtract) {
      let low = (a & 15) - (operand & 15) + carry - 1;
      if (low < 0) low = ((low - 6) & 15) - 16;
      const difference = (a & 0xf0) - (operand & 0xf0) + low;
      r.a = (difference < 0 ? difference - 0x60 : difference) & 0xff;
    } else {
      let low = (a & 15) + (operand & 15) + carry;
      if (low > 9) low = ((low + 6) & 15) + 16;
      const middle = (a & 0xf0) + (operand & 0xf0) + low;
      [f.n, f.v] = [(middle & 0x80) !== 0, (~(a ^ operand) & (a ^ middle) & 0x80) !== 0];
      f.c = middle > 0x9f;
      r.a = (f.c ? middle + 0x60 : middle) & 0xff;
    }
  };
  const step = (op: string) => {
    const [first, middle, last] = op as unknown as [string, string, string];
    if (op in BRANCHES) {
      if (f[BRANCHES[op]![0]] === BRANCHES[op]![1]) pc = target;
    } else if (first === "l" && middle === "d") r[last] = flagged(read());
    else if (first === "s" && middle === "t") bus.write(target, r[last]!);
    else if (op === "txs") r.s = r.x!;
    else if (first === "t") r[last] = flagged(r[middle]!);
    else if (first === "c" && middle === "l") f[last] = false;
    else if (first === "s" && middle === "e") f[last] = true;
    else if (/^(in|de)[xy]$/u.test(op)) r[last] = flagged(r[last]! + (first === "i" ? 1 : -1));
    else if (op === "inc" || op === "dec") write(read() + (op === "inc" ? 1 : -1));
    else if (op === "adc" || op === "sbc") add(read(), op === "sbc");
    else if (op === "and") r.a = flagged(r.a! & read());
    else if (op === "ora") r.a = flagged(r.a! | read());
    else if (op === "eor") r.a = flagged(r.a! ^ read());
    else if (op === "cmp" || op === "cpx" || op === "cpy") {
      const [register, value] = [r[op === "cmp" ? "a" : last]!, read()];
      f.c = register >= value;
      flagged(register - value);
    } else if (op === "bit") {
      const value = read();
      [f.n, f.v, f.z] = [(value & 0x80) !== 0, (value & 0x40) !== 0, (r.a! & value) === 0];
    } else if (["asl", "lsr", "rol", "ror"].includes(op)) {
      const value = read();
      const carry = first === "r" && f.c;
      f.c = (value & (last === "l" ? 0x80 : 1)) !== 0;
      write(last === "l" ? (value << 1) | Number(carry) : (value >> 1) | (carry ? 0x80 : 0));
    } else if (op === "jmp") pc = target;
    else if (op === "jsr") {
      push((pc - 1) >> 8);
      push((pc - 1) & 0xff);
      pc = target;
    } else if (op === "rts") pc = ((pull() | (pull() << 8)) + 1) & 0xffff;
    else if (op === "pha") push(r.a!);
    else if (op === "pla") r.a = flagged(pull());
    else if (op === "php")
      push(status.reduce((p, bit, at) => p | (f["nvdizc"[at]!] ? bit : 0), 48));
    else if (op === "plp") {
      const value = pull();
      status.forEach((bit, at) => (f["nvdizc"[at]!] = (value & bit) !== 0));
    }
  };
  // A return address one below $FFFF makes the final RTS land on $FFFF.
  push(0xff);
  push(0xfe);
  for (let count = 0; pc !== 0xffff; count += 1) {
    if (count > 1_000_000) throw new Error("The program does not return");
    const opcode = OPCODES.get(memory[pc]!);
    if (opcode === undefined) throw new Error(`No documented opcode at $${pc.toString(16)}`);
    bus.quiet = quiet[pc] === 1;
    const at = pc + 1;
    const low = memory[at]!;
    const wide = pair(at, at + 1);
    mode = opcode[1];
    const operands: Record<string, readonly [bytes: number, target: number]> = {
      ...{ imp: [0, 0], acc: [0, 0], imm: [1, at], zp: [1, low], abs: [2, wide] },
      ...{ zpx: [1, (low + r.x!) & 0xff], zpy: [1, (low + r.y!) & 0xff] },
      ...{ abx: [2, (wide + r.x!) & 0xffff], aby: [2, (wide + r.y!) & 0xffff] },
      izx: [1, pair((low + r.x!) & 0xff, (low + r.x! + 1) & 0xff)],
      izy: [1, (pair(low, (low + 1) & 0xff) + r.y!) & 0xffff],
      // The NMOS indirect jump takes its high byte from the same page.
      ind: [2, pair(wide, (wide & 0xff00) | ((wide + 1) & 0xff))],
      rel: [1, (at + 1 + (low < 0x80 ? low : low - 0x100)) & 0xffff],
    };
    const [bytes, resolved] = operands[mode]!;
    [pc, target] = [at + bytes, resolved];
    step(opcode[0]);
  }
  return r.s! - start;
}
