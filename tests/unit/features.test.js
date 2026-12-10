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

test('deep recursion through native callbacks raises a catchable StackOverflow', async () => {
  const deep = 'fn g(n) = [1, 2].sorted(key: x => g(n + 1))\n';
  const r = await fif.run(deep + 'print(g(0))', { stdout: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.errorText, /^StackOverflow/);

  let out = '';
  const r2 = await fif.run(deep + 'fn fib(n) = if n < 2 { n } else { fib(n - 1) + fib(n - 2) }\nprint(try { g(0) } catch e { e.kind })\nprint(fib(20))', { stdout: (s) => { out += s; } });
  assert.equal(r2.ok, true, r2.errorText);
  assert.equal(out, 'StackOverflow\n6765\n');

  const chain = 'struct Node {\n  next\n  fn str(self) = if self.next == nil { "." } else { "n" + str(self.next) }\n}\nvar n = Node(nil)\nfor i in 0..20000 { n = Node(n) }\nprint(n)';
  const r3 = await fif.run(chain, { stdout: () => {} });
  assert.equal(r3.ok, false);
  assert.match(r3.errorText, /^StackOverflow/);
});

test('an error in a spawned task that nothing awaited is reported', async () => {
  let out = '';
  const r = await fif.run('spawn { throw "boom" }\nsleep(10)\nprint("done")', { stdout: (s) => { out += s; } });
  assert.equal(out, 'done\n');
  assert.equal(r.ok, false);
  assert.match(r.errorText, /boom/);
  assert.match(r.errorText, /never awaited/);

  // a failure that the program awaits is the program's to handle: nothing extra is reported
  const r2 = await fif.run('let t = spawn { throw "boom" }\nprint(try await t)', { stdout: () => {} });
  assert.equal(r2.ok, true, r2.errorText);
});

test('a blocking method called through a bound method waits and resumes, also under spawn', async () => {
  let out = '';
  const src = 'let ch = channel()\nlet send = ch.send\nspawn { print("got", ch.recv()) }\nsend(5)\nlet t = spawn ch.send(6)\nprint("got", ch.recv())\nawait t';
  const r = await fif.run(src, { stdout: (s) => { out += s; } });
  assert.equal(r.ok, true, r.errorText);
  assert.equal(out, 'got 5\ngot 6\n');
});
