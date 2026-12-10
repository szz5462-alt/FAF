'use strict';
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
