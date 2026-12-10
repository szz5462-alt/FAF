'use strict';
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
const OPSYM = { [OP.ADD]: '+', [OP.SUB]: '-', [OP.MUL]: '*', [OP.DIV]: '/', [OP.IDIV]: '~/', [OP.MOD]: '%', [OP.POW]: '**',
  [OP.BAND]: '&', [OP.BOR]: '|', [OP.BXOR]: '^', [OP.SHL]: '<<', [OP.SHR]: '>>' };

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
            case OP.CONST: stack[sp++] = consts[code[ip++]]; break;
            case OP.NIL: stack[sp++] = null; break;
            case OP.TRUE: stack[sp++] = true; break;
            case OP.FALSE: stack[sp++] = false; break;
            case OP.POP: sp--; break;
            case OP.POPN: {
              sp -= code[ip++];
              const open = fiber.open;
              if (open.length && open[open.length - 1].index >= sp) this.closeUpvalues(fiber, sp);
              break;
            }
            case OP.POP_UNDER: {
              const n = code[ip++], v = stack[sp - 1];
              sp -= n + 1;
              const open = fiber.open;
              if (open.length && open[open.length - 1].index >= sp) this.closeUpvalues(fiber, sp);
              stack[sp++] = v;
              break;
            }
            case OP.DUP: stack[sp] = stack[sp - 1]; sp++; break;
            case OP.DUP2: stack[sp] = stack[sp - 2]; stack[sp + 1] = stack[sp - 1]; sp += 2; break;
            case OP.SWAP: { const t = stack[sp - 1]; stack[sp - 1] = stack[sp - 2]; stack[sp - 2] = t; break; }
            case OP.GET_LOCAL: stack[sp++] = stack[base + code[ip++]]; break;
            case OP.SET_LOCAL: stack[base + code[ip++]] = stack[sp - 1]; break;
            case OP.GET_UPVAL: { const u = closure.upvals[code[ip++]]; stack[sp++] = u.open ? u.stack[u.index] : u.value; break; }
            case OP.SET_UPVAL: { const u = closure.upvals[code[ip++]]; if (u.open) u.stack[u.index] = stack[sp - 1]; else u.value = stack[sp - 1]; break; }
            case OP.GET_GLOBAL: {
              const v = globals[code[ip++]];
              if (v === UNDEF) throw this.undefinedGlobal(closure.proto.module, code[ip - 1]);
              stack[sp++] = v;
              break;
            }
            case OP.SET_GLOBAL: globals[code[ip++]] = stack[sp - 1]; break;
            case OP.DEF_GLOBAL: globals[code[ip++]] = stack[--sp]; break;
            case OP.GET_BUILTIN: {
              const v = this.builtins.globals[code[ip++]];
              if (v === UNDEF) throw this.undefinedGlobal(this.builtins, code[ip - 1]);
              stack[sp++] = v;
              break;
            }
            case OP.GET_FIELD: {
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.getField(stack[sp - 1], consts[code[ip++]]);
              break;
            }
            case OP.SET_FIELD: {
              const v = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              this.setField(stack[sp - 1], consts[code[ip++]], v);
              stack[sp - 1] = v;
              break;
            }
            case OP.GET_INDEX: {
              const idx = stack[--sp], obj = stack[sp - 1];
              if (Array.isArray(obj) && typeof idx === 'number' && idx >= 0 && idx < obj.length && (idx | 0) === idx) { stack[sp - 1] = obj[idx]; break; }
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.getIndex(obj, idx);
              break;
            }
            case OP.SET_INDEX: {
              const v = stack[--sp], idx = stack[--sp], obj = stack[sp - 1];
              if (Array.isArray(obj) && typeof idx === 'number' && idx >= 0 && idx < obj.length && (idx | 0) === idx) { obj[idx] = v; stack[sp - 1] = v; break; }
              frame.ip = ip; fiber.sp = sp;
              this.setIndex(obj, idx, v);
              stack[sp - 1] = v;
              break;
            }
            case OP.SLICE: {
              const flags = code[ip++];
              const step = flags & 4 ? stack[--sp] : null;
              const end = flags & 2 ? stack[--sp] : null;
              const start = flags & 1 ? stack[--sp] : null;
              stack[sp - 1] = this.slice(stack[sp - 1], start, end, step);
              break;
            }
            case OP.ADD: {
              const b = stack[--sp], a = stack[sp - 1];
              if (typeof a === 'number' && typeof b === 'number') { const r = a + b; if (r <= MAX_SAFE && r >= -MAX_SAFE && (!Number.isInteger(r) || (Number.isInteger(a) && Number.isInteger(b)))) { stack[sp - 1] = r; break; } }
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.binop(OP.ADD, a, b);
              break;
            }
            case OP.SUB: {
              const b = stack[--sp], a = stack[sp - 1];
              if (typeof a === 'number' && typeof b === 'number') { const r = a - b; if (r <= MAX_SAFE && r >= -MAX_SAFE && (!Number.isInteger(r) || (Number.isInteger(a) && Number.isInteger(b)))) { stack[sp - 1] = r; break; } }
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.binop(OP.SUB, a, b);
              break;
            }
            case OP.MUL: {
              const b = stack[--sp], a = stack[sp - 1];
              if (typeof a === 'number' && typeof b === 'number') { const r = a * b; if (r <= MAX_SAFE && r >= -MAX_SAFE && (!Number.isInteger(r) || (Number.isInteger(a) && Number.isInteger(b)))) { stack[sp - 1] = r; break; } }
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.binop(OP.MUL, a, b);
              break;
            }
            case OP.DIV: case OP.IDIV: case OP.MOD: case OP.POW:
            case OP.BAND: case OP.BOR: case OP.BXOR: case OP.SHL: case OP.SHR: {
              const op = code[ip - 1], b = stack[--sp], a = stack[sp - 1];
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.binop(op, a, b);
              break;
            }
            case OP.NEG: {
              const a = stack[sp - 1];
              if (typeof a === 'number') stack[sp - 1] = -a;
              else if (typeof a === 'bigint') stack[sp - 1] = norm(-a);
              else if (a instanceof FloatW) stack[sp - 1] = new FloatW(-a.v);
              else { frame.ip = ip; fiber.sp = sp; stack[sp - 1] = this.unaryOp('-', a); }
              break;
            }
            case OP.NOT: { const a = stack[sp - 1]; stack[sp - 1] = a === false || a === null; break; }
            case OP.BNOT: {
              const a = stack[sp - 1];
              if (!isInt(a)) throw new FifError('TypeError', `~ needs an Int, got ${typeName(a)}`);
              stack[sp - 1] = norm(~toBig(a));
              break;
            }
            case OP.EQ: case OP.NE: {
              const op = code[ip - 1], b = stack[--sp], a = stack[sp - 1];
              let r;
              if (a === b) r = true;
              else if ((typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) && !(a instanceof FloatW) && !(b instanceof FloatW)) {
                r = (typeof a === 'bigint' || typeof b === 'bigint') ? (isNum(a) && isNum(b) && a == b) : false; // eslint-disable-line eqeqeq
              } else { frame.ip = ip; fiber.sp = sp; r = this.equals(a, b); }
              stack[sp - 1] = op === OP.EQ ? r : !r;
              break;
            }
            case OP.LT: case OP.LE: case OP.GT: case OP.GE: {
              const op = code[ip - 1], b = stack[--sp], a = stack[sp - 1];
              let c;
              if (typeof a === 'number' && typeof b === 'number') c = a < b ? -1 : a > b ? 1 : a === b ? 0 : NaN;
              else { frame.ip = ip; fiber.sp = sp; c = this.compare(a, b); }
              stack[sp - 1] = op === OP.LT ? c < 0 : op === OP.LE ? c <= 0 : op === OP.GT ? c > 0 : c >= 0;
              break;
            }
            case OP.IN: case OP.NOT_IN: {
              const op = code[ip - 1], coll = stack[--sp], item = stack[sp - 1];
              frame.ip = ip; fiber.sp = sp;
              const r = this.contains(coll, item);
              stack[sp - 1] = op === OP.IN ? r : !r;
              break;
            }
            case OP.JUMP: ip = code[ip]; break;
            case OP.JUMP_IF_FALSE: { const v = stack[--sp]; if (v === false || v === null) ip = code[ip]; else ip++; break; }
            case OP.JUMP_IF_TRUE: { const v = stack[--sp]; if (v !== false && v !== null) ip = code[ip]; else ip++; break; }
            case OP.JUMP_IF_FALSE_KEEP: { const v = stack[sp - 1]; if (v === false || v === null) ip = code[ip]; else { ip++; sp--; } break; }
            case OP.JUMP_IF_TRUE_KEEP: { const v = stack[sp - 1]; if (v !== false && v !== null) ip = code[ip]; else { ip++; sp--; } break; }
            case OP.JUMP_IF_NIL_KEEP: { if (stack[sp - 1] === null) ip = code[ip]; else ip++; break; }
            case OP.JUMP_IF_NOT_NIL_KEEP: { if (stack[sp - 1] !== null) ip = code[ip]; else { ip++; sp--; } break; }
            case OP.JUMP_IF_DEFINED: { if (stack[base + code[ip]] !== UNDEF) ip = code[ip + 1]; else ip += 2; break; }
            case OP.LOOP: {
              ip = code[ip];
              if (--budget <= 0) {
                frame.ip = ip; fiber.sp = sp;
                if (!nested) return ST_BUDGET;
                budget = 1 << 20;
                this.checkDeadline();
              }
              break;
            }
            case OP.TAIL_CALL: {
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
            case OP.CALL: case OP.CALL_KW: case OP.CALL_LIST: case OP.INVOKE: case OP.INVOKE_KW: {
              const op = code[ip - 1];
              const start = ip - 1;
              let r;
              if (op === OP.CALL || op === OP.TAIL_CALL) {
                const argc = code[ip++];
                const callee = stack[sp - argc - 1];
                frame.ip = ip; fiber.sp = sp;
                r = callee instanceof Closure ? this.callClosure(fiber, callee, argc, null, false) : this.callValue(fiber, callee, argc, null, false);
              } else if (op === OP.CALL_KW) {
                const argc = code[ip++], kw = consts[code[ip++]];
                frame.ip = ip; fiber.sp = sp;
                r = this.callValue(fiber, stack[sp - argc - 1], argc, kw, false);
              } else if (op === OP.CALL_LIST) {
                frame.ip = ip; fiber.sp = sp;
                const args = this.toArray(stack[sp - 1]);
                sp--;
                for (let i = 0; i < args.length; i++) stack[sp++] = args[i];
                fiber.sp = sp;
                r = this.callValue(fiber, stack[sp - args.length - 1], args.length, null, false);
              } else {
                const name = consts[code[ip++]], argc = code[ip++];
                const kw = op === OP.INVOKE_KW ? consts[code[ip++]] : null;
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
                if (op === OP.CALL_LIST) throw new FifError('Error', 'a blocking function cannot be called with ...spread arguments');
                frame.ip = start;
                return ST_BLOCKED;
              }
              break;
            }
            case OP.CLOSURE: {
              const p = consts[code[ip++]], ups = p.upvals;
              const arr = new Array(ups.length >> 1);
              for (let i = 0, j = 0; i < ups.length; i += 2, j++) {
                arr[j] = ups[i] ? this.captureUpvalue(fiber, base + ups[i + 1]) : closure.upvals[ups[i + 1]];
              }
              stack[sp++] = new Closure(p, arr);
              break;
            }
            case OP.RETURN: {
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
            case OP.CHECK_TYPE: {
              const ts = consts[code[ip++]], ctx = consts[code[ip++]], v = stack[sp - 1];
              if (!this.checkType(v, ts, true)) { frame.ip = ip; fiber.sp = sp; throw this.typeError(ctx, ts, v); }
              break;
            }
            case OP.CHECK_LOCAL: {
              const v = stack[base + code[ip++]], ts = consts[code[ip++]], ctx = consts[code[ip++]];
              if (!this.checkType(v, ts, true)) { frame.ip = ip; fiber.sp = sp; throw this.typeError(ctx, ts, v); }
              break;
            }
            case OP.TEST_TYPE: { const ts = consts[code[ip++]]; stack[sp - 1] = this.checkType(stack[sp - 1], ts); break; }
            case OP.IS: { const T = stack[--sp]; stack[sp - 1] = this.isType(stack[sp - 1], T); break; }
            case OP.PATH_PAYLOAD: {
              const i = code[ip++], v = stack[sp - 1], vals = v.values;
              if (i >= vals.length) throw new FifError('MatchError', `the pattern has more fields than ${v instanceof EnumValue ? v.variant.name : v.type.name}`);
              stack[sp - 1] = vals[i];
              break;
            }
            case OP.STRUCT: { const d = consts[code[ip++]]; stack[sp++] = new StructType(d.name, d.fields); break; }
            case OP.SET_CTOR: { const c = stack[--sp], T = stack[sp - 1]; T.ctor = c; c.ownerType = T; break; }
            case OP.METHOD: { const name = consts[code[ip++]], m = stack[--sp]; this.addMethod(stack[sp - 1], name, m); break; }
            case OP.NEW_INSTANCE: {
              const n = code[ip++];
              const vals = stack.slice(sp - n, sp);
              sp -= n;
              stack[sp++] = new Instance(closure.ownerType, vals);
              break;
            }
            case OP.ENUM: { const d = consts[code[ip++]]; stack[sp++] = this.makeEnum(d); break; }
            case OP.TRAIT: { const d = consts[code[ip++]]; stack[sp++] = new Trait(d.name, d.required); break; }
            case OP.IMPL_TRAIT: { const tr = stack[--sp]; this.implTrait(stack[sp - 1], tr); break; }
            case OP.THROW: {
              let v = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              if (typeof v === 'string') v = this.makeError('Error', v, this.traceOf(fiber));
              else if (v instanceof Instance && v.type === this.errorType && Array.isArray(v.values[2]) && !v.values[2].length) v.values[2] = this.traceOf(fiber);
              throw new FifThrow(v);
            }
            case OP.PUSH_HANDLER: fiber.handlers.push({ frameIndex: frames.length - 1, sp, ip: code[ip++] }); break;
            case OP.POP_HANDLER: fiber.handlers.pop(); break;
            case OP.TRY_UNWRAP: {
              const v = stack[sp - 1];
              if (v instanceof EnumValue) {
                const vr = v.variant;
                if (vr === this.vOk || vr === this.vSome) { stack[sp - 1] = v.values[0]; ip = code[ip]; break; }
                if (vr === this.vErr || vr === this.vNone) { ip++; break; }
              } else if (v === null) { ip++; break; }
              frame.ip = ip; fiber.sp = sp;
              throw new FifError('TypeError', `the ? operator needs a Result or an Option, got ${typeName(v)}`);
            }
            case OP.SPAWN: {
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
            case OP.AWAIT: {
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
            case OP.YIELD: {
              if (!fiber.isGen) throw new FifError('Error', 'yield can only run inside a generator');
              const v = stack[sp - 1];
              stack[sp - 1] = null;
              frame.ip = ip; fiber.sp = sp;
              this.yielded = v;
              return ST_YIELD;
            }
            case OP.DEFER: { const c = stack[--sp]; (frame.defers || (frame.defers = [])).push(c); break; }
            case OP.IMPORT: {
              const p = consts[code[ip++]];
              frame.ip = ip; fiber.sp = sp;
              stack[sp++] = this.importModule(p, closure.proto.file);
              break;
            }
            case OP.BUILD_LIST: {
              const n = code[ip++];
              const arr = n ? stack.slice(sp - n, sp) : [];
              sp -= n;
              stack[sp++] = arr;
              break;
            }
            case OP.LIST_APPEND: { const v = stack[--sp]; stack[sp - 1].push(v); break; }
            case OP.LIST_EXTEND: {
              const v = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              const items = this.toArray(v);
              const list = stack[sp - 1];
              for (let i = 0; i < items.length; i++) list.push(items[i]);
              break;
            }
            case OP.APPEND_LOCAL: { const v = stack[--sp]; stack[base + code[ip++]].push(v); break; }
            case OP.BUILD_MAP: {
              const n = code[ip++], m = new Map();
              for (let i = sp - 2 * n; i < sp; i += 2) m.set(keyOf(stack[i]), stack[i + 1]);
              sp -= 2 * n;
              stack[sp++] = m;
              break;
            }
            case OP.MAP_INSERT: { const v = stack[--sp], k = stack[--sp]; stack[sp - 1].set(k, v); break; }
            case OP.MAP_MERGE: {
              const other = stack[--sp], m = stack[sp - 1];
              if (other instanceof Map) for (const [k, v] of other) m.set(k, v);
              else if (other instanceof Instance) other.type.fields.forEach((f, i) => m.set(f.name, other.values[i]));
              else if (other !== null) throw new FifError('TypeError', `cannot spread ${typeName(other)} into a map`);
              break;
            }
            case OP.MAP_SET_LOCAL: { const v = stack[--sp], k = stack[--sp]; stack[base + code[ip++]].set(keyOf(k), v); break; }
            case OP.BUILD_RANGE: {
              const incl = code[ip++], e = stack[--sp];
              stack[sp - 1] = this.makeRange(stack[sp - 1], e, incl === 1);
              break;
            }
            case OP.BUILD_STRING: {
              const n = code[ip++];
              frame.ip = ip; fiber.sp = sp;
              let s = '';
              for (let i = sp - n; i < sp; i++) { const v = stack[i]; s += typeof v === 'string' ? v : this.toStr(v); }
              sp -= n;
              stack[sp++] = s;
              break;
            }
            case OP.FORMAT: {
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.format(stack[sp - 1], consts[code[ip++]]);
              break;
            }
            case OP.ITER_INIT: {
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.makeIter(stack[sp - 1]);
              break;
            }
            case OP.ITER_NEXT: {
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
            case OP.TEST_LIST: {
              const n = code[ip++], atLeast = code[ip++], v = stack[sp - 1];
              stack[sp - 1] = Array.isArray(v) && (atLeast ? v.length >= n : v.length === n);
              break;
            }
            case OP.TEST_RANGE: {
              const incl = code[ip++], hi = stack[--sp], lo = stack[--sp], v = stack[sp - 1];
              const ok = (isNum(v) && isNum(lo) && isNum(hi)) || (typeof v === 'string' && typeof lo === 'string' && typeof hi === 'string');
              stack[sp - 1] = ok && v >= lo && (incl ? v <= hi : v < hi);
              break;
            }
            case OP.TEST_HAS_FIELD: {
              const k = consts[code[ip++]], v = stack[sp - 1];
              stack[sp - 1] = v instanceof Map ? v.has(k) : v instanceof Instance ? v.type.fieldIndex.has(k)
                : v instanceof EnumValue ? v.variant.fieldIndex.has(k) : false;
              break;
            }
            case OP.TEST_TYPEVAL: {
              const p = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              stack[sp - 1] = this.testTypeVal(stack[sp - 1], p);
              break;
            }
            case OP.PATH_INDEX: { const i = code[ip++], v = stack[sp - 1]; stack[sp - 1] = i >= 0 ? v[i] : v[v.length + i]; break; }
            case OP.PATH_REST: { const i = code[ip++], j = code[ip++], v = stack[sp - 1]; stack[sp - 1] = v.slice(i, v.length - j); break; }
            case OP.MATCH_FAIL: {
              const pat = consts[code[ip++]], v = stack[--sp];
              frame.ip = ip; fiber.sp = sp;
              throw new FifError('MatchError', pat === null ? `no match arm matches ${this.repr(v)}` : `${this.repr(v)} does not match ${pat}`);
            }
            case OP.ASSERT_FAIL: {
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
            case OP.TEST_REGISTER: {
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
      case OP.ADD:
        if (ta === 'string' && tb === 'string') return a + b;
        if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
        if (a instanceof Map && b instanceof Map) return new Map([...a, ...b]);
        if (a instanceof Set && b instanceof Set) return new Set([...a, ...b]);
        if (ta === 'string' || tb === 'string') {
          throw new FifError('TypeError', `cannot add ${typeName(a)} and ${typeName(b)} — use interpolation like "{a}{b}" or str(x)`);
        }
        break;
      case OP.SUB:
        if (a instanceof Set && b instanceof Set) return new Set([...a].filter((x) => !b.has(x)));
        break;
      case OP.MUL:
        if (ta === 'string' && isInt(b)) return a.repeat(Math.max(0, Number(b)));
        if (Array.isArray(a) && isInt(b)) { const out = []; for (let i = 0; i < b; i++) out.push(...a); return out; }
        if (isInt(a) && (tb === 'string' || Array.isArray(b))) return this.binop(op, b, a);
        break;
      case OP.BAND: if (a instanceof Set && b instanceof Set) return new Set([...a].filter((x) => b.has(x))); break;
      case OP.BOR: if (a instanceof Set && b instanceof Set) return new Set([...a, ...b]); break;
      case OP.BXOR:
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
      case OP.ADD: return mkFloat(a + b);
      case OP.SUB: return mkFloat(a - b);
      case OP.MUL: return mkFloat(a * b);
      case OP.DIV: if (b === 0) throw new FifError('ZeroDivisionError', 'division by zero'); return mkFloat(a / b);
      case OP.IDIV: if (b === 0) throw new FifError('ZeroDivisionError', 'division by zero'); return mkFloat(Math.floor(a / b));
      case OP.MOD: {
        if (b === 0) throw new FifError('ZeroDivisionError', 'modulo by zero');
        const r = a % b;
        return mkFloat(r !== 0 && (r < 0) !== (b < 0) ? r + b : r);
      }
      case OP.POW: return mkFloat(Math.pow(a, b));
      default: throw new FifError('TypeError', `${OPSYM[op]} needs Int operands`);
    }
  }

  // Int op Int, as JS numbers or BigInts; / always gives a Float
  intop(op, a, b) {
    if (typeof a === 'bigint' || typeof b === 'bigint') {
      if (op === OP.DIV) return mkFloat(Number(a) / Number(b));
      return this.bigop(op, toBig(a), toBig(b));
    }
    switch (op) {
      case OP.ADD: { const r = a + b; return Number.isSafeInteger(r) ? r : norm(BigInt(a) + BigInt(b)); }
      case OP.SUB: { const r = a - b; return Number.isSafeInteger(r) ? r : norm(BigInt(a) - BigInt(b)); }
      case OP.MUL: { const r = a * b; return Number.isSafeInteger(r) ? r : norm(BigInt(a) * BigInt(b)); }
      case OP.DIV: if (b === 0) throw new FifError('ZeroDivisionError', 'division by zero'); return mkFloat(a / b);
      case OP.IDIV: if (b === 0) throw new FifError('ZeroDivisionError', 'division by zero'); return this.bigop(op, BigInt(a), BigInt(b));
      case OP.MOD: {
        if (b === 0) throw new FifError('ZeroDivisionError', 'modulo by zero');
        const r = a % b;
        return r !== 0 && (r < 0) !== (b < 0) ? r + b : r;
      }
      case OP.POW: {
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
      case OP.ADD: return norm(x + y);
      case OP.SUB: return norm(x - y);
      case OP.MUL: return norm(x * y);
      case OP.IDIV: {
        if (y === 0n) throw new FifError('ZeroDivisionError', 'division by zero');
        let q = x / y;
        if (x % y !== 0n && (x < 0n) !== (y < 0n)) q -= 1n;
        return norm(q);
      }
      case OP.MOD: {
        if (y === 0n) throw new FifError('ZeroDivisionError', 'modulo by zero');
        let r = x % y;
        if (r !== 0n && (r < 0n) !== (y < 0n)) r += y;
        return norm(r);
      }
      case OP.POW:
        if (y < 0n) return mkFloat(Number(x) ** Number(y));
        if (y > 1000000n) throw new FifError('ValueError', 'exponent is too large');
        return norm(x ** y);
      case OP.BAND: return norm(x & y);
      case OP.BOR: return norm(x | y);
      case OP.BXOR: return norm(x ^ y);
      case OP.SHL: if (y > 100000n) throw new FifError('ValueError', 'shift is too large'); return norm(x << y);
      case OP.SHR: return norm(x >> y);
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
