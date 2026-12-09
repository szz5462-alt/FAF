'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const fif = require('../../src/index');

const runFile = async (name) => {
  const file = path.join(__dirname, '..', name);
  return fif.runTests(fs.readFileSync(file, 'utf8'), { file, stdout: () => {} });
};

test('reassigning a let binding is a compile-time error', () => {
  assert.throws(() => fif.compile('let x = 1\nx = 2'),
    (e) => e.kind === 'NameError' && /declared with 'let'/.test(e.message) && e.line === 2);
});

test('an undefined variable is reported at compile time with a suggestion', () => {
  assert.throws(() => fif.compile('let total = 1\nprint(totl)'),
    (e) => e.kind === 'NameError' && /did you mean 'total'/.test(e.message));
});

test('break outside a loop is a compile-time error', () => {
  assert.throws(() => fif.compile('break'), (e) => /outside of a loop/.test(e.message));
});

test('print writes to the given stdout', async () => {
  let out = '';
  const r = await fif.run('print("hi", 1 + 2)', { stdout: (s) => { out += s; } });
  assert.equal(r.ok, true);
  assert.equal(out, 'hi 3\n');
});

test('a runtime error reports kind, message and line', async () => {
  const r = await fif.run('let xs = [1]\nlet y = xs[5]', { stdout: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.errorText, /IndexError/);
  assert.match(r.errorText, /:2\)/);
});

test('tests/core.fif passes', async () => {
  const r = await runFile('core.fif');
  const failed = r.results.filter((t) => !t.ok);
  assert.deepEqual(failed, []);
  assert.ok(r.passed >= 15, `only ${r.passed} tests ran`);
});
