'use strict';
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
