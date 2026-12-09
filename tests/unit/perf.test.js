'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fif = require('../../src/index');

// Guards against slow opcode dispatch (a dictionary-mode opcode table made this 10x slower).
test('a million-iteration loop runs in well under a second', async () => {
  const t = Date.now();
  const r = await fif.run('var s = 0\nfor i in 0..1000000 { s += i }\ns', { stdout: () => {} });
  const ms = Date.now() - t;
  assert.equal(r.ok, true);
  assert.equal(r.value, 499999500000);
  assert.ok(ms < 900, `took ${ms} ms`);
});
