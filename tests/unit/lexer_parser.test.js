'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Lexer } = require('../../src/lexer');
const { Parser } = require('../../src/parser');

const lex = (src) => new Lexer(src, 't.fif').tokenize();
const kinds = (src) => lex(src).map((t) => (t.t === 'op' || t.t === 'kw' ? t.v : t.t));
const parse = (src) => new Parser(src, 't.fif').parseProgram();
const expr = (src) => parse(src).stmts[0].expr;

test('numbers: underscores, hex, binary, exponent, big integers', () => {
  const vals = lex('1_000 0xff 0b101 1e3 2.5 12345678901234567890').filter((t) => t.t === 'num').map((t) => t.v);
  assert.deepEqual(vals, [1000, 255, 5, 1000, 2.5, 12345678901234567890n]);
});

test('a range after an integer is not a float', () => {
  assert.deepEqual(kinds('1..10'), ['num', '..', 'num', 'nl', 'eof']);
});

test('string interpolation keeps expression source and format spec', () => {
  const t = lex('"a {x:.2} b {f(y)}"')[0];
  assert.equal(t.t, 'istr');
  assert.equal(t.v[0], 'a ');
  assert.equal(t.v[1].src, 'x');
  assert.equal(t.v[1].spec, '.2');
  assert.equal(t.v[2], ' b ');
  assert.equal(t.v[3].src, 'f(y)');
});

test('single-quoted strings do not interpolate', () => {
  const t = lex("'{\"a\": 1}'")[0];
  assert.equal(t.t, 'str');
  assert.equal(t.v, '{"a": 1}');
});

test('Arabic keywords map to English keywords', () => {
  assert.deepEqual(kinds('دالة إذا لكل في صح'), ['fn', 'if', 'for', 'in', 'true', 'nl', 'eof']);
});

test('comments of all three styles are skipped', () => {
  assert.deepEqual(kinds('1 // a\n2 # b\n/* c /* nested */ */ 3'), ['num', 'nl', 'num', 'nl', 'num', 'nl', 'eof']);
});

test('no newline tokens inside parentheses or after a binary operator', () => {
  assert.deepEqual(kinds('f(1,\n2)\nx +\ny'), ['id', '(', 'num', ',', 'num', ')', 'nl', 'id', '+', 'id', 'nl', 'eof']);
});

test('a method chain on the next line continues the statement', () => {
  assert.deepEqual(kinds('xs\n  .map(f)\n  |> g'), ['id', '.', 'id', '(', 'id', ')', '|>', 'id', 'nl', 'eof']);
});

test('precedence: multiplication binds tighter than addition', () => {
  const e = expr('1 + 2 * 3');
  assert.equal(e.k, 'Binary');
  assert.equal(e.op, '+');
  assert.equal(e.right.op, '*');
});

test('pipe inserts the left side as the first argument', () => {
  const e = expr('x |> f(1)');
  assert.equal(e.k, 'Call');
  assert.equal(e.callee.name, 'f');
  assert.deepEqual(e.args.map((a) => a.name ?? a.v), ['x', 1]);
});

test('chained comparison parses as one Compare node', () => {
  const e = expr('a < b <= c');
  assert.equal(e.k, 'Compare');
  assert.deepEqual(e.ops, ['<', '<=']);
});

test('power is right associative and binds tighter than unary minus', () => {
  const e = expr('-2 ** 3 ** 2');
  assert.equal(e.k, 'Unary');
  assert.equal(e.expr.op, '**');
  assert.equal(e.expr.right.op, '**');
});

test('lambdas with one and many parameters', () => {
  assert.equal(expr('x => x * 2').k, 'Lambda');
  const e = expr('(a, b = 1) => a + b');
  assert.equal(e.k, 'Lambda');
  assert.equal(e.params.length, 2);
  assert.equal(e.params[1].def.v, 1);
});

test('else on its own line belongs to the if', () => {
  const e = expr('if a {\n 1\n}\nelse {\n 2\n}');
  assert.equal(e.k, 'If');
  assert.ok(e.else);
});

test('match arms with literal, range, list, constructor and guard patterns', () => {
  const e = expr('match v {\n 0 => "z",\n 1..=9 => "d",\n [h, ...t] => h,\n Some(x) if x > 0 => x,\n _ => nil\n}');
  assert.equal(e.k, 'Match');
  assert.deepEqual(e.arms.map((a) => a.pattern.k), ['PLit', 'PRange', 'PList', 'PCtor', 'PWild']);
  assert.ok(e.arms[3].guard);
});

test('a match guard ending in a name is not read as a lambda', () => {
  const e = expr('match p {\n Rect(w, h) if w == h => "square",\n P(a) if (a) => 1,\n _ => xs.map(x => x)\n}');
  assert.equal(e.arms[0].guard.k, 'Binary');
  assert.equal(e.arms[0].body.v, 'square');
  assert.equal(e.arms[1].body.v, 1);
  assert.equal(e.arms[2].body.args[0].k, 'Lambda');
});

test('struct, enum, trait and impl declarations', () => {
  const p = parse('struct P {\n x\n var y = 0\n fn len(self) = self.x\n}\nenum S { A, B(r) }\ntrait T { fn go(self) }\nimpl T for P { fn go(self) = 1 }');
  assert.deepEqual(p.stmts.map((s) => s.k), ['Struct', 'Enum', 'Trait', 'Impl']);
  assert.equal(p.stmts[0].fields[1].mutable, true);
  assert.deepEqual(p.stmts[1].variants.map((v) => v.fields.length), [0, 1]);
});

test('map literal in expression position, do-block for a block expression', () => {
  assert.equal(expr('{a: 1, "b": 2}').k, 'MapLit');
  assert.equal(expr('do { 1 }').k, 'Do');
});

test('a syntax error inside interpolation reports the right line and column', () => {
  assert.throws(() => parse('let a = 1\nprint("x = {a +}")'), (e) => e.kind === 'SyntaxError' && e.line === 2 && e.col >= 13);
});

test('unexpected end of input is marked incomplete (for the REPL)', () => {
  assert.throws(() => parse('fn f() {'), (e) => e.incomplete === true);
});
