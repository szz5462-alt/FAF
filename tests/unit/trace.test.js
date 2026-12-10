'use strict';
// Time travel: fif.trace() records each line a program runs, with the values before it runs
const test = require('node:test');
const assert = require('node:assert/strict');
const fif = require('../../src/index');

const quiet = { stdout: () => {} };
const valueAt = (t, k, name) => { const v = t.steps[k].vars.find((x) => x[0] === name); return v ? v[1] : undefined; };
const outputAt = (t, k) => t.output.filter((o) => o.at <= k).map((o) => o.text).join('');

test('every line run is a step, loop rounds included, holding the values before the line runs', async () => {
  const t = await fif.trace('var total = 0\nfor i in 1..=3 {\n  total += i\n}\nprint(total)', quiet);
  assert.equal(t.ok, true, t.errorText);
  assert.equal(t.steps.filter((s) => s.line === 3).length, 3);
  const firstBody = t.steps.findIndex((s) => s.line === 3);
  assert.equal(valueAt(t, firstBody, 'total'), '0');
  assert.equal(valueAt(t, firstBody, 'i'), '1');
  const end = t.steps.length - 1;
  assert.equal(t.steps[end].end, true);
  assert.equal(valueAt(t, end, 'total'), '6');
});

test('output shows up once its line has run', async () => {
  const t = await fif.trace('print("a")\nprint("b")', quiet);
  const b = t.steps.findIndex((s) => s.line === 2);
  assert.equal(outputAt(t, b), 'a\n');
  assert.equal(outputAt(t, t.steps.length - 1), 'a\nb\n');
});

test('lastChange says which line gave a variable its value', async () => {
  const t = await fif.trace('var total = 0\nfor i in 1..=3 {\n  total += i\n}\nlet done = true', quiet);
  const why = fif.lastChange(t, t.steps.length - 1, 'total');
  assert.equal(why.line, 3);
  assert.equal(why.from, '3');
  assert.equal(why.to, '6');
  assert.equal(fif.lastChange(t, 0, 'total'), null);
});

test('inside a function the trace shows its locals and captured values, and skips the standard library', async () => {
  const t = await fif.trace('fn counter() {\n  var n = 0\n  fn bump(by) {\n    n += by\n    n\n  }\n  bump\n}\nlet c = counter()\nc(5)\nprint([1, 2].map(x => x * 2))', quiet);
  const inBump = t.steps.findIndex((s) => s.fn === 'bump' && s.line === 5);
  assert.ok(inBump > 0);
  assert.equal(valueAt(t, inBump, 'by'), '5');
  assert.equal(valueAt(t, inBump, 'n'), '5');
  assert.ok(t.steps.some((s) => s.fn === '<lambda>'));
  assert.ok(!t.steps.some((s) => s.fn === 'map'), 'the prelude is not traced');
});

test('a failing run ends on the failing line; a long run stops recording at the limit', async () => {
  const bad = await fif.trace('let xs = [1]\nprint(xs[5])', quiet);
  assert.equal(bad.ok, false);
  assert.match(bad.errorText, /IndexError/);
  assert.equal(bad.steps[bad.steps.length - 1].line, 2);
  const long = await fif.trace('var i = 0\nwhile i < 100000 {\n  i += 1\n}', { ...quiet, limit: 500 });
  assert.equal(long.ok, true);
  assert.equal(long.truncated, true);
  assert.equal(long.steps.length, 501);
  assert.equal(valueAt(long, 500, 'i'), '100000');
  const broken = await fif.trace('let x = (', quiet);
  assert.equal(broken.compileError, true);
  assert.deepEqual(broken.steps, []);
});
