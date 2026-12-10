/*! fif 1.3.0 — https://fif-lang (bundled) */
(function (root) {
'use strict';
const __mods = {}, __cache = {};
function __req(name) {
  const key = './' + name.replace(/^\.\//, '').replace(/\.js$/, '');
  if (__cache[key]) return __cache[key].exports;
  const fn = __mods[key];
  if (!fn) throw new Error('fif bundle: unknown module ' + name);
  const module = { exports: {} };
  __cache[key] = module;
  fn(module, module.exports, __req);
  return module.exports;
}
__mods['./values'] = function (module, exports, require) {
// fif runtime values

const UNDEF = Symbol('undef');   // missing optional argument / global not defined yet
const DONE = Symbol('done');     // iterator exhausted
const BLOCK = Symbol('block');   // a native asks the VM to suspend the current fiber
const CLOSED = Symbol('closed'); // a channel was closed (delivered through a fiber mailbox)

class FifError extends Error {
  constructor(kind, message, extra) {
    super(message);
    this.kind = kind || 'Error';
    if (extra) Object.assign(this, extra);
  }
}

// Carries a fif value that is being thrown through JavaScript frames.
class FifThrow {
  constructor(value) { this.value = value; }
}

class FifExit {
  constructor(code) { this.code = code; }
}

class FnProto {
  constructor(name, kind) {
    this.name = name;
    this.kind = kind;            // main | fn | lambda | method | ctor
    this.code = [];
    this.lines = [];
    this.consts = [];
    this.constIndex = new Map();
    this.nparams = 0;
    this.hasRest = false;
    this.hasSelf = false;
    this.paramNames = [];
    this.paramIndex = new Map();
    this.paramHasDefault = [];
    this.upvals = [];            // flat pairs: isLocal, index
    this.isGenerator = false;
    this.retType = null;
    this.module = null;
    this.file = '<main>';
    this.line = 0;
  }
}

class Closure {
  constructor(proto, upvals) {
    this.proto = proto;
    this.upvals = upvals;
    this.ownerType = null;
  }
}

class Upvalue {
  constructor(stack, index) {
    this.stack = stack;
    this.index = index;
    this.open = true;
    this.value = null;
  }
}

class Native {
  constructor(name, fn) { this.name = name; this.fn = fn; }
}

class BoundMethod {
  constructor(receiver, method, name) { this.receiver = receiver; this.method = method; this.name = name; }
}

class BuiltinType {
  constructor(name, check, parent) {
    this.name = name;
    this.check = check;
    this.parent = parent || null;
    this.methods = new Map();                              // fif methods added with impl
    this.natives = parent ? parent.natives : new Map();    // JS methods: (vm, self, args, kw)
    this.traits = new Set();
    this.convert = null;                                   // Int("42") etc.
  }
}

class StructType {
  constructor(name, fields) {
    this.name = name;
    this.fields = fields;                                  // [{name, mutable, type}]
    this.fieldIndex = new Map();
    fields.forEach((f, i) => this.fieldIndex.set(f.name, i));
    this.methods = new Map();
    this.traits = new Set();
    this.ctor = null;
  }
}

class Instance {
  constructor(type, values) { this.type = type; this.values = values; }
}

class EnumType {
  constructor(name) {
    this.name = name;
    this.variants = new Map();
    this.methods = new Map();
    this.traits = new Set();
  }
}

class Variant {
  constructor(enumType, name, fields) {
    this.enumType = enumType;
    this.name = name;
    this.fields = fields;
    this.fieldIndex = new Map();
    fields.forEach((f, i) => this.fieldIndex.set(f, i));
    this.unit = null;                                      // the single value of a variant without fields
  }
}

class EnumValue {
  constructor(variant, values) { this.variant = variant; this.values = values; }
}

class Trait {
  constructor(name, required) { this.name = name; this.required = required; this.defaults = new Map(); }
}

class Range {
  constructor(start, end, step, incl) { this.start = start; this.end = end; this.step = step; this.incl = incl; }
  get length() {
    const { start, end, step, incl } = this;
    if (step > 0) {
      if (incl ? start > end : start >= end) return 0;
      return incl ? Math.floor((end - start) / step) + 1 : Math.ceil((end - start) / step);
    }
    if (incl ? start < end : start <= end) return 0;
    return incl ? Math.floor((start - end) / -step) + 1 : Math.ceil((start - end) / -step);
  }
  at(i) { return this.start + i * this.step; }
}

class Module {
  constructor(name) {
    this.name = name;
    this.globals = [];
    this.names = new Map();
    this.mutable = [];
    this.types = [];
    this.defs = new Set(); // names a definition (let, fn, struct, …) declares; the REPL also declares names only used
  }
  declare(name, mutable) {
    let i = this.names.get(name);
    if (i === undefined) {
      i = this.globals.length;
      this.names.set(name, i);
      this.globals.push(UNDEF);
      this.mutable.push(!!mutable);
      this.types.push(null);
    } else {
      this.mutable[i] = !!mutable;
    }
    return i;
  }
  define(name, value, mutable) {
    const i = this.declare(name, mutable);
    this.globals[i] = value;
    return i;
  }
  get(name) {
    const i = this.names.get(name);
    if (i === undefined) return undefined;
    const v = this.globals[i];
    return v === UNDEF ? undefined : v;
  }
}

class Channel {
  constructor(cap) { this.cap = cap; this.buffer = []; this.recvq = []; this.sendq = []; this.closed = false; }
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 3) return 99;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
// the candidate closest to a misspelt name, or null when none is close
function closestName(name, cands) {
  let best = null, bestD = Math.max(1, Math.floor(name.length / 3)) + 1;
  for (const c of cands) {
    const d = levenshtein(name, c);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
}

// A Float whose value is whole (1.0, 4 / 2, 1e300). Fractional floats are plain JS numbers and whole
// plain numbers are Ints, so only these need a box. valueOf lets JS arithmetic and Math read it.
class FloatW {
  constructor(v) { this.v = v; }
  valueOf() { return this.v; }
  toString() { return floatStr(this.v); }
  toJSON() { return this.v; }
}
// how a whole float prints: 2.0, -0.0, 1e+16 (like Python)
function floatStr(v) {
  if (Object.is(v, -0)) return '-0.0';
  return Math.abs(v) < 1e16 ? String(v) + '.0' : v.toExponential();
}
// the Float result of a float operation: boxed when whole, plain when fractional (or inf/nan)
const mkFloat = (r) => (Number.isInteger(r) ? new FloatW(r) : r);

class Task {
  constructor(name) {
    this.name = name;
    this.done = false;
    this.failed = false;
    this.value = null;
    this.error = null;
    this.waiters = [];
    this.awaited = false;
    this.fiber = null;
  }
}

class Generator {
  constructor(fiber, name) { this.fiber = fiber; this.name = name; this.state = 'new'; }
}

function typeName(v) {
  if (v === null || v === undefined) return 'Nil';
  switch (typeof v) {
    case 'boolean': return 'Bool';
    case 'number': return Number.isInteger(v) ? 'Int' : 'Float';
    case 'bigint': return 'Int';
    case 'string': return 'Str';
  }
  if (v instanceof FloatW) return 'Float';
  if (Array.isArray(v)) return 'List';
  if (v instanceof Map) return 'Map';
  if (v instanceof Set) return 'Set';
  if (v instanceof Instance) return v.type.name;
  if (v instanceof EnumValue) return v.variant.enumType.name;
  if (v instanceof Range) return 'Range';
  if (v instanceof Closure || v instanceof Native || v instanceof BoundMethod || v instanceof Variant) return 'Fn';
  if (v instanceof StructType || v instanceof EnumType || v instanceof BuiltinType || v instanceof Trait) return 'Type';
  if (v instanceof Channel) return 'Channel';
  if (v instanceof Task) return 'Task';
  if (v instanceof Generator) return 'Generator';
  if (v instanceof Module) return 'Module';
  return 'Unknown';
}

module.exports = {
  FloatW, floatStr, mkFloat, levenshtein, closestName,
  UNDEF, DONE, BLOCK, CLOSED, FifError, FifThrow, FifExit, FnProto, Closure, Upvalue, Native, BoundMethod,
  BuiltinType, StructType, Instance, EnumType, Variant, EnumValue, Trait, Range, Module, Channel, Task, Generator,
  typeName,
};

};
__mods['./opcodes'] = function (module, exports, require) {
// fif bytecode: [name, operand count, compile-time stack effect]

const popcount3 = (a) => ((a & 1) ? 1 : 0) + ((a & 2) ? 1 : 0) + ((a & 4) ? 1 : 0);

const DEFS = [
  ['CONST', 1, 1], ['NIL', 0, 1], ['TRUE', 0, 1], ['FALSE', 0, 1],
  ['POP', 0, -1], ['POPN', 1, (a) => -a], ['POP_UNDER', 1, (a) => -a],
  ['DUP', 0, 1], ['DUP2', 0, 2], ['SWAP', 0, 0],
  ['GET_LOCAL', 1, 1], ['SET_LOCAL', 1, 0], ['GET_UPVAL', 1, 1], ['SET_UPVAL', 1, 0],
  ['GET_GLOBAL', 1, 1], ['SET_GLOBAL', 1, 0], ['DEF_GLOBAL', 1, -1], ['GET_BUILTIN', 1, 1],
  ['CHECK_TYPE', 2, 0], ['CHECK_LOCAL', 3, 0],
  ['GET_FIELD', 1, 0], ['SET_FIELD', 1, -1], ['GET_INDEX', 0, -1], ['SET_INDEX', 0, -2], ['SLICE', 1, (a) => -popcount3(a)],
  ['ADD', 0, -1], ['SUB', 0, -1], ['MUL', 0, -1], ['DIV', 0, -1], ['IDIV', 0, -1], ['MOD', 0, -1], ['POW', 0, -1],
  ['BAND', 0, -1], ['BOR', 0, -1], ['BXOR', 0, -1], ['SHL', 0, -1], ['SHR', 0, -1],
  ['NEG', 0, 0], ['NOT', 0, 0], ['BNOT', 0, 0],
  ['EQ', 0, -1], ['NE', 0, -1], ['LT', 0, -1], ['LE', 0, -1], ['GT', 0, -1], ['GE', 0, -1],
  ['IN', 0, -1], ['NOT_IN', 0, -1], ['IS', 0, -1],
  ['JUMP', 1, 0], ['JUMP_IF_FALSE', 1, -1], ['JUMP_IF_TRUE', 1, -1],
  ['JUMP_IF_FALSE_KEEP', 1, -1], ['JUMP_IF_TRUE_KEEP', 1, -1],
  ['JUMP_IF_NIL_KEEP', 1, 0], ['JUMP_IF_NOT_NIL_KEEP', 1, -1], ['JUMP_IF_DEFINED', 2, 0], ['LOOP', 1, 0],
  ['CALL', 1, (a) => -a], ['CALL_KW', 2, (a) => -a], ['CALL_LIST', 0, -1],
  ['INVOKE', 2, (a, b) => -b], ['INVOKE_KW', 3, (a, b) => -b],
  ['TAIL_CALL', 1, (a) => -a], ['CLOSURE', 1, 1], ['RETURN', 0, -1],
  ['BUILD_LIST', 1, (a) => 1 - a], ['LIST_APPEND', 0, -1], ['LIST_EXTEND', 0, -1], ['APPEND_LOCAL', 1, -1],
  ['BUILD_MAP', 1, (a) => 1 - 2 * a], ['MAP_INSERT', 0, -2], ['MAP_MERGE', 0, -1], ['MAP_SET_LOCAL', 1, -2],
  ['BUILD_RANGE', 1, -1], ['BUILD_STRING', 1, (a) => 1 - a], ['FORMAT', 1, 0],
  ['ITER_INIT', 0, 0], ['ITER_NEXT', 1, 1],
  ['TEST_LIST', 2, 0], ['TEST_RANGE', 1, -2], ['TEST_HAS_FIELD', 1, 0], ['TEST_TYPEVAL', 0, -1], ['TEST_TYPE', 1, 0],
  ['PATH_INDEX', 1, 0], ['PATH_REST', 2, 0], ['PATH_PAYLOAD', 1, 0], ['MATCH_FAIL', 1, -1],
  ['STRUCT', 1, 1], ['SET_CTOR', 0, -1], ['METHOD', 1, -1], ['NEW_INSTANCE', 1, (a) => 1 - a],
  ['ENUM', 1, 1], ['TRAIT', 1, 1], ['IMPL_TRAIT', 0, -1],
  ['THROW', 0, -1], ['PUSH_HANDLER', 1, 0], ['POP_HANDLER', 0, 0], ['TRY_UNWRAP', 1, 0],
  ['SPAWN', 1, (a) => -a], ['AWAIT', 0, 0], ['YIELD', 0, 0], ['DEFER', 0, -1],
  ['ASSERT_FAIL', 2, (a, b) => -(b + 1)], ['TEST_REGISTER', 1, -1], ['IMPORT', 1, 1],
];

const OP = {};
const NAMES = [];
const NARGS = [];
const EFFECT = [];
DEFS.forEach(([name, nargs, eff], i) => { OP[name] = i; NAMES[i] = name; NARGS[i] = nargs; EFFECT[i] = eff; });
// force fast (non-dictionary) properties so opcode lookups in the interpreter loop are cheap
function FastProps() {}
FastProps.prototype = OP;
new FastProps();

function effectOf(op, a, b, c) {
  const e = EFFECT[op];
  return typeof e === 'function' ? e(a, b, c) : e;
}

module.exports = { OP, NAMES, NARGS, effectOf };

};
__mods['./lexer'] = function (module, exports, require) {
// fif lexer: source text -> tokens
const { FifError } = require('./values');

const KEYWORDS = new Set([
  'let', 'var', 'fn', 'return', 'if', 'else', 'while', 'for', 'in', 'loop', 'break', 'continue', 'match',
  'struct', 'enum', 'trait', 'impl', 'true', 'false', 'nil', 'and', 'or', 'not', 'is', 'spawn', 'await',
  'yield', 'defer', 'try', 'catch', 'throw', 'import', 'assert', 'do',
]);

// Arabic aliases. An alias of a contextual word (test, as) becomes an identifier.
const ARABIC = new Map([
  ['ليكن', 'let'], ['متغير', 'var'], ['دالة', 'fn'], ['أرجع', 'return'], ['ارجع', 'return'],
  ['إذا', 'if'], ['اذا', 'if'], ['وإلا', 'else'], ['والا', 'else'], ['طالما', 'while'], ['لكل', 'for'], ['لـ', 'for'],
  ['في', 'in'], ['كرر', 'loop'], ['اكسر', 'break'], ['استمر', 'continue'], ['طابق', 'match'],
  ['هيكل', 'struct'], ['تعداد', 'enum'], ['سمة', 'trait'], ['نفذ', 'impl'], ['صح', 'true'],
  ['خطأ', 'false'], ['خطا', 'false'], ['عدم', 'nil'], ['و', 'and'], ['أو', 'or'], ['او', 'or'],
  ['ليس', 'not'], ['هو', 'is'], ['انطلق', 'spawn'], ['انتظر', 'await'], ['أنتج', 'yield'], ['انتج', 'yield'],
  ['أجل', 'defer'], ['اجل', 'defer'], ['حاول', 'try'], ['التقط', 'catch'], ['ارم', 'throw'],
  ['استورد', 'import'], ['تأكد', 'assert'], ['تاكد', 'assert'], ['افعل', 'do'],
  ['اختبار', 'test'], ['باسم', 'as'],
]);

const OPERATORS = [
  '...', '..=', '**=', '~/=',
  '<<', '>>', '|>', '?.', '??', '=>', '->', '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '%=', '..', '**', '~/',
  '+', '-', '*', '/', '%', '<', '>', '=', '!', '(', ')', '[', ']', '{', '}', ',', '.', ':', ';', '?', '&', '|', '^', '~', '@',
];

// A newline after any other operator continues the statement.
const NO_CONT = new Set([')', ']', '}', '?', '!', '~', '@', ';']);
const CONT_KW = new Set(['and', 'or', 'not', 'in', 'is']);
const ID_RE = /[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{N}\p{M}_‌‍]*/uy;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const isDigit = (c) => c >= '0' && c <= '9';

const UNCLOSED_INTERP = "unterminated {…} in string — for a literal brace write {{ or use single quotes '…'";

class Lexer {
  constructor(src, file, line0, col0) {
    this.src = src;
    this.file = file || '<main>';
    this.line0 = line0 || 1;
    this.col0 = col0 || 1;
    this.i = 0;
    this.line = this.line0;
    this.lineStart = 0;
    this.toks = [];
    this.brackets = [];
  }

  col(p) { return (this.line === this.line0 ? this.col0 - 1 : 0) + (p - this.lineStart) + 1; }
  newline(p) { this.line++; this.lineStart = p + 1; }

  fail(msg, line, col) {
    const e = new FifError('SyntaxError', msg);
    e.line = line; e.col = col; e.file = this.file;
    throw e;
  }

  push(t, v, start, line, col) { this.toks.push({ t, v, line, col, pos: start, end: this.i }); }

  tokenize() {
    const src = this.src, n = src.length;
    if (src.startsWith('#!')) while (this.i < n && src[this.i] !== '\n') this.i++;
    while (this.i < n) {
      const i = this.i, c = src[i];
      if (c === '\n') { this.handleNewline(); continue; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '﻿') { this.i++; continue; }
      if ((c === '/' && src[i + 1] === '/') || c === '#') { while (this.i < n && src[this.i] !== '\n') this.i++; continue; }
      if (c === '/' && src[i + 1] === '*') { this.skipBlockComment(); continue; }
      const line = this.line, col = this.col(i);
      if (isDigit(c)) { this.readNumber(line, col); continue; }
      if (c === '"' || c === "'") { this.readString(c, line, col); continue; }
      ID_RE.lastIndex = i;
      const m = ID_RE.exec(src);
      if (m) { this.i = i + m[0].length; this.pushWord(m[0], i, line, col); continue; }
      let op = null;
      for (const o of OPERATORS) if (src.startsWith(o, i)) { op = o; break; }
      if (!op) this.fail(`unexpected character '${c}'`, line, col);
      this.i = i + op.length;
      if (op === '(' || op === '[' || op === '{') this.brackets.push(op);
      else if (op === ')' || op === ']' || op === '}') this.brackets.pop();
      this.push('op', op, i, line, col);
    }
    const last = this.toks[this.toks.length - 1];
    if (last && last.t !== 'nl') this.toks.push({ t: 'nl', v: '\n', line: this.line, col: this.col(this.i), pos: this.i, end: this.i });
    this.toks.push({ t: 'eof', v: '', line: this.line, col: this.col(this.i), pos: this.i, end: this.i });
    return this.toks;
  }

  handleNewline() {
    const p = this.i, nlLine = this.line, nlCol = this.col(p);
    this.i++;
    this.newline(p);
    const top = this.brackets[this.brackets.length - 1];
    if (top === '(' || top === '[') return;
    const last = this.toks[this.toks.length - 1];
    if (!last || last.t === 'nl') return;
    if (last.t === 'op' && !NO_CONT.has(last.v)) return;
    if (last.t === 'kw' && CONT_KW.has(last.v)) return;
    if (this.continuesNext(this.i)) return;
    this.toks.push({ t: 'nl', v: '\n', line: nlLine, col: nlCol, pos: p, end: p + 1 });
  }

  // Does the next significant text continue the current statement (method chain, pipe, ...)?
  continuesNext(j) {
    const src = this.src, n = src.length;
    for (;;) {
      while (j < n && (src[j] === ' ' || src[j] === '\t' || src[j] === '\r' || src[j] === '\n')) j++;
      if (src.startsWith('//', j) || src[j] === '#') { while (j < n && src[j] !== '\n') j++; continue; }
      if (src.startsWith('/*', j)) { const e = src.indexOf('*/', j + 2); j = e < 0 ? n : e + 2; continue; }
      break;
    }
    if (src[j] === '.' && src[j + 1] !== '.') return true;
    return src.startsWith('|>', j) || src.startsWith('?.', j) || src.startsWith('??', j) ||
      src.startsWith('&&', j) || src.startsWith('||', j);
  }

  skipBlockComment() {
    const src = this.src, n = src.length, line = this.line, col = this.col(this.i);
    let depth = 0;
    while (this.i < n) {
      if (src.startsWith('/*', this.i)) { depth++; this.i += 2; continue; }
      if (src.startsWith('*/', this.i)) { depth--; this.i += 2; if (depth === 0) return; continue; }
      if (src[this.i] === '\n') this.newline(this.i);
      this.i++;
    }
    this.fail('unterminated /* comment', line, col);
  }

  readNumber(line, col) {
    const src = this.src, start = this.i;
    let i = this.i, v, isFloat = false;
    const c1 = src[i + 1];
    if (src[i] === '0' && c1 && 'xXbBoO'.includes(c1)) {
      const base = c1.toLowerCase();
      i += 2;
      const re = base === 'x' ? /[0-9a-fA-F_]/ : base === 'b' ? /[01_]/ : /[0-7_]/;
      const ds = i;
      while (i < src.length && re.test(src[i])) i++;
      const digits = src.slice(ds, i).replace(/_/g, '');
      if (!digits) this.fail('invalid number literal', line, col);
      const big = BigInt('0' + base + digits);
      v = big <= MAX_SAFE_BIG ? Number(big) : big;
    } else {
      while (i < src.length && (isDigit(src[i]) || src[i] === '_')) i++;
      if (src[i] === '.' && isDigit(src[i + 1])) {
        isFloat = true;
        i++;
        while (i < src.length && (isDigit(src[i]) || src[i] === '_')) i++;
      }
      if (src[i] === 'e' || src[i] === 'E') {
        let j = i + 1;
        if (src[j] === '+' || src[j] === '-') j++;
        if (isDigit(src[j])) { isFloat = true; i = j; while (i < src.length && isDigit(src[i])) i++; }
      }
      const text = src.slice(start, i).replace(/_/g, '');
      if (isFloat) v = parseFloat(text);
      else { v = Number(text); if (!Number.isSafeInteger(v)) v = BigInt(text); }
    }
    if (i < src.length && /[\p{L}_]/u.test(src[i])) this.fail(`invalid number literal '${src.slice(start, i + 1)}'`, line, col);
    this.i = i;
    this.push('num', v, start, line, col);
    if (isFloat) this.toks[this.toks.length - 1].float = true;
  }

  readString(q, line, col) {
    const src = this.src, n = src.length, start = this.i, q3 = q + q + q;
    const triple = src.startsWith(q3, this.i);
    this.i += triple ? 3 : 1;
    if (triple) {
      if (src[this.i] === '\r') this.i++;
      if (src[this.i] === '\n') { this.newline(this.i); this.i++; }
    }
    const interp = q === '"';
    const parts = [];
    let buf = '';
    for (;;) {
      if (this.i >= n) this.fail('unterminated string', line, col);
      const ch = src[this.i];
      if (triple ? src.startsWith(q3, this.i) : ch === q) { this.i += triple ? 3 : 1; break; }
      if (ch === '\\') { buf += this.readEscape(); continue; }
      if (ch === '\n') { this.newline(this.i); buf += '\n'; this.i++; continue; }
      if (interp && ch === '{') {
        if (src[this.i + 1] === '{') { buf += '{'; this.i += 2; continue; }
        if (buf) { parts.push(buf); buf = ''; }
        parts.push(this.readInterp());
        continue;
      }
      if (interp && ch === '}' && src[this.i + 1] === '}') { buf += '}'; this.i += 2; continue; }
      buf += ch;
      this.i++;
    }
    if (buf || !parts.length) parts.push(buf);
    if (parts.length === 1 && typeof parts[0] === 'string') this.push('str', parts[0], start, line, col);
    else this.push('istr', parts, start, line, col);
  }

  readInterp() {
    const src = this.src, n = src.length;
    this.i++;
    const exprLine = this.line, exprCol = this.col(this.i), start = this.i;
    let depth = 0, spec = -1;
    for (;;) {
      if (this.i >= n) this.fail(UNCLOSED_INTERP, exprLine, exprCol);
      const d = src[this.i];
      if (d === '"' || d === "'") {
        let j;
        // a quote inside {…} that never closes usually means the { was meant as a literal brace
        try { j = this.skipNestedString(this.i); } catch (e) { this.fail(UNCLOSED_INTERP, exprLine, exprCol); }
        this.countLines(this.i, j);
        this.i = j;
        continue;
      }
      if (d === '\n') { this.newline(this.i); this.i++; continue; }
      if (d === '(' || d === '[' || d === '{') depth++;
      else if (d === ')' || d === ']') depth--;
      else if (d === '}') { if (depth === 0) break; depth--; }
      else if (d === ':' && depth === 0 && spec < 0) spec = this.i;
      this.i++;
    }
    const exprSrc = src.slice(start, spec >= 0 ? spec : this.i);
    const specText = spec >= 0 ? src.slice(spec + 1, this.i).trim() : null;
    this.i++;
    if (!exprSrc.trim()) this.fail('empty {} in string (write {{ for a literal brace)', exprLine, exprCol);
    return { src: exprSrc, line: exprLine, col: exprCol, spec: specText };
  }

  skipNestedString(j) {
    const src = this.src, n = src.length, q = src[j], q3 = q + q + q;
    if (src.startsWith(q3, j)) {
      const e = src.indexOf(q3, j + 3);
      if (e < 0) this.fail('unterminated string', this.line, this.col(j));
      return e + 3;
    }
    j++;
    while (j < n) {
      const ch = src[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === q) return j + 1;
      if (q === '"' && ch === '{') {
        if (src[j + 1] === '{') { j += 2; continue; }
        j = this.skipInterpBody(j + 1);
        continue;
      }
      j++;
    }
    this.fail('unterminated string', this.line, this.col(j));
  }

  skipInterpBody(j) {
    const src = this.src, n = src.length;
    let depth = 0;
    while (j < n) {
      const ch = src[j];
      if (ch === '"' || ch === "'") { j = this.skipNestedString(j); continue; }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']') depth--;
      else if (ch === '}') { if (depth === 0) return j + 1; depth--; }
      j++;
    }
    this.fail(UNCLOSED_INTERP, this.line, this.col(j));
  }

  countLines(from, to) { for (let k = from; k < to; k++) if (this.src[k] === '\n') this.newline(k); }

  readEscape() {
    const src = this.src, e = src[this.i + 1];
    const line = this.line, col = this.col(this.i);
    this.i += 2;
    const hex = (len) => {
      const h = src.slice(this.i, this.i + len);
      this.i += len;
      const v = parseInt(h, 16);
      if (!/^[0-9a-fA-F]+$/.test(h) || Number.isNaN(v)) this.fail(`invalid escape \\${e}${h}`, line, col);
      return v;
    };
    switch (e) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case '0': return '\0';
      case 'e': return '\x1b';
      case '\\': return '\\';
      case '"': return '"';
      case "'": return "'";
      case '{': return '{';
      case '}': return '}';
      case 'x': return String.fromCharCode(hex(2));
      case 'u': {
        if (src[this.i] === '{') {
          const end = src.indexOf('}', this.i);
          if (end < 0) this.fail('invalid \\u{…} escape', line, col);
          const h = src.slice(this.i + 1, end);
          this.i = end + 1;
          const v = parseInt(h, 16);
          if (!/^[0-9a-fA-F]{1,6}$/.test(h) || v > 0x10ffff) this.fail(`invalid escape \\u{${h}}`, line, col);
          return String.fromCodePoint(v);
        }
        return String.fromCharCode(hex(4));
      }
      case '\n': this.newline(this.i - 1); return '';
      case undefined: this.fail('unterminated string', line, col); break;
      default: return '\\' + e;
    }
    return '';
  }

  pushWord(w, start, line, col) {
    const en = ARABIC.get(w);
    if (en !== undefined) { this.push(KEYWORDS.has(en) ? 'kw' : 'id', en, start, line, col); return; }
    this.push(KEYWORDS.has(w) ? 'kw' : 'id', w, start, line, col);
  }
}

module.exports = { Lexer, KEYWORDS, ARABIC };

};
__mods['./parser'] = function (module, exports, require) {
// fif parser: tokens -> AST
const { FifError } = require('./values');
const { Lexer } = require('./lexer');

const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '~/=']);
const CMP_OPS = new Set(['==', '!=', '<', '<=', '>', '>=']);
const OP_METHODS = new Set(['+', '-', '*', '/', '%', '**', '~/', '==', '<']);
const OPEN = new Set(['(', '[', '{']);
const CLOSE = new Set([')', ']', '}']);
const UPPER = /^\p{Lu}/u;

// the clauses of a test header, in English and Arabic
const TEST_OPTIONS = { runs: 'runs', schedules: 'schedules', seed: 'seed', 'مرات': 'runs', 'ترتيبات': 'schedules', 'بذرة': 'seed' };

class Parser {
  constructor(src, file, line0, col0) {
    this.src = src;
    this.file = file || '<main>';
    this.toks = new Lexer(src, this.file, line0, col0).tokenize();
    this.i = 0;
    this.noArrow = false;   // true while parsing a match guard: `x =>` ends the guard, it is not a lambda
  }

  // run fn with lambda detection re-enabled (inside brackets a guard cannot end)
  nested(fn) {
    const saved = this.noArrow;
    this.noArrow = false;
    try { return fn(); } finally { this.noArrow = saved; }
  }

  // ───────────── token helpers ─────────────
  get tok() { return this.toks[this.i]; }
  peekTok(k = 1) { return this.toks[Math.min(this.i + k, this.toks.length - 1)]; }
  prevTok() { return this.toks[Math.max(0, this.i - 1)]; }
  next() { const t = this.toks[this.i]; if (this.i < this.toks.length - 1) this.i++; return t; }
  is(v, t) { t = t || this.tok; return (t.t === 'op' || t.t === 'kw') && t.v === v; }
  accept(v) { return this.is(v) ? this.next() : null; }
  expect(v, ctx) {
    if (this.is(v)) return this.next();
    return this.fail(`expected '${v}'${ctx ? ' ' + ctx : ''} but found ${this.desc(this.tok)}`);
  }
  expectId(ctx) {
    if (this.tok.t === 'id') return this.next().v;
    return this.fail(`expected ${ctx || 'a name'} but found ${this.desc(this.tok)}`);
  }
  desc(t) {
    if (t.t === 'eof') return 'end of input';
    if (t.t === 'nl') return 'end of line';
    if (t.t === 'str' || t.t === 'istr') return 'a string';
    if (t.t === 'num') return `number ${t.v}`;
    if (t.t === 'id') return `name '${t.v}'`;
    return `'${t.v}'`;
  }
  fail(msg, at) {
    const t = at || this.tok;
    const e = new FifError('SyntaxError', msg);
    e.line = t.line; e.col = t.col; e.file = this.file;
    if (t.t === 'eof') e.incomplete = true;
    throw e;
  }
  skipNL() { while (this.tok.t === 'nl' || this.is(';')) this.i++; }
  node(k, t, props) { props.k = k; props.line = t.line; props.col = t.col; return props; }
  peekPastNL() { let j = this.i; while (this.toks[j].t === 'nl') j++; return j; }

  // ───────────── program & statements ─────────────
  parseProgram() {
    const stmts = [];
    this.skipNL();
    while (this.tok.t !== 'eof') {
      stmts.push(this.parseStatement());
      this.endStatement();
    }
    return { k: 'Program', stmts };
  }

  endStatement() {
    if (this.tok.t === 'nl' || this.is(';')) { this.skipNL(); return; }
    if (this.is('}') || this.tok.t === 'eof') return;
    this.fail(`expected a new line or ';' after the statement but found ${this.desc(this.tok)}`);
  }

  parseStatement() {
    const t = this.tok;
    if (this.is('@')) return this.parseDecorated();
    if (t.t === 'kw') {
      switch (t.v) {
        case 'let': case 'var': return this.parseLet();
        case 'fn':
          if (this.peekTok().t === 'id') return this.parseFnDecl([]);
          break;
        case 'struct': return this.parseStruct();
        case 'enum': return this.parseEnum();
        case 'trait': return this.parseTrait();
        case 'impl': return this.parseImpl();
        case 'import': return this.parseImport();
        case 'defer': return this.parseDefer();
        case 'assert': return this.parseAssert();
      }
    }
    if (t.t === 'id' && t.v === 'test' && this.peekTok().t === 'str') return this.parseTest();
    return this.node('ExprStmt', t, { expr: this.parseExprOrAssign() });
  }

  parseExprOrAssign() {
    const t = this.tok;
    const e = this.parseExpr();
    if (this.tok.t === 'op' && ASSIGN_OPS.has(this.tok.v)) {
      const op = this.next().v;
      this.checkTarget(e, op);
      const value = this.parseExprOrAssign();
      return this.node('Assign', t, { target: e, op, value });
    }
    return e;
  }

  checkTarget(e, op) {
    if (e.k === 'Ident') return;
    if ((e.k === 'Field' || e.k === 'Index') && !e.optional) return;
    if (e.k === 'List' && op === '=') {
      for (const it of e.items) {
        if (it.k === 'Spread' || it.k === 'List') this.fail('only simple names, fields and indexes can be destructured in an assignment', it);
        this.checkTarget(it, op);
      }
      return;
    }
    this.fail('invalid assignment target', e);
  }

  parseLet() {
    const t = this.next();
    const mutable = t.v === 'var';
    let pattern = null, type = null;
    if (this.tok.t === 'id') {
      const nt = this.peekTok();
      if (this.is(':', nt) || this.is('=', nt) || nt.t === 'nl' || nt.t === 'eof' || this.is(';', nt) || this.is('}', nt)) {
        const nameTok = this.next();
        pattern = this.node('PBind', nameTok, { name: nameTok.v, type: null });
        if (this.accept(':')) type = this.parseType();
      }
    }
    if (!pattern) pattern = this.parsePattern();
    let value = null;
    if (this.accept('=')) value = this.parseExpr();
    else if (!mutable) this.fail(`'let' needs a value — write: let ${pattern.name || 'name'} = value`);
    else if (pattern.k !== 'PBind') this.fail('a destructuring var needs a value');
    return this.node('Let', t, { pattern, type, value, mutable });
  }

  parseDecorated() {
    const decorators = [];
    while (this.is('@')) {
      this.next();
      decorators.push(this.parsePostfix(this.parsePrimary()));
      this.skipNL();
    }
    if (!this.is('fn')) this.fail('decorators (@...) can only be placed before a function');
    return this.parseFnDecl(decorators);
  }

  parseFnName() {
    const t = this.tok;
    if (t.t === 'id') return this.next().v;
    if (t.t === 'op' && OP_METHODS.has(t.v)) return this.next().v;
    if (this.is('[') && this.is(']', this.peekTok())) { this.next(); this.next(); return '[]'; }
    return this.fail(`expected a function name but found ${this.desc(t)}`);
  }

  parseFnDecl(decorators) {
    const t = this.expect('fn');
    const name = this.parseFnName();
    const fn = this.parseFnRest(name, t);
    fn.decorators = decorators;
    return fn;
  }

  parseFnRest(name, t) {
    this.expect('(', `after the function name '${name}'`);
    const params = this.parseParams(')');
    let retType = null;
    if (this.accept('->')) retType = this.parseType();
    let body, exprBody = false;
    if (this.accept('=')) { body = this.parseExprOrAssign(); exprBody = true; }
    else body = this.parseBlock();
    return this.node('FnDecl', t, { name, params, retType, body, exprBody, decorators: [] });
  }

  parseParams(close) {
    const params = [];
    let seenDefault = false, seenRest = false;
    while (!this.is(close)) {
      const t = this.tok;
      if (seenRest) this.fail('the ...rest parameter must be the last one');
      if (this.accept('...')) {
        const name = this.expectId('a name for the ...rest parameter');
        params.push({ name, rest: true, pattern: null, type: null, def: null, line: t.line, col: t.col });
        seenRest = true;
      } else {
        let name = null, pattern = null;
        if (this.tok.t === 'id') name = this.next().v;
        else pattern = this.parsePatternPrimary();
        let type = null, def = null;
        if (this.accept(':')) type = this.parseType();
        if (this.accept('=')) { def = this.parseExpr(); seenDefault = true; }
        else if (seenDefault) this.fail(`parameter '${name || '?'}' needs a default value because an earlier parameter has one`, t);
        params.push({ name, pattern, type, def, rest: false, line: t.line, col: t.col });
      }
      if (!this.accept(',')) break;
    }
    this.expect(close, 'to close the parameter list');
    return params;
  }

  parseStruct() {
    const t = this.next();
    const name = this.expectId('a struct name');
    this.expect('{', `to start the body of struct ${name}`);
    this.skipNL();
    const fields = [], methods = [];
    while (!this.is('}')) {
      if (this.tok.t === 'eof') this.fail(`missing '}' at the end of struct ${name}`);
      if (this.is('fn')) methods.push(this.parseMethod());
      else {
        const ft = this.tok;
        const mutable = !!this.accept('var');
        const fname = this.expectId('a field name');
        let type = null, def = null;
        if (this.accept(':')) type = this.parseType();
        if (this.accept('=')) def = this.parseExpr();
        fields.push({ name: fname, mutable, type, def, line: ft.line, col: ft.col });
      }
      if (!this.accept(',') && !this.is('}')) this.endStatement();
      this.skipNL();
    }
    this.expect('}');
    return this.node('Struct', t, { name, fields, methods });
  }

  parseMethod() {
    const t = this.expect('fn');
    const name = this.parseFnName();
    return this.parseFnRest(name, t);
  }

  parseEnum() {
    const t = this.next();
    const name = this.expectId('an enum name');
    this.expect('{', `to start the body of enum ${name}`);
    this.skipNL();
    const variants = [], methods = [];
    while (!this.is('}')) {
      if (this.tok.t === 'eof') this.fail(`missing '}' at the end of enum ${name}`);
      if (this.is('fn')) methods.push(this.parseMethod());
      else {
        const vt = this.tok;
        const vname = this.expectId('a variant name');
        const fields = [], types = [];
        if (this.accept('(')) {
          while (!this.is(')')) {
            fields.push(this.expectId('a field name'));
            types.push(this.accept(':') ? this.parseType() : null);
            if (!this.accept(',')) break;
          }
          this.expect(')');
        }
        variants.push({ name: vname, fields, types, line: vt.line });
      }
      if (!this.accept(',') && !this.is('}')) this.endStatement();
      this.skipNL();
    }
    this.expect('}');
    return this.node('Enum', t, { name, variants, methods });
  }

  parseTrait() {
    const t = this.next();
    const name = this.expectId('a trait name');
    this.expect('{', `to start the body of trait ${name}`);
    this.skipNL();
    const methods = [];
    while (!this.is('}')) {
      if (this.tok.t === 'eof') this.fail(`missing '}' at the end of trait ${name}`);
      const mt = this.expect('fn');
      const mname = this.parseFnName();
      this.expect('(');
      const params = this.parseParams(')');
      let retType = null;
      if (this.accept('->')) retType = this.parseType();
      let body = null, exprBody = false;
      if (this.accept('=')) { body = this.parseExprOrAssign(); exprBody = true; }
      else if (this.is('{')) body = this.parseBlock();
      methods.push(this.node('FnDecl', mt, { name: mname, params, retType, body, exprBody, decorators: [] }));
      if (!this.accept(',') && !this.is('}')) this.endStatement();
      this.skipNL();
    }
    this.expect('}');
    return this.node('Trait', t, { name, methods });
  }

  parseImpl() {
    const t = this.next();
    const first = this.parseTypeRef();
    let trait = null, target = first;
    if (this.accept('for')) { trait = first; target = this.parseTypeRef(); }
    this.expect('{', 'to start the impl body');
    this.skipNL();
    const methods = [];
    while (!this.is('}')) {
      if (this.tok.t === 'eof') this.fail("missing '}' at the end of impl");
      methods.push(this.parseMethod());
      if (!this.accept(',') && !this.is('}')) this.endStatement();
      this.skipNL();
    }
    this.expect('}');
    return this.node('Impl', t, { trait, target, methods });
  }

  parseTypeRef() {
    const t = this.tok;
    return this.node('Ident', t, { name: this.expectId('a type name') });
  }

  parseImport() {
    const t = this.next();
    if (this.tok.t !== 'str') this.fail('expected a file path after import, for example: import "utils.fif" as utils');
    const path = this.next().v;
    let alias;
    if (this.tok.t === 'id' && this.tok.v === 'as') { this.next(); alias = this.expectId('a module name'); }
    else alias = path.split('/').pop().replace(/\.fif$/, '').replace(/[^\p{L}\p{N}_]/gu, '_');
    return this.node('Import', t, { path, alias });
  }

  // test "name" [for x: T, …] [runs N] [schedules N] [seed N] { … }
  parseTest() {
    const t = this.next();
    const name = this.next().v;
    const opts = { params: [], runs: null, schedules: null, seed: null };
    for (;;) {
      if (this.accept('for')) {
        do {
          const p = this.tok;
          const pname = this.expectId('a name for the generated value');
          this.expect(':', `after '${pname}': a generated value needs a type, like ${pname}: Int`);
          opts.params.push({ name: pname, pattern: null, type: this.parseType(), def: null, rest: false, line: p.line, col: p.col });
        } while (this.accept(','));
        continue;
      }
      const opt = this.tok.t === 'id' ? TEST_OPTIONS[this.tok.v] : undefined;
      if (opt && this.peekTok().t === 'num') {
        const w = this.next(), n = this.next().v;
        if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || (opt !== 'seed' && n < 1)) this.fail(`${w.v} needs a whole number${opt === 'seed' ? '' : ' of at least 1'}`, w);
        opts[opt] = n;
        continue;
      }
      break;
    }
    return this.node('Test', t, { name, ...opts, body: this.parseBlock() });
  }

  parseDefer() {
    const t = this.next();
    const body = this.is('{') ? this.parseBlock() : this.parseExprOrAssign();
    return this.node('Defer', t, { body });
  }

  parseAssert() {
    const t = this.next();
    const start = this.tok.pos;
    const expr = this.parseExpr();
    const src = this.src.slice(start, this.prevTok().end);
    const msg = this.accept(',') ? this.parseExpr() : null;
    return this.node('Assert', t, { expr, msg, src });
  }

  // ───────────── types ─────────────
  parseType() {
    const t = this.tok;
    const first = this.parseTypePostfix();
    if (!this.is('|')) return first;
    const items = [first];
    while (this.accept('|')) items.push(this.parseTypePostfix());
    return this.node('TUnion', t, { items });
  }
  parseTypePostfix() {
    let ty = this.parseTypeAtom();
    while (this.is('?')) { const t = this.next(); ty = this.node('TOpt', t, { inner: ty }); }
    return ty;
  }
  parseTypeAtom() {
    const t = this.tok;
    if (this.accept('nil')) return this.node('TName', t, { name: 'Nil', args: [] });
    if (this.accept('(')) { const ty = this.parseType(); this.expect(')'); return ty; }
    if (t.t !== 'id') this.fail(`expected a type but found ${this.desc(t)}`);
    this.next();
    const args = [];
    if (this.is('[')) {
      this.next();
      do args.push(this.parseType()); while (this.accept(','));
      this.expect(']', 'to close the type parameters');
    }
    return this.node('TName', t, { name: t.v, args });
  }

  // ───────────── expressions ─────────────
  parseExpr() { return this.parseCoalesce(); }

  parseCoalesce() {
    let left = this.parseOr();
    while (this.is('??')) {
      const t = this.next();
      left = this.node('Logical', t, { op: '??', left, right: this.parseOr() });
    }
    return left;
  }

  parseOr() {
    let left = this.parseAnd();
    while (this.is('or') || this.is('||')) {
      const t = this.next();
      left = this.node('Logical', t, { op: 'or', left, right: this.parseAnd() });
    }
    return left;
  }

  parseAnd() {
    let left = this.parseNot();
    while (this.is('and') || this.is('&&')) {
      const t = this.next();
      left = this.node('Logical', t, { op: 'and', left, right: this.parseNot() });
    }
    return left;
  }

  parseNot() {
    if (this.is('not')) {
      const t = this.next();
      return this.node('Unary', t, { op: 'not', expr: this.parseNot() });
    }
    return this.parseComparison();
  }

  parseComparison() {
    const t0 = this.tok;
    let left = this.parsePipe();
    const ops = [], operands = [left];
    for (;;) {
      const t = this.tok;
      if (t.t === 'op' && CMP_OPS.has(t.v)) { this.next(); ops.push(t.v); operands.push(this.parsePipe()); continue; }
      if (ops.length) break;
      if (this.is('in')) {
        this.next();
        left = this.node('Binary', t, { op: 'in', left, right: this.parsePipe() });
        operands[0] = left;
        continue;
      }
      if (this.is('not') && this.is('in', this.peekTok())) {
        this.next(); this.next();
        left = this.node('Binary', t, { op: 'not in', left, right: this.parsePipe() });
        operands[0] = left;
        continue;
      }
      if (this.is('is')) {
        this.next();
        const negate = !!this.accept('not');
        left = this.node('Is', t, { expr: left, type: this.parseType(), negate });
        operands[0] = left;
        continue;
      }
      break;
    }
    if (!ops.length) return left;
    if (ops.length === 1) return this.node('Binary', t0, { op: ops[0], left: operands[0], right: operands[1] });
    return this.node('Compare', t0, { ops, operands });
  }

  parsePipe() {
    let left = this.parseRange();
    while (this.is('|>')) {
      const t = this.next();
      const right = this.parseRange();
      if (right.k === 'Call') left = Object.assign({}, right, { args: [left, ...right.args] });
      else left = this.node('Call', t, { callee: right, args: [left], optional: false });
    }
    return left;
  }

  parseRange() {
    const left = this.parseBitOr();
    if (this.is('..') || this.is('..=')) {
      const t = this.next();
      return this.node('Range', t, { start: left, end: this.parseBitOr(), inclusive: t.v === '..=' });
    }
    return left;
  }

  binLeft(ops, sub) {
    let left = sub();
    while (this.tok.t === 'op' && ops.includes(this.tok.v)) {
      const t = this.next();
      left = this.node('Binary', t, { op: t.v, left, right: sub() });
    }
    return left;
  }
  parseBitOr() { return this.binLeft(['|'], () => this.parseBitXor()); }
  parseBitXor() { return this.binLeft(['^'], () => this.parseBitAnd()); }
  parseBitAnd() { return this.binLeft(['&'], () => this.parseShift()); }
  parseShift() { return this.binLeft(['<<', '>>'], () => this.parseAdd()); }
  parseAdd() { return this.binLeft(['+', '-'], () => this.parseMul()); }
  parseMul() { return this.binLeft(['*', '/', '~/', '%'], () => this.parseUnary()); }

  parseUnary() {
    const t = this.tok;
    if (this.is('-')) { this.next(); return this.node('Unary', t, { op: '-', expr: this.parseUnary() }); }
    if (this.is('+')) { this.next(); return this.parseUnary(); }
    if (this.is('!')) { this.next(); return this.node('Unary', t, { op: 'not', expr: this.parseUnary() }); }
    if (this.is('~')) { this.next(); return this.node('Unary', t, { op: '~', expr: this.parseUnary() }); }
    if (this.is('await')) { this.next(); return this.node('Await', t, { expr: this.parseUnary() }); }
    return this.parsePower();
  }

  parsePower() {
    const base = this.parsePostfix(this.parsePrimary());
    if (this.is('**')) {
      const t = this.next();
      return this.node('Binary', t, { op: '**', left: base, right: this.parseUnary() });
    }
    return base;
  }

  parsePostfix(e) {
    for (;;) {
      const t = this.tok;
      if (this.is('(')) { this.next(); e = this.node('Call', t, { callee: e, args: this.nested(() => this.parseArgs()), optional: false }); continue; }
      if (this.is('[')) { this.next(); e = this.nested(() => this.parseIndexRest(e, t, false)); continue; }
      if (this.is('.')) { this.next(); e = this.node('Field', t, { obj: e, name: this.parseMemberName(), optional: false }); continue; }
      if (this.is('?.')) {
        this.next();
        if (this.is('[')) { this.next(); e = this.parseIndexRest(e, t, true); continue; }
        if (this.is('(')) { this.next(); e = this.node('Call', t, { callee: e, args: this.parseArgs(), optional: true }); continue; }
        e = this.node('Field', t, { obj: e, name: this.parseMemberName(), optional: true });
        continue;
      }
      if (this.is('?')) { this.next(); e = this.node('Try', t, { expr: e }); continue; }
      return e;
    }
  }

  parseMemberName() {
    const t = this.tok;
    if (t.t === 'id' || t.t === 'kw') { this.next(); return t.v; }
    return this.fail(`expected a field or method name after '.' but found ${this.desc(t)}`);
  }

  parseArgs() {
    const args = [];
    let seenNamed = false;
    const names = new Set();
    while (!this.is(')')) {
      const t = this.tok;
      if (this.accept('...')) args.push(this.node('Spread', t, { expr: this.parseExpr() }));
      else if (t.t === 'id' && this.is(':', this.peekTok())) {
        this.next(); this.next();
        if (names.has(t.v)) this.fail(`argument '${t.v}' is given twice`, t);
        names.add(t.v);
        args.push(this.node('Named', t, { name: t.v, expr: this.parseExpr() }));
        seenNamed = true;
      } else {
        if (seenNamed) this.fail('a positional argument cannot follow a named argument');
        args.push(this.parseExpr());
      }
      if (!this.accept(',')) break;
    }
    this.expect(')', 'to close the argument list');
    return args;
  }

  parseIndexRest(obj, t, optional) {
    let start = null, end = null, step = null, isSlice = false;
    if (!this.is(':')) start = this.parseExpr();
    if (this.accept(':')) {
      isSlice = true;
      if (!this.is(']') && !this.is(':')) end = this.parseExpr();
      if (this.accept(':') && !this.is(']')) step = this.parseExpr();
    }
    this.expect(']', 'to close the index');
    if (isSlice) return this.node('Slice', t, { obj, start, end, step, optional });
    return this.node('Index', t, { obj, index: start, optional });
  }

  parsePrimary() {
    const t = this.tok;
    switch (t.t) {
      case 'num': this.next(); return this.node('Num', t, { v: t.v, float: !!t.float });
      case 'str': this.next(); return this.node('Str', t, { v: t.v });
      case 'istr': this.next(); return this.parseInterp(t);
      case 'id':
        if (!this.noArrow && this.is('=>', this.peekTok())) return this.parseLambdaSingle();
        this.next();
        return this.node('Ident', t, { name: t.v });
      case 'kw': return this.parseKeywordExpr(t);
      case 'op':
        if (t.v === '(') {
          if (!this.noArrow && this.isLambdaAhead()) return this.parseLambdaParen();
          this.next();
          const e = this.nested(() => this.parseExpr());
          this.expect(')', 'to close the parenthesis');
          return e;
        }
        if (t.v === '[') return this.nested(() => this.parseListLiteral());
        if (t.v === '{') return this.nested(() => this.parseMapLiteral());
        break;
      case 'nl': return this.fail('unexpected end of line — an expression was expected here');
      case 'eof': return this.fail('unexpected end of input — an expression was expected');
    }
    return this.fail(`unexpected ${this.desc(t)}`);
  }

  parseKeywordExpr(t) {
    switch (t.v) {
      case 'true': this.next(); return this.node('Bool', t, { v: true });
      case 'false': this.next(); return this.node('Bool', t, { v: false });
      case 'nil': this.next(); return this.node('Nil', t, {});
      case 'fn': return this.parseFnExpr();
      case 'if': return this.parseIf();
      case 'match': return this.parseMatch();
      case 'while': return this.parseWhile();
      case 'for': return this.parseFor();
      case 'loop': this.next(); return this.node('Loop', t, { body: this.parseBlock() });
      case 'do': this.next(); return this.node('Do', t, { body: this.parseBlock() });
      case 'try': return this.parseTry();
      case 'return': this.next(); return this.node('Return', t, { value: this.canStartExpr() ? this.parseExpr() : null });
      case 'break': this.next(); return this.node('Break', t, { value: this.canStartExpr() ? this.parseExpr() : null });
      case 'continue': this.next(); return this.node('Continue', t, {});
      case 'throw': this.next(); return this.node('Throw', t, { value: this.parseExpr() });
      case 'yield': this.next(); return this.node('Yield', t, { value: this.canStartExpr() ? this.parseExpr() : null });
      case 'spawn': return this.parseSpawn();
      case 'await': this.next(); return this.node('Await', t, { expr: this.parseUnary() });
    }
    return this.fail(`unexpected keyword '${t.v}'`);
  }

  canStartExpr() {
    const t = this.tok;
    if (t.t === 'nl' || t.t === 'eof') return false;
    if (t.t === 'op') return ['(', '[', '{', '-', '!', '~', '+'].includes(t.v);
    if (t.t === 'kw') return !['else', 'catch', 'in', 'and', 'or', 'is'].includes(t.v);
    return true;
  }

  parseInterp(t) {
    const parts = [];
    for (const p of t.v) {
      if (typeof p === 'string') { if (p) parts.push(p); continue; }
      const sub = new Parser(p.src, this.file, p.line, p.col);
      sub.skipNL();
      const expr = sub.parseExpr();
      sub.skipNL();
      if (sub.tok.t !== 'eof') sub.fail(`unexpected ${sub.desc(sub.tok)} inside {…} in a string`);
      parts.push({ expr, spec: p.spec });
    }
    return this.node('Interp', t, { parts });
  }

  // ───────────── lambdas & functions ─────────────
  isLambdaAhead() {
    let depth = 0, j = this.i;
    for (; j < this.toks.length; j++) {
      const tk = this.toks[j];
      if (tk.t === 'eof') return false;
      if (tk.t === 'op') {
        if (OPEN.has(tk.v)) depth++;
        else if (CLOSE.has(tk.v)) { depth--; if (depth === 0) break; }
      }
    }
    const after = this.toks[j + 1];
    return !!after && after.t === 'op' && (after.v === '=>' || after.v === '->');
  }

  parseLambdaSingle() {
    const t = this.next();
    this.expect('=>');
    const params = [{ name: t.v, pattern: null, type: null, def: null, rest: false, line: t.line, col: t.col }];
    return this.finishLambda(params, t, null);
  }

  parseLambdaParen() {
    const t = this.next();
    const params = this.parseParams(')');
    let retType = null;
    if (this.accept('->')) retType = this.parseType();
    this.expect('=>', 'in the lambda');
    return this.finishLambda(params, t, retType);
  }

  finishLambda(params, t, retType) {
    if (this.is('{')) return this.node('Lambda', t, { params, body: this.parseBlock(), exprBody: false, retType, name: null });
    return this.node('Lambda', t, { params, body: this.parseExprOrAssign(), exprBody: true, retType, name: null });
  }

  parseFnExpr() {
    const t = this.next();
    const name = this.tok.t === 'id' ? this.next().v : null;
    this.expect('(', 'after fn');
    const params = this.parseParams(')');
    let retType = null;
    if (this.accept('->')) retType = this.parseType();
    if (this.accept('=')) return this.node('Lambda', t, { params, body: this.parseExprOrAssign(), exprBody: true, retType, name });
    return this.node('Lambda', t, { params, body: this.parseBlock(), exprBody: false, retType, name });
  }

  // ───────────── control flow ─────────────
  parseBlock() {
    const t = this.expect('{', 'to start a block');
    const stmts = [];
    this.skipNL();
    while (!this.is('}')) {
      if (this.tok.t === 'eof') this.fail("unexpected end of input — a '}' is missing");
      stmts.push(this.parseStatement());
      this.endStatement();
    }
    this.next();
    return this.node('Block', t, { stmts });
  }

  parseIf() {
    const t = this.next();
    if (this.accept('let')) {
      const pattern = this.parsePattern();
      this.expect('=', 'in if let');
      const value = this.parseExpr();
      const then = this.parseBlock();
      return this.node('IfLet', t, { pattern, value, then, else: this.parseElse() });
    }
    const cond = this.parseExpr();
    const then = this.parseBlock();
    return this.node('If', t, { cond, then, else: this.parseElse() });
  }

  parseElse() {
    const j = this.peekPastNL();
    if (!this.is('else', this.toks[j])) return null;
    this.i = j;
    this.next();
    this.skipNL();
    if (this.is('if')) return this.parseIf();
    return this.parseBlock();
  }

  parseMatch() {
    const t = this.next();
    const subject = this.parseExpr();
    this.expect('{', 'to start the match arms');
    this.skipNL();
    const arms = [];
    while (!this.is('}')) {
      if (this.tok.t === 'eof') this.fail("unexpected end of input — the match is missing a '}'");
      const at = this.tok;
      const pattern = this.parsePattern();
      let guard = null;
      if (this.accept('if')) {
        this.noArrow = true;
        try { guard = this.parseExpr(); } finally { this.noArrow = false; }
      }
      this.expect('=>', 'after the match pattern');
      const body = this.is('{') ? this.parseBlock() : this.parseExprOrAssign();
      arms.push({ pattern, guard, body, line: at.line });
      if (!this.accept(',') && !this.is('}')) this.endStatement();
      this.skipNL();
    }
    this.next();
    if (!arms.length) this.fail('a match needs at least one arm', t);
    return this.node('Match', t, { subject, arms });
  }

  parseWhile() {
    const t = this.next();
    if (this.accept('let')) {
      const pattern = this.parsePattern();
      this.expect('=', 'in while let');
      const value = this.parseExpr();
      return this.node('WhileLet', t, { pattern, value, body: this.parseBlock() });
    }
    const cond = this.parseExpr();
    return this.node('While', t, { cond, body: this.parseBlock() });
  }

  parseFor() {
    const t = this.next();
    const pattern = this.parseLoopPattern();
    this.expect('in', 'in the for loop (for x in items)');
    const iter = this.parseExpr();
    return this.node('For', t, { pattern, iter, body: this.parseBlock() });
  }

  parseTry() {
    const t = this.next();
    if (this.is('{')) {
      const body = this.parseBlock();
      const j = this.peekPastNL();
      if (this.is('catch', this.toks[j])) {
        this.i = j;
        this.next();
        const param = this.tok.t === 'id' ? this.next().v : null;
        return this.node('TryCatch', t, { body, param, handler: this.parseBlock() });
      }
      return this.node('TryResult', t, { expr: this.node('Do', t, { body }) });
    }
    return this.node('TryResult', t, { expr: this.parseExpr() });
  }

  parseSpawn() {
    const t = this.next();
    if (this.is('{')) return this.node('Spawn', t, { call: null, body: this.parseBlock() });
    return this.node('Spawn', t, { call: this.parseUnary(), body: null });
  }

  // ───────────── collection literals ─────────────
  parseListLiteral() {
    const t = this.next();
    const items = [];
    if (this.accept(']')) return this.node('List', t, { items });
    const first = this.parseListItem();
    if (this.is('for')) {
      const clauses = this.parseCompClauses();
      this.expect(']', 'to close the list comprehension');
      return this.node('ListComp', t, { expr: first, clauses });
    }
    items.push(first);
    while (this.accept(',')) {
      if (this.is(']')) break;
      items.push(this.parseListItem());
    }
    this.expect(']', 'to close the list');
    return this.node('List', t, { items });
  }

  parseListItem() {
    const t = this.tok;
    if (this.accept('...')) return this.node('Spread', t, { expr: this.parseExpr() });
    return this.parseExpr();
  }

  parseCompClauses() {
    const clauses = [];
    for (;;) {
      this.skipNL();
      if (this.accept('for')) {
        const pattern = this.parseLoopPattern();
        this.expect('in', 'in the comprehension');
        clauses.push({ k: 'for', pattern, iter: this.parseExpr() });
      } else if (this.accept('if')) {
        clauses.push({ k: 'if', cond: this.parseExpr() });
      } else break;
    }
    return clauses;
  }

  // {} is an empty map, {k: v} a map, {1, 2} a set; bare names {a, b} stay the map shorthand {a: a, b: b}
  parseMapLiteral() {
    const t = this.next();
    this.skipNL();
    if (this.accept('}')) return this.node('MapLit', t, { entries: [] });
    const first = this.parseBraceEntry();
    this.skipNL();
    if (this.is('for')) {
      if (first.spread) this.fail('a comprehension cannot start with ...');
      const clauses = this.parseCompClauses();
      this.skipNL();
      this.expect('}', 'to close the comprehension');
      if (!first.key) return this.node('SetComp', t, { expr: first.elem || first.value, clauses });
      // in a comprehension a bare name key is the variable, not the string
      const key = first.key.fromIdent ? this.node('Ident', first.key, { name: first.key.v }) : first.key;
      return this.node('MapComp', t, { key, value: first.value, clauses });
    }
    const entries = [first];
    while (this.accept(',') || this.tok.t === 'nl') {
      this.skipNL();
      if (this.is('}')) break;
      entries.push(this.parseBraceEntry());
      this.skipNL();
    }
    this.expect('}', 'to close the {…}');
    if (!entries.some((e) => e.elem)) return this.node('MapLit', t, { entries });
    if (entries.some((e) => e.key && !e.shorthand)) this.fail('cannot mix map entries (key: value) and set values in one {…}', t.line, t.col);
    const items = entries.map((e) => e.elem || (e.shorthand ? e.value : this.node('Spread', t, { expr: e.spread })));
    return this.node('SetLit', t, { items });
  }

  // one entry of {…}: { key, value } for a map, { elem } for a set, { spread } for ...x
  parseBraceEntry() {
    const t = this.tok;
    if (this.accept('...')) return { spread: this.parseExpr() };
    if ((t.t === 'id' || t.t === 'kw') && this.is(':', this.peekTok())) {
      this.next();
      this.next();
      this.skipNL();
      return { key: this.node('Str', t, { v: t.v, fromIdent: t.t === 'id' }), value: this.parseExpr() };
    }
    const e = this.parseExpr();
    if (this.accept(':')) {
      // [expr]: value is a computed key; "text", numbers and (expr) are keys as written
      const key = t.v === '[' && e.k === 'List' && e.items.length === 1 && e.items[0].k !== 'Spread' ? e.items[0] : e;
      this.skipNL();
      return { key, value: this.parseExpr() };
    }
    if (t.t === 'id' && e.k === 'Ident' && this.prevTok() === t && (this.is(',') || this.is('}') || this.tok.t === 'nl')) {
      return { key: this.node('Str', t, { v: t.v }), value: e, shorthand: true };
    }
    return { elem: e };
  }

  // ───────────── patterns ─────────────
  // `for k, v in xs` destructures each item, like `for [k, v] in xs`
  parseLoopPattern() {
    const t = this.tok, start = t.pos;
    const first = this.parsePattern();
    if (!this.is(',')) return first;
    const items = [first];
    while (this.accept(',')) items.push(this.parsePattern());
    const p = this.node('PList', t, { items, rest: null });
    p.src = this.src.slice(start, this.prevTok().end);
    return p;
  }

  parsePattern() {
    const t = this.tok;
    const start = t.pos;
    let p = this.parsePatternPrimary();
    if (this.is('|')) {
      const alts = [p];
      while (this.accept('|')) alts.push(this.parsePatternPrimary());
      p = this.node('POr', t, { alts });
    }
    p.src = this.src.slice(start, this.prevTok().end);
    return p;
  }

  parsePatternPrimary() {
    const t = this.tok;
    if (t.t === 'num' || t.t === 'str' || this.is('-') || this.is('true') || this.is('false') || this.is('nil')) {
      const lo = this.parsePatternLiteral();
      if (this.is('..') || this.is('..=')) {
        const rt = this.next();
        return this.node('PRange', t, { lo, hi: this.parsePatternLiteral(), inclusive: rt.v === '..=' });
      }
      return this.node('PLit', t, { value: lo });
    }
    if (t.t === 'istr') this.fail('a string pattern cannot contain {…}');
    if (this.is('[')) return this.parseListPattern();
    if (this.is('{')) return this.parseMapPattern();
    if (this.is('(')) { this.next(); const p = this.parsePattern(); this.expect(')'); return p; }
    if (t.t === 'id') {
      this.next();
      if (t.v === '_') return this.node('PWild', t, { type: this.accept(':') ? this.parseType() : null });
      if (UPPER.test(t.v) || (this.is('.') && this.peekTok().t === 'id')) {
        const path = [t.v];
        while (this.is('.') && this.peekTok().t === 'id') { this.next(); path.push(this.next().v); }
        if (this.accept('(')) {
          const args = [], named = [];
          while (!this.is(')')) {
            if (this.tok.t === 'id' && this.is(':', this.peekTok())) {
              const n = this.next().v;
              this.next();
              named.push({ name: n, pattern: this.parsePattern() });
            } else {
              if (named.length) this.fail('positional patterns must come before named ones');
              args.push(this.parsePattern());
            }
            if (!this.accept(',')) break;
          }
          this.expect(')', 'to close the pattern');
          return this.node('PCtor', t, { path, args, named });
        }
        return this.node('PValue', t, { path });
      }
      return this.node('PBind', t, { name: t.v, type: this.accept(':') ? this.parseType() : null });
    }
    return this.fail(`invalid pattern: unexpected ${this.desc(t)}`);
  }

  parsePatternLiteral() {
    const t = this.tok;
    if (this.accept('-')) {
      const n = this.tok;
      if (n.t !== 'num') this.fail('expected a number after - in a pattern');
      this.next();
      return -n.v;
    }
    if (t.t === 'num' || t.t === 'str') { this.next(); return t.v; }
    if (this.accept('true')) return true;
    if (this.accept('false')) return false;
    if (this.accept('nil')) return null;
    return this.fail(`expected a literal in the pattern but found ${this.desc(t)}`);
  }

  parseListPattern() {
    const t = this.next();
    const items = [];
    let rest = null;
    while (!this.is(']')) {
      if (this.is('...')) {
        if (rest) this.fail('only one ... is allowed in a list pattern');
        this.next();
        let name = null;
        if (this.tok.t === 'id') { name = this.next().v; if (name === '_') name = null; }
        rest = { index: items.length, name };
      } else items.push(this.parsePattern());
      if (!this.accept(',')) break;
    }
    this.expect(']', 'to close the list pattern');
    return this.node('PList', t, { items, rest });
  }

  parseMapPattern() {
    const t = this.next();
    this.skipNL();
    const entries = [];
    while (!this.is('}')) {
      const kt = this.tok;
      if (kt.t !== 'id' && kt.t !== 'kw' && kt.t !== 'str') this.fail(`expected a key in the map pattern but found ${this.desc(kt)}`);
      this.next();
      let pattern;
      if (this.accept(':')) pattern = this.parsePattern();
      else {
        if (kt.t !== 'id') this.fail('a key without a pattern must be a plain name', kt);
        pattern = this.node('PBind', kt, { name: kt.v, type: null });
      }
      entries.push({ key: kt.v, pattern });
      this.skipNL();
      if (!this.accept(',')) break;
      this.skipNL();
    }
    this.skipNL();
    this.expect('}', 'to close the map pattern');
    return this.node('PMap', t, { entries });
  }
}

module.exports = { Parser };

};
__mods['./compiler'] = function (module, exports, require) {
// fif compiler: AST -> bytecode (FnProto)
const V = require('./values');
const { OP, NARGS, effectOf } = require('./opcodes');

const BIN = {
  '+': 25/*ADD*/, '-': 26/*SUB*/, '*': 27/*MUL*/, '/': 28/*DIV*/, '~/': 29/*IDIV*/, '%': 30/*MOD*/, '**': 31/*POW*/,
  '&': 32/*BAND*/, '|': 33/*BOR*/, '^': 34/*BXOR*/, '<<': 35/*SHL*/, '>>': 36/*SHR*/,
  '==': 40/*EQ*/, '!=': 41/*NE*/, '<': 42/*LT*/, '<=': 43/*LE*/, '>': 44/*GT*/, '>=': 45/*GE*/, 'in': 46/*IN*/, 'not in': 47/*NOT_IN*/,
};
const POSTFIX = new Set(['Call', 'Field', 'Index', 'Slice', 'Try']);

class FnState {
  constructor(enclosing, proto) {
    this.enclosing = enclosing;
    this.proto = proto;
    this.locals = [];
    this.upvalues = [];
    this.scopeDepth = 0;
    this.sp = 1;
    this.loops = [];
    this.tryDepth = 0;
  }
}

class Compiler {
  constructor(vm, module, src, file, opts = {}) {
    this.vm = vm;
    this.module = module;
    this.builtins = vm.builtins;
    this.src = src;
    this.file = file || '<main>';
    this.strict = opts.strict !== false;
    this.fs = null;
    this.line = 1;
  }

  fail(msg, node, kind = 'CompileError') {
    const e = new V.FifError(kind, msg);
    if (node && node.line) { e.line = node.line; e.col = node.col; }
    else { e.line = this.line; }
    e.file = this.file;
    throw e;
  }

  // ───────────── emission ─────────────
  emit(op, a, b, c) {
    const p = this.fs.proto, code = p.code, n = NARGS[op];
    code.push(op); p.lines.push(this.line);
    if (n > 0) { code.push(a); p.lines.push(this.line); }
    if (n > 1) { code.push(b); p.lines.push(this.line); }
    if (n > 2) { code.push(c); p.lines.push(this.line); }
    this.fs.sp += effectOf(op, a, b, c);
    return code.length - n;
  }
  here() { return this.fs.proto.code.length; }
  patch(addr, target) { this.fs.proto.code[addr] = target === undefined ? this.here() : target; }
  constant(v) {
    const p = this.fs.proto;
    const t = typeof v;
    if (v === null || t === 'string' || t === 'number' || t === 'bigint' || t === 'boolean') {
      const key = t + ':' + String(v);
      let i = p.constIndex.get(key);
      if (i === undefined) { i = p.consts.length; p.consts.push(v); p.constIndex.set(key, i); }
      return i;
    }
    p.consts.push(v);
    return p.consts.length - 1;
  }
  emitConst(v) {
    if (v === null) return this.emit(1/*NIL*/);
    if (v === true) return this.emit(2/*TRUE*/);
    if (v === false) return this.emit(3/*FALSE*/);
    return this.emit(0/*CONST*/, this.constant(v));
  }

  // ───────────── scopes & names ─────────────
  isTopLevel() { return !this.fs.enclosing && this.fs.scopeDepth === 0; }
  beginScope() { this.fs.scopeDepth++; }
  endScope(keepTop) {
    const fs = this.fs;
    fs.scopeDepth--;
    let n = 0, lowest = -1;
    while (fs.locals.length && fs.locals[fs.locals.length - 1].depth > fs.scopeDepth) { const l = fs.locals.pop(); if (l.dbg) l.dbg.to = fs.proto.code.length; lowest = l.slot; n++; }
    if (n) {
      const expected = lowest + n + (keepTop ? 1 : 0);
      if (fs.sp !== expected) this.fail(`internal compiler error: stack is ${fs.sp}, expected ${expected}`);
      this.emit(keepTop ? 6/*POP_UNDER*/ : 5/*POPN*/, n);
    }
    return n;
  }
  dropScopeLocals() {
    const fs = this.fs;
    fs.scopeDepth--;
    while (fs.locals.length && fs.locals[fs.locals.length - 1].depth > fs.scopeDepth) { const l = fs.locals.pop(); if (l.dbg) l.dbg.to = fs.proto.code.length; }
  }
  addLocal(name, opts = {}) {
    const fs = this.fs;
    const slot = fs.sp - 1;
    const dbg = { name, slot, from: fs.proto.code.length, to: Infinity }; // where the local is in scope, for time travel
    (fs.proto.debugLocals || (fs.proto.debugLocals = [])).push(dbg);
    fs.locals.push({ name, slot, depth: fs.scopeDepth, mutable: !!opts.mutable, captured: false, type: opts.type || null, dbg });
    return slot;
  }
  findLocal(fs, name) {
    for (let i = fs.locals.length - 1; i >= 0; i--) if (fs.locals[i].name === name) return fs.locals[i];
    return null;
  }
  findUpvalue(fs, name) {
    if (!fs.enclosing) return -1;
    const loc = this.findLocal(fs.enclosing, name);
    if (loc) { loc.captured = true; return this.addUpvalue(fs, true, loc.slot, loc); }
    const up = this.findUpvalue(fs.enclosing, name);
    if (up >= 0) return this.addUpvalue(fs, false, up, fs.enclosing.upvalues[up].info);
    return -1;
  }
  addUpvalue(fs, isLocal, index, info) {
    for (let i = 0; i < fs.upvalues.length; i++) {
      const u = fs.upvalues[i];
      if (u.isLocal === isLocal && u.index === index) return i;
    }
    fs.upvalues.push({ isLocal, index, info });
    (fs.proto.upvalNames || (fs.proto.upvalNames = []))[fs.upvalues.length - 1] = info && info.name;
    return fs.upvalues.length - 1;
  }
  resolve(name, node) {
    const fs = this.fs;
    const loc = this.findLocal(fs, name);
    if (loc) return { kind: 'local', slot: loc.slot, info: loc };
    const up = this.findUpvalue(fs, name);
    if (up >= 0) return { kind: 'upval', index: up, info: fs.upvalues[up].info };
    return this.resolveGlobal(name, node);
  }
  resolveGlobal(name, node) {
    let gi = this.module.names.get(name);
    if (gi !== undefined) return { kind: 'global', index: gi, info: { name, mutable: this.module.mutable[gi], type: this.module.types[gi] } };
    if (this.module !== this.builtins) {
      const bi = this.builtins.names.get(name);
      if (bi !== undefined) return { kind: 'builtin', index: bi, info: { name, mutable: false, type: null, builtin: true } };
    }
    if (!this.strict) {
      gi = this.module.declare(name, true);
      return { kind: 'global', index: gi, info: { name, mutable: true, type: null } };
    }
    return this.fail(`'${name}' is not defined${this.suggest(name)}`, node, 'NameError');
  }
  suggest(name) {
    const cands = new Set();
    for (let fs = this.fs; fs; fs = fs.enclosing) for (const l of fs.locals) if (l.name && !l.name.startsWith('$')) cands.add(l.name);
    for (const k of this.module.names.keys()) cands.add(k);
    for (const k of this.builtins.names.keys()) if (!k.startsWith('__')) cands.add(k);
    const best = V.closestName(name, cands);
    return best ? ` — did you mean '${best}'?` : '';
  }
  emitGet(r) {
    switch (r.kind) {
      case 'local': return this.emit(10/*GET_LOCAL*/, r.slot);
      case 'upval': return this.emit(12/*GET_UPVAL*/, r.index);
      case 'global': return this.emit(14/*GET_GLOBAL*/, r.index);
      default: return this.emit(17/*GET_BUILTIN*/, r.index);
    }
  }
  emitSet(r, node) {
    switch (r.kind) {
      case 'local': return this.emit(11/*SET_LOCAL*/, r.slot);
      case 'upval': return this.emit(13/*SET_UPVAL*/, r.index);
      case 'global': return this.emit(15/*SET_GLOBAL*/, r.index);
      default: return this.fail(`cannot assign to the built-in '${r.info.name}'`, node, 'NameError');
    }
  }
  defineName(name, opts = {}) {
    if (this.isTopLevel()) {
      const gi = this.module.declare(name, !!opts.mutable);
      this.module.types[gi] = opts.type || null;
      this.emit(16/*DEF_GLOBAL*/, gi);
    } else this.addLocal(name, opts);
  }

  // ───────────── program ─────────────
  compileProgram(ast) {
    const proto = new V.FnProto('<main>', 'main');
    proto.module = this.module;
    proto.file = this.file;
    proto.line = 1;
    this.fs = new FnState(null, proto);
    this.fs.locals.push({ name: '', slot: 0, depth: 0, mutable: false, captured: false, type: null });
    for (const s of ast.stmts) this.predeclare(s);
    const stmts = ast.stmts;
    let produced = false;
    for (let i = 0; i < stmts.length; i++) {
      const s = stmts[i];
      if (i === stmts.length - 1 && s.k === 'ExprStmt') { this.line = s.line; this.compileExpr(s.expr); produced = true; }
      else this.compileStmt(s);
    }
    if (!produced) this.emit(1/*NIL*/);
    this.emit(65/*RETURN*/);
    return proto;
  }

  predeclare(s) {
    const m = this.module;
    const def = (n, mutable) => { m.declare(n, mutable); m.defs.add(n); };
    switch (s.k) {
      case 'Let': for (const n of this.patternNames(s.pattern)) def(n, s.mutable); break;
      case 'FnDecl': case 'Struct': case 'Trait': def(s.name, false); break;
      case 'Enum': def(s.name, false); for (const v of s.variants) def(v.name, false); break;
      case 'Import': def(s.alias, false); break;
    }
  }

  patternNames(p) {
    switch (p.k) {
      case 'PBind': return [p.name];
      case 'PList': return [...p.items.flatMap((i) => this.patternNames(i)), ...(p.rest && p.rest.name ? [p.rest.name] : [])];
      case 'PMap': return p.entries.flatMap((e) => this.patternNames(e.pattern));
      case 'PCtor': return [...p.args.flatMap((a) => this.patternNames(a)), ...p.named.flatMap((nm) => this.patternNames(nm.pattern))];
      case 'POr': return this.patternNames(p.alts[0]);
      default: return [];
    }
  }

  // ───────────── statements ─────────────
  compileStmt(s) {
    if (s.line) this.line = s.line;
    switch (s.k) {
      case 'ExprStmt': this.compileExpr(s.expr); this.emit(4/*POP*/); return;
      case 'Let': return this.compileLet(s);
      case 'FnDecl': return this.compileFnDecl(s);
      case 'Test': return this.compileTest(s);
      case 'Assert': return this.compileAssert(s);
      case 'Struct': return this.compileStruct(s);
      case 'Enum': return this.compileEnum(s);
      case 'Trait': return this.compileTrait(s);
      case 'Impl': return this.compileImpl(s);
      case 'Defer': return this.compileDefer(s);
      case 'Import':
        this.emit(105/*IMPORT*/, this.constant(s.path));
        this.defineName(s.alias, {});
        return;
      default: return this.fail(`'${s.k}' is not supported yet`, s);
    }
  }

  // ───────────── types ─────────────
  compileStruct(s) {
    const seen = new Set();
    for (const f of s.fields) {
      if (seen.has(f.name)) this.fail(`duplicate field '${f.name}' in struct ${s.name}`, f);
      seen.add(f.name);
    }
    const desc = { name: s.name, fields: s.fields.map((f) => ({ name: f.name, mutable: f.mutable, type: f.type ? this.typeSpec(f.type) : null })) };
    this.emit(88/*STRUCT*/, this.constant(desc));
    const top = this.isTopLevel();
    const slot = top ? -1 : this.addLocal(s.name, {});
    if (!top) this.emit(10/*GET_LOCAL*/, slot);
    const params = s.fields.map((f) => ({ name: f.name, type: f.type, def: f.def, rest: false, pattern: null, line: f.line, col: f.col }));
    this.compileFunction({ params, body: { k: 'NewInstance', n: s.fields.length, line: s.line }, exprBody: true, line: s.line }, s.name, 'ctor');
    this.emit(89/*SET_CTOR*/);
    for (const m of s.methods) {
      this.compileFunction(m, `${s.name}.${m.name}`, 'method');
      this.emit(90/*METHOD*/, this.constant(m.name));
    }
    if (top) this.emit(16/*DEF_GLOBAL*/, this.module.declare(s.name, false));
    else this.emit(4/*POP*/);
  }

  compileEnum(s) {
    const desc = {
      name: s.name,
      variants: s.variants.map((v) => ({ name: v.name, fields: v.fields, types: v.types.map((t) => (t ? this.typeSpec(t) : null)) })),
    };
    this.emit(92/*ENUM*/, this.constant(desc));
    const method = (m) => { this.compileFunction(m, `${s.name}.${m.name}`, 'method'); this.emit(90/*METHOD*/, this.constant(m.name)); };
    if (this.isTopLevel()) {
      for (const m of s.methods) method(m);
      for (const v of s.variants) {
        this.emit(7/*DUP*/);
        this.emit(20/*GET_FIELD*/, this.constant(v.name));
        this.emit(16/*DEF_GLOBAL*/, this.module.declare(v.name, false));
      }
      this.emit(16/*DEF_GLOBAL*/, this.module.declare(s.name, false));
      return;
    }
    const slot = this.addLocal(s.name, {});
    for (const v of s.variants) {
      this.emit(10/*GET_LOCAL*/, slot);
      this.emit(20/*GET_FIELD*/, this.constant(v.name));
      this.addLocal(v.name, {});
    }
    for (const m of s.methods) { this.emit(10/*GET_LOCAL*/, slot); method(m); this.emit(4/*POP*/); }
  }

  compileTrait(s) {
    const required = s.methods.filter((m) => !m.body).map((m) => m.name);
    this.emit(93/*TRAIT*/, this.constant({ name: s.name, required }));
    const top = this.isTopLevel();
    const slot = top ? -1 : this.addLocal(s.name, {});
    for (const m of s.methods) {
      if (!m.body) continue;
      if (!top) this.emit(10/*GET_LOCAL*/, slot);
      this.compileFunction(m, `${s.name}.${m.name}`, 'method');
      this.emit(90/*METHOD*/, this.constant(m.name));
      if (!top) this.emit(4/*POP*/);
    }
    if (top) this.emit(16/*DEF_GLOBAL*/, this.module.declare(s.name, false));
  }

  compileImpl(s) {
    this.compileExpr(s.target);
    for (const m of s.methods) {
      this.compileFunction(m, `${s.target.name}.${m.name}`, 'method');
      this.emit(90/*METHOD*/, this.constant(m.name));
    }
    if (s.trait) { this.compileExpr(s.trait); this.emit(94/*IMPL_TRAIT*/); }
    this.emit(4/*POP*/);
  }

  compileDefer(s) {
    if (!this.fs.enclosing) this.fail("'defer' can only be used inside a function", s);
    const isBlock = s.body.k === 'Block';
    this.compileFunction({ params: [], body: s.body, exprBody: !isBlock, line: s.line }, '<defer>', 'lambda');
    this.emit(102/*DEFER*/);
  }

  typeSpec(t) {
    switch (t.k) {
      case 'TName': {
        const spec = Object.assign({ k: 'name', name: t.name }, this.typeRef(t.name, t));
        if (t.args && t.args.length) {
          if ((t.name === 'List' || t.name === 'Set') && t.args.length === 1) spec.elem = this.typeSpec(t.args[0]);
          else if (t.name === 'Map' && t.args.length === 2) { spec.key = this.typeSpec(t.args[0]); spec.val = this.typeSpec(t.args[1]); }
          else this.fail('only List[T], Set[T] and Map[K, V] take type parameters', t);
        }
        return spec;
      }
      case 'TOpt': return { k: 'opt', inner: this.typeSpec(t.inner) };
      case 'TUnion': return { k: 'union', items: t.items.map((x) => this.typeSpec(x)) };
    }
    return this.fail('invalid type', t);
  }

  typeRef(name, node) {
    let gi = this.module.names.get(name);
    if (gi !== undefined) return { mod: this.module, idx: gi };
    gi = this.builtins.names.get(name);
    if (gi !== undefined) return { mod: this.builtins, idx: gi };
    if (!this.strict) return { mod: this.module, idx: this.module.declare(name, false) };
    return this.fail(`unknown type '${name}'${this.suggest(name)}`, node, 'NameError');
  }

  compileTypeValue(t) {
    if (t.k === 'TName' && !(t.args && t.args.length)) return this.emitGet(this.resolve(t.name, t));
    return this.emit(0/*CONST*/, this.constant(this.typeSpec(t)));
  }

  // a parameter (or self) is in scope for the whole function, for time travel
  paramDebug(fs, name, slot) {
    const dbg = { name, slot, from: 0, to: Infinity };
    (fs.proto.debugLocals || (fs.proto.debugLocals = [])).push(dbg);
    return dbg;
  }

  hoist(stmts) {
    if (this.isTopLevel()) return;
    for (const s of stmts) {
      if (s.k !== 'FnDecl') continue;
      this.emit(1/*NIL*/);
      s._slot = this.addLocal(s.name, {});
      this.fs.locals[this.fs.locals.length - 1].dbg.hidden = true;
      s._fs = this.fs;
      s._depth = this.fs.scopeDepth;
    }
  }

  compileLet(s) {
    const p = s.pattern;
    if (p.k === 'PBind' && !p.type) {
      const ts = s.type ? this.typeSpec(s.type) : null;
      if (s.value) this.compileExpr(s.value, false, p.name); else this.emit(1/*NIL*/);
      if (ts && s.value) this.emit(18/*CHECK_TYPE*/, this.constant(ts), this.constant(`variable '${p.name}'`));
      this.defineName(p.name, { mutable: s.mutable, type: ts });
      return;
    }
    if (p.k === 'PWild' && !p.type) { this.compileExpr(s.value); this.emit(4/*POP*/); return; }
    this.compileExpr(s.value);
    this.destructure(p, s.mutable);
  }

  destructure(p, mutable) {
    const top = this.isTopLevel();
    const alts = this.expandOr(p);
    if (alts.length > 1) this.fail("'|' patterns are not allowed when destructuring", p);
    p = alts[0];
    const tmp = this.addLocal('$d', {});
    const path = { slot: tmp, steps: [] };
    const fail = [];
    this.compileTests(p, path, fail);
    if (fail.length) {
      const ok = this.emit(49/*JUMP*/, 0);
      for (const j of fail) this.patch(j);
      this.emit(10/*GET_LOCAL*/, tmp);
      this.emit(87/*MATCH_FAIL*/, this.constant(p.src || 'the pattern'));
      this.patch(ok);
    }
    const binds = this.collectBinds(p, path);
    this.checkDupBinds(binds, p);
    for (const b of binds) {
      this.emitPath(b.path);
      if (top) this.emit(16/*DEF_GLOBAL*/, this.module.declare(b.name, mutable));
      else this.addLocal(b.name, { mutable });
    }
    if (top) { const l = this.fs.locals.pop(); if (l.dbg) l.dbg.to = this.fs.proto.code.length; this.emit(4/*POP*/); }
  }

  compileFnDecl(s) {
    const top = this.isTopLevel();
    const decos = s.decorators || [];
    for (const d of decos) this.compileExpr(d);
    this.compileFunction(s, s.name, 'fn');
    for (let i = 0; i < decos.length; i++) this.emit(58/*CALL*/, 1);
    if (top) this.emit(16/*DEF_GLOBAL*/, this.module.declare(s.name, false));
    else if (s._fs === this.fs && s._depth === this.fs.scopeDepth) { this.emit(11/*SET_LOCAL*/, s._slot); this.emit(4/*POP*/); }
    else this.addLocal(s.name, {});
  }

  compileTest(s) {
    const params = s.params || [];
    this.compileFunction({ params, body: s.body, exprBody: false, line: s.line }, `test "${s.name}"`, 'lambda');
    const info = { name: s.name, params: params.map((p) => ({ name: p.name, type: this.typeSpec(p.type) })), runs: s.runs, schedules: s.schedules, seed: s.seed };
    this.emit(104/*TEST_REGISTER*/, this.constant(info));
  }

  compileAssert(s) {
    const e = s.expr, srcK = this.constant(s.src);
    const sp0 = this.fs.sp;
    if (e.k === 'Binary' && ['==', '!=', '<', '<=', '>', '>=', 'in', 'not in'].includes(e.op)) {
      this.compileExpr(e.left);
      this.compileExpr(e.right);
      this.emit(8/*DUP2*/);
      this.emit(BIN[e.op]);
      const ok = this.emit(51/*JUMP_IF_TRUE*/, 0);
      if (s.msg) this.compileExpr(s.msg); else this.emit(1/*NIL*/);
      this.emit(103/*ASSERT_FAIL*/, srcK, 2);
      this.patch(ok);
      this.fs.sp = sp0 + 2;
      this.emit(5/*POPN*/, 2);
      return;
    }
    this.compileExpr(e);
    const ok = this.emit(51/*JUMP_IF_TRUE*/, 0);
    if (s.msg) this.compileExpr(s.msg); else this.emit(1/*NIL*/);
    this.emit(103/*ASSERT_FAIL*/, srcK, 0);
    this.patch(ok);
    this.fs.sp = sp0;
  }

  // ───────────── functions ─────────────
  compileFunction(node, name, kind) {
    const proto = new V.FnProto(name || '<lambda>', kind);
    proto.module = this.module;
    proto.file = this.file;
    proto.line = node.line || this.line;
    const fs = new FnState(this.fs, proto);
    this.fs = fs;
    const params = node.params;
    let first = 0;
    if (kind === 'method' && params.length && params[0].name === 'self' && !params[0].rest) {
      proto.hasSelf = true;
      first = 1;
      fs.locals.push({ name: 'self', slot: 0, depth: 0, mutable: false, captured: false, type: null, dbg: this.paramDebug(fs, 'self', 0) });
    } else fs.locals.push({ name: '', slot: 0, depth: 0, mutable: false, captured: false, type: null });
    const seen = new Set();
    let slot = 1;
    for (let i = first; i < params.length; i++) {
      const prm = params[i];
      if (prm.name && prm.name !== '_') {
        if (seen.has(prm.name)) this.fail(`duplicate parameter '${prm.name}'`, prm);
        seen.add(prm.name);
      }
      if (prm.rest) proto.hasRest = true;
      else {
        proto.paramNames.push(prm.name);
        if (prm.name) proto.paramIndex.set(prm.name, proto.nparams);
        proto.paramHasDefault.push(!!prm.def);
        proto.nparams++;
      }
      const pname = prm.name || `$p${i}`;
      fs.locals.push({ name: pname, slot, depth: 0, mutable: false, captured: false, type: null, dbg: this.paramDebug(fs, pname, slot) });
      slot++;
    }
    fs.sp = slot;
    // default values (evaluated on every call)
    for (let i = first, s = 1; i < params.length; i++, s++) {
      const prm = params[i];
      if (!prm.def) continue;
      const j = this.emit(56/*JUMP_IF_DEFINED*/, s, 0);
      this.line = prm.line || this.line;
      this.compileExpr(prm.def);
      this.emit(11/*SET_LOCAL*/, s);
      this.emit(4/*POP*/);
      this.patch(j + 1);
    }
    // run-time checked type annotations
    for (let i = first, s = 1; i < params.length; i++, s++) {
      const prm = params[i];
      if (!prm.type || prm.rest) continue;
      const ts = this.typeSpec(prm.type);
      this.emit(19/*CHECK_LOCAL*/, s, this.constant(ts), this.constant(`argument '${prm.name || '?'}' of ${name}()`));
    }
    if (node.retType) proto.retType = this.typeSpec(node.retType);
    // destructuring parameters
    for (let i = first, s = 1; i < params.length; i++, s++) {
      const prm = params[i];
      if (!prm.pattern) continue;
      const path = { slot: s, steps: [] };
      const fail = [];
      this.compileTests(prm.pattern, path, fail);
      if (fail.length) {
        const ok = this.emit(49/*JUMP*/, 0);
        for (const j of fail) this.patch(j);
        this.emit(10/*GET_LOCAL*/, s);
        this.emit(87/*MATCH_FAIL*/, this.constant(prm.pattern.src || 'the parameter pattern'));
        this.patch(ok);
      }
      const binds = this.collectBinds(prm.pattern, path);
      this.checkDupBinds(binds, prm.pattern);
      for (const b of binds) { this.emitPath(b.path); this.addLocal(b.name, {}); }
    }
    this.line = node.line || this.line;
    if (node.exprBody) this.compileExpr(node.body, true);
    else this.compileFnBody(node.body);
    this.emit(65/*RETURN*/);
    this.fs = fs.enclosing;
    const ups = [];
    for (const u of fs.upvalues) ups.push(u.isLocal ? 1 : 0, u.index);
    proto.upvals = ups;
    this.emit(64/*CLOSURE*/, this.constant(proto));
    return proto;
  }

  compileFnBody(block) {
    this.beginScope();
    this.hoist(block.stmts);
    const st = block.stmts;
    let produced = false;
    for (let i = 0; i < st.length; i++) {
      const s = st[i];
      if (i === st.length - 1 && s.k === 'ExprStmt') { this.line = s.line; this.compileExpr(s.expr, true); produced = true; }
      else this.compileStmt(s);
    }
    if (!produced) this.emit(1/*NIL*/);
    this.dropScopeLocals();
  }

  canTail() { return !!this.fs.enclosing && this.fs.tryDepth === 0 && !this.fs.proto.retType; }

  // ───────────── expressions ─────────────
  compileExpr(n, tail = false, hint = null) {
    if (n.line) this.line = n.line;
    switch (n.k) {
      case 'Num': return this.emitConst(n.float ? V.mkFloat(n.v) : n.v);
      case 'Str': return this.emitConst(n.v);
      case 'Bool': return this.emit(n.v ? 2/*TRUE*/ : 3/*FALSE*/);
      case 'Nil': return this.emit(1/*NIL*/);
      case 'Interp': return this.compileInterp(n);
      case 'Ident': return this.emitGet(this.resolve(n.name, n));
      case 'List': return this.compileList(n);
      case 'MapLit': return this.compileMap(n);
      case 'ListComp': return this.compileListComp(n);
      case 'MapComp': return this.compileMapComp(n);
      case 'SetLit': case 'SetComp': {
        // a set is built as a list and handed to the builtin set()
        this.emit(17/*GET_BUILTIN*/, this.builtins.names.get('set'));
        if (n.k === 'SetLit') this.compileList(n); else this.compileListComp(n);
        return this.emit(58/*CALL*/, 1);
      }
      case 'Unary': return this.compileUnary(n);
      case 'Binary': this.compileExpr(n.left); this.compileExpr(n.right); return this.emit(BIN[n.op]);
      case 'Logical': return this.compileLogical(n);
      case 'Compare': return this.compileCompare(n);
      case 'Range': this.compileExpr(n.start); this.compileExpr(n.end); return this.emit(74/*BUILD_RANGE*/, n.inclusive ? 1 : 0);
      case 'Call': case 'Field': case 'Index': case 'Slice': case 'Try': return this.compileChain(n, tail);
      case 'Lambda': return this.compileFunction(n, n.name || hint || '<lambda>', 'lambda');
      case 'If': return this.compileIf(n, tail);
      case 'IfLet': return this.compileIfLet(n, tail);
      case 'Match': return this.compileMatch(n, tail);
      case 'Block': return this.compileBlock(n, tail);
      case 'Do': return this.compileBlock(n.body, tail);
      case 'Loop': return this.compileLoop(n);
      case 'While': return this.compileWhile(n);
      case 'WhileLet': return this.compileWhileLet(n);
      case 'For': return this.compileFor(n);
      case 'Break': return this.compileBreak(n);
      case 'Continue': return this.compileContinue(n);
      case 'Return': return this.compileReturn(n);
      case 'Assign': return this.compileAssign(n);
      case 'Is':
        this.compileExpr(n.expr);
        this.compileTypeValue(n.type);
        this.emit(48/*IS*/);
        if (n.negate) this.emit(38/*NOT*/);
        return;
      case 'Throw': {
        const sp0 = this.fs.sp;
        this.compileExpr(n.value);
        this.emit(95/*THROW*/);
        this.fs.sp = sp0 + 1;
        return;
      }
      case 'TryCatch': return this.compileTryCatch(n, tail);
      case 'TryResult': return this.compileTryResult(n);
      case 'Spawn': return this.compileSpawn(n);
      case 'Await': this.compileExpr(n.expr); return this.emit(100/*AWAIT*/);
      case 'Yield':
        if (!this.fs.enclosing) this.fail("'yield' can only be used inside a function", n);
        this.fs.proto.isGenerator = true;
        if (n.value) this.compileExpr(n.value); else this.emit(1/*NIL*/);
        return this.emit(101/*YIELD*/);
      case 'NewInstance':
        for (let i = 1; i <= n.n; i++) this.emit(10/*GET_LOCAL*/, i);
        return this.emit(91/*NEW_INSTANCE*/, n.n);
      default: return this.fail(`'${n.k}' is not supported yet`, n);
    }
  }

  compileTryCatch(n, tail) {
    const h = this.emit(96/*PUSH_HANDLER*/, 0);
    const sp0 = this.fs.sp;
    this.fs.tryDepth++;
    this.compileBlock(n.body, false);
    this.fs.tryDepth--;
    this.emit(97/*POP_HANDLER*/);
    const je = this.emit(49/*JUMP*/, 0);
    this.patch(h);
    this.fs.sp = sp0 + 1;
    this.beginScope();
    this.addLocal(n.param && n.param !== '_' ? n.param : '$err', {});
    this.compileBlock(n.handler, tail);
    this.endScope(true);
    this.patch(je);
  }

  // try expr  ==>  Ok(expr), or Err(error) if it throws
  compileTryResult(n) {
    const ok = this.resolve('Ok', n), err = this.resolve('Err', n);
    const h = this.emit(96/*PUSH_HANDLER*/, 0);
    const sp0 = this.fs.sp;
    this.emitGet(ok);
    this.fs.tryDepth++;
    this.compileExpr(n.expr);
    this.fs.tryDepth--;
    this.emit(58/*CALL*/, 1);
    this.emit(97/*POP_HANDLER*/);
    const je = this.emit(49/*JUMP*/, 0);
    this.patch(h);
    this.fs.sp = sp0 + 1;
    this.emitGet(err);
    this.emit(9/*SWAP*/);
    this.emit(58/*CALL*/, 1);
    this.patch(je);
  }

  compileSpawn(n) {
    if (n.body) {
      this.compileFunction({ params: [], body: n.body, exprBody: false, line: n.line }, '<spawn>', 'lambda');
      this.emit(99/*SPAWN*/, 0);
      return;
    }
    const c = n.call;
    if (c.k === 'Call' && !c.optional && !c.args.some((a) => a.k === 'Spread' || a.k === 'Named')) {
      this.compileExpr(c.callee);
      for (const a of c.args) this.compileExpr(a);
      this.emit(99/*SPAWN*/, c.args.length);
      return;
    }
    this.compileExpr(c);
    this.emit(99/*SPAWN*/, 0);
  }

  compileInterp(n) {
    let count = 0;
    for (const p of n.parts) {
      if (typeof p === 'string') this.emitConst(p);
      else {
        this.compileExpr(p.expr);
        if (p.spec) this.emit(76/*FORMAT*/, this.constant(p.spec));
      }
      count++;
    }
    if (count === 1 && typeof n.parts[0] === 'string') return;
    this.emit(75/*BUILD_STRING*/, count);
  }

  compileList(n) {
    if (!n.items.some((i) => i.k === 'Spread')) {
      for (const it of n.items) this.compileExpr(it);
      this.emit(66/*BUILD_LIST*/, n.items.length);
      return;
    }
    this.emit(66/*BUILD_LIST*/, 0);
    for (const it of n.items) {
      if (it.k === 'Spread') { this.compileExpr(it.expr); this.emit(68/*LIST_EXTEND*/); }
      else { this.compileExpr(it); this.emit(67/*LIST_APPEND*/); }
    }
  }

  compileMap(n) {
    if (!n.entries.some((e) => e.spread)) {
      for (const e of n.entries) { this.compileExpr(e.key); this.compileExpr(e.value, false, e.key.k === 'Str' ? e.key.v : null); }
      this.emit(70/*BUILD_MAP*/, n.entries.length);
      return;
    }
    this.emit(70/*BUILD_MAP*/, 0);
    for (const e of n.entries) {
      if (e.spread) { this.compileExpr(e.spread); this.emit(72/*MAP_MERGE*/); }
      else { this.compileExpr(e.key); this.compileExpr(e.value); this.emit(71/*MAP_INSERT*/); }
    }
  }

  compileListComp(n) {
    this.emit(66/*BUILD_LIST*/, 0);
    this.beginScope();
    const acc = this.addLocal('$acc');
    this.compileClauses(n.clauses, 0, () => { this.compileExpr(n.expr); this.emit(69/*APPEND_LOCAL*/, acc); });
    this.dropScopeLocals();
  }

  compileMapComp(n) {
    this.emit(70/*BUILD_MAP*/, 0);
    this.beginScope();
    const acc = this.addLocal('$acc');
    this.compileClauses(n.clauses, 0, () => { this.compileExpr(n.key); this.compileExpr(n.value); this.emit(73/*MAP_SET_LOCAL*/, acc); });
    this.dropScopeLocals();
  }

  compileClauses(clauses, i, body) {
    if (i === clauses.length) { body(); return; }
    const c = clauses[i];
    if (c.k === 'if') {
      this.compileExpr(c.cond);
      const j = this.emit(50/*JUMP_IF_FALSE*/, 0);
      this.compileClauses(clauses, i + 1, body);
      this.patch(j);
      return;
    }
    this.compileExpr(c.iter);
    this.emit(77/*ITER_INIT*/);
    this.beginScope();
    this.addLocal('$it');
    const start = this.here();
    const exit = this.emit(78/*ITER_NEXT*/, 0);
    this.beginScope();
    this.bindLoopVar(c.pattern);
    this.compileClauses(clauses, i + 1, body);
    this.endScope(false);
    this.emit(57/*LOOP*/, start);
    this.patch(exit);
    this.endScope(false);
  }

  compileUnary(n) {
    if (n.op === '-' && n.expr.k === 'Num') return this.emitConst(n.expr.float ? V.mkFloat(-n.expr.v) : -n.expr.v);
    this.compileExpr(n.expr);
    return this.emit(n.op === '-' ? 37/*NEG*/ : n.op === 'not' ? 38/*NOT*/ : 39/*BNOT*/);
  }

  compileLogical(n) {
    this.compileExpr(n.left);
    const op = n.op === 'and' ? 52/*JUMP_IF_FALSE_KEEP*/ : n.op === 'or' ? 53/*JUMP_IF_TRUE_KEEP*/ : 55/*JUMP_IF_NOT_NIL_KEEP*/;
    const j = this.emit(op, 0);
    this.compileExpr(n.right);
    this.patch(j);
  }

  // a < b < c  ==>  b and c are evaluated once, left to right, with short-circuit
  compileCompare(n) {
    const middles = n.operands.length - 2;
    this.beginScope();
    const temps = [];
    for (let i = 0; i < middles; i++) { this.emit(1/*NIL*/); temps.push(this.addLocal('$c')); }
    const base = this.fs.sp;
    const jumps = [];
    this.compileExpr(n.operands[0]);
    for (let i = 0; i < n.ops.length; i++) {
      if (i > 0) this.emit(10/*GET_LOCAL*/, temps[i - 1]);
      this.compileExpr(n.operands[i + 1]);
      if (i < middles) this.emit(11/*SET_LOCAL*/, temps[i]);
      this.emit(BIN[n.ops[i]]);
      if (i < n.ops.length - 1) jumps.push(this.emit(52/*JUMP_IF_FALSE_KEEP*/, 0));
    }
    for (const j of jumps) this.patch(j);
    this.fs.sp = base + 1;
    this.endScope(true);
  }

  compileIf(n, tail) {
    this.compileExpr(n.cond);
    const jf = this.emit(50/*JUMP_IF_FALSE*/, 0);
    const sp0 = this.fs.sp;
    this.compileBlock(n.then, tail);
    const je = this.emit(49/*JUMP*/, 0);
    this.patch(jf);
    this.fs.sp = sp0;
    if (n.else) this.compileElse(n.else, tail); else this.emit(1/*NIL*/);
    this.patch(je);
  }

  compileElse(e, tail) {
    if (e.k === 'Block') this.compileBlock(e, tail); else this.compileExpr(e, tail);
  }

  compileIfLet(n, tail) {
    const alts = this.expandOr(n.pattern);
    if (alts.length > 1) this.fail("'|' patterns are not allowed in 'if let'", n.pattern);
    this.compileExpr(n.value);
    this.beginScope();
    const subj = this.addLocal('$v');
    const base = this.fs.sp;
    const path = { slot: subj, steps: [] };
    const fail = [];
    this.compileTests(alts[0], path, fail);
    this.beginScope();
    const binds = this.collectBinds(alts[0], path);
    this.checkDupBinds(binds, alts[0]);
    for (const b of binds) { this.emitPath(b.path); this.addLocal(b.name, {}); }
    this.compileBlock(n.then, tail);
    this.endScope(true);
    const je = this.emit(49/*JUMP*/, 0);
    for (const j of fail) this.patch(j);
    this.fs.sp = base;
    if (n.else) this.compileElse(n.else, tail); else this.emit(1/*NIL*/);
    this.patch(je);
    this.endScope(true);
  }

  compileBlock(block, tail) {
    this.beginScope();
    this.hoist(block.stmts);
    const st = block.stmts;
    let produced = false;
    for (let i = 0; i < st.length; i++) {
      const s = st[i];
      if (i === st.length - 1 && s.k === 'ExprStmt') { this.line = s.line; this.compileExpr(s.expr, tail); produced = true; }
      else this.compileStmt(s);
    }
    if (!produced) this.emit(1/*NIL*/);
    this.endScope(true);
  }

  compileBlockVoid(block) {
    this.beginScope();
    this.hoist(block.stmts);
    for (const s of block.stmts) this.compileStmt(s);
    this.endScope(false);
  }

  compileBody(body, tail) {
    if (body.k === 'Block') this.compileBlock(body, tail); else this.compileExpr(body, tail);
  }

  // ───────────── loops ─────────────
  pushLoop(kind, start) {
    const loop = { kind, sp: this.fs.sp, breaks: [], start, tryDepth: this.fs.tryDepth };
    this.fs.loops.push(loop);
    return loop;
  }

  compileLoop(n) {
    const start = this.here();
    const loop = this.pushLoop('loop', start);
    this.compileBlockVoid(n.body);
    this.line = n.line;
    this.emit(57/*LOOP*/, start);
    this.fs.loops.pop();
    for (const b of loop.breaks) this.patch(b);
    this.fs.sp = loop.sp + 1;
  }

  compileWhile(n) {
    const start = this.here();
    const sp0 = this.fs.sp;
    this.compileExpr(n.cond);
    const exit = this.emit(50/*JUMP_IF_FALSE*/, 0);
    const loop = this.pushLoop('while', start);
    this.compileBlockVoid(n.body);
    this.line = n.line;
    this.emit(57/*LOOP*/, start);
    this.fs.loops.pop();
    this.patch(exit);
    for (const b of loop.breaks) this.patch(b);
    this.fs.sp = sp0;
    this.emit(1/*NIL*/);
  }

  compileWhileLet(n) {
    const alts = this.expandOr(n.pattern);
    if (alts.length > 1) this.fail("'|' patterns are not allowed in 'while let'", n.pattern);
    const start = this.here();
    const sp0 = this.fs.sp;
    this.compileExpr(n.value);
    this.beginScope();
    const subj = this.addLocal('$w');
    const path = { slot: subj, steps: [] };
    const fail = [];
    this.compileTests(alts[0], path, fail);
    this.beginScope();
    const binds = this.collectBinds(alts[0], path);
    this.checkDupBinds(binds, alts[0]);
    for (const b of binds) { this.emitPath(b.path); this.addLocal(b.name, {}); }
    const loop = { kind: 'while', sp: sp0, breaks: [], start, tryDepth: this.fs.tryDepth };
    this.fs.loops.push(loop);
    this.compileBlockVoid(n.body);
    this.fs.loops.pop();
    this.line = n.line;
    this.endScope(false);
    this.endScope(false);
    this.emit(57/*LOOP*/, start);
    for (const j of fail) this.patch(j);
    this.fs.sp = sp0 + 1;
    this.emit(4/*POP*/);
    for (const b of loop.breaks) this.patch(b);
    this.fs.sp = sp0;
    this.emit(1/*NIL*/);
  }

  compileFor(n) {
    const sp0 = this.fs.sp;
    this.compileExpr(n.iter);
    this.emit(77/*ITER_INIT*/);
    this.beginScope();
    this.addLocal('$it');
    const start = this.here();
    const loop = this.pushLoop('for', start);
    const exit = this.emit(78/*ITER_NEXT*/, 0);
    this.beginScope();
    this.bindLoopVar(n.pattern);
    this.compileBlockVoid(n.body);
    this.line = n.line;
    this.endScope(false);
    this.emit(57/*LOOP*/, start);
    this.fs.loops.pop();
    this.patch(exit);
    for (const b of loop.breaks) this.patch(b);
    this.fs.sp = sp0 + 1;
    this.endScope(false);
    this.emit(1/*NIL*/);
  }

  bindLoopVar(p) {
    if (p.k === 'PBind' && !p.type) { this.addLocal(p.name, {}); return; }
    if (p.k === 'PWild' && !p.type) { this.addLocal('$_'); return; }
    const alts = this.expandOr(p);
    if (alts.length > 1) this.fail("'|' patterns are not allowed in a for loop", p);
    p = alts[0];
    const tmp = this.addLocal('$item');
    const path = { slot: tmp, steps: [] };
    const fail = [];
    this.compileTests(p, path, fail);
    if (fail.length) {
      const ok = this.emit(49/*JUMP*/, 0);
      for (const j of fail) this.patch(j);
      this.emit(10/*GET_LOCAL*/, tmp);
      this.emit(87/*MATCH_FAIL*/, this.constant(p.src || 'the loop pattern'));
      this.patch(ok);
    }
    const binds = this.collectBinds(p, path);
    this.checkDupBinds(binds, p);
    for (const b of binds) { this.emitPath(b.path); this.addLocal(b.name, {}); }
  }

  compileBreak(n) {
    const loop = this.fs.loops[this.fs.loops.length - 1];
    if (!loop) this.fail("'break' outside of a loop", n);
    const sp0 = this.fs.sp;
    for (let i = this.fs.tryDepth; i > loop.tryDepth; i--) this.emit(97/*POP_HANDLER*/);
    if (loop.kind === 'loop') {
      if (n.value) this.compileExpr(n.value); else this.emit(1/*NIL*/);
      const extra = this.fs.sp - 1 - loop.sp;
      if (extra > 0) this.emit(6/*POP_UNDER*/, extra);
    } else {
      if (n.value) this.fail("'break' with a value is only allowed inside 'loop { }'", n);
      const extra = this.fs.sp - loop.sp;
      if (extra > 0) this.emit(5/*POPN*/, extra);
    }
    loop.breaks.push(this.emit(49/*JUMP*/, 0));
    this.fs.sp = sp0 + 1;
  }

  compileContinue(n) {
    const loop = this.fs.loops[this.fs.loops.length - 1];
    if (!loop) this.fail("'continue' outside of a loop", n);
    const sp0 = this.fs.sp;
    for (let i = this.fs.tryDepth; i > loop.tryDepth; i--) this.emit(97/*POP_HANDLER*/);
    const extra = this.fs.sp - loop.sp;
    if (extra > 0) this.emit(5/*POPN*/, extra);
    this.emit(57/*LOOP*/, loop.start);
    this.fs.sp = sp0 + 1;
  }

  compileReturn(n) {
    const sp0 = this.fs.sp;
    if (n.value) this.compileExpr(n.value, true); else this.emit(1/*NIL*/);
    this.emit(65/*RETURN*/);
    this.fs.sp = sp0 + 1;
  }

  // ───────────── match & patterns ─────────────
  compileMatch(n, tail) {
    this.compileExpr(n.subject);
    this.beginScope();
    const subj = this.addLocal('$m');
    const base = this.fs.sp;
    const ends = [];
    for (const arm of n.arms) {
      for (const pat of this.expandOr(arm.pattern)) {
        this.line = arm.line;
        const path = { slot: subj, steps: [] };
        const fail = [];
        this.compileTests(pat, path, fail);
        this.beginScope();
        const binds = this.collectBinds(pat, path);
        this.checkDupBinds(binds, pat);
        for (const b of binds) { this.emitPath(b.path); this.addLocal(b.name, {}); }
        let guard = -1;
        if (arm.guard) { this.compileExpr(arm.guard); guard = this.emit(50/*JUMP_IF_FALSE*/, 0); }
        this.compileBody(arm.body, tail);
        this.endScope(true);
        ends.push(this.emit(49/*JUMP*/, 0));
        if (guard >= 0) {
          this.patch(guard);
          this.fs.sp = base + binds.length;
          if (binds.length) this.emit(5/*POPN*/, binds.length);
        }
        for (const j of fail) this.patch(j);
        this.fs.sp = base;
      }
    }
    this.emit(10/*GET_LOCAL*/, subj);
    this.emit(87/*MATCH_FAIL*/, this.constant(null));
    for (const j of ends) this.patch(j);
    this.fs.sp = base + 1;
    this.endScope(true);
  }

  sub(path, op, a, b) { return { slot: path.slot, steps: path.steps.concat([[op, a, b]]) }; }
  emitPath(path) {
    this.emit(10/*GET_LOCAL*/, path.slot);
    for (const [op, a, b] of path.steps) this.emit(op, a, b);
  }

  compileValuePath(path, node) {
    this.emitGet(this.resolve(path[0], node));
    for (let i = 1; i < path.length; i++) this.emit(20/*GET_FIELD*/, this.constant(path[i]));
  }

  compileTests(p, path, fail) {
    const jf = () => fail.push(this.emit(50/*JUMP_IF_FALSE*/, 0));
    switch (p.k) {
      case 'PWild': case 'PBind':
        if (p.type) { this.emitPath(path); this.emit(83/*TEST_TYPE*/, this.constant(this.typeSpec(p.type))); jf(); }
        return;
      case 'PLit':
        this.emitPath(path); this.emitConst(p.value); this.emit(40/*EQ*/); jf();
        return;
      case 'PRange':
        this.emitPath(path); this.emitConst(p.lo); this.emitConst(p.hi); this.emit(80/*TEST_RANGE*/, p.inclusive ? 1 : 0); jf();
        return;
      case 'PValue':
        this.emitPath(path); this.compileValuePath(p.path, p); this.emit(82/*TEST_TYPEVAL*/); jf();
        return;
      case 'PList': {
        const before = p.rest ? p.items.slice(0, p.rest.index) : p.items;
        const after = p.rest ? p.items.slice(p.rest.index) : [];
        this.emitPath(path); this.emit(79/*TEST_LIST*/, before.length + after.length, p.rest ? 1 : 0); jf();
        before.forEach((it, i) => this.compileTests(it, this.sub(path, 84/*PATH_INDEX*/, i), fail));
        after.forEach((it, i) => this.compileTests(it, this.sub(path, 84/*PATH_INDEX*/, i - after.length), fail));
        return;
      }
      case 'PMap':
        for (const e of p.entries) {
          const k = this.constant(e.key);
          this.emitPath(path); this.emit(81/*TEST_HAS_FIELD*/, k); jf();
          this.compileTests(e.pattern, this.sub(path, 20/*GET_FIELD*/, k), fail);
        }
        return;
      case 'PCtor':
        this.emitPath(path); this.compileValuePath(p.path, p); this.emit(82/*TEST_TYPEVAL*/); jf();
        p.args.forEach((a, i) => this.compileTests(a, this.sub(path, 86/*PATH_PAYLOAD*/, i), fail));
        for (const nm of p.named) {
          const k = this.constant(nm.name);
          this.emitPath(path); this.emit(81/*TEST_HAS_FIELD*/, k); jf();
          this.compileTests(nm.pattern, this.sub(path, 20/*GET_FIELD*/, k), fail);
        }
        return;
      default:
        this.fail(`internal: unexpected pattern ${p.k}`, p);
    }
  }

  collectBinds(p, path, out = []) {
    switch (p.k) {
      case 'PBind': out.push({ name: p.name, path }); break;
      case 'PList': {
        const before = p.rest ? p.items.slice(0, p.rest.index) : p.items;
        const after = p.rest ? p.items.slice(p.rest.index) : [];
        before.forEach((it, i) => this.collectBinds(it, this.sub(path, 84/*PATH_INDEX*/, i), out));
        if (p.rest && p.rest.name) out.push({ name: p.rest.name, path: this.sub(path, 85/*PATH_REST*/, before.length, after.length) });
        after.forEach((it, i) => this.collectBinds(it, this.sub(path, 84/*PATH_INDEX*/, i - after.length), out));
        break;
      }
      case 'PMap':
        for (const e of p.entries) this.collectBinds(e.pattern, this.sub(path, 20/*GET_FIELD*/, this.constant(e.key)), out);
        break;
      case 'PCtor':
        p.args.forEach((a, i) => this.collectBinds(a, this.sub(path, 86/*PATH_PAYLOAD*/, i), out));
        for (const nm of p.named) this.collectBinds(nm.pattern, this.sub(path, 20/*GET_FIELD*/, this.constant(nm.name)), out);
        break;
    }
    return out;
  }

  checkDupBinds(binds, p) {
    const seen = new Set();
    for (const b of binds) {
      if (seen.has(b.name)) this.fail(`'${b.name}' is bound twice in the same pattern`, p);
      seen.add(b.name);
    }
  }

  expandOr(p) {
    switch (p.k) {
      case 'POr': return p.alts.flatMap((a) => this.expandOr(a));
      case 'PList':
        return this.combos(p.items.map((it) => this.expandOr(it))).map((items) => Object.assign({}, p, { items }));
      case 'PMap':
        return this.combos(p.entries.map((e) => this.expandOr(e.pattern)))
          .map((ps) => Object.assign({}, p, { entries: p.entries.map((e, i) => ({ key: e.key, pattern: ps[i] })) }));
      case 'PCtor': {
        const parts = [...p.args.map((a) => this.expandOr(a)), ...p.named.map((nm) => this.expandOr(nm.pattern))];
        return this.combos(parts).map((ps) => Object.assign({}, p, {
          args: ps.slice(0, p.args.length),
          named: p.named.map((nm, i) => ({ name: nm.name, pattern: ps[p.args.length + i] })),
        }));
      }
      default: return [p];
    }
  }

  combos(lists) {
    let out = [[]];
    for (const l of lists) {
      const next = [];
      for (const o of out) for (const x of l) next.push([...o, x]);
      out = next;
      if (out.length > 256) this.fail('this pattern has too many | alternatives');
    }
    return out;
  }

  // ───────────── postfix chains (calls, fields, indexes, ?.) ─────────────
  compileChain(n, tail) {
    const jumps = [];
    this.compilePostfix(n, jumps, tail);
    for (const j of jumps) this.patch(j);
  }

  compileChainObj(obj, jumps) {
    if (POSTFIX.has(obj.k)) { if (obj.line) this.line = obj.line; this.compilePostfix(obj, jumps, false); }
    else this.compileExpr(obj);
  }

  compilePostfix(n, jumps, tail) {
    switch (n.k) {
      case 'Field':
        this.compileChainObj(n.obj, jumps);
        if (n.optional) jumps.push(this.emit(54/*JUMP_IF_NIL_KEEP*/, 0));
        this.emit(20/*GET_FIELD*/, this.constant(n.name));
        return;
      case 'Index':
        this.compileChainObj(n.obj, jumps);
        if (n.optional) jumps.push(this.emit(54/*JUMP_IF_NIL_KEEP*/, 0));
        this.compileExpr(n.index);
        this.emit(22/*GET_INDEX*/);
        return;
      case 'Slice': {
        this.compileChainObj(n.obj, jumps);
        if (n.optional) jumps.push(this.emit(54/*JUMP_IF_NIL_KEEP*/, 0));
        let flags = 0;
        if (n.start) { this.compileExpr(n.start); flags |= 1; }
        if (n.end) { this.compileExpr(n.end); flags |= 2; }
        if (n.step) { this.compileExpr(n.step); flags |= 4; }
        this.emit(24/*SLICE*/, flags);
        return;
      }
      case 'Try': {
        // value? : unwrap Ok/Some, otherwise return the Err/None from the current function
        this.compileChainObj(n.expr, jumps);
        const j = this.emit(98/*TRY_UNWRAP*/, 0);
        const sp1 = this.fs.sp;
        this.emit(65/*RETURN*/);
        this.patch(j);
        this.fs.sp = sp1;
        return;
      }
      case 'Call':
        return this.compileCall(n, jumps, tail);
    }
  }

  compileCall(n, jumps, tail) {
    const args = n.args;
    const spread = args.some((a) => a.k === 'Spread');
    const named = args.filter((a) => a.k === 'Named');
    const positional = args.filter((a) => a.k !== 'Named');
    if (n.callee.k === 'Field' && !spread && !n.optional) {
      const f = n.callee;
      this.compileChainObj(f.obj, jumps);
      if (f.optional) jumps.push(this.emit(54/*JUMP_IF_NIL_KEEP*/, 0));
      this.line = n.line || this.line;
      for (const a of positional) this.compileExpr(a);
      for (const a of named) this.compileExpr(a.expr);
      const nameK = this.constant(f.name);
      if (named.length) this.emit(62/*INVOKE_KW*/, nameK, args.length, this.constant(named.map((a) => a.name)));
      else this.emit(61/*INVOKE*/, nameK, args.length);
      return;
    }
    this.compileChainObj(n.callee, jumps);
    if (n.optional) jumps.push(this.emit(54/*JUMP_IF_NIL_KEEP*/, 0));
    this.line = n.line || this.line;
    if (spread) {
      if (named.length) this.fail('a call cannot mix ...spread with named arguments', n);
      this.emit(66/*BUILD_LIST*/, 0);
      for (const a of args) {
        if (a.k === 'Spread') { this.compileExpr(a.expr); this.emit(68/*LIST_EXTEND*/); }
        else { this.compileExpr(a); this.emit(67/*LIST_APPEND*/); }
      }
      this.emit(60/*CALL_LIST*/);
      return;
    }
    for (const a of positional) this.compileExpr(a);
    for (const a of named) this.compileExpr(a.expr);
    if (named.length) { this.emit(59/*CALL_KW*/, args.length, this.constant(named.map((a) => a.name))); return; }
    if (tail && this.canTail()) this.emit(63/*TAIL_CALL*/, args.length);
    else this.emit(58/*CALL*/, args.length);
  }

  // ───────────── assignment ─────────────
  compileAssign(n) {
    const t = n.target;
    const binop = n.op === '=' ? null : BIN[n.op.slice(0, -1)];
    if (t.k === 'Ident') {
      const r = this.resolve(t.name, t);
      this.checkMutable(r, t);
      if (binop !== null) { this.emitGet(r); this.compileExpr(n.value); this.emit(binop); }
      else this.compileExpr(n.value, false, t.name);
      if (r.info.type) this.emit(18/*CHECK_TYPE*/, this.constant(r.info.type), this.constant(`variable '${t.name}'`));
      this.emitSet(r, t);
      return;
    }
    if (t.k === 'Field') {
      this.compileExpr(t.obj);
      if (binop !== null) { this.emit(7/*DUP*/); this.emit(20/*GET_FIELD*/, this.constant(t.name)); this.compileExpr(n.value); this.emit(binop); }
      else this.compileExpr(n.value);
      this.emit(21/*SET_FIELD*/, this.constant(t.name));
      return;
    }
    if (t.k === 'Index') {
      this.compileExpr(t.obj);
      this.compileExpr(t.index);
      if (binop !== null) { this.emit(8/*DUP2*/); this.emit(22/*GET_INDEX*/); this.compileExpr(n.value); this.emit(binop); }
      else this.compileExpr(n.value);
      this.emit(23/*SET_INDEX*/);
      return;
    }
    if (t.k === 'List') {
      this.compileExpr(n.value);
      this.beginScope();
      const tmp = this.addLocal('$a');
      this.emit(10/*GET_LOCAL*/, tmp);
      this.emit(79/*TEST_LIST*/, t.items.length, 0);
      const ok = this.emit(51/*JUMP_IF_TRUE*/, 0);
      this.emit(10/*GET_LOCAL*/, tmp);
      this.emit(87/*MATCH_FAIL*/, this.constant(`a list of ${t.items.length} items`));
      this.patch(ok);
      t.items.forEach((item, i) => {
        const load = () => { this.emit(10/*GET_LOCAL*/, tmp); this.emit(84/*PATH_INDEX*/, i); };
        if (item.k === 'Ident') {
          const r = this.resolve(item.name, item);
          this.checkMutable(r, item);
          load();
          if (r.info.type) this.emit(18/*CHECK_TYPE*/, this.constant(r.info.type), this.constant(`variable '${item.name}'`));
          this.emitSet(r, item);
        } else if (item.k === 'Field') {
          this.compileExpr(item.obj); load(); this.emit(21/*SET_FIELD*/, this.constant(item.name));
        } else {
          this.compileExpr(item.obj); this.compileExpr(item.index); load(); this.emit(23/*SET_INDEX*/);
        }
        this.emit(4/*POP*/);
      });
      this.dropScopeLocals();
      return;
    }
    this.fail('invalid assignment target', n);
  }

  checkMutable(r, node) {
    if (r.kind === 'builtin') this.fail(`cannot assign to the built-in '${r.info.name}'`, node, 'NameError');
    if (!r.info.mutable) {
      this.fail(`cannot assign to '${r.info.name}' — it was declared with 'let' (or is a parameter/function), so it is immutable. Use 'var ${r.info.name} = ...' to make it mutable.`, node, 'NameError');
    }
  }
}

module.exports = { Compiler };

};
__mods['./vm'] = function (module, exports, require) {
// fif virtual machine: fibers, frames, upvalues and the bytecode interpreter
const V = require('./values');
const { OP } = require('./opcodes');
const {
  UNDEF, DONE, BLOCK, CLOSED, FifError, FifThrow, FifExit, Closure, Upvalue, Native, BoundMethod, BuiltinType,
  StructType, Instance, EnumType, Variant, EnumValue, Trait, Range, Module, Channel, Task, Generator, typeName,
  FloatW, mkFloat,
} = V;

const MAX_FRAMES = 200000;
const ST_DONE = 0, ST_BLOCKED = 1, ST_BUDGET = 2, ST_YIELD = 3, ST_BOUNDARY = 4, ST_DEAD = 5;
const UNW_HANDLED = 1, UNW_DEAD = 2;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
const BIG_MAX = BigInt(MAX_SAFE), BIG_MIN = -BIG_MAX;
const OPSYM = { [25/*ADD*/]: '+', [26/*SUB*/]: '-', [27/*MUL*/]: '*', [28/*DIV*/]: '/', [29/*IDIV*/]: '~/', [30/*MOD*/]: '%', [31/*POW*/]: '**',
  [32/*BAND*/]: '&', [33/*BOR*/]: '|', [34/*BXOR*/]: '^', [35/*SHL*/]: '<<', [36/*SHR*/]: '>>' };

const norm = (b) => (b >= BIG_MIN && b <= BIG_MAX ? Number(b) : b);
const isInt = (v) => typeof v === 'bigint' || (typeof v === 'number' && Number.isInteger(v));
const isNum = (v) => typeof v === 'number' || typeof v === 'bigint' || v instanceof FloatW;
// a Map or Set key: whole floats are stored as the plain number, so m[1.0] and m[1] are the same entry
const keyOf = (k) => (k instanceof FloatW ? k.v : k);
const toBig = (v) => (typeof v === 'bigint' ? v : BigInt(v));
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
// The JS engine ran out of stack (V8/Safari: "Maximum call stack size exceeded", Firefox: "too much
// recursion"). Plain string search, not a regex: compiling a regex can itself fail at that moment.
const isStackOverflow = (e) => !!e && typeof e.message === 'string' &&
  (e.message.indexOf('call stack') !== -1 || e.message.indexOf('too much recursion') !== -1);

const hostYield = (() => {
  if (typeof setImmediate === 'function') return () => new Promise((r) => setImmediate(r));
  if (typeof MessageChannel === 'function') {
    const ch = new MessageChannel(), q = [];
    ch.port1.onmessage = () => { const r = q.shift(); if (r) r(); };
    return () => new Promise((r) => { q.push(r); ch.port2.postMessage(0); });
  }
  return () => new Promise((r) => setTimeout(r, 0));
})();
const hostSleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

function numStr(n) {
  if (n instanceof FloatW) return n.toString();
  if (typeof n === 'bigint') return n.toString();
  if (n !== n) return 'nan';
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  if (Object.is(n, -0)) return '0';
  return String(n);
}
const quote = (s) => JSON.stringify(s);
const IDENT_KEY = /^[\p{L}_][\p{L}\p{N}_]*$/u;

class ListIter { constructor(a) { this.a = a; this.i = 0; } }
class RangeIter { constructor(r) { this.r = r; this.i = 0; this.n = r.length; } }
class GenIter { constructor(g) { this.g = g; } }
class ChanIter { constructor(c) { this.c = c; } }

class Frame {
  constructor(closure, base) {
    this.closure = closure;
    this.ip = 0;
    this.base = base;
    this.defers = null;
    this.boundary = false;
    this.deferCall = false;
    this.pendingKind = 0;   // 1 = returning, 2 = throwing (while running defers)
    this.pending = null;
  }
}

class Fiber {
  constructor(name) {
    this.name = name || 'fiber';
    this.stack = [];
    this.sp = 0;
    this.frames = [];
    this.handlers = [];
    this.open = [];
    this.state = 'new';
    this.mailbox = undefined;
    this.task = null;
    this.isGen = false;
    this.startArgc = -1;
    this.pendingThrow = undefined;
    this.wakePending = false;
    this.result = null;
    this.error = null;
  }
}

class VM {
  constructor(options = {}) {
    this.options = options;
    this.out = options.stdout || ((s) => process.stdout.write(s));
    this.errOut = options.stderr || this.out;
    this.builtins = new Module('builtins');
    this.types = Object.create(null);
    this.modules = new Map();
    this.importStack = []; // files whose top level is running, outermost first
    this.runQueue = [];
    this.timers = [];
    this.current = null;
    this.nest = 0;
    this.tests = [];
    this.retval = null;
    this.yielded = null;
    this.stopped = false;
    this.sliceBudget = 4000;
    this.explore = null; // a seeded generator while a test explores schedules
    this.tracer = null; // records each line step while time travel is on
    this.vclock = 0; // virtual milliseconds while exploring, so sleep() does not wait
    this.exploreSlices = 0;
    this.deadline = 0;
    this.failedTasks = []; // spawned tasks that failed; reported at the end unless awaited
    this.mainFiber = null;
    this.errorType = null;
    this.vSome = null; this.vNone = null; this.vOk = null; this.vErr = null;
  }

  // ───────────── upvalues ─────────────
  captureUpvalue(fiber, index) {
    const open = fiber.open;
    for (let i = open.length - 1; i >= 0; i--) {
      const u = open[i];
      if (u.index === index) return u;
      if (u.index < index) break;
    }
    const u = new Upvalue(fiber.stack, index);
    let i = open.length;
    while (i > 0 && open[i - 1].index > index) i--;
    open.splice(i, 0, u);
    return u;
  }

  closeUpvalues(fiber, from) {
    const open = fiber.open;
    while (open.length && open[open.length - 1].index >= from) {
      const u = open.pop();
      u.value = u.stack[u.index];
      u.open = false;
      u.stack = null;
    }
  }

  // ───────────── calls ─────────────
  // Callee (or receiver, in self mode) sits at stack[fiber.sp - argc - 1].
  // Returns 1 when a frame was pushed, 0 when the result is already on the stack, -1 when blocked.
  callValue(fiber, callee, argc, kw, selfMode) {
    if (callee instanceof Closure) return this.callClosure(fiber, callee, argc, kw, selfMode);
    const stack = fiber.stack;
    const at = fiber.sp - argc - 1;
    if (callee instanceof Native) {
      const args = argc ? stack.slice(at + 1, fiber.sp) : [];
      const kwm = kw ? this.splitKw(args, kw) : null;
      const r = callee.fn(this, args, kwm);
      if (r === BLOCK) return -1;
      stack[at] = r === undefined ? null : r;
      fiber.sp = at + 1;
      return 0;
    }
    if (callee instanceof BoundMethod) {
      stack[at] = callee.receiver;
      const r = this.callMethodValue(fiber, callee.receiver, callee.method, argc, kw);
      if (r === -1) stack[at] = callee; // a call that has to wait is made again later: keep what is being called
      return r;
    }
    if (callee instanceof StructType) {
      if (!callee.ctor) throw new FifError('TypeError', `${callee.name} cannot be constructed`);
      stack[at] = callee.ctor;
      return this.callValue(fiber, callee.ctor, argc, kw, false);
    }
    if (callee instanceof Variant) {
      let args = stack.slice(at + 1, fiber.sp);
      if (kw) {
        const kwm = this.splitKw(args, kw);
        const vals = callee.fields.map((_, i) => (i < args.length ? args[i] : UNDEF));
        for (const [k, v] of kwm) {
          const i = callee.fieldIndex.get(k);
          if (i === undefined) throw new FifError('TypeError', `${callee.name} has no field '${k}'`);
          vals[i] = v;
        }
        args = vals;
      }
      if (!callee.fields.length) throw new FifError('TypeError', `${callee.name} takes no values`);
      if (args.length !== callee.fields.length || args.includes(UNDEF)) {
        throw new FifError('TypeError', `${callee.name}(${callee.fields.join(', ')}) needs ${callee.fields.length} value(s) but got ${args.length}`);
      }
      if (callee.types) {
        callee.types.forEach((ts, i) => {
          if (ts && !this.checkType(args[i], ts, true)) throw this.typeError(`field '${callee.fields[i]}' of ${callee.name}`, ts, args[i]);
        });
      }
      stack[at] = new EnumValue(callee, args);
      fiber.sp = at + 1;
      return 0;
    }
    if (callee instanceof BuiltinType) {
      if (!callee.convert) throw new FifError('TypeError', `the type ${callee.name} cannot be called`);
      const args = stack.slice(at + 1, fiber.sp);
      const kwm = kw ? this.splitKw(args, kw) : null;
      stack[at] = callee.convert(this, args, kwm);
      fiber.sp = at + 1;
      return 0;
    }
    throw new FifError('TypeError', `${typeName(callee)} value ${this.repr(callee)} is not callable`);
  }

  splitKw(args, kw) {
    const m = new Map();
    const npos = args.length - kw.length;
    for (let i = 0; i < kw.length; i++) m.set(kw[i], args[npos + i]);
    args.length = npos;
    return m;
  }

  callClosure(fiber, closure, argc, kw, selfMode) {
    const p = closure.proto, stack = fiber.stack;
    const at = fiber.sp - argc - 1;
    if (p.hasSelf && !selfMode) {
      if (argc === 0 || (kw && argc === kw.length)) throw new FifError('TypeError', `${p.name}() is a method; call it on a value or pass self first`);
      for (let i = at; i < fiber.sp - 1; i++) stack[i] = stack[i + 1];
      fiber.sp--;
      argc--;
    }
    const np = p.nparams;
    if (kw) this.bindKw(fiber, p, at, argc, kw);
    else if (argc !== np || p.hasRest) {
      if (argc > np) {
        if (!p.hasRest) throw new FifError('TypeError', `${p.name}() takes ${np} argument${np === 1 ? '' : 's'} but ${argc} were given`);
        const extra = stack.slice(at + 1 + np, fiber.sp);
        fiber.sp = at + 1 + np;
        stack[fiber.sp++] = extra;
      } else {
        for (let i = argc; i < np; i++) {
          if (!p.paramHasDefault[i]) throw new FifError('TypeError', `${p.name}() is missing the argument '${p.paramNames[i]}'`);
          stack[fiber.sp++] = UNDEF;
        }
        if (p.hasRest) stack[fiber.sp++] = [];
      }
    }
    if (fiber.frames.length >= MAX_FRAMES) {
      throw new FifError('StackOverflow', `recursion is too deep (more than ${MAX_FRAMES} calls) in ${p.name}() — is a base case missing?`);
    }
    if (p.isGenerator) return this.makeGenerator(fiber, closure, at);
    fiber.frames.push(new Frame(closure, at));
    return 1;
  }

  bindKw(fiber, p, at, argc, kw) {
    const stack = fiber.stack;
    const nkw = kw.length, npos = argc - nkw, np = p.nparams;
    const slots = new Array(np).fill(UNDEF);
    const rest = [];
    for (let i = 0; i < npos; i++) {
      const v = stack[at + 1 + i];
      if (i < np) slots[i] = v;
      else if (p.hasRest) rest.push(v);
      else throw new FifError('TypeError', `${p.name}() takes ${np} positional argument(s) but ${npos} were given`);
    }
    for (let k = 0; k < nkw; k++) {
      const name = kw[k], v = stack[at + 1 + npos + k];
      const idx = p.paramIndex.get(name);
      if (idx === undefined) throw new FifError('TypeError', `${p.name}() has no parameter named '${name}'`);
      if (slots[idx] !== UNDEF) throw new FifError('TypeError', `${p.name}() got two values for '${name}'`);
      slots[idx] = v;
    }
    for (let i = 0; i < np; i++) {
      if (slots[i] === UNDEF && !p.paramHasDefault[i]) throw new FifError('TypeError', `${p.name}() is missing the argument '${p.paramNames[i]}'`);
    }
    fiber.sp = at + 1;
    for (let i = 0; i < np; i++) stack[fiber.sp++] = slots[i];
    if (p.hasRest) stack[fiber.sp++] = rest;
  }

  makeGenerator(fiber, closure, at) {
    const g = new Fiber(closure.proto.name);
    const n = fiber.sp - at;
    for (let i = 0; i < n; i++) g.stack[i] = fiber.stack[at + i];
    g.sp = n;
    g.frames.push(new Frame(closure, 0));
    g.isGen = true;
    fiber.stack[at] = new Generator(g, closure.proto.name);
    fiber.sp = at + 1;
    return 0;
  }

  // receiver is already at stack[at]
  callMethodValue(fiber, recv, method, argc, kw) {
    const at = fiber.sp - argc - 1;
    if (method instanceof Closure) {
      if (method.proto.hasSelf) return this.callClosure(fiber, method, argc, kw, true);
      fiber.stack[at] = method;
      return this.callClosure(fiber, method, argc, kw, false);
    }
    if (typeof method === 'function') {
      const args = argc ? fiber.stack.slice(at + 1, fiber.sp) : [];
      const kwm = kw ? this.splitKw(args, kw) : null;
      const r = method(this, recv, args, kwm);
      if (r === BLOCK) return -1;
      fiber.stack[at] = r === undefined ? null : r;
      fiber.sp = at + 1;
      return 0;
    }
    return this.ufcsCall(fiber, method, argc, kw);
  }

  // call fn(receiver, ...args): shift everything up one slot and put fn below the receiver
  ufcsCall(fiber, fn, argc, kw) {
    const stack = fiber.stack, at = fiber.sp - argc - 1;
    for (let i = fiber.sp; i > at; i--) stack[i] = stack[i - 1];
    stack[at] = fn;
    fiber.sp++;
    return this.callValue(fiber, fn, argc + 1, kw, false);
  }

  invoke(fiber, recv, name, argc, kw, module) {
    const at = fiber.sp - argc - 1;
    if (recv instanceof Instance) {
      const fi = recv.type.fieldIndex.get(name);
      if (fi !== undefined) { const f = recv.values[fi]; fiber.stack[at] = f; return this.callValue(fiber, f, argc, kw, false); }
      const m = recv.type.methods.get(name);
      if (m) return this.callMethodValue(fiber, recv, m, argc, kw);
    } else if (recv instanceof EnumValue) {
      const m = recv.variant.enumType.methods.get(name);
      if (m) return this.callMethodValue(fiber, recv, m, argc, kw);
    } else if (recv instanceof Map) {
      const v = recv.get(name);
      if (v !== undefined) { fiber.stack[at] = v; return this.callValue(fiber, v, argc, kw, false); }
    } else if (recv instanceof StructType || recv instanceof EnumType) {
      const m = recv.methods.get(name);
      if (m) { fiber.stack[at] = m; return this.callValue(fiber, m, argc, kw, false); }
      if (recv instanceof EnumType) {
        const vr = recv.variants.get(name);
        if (vr) { const f = vr.unit || vr; fiber.stack[at] = f; return this.callValue(fiber, f, argc, kw, false); }
      }
    } else if (recv instanceof Module) {
      const v = recv.get(name);
      if (v === undefined) throw this.missingMember(recv, name);
      fiber.stack[at] = v;
      return this.callValue(fiber, v, argc, kw, false);
    }
    const bt = this.builtinTypeOf(recv);
    if (bt) {
      for (let t = bt; t; t = t.parent) {
        const um = t.methods.get(name);
        if (um) return this.callMethodValue(fiber, recv, um, argc, kw);
      }
      const nm = bt.natives.get(name);
      if (nm) return this.callMethodValue(fiber, recv, nm, argc, kw);
    }
    const g = this.lookupGlobal(module, name);
    if (g !== undefined && this.isCallable(g)) return this.ufcsCall(fiber, g, argc, kw);
    if (recv === null) throw new FifError('TypeError', `cannot call method '${name}' on nil (use ?. to skip nil values)`);
    throw new FifError('AttributeError', `${typeName(recv)} has no method '${name}'${this.methodHint(recv, name)}`);
  }

  methodHint(recv, name) {
    const names = new Set();
    if (recv instanceof Instance) { for (const k of recv.type.methods.keys()) names.add(k); for (const k of recv.type.fieldIndex.keys()) names.add(k); }
    const bt = this.builtinTypeOf(recv);
    if (bt) { for (const k of bt.natives.keys()) names.add(k); for (let t = bt; t; t = t.parent) for (const k of t.methods.keys()) names.add(k); }
    let best = null, bestD = 3;
    for (const c of names) {
      const d = levenshteinSmall(name, c);
      if (d < bestD) { bestD = d; best = c; }
    }
    return best ? ` — did you mean '${best}'?` : '';
  }

  lookupGlobal(module, name) {
    if (module) {
      const i = module.names.get(name);
      if (i !== undefined && module.globals[i] !== UNDEF) return module.globals[i];
    }
    return this.builtins.get(name);
  }

  isCallable(v) {
    return v instanceof Closure || v instanceof Native || v instanceof BoundMethod || v instanceof StructType ||
      (v instanceof Variant && v.fields.length > 0) || (v instanceof BuiltinType && !!v.convert);
  }

  builtinTypeOf(v) {
    const T = this.types;
    if (v === null) return T.Nil;
    switch (typeof v) {
      case 'number': return Number.isInteger(v) ? T.Int : T.Float;
      case 'bigint': return T.Int;
      case 'string': return T.Str;
      case 'boolean': return T.Bool;
    }
    if (v instanceof FloatW) return T.Float;
    if (Array.isArray(v)) return T.List;
    if (v instanceof Map) return T.Map;
    if (v instanceof Set) return T.Set;
    if (v instanceof Range) return T.Range;
    if (v instanceof Closure || v instanceof Native || v instanceof BoundMethod || v instanceof Variant) return T.Fn;
    if (v instanceof Generator) return T.Generator;
    if (v instanceof Channel) return T.Channel;
    if (v instanceof Task) return T.Task;
    return null;
  }

  // Run a fif callable from JavaScript (natives, operator overloads, str()). Cannot block.
  callSync(callee, args) {
    const fiber = this.current;
    if (!fiber) throw new FifError('Error', 'internal: no running fiber');
    if (callee instanceof Native) {
      const r = callee.fn(this, args, null);
      if (r === BLOCK) throw this.blockError();
      return r === undefined ? null : r;
    }
    const stack = fiber.stack, at = fiber.sp;
    stack[at] = callee;
    for (let i = 0; i < args.length; i++) stack[at + 1 + i] = args[i];
    fiber.sp = at + 1 + args.length;
    const r = this.callValue(fiber, callee, args.length, null, false);
    return this.finishSync(fiber, at, r);
  }

  callMethodSync(recv, method, args) {
    const fiber = this.current;
    if (!fiber) throw new FifError('Error', 'internal: no running fiber');
    const stack = fiber.stack, at = fiber.sp;
    stack[at] = recv;
    for (let i = 0; i < args.length; i++) stack[at + 1 + i] = args[i];
    fiber.sp = at + 1 + args.length;
    const r = this.callMethodValue(fiber, recv, method, args.length, null);
    return this.finishSync(fiber, at, r);
  }

  finishSync(fiber, at, r) {
    if (r === 0) { const v = fiber.stack[at]; fiber.sp = at; return v; }
    if (r === -1) { fiber.sp = at; throw this.blockError(); }
    const boundary = fiber.frames.length - 1;
    fiber.frames[boundary].boundary = true;
    this.nest++;
    try {
      const st = this.execute(fiber, true);
      if (st !== ST_BOUNDARY) throw new Error(`internal: nested run ended with status ${st}`);
      return this.retval;
    } catch (e) {
      // A failing nested run normally unwinds to its boundary frame before throwing. When the JS
      // stack runs out inside that error handling (or before the run starts), its frames are
      // still here: drop them, so each level below unwinds its own frames and not these.
      while (fiber.frames.length > boundary) this.popFrame(fiber);
      fiber.sp = at;
      throw e;
    } finally {
      this.nest--;
    }
  }

  blockError() {
    return new FifError('Error', 'cannot wait here: await, channel send/recv and sleep cannot run inside a function called from native code (for example a sort key, str() or an operator method) or inside a generator. Move the waiting into a for loop.');
  }

  // ───────────── errors ─────────────
  traceOf(fiber) {
    const out = [];
    for (let i = fiber.frames.length - 1; i >= 0 && out.length < 25; i--) {
      const f = fiber.frames[i], p = f.closure.proto;
      const line = p.lines[Math.max(0, f.ip - 1)] || p.line || 0;
      out.push(`at ${p.name} (${p.file}:${line})`);
    }
    return out;
  }

  makeError(kind, message, trace) {
    if (this.errorType) return new Instance(this.errorType, [message, kind, trace || []]);
    return `${kind}: ${message}`;
  }

  errorToValue(e, fiber) {
    if (e instanceof FifThrow) return e.value;
    if (e instanceof FifError) return this.makeError(e.kind, e.message, this.traceOf(fiber));
    if (isStackOverflow(e)) {
      return this.makeError('StackOverflow', 'recursion through native callbacks is too deep', this.traceOf(fiber));
    }
    const err = this.makeError('InternalError', (e && e.message) || String(e), this.traceOf(fiber));
    if (this.options.debug && e && e.stack) this.errOut(e.stack + '\n');
    return err;
  }

  formatError(v) {
    if (v instanceof Instance && v.type === this.errorType) {
      const [message, kind, trace] = v.values;
      let s = `${kind}: ${this.toStr(message)}`;
      if (Array.isArray(trace) && trace.length) s += '\n' + trace.map((t) => '    ' + t).join('\n');
      return s;
    }
    return `Uncaught ${this.repr(v)}`;
  }

  popFrame(fiber) {
    const frames = fiber.frames, fi = frames.length - 1, f = frames[fi];
    this.closeUpvalues(fiber, f.base);
    const hs = fiber.handlers;
    while (hs.length && hs[hs.length - 1].frameIndex >= fi) hs.pop();
    frames.pop();
    fiber.sp = f.base;
    return f;
  }

  // Find a handler for a thrown value, running deferred blocks of every frame it leaves.
  unwind(fiber, value) {
    const frames = fiber.frames, hs = fiber.handlers;
    for (;;) {
      const fi = frames.length - 1;
      if (fi < 0) return UNW_DEAD;
      const top = frames[fi];
      if (hs.length && hs[hs.length - 1].frameIndex === fi) {
        const h = hs.pop();
        this.closeUpvalues(fiber, h.sp);
        fiber.sp = h.sp;
        fiber.stack[fiber.sp++] = value;
        top.ip = h.ip;
        return UNW_HANDLED;
      }
      if (top.defers !== null && top.defers.length) {
        top.pendingKind = 2;
        top.pending = value;
        this.startDefer(fiber, top);
        return UNW_HANDLED;
      }
      this.popFrame(fiber);
      if (top.boundary) throw new FifThrow(value);
      if (top.deferCall) {
        const parent = frames[frames.length - 1];
        parent.pendingKind = 2;
        parent.pending = value;
      }
    }
  }

  // Call the most recently deferred block of `frame` (the top frame).
  startDefer(fiber, frame) {
    const fi = fiber.frames.length - 1, hs = fiber.handlers;
    while (hs.length && hs[hs.length - 1].frameIndex >= fi) hs.pop();
    const d = frame.defers.pop();
    const at = fiber.sp;
    fiber.stack[at] = d;
    fiber.sp = at + 1;
    const r = this.callValue(fiber, d, 0, null, false);
    if (r !== 1) throw new FifError('InternalError', 'a deferred block must be a fif function');
    fiber.frames[fiber.frames.length - 1].deferCall = true;
  }

  resumeGenerator(gen) {
    if (gen.state === 'done') return DONE;
    if (gen.state === 'running') throw new FifError('Error', `generator ${gen.name} is already running`);
    gen.state = 'running';
    this.nest++;
    let st;
    try {
      st = this.execute(gen.fiber, true);
    } catch (e) {
      gen.state = 'done';
      throw e;
    } finally {
      this.nest--;
    }
    if (st === ST_YIELD) { gen.state = 'suspended'; return this.yielded; }
    gen.state = 'done';
    return DONE;
  }

  // ───────────── channels ─────────────
  chanTryRecv(ch) {
    if (ch.buffer.length) {
      const v = ch.buffer.shift();
      if (ch.sendq.length) { const s = ch.sendq.shift(); ch.buffer.push(s.value); this.wake(s.fiber, null); }
      return v;
    }
    if (ch.sendq.length) { const s = ch.sendq.shift(); this.wake(s.fiber, null); return s.value; }
    return undefined;
  }

  // returns a value, CLOSED, or BLOCK (after registering the fiber as a waiting receiver)
  chanRecvIter(fiber, ch) {
    if (fiber.mailbox !== undefined) { const v = fiber.mailbox; fiber.mailbox = undefined; return v; }
    const r = this.chanTryRecv(ch);
    if (r !== undefined) return r;
    if (ch.closed) return CLOSED;
    if (this.nest > 0) throw this.blockError();
    ch.recvq.push(fiber);
    return BLOCK;
  }

  chanRecv(fiber, ch) {
    const r = this.chanRecvIter(fiber, ch);
    return r === CLOSED ? null : r;
  }

  chanSend(fiber, ch, v) {
    if (fiber.mailbox !== undefined) {
      const m = fiber.mailbox;
      fiber.mailbox = undefined;
      if (m === CLOSED) throw new FifError('ChannelError', 'send on a closed channel');
      return null;
    }
    if (ch.closed) throw new FifError('ChannelError', 'send on a closed channel');
    if (ch.recvq.length) { this.wake(ch.recvq.shift(), v); return null; }
    if (ch.buffer.length < ch.cap) { ch.buffer.push(v); return null; }
    if (this.nest > 0) throw this.blockError();
    ch.sendq.push({ fiber, value: v });
    return BLOCK;
  }

  chanClose(ch) {
    ch.closed = true;
    for (const f of ch.recvq) this.wake(f, CLOSED);
    ch.recvq = [];
    for (const s of ch.sendq) this.wake(s.fiber, CLOSED);
    ch.sendq = [];
  }

  // ───────────── types ─────────────
  // widen: a type annotation, where an Int is accepted for a Float (as in most typed languages)
  checkType(v, s, widen = false) {
    switch (s.k) {
      case 'name': {
        const T = s.mod.globals[s.idx];
        if (T === UNDEF || T === undefined) throw new FifError('NameError', `type '${s.name}' is not defined yet`);
        if (!this.isType(v, T) && !(widen && T === this.types.Float && isInt(v))) return false;
        if (s.elem && (Array.isArray(v) || v instanceof Set)) { for (const x of v) if (!this.checkType(x, s.elem, widen)) return false; }
        if (s.key && v instanceof Map) { for (const [k, x] of v) if (!this.checkType(k, s.key, widen) || !this.checkType(x, s.val, widen)) return false; }
        return true;
      }
      case 'opt': return v === null || this.checkType(v, s.inner, widen);
      case 'union': for (const it of s.items) if (this.checkType(v, it, widen)) return true; return false;
    }
    return false;
  }

  typeSpecStr(s) {
    switch (s.k) {
      case 'name': return s.name + (s.elem ? `[${this.typeSpecStr(s.elem)}]` : s.key ? `[${this.typeSpecStr(s.key)}, ${this.typeSpecStr(s.val)}]` : '');
      case 'opt': return (s.inner.k === 'union' ? `(${this.typeSpecStr(s.inner)})` : this.typeSpecStr(s.inner)) + '?';
      case 'union': return s.items.map((i) => this.typeSpecStr(i)).join(' | ');
    }
    return '?';
  }

  typeError(ctx, spec, v) {
    let shown;
    try { shown = this.repr(v); } catch (e) { shown = typeName(v); }
    if (shown.length > 40) shown = shown.slice(0, 37) + '...';
    return new FifError('TypeError', `${ctx} must be ${this.typeSpecStr(spec)}, got ${typeName(v)} ${shown}`);
  }

  addMethod(T, name, m) {
    if (T instanceof StructType || T instanceof EnumType || T instanceof BuiltinType) { T.methods.set(name, m); return; }
    if (T instanceof Trait) { T.defaults.set(name, m); return; }
    throw new FifError('TypeError', `cannot add methods to ${typeName(T)} ${this.repr(T)}`);
  }

  makeEnum(d) {
    const E = new EnumType(d.name);
    for (const vd of d.variants) {
      const v = new Variant(E, vd.name, vd.fields);
      if (vd.types && vd.types.some(Boolean)) v.types = vd.types;
      if (!vd.fields.length) v.unit = new EnumValue(v, []);
      E.variants.set(vd.name, v);
    }
    return E;
  }

  implTrait(T, tr) {
    if (!(tr instanceof Trait)) throw new FifError('TypeError', `${this.repr(tr)} is not a trait`);
    if (!(T instanceof StructType || T instanceof EnumType || T instanceof BuiltinType)) throw new FifError('TypeError', `cannot implement a trait for ${this.repr(T)}`);
    for (const r of tr.required) {
      if (!T.methods.has(r) && !(T.natives && T.natives.has(r))) throw new FifError('TypeError', `${T.name} must define '${r}' to implement ${tr.name}`);
    }
    for (const [k, m] of tr.defaults) if (!T.methods.has(k)) T.methods.set(k, m);
    T.traits.add(tr);
  }

  // import "path": compile and run another file once, as its own module
  // The program's own file is a module too, so a file that imports it back gets it instead of running it again.
  registerMain(file, mod) {
    const host = this.options;
    if (!host.resolvePath || !file || file.startsWith('<')) return;
    const resolved = host.resolvePath(file, null);
    mod.name = resolved.split(/[\\/]/).pop().replace(/\.fif$/, '');
    mod.loading = true;
    this.modules.set(resolved, mod);
    this.importStack = [resolved];
  }

  missingMember(mod, name) {
    let msg = `module '${mod.name}' has no member '${name}'`;
    if (mod.loading && mod.names.has(name)) {
      const base = (p) => p.split(/[\\/]/).pop();
      msg += ` yet: ${mod.name}.fif is still loading`;
      if (mod.cycle) msg += ` (circular import: ${mod.cycle.map(base).join(' → ')})`;
    }
    return new FifError('AttributeError', msg);
  }

  importModule(path, fromFile) {
    const host = this.options;
    if (!host.readFile) throw new FifError('ImportError', `import is not available here (no file system): "${path}"`);
    const resolved = host.resolvePath ? host.resolvePath(path, fromFile) : path;
    const cached = this.modules.get(resolved);
    if (cached) {
      // importing a file whose top level is still running: remember the cycle for a clearer error later
      const at = this.importStack.indexOf(resolved);
      if (cached.loading && at >= 0 && !cached.cycle) cached.cycle = [...this.importStack.slice(at), resolved];
      return cached;
    }
    let src;
    try { src = host.readFile(resolved); } catch (e) { throw new FifError('ImportError', `cannot read "${path}": ${e.message}`); }
    const mod = new Module(resolved.split(/[\\/]/).pop().replace(/\.fif$/, ''));
    this.modules.set(resolved, mod);
    let proto;
    try { proto = this.compileSource(src, resolved, mod, {}); } catch (e) {
      if (e instanceof FifError) throw new FifError(e.kind, `${e.message} (in ${resolved}${e.line ? ':' + e.line : ''})`);
      throw e;
    }
    mod.loading = true;
    this.importStack.push(resolved);
    try {
      this.callSync(new Closure(proto, []), []);
    } finally {
      this.importStack.pop();
      mod.loading = false;
    }
    return mod;
  }

  fnName(v) {
    if (v instanceof Closure) return v.proto.name;
    if (v instanceof Native || v instanceof BoundMethod) return v.name;
    return 'task';
  }

  // ───────────── interpreter ─────────────
  execute(fiber, nested) {
    const prev = this.current;
    this.current = fiber;
    try { return this.run(fiber, nested); } finally { this.current = prev; }
  }

  run(fiber, nested) {
    const stack = fiber.stack, frames = fiber.frames;
    let frame = null, closure = null, code = null, consts = null, globals = null, base = 0, ip = 0, sp = fiber.sp;
    let budget = nested ? 1 << 20 : this.sliceBudget;
    const explore = !nested && this.explore !== null, tracer = this.tracer, hooked = explore || tracer !== null;
    for (;;) {
      try {
        if (fiber.startArgc >= 0) {
          const argc = fiber.startArgc;
          fiber.startArgc = -1;
          const r = this.callValue(fiber, stack[0], argc, null, false);
          if (r === 0) { fiber.result = stack[0]; fiber.sp = 0; return ST_DONE; }
          if (r === -1) { fiber.startArgc = argc; return ST_BLOCKED; }
        }
        if (fiber.pendingThrow !== undefined) {
          const v = fiber.pendingThrow;
          fiber.pendingThrow = undefined;
          throw new FifThrow(v);
        }
        frame = frames[frames.length - 1];
        closure = frame.closure; code = closure.proto.code; consts = closure.proto.consts;
        globals = closure.proto.module.globals; base = frame.base; ip = frame.ip; sp = fiber.sp;
        for (;;) {
          if (hooked) {
            // an explored schedule may switch tasks between any two instructions
            if (explore && --budget < 0) { frame.ip = ip; fiber.sp = sp; return ST_BUDGET; }
            if (tracer !== null) tracer.step(fiber, frame, ip);
          }
          switch (code[ip++]) {
            case 0/*CONST*/: stack[sp++] = consts[code[ip++]]; break;
            case 1/*NIL*/: stack[sp++] = null; break;
            case 2/*TRUE*/: stack[sp++] = true; break;
            case 3/*FALSE*/: stack[sp++] = false; break;
            case 4/*POP*/: sp--; break;
            case 5/*POPN*/: {
              sp -= code[ip++];
              const open = fiber.open;
              if (open.length && open[open.length - 1].index >= sp) this.closeUpvalues(fiber, sp);
              break;
            }
            case 6/*POP_UNDER*/: {
              const n = code[ip++], v = stack[sp - 1];
              sp -= n + 1;
              const open = fiber.open;
              if (open.length && open[open.length - 1].index >= sp) this.closeUpvalues(fiber, sp);
              stack[sp++] = v;
              break;
            }
            case 7/*DUP*/: stack[sp] = stack[sp - 1]; sp++; break;
            case 8/*DUP2*/: stack[sp] = stack[sp - 2]; stack[sp + 1] = stack[sp - 1]; sp += 2; break;
            case 9/*SWAP*/: { const t = stack[sp - 1]; stack[sp - 1] = stack[sp - 2]; stack[sp - 2] = t; break; }
            case 10/*GET_LOCAL*/: stack[sp++] = stack[base + code[ip++]]; break;
            case 11/*SET_LOCAL*/: stack[base + code[ip++]] = stack[sp - 1]; break;
            case 12/*GET_UPVAL*/: { const u = closure.upvals[code[ip++]]; stack[sp++] = u.open ? u.stack[u.index] : u.value; break; }
            case 13/*SET_UPVAL*/: { const u = closure.upvals[code[ip++]]; if (u.open) u.stack[u.index] = stack[sp - 1]; else u.value = stack[sp - 1]; break; }
            case 14/*GET_GLOBAL*/: {
              const v = globals[code[ip++]];
              if (v === UNDEF) throw this.undefinedGlobal(closure.proto.module, code[ip - 1]);
              stack[sp++] = v;
              break;
            }
            case 15/*SET_GLOBAL*/: globals[code[ip++]] = stack[sp - 1]; break;
            case 16/*DEF_GLOBAL*/: globals[code[ip++]] = stack[--sp]; break;
            case 17/*GET_BUILTIN*/: {
              const v = this.builtins.globals[code[ip++]];
              if (v === UNDEF) throw this.undefinedGlobal(this.builtins, code[ip - 1]);
              stack[sp++] = v;
              break;
            }
            case 20/*GET_FIELD*/: {
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.getField(stack[sp - 1], consts[code[ip++]]);
              break;
            }
            case 21/*SET_FIELD*/: {
              const v = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              this.setField(stack[sp - 1], consts[code[ip++]], v);
              stack[sp - 1] = v;
              break;
            }
            case 22/*GET_INDEX*/: {
              const idx = stack[--sp], obj = stack[sp - 1];
              if (Array.isArray(obj) && typeof idx === 'number' && idx >= 0 && idx < obj.length && (idx | 0) === idx) { stack[sp - 1] = obj[idx]; break; }
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.getIndex(obj, idx);
              break;
            }
            case 23/*SET_INDEX*/: {
              const v = stack[--sp], idx = stack[--sp], obj = stack[sp - 1];
              if (Array.isArray(obj) && typeof idx === 'number' && idx >= 0 && idx < obj.length && (idx | 0) === idx) { obj[idx] = v; stack[sp - 1] = v; break; }
              frame.ip = ip; fiber.sp = sp;
              this.setIndex(obj, idx, v);
              stack[sp - 1] = v;
              break;
            }
            case 24/*SLICE*/: {
              const flags = code[ip++];
              const step = flags & 4 ? stack[--sp] : null;
              const end = flags & 2 ? stack[--sp] : null;
              const start = flags & 1 ? stack[--sp] : null;
              stack[sp - 1] = this.slice(stack[sp - 1], start, end, step);
              break;
            }
            case 25/*ADD*/: {
              const b = stack[--sp], a = stack[sp - 1];
              if (typeof a === 'number' && typeof b === 'number') { const r = a + b; if (r <= MAX_SAFE && r >= -MAX_SAFE && (!Number.isInteger(r) || (Number.isInteger(a) && Number.isInteger(b)))) { stack[sp - 1] = r; break; } }
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.binop(25/*ADD*/, a, b);
              break;
            }
            case 26/*SUB*/: {
              const b = stack[--sp], a = stack[sp - 1];
              if (typeof a === 'number' && typeof b === 'number') { const r = a - b; if (r <= MAX_SAFE && r >= -MAX_SAFE && (!Number.isInteger(r) || (Number.isInteger(a) && Number.isInteger(b)))) { stack[sp - 1] = r; break; } }
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.binop(26/*SUB*/, a, b);
              break;
            }
            case 27/*MUL*/: {
              const b = stack[--sp], a = stack[sp - 1];
              if (typeof a === 'number' && typeof b === 'number') { const r = a * b; if (r <= MAX_SAFE && r >= -MAX_SAFE && (!Number.isInteger(r) || (Number.isInteger(a) && Number.isInteger(b)))) { stack[sp - 1] = r; break; } }
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.binop(27/*MUL*/, a, b);
              break;
            }
            case 28/*DIV*/: case 29/*IDIV*/: case 30/*MOD*/: case 31/*POW*/:
            case 32/*BAND*/: case 33/*BOR*/: case 34/*BXOR*/: case 35/*SHL*/: case 36/*SHR*/: {
              const op = code[ip - 1], b = stack[--sp], a = stack[sp - 1];
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.binop(op, a, b);
              break;
            }
            case 37/*NEG*/: {
              const a = stack[sp - 1];
              if (typeof a === 'number') stack[sp - 1] = -a;
              else if (typeof a === 'bigint') stack[sp - 1] = norm(-a);
              else if (a instanceof FloatW) stack[sp - 1] = new FloatW(-a.v);
              else { frame.ip = ip; fiber.sp = sp; stack[sp - 1] = this.unaryOp('-', a); }
              break;
            }
            case 38/*NOT*/: { const a = stack[sp - 1]; stack[sp - 1] = a === false || a === null; break; }
            case 39/*BNOT*/: {
              const a = stack[sp - 1];
              if (!isInt(a)) throw new FifError('TypeError', `~ needs an Int, got ${typeName(a)}`);
              stack[sp - 1] = norm(~toBig(a));
              break;
            }
            case 40/*EQ*/: case 41/*NE*/: {
              const op = code[ip - 1], b = stack[--sp], a = stack[sp - 1];
              let r;
              if (a === b) r = true;
              else if ((typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) && !(a instanceof FloatW) && !(b instanceof FloatW)) {
                r = (typeof a === 'bigint' || typeof b === 'bigint') ? (isNum(a) && isNum(b) && a == b) : false; // eslint-disable-line eqeqeq
              } else { frame.ip = ip; fiber.sp = sp; r = this.equals(a, b); }
              stack[sp - 1] = op === 40/*EQ*/ ? r : !r;
              break;
            }
            case 42/*LT*/: case 43/*LE*/: case 44/*GT*/: case 45/*GE*/: {
              const op = code[ip - 1], b = stack[--sp], a = stack[sp - 1];
              let c;
              if (typeof a === 'number' && typeof b === 'number') c = a < b ? -1 : a > b ? 1 : a === b ? 0 : NaN;
              else { frame.ip = ip; fiber.sp = sp; c = this.compare(a, b); }
              stack[sp - 1] = op === 42/*LT*/ ? c < 0 : op === 43/*LE*/ ? c <= 0 : op === 44/*GT*/ ? c > 0 : c >= 0;
              break;
            }
            case 46/*IN*/: case 47/*NOT_IN*/: {
              const op = code[ip - 1], coll = stack[--sp], item = stack[sp - 1];
              frame.ip = ip; fiber.sp = sp;
              const r = this.contains(coll, item);
              stack[sp - 1] = op === 46/*IN*/ ? r : !r;
              break;
            }
            case 49/*JUMP*/: ip = code[ip]; break;
            case 50/*JUMP_IF_FALSE*/: { const v = stack[--sp]; if (v === false || v === null) ip = code[ip]; else ip++; break; }
            case 51/*JUMP_IF_TRUE*/: { const v = stack[--sp]; if (v !== false && v !== null) ip = code[ip]; else ip++; break; }
            case 52/*JUMP_IF_FALSE_KEEP*/: { const v = stack[sp - 1]; if (v === false || v === null) ip = code[ip]; else { ip++; sp--; } break; }
            case 53/*JUMP_IF_TRUE_KEEP*/: { const v = stack[sp - 1]; if (v !== false && v !== null) ip = code[ip]; else { ip++; sp--; } break; }
            case 54/*JUMP_IF_NIL_KEEP*/: { if (stack[sp - 1] === null) ip = code[ip]; else ip++; break; }
            case 55/*JUMP_IF_NOT_NIL_KEEP*/: { if (stack[sp - 1] !== null) ip = code[ip]; else { ip++; sp--; } break; }
            case 56/*JUMP_IF_DEFINED*/: { if (stack[base + code[ip]] !== UNDEF) ip = code[ip + 1]; else ip += 2; break; }
            case 57/*LOOP*/: {
              ip = code[ip];
              if (--budget <= 0) {
                frame.ip = ip; fiber.sp = sp;
                if (!nested) return ST_BUDGET;
                budget = 1 << 20;
                this.checkDeadline();
              }
              break;
            }
            case 63/*TAIL_CALL*/: {
              const argc = code[ip];
              const callee = stack[sp - argc - 1];
              if (callee instanceof Closure && !callee.proto.isGenerator && !callee.proto.hasSelf &&
                  frame.defers === null && !frame.boundary && !frame.deferCall && frames.length > 1) {
                ip++;
                this.closeUpvalues(fiber, base);
                const from = sp - argc - 1;
                for (let i = 0; i <= argc; i++) stack[base + i] = stack[from + i];
                sp = base + argc + 1;
                frames.pop();
                fiber.sp = sp;
                this.callClosure(fiber, callee, argc, null, false);
                frame = frames[frames.length - 1];
                closure = frame.closure; code = closure.proto.code; consts = closure.proto.consts;
                globals = closure.proto.module.globals; base = frame.base; ip = 0; sp = fiber.sp;
                if (--budget <= 0) {
                  frame.ip = ip; fiber.sp = sp;
                  if (!nested) return ST_BUDGET;
                  budget = 1 << 20;
                  this.checkDeadline();
                }
                break;
              }
            }
            // falls through: a normal call; the RETURN that follows finishes the job
            case 58/*CALL*/: case 59/*CALL_KW*/: case 60/*CALL_LIST*/: case 61/*INVOKE*/: case 62/*INVOKE_KW*/: {
              const op = code[ip - 1];
              const start = ip - 1;
              let r;
              if (op === 58/*CALL*/ || op === 63/*TAIL_CALL*/) {
                const argc = code[ip++];
                const callee = stack[sp - argc - 1];
                frame.ip = ip; fiber.sp = sp;
                r = callee instanceof Closure ? this.callClosure(fiber, callee, argc, null, false) : this.callValue(fiber, callee, argc, null, false);
              } else if (op === 59/*CALL_KW*/) {
                const argc = code[ip++], kw = consts[code[ip++]];
                frame.ip = ip; fiber.sp = sp;
                r = this.callValue(fiber, stack[sp - argc - 1], argc, kw, false);
              } else if (op === 60/*CALL_LIST*/) {
                frame.ip = ip; fiber.sp = sp;
                const args = this.toArray(stack[sp - 1]);
                sp--;
                for (let i = 0; i < args.length; i++) stack[sp++] = args[i];
                fiber.sp = sp;
                r = this.callValue(fiber, stack[sp - args.length - 1], args.length, null, false);
              } else {
                const name = consts[code[ip++]], argc = code[ip++];
                const kw = op === 62/*INVOKE_KW*/ ? consts[code[ip++]] : null;
                frame.ip = ip; fiber.sp = sp;
                r = this.invoke(fiber, stack[sp - argc - 1], name, argc, kw, closure.proto.module);
              }
              if (r === 1) {
                frame = frames[frames.length - 1];
                closure = frame.closure; code = closure.proto.code; consts = closure.proto.consts;
                globals = closure.proto.module.globals; base = frame.base; ip = 0; sp = fiber.sp;
                if (--budget <= 0) {
                  frame.ip = ip; fiber.sp = sp;
                  if (!nested) return ST_BUDGET;
                  budget = 1 << 20;
                  this.checkDeadline();
                }
              } else if (r === 0) sp = fiber.sp;
              else {
                if (op === 60/*CALL_LIST*/) throw new FifError('Error', 'a blocking function cannot be called with ...spread arguments');
                frame.ip = start;
                return ST_BLOCKED;
              }
              break;
            }
            case 64/*CLOSURE*/: {
              const p = consts[code[ip++]], ups = p.upvals;
              const arr = new Array(ups.length >> 1);
              for (let i = 0, j = 0; i < ups.length; i += 2, j++) {
                arr[j] = ups[i] ? this.captureUpvalue(fiber, base + ups[i + 1]) : closure.upvals[ups[i + 1]];
              }
              stack[sp++] = new Closure(p, arr);
              break;
            }
            case 65/*RETURN*/: {
              let result = stack[--sp];
              fiber.sp = sp;
              for (;;) {
                if (frame.pendingKind === 0) {
                  const rt = closure.proto.retType;
                  if (rt !== null && !this.checkType(result, rt, true)) { frame.ip = ip; throw this.typeError(`the return value of ${closure.proto.name}()`, rt, result); }
                }
                if (frame.defers !== null && frame.defers.length) {
                  frame.pendingKind = 1;
                  frame.pending = result;
                  frame.ip = ip;
                  this.startDefer(fiber, frame);
                  break;
                }
                const done = this.popFrame(fiber);
                sp = fiber.sp;
                if (done.deferCall) {
                  // a deferred block finished: continue the parent's pending return or throw
                  frame = frames[frames.length - 1];
                  closure = frame.closure; ip = frame.ip;
                  if (frame.pendingKind === 2) throw new FifThrow(frame.pending);
                  result = frame.pending;
                  continue;
                }
                if (done.boundary) { this.retval = result; return ST_BOUNDARY; }
                if (frames.length === 0) { fiber.result = result; return ST_DONE; }
                stack[sp++] = result;
                fiber.sp = sp;
                break;
              }
              frame = frames[frames.length - 1];
              closure = frame.closure; code = closure.proto.code; consts = closure.proto.consts;
              globals = closure.proto.module.globals; base = frame.base; ip = frame.ip; sp = fiber.sp;
              break;
            }
            case 18/*CHECK_TYPE*/: {
              const ts = consts[code[ip++]], ctx = consts[code[ip++]], v = stack[sp - 1];
              if (!this.checkType(v, ts, true)) { frame.ip = ip; fiber.sp = sp; throw this.typeError(ctx, ts, v); }
              break;
            }
            case 19/*CHECK_LOCAL*/: {
              const v = stack[base + code[ip++]], ts = consts[code[ip++]], ctx = consts[code[ip++]];
              if (!this.checkType(v, ts, true)) { frame.ip = ip; fiber.sp = sp; throw this.typeError(ctx, ts, v); }
              break;
            }
            case 83/*TEST_TYPE*/: { const ts = consts[code[ip++]]; stack[sp - 1] = this.checkType(stack[sp - 1], ts); break; }
            case 48/*IS*/: { const T = stack[--sp]; stack[sp - 1] = this.isType(stack[sp - 1], T); break; }
            case 86/*PATH_PAYLOAD*/: {
              const i = code[ip++], v = stack[sp - 1], vals = v.values;
              if (i >= vals.length) throw new FifError('MatchError', `the pattern has more fields than ${v instanceof EnumValue ? v.variant.name : v.type.name}`);
              stack[sp - 1] = vals[i];
              break;
            }
            case 88/*STRUCT*/: { const d = consts[code[ip++]]; stack[sp++] = new StructType(d.name, d.fields); break; }
            case 89/*SET_CTOR*/: { const c = stack[--sp], T = stack[sp - 1]; T.ctor = c; c.ownerType = T; break; }
            case 90/*METHOD*/: { const name = consts[code[ip++]], m = stack[--sp]; this.addMethod(stack[sp - 1], name, m); break; }
            case 91/*NEW_INSTANCE*/: {
              const n = code[ip++];
              const vals = stack.slice(sp - n, sp);
              sp -= n;
              stack[sp++] = new Instance(closure.ownerType, vals);
              break;
            }
            case 92/*ENUM*/: { const d = consts[code[ip++]]; stack[sp++] = this.makeEnum(d); break; }
            case 93/*TRAIT*/: { const d = consts[code[ip++]]; stack[sp++] = new Trait(d.name, d.required); break; }
            case 94/*IMPL_TRAIT*/: { const tr = stack[--sp]; this.implTrait(stack[sp - 1], tr); break; }
            case 95/*THROW*/: {
              let v = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              if (typeof v === 'string') v = this.makeError('Error', v, this.traceOf(fiber));
              else if (v instanceof Instance && v.type === this.errorType && Array.isArray(v.values[2]) && !v.values[2].length) v.values[2] = this.traceOf(fiber);
              throw new FifThrow(v);
            }
            case 96/*PUSH_HANDLER*/: fiber.handlers.push({ frameIndex: frames.length - 1, sp, ip: code[ip++] }); break;
            case 97/*POP_HANDLER*/: fiber.handlers.pop(); break;
            case 98/*TRY_UNWRAP*/: {
              const v = stack[sp - 1];
              if (v instanceof EnumValue) {
                const vr = v.variant;
                if (vr === this.vOk || vr === this.vSome) { stack[sp - 1] = v.values[0]; ip = code[ip]; break; }
                if (vr === this.vErr || vr === this.vNone) { ip++; break; }
              } else if (v === null) { ip++; break; }
              frame.ip = ip; fiber.sp = sp;
              throw new FifError('TypeError', `the ? operator needs a Result or an Option, got ${typeName(v)}`);
            }
            case 99/*SPAWN*/: {
              const argc = code[ip++], at = sp - argc - 1;
              const f = new Fiber(this.fnName(stack[at]));
              for (let i = 0; i <= argc; i++) f.stack[i] = stack[at + i];
              f.sp = argc + 1;
              f.startArgc = argc;
              const task = new Task(f.name);
              task.fiber = f;
              f.task = task;
              sp = at;
              stack[sp++] = task;
              this.ready(f);
              break;
            }
            case 100/*AWAIT*/: {
              const t = stack[sp - 1];
              let pending = null;
              if (t instanceof Task) pending = t.done ? null : t;
              else if (Array.isArray(t)) pending = t.find((x) => x instanceof Task && !x.done) || null;
              else break;
              if (pending) {
                if (this.nest > 0) { frame.ip = ip; fiber.sp = sp; throw this.blockError(); }
                pending.waiters.push(fiber);
                frame.ip = ip - 1; fiber.sp = sp;
                return ST_BLOCKED;
              }
              const one = (x) => {
                if (!(x instanceof Task)) return x;
                x.awaited = true;
                if (x.failed) { frame.ip = ip; fiber.sp = sp; throw new FifThrow(x.error); }
                return x.value;
              };
              stack[sp - 1] = t instanceof Task ? one(t) : t.map(one);
              break;
            }
            case 101/*YIELD*/: {
              if (!fiber.isGen) throw new FifError('Error', 'yield can only run inside a generator');
              const v = stack[sp - 1];
              stack[sp - 1] = null;
              frame.ip = ip; fiber.sp = sp;
              this.yielded = v;
              return ST_YIELD;
            }
            case 102/*DEFER*/: { const c = stack[--sp]; (frame.defers || (frame.defers = [])).push(c); break; }
            case 105/*IMPORT*/: {
              const p = consts[code[ip++]];
              frame.ip = ip; fiber.sp = sp;
              stack[sp++] = this.importModule(p, closure.proto.file);
              break;
            }
            case 66/*BUILD_LIST*/: {
              const n = code[ip++];
              const arr = n ? stack.slice(sp - n, sp) : [];
              sp -= n;
              stack[sp++] = arr;
              break;
            }
            case 67/*LIST_APPEND*/: { const v = stack[--sp]; stack[sp - 1].push(v); break; }
            case 68/*LIST_EXTEND*/: {
              const v = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              const items = this.toArray(v);
              const list = stack[sp - 1];
              for (let i = 0; i < items.length; i++) list.push(items[i]);
              break;
            }
            case 69/*APPEND_LOCAL*/: { const v = stack[--sp]; stack[base + code[ip++]].push(v); break; }
            case 70/*BUILD_MAP*/: {
              const n = code[ip++], m = new Map();
              for (let i = sp - 2 * n; i < sp; i += 2) m.set(keyOf(stack[i]), stack[i + 1]);
              sp -= 2 * n;
              stack[sp++] = m;
              break;
            }
            case 71/*MAP_INSERT*/: { const v = stack[--sp], k = stack[--sp]; stack[sp - 1].set(k, v); break; }
            case 72/*MAP_MERGE*/: {
              const other = stack[--sp], m = stack[sp - 1];
              if (other instanceof Map) for (const [k, v] of other) m.set(k, v);
              else if (other instanceof Instance) other.type.fields.forEach((f, i) => m.set(f.name, other.values[i]));
              else if (other !== null) throw new FifError('TypeError', `cannot spread ${typeName(other)} into a map`);
              break;
            }
            case 73/*MAP_SET_LOCAL*/: { const v = stack[--sp], k = stack[--sp]; stack[base + code[ip++]].set(keyOf(k), v); break; }
            case 74/*BUILD_RANGE*/: {
              const incl = code[ip++], e = stack[--sp];
              stack[sp - 1] = this.makeRange(stack[sp - 1], e, incl === 1);
              break;
            }
            case 75/*BUILD_STRING*/: {
              const n = code[ip++];
              frame.ip = ip; fiber.sp = sp;
              let s = '';
              for (let i = sp - n; i < sp; i++) { const v = stack[i]; s += typeof v === 'string' ? v : this.toStr(v); }
              sp -= n;
              stack[sp++] = s;
              break;
            }
            case 76/*FORMAT*/: {
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.format(stack[sp - 1], consts[code[ip++]]);
              break;
            }
            case 77/*ITER_INIT*/: {
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.makeIter(stack[sp - 1]);
              break;
            }
            case 78/*ITER_NEXT*/: {
              const target = code[ip++];
              const it = stack[sp - 1];
              if (it instanceof ListIter) {
                if (it.i < it.a.length) stack[sp++] = it.a[it.i++]; else ip = target;
                break;
              }
              if (it instanceof RangeIter) {
                if (it.i < it.n) stack[sp++] = it.r.start + it.i++ * it.r.step; else ip = target;
                break;
              }
              frame.ip = ip; fiber.sp = sp;
              if (it instanceof GenIter) {
                const v = this.resumeGenerator(it.g);
                if (v === DONE) ip = target; else stack[sp++] = v;
                break;
              }
              if (it instanceof ChanIter) {
                const v = this.chanRecvIter(fiber, it.c);
                if (v === BLOCK) { frame.ip = ip - 2; return ST_BLOCKED; }
                if (v === CLOSED) ip = target; else stack[sp++] = v;
                break;
              }
              throw new FifError('TypeError', 'internal: unknown iterator');
            }
            case 79/*TEST_LIST*/: {
              const n = code[ip++], atLeast = code[ip++], v = stack[sp - 1];
              stack[sp - 1] = Array.isArray(v) && (atLeast ? v.length >= n : v.length === n);
              break;
            }
            case 80/*TEST_RANGE*/: {
              const incl = code[ip++], hi = stack[--sp], lo = stack[--sp], v = stack[sp - 1];
              const ok = (isNum(v) && isNum(lo) && isNum(hi)) || (typeof v === 'string' && typeof lo === 'string' && typeof hi === 'string');
              stack[sp - 1] = ok && v >= lo && (incl ? v <= hi : v < hi);
              break;
            }
            case 81/*TEST_HAS_FIELD*/: {
              const k = consts[code[ip++]], v = stack[sp - 1];
              stack[sp - 1] = v instanceof Map ? v.has(k) : v instanceof Instance ? v.type.fieldIndex.has(k)
                : v instanceof EnumValue ? v.variant.fieldIndex.has(k) : false;
              break;
            }
            case 82/*TEST_TYPEVAL*/: {
              const p = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.testTypeVal(stack[sp - 1], p);
              break;
            }
            case 84/*PATH_INDEX*/: { const i = code[ip++], v = stack[sp - 1]; stack[sp - 1] = i >= 0 ? v[i] : v[v.length + i]; break; }
            case 85/*PATH_REST*/: { const i = code[ip++], j = code[ip++], v = stack[sp - 1]; stack[sp - 1] = v.slice(i, v.length - j); break; }
            case 87/*MATCH_FAIL*/: {
              const pat = consts[code[ip++]], v = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              throw new FifError('MatchError', pat === null ? `no match arm matches ${this.repr(v)}` : `${this.repr(v)} does not match ${pat}`);
            }
            case 103/*ASSERT_FAIL*/: {
              const src = consts[code[ip++]], n = code[ip++];
              const msg = stack[--sp];
              let text = msg !== null ? `${this.toStr(msg)} (assert ${src})` : `assert ${src}`;
              if (n === 2) {
                const r = stack[--sp], l = stack[--sp];
                text += `\n      left:  ${this.repr(l)}\n      right: ${this.repr(r)}`;
              }
              frame.ip = ip; fiber.sp = sp;
              throw new FifError('AssertionError', text);
            }
            case 104/*TEST_REGISTER*/: {
              const info = consts[code[ip++]], fn = stack[--sp];
              this.tests.push({ ...info, fn, file: closure.proto.file });
              break;
            }
            default:
              frame.ip = ip; fiber.sp = sp;
              throw new FifError('InternalError', `unknown opcode ${code[ip - 1]}`);
          }
        }
      } catch (e) {
        if (e instanceof FifExit) throw e;
        if (frame) frame.ip = ip;
        fiber.sp = sp;
        const value = this.errorToValue(e, fiber);
        const r = this.unwind(fiber, value);
        if (r === UNW_HANDLED) { budget = nested ? 1 << 20 : budget; continue; }
        if (nested) throw new FifThrow(value);
        fiber.error = value;
        return ST_DEAD;
      }
    }
  }

  checkDeadline() {
    if (this.stopped) throw new FifError('Stopped', 'execution was stopped');
    if (this.deadline && now() > this.deadline) throw new FifError('TimeoutError', 'execution took too long');
  }

  undefinedGlobal(module, idx) {
    let name = '?';
    for (const [k, v] of module.names) if (v === idx) { name = k; break; }
    if (!module.defs.has(name)) {
      // only used, never defined: the REPL lets unknown names through until they run
      const cands = [];
      for (const [k, i] of module.names) if (module.globals[i] !== UNDEF) cands.push(k);
      for (const [k, i] of this.builtins.names) if (!k.startsWith('__') && this.builtins.globals[i] !== UNDEF) cands.push(k);
      const best = V.closestName(name, cands);
      return new FifError('NameError', `'${name}' is not defined${best ? ` — did you mean '${best}'?` : ''}`);
    }
    return new FifError('NameError', `'${name}' is used before it is defined`);
  }

  // ───────────── operations ─────────────
  binop(op, a, b) {
    if (isNum(a) && isNum(b)) return this.numop(op, a, b);
    const ta = typeof a, tb = typeof b;
    if ((a instanceof Instance || a instanceof EnumValue)) {
      const m = this.findMethod(a, OPSYM[op]);
      if (m) return this.callMethodSync(a, m, [b]);
    }
    switch (op) {
      case 25/*ADD*/:
        if (ta === 'string' && tb === 'string') return a + b;
        if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
        if (a instanceof Map && b instanceof Map) return new Map([...a, ...b]);
        if (a instanceof Set && b instanceof Set) return new Set([...a, ...b]);
        if (ta === 'string' || tb === 'string') {
          throw new FifError('TypeError', `cannot add ${typeName(a)} and ${typeName(b)} — use interpolation like "{a}{b}" or str(x)`);
        }
        break;
      case 26/*SUB*/:
        if (a instanceof Set && b instanceof Set) return new Set([...a].filter((x) => !b.has(x)));
        break;
      case 27/*MUL*/:
        if (ta === 'string' && isInt(b)) return a.repeat(Math.max(0, Number(b)));
        if (Array.isArray(a) && isInt(b)) { const out = []; for (let i = 0; i < b; i++) out.push(...a); return out; }
        if (isInt(a) && (tb === 'string' || Array.isArray(b))) return this.binop(op, b, a);
        break;
      case 32/*BAND*/: if (a instanceof Set && b instanceof Set) return new Set([...a].filter((x) => b.has(x))); break;
      case 33/*BOR*/: if (a instanceof Set && b instanceof Set) return new Set([...a, ...b]); break;
      case 34/*BXOR*/:
        if (a instanceof Set && b instanceof Set) return new Set([...[...a].filter((x) => !b.has(x)), ...[...b].filter((x) => !a.has(x))]);
        break;
    }
    throw new FifError('TypeError', `unsupported operand types for ${OPSYM[op]}: ${typeName(a)} and ${typeName(b)}`);
  }

  numop(op, a, b) {
    // a Float on either side (a boxed whole float or a fractional number) makes this a float operation
    let fl = false;
    if (a instanceof FloatW) { a = a.v; fl = true; }
    if (b instanceof FloatW) { b = b.v; fl = true; }
    if (!fl && isInt(a) && isInt(b)) return this.intop(op, a, b);
    a = Number(a); b = Number(b);
    switch (op) {
      case 25/*ADD*/: return mkFloat(a + b);
      case 26/*SUB*/: return mkFloat(a - b);
      case 27/*MUL*/: return mkFloat(a * b);
      case 28/*DIV*/: if (b === 0) throw new FifError('ZeroDivisionError', 'division by zero'); return mkFloat(a / b);
      case 29/*IDIV*/: if (b === 0) throw new FifError('ZeroDivisionError', 'division by zero'); return mkFloat(Math.floor(a / b));
      case 30/*MOD*/: {
        if (b === 0) throw new FifError('ZeroDivisionError', 'modulo by zero');
        const r = a % b;
        return mkFloat(r !== 0 && (r < 0) !== (b < 0) ? r + b : r);
      }
      case 31/*POW*/: return mkFloat(Math.pow(a, b));
      default: throw new FifError('TypeError', `${OPSYM[op]} needs Int operands`);
    }
  }

  // Int op Int, as JS numbers or BigInts; / always gives a Float
  intop(op, a, b) {
    if (typeof a === 'bigint' || typeof b === 'bigint') {
      if (op === 28/*DIV*/) return mkFloat(Number(a) / Number(b));
      return this.bigop(op, toBig(a), toBig(b));
    }
    switch (op) {
      case 25/*ADD*/: { const r = a + b; return Number.isSafeInteger(r) ? r : norm(BigInt(a) + BigInt(b)); }
      case 26/*SUB*/: { const r = a - b; return Number.isSafeInteger(r) ? r : norm(BigInt(a) - BigInt(b)); }
      case 27/*MUL*/: { const r = a * b; return Number.isSafeInteger(r) ? r : norm(BigInt(a) * BigInt(b)); }
      case 28/*DIV*/: if (b === 0) throw new FifError('ZeroDivisionError', 'division by zero'); return mkFloat(a / b);
      case 29/*IDIV*/: if (b === 0) throw new FifError('ZeroDivisionError', 'division by zero'); return this.bigop(op, BigInt(a), BigInt(b));
      case 30/*MOD*/: {
        if (b === 0) throw new FifError('ZeroDivisionError', 'modulo by zero');
        const r = a % b;
        return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;
      }
      case 31/*POW*/: {
        if (b < 0) return mkFloat(Math.pow(a, b));
        const r = Math.pow(a, b);
        if (Number.isSafeInteger(r)) return r;
        if (b > 1e6) throw new FifError('ValueError', 'exponent is too large');
        return norm(BigInt(a) ** BigInt(b));
      }
      default: return this.bigop(op, BigInt(a), BigInt(b));
    }
  }

  bigop(op, x, y) {
    switch (op) {
      case 25/*ADD*/: return norm(x + y);
      case 26/*SUB*/: return norm(x - y);
      case 27/*MUL*/: return norm(x * y);
      case 29/*IDIV*/: {
        if (y === 0n) throw new FifError('ZeroDivisionError', 'division by zero');
        let q = x / y;
        if (x % y !== 0n && (x < 0n) !== (y < 0n)) q -= 1n;
        return norm(q);
      }
      case 30/*MOD*/: {
        if (y === 0n) throw new FifError('ZeroDivisionError', 'modulo by zero');
        let r = x % y;
        if (r !== 0n && (r < 0n) !== (y < 0n)) r += y;
        return norm(r);
      }
      case 31/*POW*/:
        if (y < 0n) return mkFloat(Number(x) ** Number(y));
        if (y > 1000000n) throw new FifError('ValueError', 'exponent is too large');
        return norm(x ** y);
      case 32/*BAND*/: return norm(x & y);
      case 33/*BOR*/: return norm(x | y);
      case 34/*BXOR*/: return norm(x ^ y);
      case 35/*SHL*/: if (y > 100000n) throw new FifError('ValueError', 'shift is too large'); return norm(x << y);
      case 36/*SHR*/: return norm(x >> y);
    }
    throw new FifError('TypeError', 'bad numeric operation');
  }

  unaryOp(op, a) {
    if (a instanceof Instance || a instanceof EnumValue) {
      const m = this.findMethod(a, 'neg');
      if (m) return this.callMethodSync(a, m, []);
    }
    throw new FifError('TypeError', `cannot negate ${typeName(a)}`);
  }

  findMethod(v, name) {
    if (v instanceof Instance) return v.type.methods.get(name) || null;
    if (v instanceof EnumValue) return v.variant.enumType.methods.get(name) || null;
    const bt = this.builtinTypeOf(v);
    for (let t = bt; t; t = t.parent) { const m = t.methods.get(name); if (m) return m; }
    return null;
  }

  equals(a, b, depth = 0) {
    if (a === b) return true;
    if (isNum(a) && isNum(b)) return keyOf(a) == keyOf(b); // eslint-disable-line eqeqeq
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (depth > 200) throw new FifError('ValueError', 'structure is too deep (or cyclic) to compare');
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!this.equals(a[i], b[i], depth + 1)) return false;
      return true;
    }
    if (a instanceof Map) {
      if (!(b instanceof Map) || a.size !== b.size) return false;
      for (const [k, v] of a) { if (!b.has(k) || !this.equals(v, b.get(k), depth + 1)) return false; }
      return true;
    }
    if (a instanceof Set) {
      if (!(b instanceof Set) || a.size !== b.size) return false;
      for (const x of a) if (!b.has(x)) return false;
      return true;
    }
    if (a instanceof Instance) {
      if (!(b instanceof Instance) || a.type !== b.type) return false;
      const m = a.type.methods.get('==');
      if (m) return this.truthy(this.callMethodSync(a, m, [b]));
      for (let i = 0; i < a.values.length; i++) if (!this.equals(a.values[i], b.values[i], depth + 1)) return false;
      return true;
    }
    if (a instanceof EnumValue) {
      if (!(b instanceof EnumValue) || a.variant !== b.variant) return false;
      const m = a.variant.enumType.methods.get('==');
      if (m) return this.truthy(this.callMethodSync(a, m, [b]));
      for (let i = 0; i < a.values.length; i++) if (!this.equals(a.values[i], b.values[i], depth + 1)) return false;
      return true;
    }
    if (a instanceof Range) return b instanceof Range && a.start === b.start && a.end === b.end && a.step === b.step && a.incl === b.incl;
    return false;
  }

  truthy(v) { return v !== false && v !== null; }

  compare(a, b) {
    if (isNum(a) && isNum(b)) {
      if (a !== a || b !== b) return NaN;
      return a < b ? -1 : a > b ? 1 : 0;
    }
    if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
    if (typeof a === 'boolean' && typeof b === 'boolean') return a === b ? 0 : a ? 1 : -1;
    if (Array.isArray(a) && Array.isArray(b)) {
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i++) { const c = this.compare(a[i], b[i]); if (c !== 0) return c; }
      return a.length - b.length;
    }
    if (a instanceof Instance || a instanceof EnumValue) {
      const m = this.findMethod(a, '<');
      if (m) {
        if (this.truthy(this.callMethodSync(a, m, [b]))) return -1;
        if (this.truthy(this.callMethodSync(b, m, [a]))) return 1;
        return 0;
      }
    }
    throw new FifError('TypeError', `cannot compare ${typeName(a)} with ${typeName(b)}`);
  }

  contains(coll, item) {
    if (Array.isArray(coll)) {
      for (let i = 0; i < coll.length; i++) if (coll[i] === item || this.equals(coll[i], item)) return true;
      return false;
    }
    if (typeof coll === 'string') {
      if (typeof item !== 'string') throw new FifError('TypeError', `'in' on a Str needs a Str, got ${typeName(item)}`);
      return coll.includes(item);
    }
    if (coll instanceof Map) return coll.has(keyOf(item));
    if (coll instanceof Set) return coll.has(keyOf(item));
    if (coll instanceof Range) {
      if (!isNum(item)) return false;
      const x = Number(item), { start, step } = coll;
      const n = coll.length;
      if (!n) return false;
      const k = (x - start) / step;
      return Number.isInteger(k) && k >= 0 && k < n;
    }
    if (coll instanceof Instance || coll instanceof EnumValue) {
      const m = this.findMethod(coll, 'contains');
      if (m) return this.truthy(this.callMethodSync(coll, m, [item]));
    }
    if (coll === null) return false;
    throw new FifError('TypeError', `'in' is not supported for ${typeName(coll)}`);
  }

  testTypeVal(v, p) {
    if (p instanceof BuiltinType || p instanceof StructType || p instanceof EnumType || p instanceof Variant || p instanceof Trait) return this.isType(v, p);
    if (p instanceof EnumValue && p.values.length === 0) return v instanceof EnumValue && v.variant === p.variant;
    return this.equals(v, p);
  }

  isType(v, T) {
    if (T instanceof BuiltinType) return T.check(v);
    if (T instanceof StructType) return v instanceof Instance && v.type === T;
    if (T instanceof EnumType) return v instanceof EnumValue && v.variant.enumType === T;
    if (T instanceof Variant) return v instanceof EnumValue && v.variant === T;
    if (T instanceof EnumValue) return v instanceof EnumValue && v.variant === T.variant;
    if (T instanceof Trait) return this.implementsTrait(v, T);
    if (T !== null && typeof T === 'object' && T.constructor === Object && T.k) return this.checkType(v, T);
    throw new FifError('TypeError', `'is' needs a type on the right, got ${typeName(T)}`);
  }

  implementsTrait(v, T) {
    if (v instanceof Instance) return v.type.traits.has(T);
    if (v instanceof EnumValue) return v.variant.enumType.traits.has(T);
    for (let t = this.builtinTypeOf(v); t; t = t.parent) if (t.traits.has(T)) return true;
    return false;
  }

  // ───────────── fields & indexes ─────────────
  getField(obj, name) {
    if (obj instanceof Instance) {
      const i = obj.type.fieldIndex.get(name);
      if (i !== undefined) return obj.values[i];
      const m = obj.type.methods.get(name);
      if (m) return new BoundMethod(obj, m, name);
      throw new FifError('AttributeError', `${obj.type.name} has no field or method '${name}'${this.methodHint(obj, name)}`);
    }
    if (obj instanceof Map) {
      const v = obj.get(name);
      if (v !== undefined) return v;
      const nm = this.types.Map && this.types.Map.natives.get(name);
      if (nm) return new BoundMethod(obj, nm, name);
      const um = this.types.Map && this.types.Map.methods.get(name);
      if (um) return new BoundMethod(obj, um, name);
      return null;
    }
    if (obj instanceof EnumValue) {
      const i = obj.variant.fieldIndex.get(name);
      if (i !== undefined) return obj.values[i];
      const m = obj.variant.enumType.methods.get(name);
      if (m) return new BoundMethod(obj, m, name);
      throw new FifError('AttributeError', `${obj.variant.name} has no field or method '${name}'`);
    }
    if (obj instanceof Module) {
      const v = obj.get(name);
      if (v === undefined) throw this.missingMember(obj, name);
      return v;
    }
    if (obj instanceof EnumType) {
      const vr = obj.variants.get(name);
      if (vr) return vr.unit || vr;
      const m = obj.methods.get(name);
      if (m) return m;
      throw new FifError('AttributeError', `enum ${obj.name} has no variant or method '${name}'`);
    }
    if (obj instanceof StructType) {
      const m = obj.methods.get(name);
      if (m) return m;
      if (name === 'name') return obj.name;
      throw new FifError('AttributeError', `struct ${obj.name} has no method '${name}'`);
    }
    if (obj === null) throw new FifError('TypeError', `cannot read '${name}' of nil (use ?. to allow nil)`);
    if (obj instanceof Closure && name === 'name') return obj.proto.name;
    const bt = this.builtinTypeOf(obj);
    if (bt) {
      for (let t = bt; t; t = t.parent) { const m = t.methods.get(name); if (m) return new BoundMethod(obj, m, name); }
      const nm = bt.natives.get(name);
      if (nm) return new BoundMethod(obj, nm, name);
    }
    throw new FifError('AttributeError', `${typeName(obj)} has no field '${name}'`);
  }

  setField(obj, name, v) {
    if (obj instanceof Instance) {
      const i = obj.type.fieldIndex.get(name);
      if (i === undefined) throw new FifError('AttributeError', `${obj.type.name} has no field '${name}'`);
      const f = obj.type.fields[i];
      if (!f.mutable) throw new FifError('TypeError', `field '${name}' of ${obj.type.name} is immutable — declare it as 'var ${name}' to change it`);
      if (f.type && !this.checkType(v, f.type, true)) throw this.typeError(`field '${name}' of ${obj.type.name}`, f.type, v);
      obj.values[i] = v;
      return;
    }
    if (obj instanceof Map) { obj.set(name, v); return; }
    if (obj === null) throw new FifError('TypeError', `cannot set '${name}' on nil`);
    throw new FifError('TypeError', `cannot set field '${name}' on ${typeName(obj)}`);
  }

  index(i, len, what) {
    if (!isInt(i)) throw new FifError('TypeError', `${what} index must be an Int, got ${typeName(i)}`);
    let k = Number(i);
    if (k < 0) k += len;
    if (k < 0 || k >= len) throw new FifError('IndexError', `index ${i} is out of range for a ${what} of length ${len}`);
    return k;
  }

  getIndex(obj, i) {
    if (Array.isArray(obj)) return obj[this.index(i, obj.length, 'List')];
    if (obj instanceof Map) { const v = obj.get(keyOf(i)); return v === undefined ? null : v; }
    if (typeof obj === 'string') {
      if (!/[\uD800-\uDFFF]/.test(obj)) return obj[this.index(i, obj.length, 'Str')];
      const cps = Array.from(obj);
      return cps[this.index(i, cps.length, 'Str')];
    }
    if (obj instanceof Range) return obj.at(this.index(i, obj.length, 'Range'));
    if (obj instanceof Instance || obj instanceof EnumValue) {
      const m = this.findMethod(obj, '[]');
      if (m) return this.callMethodSync(obj, m, [i]);
    }
    if (obj instanceof Module && typeof i === 'string') return this.getField(obj, i);
    if (obj === null) throw new FifError('TypeError', 'cannot index nil (use ?.[ ] to allow nil)');
    throw new FifError('TypeError', `${typeName(obj)} cannot be indexed`);
  }

  setIndex(obj, i, v) {
    if (Array.isArray(obj)) { obj[this.index(i, obj.length, 'List')] = v; return; }
    if (obj instanceof Map) { obj.set(keyOf(i), v); return; }
    if (typeof obj === 'string') throw new FifError('TypeError', 'strings are immutable');
    throw new FifError('TypeError', `cannot assign by index into ${typeName(obj)}`);
  }

  slice(obj, start, end, step) {
    let seq, isStr = false;
    if (Array.isArray(obj)) seq = obj;
    else if (typeof obj === 'string') { seq = Array.from(obj); isStr = true; }
    else if (obj instanceof Range) seq = this.toArray(obj);
    else throw new FifError('TypeError', `${typeName(obj)} cannot be sliced`);
    const len = seq.length;
    const st = step === null ? 1 : Number(step);
    if (!Number.isInteger(st) || st === 0) throw new FifError('ValueError', 'slice step must be a non-zero Int');
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const norm1 = (v, dflt, lo, hi) => {
      if (v === null) return dflt;
      if (!isInt(v)) throw new FifError('TypeError', 'slice bounds must be Int');
      let k = Number(v);
      if (k < 0) k += len;
      return clamp(k, lo, hi);
    };
    const out = [];
    if (st > 0) {
      const a = norm1(start, 0, 0, len), b = norm1(end, len, 0, len);
      for (let i = a; i < b; i += st) out.push(seq[i]);
    } else {
      const a = norm1(start, len - 1, -1, len - 1), b = norm1(end, -1, -1, len - 1);
      for (let i = a; i > b; i += st) out.push(seq[i]);
    }
    return isStr ? out.join('') : out;
  }

  makeRange(s, e, incl) {
    if (!isNum(s) || !isNum(e)) throw new FifError('TypeError', `a range needs numbers, got ${typeName(s)}..${typeName(e)}`);
    const a = Number(s), b = Number(e);
    if (!Number.isSafeInteger(a) && Number.isInteger(a)) throw new FifError('ValueError', 'range bounds are too large');
    return new Range(a, b, 1, incl);
  }

  // ───────────── iteration ─────────────
  makeIter(v) {
    if (Array.isArray(v)) return new ListIter(v);
    if (v instanceof Range) return new RangeIter(v);
    if (typeof v === 'string') return new ListIter(Array.from(v));
    if (v instanceof Map) return new ListIter(Array.from(v, (e) => [e[0], e[1]]));
    if (v instanceof Set) return new ListIter(Array.from(v));
    if (v instanceof Generator) return new GenIter(v);
    if (v instanceof Channel) return new ChanIter(v);
    if (v instanceof Instance || v instanceof EnumValue) {
      const m = this.findMethod(v, 'iter');
      if (m) return this.makeIter(this.callMethodSync(v, m, []));
    }
    throw new FifError('TypeError', `${typeName(v)} is not iterable`);
  }

  toArray(v) {
    if (Array.isArray(v)) return v;
    if (typeof v === 'string') return Array.from(v);
    if (v instanceof Range) { const n = v.length, out = new Array(n); for (let i = 0; i < n; i++) out[i] = v.start + i * v.step; return out; }
    if (v instanceof Map) return Array.from(v, (e) => [e[0], e[1]]);
    if (v instanceof Set) return Array.from(v);
    if (v instanceof Generator) {
      const out = [];
      for (;;) {
        const x = this.resumeGenerator(v);
        if (x === DONE) return out;
        out.push(x);
        if (out.length > 1e7) throw new FifError('ValueError', 'generator produced more than 10 million values — is it infinite? use .take(n)');
      }
    }
    if (v instanceof Instance || v instanceof EnumValue) {
      const m = this.findMethod(v, 'iter');
      if (m) return this.toArray(this.callMethodSync(v, m, []));
    }
    if (v === null) throw new FifError('TypeError', 'nil is not iterable');
    throw new FifError('TypeError', `${typeName(v)} is not iterable`);
  }

  // ───────────── display ─────────────
  toStr(v) {
    if (typeof v === 'string') return v;
    return this.repr(v, true);
  }

  repr(v, top = false, depth = 0) {
    if (v === null || v === undefined) return 'nil';
    switch (typeof v) {
      case 'string': return top ? v : quote(v);
      case 'number': case 'bigint': return numStr(v);
      case 'boolean': return v ? 'true' : 'false';
    }
    if (v instanceof FloatW) return v.toString();
    if (depth > 40) return '…';
    if (Array.isArray(v)) return '[' + v.map((x) => this.repr(x, false, depth + 1)).join(', ') + ']';
    if (v instanceof Map) {
      if (!v.size) return '{}';
      const parts = [];
      for (const [k, x] of v) parts.push(`${typeof k === 'string' && IDENT_KEY.test(k) ? k : this.repr(k, false, depth + 1)}: ${this.repr(x, false, depth + 1)}`);
      return '{' + parts.join(', ') + '}';
    }
    if (v instanceof Set) return 'Set{' + [...v].map((x) => this.repr(x, false, depth + 1)).join(', ') + '}';
    if (v instanceof Instance) {
      const m = v.type.methods.get('str');
      if (m) { const s = this.callMethodSync(v, m, []); return typeof s === 'string' ? s : this.repr(s, true, depth + 1); }
      if (v.type === this.errorType) return `${v.values[1]}: ${this.toStr(v.values[0])}`;
      return `${v.type.name}(${v.type.fields.map((f, i) => `${f.name}: ${this.repr(v.values[i], false, depth + 1)}`).join(', ')})`;
    }
    if (v instanceof EnumValue) {
      const m = v.variant.enumType.methods.get('str');
      if (m) { const s = this.callMethodSync(v, m, []); return typeof s === 'string' ? s : this.repr(s, true, depth + 1); }
      if (!v.values.length) return v.variant.name;
      return `${v.variant.name}(${v.values.map((x) => this.repr(x, false, depth + 1)).join(', ')})`;
    }
    if (v instanceof Range) return `${numStr(v.start)}..${v.incl ? '=' : ''}${numStr(v.end)}${v.step !== 1 ? ` step ${numStr(v.step)}` : ''}`;
    if (v instanceof Closure) return `<fn ${v.proto.name}>`;
    if (v instanceof Native) return `<native fn ${v.name}>`;
    if (v instanceof BoundMethod) return `<method ${v.name}>`;
    if (v instanceof StructType || v instanceof EnumType || v instanceof BuiltinType) return v.name;
    if (v instanceof Variant) return `${v.enumType.name}.${v.name}`;
    if (v instanceof Trait) return `<trait ${v.name}>`;
    if (v instanceof Channel) return `<channel ${v.buffer.length}/${v.cap}${v.closed ? ' closed' : ''}>`;
    if (v instanceof Task) return `<task ${v.name}${v.done ? (v.failed ? ' failed' : ' done') : ''}>`;
    if (v instanceof Generator) return `<generator ${v.name}>`;
    if (v instanceof Module) return `<module ${v.name}>`;
    return String(v);
  }

  format(v, spec) {
    const m = /^(?:(.)?([<>^]))?([+])?(0)?(\d+)?(,)?(?:\.(\d+))?([fdxXbeos%])?$/u.exec(spec);
    if (!m) throw new FifError('ValueError', `invalid format spec '${spec}'`);
    let [, fill, align, sign, zero, width, comma, prec, type] = m;
    let s;
    if (isNum(v)) {
      if (type === 'x' || type === 'X' || type === 'b' || type === 'o') {
        if (!isInt(v)) throw new FifError('ValueError', `format '${type}' needs an Int`);
        s = toBig(v).toString(type === 'b' ? 2 : type === 'o' ? 8 : 16);
        if (type === 'X') s = s.toUpperCase();
      } else if (type === '%') s = (Number(v) * 100).toFixed(prec !== undefined ? +prec : 0) + '%';
      else if (type === 'e') s = Number(v).toExponential(prec !== undefined ? +prec : 6);
      else if (prec !== undefined) s = Number(v).toFixed(+prec);
      else if (type === 'f') s = Number(v).toFixed(6);
      else s = numStr(v);
      if (comma) {
        const neg = s.startsWith('-');
        const [ip, fp] = (neg ? s.slice(1) : s).split('.');
        s = (neg ? '-' : '') + ip.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fp !== undefined ? '.' + fp : '');
      }
      if (sign && !s.startsWith('-')) s = '+' + s;
      if (zero && width && !align) {
        const neg = s[0] === '-' || s[0] === '+' ? s[0] : '';
        const body = neg ? s.slice(1) : s;
        s = neg + body.padStart(+width - neg.length, '0');
      }
    } else {
      s = this.toStr(v);
      if (prec !== undefined) s = Array.from(s).slice(0, +prec).join('');
    }
    if (width) {
      const w = +width, len = Array.from(s).length;
      if (len < w) {
        const f = fill || ' ', pad = w - len;
        const al = align || (isNum(v) ? '>' : '<');
        if (al === '>') s = f.repeat(pad) + s;
        else if (al === '<') s = s + f.repeat(pad);
        else s = f.repeat(Math.floor(pad / 2)) + s + f.repeat(Math.ceil(pad / 2));
      }
    }
    return s;
  }

  // ───────────── scheduler ─────────────
  ready(f) {
    if (f.state === 'ready' || f.state === 'done') return;
    if (f.state === 'running') { f.wakePending = true; return; }
    f.state = 'ready';
    this.runQueue.push(f);
  }

  wake(f, value) {
    f.mailbox = value;
    this.ready(f);
  }

  newMainFiber(proto, name) {
    const closure = new Closure(proto, []);
    const f = new Fiber(name || '<main>');
    f.stack[0] = closure;
    f.sp = 1;
    f.frames.push(new Frame(closure, 0));
    f.task = new Task(f.name);
    f.task.fiber = f;
    return f;
  }

  finish(f, value, failed) {
    f.state = 'done';
    const t = f.task;
    if (t) {
      t.done = true;
      t.failed = failed;
      if (failed) t.error = value; else t.value = value;
      if (failed && f !== this.mainFiber) this.failedTasks.push(t);
      for (const w of t.waiters) this.ready(w);
      t.waiters = [];
    }
  }

  async loop(stopWhen) {
    let slice = now();
    for (;;) {
      if (this.stopped) return 'stopped';
      if (stopWhen && stopWhen()) return 'done';
      if (this.runQueue.length) {
        let f;
        if (this.explore) {
          // an explored schedule: a random ready task runs for a random, often tiny, number of instructions
          f = this.runQueue.splice(this.explore.int(this.runQueue.length), 1)[0];
          this.sliceBudget = this.explore.int(this.explore.int(2) ? 6 : 60);
          if (++this.exploreSlices > 2000000) return 'stuck';
        } else f = this.runQueue.shift();
        if (f.state !== 'ready') continue;
        f.state = 'running';
        const st = this.execute(f, false);
        if (st === ST_BUDGET) { f.state = 'ready'; this.runQueue.push(f); }
        else if (st === ST_BLOCKED) {
          f.state = 'blocked';
          if (f.wakePending) { f.wakePending = false; this.ready(f); }
        } else if (st === ST_DONE) this.finish(f, f.result, false);
        else if (st === ST_DEAD) { this.finish(f, f.error, true); if (f === this.mainFiber) return 'failed'; }
        if (now() - slice > 12) { await hostYield(); slice = now(); }
        continue;
      }
      if (this.timers.length) {
        if (this.explore) { this.vclock = Math.max(this.vclock, this.timers[0].at); this.fireTimers(); continue; }
        const wait = this.timers[0].at - now();
        if (wait > 0) await hostSleep(wait);
        this.fireTimers();
        slice = now();
        continue;
      }
      return 'idle';
    }
  }

  clock() { return this.explore ? this.vclock : now(); }

  fireTimers() {
    const t = this.clock();
    while (this.timers.length && this.timers[0].at <= t) {
      const tm = this.timers.shift();
      this.wake(tm.fiber, null);
    }
  }

  addTimer(ms, fiber) {
    const at = this.clock() + Math.max(0, ms);
    let i = this.timers.length;
    while (i > 0 && this.timers[i - 1].at > at) i--;
    this.timers.splice(i, 0, { at, fiber });
  }

  async runMain(proto) {
    const f = this.newMainFiber(proto);
    this.mainFiber = f;
    this.ready(f);
    try {
      const why = await this.loop();
      if (why === 'stopped') return { ok: false, stopped: true, errorText: 'Stopped.' };
    } catch (e) {
      if (e instanceof FifExit) return { ok: e.code === 0, exitCode: e.code };
      throw e;
    }
    if (f.task.failed) return { ok: false, error: f.task.error, errorText: this.formatError(f.task.error) };
    if (!f.task.done) {
      return { ok: false, errorText: 'DeadlockError: the program is waiting forever — every fiber is blocked (await, recv or send that can never finish)' };
    }
    // errors must not pass silently: a spawned task that failed and was never awaited fails the run
    const lost = this.failedTasks.filter((t) => !t.awaited);
    if (lost.length) {
      const more = lost.length > 1 ? ` (and ${lost.length - 1} more failed task${lost.length > 2 ? 's' : ''})` : '';
      return { ok: false, error: lost[0].error, errorText: `${this.formatError(lost[0].error)}\n(this error happened in a spawned task that was never awaited${more})` };
    }
    return { ok: true, value: f.task.value };
  }

  runSync(proto) {
    const f = this.newMainFiber(proto);
    for (;;) {
      const st = this.execute(f, false);
      if (st === ST_BUDGET) continue;
      if (st === ST_DONE) return f.result;
      if (st === ST_DEAD) throw new FifThrow(f.error);
      throw new FifError('Error', 'this code cannot wait (await/recv/sleep) here');
    }
  }

  async runTests() {
    const results = [];
    for (const t of this.tests) {
      const checked = (t.params && t.params.length) || t.schedules;
      const r = checked ? await this.checkTest(t) : await this.runTestOnce(t, []);
      if (r.stopped) { results.push({ name: t.name, ok: false, error: 'stopped' }); break; }
      results.push({ name: t.name, ok: r.ok, error: r.ok ? null : r.error, detail: r.detail || null });
    }
    return results;
  }

  // One run of a test with the given arguments, as a task of its own. With a schedule seed the
  // scheduler explores: a random next task, tiny time slices, and a virtual clock.
  async runTestOnce(t, args, schedSeed) {
    const f = new Fiber(t.name);
    f.stack[0] = t.fn;
    for (let i = 0; i < args.length; i++) f.stack[1 + i] = args[i];
    f.sp = 1 + args.length;
    f.startArgc = args.length;
    f.task = new Task(t.name);
    f.task.fiber = f;
    const lostFrom = this.failedTasks.length, budget = this.sliceBudget;
    if (schedSeed !== undefined) {
      this.explore = makeRng(schedSeed);
      this.vclock = 0;
      this.exploreSlices = 0;
      this.randState = schedSeed >>> 0;
    }
    this.ready(f);
    let why;
    try {
      why = await this.loop(() => f.task.done);
    } finally {
      // nothing from this run may leak into the next one
      this.explore = null;
      this.sliceBudget = budget;
      this.runQueue = [];
      this.timers = [];
    }
    const lost = this.failedTasks.slice(lostFrom).filter((x) => x !== f.task && !x.awaited);
    this.failedTasks.length = lostFrom;
    if (why === 'stopped') return { ok: false, stopped: true };
    if (why === 'stuck') return { ok: false, error: 'the test did not finish on this schedule (an endless loop?)' };
    if (!f.task.done) return { ok: false, error: 'the test never finished (it is waiting forever)' };
    if (f.task.failed) return { ok: false, error: this.formatError(f.task.error) };
    if (lost.length) return { ok: false, error: `${this.formatError(lost[0].error)}\n(this error happened in a spawned task that was never awaited)` };
    return { ok: true };
  }

  // `test … for x: T` runs generated inputs and shrinks a failing one; `schedules N` runs each input
  // under N explored schedules. Everything follows from one seed, so a failure can be replayed.
  async checkTest(t) {
    const props = t.params || [];
    const runs = props.length ? t.runs || 100 : 1;
    const scheds = t.schedules || 0;
    const base = t.seed !== null && t.seed !== undefined ? t.seed : Math.floor(Math.random() * 1e9);
    const out = this.out;
    this.out = () => {}; // generated runs stay quiet
    try {
      for (let i = 0; i < runs; i++) {
        const args = props.length ? this.genArgs(props, makeRng(base + i), i, runs) : [];
        let fail = await this.trial(t, args, base, i, scheds);
        if (fail.stopped) return fail;
        if (fail.ok) continue;
        let cur = args, simpler = 0, tries = 0;
        shrinking: for (;;) {
          for (let a = 0; a < cur.length; a++) {
            const spec = this.typeSpecStr(props[a].type);
            const twins = cur.map((x, j) => j !== a && this.typeSpecStr(props[j].type) === spec && this.equals(x, cur[a]));
            for (const together of twins.some(Boolean) ? [true, false] : [false]) for (const cand of this.shrinks(cur[a], props[a].type)) {
              if (++tries > 1000) break shrinking;
              const next = cur.slice();
              next[a] = cand;
              if (together) twins.forEach((tw, j) => { if (tw) next[j] = cand; });
              const r = await this.trial(t, next, base, i, scheds);
              if (r.stopped) return r;
              if (!r.ok) { cur = next; fail = r; simpler++; continue shrinking; }
            }
          }
          break;
        }
        const lines = [];
        if (props.length) {
          lines.push('failed for:');
          props.forEach((p, k) => lines.push(`  ${p.name} = ${this.repr(cur[k])}`));
          lines.push(`(run ${i + 1} of ${runs}${simpler ? `, made simpler ${simpler} time${simpler === 1 ? '' : 's'}` : ''})`);
        }
        if (scheds) lines.push(`failed on schedule ${fail.schedule + 1} of ${scheds}`);
        lines.push(fail.error, `replay with: seed ${base}`);
        return { ok: false, error: lines.join('\n') };
      }
    } finally {
      this.out = out;
    }
    const detail = [props.length ? `${runs} runs` : '', scheds ? `${scheds} schedules` : ''].filter(Boolean).join(' × ');
    return { ok: true, detail };
  }

  // one input: a plain run, or a run on each explored schedule (and which one failed)
  async trial(t, args, base, i, scheds) {
    if (!scheds) {
      this.randState = (base + i) >>> 0;
      return this.runTestOnce(t, args);
    }
    for (let k = 0; k < scheds; k++) {
      const r = await this.runTestOnce(t, args, base + i * scheds + k);
      if (!r.ok) { r.schedule = k; return r; }
    }
    return { ok: true };
  }

  genArgs(props, rng, i, runs) {
    const size = 2 + Math.floor((28 * i) / Math.max(1, runs - 1)); // inputs grow over the runs
    rng.pool = new Map(); // values made so far in this run, so equal values come up often
    return props.map((p) => this.genValue(p.type, rng, size, 0));
  }

  // a random value of a type annotation
  genValue(s, rng, size, depth) {
    if (s.k === 'opt') return depth > 3 || rng.int(5) === 0 ? null : this.genValue(s.inner, rng, size, depth);
    if (s.k === 'union') return this.genValue(s.items[rng.int(s.items.length)], rng, size, depth);
    const T = s.mod.globals[s.idx], Ty = this.types;
    if (T === Ty.Int || T === Ty.Float || T === Ty.Num || T === Ty.Str) {
      // now and then repeat an earlier value: bugs hide where two values are equal
      const seen = rng.pool && rng.pool.get(T);
      if (seen && seen.length && rng.int(6) === 0) return seen[rng.int(seen.length)];
      const v = T === Ty.Int ? genInt(rng, size) : T === Ty.Float ? genFloat(rng, size) : T === Ty.Str ? genStr(rng, size) : rng.int(2) ? genInt(rng, size) : genFloat(rng, size);
      if (rng.pool) { if (!seen) rng.pool.set(T, [v]); else seen.push(v); }
      return v;
    }
    const len = () => (depth > 3 ? 0 : rng.int(Math.min(size, 12) + 1));
    const sub = (spec) => (spec ? this.genValue(spec, rng, Math.max(1, size >> 1), depth + 1) : genAny(rng, size));
    if (T === Ty.Bool) return rng.int(2) === 0;
    if (T === Ty.Nil) return null;
    if (T === Ty.Any) return genAny(rng, size);
    if (T === Ty.List) return Array.from({ length: len() }, () => sub(s.elem));
    if (T === Ty.Set) return new Set(Array.from({ length: len() }, () => keyOf(sub(s.elem))));
    if (T === Ty.Map) {
      const m = new Map();
      for (let n = len(); n > 0; n--) m.set(keyOf(s.key ? sub(s.key) : genStr(rng, 6)), sub(s.val));
      return m;
    }
    if (T instanceof StructType) {
      if (depth > 6) throw new FifError('TypeError', `cannot generate a ${T.name}: it contains itself with no way to stop (make that field optional, like ${T.name}?)`);
      return new Instance(T, T.fields.map((f) => (f.type ? this.genValue(f.type, rng, size, depth + 1) : genAny(rng, size))));
    }
    if (T instanceof EnumType) {
      const vs = [...T.variants.values()];
      const v = vs[rng.int(vs.length)];
      if (v.unit) return v.unit;
      return new EnumValue(v, v.fields.map((_, j) => (v.types && v.types[j] ? this.genValue(v.types[j], rng, size, depth + 1) : genAny(rng, size))));
    }
    throw new FifError('TypeError', `cannot generate values of type ${this.typeSpecStr(s)} for a test`);
  }

  // simpler values than v, simplest first
  *shrinks(v, s) {
    if (s.k === 'opt') { if (v !== null) { yield null; yield* this.shrinks(v, s.inner); } return; }
    if (s.k === 'union') { for (const it of s.items) if (this.checkType(v, it)) { yield* this.shrinks(v, it); return; } return; }
    const T = s.mod.globals[s.idx], Ty = this.types;
    if (T === Ty.Int) { yield* shrinkInt(v); return; }
    if (T === Ty.Float) { yield* shrinkFloat(v); return; }
    if (T === Ty.Num) { yield* (isInt(v) ? shrinkInt(v) : shrinkFloat(v)); return; }
    if (T === Ty.Str) { yield* shrinkStr(v); return; }
    if (T === Ty.Bool) { if (v === true) yield false; return; }
    if (T === Ty.List && Array.isArray(v)) { yield* this.shrinkList(v, s.elem); return; }
    if (T === Ty.Set && v instanceof Set) { for (const l of this.shrinkList([...v], s.elem)) yield new Set(l.map(keyOf)); return; }
    if (T === Ty.Map && v instanceof Map) {
      for (const ks of this.shrinkList([...v.keys()], null)) yield new Map(ks.map((k) => [k, v.get(k)]));
      if (s.val) for (const [k, x] of v) for (const c of this.shrinks(x, s.val)) { const m = new Map(v); m.set(k, c); yield m; }
      return;
    }
    if (T instanceof StructType && v instanceof Instance) {
      for (let i = 0; i < T.fields.length; i++) {
        if (!T.fields[i].type) continue;
        for (const c of this.shrinks(v.values[i], T.fields[i].type)) { const vals = v.values.slice(); vals[i] = c; yield new Instance(T, vals); }
      }
      return;
    }
    if (T instanceof EnumType && v instanceof EnumValue) {
      for (const u of T.variants.values()) { if (u === v.variant) break; if (u.unit) yield u.unit; } // an earlier plain variant is simpler
      const vt = v.variant.types;
      if (vt) {
        for (let i = 0; i < v.values.length; i++) {
          if (!vt[i]) continue;
          for (const c of this.shrinks(v.values[i], vt[i])) { const vals = v.values.slice(); vals[i] = c; yield new EnumValue(v.variant, vals); }
        }
      }
    }
  }

  *shrinkList(xs, elem) {
    if (!xs.length) return;
    yield [];
    if (xs.length > 1) { yield xs.slice(0, xs.length >> 1); yield xs.slice(xs.length >> 1); }
    for (let i = 0; i < xs.length && i < 40; i++) yield xs.slice(0, i).concat(xs.slice(i + 1));
    if (!elem) return;
    const seen = [];
    for (let i = 0; i < xs.length && i < 40; i++) {
      if (seen.some((y) => this.equals(y, xs[i]))) continue;
      seen.push(xs[i]);
      if (!xs.some((y, j) => j !== i && this.equals(y, xs[i]))) continue;
      for (const c of this.shrinks(xs[i], elem)) yield xs.map((y) => (this.equals(y, xs[i]) ? c : y));
    }
    for (let i = 0; i < xs.length && i < 40; i++) {
      for (const c of this.shrinks(xs[i], elem)) { const n = xs.slice(); n[i] = c; yield n; }
    }
  }
}

// ───────────── generated test inputs ─────────────
// a small seeded generator (mulberry32): the same seed gives the same inputs and schedules
function makeRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n) => Math.floor(next() * n) };
}

const EDGE_INTS = [0, 1, -1, 2, -2, 3, 10, -10, 100, -100, 255, 256, 1000, -1000, 65535, 2147483647, -2147483648];
const EDGE_FLOATS = [0, 1, -1, 0.5, -0.5, 0.1, 2.5, 1e-9, 1e9, -1e9, 3.141592653589793];
const STR_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,-_!?ابتثجحخدذرزسشصضطظعغفقكلمنهوي';

function genInt(rng, size) {
  const r = rng.int(20);
  if (r < 4) return EDGE_INTS[rng.int(EDGE_INTS.length)];
  if (r === 4) return norm((rng.int(2) ? 1n : -1n) * (2n ** 64n + BigInt(rng.int(1000)))); // now and then a big one
  const m = 3 + size * size;
  return rng.int(2 * m + 1) - m;
}

function genFloat(rng, size) {
  if (rng.int(5) === 0) return mkFloat(EDGE_FLOATS[rng.int(EDGE_FLOATS.length)]);
  const m = 3 + size * size;
  return mkFloat((rng.next() * 2 - 1) * m);
}

function genStr(rng, size) {
  if (rng.int(10) === 0) return '';
  let s = '';
  for (let n = rng.int(Math.min(size, 20) + 1); n > 0; n--) s += rng.int(40) === 0 ? '😀' : STR_CHARS[rng.int(STR_CHARS.length)];
  return s;
}

function genAny(rng, size) {
  switch (rng.int(5)) {
    case 0: return genInt(rng, size);
    case 1: return genStr(rng, size);
    case 2: return rng.int(2) === 0;
    case 3: return null;
    default: return genFloat(rng, size);
  }
}

// toward zero: 0, the positive twin, then halving jumps (n/2, 3n/4, …, n - 1)
function* shrinkInt(v) {
  if (v === 0) return;
  yield 0;
  const n = BigInt(v), neg = n < 0n, a = neg ? -n : n;
  if (neg) yield norm(a);
  for (let d = a / 2n; d >= 1n; d /= 2n) yield norm(neg ? d - a : a - d);
}

function* shrinkFloat(v) {
  const x = Number(v);
  if (x === 0) return;
  yield mkFloat(0);
  if (x < 0) yield mkFloat(-x);
  if (Math.trunc(x) !== x) yield mkFloat(Math.trunc(x));
  if (Math.abs(x) > 1e-3) yield mkFloat(x / 2);
}

function* shrinkStr(s) {
  const cs = Array.from(s);
  if (!cs.length) return;
  yield '';
  if (cs.length > 1) { yield cs.slice(0, cs.length >> 1).join(''); yield cs.slice(cs.length >> 1).join(''); }
  for (let i = 0; i < cs.length && i < 30; i++) yield cs.slice(0, i).concat(cs.slice(i + 1)).join('');
  for (let i = 0; i < cs.length && i < 30; i++) if (cs[i] !== 'a') { const c = cs.slice(); c[i] = 'a'; yield c.join(''); }
}

function levenshteinSmall(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 9;
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

module.exports = { VM, Fiber, Frame, ListIter, RangeIter, GenIter, ChanIter, numStr, ST: { ST_DONE, ST_BLOCKED, ST_BUDGET, ST_YIELD, ST_BOUNDARY, ST_DEAD } };

};
__mods['./trace'] = function (module, exports, require) {
// Time travel: record each line a program runs, with the values its variables had just before the line ran
const V = require('./values');
const {
  UNDEF, FloatW, Closure, Native, BoundMethod, StructType, EnumType, Variant, Trait, BuiltinType, Module,
  Instance, EnumValue, Range, typeName,
} = V;

const isCode = (v) => v instanceof Closure || v instanceof Native || v instanceof BoundMethod || v instanceof StructType ||
  v instanceof EnumType || v instanceof Variant || v instanceof Trait || v instanceof BuiltinType || v instanceof Module;
const IDENT_KEY = /^[\p{L}_][\p{L}\p{N}_]*$/u;

function numText(n) {
  if (typeof n === 'bigint') return n.toString();
  if (n !== n) return 'nan';
  if (n === Infinity) return 'inf';
  if (n === -Infinity) return '-inf';
  return Object.is(n, -0) ? '0' : String(n);
}

// a short text for a value; never runs fif code (a str() method could change the program)
function show(v, budget = 60) {
  const parts = [];
  let left = budget;
  const put = (s) => { if (left > 0) { parts.push(s); left -= s.length; } };
  const many = (open, items, each, close) => {
    put(open);
    let i = 0;
    for (const x of items) { if (left <= 0) break; if (i++) put(', '); each(x); }
    put(close);
  };
  const walk = (x, depth) => {
    if (left <= 0) return;
    if (x === null || x === undefined) return put('nil');
    switch (typeof x) {
      case 'string': return put(JSON.stringify(x));
      case 'boolean': return put(x ? 'true' : 'false');
      case 'number': case 'bigint': return put(numText(x));
    }
    if (x instanceof FloatW) return put(x.toString());
    if (depth > 3) return put('…');
    if (Array.isArray(x)) return many('[', x, (y) => walk(y, depth + 1), ']');
    if (x instanceof Set) return many('Set{', x, (y) => walk(y, depth + 1), '}');
    if (x instanceof Map) {
      return many('{', x, ([k, y]) => { if (typeof k === 'string' && IDENT_KEY.test(k)) put(k); else walk(k, depth + 1); put(': '); walk(y, depth + 1); }, '}');
    }
    if (x instanceof Instance) return many(`${x.type.name}(`, x.type.fields.map((f, i) => [f.name, x.values[i]]), ([n, y]) => { put(n + ': '); walk(y, depth + 1); }, ')');
    if (x instanceof EnumValue) { put(x.variant.name); if (x.values.length) many('(', x.values, (y) => walk(y, depth + 1), ')'); return; }
    if (x instanceof Range) return put(`${numText(x.start)}..${x.incl ? '=' : ''}${numText(x.end)}`);
    put(`<${typeName(x).toLowerCase()}>`);
  };
  walk(v, 0);
  const s = parts.join('');
  return s.length > budget ? s.slice(0, budget - 1) + '…' : s;
}

class Tracer {
  constructor(vm, module, file, limit) {
    this.vm = vm;
    this.module = module;
    this.file = file;
    this.limit = limit;
    this.steps = [];
    this.output = []; // { at, text }: printed while step at - 1 ran, so it shows from step at on
    this.truncated = false;
    this.lastFrame = null;
    this.lastIp = -1;
    this.lastLine = -1;
    this.frameIds = new WeakMap();
    this.nextFrame = 1;
  }

  attach() {
    const out = this.vm.out;
    this.vm.out = (s) => { this.output.push({ at: this.steps.length, text: s }); out(s); };
    this.restore = () => { this.vm.out = out; };
    this.vm.tracer = this;
  }

  detach() {
    this.vm.tracer = null;
    this.restore();
  }

  // before each instruction: a new step starts when the line changes, a loop goes round, or a call returns
  step(fiber, frame, ip) {
    const p = frame.closure.proto;
    if (frame === this.lastFrame && ip > this.lastIp && p.lines[ip] === this.lastLine) { this.lastIp = ip; return; }
    this.lastFrame = frame;
    this.lastIp = ip;
    this.lastLine = p.lines[ip];
    if (p.file !== this.file) return; // the standard library is not traced
    if (this.steps.length >= this.limit) { this.truncated = true; return; }
    let id = this.frameIds.get(frame);
    if (!id) { id = this.nextFrame++; this.frameIds.set(frame, id); }
    this.steps.push({ line: p.lines[ip], fn: p.name, frame: id, task: fiber.name, vars: this.snapshot(fiber, frame, ip) });
  }

  // after the run: one more step with the program's variables as the program left them
  finish() {
    const last = this.steps[this.steps.length - 1];
    this.steps.push({ line: last ? last.line : 1, fn: '', frame: 0, task: '', end: true, vars: this.snapshot(null, null, 0) });
  }

  // [name, value, where] for the locals in scope (innermost first), captured values, then the program's variables
  snapshot(fiber, frame, ip) {
    const vars = [], seen = new Set();
    const add = (name, v, where) => {
      if (!name || seen.has(name) || name[0] === '$' || v === UNDEF || v === undefined || isCode(v)) return;
      seen.add(name);
      vars.push([name, show(v), where]);
    };
    if (frame) {
      const p = frame.closure.proto, locals = p.debugLocals || [];
      for (let i = locals.length - 1; i >= 0; i--) {
        const d = locals[i];
        if (!d.hidden && ip >= d.from && ip < d.to) add(d.name, fiber.stack[frame.base + d.slot], 'local');
      }
      const names = p.upvalNames || [];
      for (let i = 0; i < names.length; i++) {
        const u = frame.closure.upvals[i];
        if (u) add(names[i], u.open ? u.stack[u.index] : u.value, 'captured');
      }
    }
    for (const [name, idx] of this.module.names) add(name, this.module.globals[idx], 'program');
    return vars;
  }
}

// Where did `name` get the value it has at step k? The latest earlier step (in the same call, for a local)
// that saw a different value is the line that changed it.
function lastChange(trace, k, name) {
  const steps = trace.steps, at = steps[k];
  if (!at) return null;
  const find = (s) => s.vars.find((x) => x[0] === name);
  const cur = find(at);
  if (!cur) return null;
  const local = cur[2] !== 'program';
  for (let j = k - 1; j >= 0; j--) {
    const s = steps[j];
    if (local && !at.end && s.frame !== at.frame) continue;
    const v = find(s);
    if (!v || v[1] !== cur[1]) return { step: j, line: s.line, from: v ? v[1] : null, to: cur[1] };
  }
  return null;
}

module.exports = { Tracer, lastChange, show };

};
__mods['./stdlib'] = function (module, exports, require) {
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
    for (const x of arr(xs)) acc = (typeof acc === 'number' && typeof x === 'number' && Number.isInteger(acc) && Number.isInteger(x) && Number.isSafeInteger(acc + x)) ? acc + x : vm.binop(25/*ADD*/, acc, x);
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
  method('Num', 'pow', (vm2, x, [y]) => vm.binop(31/*POW*/, x, y));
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
  method('List', 'product', (vm2, xs) => xs.reduce((a, b) => vm.binop(27/*MUL*/, a, b), 1));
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
    pow: (vm2, [a, b]) => vm.binop(31/*POW*/, a, b),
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

};
__mods['./prelude'] = function (module, exports, require) {
// The fif prelude: the part of the standard library that is written in fif itself.
module.exports = String.raw`
// ── Option and Result ──────────────────────────────────────────────

enum Option {
  Some(value)
  None

  fn unwrap(self) = match self {
    Some(v) => v
    None => throw Error("called unwrap() on None", "UnwrapError")
  }
  fn expect(self, msg) = match self {
    Some(v) => v
    None => throw Error(msg, "UnwrapError")
  }
  fn unwrap_or(self, default) = match self { Some(v) => v, None => default }
  fn unwrap_or_else(self, f) = match self { Some(v) => v, None => f() }
  fn map(self, f) = match self { Some(v) => Some(f(v)), None => None }
  fn and_then(self, f) = match self { Some(v) => f(v), None => None }
  fn filter(self, f) = match self {
    Some(v) if f(v) => self
    _ => None
  }
  fn ok_or(self, err) = match self { Some(v) => Ok(v), None => Err(err) }
  fn is_some(self) = self is Some
  fn is_none(self) = self is None
}

enum Result {
  Ok(value)
  Err(error)

  fn unwrap(self) = match self {
    Ok(v) => v
    Err(e) => throw Error("called unwrap() on Err({repr(e)})", "UnwrapError")
  }
  fn expect(self, msg) = match self {
    Ok(v) => v
    Err(e) => throw Error("{msg}: {e}", "UnwrapError")
  }
  fn unwrap_err(self) = match self {
    Err(e) => e
    Ok(v) => throw Error("called unwrap_err() on Ok({repr(v)})", "UnwrapError")
  }
  fn unwrap_or(self, default) = match self { Ok(v) => v, Err(_) => default }
  fn unwrap_or_else(self, f) = match self { Ok(v) => v, Err(e) => f(e) }
  fn map(self, f) = match self { Ok(v) => Ok(f(v)), Err(_) => self }
  fn map_err(self, f) = match self { Ok(_) => self, Err(e) => Err(f(e)) }
  fn and_then(self, f) = match self { Ok(v) => f(v), Err(_) => self }
  fn ok(self) = match self { Ok(v) => Some(v), Err(_) => None }
  fn is_ok(self) = self is Ok
  fn is_err(self) = self is Err
}

// ── functions over any iterable (List, Range, Str, Map, Set, Generator, ...) ──
// Written with for-loops, so callbacks may use await, channels and sleep.

fn map(xs, f) = [f(x) for x in xs]
fn filter(xs, f) = [x for x in xs if f(x)]
fn reject(xs, f) = [x for x in xs if not f(x)]

fn each(xs, f) {
  for x in xs { f(x) }
  nil
}

fn reduce(xs, f, ...init) {
  var acc = nil
  var started = false
  if len(init) > 0 {
    acc = init[0]
    started = true
  }
  for x in xs {
    if started { acc = f(acc, x) } else {
      acc = x
      started = true
    }
  }
  if not started { throw Error("reduce() of an empty sequence with no start value", "ValueError") }
  acc
}

fn fold(xs, init, f) {
  var acc = init
  for x in xs { acc = f(acc, x) }
  acc
}

fn find(xs, f) {
  for x in xs { if f(x) { return x } }
  nil
}

fn find_index(xs, f) {
  var i = 0
  for x in xs {
    if f(x) { return i }
    i += 1
  }
  nil
}

fn any(xs, f = nil) {
  for x in xs {
    let ok = if f == nil { x } else { f(x) }
    if ok { return true }
  }
  false
}

fn all(xs, f = nil) {
  for x in xs {
    let ok = if f == nil { x } else { f(x) }
    if not ok { return false }
  }
  true
}

fn count(xs, what) {
  let pred = if what is Fn { what } else { x => x == what }
  var n = 0
  for x in xs { if pred(x) { n += 1 } }
  n
}

fn flat_map(xs, f) {
  var out = []
  for x in xs { out.extend(f(x)) }
  out
}

fn take_while(xs, f) {
  var out = []
  for x in xs {
    if not f(x) { break }
    out.push(x)
  }
  out
}

fn drop_while(xs, f) {
  var out = []
  var dropping = true
  for x in xs {
    if dropping and f(x) { continue }
    dropping = false
    out.push(x)
  }
  out
}

fn partition(xs, f) {
  var yes = []
  var no = []
  for x in xs { if f(x) { yes.push(x) } else { no.push(x) } }
  [yes, no]
}

fn group_by(xs, f) {
  var groups = {}
  for x in xs {
    let k = f(x)
    if k in groups { groups[k].push(x) } else { groups[k] = [x] }
  }
  groups
}

fn count_by(xs, f) {
  var counts = {}
  for x in xs {
    let k = f(x)
    counts[k] = (counts[k] ?? 0) + 1
  }
  counts
}

fn min_by(xs, f) {
  var best = nil
  var best_key = nil
  var first = true
  for x in xs {
    let k = f(x)
    if first or k < best_key {
      best = x
      best_key = k
      first = false
    }
  }
  best
}

fn max_by(xs, f) {
  var best = nil
  var best_key = nil
  var first = true
  for x in xs {
    let k = f(x)
    if first or k > best_key {
      best = x
      best_key = k
      first = false
    }
  }
  best
}

fn sum_by(xs, f) = sum([f(x) for x in xs])

fn enumerate(xs, start = 0) {
  var i = start
  var out = []
  for x in xs {
    out.push([i, x])
    i += 1
  }
  out
}

fn zip(...seqs) {
  let lists = [list(s) for s in seqs]
  if len(lists) == 0 { return [] }
  let n = min([len(l) for l in lists])
  [[l[i] for l in lists] for i in 0..n]
}

fn times(n, f) {
  for i in 0..n { f(i) }
  nil
}

fn identity(x) = x
fn tap(x, f) {
  f(x)
  x
}
fn pipe(x, ...fs) = fold(fs, x, (acc, f) => f(acc))
fn compose(...fs) = x => fold(reversed(fs), x, (acc, f) => f(acc))

// cache a function's results by its arguments; works as a decorator: @memo
fn memo(f) {
  let cache = {}
  (...args) => {
    let key = repr(args)
    if key in cache { cache[key] } else {
      let v = f(...args)
      cache[key] = v
      v
    }
  }
}

// run f on every item concurrently and collect the results in order
fn parallel_map(xs, f) = await [spawn f(x) for x in xs]

// ── lazy pipelines on generators ──

impl Generator {
  fn map(self, f) {
    for x in self { yield f(x) }
  }
  fn filter(self, f) {
    for x in self { if f(x) { yield x } }
  }
  fn take(self, n) {
    if n <= 0 { return nil }
    var i = 0
    for x in self {
      yield x
      i += 1
      if i >= n { break }
    }
  }
  fn skip(self, n) {
    var i = 0
    for x in self {
      if i >= n { yield x }
      i += 1
    }
  }
  fn take_while(self, f) {
    for x in self {
      if not f(x) { break }
      yield x
    }
  }
  fn enumerate(self, start = 0) {
    var i = start
    for x in self {
      yield [i, x]
      i += 1
    }
  }
  fn to_list(self) = [x for x in self]
  fn first(self) {
    for x in self { return x }
    nil
  }
}

// ── Arabic names for common built-ins ──
let اطبع = print
let طول = len
let نوع = type
let مدى = range
let نص = str
let عدد = int
let قائمة = list
let ادخل = input
let مجموع = sum
let أصغر = min
let أكبر = max
let رتب = sorted
`;

};
__mods['./disasm'] = function (module, exports, require) {
// fif disassembler: shows the bytecode the compiler produced
const { OP, NAMES, NARGS } = require('./opcodes');
const V = require('./values');

const CONST_OPS = new Set([
  0/*CONST*/, 20/*GET_FIELD*/, 21/*SET_FIELD*/, 64/*CLOSURE*/, 88/*STRUCT*/, 92/*ENUM*/, 93/*TRAIT*/, 90/*METHOD*/, 87/*MATCH_FAIL*/,
  76/*FORMAT*/, 81/*TEST_HAS_FIELD*/, 83/*TEST_TYPE*/, 104/*TEST_REGISTER*/, 105/*IMPORT*/,
]);

function show(c) {
  if (c instanceof V.FnProto) return `<fn ${c.name}>`;
  if (typeof c === 'string') return JSON.stringify(c.length > 32 ? c.slice(0, 32) + '…' : c);
  if (c === null) return 'nil';
  if (c instanceof V.FloatW) return c.toString();
  if (typeof c === 'object') return c.k ? '<type>' : c.name ? `<${c.name}>` : '<data>';
  return String(c);
}

function disassemble(proto) {
  const out = [], seen = new Set();
  const visit = (p) => {
    if (seen.has(p)) return;
    seen.add(p);
    const info = [p.kind];
    if (p.nparams) info.push(`${p.nparams} param${p.nparams > 1 ? 's' : ''}`);
    if (p.hasRest) info.push('...rest');
    if (p.hasSelf) info.push('self');
    if (p.isGenerator) info.push('generator');
    if (p.upvals.length) info.push(`${p.upvals.length / 2} upvalue${p.upvals.length > 2 ? 's' : ''}`);
    out.push(`== ${p.name} (${info.join(', ')}) ==`);
    const code = p.code;
    for (let ip = 0; ip < code.length;) {
      const op = code[ip], n = NARGS[op], args = code.slice(ip + 1, ip + 1 + n);
      let note = '';
      if (CONST_OPS.has(op)) note = show(p.consts[args[0]]);
      else if (op === 61/*INVOKE*/ || op === 62/*INVOKE_KW*/) note = `.${p.consts[args[0]]}()`;
      else if (op === 59/*CALL_KW*/) note = `named: ${p.consts[args[1]].join(', ')}`;
      else if (op === 18/*CHECK_TYPE*/ || op === 103/*ASSERT_FAIL*/) note = show(p.consts[args[op === 18/*CHECK_TYPE*/ ? 1 : 0]]);
      out.push(`${String(ip).padStart(4, '0')}  L${String(p.lines[ip]).padEnd(4)} ${NAMES[op].padEnd(20)} ${args.join(' ').padEnd(8)}${note ? ' ; ' + note : ''}`.trimEnd());
      ip += 1 + n;
    }
    out.push('');
    for (const c of p.consts) if (c instanceof V.FnProto) visit(c);
  };
  visit(proto);
  return out.join('\n');
}

module.exports = { disassemble };

};
__mods['./index'] = function (module, exports, require) {
// fif public API
const V = require('./values');
const { VM } = require('./vm');
const { Parser } = require('./parser');
const { Compiler } = require('./compiler');
const stdlib = require('./stdlib');
const PRELUDE = require('./prelude');
const { disassemble } = require('./disasm');
const { Tracer, lastChange } = require('./trace');

const VERSION = '1.3.0';

function compileWith(vm, source, file, module, opts = {}) {
  const ast = new Parser(source, file).parseProgram();
  return new Compiler(vm, module, source, file, opts).compileProgram(ast);
}

function createVM(options = {}) {
  const vm = new VM(options);
  stdlib.install(vm);
  vm.compileSource = (src, file, module, opts) => compileWith(vm, src, file, module || new V.Module(file), opts);
  if (PRELUDE.trim()) {
    try {
      vm.runSync(compileWith(vm, PRELUDE, '<prelude>', vm.builtins, {}));
    } catch (e) {
      if (e instanceof V.FifThrow) throw new Error('fif prelude failed: ' + vm.formatError(e.value));
      if (e instanceof V.FifError) throw new Error('fif prelude failed: ' + formatCompileError(e, PRELUDE));
      throw e;
    }
  }
  if (stdlib.afterPrelude) stdlib.afterPrelude(vm);
  return vm;
}

function compile(source, file = '<main>', options = {}) {
  const vm = options.vm || createVM({ stdout: () => {} });
  return compileWith(vm, source, file, options.module || new V.Module(file), options);
}

function formatCompileError(e, source) {
  let s = `${e.kind}: ${e.message}`;
  if (e.line) {
    s += `\n  --> ${e.file || '<main>'}:${e.line}${e.col ? ':' + e.col : ''}`;
    const text = (source || '').split('\n')[e.line - 1];
    if (text !== undefined) {
      const num = String(e.line), pad = ' '.repeat(num.length);
      s += `\n${pad} |\n${num} | ${text}`;
      if (e.col) s += `\n${pad} | ${' '.repeat(Math.max(0, e.col - 1))}^`;
    }
  }
  return s;
}

async function run(source, options = {}) {
  const vm = options.vm || createVM(options);
  const file = options.file || '<main>';
  const mod = options.module || new V.Module(file);
  if (!options.module) vm.registerMain(file, mod);
  let proto;
  try {
    proto = compileWith(vm, source, file, mod, options);
  } catch (e) {
    if (e instanceof V.FifError) return { ok: false, compileError: true, error: e, errorText: formatCompileError(e, source), vm };
    throw e;
  }
  const r = await vm.runMain(proto);
  r.vm = vm;
  return r;
}

// Time travel: run the program and record each line it runs, with the values just before (see trace.js)
async function trace(source, options = {}) {
  const vm = options.vm || createVM(options);
  const file = options.file || '<main>';
  const mod = new V.Module(file);
  let proto;
  try {
    proto = compileWith(vm, source, file, mod, options);
  } catch (e) {
    if (e instanceof V.FifError) return { ok: false, compileError: true, error: e, errorText: formatCompileError(e, source), steps: [], output: [], truncated: false, vm };
    throw e;
  }
  const tracer = new Tracer(vm, mod, file, options.limit || 5000);
  tracer.attach();
  let r;
  try {
    r = await vm.runMain(proto);
  } finally {
    tracer.detach();
  }
  if (r.ok || r.exitCode !== undefined) tracer.finish();
  return { ...r, steps: tracer.steps, output: tracer.output, truncated: tracer.truncated, vm };
}

async function runTests(source, options = {}) {
  const vm = options.vm || createVM(options);
  const r = await run(source, Object.assign({}, options, { vm }));
  if (!r.ok) return { ok: false, errorText: r.errorText, results: [], passed: 0, failed: 1, vm };
  const results = await vm.runTests();
  const passed = results.filter((x) => x.ok).length;
  return { ok: passed === results.length, results, passed, failed: results.length - passed, vm };
}

function disassembleSource(source, file = '<main>') {
  return disassemble(compile(source, file));
}

module.exports = {
  VERSION, createVM, compile, run, runTests, trace, lastChange, formatCompileError, disassemble, disassembleSource,
  defineModule: stdlib.defineModule, Parser, Compiler, VM, values: V,
};

};
const fif = __req('./index');
if (typeof module === 'object' && module && module.exports) module.exports = fif;
else root.fif = fif;
})(typeof globalThis !== 'undefined' ? globalThis : this);
