'use strict';
// fif compiler: AST -> bytecode (FnProto)
const V = require('./values');
const { OP, NARGS, effectOf } = require('./opcodes');

const BIN = {
  '+': OP.ADD, '-': OP.SUB, '*': OP.MUL, '/': OP.DIV, '~/': OP.IDIV, '%': OP.MOD, '**': OP.POW,
  '&': OP.BAND, '|': OP.BOR, '^': OP.BXOR, '<<': OP.SHL, '>>': OP.SHR,
  '==': OP.EQ, '!=': OP.NE, '<': OP.LT, '<=': OP.LE, '>': OP.GT, '>=': OP.GE, 'in': OP.IN, 'not in': OP.NOT_IN,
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
    if (v === null) return this.emit(OP.NIL);
    if (v === true) return this.emit(OP.TRUE);
    if (v === false) return this.emit(OP.FALSE);
    return this.emit(OP.CONST, this.constant(v));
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
      this.emit(keepTop ? OP.POP_UNDER : OP.POPN, n);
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
      case 'local': return this.emit(OP.GET_LOCAL, r.slot);
      case 'upval': return this.emit(OP.GET_UPVAL, r.index);
      case 'global': return this.emit(OP.GET_GLOBAL, r.index);
      default: return this.emit(OP.GET_BUILTIN, r.index);
    }
  }
  emitSet(r, node) {
    switch (r.kind) {
      case 'local': return this.emit(OP.SET_LOCAL, r.slot);
      case 'upval': return this.emit(OP.SET_UPVAL, r.index);
      case 'global': return this.emit(OP.SET_GLOBAL, r.index);
      default: return this.fail(`cannot assign to the built-in '${r.info.name}'`, node, 'NameError');
    }
  }
  defineName(name, opts = {}) {
    if (this.isTopLevel()) {
      const gi = this.module.declare(name, !!opts.mutable);
      this.module.types[gi] = opts.type || null;
      this.emit(OP.DEF_GLOBAL, gi);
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
    if (!produced) this.emit(OP.NIL);
    this.emit(OP.RETURN);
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
      case 'ExprStmt': this.compileExpr(s.expr); this.emit(OP.POP); return;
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
        this.emit(OP.IMPORT, this.constant(s.path));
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
    this.emit(OP.STRUCT, this.constant(desc));
    const top = this.isTopLevel();
    const slot = top ? -1 : this.addLocal(s.name, {});
    if (!top) this.emit(OP.GET_LOCAL, slot);
    const params = s.fields.map((f) => ({ name: f.name, type: f.type, def: f.def, rest: false, pattern: null, line: f.line, col: f.col }));
    this.compileFunction({ params, body: { k: 'NewInstance', n: s.fields.length, line: s.line }, exprBody: true, line: s.line }, s.name, 'ctor');
    this.emit(OP.SET_CTOR);
    for (const m of s.methods) {
      this.compileFunction(m, `${s.name}.${m.name}`, 'method');
      this.emit(OP.METHOD, this.constant(m.name));
    }
    if (top) this.emit(OP.DEF_GLOBAL, this.module.declare(s.name, false));
    else this.emit(OP.POP);
  }

  compileEnum(s) {
    const desc = {
      name: s.name,
      variants: s.variants.map((v) => ({ name: v.name, fields: v.fields, types: v.types.map((t) => (t ? this.typeSpec(t) : null)) })),
    };
    this.emit(OP.ENUM, this.constant(desc));
    const method = (m) => { this.compileFunction(m, `${s.name}.${m.name}`, 'method'); this.emit(OP.METHOD, this.constant(m.name)); };
    if (this.isTopLevel()) {
      for (const m of s.methods) method(m);
      for (const v of s.variants) {
        this.emit(OP.DUP);
        this.emit(OP.GET_FIELD, this.constant(v.name));
        this.emit(OP.DEF_GLOBAL, this.module.declare(v.name, false));
      }
      this.emit(OP.DEF_GLOBAL, this.module.declare(s.name, false));
      return;
    }
    const slot = this.addLocal(s.name, {});
    for (const v of s.variants) {
      this.emit(OP.GET_LOCAL, slot);
      this.emit(OP.GET_FIELD, this.constant(v.name));
      this.addLocal(v.name, {});
    }
    for (const m of s.methods) { this.emit(OP.GET_LOCAL, slot); method(m); this.emit(OP.POP); }
  }

  compileTrait(s) {
    const required = s.methods.filter((m) => !m.body).map((m) => m.name);
    this.emit(OP.TRAIT, this.constant({ name: s.name, required }));
    const top = this.isTopLevel();
    const slot = top ? -1 : this.addLocal(s.name, {});
    for (const m of s.methods) {
      if (!m.body) continue;
      if (!top) this.emit(OP.GET_LOCAL, slot);
      this.compileFunction(m, `${s.name}.${m.name}`, 'method');
      this.emit(OP.METHOD, this.constant(m.name));
      if (!top) this.emit(OP.POP);
    }
    if (top) this.emit(OP.DEF_GLOBAL, this.module.declare(s.name, false));
  }

  compileImpl(s) {
    this.compileExpr(s.target);
    for (const m of s.methods) {
      this.compileFunction(m, `${s.target.name}.${m.name}`, 'method');
      this.emit(OP.METHOD, this.constant(m.name));
    }
    if (s.trait) { this.compileExpr(s.trait); this.emit(OP.IMPL_TRAIT); }
    this.emit(OP.POP);
  }

  compileDefer(s) {
    if (!this.fs.enclosing) this.fail("'defer' can only be used inside a function", s);
    const isBlock = s.body.k === 'Block';
    this.compileFunction({ params: [], body: s.body, exprBody: !isBlock, line: s.line }, '<defer>', 'lambda');
    this.emit(OP.DEFER);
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
    return this.emit(OP.CONST, this.constant(this.typeSpec(t)));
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
      this.emit(OP.NIL);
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
      if (s.value) this.compileExpr(s.value, false, p.name); else this.emit(OP.NIL);
      if (ts && s.value) this.emit(OP.CHECK_TYPE, this.constant(ts), this.constant(`variable '${p.name}'`));
      this.defineName(p.name, { mutable: s.mutable, type: ts });
      return;
    }
    if (p.k === 'PWild' && !p.type) { this.compileExpr(s.value); this.emit(OP.POP); return; }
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
      const ok = this.emit(OP.JUMP, 0);
      for (const j of fail) this.patch(j);
      this.emit(OP.GET_LOCAL, tmp);
      this.emit(OP.MATCH_FAIL, this.constant(p.src || 'the pattern'));
      this.patch(ok);
    }
    const binds = this.collectBinds(p, path);
    this.checkDupBinds(binds, p);
    for (const b of binds) {
      this.emitPath(b.path);
      if (top) this.emit(OP.DEF_GLOBAL, this.module.declare(b.name, mutable));
      else this.addLocal(b.name, { mutable });
    }
    if (top) { const l = this.fs.locals.pop(); if (l.dbg) l.dbg.to = this.fs.proto.code.length; this.emit(OP.POP); }
  }

  compileFnDecl(s) {
    const top = this.isTopLevel();
    const decos = s.decorators || [];
    for (const d of decos) this.compileExpr(d);
    this.compileFunction(s, s.name, 'fn');
    for (let i = 0; i < decos.length; i++) this.emit(OP.CALL, 1);
    if (top) this.emit(OP.DEF_GLOBAL, this.module.declare(s.name, false));
    else if (s._fs === this.fs && s._depth === this.fs.scopeDepth) { this.emit(OP.SET_LOCAL, s._slot); this.emit(OP.POP); }
    else this.addLocal(s.name, {});
  }

  compileTest(s) {
    const params = s.params || [];
    this.compileFunction({ params, body: s.body, exprBody: false, line: s.line }, `test "${s.name}"`, 'lambda');
    const info = { name: s.name, params: params.map((p) => ({ name: p.name, type: this.typeSpec(p.type) })), runs: s.runs, schedules: s.schedules, seed: s.seed };
    this.emit(OP.TEST_REGISTER, this.constant(info));
  }

  compileAssert(s) {
    const e = s.expr, srcK = this.constant(s.src);
    const sp0 = this.fs.sp;
    if (e.k === 'Binary' && ['==', '!=', '<', '<=', '>', '>=', 'in', 'not in'].includes(e.op)) {
      this.compileExpr(e.left);
      this.compileExpr(e.right);
      this.emit(OP.DUP2);
      this.emit(BIN[e.op]);
      const ok = this.emit(OP.JUMP_IF_TRUE, 0);
      if (s.msg) this.compileExpr(s.msg); else this.emit(OP.NIL);
      this.emit(OP.ASSERT_FAIL, srcK, 2);
      this.patch(ok);
      this.fs.sp = sp0 + 2;
      this.emit(OP.POPN, 2);
      return;
    }
    this.compileExpr(e);
    const ok = this.emit(OP.JUMP_IF_TRUE, 0);
    if (s.msg) this.compileExpr(s.msg); else this.emit(OP.NIL);
    this.emit(OP.ASSERT_FAIL, srcK, 0);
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
      const j = this.emit(OP.JUMP_IF_DEFINED, s, 0);
      this.line = prm.line || this.line;
      this.compileExpr(prm.def);
      this.emit(OP.SET_LOCAL, s);
      this.emit(OP.POP);
      this.patch(j + 1);
    }
    // run-time checked type annotations
    for (let i = first, s = 1; i < params.length; i++, s++) {
      const prm = params[i];
      if (!prm.type || prm.rest) continue;
      const ts = this.typeSpec(prm.type);
      this.emit(OP.CHECK_LOCAL, s, this.constant(ts), this.constant(`argument '${prm.name || '?'}' of ${name}()`));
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
        const ok = this.emit(OP.JUMP, 0);
        for (const j of fail) this.patch(j);
        this.emit(OP.GET_LOCAL, s);
        this.emit(OP.MATCH_FAIL, this.constant(prm.pattern.src || 'the parameter pattern'));
        this.patch(ok);
      }
      const binds = this.collectBinds(prm.pattern, path);
      this.checkDupBinds(binds, prm.pattern);
      for (const b of binds) { this.emitPath(b.path); this.addLocal(b.name, {}); }
    }
    this.line = node.line || this.line;
    if (node.exprBody) this.compileExpr(node.body, true);
    else this.compileFnBody(node.body);
    this.emit(OP.RETURN);
    this.fs = fs.enclosing;
    const ups = [];
    for (const u of fs.upvalues) ups.push(u.isLocal ? 1 : 0, u.index);
    proto.upvals = ups;
    this.emit(OP.CLOSURE, this.constant(proto));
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
    if (!produced) this.emit(OP.NIL);
    this.dropScopeLocals();
  }

  canTail() { return !!this.fs.enclosing && this.fs.tryDepth === 0 && !this.fs.proto.retType; }

  // ───────────── expressions ─────────────
  compileExpr(n, tail = false, hint = null) {
    if (n.line) this.line = n.line;
    switch (n.k) {
      case 'Num': return this.emitConst(n.float ? V.mkFloat(n.v) : n.v);
      case 'Str': return this.emitConst(n.v);
      case 'Bool': return this.emit(n.v ? OP.TRUE : OP.FALSE);
      case 'Nil': return this.emit(OP.NIL);
      case 'Interp': return this.compileInterp(n);
      case 'Ident': return this.emitGet(this.resolve(n.name, n));
      case 'List': return this.compileList(n);
      case 'MapLit': return this.compileMap(n);
      case 'ListComp': return this.compileListComp(n);
      case 'MapComp': return this.compileMapComp(n);
      case 'SetLit': case 'SetComp': {
        // a set is built as a list and handed to the builtin set()
        this.emit(OP.GET_BUILTIN, this.builtins.names.get('set'));
        if (n.k === 'SetLit') this.compileList(n); else this.compileListComp(n);
        return this.emit(OP.CALL, 1);
      }
      case 'Unary': return this.compileUnary(n);
      case 'Binary': this.compileExpr(n.left); this.compileExpr(n.right); return this.emit(BIN[n.op]);
      case 'Logical': return this.compileLogical(n);
      case 'Compare': return this.compileCompare(n);
      case 'Range': this.compileExpr(n.start); this.compileExpr(n.end); return this.emit(OP.BUILD_RANGE, n.inclusive ? 1 : 0);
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
        this.emit(OP.IS);
        if (n.negate) this.emit(OP.NOT);
        return;
      case 'Throw': {
        const sp0 = this.fs.sp;
        this.compileExpr(n.value);
        this.emit(OP.THROW);
        this.fs.sp = sp0 + 1;
        return;
      }
      case 'TryCatch': return this.compileTryCatch(n, tail);
      case 'TryResult': return this.compileTryResult(n);
      case 'Spawn': return this.compileSpawn(n);
      case 'Await': this.compileExpr(n.expr); return this.emit(OP.AWAIT);
      case 'Yield':
        if (!this.fs.enclosing) this.fail("'yield' can only be used inside a function", n);
        this.fs.proto.isGenerator = true;
        if (n.value) this.compileExpr(n.value); else this.emit(OP.NIL);
        return this.emit(OP.YIELD);
      case 'NewInstance':
        for (let i = 1; i <= n.n; i++) this.emit(OP.GET_LOCAL, i);
        return this.emit(OP.NEW_INSTANCE, n.n);
      default: return this.fail(`'${n.k}' is not supported yet`, n);
    }
  }

  compileTryCatch(n, tail) {
    const h = this.emit(OP.PUSH_HANDLER, 0);
    const sp0 = this.fs.sp;
    this.fs.tryDepth++;
    this.compileBlock(n.body, false);
    this.fs.tryDepth--;
    this.emit(OP.POP_HANDLER);
    const je = this.emit(OP.JUMP, 0);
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
    const h = this.emit(OP.PUSH_HANDLER, 0);
    const sp0 = this.fs.sp;
    this.emitGet(ok);
    this.fs.tryDepth++;
    this.compileExpr(n.expr);
    this.fs.tryDepth--;
    this.emit(OP.CALL, 1);
    this.emit(OP.POP_HANDLER);
    const je = this.emit(OP.JUMP, 0);
    this.patch(h);
    this.fs.sp = sp0 + 1;
    this.emitGet(err);
    this.emit(OP.SWAP);
    this.emit(OP.CALL, 1);
    this.patch(je);
  }

  compileSpawn(n) {
    if (n.body) {
      this.compileFunction({ params: [], body: n.body, exprBody: false, line: n.line }, '<spawn>', 'lambda');
      this.emit(OP.SPAWN, 0);
      return;
    }
    const c = n.call;
    if (c.k === 'Call' && !c.optional && !c.args.some((a) => a.k === 'Spread' || a.k === 'Named')) {
      this.compileExpr(c.callee);
      for (const a of c.args) this.compileExpr(a);
      this.emit(OP.SPAWN, c.args.length);
      return;
    }
    this.compileExpr(c);
    this.emit(OP.SPAWN, 0);
  }

  compileInterp(n) {
    let count = 0;
    for (const p of n.parts) {
      if (typeof p === 'string') this.emitConst(p);
      else {
        this.compileExpr(p.expr);
        if (p.spec) this.emit(OP.FORMAT, this.constant(p.spec));
      }
      count++;
    }
    if (count === 1 && typeof n.parts[0] === 'string') return;
    this.emit(OP.BUILD_STRING, count);
  }

  compileList(n) {
    if (!n.items.some((i) => i.k === 'Spread')) {
      for (const it of n.items) this.compileExpr(it);
      this.emit(OP.BUILD_LIST, n.items.length);
      return;
    }
    this.emit(OP.BUILD_LIST, 0);
    for (const it of n.items) {
      if (it.k === 'Spread') { this.compileExpr(it.expr); this.emit(OP.LIST_EXTEND); }
      else { this.compileExpr(it); this.emit(OP.LIST_APPEND); }
    }
  }

  compileMap(n) {
    if (!n.entries.some((e) => e.spread)) {
      for (const e of n.entries) { this.compileExpr(e.key); this.compileExpr(e.value, false, e.key.k === 'Str' ? e.key.v : null); }
      this.emit(OP.BUILD_MAP, n.entries.length);
      return;
    }
    this.emit(OP.BUILD_MAP, 0);
    for (const e of n.entries) {
      if (e.spread) { this.compileExpr(e.spread); this.emit(OP.MAP_MERGE); }
      else { this.compileExpr(e.key); this.compileExpr(e.value); this.emit(OP.MAP_INSERT); }
    }
  }

  compileListComp(n) {
    this.emit(OP.BUILD_LIST, 0);
    this.beginScope();
    const acc = this.addLocal('$acc');
    this.compileClauses(n.clauses, 0, () => { this.compileExpr(n.expr); this.emit(OP.APPEND_LOCAL, acc); });
    this.dropScopeLocals();
  }

  compileMapComp(n) {
    this.emit(OP.BUILD_MAP, 0);
    this.beginScope();
    const acc = this.addLocal('$acc');
    this.compileClauses(n.clauses, 0, () => { this.compileExpr(n.key); this.compileExpr(n.value); this.emit(OP.MAP_SET_LOCAL, acc); });
    this.dropScopeLocals();
  }

  compileClauses(clauses, i, body) {
    if (i === clauses.length) { body(); return; }
    const c = clauses[i];
    if (c.k === 'if') {
      this.compileExpr(c.cond);
      const j = this.emit(OP.JUMP_IF_FALSE, 0);
      this.compileClauses(clauses, i + 1, body);
      this.patch(j);
      return;
    }
    this.compileExpr(c.iter);
    this.emit(OP.ITER_INIT);
    this.beginScope();
    this.addLocal('$it');
    const start = this.here();
    const exit = this.emit(OP.ITER_NEXT, 0);
    this.beginScope();
    this.bindLoopVar(c.pattern);
    this.compileClauses(clauses, i + 1, body);
    this.endScope(false);
    this.emit(OP.LOOP, start);
    this.patch(exit);
    this.endScope(false);
  }

  compileUnary(n) {
    if (n.op === '-' && n.expr.k === 'Num') return this.emitConst(n.expr.float ? V.mkFloat(-n.expr.v) : -n.expr.v);
    this.compileExpr(n.expr);
    return this.emit(n.op === '-' ? OP.NEG : n.op === 'not' ? OP.NOT : OP.BNOT);
  }

  compileLogical(n) {
    this.compileExpr(n.left);
    const op = n.op === 'and' ? OP.JUMP_IF_FALSE_KEEP : n.op === 'or' ? OP.JUMP_IF_TRUE_KEEP : OP.JUMP_IF_NOT_NIL_KEEP;
    const j = this.emit(op, 0);
    this.compileExpr(n.right);
    this.patch(j);
  }

  // a < b < c  ==>  b and c are evaluated once, left to right, with short-circuit
  compileCompare(n) {
    const middles = n.operands.length - 2;
    this.beginScope();
    const temps = [];
    for (let i = 0; i < middles; i++) { this.emit(OP.NIL); temps.push(this.addLocal('$c')); }
    const base = this.fs.sp;
    const jumps = [];
    this.compileExpr(n.operands[0]);
    for (let i = 0; i < n.ops.length; i++) {
      if (i > 0) this.emit(OP.GET_LOCAL, temps[i - 1]);
      this.compileExpr(n.operands[i + 1]);
      if (i < middles) this.emit(OP.SET_LOCAL, temps[i]);
      this.emit(BIN[n.ops[i]]);
      if (i < n.ops.length - 1) jumps.push(this.emit(OP.JUMP_IF_FALSE_KEEP, 0));
    }
    for (const j of jumps) this.patch(j);
    this.fs.sp = base + 1;
    this.endScope(true);
  }

  compileIf(n, tail) {
    this.compileExpr(n.cond);
    const jf = this.emit(OP.JUMP_IF_FALSE, 0);
    const sp0 = this.fs.sp;
    this.compileBlock(n.then, tail);
    const je = this.emit(OP.JUMP, 0);
    this.patch(jf);
    this.fs.sp = sp0;
    if (n.else) this.compileElse(n.else, tail); else this.emit(OP.NIL);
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
    const je = this.emit(OP.JUMP, 0);
    for (const j of fail) this.patch(j);
    this.fs.sp = base;
    if (n.else) this.compileElse(n.else, tail); else this.emit(OP.NIL);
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
    if (!produced) this.emit(OP.NIL);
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
    this.emit(OP.LOOP, start);
    this.fs.loops.pop();
    for (const b of loop.breaks) this.patch(b);
    this.fs.sp = loop.sp + 1;
  }

  compileWhile(n) {
    const start = this.here();
    const sp0 = this.fs.sp;
    this.compileExpr(n.cond);
    const exit = this.emit(OP.JUMP_IF_FALSE, 0);
    const loop = this.pushLoop('while', start);
    this.compileBlockVoid(n.body);
    this.line = n.line;
    this.emit(OP.LOOP, start);
    this.fs.loops.pop();
    this.patch(exit);
    for (const b of loop.breaks) this.patch(b);
    this.fs.sp = sp0;
    this.emit(OP.NIL);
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
    this.emit(OP.LOOP, start);
    for (const j of fail) this.patch(j);
    this.fs.sp = sp0 + 1;
    this.emit(OP.POP);
    for (const b of loop.breaks) this.patch(b);
    this.fs.sp = sp0;
    this.emit(OP.NIL);
  }

  compileFor(n) {
    const sp0 = this.fs.sp;
    this.compileExpr(n.iter);
    this.emit(OP.ITER_INIT);
    this.beginScope();
    this.addLocal('$it');
    const start = this.here();
    const loop = this.pushLoop('for', start);
    const exit = this.emit(OP.ITER_NEXT, 0);
    this.beginScope();
    this.bindLoopVar(n.pattern);
    this.compileBlockVoid(n.body);
    this.line = n.line;
    this.endScope(false);
    this.emit(OP.LOOP, start);
    this.fs.loops.pop();
    this.patch(exit);
    for (const b of loop.breaks) this.patch(b);
    this.fs.sp = sp0 + 1;
    this.endScope(false);
    this.emit(OP.NIL);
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
      const ok = this.emit(OP.JUMP, 0);
      for (const j of fail) this.patch(j);
      this.emit(OP.GET_LOCAL, tmp);
      this.emit(OP.MATCH_FAIL, this.constant(p.src || 'the loop pattern'));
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
    for (let i = this.fs.tryDepth; i > loop.tryDepth; i--) this.emit(OP.POP_HANDLER);
    if (loop.kind === 'loop') {
      if (n.value) this.compileExpr(n.value); else this.emit(OP.NIL);
      const extra = this.fs.sp - 1 - loop.sp;
      if (extra > 0) this.emit(OP.POP_UNDER, extra);
    } else {
      if (n.value) this.fail("'break' with a value is only allowed inside 'loop { }'", n);
      const extra = this.fs.sp - loop.sp;
      if (extra > 0) this.emit(OP.POPN, extra);
    }
    loop.breaks.push(this.emit(OP.JUMP, 0));
    this.fs.sp = sp0 + 1;
  }

  compileContinue(n) {
    const loop = this.fs.loops[this.fs.loops.length - 1];
    if (!loop) this.fail("'continue' outside of a loop", n);
    const sp0 = this.fs.sp;
    for (let i = this.fs.tryDepth; i > loop.tryDepth; i--) this.emit(OP.POP_HANDLER);
    const extra = this.fs.sp - loop.sp;
    if (extra > 0) this.emit(OP.POPN, extra);
    this.emit(OP.LOOP, loop.start);
    this.fs.sp = sp0 + 1;
  }

  compileReturn(n) {
    const sp0 = this.fs.sp;
    if (n.value) this.compileExpr(n.value, true); else this.emit(OP.NIL);
    this.emit(OP.RETURN);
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
        if (arm.guard) { this.compileExpr(arm.guard); guard = this.emit(OP.JUMP_IF_FALSE, 0); }
        this.compileBody(arm.body, tail);
        this.endScope(true);
        ends.push(this.emit(OP.JUMP, 0));
        if (guard >= 0) {
          this.patch(guard);
          this.fs.sp = base + binds.length;
          if (binds.length) this.emit(OP.POPN, binds.length);
        }
        for (const j of fail) this.patch(j);
        this.fs.sp = base;
      }
    }
    this.emit(OP.GET_LOCAL, subj);
    this.emit(OP.MATCH_FAIL, this.constant(null));
    for (const j of ends) this.patch(j);
    this.fs.sp = base + 1;
    this.endScope(true);
  }

  sub(path, op, a, b) { return { slot: path.slot, steps: path.steps.concat([[op, a, b]]) }; }
  emitPath(path) {
    this.emit(OP.GET_LOCAL, path.slot);
    for (const [op, a, b] of path.steps) this.emit(op, a, b);
  }

  compileValuePath(path, node) {
    this.emitGet(this.resolve(path[0], node));
    for (let i = 1; i < path.length; i++) this.emit(OP.GET_FIELD, this.constant(path[i]));
  }

  compileTests(p, path, fail) {
    const jf = () => fail.push(this.emit(OP.JUMP_IF_FALSE, 0));
    switch (p.k) {
      case 'PWild': case 'PBind':
        if (p.type) { this.emitPath(path); this.emit(OP.TEST_TYPE, this.constant(this.typeSpec(p.type))); jf(); }
        return;
      case 'PLit':
        this.emitPath(path); this.emitConst(p.value); this.emit(OP.EQ); jf();
        return;
      case 'PRange':
        this.emitPath(path); this.emitConst(p.lo); this.emitConst(p.hi); this.emit(OP.TEST_RANGE, p.inclusive ? 1 : 0); jf();
        return;
      case 'PValue':
        this.emitPath(path); this.compileValuePath(p.path, p); this.emit(OP.TEST_TYPEVAL); jf();
        return;
      case 'PList': {
        const before = p.rest ? p.items.slice(0, p.rest.index) : p.items;
        const after = p.rest ? p.items.slice(p.rest.index) : [];
        this.emitPath(path); this.emit(OP.TEST_LIST, before.length + after.length, p.rest ? 1 : 0); jf();
        before.forEach((it, i) => this.compileTests(it, this.sub(path, OP.PATH_INDEX, i), fail));
        after.forEach((it, i) => this.compileTests(it, this.sub(path, OP.PATH_INDEX, i - after.length), fail));
        return;
      }
      case 'PMap':
        for (const e of p.entries) {
          const k = this.constant(e.key);
          this.emitPath(path); this.emit(OP.TEST_HAS_FIELD, k); jf();
          this.compileTests(e.pattern, this.sub(path, OP.GET_FIELD, k), fail);
        }
        return;
      case 'PCtor':
        this.emitPath(path); this.compileValuePath(p.path, p); this.emit(OP.TEST_TYPEVAL); jf();
        p.args.forEach((a, i) => this.compileTests(a, this.sub(path, OP.PATH_PAYLOAD, i), fail));
        for (const nm of p.named) {
          const k = this.constant(nm.name);
          this.emitPath(path); this.emit(OP.TEST_HAS_FIELD, k); jf();
          this.compileTests(nm.pattern, this.sub(path, OP.GET_FIELD, k), fail);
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
        before.forEach((it, i) => this.collectBinds(it, this.sub(path, OP.PATH_INDEX, i), out));
        if (p.rest && p.rest.name) out.push({ name: p.rest.name, path: this.sub(path, OP.PATH_REST, before.length, after.length) });
        after.forEach((it, i) => this.collectBinds(it, this.sub(path, OP.PATH_INDEX, i - after.length), out));
        break;
      }
      case 'PMap':
        for (const e of p.entries) this.collectBinds(e.pattern, this.sub(path, OP.GET_FIELD, this.constant(e.key)), out);
        break;
      case 'PCtor':
        p.args.forEach((a, i) => this.collectBinds(a, this.sub(path, OP.PATH_PAYLOAD, i), out));
        for (const nm of p.named) this.collectBinds(nm.pattern, this.sub(path, OP.GET_FIELD, this.constant(nm.name)), out);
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
        if (n.optional) jumps.push(this.emit(OP.JUMP_IF_NIL_KEEP, 0));
        this.emit(OP.GET_FIELD, this.constant(n.name));
        return;
      case 'Index':
        this.compileChainObj(n.obj, jumps);
        if (n.optional) jumps.push(this.emit(OP.JUMP_IF_NIL_KEEP, 0));
        this.compileExpr(n.index);
        this.emit(OP.GET_INDEX);
        return;
      case 'Slice': {
        this.compileChainObj(n.obj, jumps);
        if (n.optional) jumps.push(this.emit(OP.JUMP_IF_NIL_KEEP, 0));
        let flags = 0;
        if (n.start) { this.compileExpr(n.start); flags |= 1; }
        if (n.end) { this.compileExpr(n.end); flags |= 2; }
        if (n.step) { this.compileExpr(n.step); flags |= 4; }
        this.emit(OP.SLICE, flags);
        return;
      }
      case 'Try': {
        // value? : unwrap Ok/Some, otherwise return the Err/None from the current function
        this.compileChainObj(n.expr, jumps);
        const j = this.emit(OP.TRY_UNWRAP, 0);
        const sp1 = this.fs.sp;
        this.emit(OP.RETURN);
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
      if (f.optional) jumps.push(this.emit(OP.JUMP_IF_NIL_KEEP, 0));
      this.line = n.line || this.line;
      for (const a of positional) this.compileExpr(a);
      for (const a of named) this.compileExpr(a.expr);
      const nameK = this.constant(f.name);
      if (named.length) this.emit(OP.INVOKE_KW, nameK, args.length, this.constant(named.map((a) => a.name)));
      else this.emit(OP.INVOKE, nameK, args.length);
      return;
    }
    this.compileChainObj(n.callee, jumps);
    if (n.optional) jumps.push(this.emit(OP.JUMP_IF_NIL_KEEP, 0));
    this.line = n.line || this.line;
    if (spread) {
      if (named.length) this.fail('a call cannot mix ...spread with named arguments', n);
      this.emit(OP.BUILD_LIST, 0);
      for (const a of args) {
        if (a.k === 'Spread') { this.compileExpr(a.expr); this.emit(OP.LIST_EXTEND); }
        else { this.compileExpr(a); this.emit(OP.LIST_APPEND); }
      }
      this.emit(OP.CALL_LIST);
      return;
    }
    for (const a of positional) this.compileExpr(a);
    for (const a of named) this.compileExpr(a.expr);
    if (named.length) { this.emit(OP.CALL_KW, args.length, this.constant(named.map((a) => a.name))); return; }
    if (tail && this.canTail()) this.emit(OP.TAIL_CALL, args.length);
    else this.emit(OP.CALL, args.length);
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
      if (r.info.type) this.emit(OP.CHECK_TYPE, this.constant(r.info.type), this.constant(`variable '${t.name}'`));
      this.emitSet(r, t);
      return;
    }
    if (t.k === 'Field') {
      this.compileExpr(t.obj);
      if (binop !== null) { this.emit(OP.DUP); this.emit(OP.GET_FIELD, this.constant(t.name)); this.compileExpr(n.value); this.emit(binop); }
      else this.compileExpr(n.value);
      this.emit(OP.SET_FIELD, this.constant(t.name));
      return;
    }
    if (t.k === 'Index') {
      this.compileExpr(t.obj);
      this.compileExpr(t.index);
      if (binop !== null) { this.emit(OP.DUP2); this.emit(OP.GET_INDEX); this.compileExpr(n.value); this.emit(binop); }
      else this.compileExpr(n.value);
      this.emit(OP.SET_INDEX);
      return;
    }
    if (t.k === 'List') {
      this.compileExpr(n.value);
      this.beginScope();
      const tmp = this.addLocal('$a');
      this.emit(OP.GET_LOCAL, tmp);
      this.emit(OP.TEST_LIST, t.items.length, 0);
      const ok = this.emit(OP.JUMP_IF_TRUE, 0);
      this.emit(OP.GET_LOCAL, tmp);
      this.emit(OP.MATCH_FAIL, this.constant(`a list of ${t.items.length} items`));
      this.patch(ok);
      t.items.forEach((item, i) => {
        const load = () => { this.emit(OP.GET_LOCAL, tmp); this.emit(OP.PATH_INDEX, i); };
        if (item.k === 'Ident') {
          const r = this.resolve(item.name, item);
          this.checkMutable(r, item);
          load();
          if (r.info.type) this.emit(OP.CHECK_TYPE, this.constant(r.info.type), this.constant(`variable '${item.name}'`));
          this.emitSet(r, item);
        } else if (item.k === 'Field') {
          this.compileExpr(item.obj); load(); this.emit(OP.SET_FIELD, this.constant(item.name));
        } else {
          this.compileExpr(item.obj); this.compileExpr(item.index); load(); this.emit(OP.SET_INDEX);
        }
        this.emit(OP.POP);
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
