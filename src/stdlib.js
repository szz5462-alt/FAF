'use strict';
// fif standard library: native functions, types, methods and modules
const V = require('./values');
const { OP } = require('./opcodes');
const {
  Native, BuiltinType, StructType, Instance, EnumValue, Range, Channel, Task, Generator, Module, FifError, FifExit,
  Closure, BoundMethod, DONE, typeName,
} = V;

const isNum = (v) => typeof v === 'number' || typeof v === 'bigint' || v instanceof V.FloatW;
const isFloat = (v) => v instanceof V.FloatW || (typeof v === 'number' && !Number.isInteger(v));
const { mkFloat } = V;
const keyOf = (k) => (k instanceof V.FloatW ? k.v : k); // whole floats are stored as plain numbers in maps and sets
const isInt = (v) => typeof v === 'bigint' || (typeof v === 'number' && Number.isInteger(v));
const BIG_MAX = BigInt(Number.MAX_SAFE_INTEGER);
const norm = (b) => (b >= -BIG_MAX && b <= BIG_MAX ? Number(b) : b);
const hasSurrogates = (s) => /[\uD800-\uDFFF]/.test(s);
const cps = (s) => (hasSurrogates(s) ? Array.from(s) : s.split(''));
const strLen = (s) => (hasSurrogates(s) ? Array.from(s).length : s.length);

function argErr(fn, what, v) { return new FifError('TypeError', `${fn}() expects ${what}, got ${typeName(v)}`); }
function needStr(fn, v) { if (typeof v !== 'string') throw argErr(fn, 'a Str', v); return v; }
function needInt(fn, v) { if (!isInt(v)) throw argErr(fn, 'an Int', v); return Number(v); }
function needNum(fn, v) { if (!isNum(v)) throw argErr(fn, 'a number', v); return v; }
function needList(fn, v) { if (!Array.isArray(v)) throw argErr(fn, 'a List', v); return v; }
function kwGet(kw, name, dflt) { return kw && kw.has(name) ? kw.get(name) : dflt; }

function toRegExp(pattern, flags) {
  if (pattern instanceof RegExp) return pattern;
  try { return new RegExp(needStr('regex', pattern), flags); } catch (e) { throw new FifError('ValueError', `invalid regular expression: ${e.message}`); }
}

// round half away from zero; with digits a Float stays a Float (round(2.0, 1) is 2.0)
function roundTo(x, nd) {
  const n = Number(x);
  if (!Number.isFinite(n)) return n;
  const sign = n < 0 ? -1 : 1;
  if (!nd) return sign * Math.round(Math.abs(n));
  const r = sign * Number(Math.round(Number(Math.abs(n) + 'e' + nd)) + 'e-' + nd);
  return isFloat(x) ? mkFloat(r) : r;
}

function toInt(x, base) {
  if (x instanceof V.FloatW) x = x.v;
  if (typeof x === 'number') {
    if (!Number.isFinite(x)) throw new FifError('ValueError', `cannot convert ${x} to Int`);
    return Math.trunc(x) || 0;
  }
  if (typeof x === 'bigint') return x;
  if (typeof x === 'boolean') return x ? 1 : 0;
  if (typeof x === 'string') {
    let s = x.trim().replace(/_/g, '');
    let neg = false;
    if (s[0] === '-' || s[0] === '+') { neg = s[0] === '-'; s = s.slice(1); }
    let b = base ? Number(base) : 10;
    if (!base && /^0[xbo]/i.test(s)) { b = { x: 16, b: 2, o: 8 }[s[1].toLowerCase()]; s = s.slice(2); }
    const digits = '0123456789abcdefghijklmnopqrstuvwxyz'.slice(0, b);
    if (!s || ![...s.toLowerCase()].every((c) => digits.includes(c))) throw new FifError('ValueError', `cannot convert ${JSON.stringify(x)} to Int`);
    let v = 0n;
    const B = BigInt(b);
    for (const c of s.toLowerCase()) v = v * B + BigInt(digits.indexOf(c));
    return norm(neg ? -v : v);
  }
  throw new FifError('TypeError', `cannot convert ${typeName(x)} to Int`);
}

function toFloat(x) {
  if (x instanceof V.FloatW) return x;
  if (typeof x === 'number' || typeof x === 'bigint') return mkFloat(Number(x));
  if (typeof x === 'boolean') return mkFloat(x ? 1 : 0);
  if (typeof x === 'string') {
    const s = x.trim().replace(/_/g, '').toLowerCase();
    if (s === 'inf' || s === '+inf') return Infinity;
    if (s === '-inf') return -Infinity;
    if (s === 'nan') return NaN;
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(s)) throw new FifError('ValueError', `cannot convert ${JSON.stringify(x)} to Float`);
    return mkFloat(parseFloat(s));
  }
  throw new FifError('TypeError', `cannot convert ${typeName(x)} to Float`);
}

function install(vm) {
  const B = vm.builtins, T = vm.types;
  const def = (name, fn) => B.define(name, new Native(name, fn));
  const typ = (name, check, parent) => {
    const t = new BuiltinType(name, check, parent);
    T[name] = t;
    B.define(name, t);
    return t;
  };
  const method = (type, names, fn) => { for (const n of names.split(' ')) T[type].natives.set(n, fn); };
  const call = (f, args) => vm.callSync(f, args);
  const truthy = (v) => v !== false && v !== null;
  const arr = (v) => vm.toArray(v);
  const cmp = (a, b) => { const c = vm.compare(a, b); return c < 0 ? -1 : c > 0 ? 1 : 0; };
  const some = (v) => new EnumValue(vm.vSome, [v]);
  const none = () => vm.vNone.unit;

  // ───────────── types ─────────────
  const Num = typ('Num', isNum);
  typ('Int', isInt, Num);
  typ('Float', isFloat, Num);
  typ('Str', (v) => typeof v === 'string');
  typ('Bool', (v) => typeof v === 'boolean');
  typ('Nil', (v) => v === null);
  typ('List', (v) => Array.isArray(v));
  typ('Map', (v) => v instanceof Map);
  typ('Set', (v) => v instanceof Set);
  typ('Range', (v) => v instanceof Range);
  typ('Fn', (v) => vm.isCallable(v));
  typ('Any', () => true);
  typ('Channel', (v) => v instanceof Channel);
  typ('Task', (v) => v instanceof Task);
  typ('Generator', (v) => v instanceof Generator);

  T.Int.convert = (vm2, [x, base]) => toInt(x, base);
  T.Float.convert = (vm2, [x]) => toFloat(x);
  T.Num.convert = (vm2, [x]) => (typeof x === 'string' && /^[+-]?\d+$/.test(x.trim()) ? toInt(x) : toFloat(x));
  T.Str.convert = (vm2, [x]) => (x === undefined ? '' : vm.toStr(x));
  T.Bool.convert = (vm2, [x]) => truthy(x === undefined ? false : x);
  T.List.convert = (vm2, [x]) => (x === undefined ? [] : arr(x).slice());
  T.Set.convert = (vm2, [x]) => new Set(x === undefined ? [] : arr(x));
  T.Map.convert = (vm2, [x]) => {
    if (x === undefined) return new Map();
    if (x instanceof Map) return new Map(x);
    const m = new Map();
    for (const e of arr(x)) {
      if (!Array.isArray(e) || e.length !== 2) throw new FifError('TypeError', 'Map() needs a list of [key, value] pairs');
      m.set(e[0], e[1]);
    }
    return m;
  };

  // ───────────── Error ─────────────
  const ErrorT = new StructType('Error', [
    { name: 'message', mutable: false, type: null },
    { name: 'kind', mutable: false, type: null },
    { name: 'trace', mutable: false, type: null },
  ]);
  ErrorT.ctor = new Native('Error', (vm2, args, kw) => {
    const message = kwGet(kw, 'message', args.length > 0 ? args[0] : '');
    const kind = kwGet(kw, 'kind', args.length > 1 ? args[1] : 'Error');
    return new Instance(ErrorT, [message, kind, []]);
  });
  vm.errorType = ErrorT;
  B.define('Error', ErrorT);

  // ───────────── core functions ─────────────
  def('print', (vm2, args, kw) => {
    const sep = kw && kw.has('sep') ? vm.toStr(kw.get('sep')) : ' ';
    const end = kw && kw.has('end') ? vm.toStr(kw.get('end')) : '\n';
    vm.out(args.map((a) => vm.toStr(a)).join(sep) + end);
    return null;
  });
  def('input', (vm2, [prompt]) => {
    const p = prompt === undefined ? '' : vm.toStr(prompt);
    if (!vm.options.stdin) throw new FifError('IOError', 'input() is not available here');
    const r = vm.options.stdin(p);
    return r === undefined ? null : r;
  });
  def('len', (vm2, [x]) => length(vm, x));
  def('str', (vm2, [x]) => vm.toStr(x));
  def('repr', (vm2, [x]) => vm.repr(x));
  def('type', (vm2, [x]) => typeOf(vm, x));
  def('int', (vm2, [x, base]) => toInt(x, base));
  def('float', (vm2, [x]) => toFloat(x));
  def('bool', (vm2, [x]) => truthy(x === undefined ? false : x));
  def('list', (vm2, [x]) => (x === undefined ? [] : arr(x).slice()));
  def('set', (vm2, [x]) => new Set(x === undefined ? [] : arr(x).map(keyOf)));
  def('format', (vm2, [v, spec]) => vm.format(v, needStr('format', spec)));
  def('exit', (vm2, [code]) => { throw new FifExit(code === undefined ? 0 : Number(code)); });
  def('methods', (vm2, [x]) => {
    const names = new Set();
    if (x instanceof Instance) { for (const k of x.type.methods.keys()) names.add(k); }
    else if (x instanceof EnumValue) { for (const k of x.variant.enumType.methods.keys()) names.add(k); }
    const bt = vm.builtinTypeOf(x);
    if (bt) { for (const k of bt.natives.keys()) names.add(k); for (let t = bt; t; t = t.parent) for (const k of t.methods.keys()) names.add(k); }
    return [...names].sort();
  });
  def('range', (vm2, args) => {
    if (!args.length || !args.every(isNum)) throw new FifError('TypeError', 'range() needs 1 to 3 numbers');
    const [a, b, s] = args.length === 1 ? [0, args[0], 1] : [args[0], args[1], args.length > 2 ? args[2] : 1];
    if (Number(s) === 0) throw new FifError('ValueError', 'range() step cannot be 0');
    return new Range(Number(a), Number(b), Number(s), false);
  });
  const absOf = (x) => (typeof x === 'bigint' ? (x < 0n ? -x : x) : x instanceof V.FloatW ? new V.FloatW(Math.abs(x.v)) : Math.abs(x));
  def('abs', (vm2, [x]) => absOf(needNum('abs', x)));
  const extreme = (name, sign) => (vm2, args, kw) => {
    const items = args.length === 1 ? arr(args[0]) : args;
    if (!items.length) throw new FifError('ValueError', `${name}() of an empty sequence`);
    const key = kwGet(kw, 'key', null);
    let best = items[0], bk = key ? call(key, [best]) : best;
    for (let i = 1; i < items.length; i++) {
      const k = key ? call(key, [items[i]]) : items[i];
      if (cmp(k, bk) * sign > 0) { best = items[i]; bk = k; }
    }
    return best;
  };
  def('min', extreme('min', -1));
  def('max', extreme('max', 1));
  def('sum', (vm2, [xs, start]) => {
    let acc = start === undefined ? 0 : start;
    for (const x of arr(xs)) acc = (typeof acc === 'number' && typeof x === 'number' && Number.isInteger(acc) && Number.isInteger(x) && Number.isSafeInteger(acc + x)) ? acc + x : vm.binop(OP.ADD, acc, x);
    return acc;
  });
  def('round', (vm2, [x, nd]) => (typeof x === 'bigint' ? x : roundTo(needNum('round', x), nd === undefined ? 0 : needInt('round', nd))));
  def('ord', (vm2, [c]) => { needStr('ord', c); if (strLen(c) !== 1) throw new FifError('ValueError', 'ord() needs a single character'); return c.codePointAt(0); });
  def('chr', (vm2, [n]) => String.fromCodePoint(needInt('chr', n)));
  const sortedCopy = (items, kw) => {
    const key = kwGet(kw, 'key', null), rev = truthy(kwGet(kw, 'reverse', false));
    const decorated = items.map((x) => [key ? call(key, [x]) : x, x]);
    decorated.sort((a, b) => (rev ? -cmp(a[0], b[0]) : cmp(a[0], b[0])));
    return decorated.map((d) => d[1]);
  };
  def('sorted', (vm2, [xs], kw) => sortedCopy(arr(xs).slice(), kw));
  def('reversed', (vm2, [xs]) => arr(xs).slice().reverse());

  // ───────────── numbers ─────────────
  method('Num', 'abs', (vm2, x) => absOf(x));
  method('Num', 'round', (vm2, x, [nd]) => (typeof x === 'bigint' ? x : roundTo(x, nd === undefined ? 0 : needInt('round', nd))));
  method('Num', 'floor', (vm2, x) => (typeof x === 'bigint' ? x : Math.floor(x)));
  method('Num', 'ceil', (vm2, x) => (typeof x === 'bigint' ? x : Math.ceil(x)));
  method('Num', 'sqrt', (vm2, x) => mkFloat(Math.sqrt(Number(x))));
  method('Num', 'pow', (vm2, x, [y]) => vm.binop(OP.POW, x, y));
  method('Num', 'sign', (vm2, x) => (typeof x === 'bigint' ? (x > 0n ? 1 : x < 0n ? -1 : 0) : Math.sign(x)));
  method('Num', 'is_int', (vm2, x) => isInt(x));
  method('Num', 'is_even', (vm2, x) => (typeof x === 'bigint' ? x % 2n === 0n : x % 2 === 0));
  method('Num', 'is_odd', (vm2, x) => (typeof x === 'bigint' ? x % 2n !== 0n : Math.abs(x % 2) === 1));
  method('Num', 'clamp', (vm2, x, [lo, hi]) => (cmp(x, lo) < 0 ? lo : cmp(x, hi) > 0 ? hi : x));
  method('Num', 'to_str str', (vm2, x) => vm.toStr(x));
  method('Num', 'to_int', (vm2, x) => toInt(x));
  method('Num', 'to_float', (vm2, x) => Number(x));

  // ───────────── strings ─────────────
  method('Str', 'len', (vm2, s) => strLen(s));
  method('Str', 'upper', (vm2, s) => s.toUpperCase());
  method('Str', 'lower', (vm2, s) => s.toLowerCase());
  method('Str', 'trim strip', (vm2, s) => s.trim());
  method('Str', 'trim_start', (vm2, s) => s.trimStart());
  method('Str', 'trim_end', (vm2, s) => s.trimEnd());
  method('Str', 'split', (vm2, s, [sep, limit]) => {
    let parts;
    if (sep === undefined || sep === null) parts = s.trim() ? s.trim().split(/\s+/) : [];
    else parts = sep === '' ? cps(s) : s.split(needStr('split', sep));
    if (limit !== undefined && parts.length > limit) {
      const n = needInt('split', limit);
      parts = parts.slice(0, n).concat([parts.slice(n).join(sep)]);
    }
    return parts;
  });
  method('Str', 'lines', (vm2, s) => s.split(/\r?\n/));
  method('Str', 'chars', (vm2, s) => cps(s));
  method('Str', 'starts_with', (vm2, s, [p]) => s.startsWith(needStr('starts_with', p)));
  method('Str', 'ends_with', (vm2, s, [p]) => s.endsWith(needStr('ends_with', p)));
  method('Str', 'contains', (vm2, s, [p]) => s.includes(needStr('contains', p)));
  const cpIndex = (s, i) => (i < 0 ? null : hasSurrogates(s) ? Array.from(s.slice(0, i)).length : i);
  method('Str', 'index_of find', (vm2, s, [p]) => cpIndex(s, s.indexOf(needStr('index_of', p))));
  method('Str', 'last_index_of', (vm2, s, [p]) => cpIndex(s, s.lastIndexOf(needStr('last_index_of', p))));
  method('Str', 'replace', (vm2, s, [a, b]) => s.split(needStr('replace', a)).join(vm.toStr(b)));
  method('Str', 'replace_first', (vm2, s, [a, b]) => s.replace(needStr('replace_first', a), () => vm.toStr(b)));
  method('Str', 'repeat', (vm2, s, [n]) => s.repeat(Math.max(0, needInt('repeat', n))));
  method('Str', 'reverse', (vm2, s) => cps(s).reverse().join(''));
  method('Str', 'is_empty', (vm2, s) => s.length === 0);
  method('Str', 'is_digit', (vm2, s) => /^\p{Nd}+$/u.test(s));
  method('Str', 'is_alpha', (vm2, s) => /^\p{L}+$/u.test(s));
  method('Str', 'is_space', (vm2, s) => /^\s+$/.test(s));
  method('Str', 'is_upper', (vm2, s) => s.toUpperCase() === s && s.toLowerCase() !== s);
  method('Str', 'is_lower', (vm2, s) => s.toLowerCase() === s && s.toUpperCase() !== s);
  method('Str', 'to_int', (vm2, s, [base]) => toInt(s, base));
  method('Str', 'to_float', (vm2, s) => toFloat(s));
  method('Str', 'capitalize', (vm2, s) => { const c = cps(s); return c.length ? c[0].toUpperCase() + c.slice(1).join('') : s; });
  method('Str', 'title', (vm2, s) => s.replace(/(^|\s)(\p{L})/gu, (m, a, b) => a + b.toUpperCase()));
  const pad = (where) => (vm2, s, [n, ch]) => {
    const w = needInt('pad', n), f = ch === undefined ? ' ' : needStr('pad', ch), len = strLen(s);
    if (len >= w || !f) return s;
    const total = w - len;
    if (where === 'start') return f.repeat(total).slice(0, total) + s;
    if (where === 'end') return s + f.repeat(total).slice(0, total);
    const left = Math.floor(total / 2);
    return f.repeat(left).slice(0, left) + s + f.repeat(total - left).slice(0, total - left);
  };
  method('Str', 'pad_start', pad('start'));
  method('Str', 'pad_end', pad('end'));
  method('Str', 'center', pad('center'));
  method('Str', 'count', (vm2, s, [sub]) => { needStr('count', sub); return sub ? s.split(sub).length - 1 : strLen(s) + 1; });
  method('Str', 'join', (vm2, s, [xs]) => arr(xs).map((x) => vm.toStr(x)).join(s));
  method('Str', 'slice', (vm2, s, [a, b]) => vm.slice(s, a === undefined ? null : a, b === undefined ? null : b, null));
  method('Str', 'find_all', (vm2, s, [re]) => Array.from(s.matchAll(toRegExp(re, 'gu')), (m) => m[0]));
  method('Str', 'matches', (vm2, s, [re]) => toRegExp(re, 'u').test(s));
  method('Str', 'replace_re', (vm2, s, [re, by]) => s.replace(toRegExp(re, 'gu'), (...m) => (by instanceof Closure || by instanceof Native ? vm.toStr(call(by, [m[0]])) : vm.toStr(by))));
  method('Str', 'split_re', (vm2, s, [re]) => s.split(toRegExp(re, 'u')));
  method('Str', 'dedent', (vm2, s) => {
    const lines = s.split('\n');
    const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^[ \t]*/)[0].length);
    const n = indents.length ? Math.min(...indents) : 0;
    return lines.map((l) => l.slice(n)).join('\n');
  });
  method('Str', 'bytes', (vm2, s) => Array.from(new TextEncoder().encode(s)));

  // ───────────── lists ─────────────
  method('List', 'len', (vm2, xs) => xs.length);
  method('List', 'push append', (vm2, xs, args) => { xs.push(...args); return xs; });
  method('List', 'pop', (vm2, xs, [i]) => {
    if (!xs.length) throw new FifError('IndexError', 'pop() from an empty list');
    if (i === undefined) return xs.pop();
    return xs.splice(vm.index(i, xs.length, 'List'), 1)[0];
  });
  method('List', 'insert', (vm2, xs, [i, v]) => {
    let k = needInt('insert', i);
    if (k < 0) k += xs.length;
    xs.splice(Math.max(0, Math.min(xs.length, k)), 0, v);
    return xs;
  });
  method('List', 'remove', (vm2, xs, [v]) => {
    const i = xs.findIndex((x) => vm.equals(x, v));
    if (i < 0) return false;
    xs.splice(i, 1);
    return true;
  });
  method('List', 'remove_at', (vm2, xs, [i]) => xs.splice(vm.index(i, xs.length, 'List'), 1)[0]);
  method('List', 'clear', (vm2, xs) => { xs.length = 0; return xs; });
  method('List', 'extend', (vm2, xs, [ys]) => { for (const y of arr(ys)) xs.push(y); return xs; });
  method('List', 'index_of', (vm2, xs, [v]) => { const i = xs.findIndex((x) => vm.equals(x, v)); return i < 0 ? null : i; });
  method('List', 'contains', (vm2, xs, [v]) => vm.contains(xs, v));
  method('List', 'first', (vm2, xs) => (xs.length ? xs[0] : null));
  method('List', 'last', (vm2, xs) => (xs.length ? xs[xs.length - 1] : null));
  method('List', 'is_empty', (vm2, xs) => xs.length === 0);
  method('List', 'reverse', (vm2, xs) => xs.reverse());
  method('List', 'reversed', (vm2, xs) => xs.slice().reverse());
  method('List', 'sort', (vm2, xs, args, kw) => { const s = sortedCopy(xs, kw); for (let i = 0; i < s.length; i++) xs[i] = s[i]; return xs; });
  method('List', 'sorted', (vm2, xs, args, kw) => sortedCopy(xs.slice(), kw));
  method('List', 'join', (vm2, xs, [sep]) => xs.map((x) => vm.toStr(x)).join(sep === undefined ? '' : vm.toStr(sep)));
  method('List', 'slice', (vm2, xs, [a, b]) => vm.slice(xs, a === undefined ? null : a, b === undefined ? null : b, null));
  method('List', 'take', (vm2, xs, [n]) => xs.slice(0, Math.max(0, needInt('take', n))));
  method('List', 'drop skip', (vm2, xs, [n]) => xs.slice(Math.max(0, needInt('drop', n))));
  method('List', 'copy', (vm2, xs) => xs.slice());
  method('List', 'sum', (vm2, xs) => vm.callSync(B.get('sum'), [xs]));
  method('List', 'product', (vm2, xs) => xs.reduce((a, b) => vm.binop(OP.MUL, a, b), 1));
  method('List', 'min', (vm2, xs, args, kw) => extreme('min', -1)(vm2, [xs], kw));
  method('List', 'max', (vm2, xs, args, kw) => extreme('max', 1)(vm2, [xs], kw));
  method('List', 'avg mean', (vm2, xs) => {
    if (!xs.length) throw new FifError('ValueError', 'mean() of an empty list');
    return mkFloat(Number(vm.callSync(B.get('sum'), [xs])) / xs.length);
  });
  method('List', 'unique', (vm2, xs) => {
    const out = [];
    for (const x of xs) if (!out.some((y) => vm.equals(x, y))) out.push(x);
    return out;
  });
  method('List', 'flatten', (vm2, xs, [depth]) => xs.flat(depth === undefined ? 1 : needInt('flatten', depth)));
  method('List', 'chunk', (vm2, xs, [n]) => {
    const k = needInt('chunk', n);
    if (k <= 0) throw new FifError('ValueError', 'chunk() size must be positive');
    const out = [];
    for (let i = 0; i < xs.length; i += k) out.push(xs.slice(i, i + k));
    return out;
  });
  method('List', 'window', (vm2, xs, [n]) => {
    const k = needInt('window', n);
    if (k <= 0) throw new FifError('ValueError', 'window() size must be positive');
    const out = [];
    for (let i = 0; i + k <= xs.length; i++) out.push(xs.slice(i, i + k));
    return out;
  });
  method('List', 'swap', (vm2, xs, [i, j]) => {
    const a = vm.index(i, xs.length, 'List'), b = vm.index(j, xs.length, 'List');
    [xs[a], xs[b]] = [xs[b], xs[a]];
    return xs;
  });
  method('List', 'to_set', (vm2, xs) => new Set(xs));
  method('List', 'to_map', (vm2, xs) => T.Map.convert(vm, [xs]));

  // ───────────── maps ─────────────
  method('Map', 'len', (vm2, m) => m.size);
  method('Map', 'keys', (vm2, m) => [...m.keys()]);
  method('Map', 'values', (vm2, m) => [...m.values()]);
  method('Map', 'items entries to_list', (vm2, m) => Array.from(m, (e) => [e[0], e[1]]));
  method('Map', 'get', (vm2, m, [k, d]) => { k = keyOf(k); return m.has(k) ? m.get(k) : d === undefined ? null : d; });
  method('Map', 'set', (vm2, m, [k, v]) => { m.set(keyOf(k), v); return m; });
  method('Map', 'has contains has_key', (vm2, m, [k]) => m.has(keyOf(k)));
  method('Map', 'remove delete', (vm2, m, [k]) => { k = keyOf(k); const v = m.has(k) ? m.get(k) : null; m.delete(k); return v; });
  method('Map', 'clear', (vm2, m) => { m.clear(); return m; });
  method('Map', 'is_empty', (vm2, m) => m.size === 0);
  method('Map', 'merge', (vm2, m, others) => { const out = new Map(m); for (const o of others) for (const [k, v] of o) out.set(k, v); return out; });
  method('Map', 'update', (vm2, m, [o]) => { for (const [k, v] of o) m.set(k, v); return m; });
  method('Map', 'copy', (vm2, m) => new Map(m));
  method('Map', 'map_values', (vm2, m, [f]) => { const out = new Map(); for (const [k, v] of m) out.set(k, call(f, [v])); return out; });
  method('Map', 'filter_items', (vm2, m, [f]) => { const out = new Map(); for (const [k, v] of m) if (truthy(call(f, [k, v]))) out.set(k, v); return out; });

  // ───────────── sets ─────────────
  method('Set', 'len', (vm2, s) => s.size);
  method('Set', 'add', (vm2, s, args) => { for (const a of args) s.add(keyOf(a)); return s; });
  method('Set', 'remove discard delete', (vm2, s, [v]) => s.delete(keyOf(v)));
  method('Set', 'has contains', (vm2, s, [v]) => s.has(keyOf(v)));
  method('Set', 'union', (vm2, s, [o]) => new Set([...s, ...arr(o)]));
  method('Set', 'intersection', (vm2, s, [o]) => { const b = new Set(arr(o)); return new Set([...s].filter((x) => b.has(x))); });
  method('Set', 'difference', (vm2, s, [o]) => { const b = new Set(arr(o)); return new Set([...s].filter((x) => !b.has(x))); });
  method('Set', 'is_subset', (vm2, s, [o]) => [...s].every((x) => o.has(x)));
  method('Set', 'is_superset', (vm2, s, [o]) => [...o].every((x) => s.has(x)));
  method('Set', 'to_list', (vm2, s) => [...s]);
  method('Set', 'copy', (vm2, s) => new Set(s));
  method('Set', 'clear', (vm2, s) => { s.clear(); return s; });
  method('Set', 'is_empty', (vm2, s) => s.size === 0);

  // ───────────── ranges ─────────────
  method('Range', 'len', (vm2, r) => r.length);
  method('Range', 'to_list', (vm2, r) => arr(r));
  method('Range', 'contains', (vm2, r, [x]) => vm.contains(r, x));
  method('Range', 'is_empty', (vm2, r) => r.length === 0);
  method('Range', 'first', (vm2, r) => (r.length ? r.start : null));
  method('Range', 'last', (vm2, r) => (r.length ? r.at(r.length - 1) : null));
  method('Range', 'step', (vm2, r, [s]) => {
    const k = Number(needNum('step', s));
    if (k <= 0) throw new FifError('ValueError', 'step() needs a positive number (use .rev() to go backwards)');
    return new Range(r.start, r.end, r.step < 0 ? -k : k, r.incl);
  });
  method('Range', 'rev', (vm2, r) => {
    const n = r.length;
    if (!n) return new Range(0, 0, 1, false);
    return new Range(r.at(n - 1), r.start, -r.step, true);
  });

  // ───────────── functions, generators, channels, tasks ─────────────
  method('Fn', 'name', (vm2, f) => (f instanceof Closure ? f.proto.name : f.name || ''));
  method('Fn', 'arity', (vm2, f) => (f instanceof Closure ? f.proto.nparams : -1));
  method('Generator', 'next', (vm2, g) => { const v = vm.resumeGenerator(g); return v === DONE ? none() : some(v); });

  def('channel', (vm2, args) => {
    const cap = args.length ? Number(args[0]) : 0;
    if (!Number.isInteger(cap) || cap < 0) throw new FifError('ValueError', 'channel(capacity) needs a capacity of 0 or more');
    return new Channel(cap);
  });
  def('sleep', (vm2, [ms]) => {
    const f = vm.current;
    if (f.mailbox !== undefined) { f.mailbox = undefined; return null; }
    if (vm.nest > 0) throw vm.blockError();
    vm.addTimer(Number(ms) || 0, f);
    return V.BLOCK;
  });
  method('Channel', 'send', (vm2, ch, [v]) => vm.chanSend(vm.current, ch, v));
  method('Channel', 'recv', (vm2, ch) => vm.chanRecv(vm.current, ch));
  method('Channel', 'try_recv', (vm2, ch) => { const r = vm.chanTryRecv(ch); return r === undefined ? none() : some(r); });
  method('Channel', 'close', (vm2, ch) => { vm.chanClose(ch); return null; });
  method('Channel', 'len', (vm2, ch) => ch.buffer.length);
  method('Channel', 'cap', (vm2, ch) => ch.cap);
  method('Channel', 'is_closed', (vm2, ch) => ch.closed);
  method('Task', 'is_done', (vm2, t) => t.done);

  // ───────────── modules ─────────────
  const mod = (name, members) => {
    const m = new Module(name);
    for (const [k, v] of Object.entries(members)) m.define(k, typeof v === 'function' ? new Native(`${name}.${k}`, v) : v);
    B.define(name, m);
    return m;
  };
  const num1 = (fn) => (vm2, [x]) => mkFloat(fn(Number(needNum('math', x))));
  const gcd = (a, b) => { let x = BigInt(a), y = BigInt(b); if (x < 0n) x = -x; if (y < 0n) y = -y; while (y) [x, y] = [y, x % y]; return x; };
  mod('math', {
    pi: Math.PI, e: Math.E, tau: 2 * Math.PI, inf: Infinity, nan: NaN,
    sqrt: num1(Math.sqrt), cbrt: num1(Math.cbrt), exp: num1(Math.exp),
    sin: num1(Math.sin), cos: num1(Math.cos), tan: num1(Math.tan), asin: num1(Math.asin), acos: num1(Math.acos),
    atan: num1(Math.atan), sinh: num1(Math.sinh), cosh: num1(Math.cosh), tanh: num1(Math.tanh),
    atan2: (vm2, [y, x]) => mkFloat(Math.atan2(Number(y), Number(x))),
    log: (vm2, [x, base]) => mkFloat(base === undefined ? Math.log(Number(x)) : Math.log(Number(x)) / Math.log(Number(base))),
    log2: num1(Math.log2), log10: num1(Math.log10),
    floor: (vm2, [x]) => (typeof x === 'bigint' ? x : Math.floor(needNum('floor', x))),
    ceil: (vm2, [x]) => (typeof x === 'bigint' ? x : Math.ceil(needNum('ceil', x))),
    trunc: (vm2, [x]) => (typeof x === 'bigint' ? x : Math.trunc(needNum('trunc', x))),
    round: (vm2, [x, nd]) => roundTo(needNum('round', x), nd === undefined ? 0 : Number(nd)),
    abs: (vm2, [x]) => absOf(needNum('abs', x)),
    sign: (vm2, [x]) => Math.sign(Number(needNum('math', x))), hypot: (vm2, args) => mkFloat(Math.hypot(...args.map(Number))),
    pow: (vm2, [a, b]) => vm.binop(OP.POW, a, b),
    min: (vm2, args, kw) => extreme('min', -1)(vm2, args, kw), max: (vm2, args, kw) => extreme('max', 1)(vm2, args, kw),
    gcd: (vm2, [a, b]) => norm(gcd(needInt('gcd', a), needInt('gcd', b))),
    lcm: (vm2, [a, b]) => { const g = gcd(a, b); return g === 0n ? 0 : norm((BigInt(a) * BigInt(b) / g) * (BigInt(a) * BigInt(b) < 0n ? -1n : 1n)); },
    factorial: (vm2, [n]) => {
      const k = needInt('factorial', n);
      if (k < 0) throw new FifError('ValueError', 'factorial() of a negative number');
      if (k > 20000) throw new FifError('ValueError', 'factorial() argument is too large');
      let r = 1n;
      for (let i = 2n; i <= BigInt(k); i++) r *= i;
      return norm(r);
    },
    comb: (vm2, [n, k]) => {
      let a = BigInt(needInt('comb', n)), b = BigInt(needInt('comb', k));
      if (b < 0n || b > a) return 0;
      if (b > a - b) b = a - b;
      let r = 1n;
      for (let i = 1n; i <= b; i++) r = (r * (a - b + i)) / i;
      return norm(r);
    },
    is_prime: (vm2, [n]) => {
      const k = needInt('is_prime', n);
      if (k < 2) return false;
      if (k % 2 === 0) return k === 2;
      for (let d = 3; d * d <= k; d += 2) if (k % d === 0) return false;
      return true;
    },
    clamp: (vm2, [x, lo, hi]) => (cmp(x, lo) < 0 ? lo : cmp(x, hi) > 0 ? hi : x),
    degrees: num1((r) => (r * 180) / Math.PI), radians: num1((d) => (d * Math.PI) / 180),
  });

  // seedable PRNG (mulberry32), one state per VM so runs can be reproduced
  vm.randState = (Date.now() ^ 0x9e3779b9) >>> 0;
  const rand = () => {
    vm.randState = (vm.randState + 0x6d2b79f5) | 0;
    let t = Math.imul(vm.randState ^ (vm.randState >>> 15), 1 | vm.randState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randInt = (a, b) => a + Math.floor(rand() * (b - a + 1));
  mod('random', {
    seed: (vm2, [n]) => { vm.randState = Number(n) >>> 0; return null; },
    random: () => rand(),
    float: (vm2, [a, b]) => mkFloat(a === undefined ? rand() : Number(a) + rand() * (Number(b) - Number(a))),
    int: (vm2, [a, b]) => randInt(needInt('random.int', a), needInt('random.int', b)),
    choice: (vm2, [xs]) => { const a = arr(xs); if (!a.length) throw new FifError('ValueError', 'choice() from an empty sequence'); return a[Math.floor(rand() * a.length)]; },
    shuffle: (vm2, [xs]) => { needList('shuffle', xs); for (let i = xs.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [xs[i], xs[j]] = [xs[j], xs[i]]; } return xs; },
    sample: (vm2, [xs, k]) => {
      const a = arr(xs).slice(), n = needInt('sample', k);
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
      return a.slice(0, n);
    },
  });

  const toJS = (v, depth = 0) => {
    if (depth > 100) throw new FifError('ValueError', 'json.stringify(): structure is too deep (or cyclic)');
    if (v === null) return null;
    switch (typeof v) {
      case 'string': case 'boolean': return v;
      case 'number': return Number.isFinite(v) ? v : null;
      case 'bigint': return Number(v);
    }
    if (v instanceof V.FloatW) return v.v;
    if (Array.isArray(v) || v instanceof Set) return [...v].map((x) => toJS(x, depth + 1));
    if (v instanceof Range) return arr(v);
    if (v instanceof Map) { const o = {}; for (const [k, x] of v) o[vm.toStr(k)] = toJS(x, depth + 1); return o; }
    if (v instanceof Instance) { const o = {}; v.type.fields.forEach((f, i) => { o[f.name] = toJS(v.values[i], depth + 1); }); return o; }
    if (v instanceof EnumValue) return v.values.length ? { [v.variant.name]: v.values.map((x) => toJS(x, depth + 1)) } : v.variant.name;
    throw new FifError('TypeError', `json.stringify() cannot encode ${typeName(v)}`);
  };
  const fromJS = (v) => {
    if (Array.isArray(v)) return v.map(fromJS);
    if (v !== null && typeof v === 'object') { const m = new Map(); for (const k of Object.keys(v)) m.set(k, fromJS(v[k])); return m; }
    return v;
  };
  mod('json', {
    parse: (vm2, [s]) => { try { return fromJS(JSON.parse(needStr('json.parse', s))); } catch (e) { if (e instanceof FifError) throw e; throw new FifError('ValueError', `invalid JSON: ${e.message}`); } },
    stringify: (vm2, [v, indent]) => JSON.stringify(toJS(v), null, indent === undefined ? undefined : Number(indent)),
  });

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  mod('time', {
    now: () => Date.now(),
    clock: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0,
    date: () => new Date().toISOString(),
    sleep: B.get('sleep'),
  });
}

// add a module of native functions (used by hosts, e.g. the CLI's fs and os)
function defineModule(vm, name, members) {
  const m = new Module(name);
  for (const [k, v] of Object.entries(members)) m.define(k, typeof v === 'function' ? new Native(`${name}.${k}`, v) : v);
  vm.builtins.define(name, m);
  return m;
}

function length(vm, x) {
  if (typeof x === 'string') return strLen(x);
  if (Array.isArray(x)) return x.length;
  if (x instanceof Map || x instanceof Set) return x.size;
  if (x instanceof Range) return x.length;
  if (x instanceof Instance || x instanceof EnumValue) {
    const m = vm.findMethod(x, 'len');
    if (m) return vm.callMethodSync(x, m, []);
  }
  throw new FifError('TypeError', `${typeName(x)} has no length`);
}

function typeOf(vm, x) {
  if (x instanceof Instance) return x.type;
  if (x instanceof EnumValue) return x.variant.enumType;
  return vm.builtinTypeOf(x) || vm.types.Any;
}

function afterPrelude(vm) {
  const O = vm.builtins.get('Option'), R = vm.builtins.get('Result');
  if (O) { vm.vSome = O.variants.get('Some'); vm.vNone = O.variants.get('None'); }
  if (R) { vm.vOk = R.variants.get('Ok'); vm.vErr = R.variants.get('Err'); }
}

module.exports = { install, afterPrelude, defineModule, length, typeOf, toInt, toFloat };
