'use strict';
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
