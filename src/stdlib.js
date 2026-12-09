'use strict';
// fif standard library: native functions, types and methods
const V = require('./values');
const { Native, BuiltinType, StructType, Instance, EnumValue, Range, Channel, Task, Generator, FifError, typeName } = V;

const isNum = (v) => typeof v === 'number' || typeof v === 'bigint';
const isInt = (v) => typeof v === 'bigint' || (typeof v === 'number' && Number.isInteger(v));

function install(vm) {
  const B = vm.builtins, T = vm.types;
  const def = (name, fn) => B.define(name, new Native(name, fn));
  const typ = (name, check, parent) => {
    const t = new BuiltinType(name, check, parent);
    T[name] = t;
    B.define(name, t);
    return t;
  };

  // ── types ──
  const Num = typ('Num', isNum);
  typ('Int', isInt, Num);
  typ('Float', isNum, Num);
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

  // ── Error ──
  const ErrorT = new StructType('Error', [
    { name: 'message', mutable: false, type: null },
    { name: 'kind', mutable: false, type: null },
    { name: 'trace', mutable: false, type: null },
  ]);
  ErrorT.ctor = new Native('Error', (vm2, args, kw) => {
    const message = kw && kw.has('message') ? kw.get('message') : args.length > 0 ? args[0] : '';
    const kind = kw && kw.has('kind') ? kw.get('kind') : args.length > 1 ? args[1] : 'Error';
    return new Instance(ErrorT, [message, kind, []]);
  });
  vm.errorType = ErrorT;
  B.define('Error', ErrorT);

  // ── core functions ──
  def('print', (vm2, args, kw) => {
    const sep = kw && kw.has('sep') ? vm.toStr(kw.get('sep')) : ' ';
    const end = kw && kw.has('end') ? vm.toStr(kw.get('end')) : '\n';
    vm.out(args.map((a) => vm.toStr(a)).join(sep) + end);
    return null;
  });
  def('len', (vm2, [x]) => length(vm, x));
  def('str', (vm2, [x]) => vm.toStr(x));
  def('repr', (vm2, [x]) => vm.repr(x));
  def('type', (vm2, [x]) => typeOf(vm, x));
  // ── concurrency ──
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
  const CH = T.Channel.natives;
  CH.set('send', (vm2, ch, [v]) => vm.chanSend(vm.current, ch, v));
  CH.set('recv', (vm2, ch) => vm.chanRecv(vm.current, ch));
  CH.set('close', (vm2, ch) => { vm.chanClose(ch); return null; });
  CH.set('len', (vm2, ch) => ch.buffer.length);
  CH.set('cap', (vm2, ch) => ch.cap);
  CH.set('is_closed', (vm2, ch) => ch.closed);
  T.Task.natives.set('is_done', (vm2, t) => t.done);

  def('range', (vm2, args) => {
    if (!args.length || !args.every(isNum)) throw new FifError('TypeError', 'range() needs 1 to 3 numbers');
    const [a, b, s] = args.length === 1 ? [0, args[0], 1] : [args[0], args[1], args.length > 2 ? args[2] : 1];
    if (Number(s) === 0) throw new FifError('ValueError', 'range() step cannot be 0');
    return new Range(Number(a), Number(b), Number(s), false);
  });
}

function length(vm, x) {
  if (typeof x === 'string') return /[\uD800-\uDFFF]/.test(x) ? Array.from(x).length : x.length;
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

module.exports = { install, afterPrelude, length, typeOf };
