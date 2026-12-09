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

for (const name of ['types.fif', 'errors.fif', 'concurrency.fif']) {
  test(`tests/${name} passes`, async () => {
    const r = await runFile(name);
    assert.equal(r.errorText, undefined);
    assert.deepEqual(r.results.filter((t) => !t.ok), []);
    assert.ok(r.passed > 5, `only ${r.passed} tests ran`);
  });
}

test('a program where every fiber waits forever reports a deadlock', async () => {
  const r = await fif.run('let ch = channel()\nch.recv()', { stdout: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.errorText, /Deadlock/);
});

test('waiting inside a str() method called from native code raises a clear error', async () => {
  const src = 'struct Slow {\n  fn str(self) {\n    sleep(1)\n    "slow"\n  }\n}\nprint(Slow())';
  const r = await fif.run(src, { stdout: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.errorText, /cannot wait here/);
});

test('an infinite loop can be stopped from the host', async () => {
  const vm = fif.createVM({ stdout: () => {} });
  setTimeout(() => { vm.stopped = true; }, 50);
  const r = await fif.run('var i = 0\nloop { i += 1 }', { vm });
  assert.equal(r.stopped, true);
});

test('tests/stdlib.fif passes', async () => {
  const r = await runFile('stdlib.fif');
  assert.equal(r.errorText, undefined);
  assert.deepEqual(r.results.filter((t) => !t.ok), []);
  assert.ok(r.passed >= 15, `only ${r.passed} tests ran`);
});

test('print supports sep and end', async () => {
  let out = '';
  await fif.run('print(1, 2, 3, sep: "-", end: "!")', { stdout: (s) => { out += s; } });
  assert.equal(out, '1-2-3!');
});
