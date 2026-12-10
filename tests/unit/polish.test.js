'use strict';
// The eight small issues found in the first release review
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const fif = require('../../src/index');

const CLI = path.join(__dirname, '..', '..', 'bin', 'fif.js');
const out = async (src) => {
  let s = '';
  const r = await fif.run(src, { stdout: (x) => { s += x; } });
  assert.equal(r.ok, true, r.errorText);
  return s;
};

test('for k, v loops over pairs, in loops and comprehensions', async () => {
  assert.equal(
    await out('let m = {a: 1, b: 2}\nfor k, v in m { print(k, v) }\nfor i, x in ["x", "y"].enumerate() { print(i, x) }\nprint([k + str(v) for k, v in m])'),
    'a 1\nb 2\n0 x\n1 y\n["a1", "b2"]\n',
  );
});

test('set literals and set comprehensions', async () => {
  assert.equal(
    await out('let s = {1, 2, 2, 3}\nprint(s, type(s), {x % 3 for x in 1..=6}, {"a"}.len())\nlet a = 1\nlet b = 2\nprint({a, b}, {a, 5}, {})'),
    'Set{1, 2, 3} Set Set{1, 2, 0} 1\n{a: 1, b: 2} Set{1, 5} {}\n',
  );
  const r = await fif.run('print({a: 1, 5})', { stdout: () => {} });
  assert.match(r.errorText, /cannot mix/);
});

test('floats stay floats even when they are whole', async () => {
  assert.equal(
    await out('print(1.0, 4 / 2, 2.5 * 2, 7.0 ~/ 2, 7.0 % 2, 2.0 ** 2, -0.0, float(3), 1e21, 1.5e16, 0.5 + 0.5, 3 / 4)'),
    '1.0 2.0 5.0 3.0 1.0 4.0 -0.0 3.0 1e+21 1.5e+16 1.0 0.75\n',
  );
  assert.equal(
    await out('print(type(1.0), type(4 / 2), type(2), type(7 ~/ 2), 1.0 is Float, 1 is Float, 1.0 is Int, 2 is Num, 2.0 is Num)'),
    'Float Float Int Int true false false true true\n',
  );
  assert.equal(
    await out('print(1.0 == 1, 2.0 < 3, [1.0, 0.5].sorted(), max(2.0, 1), {1.0: "a"}[1], 1.0 in [1, 2], "{2.0:.2}", "{4 / 2}", -(2.0), (-2.0).abs(), math.sqrt(4))'),
    'true true [0.5, 1.0] 2.0 a true 2.00 2.0 -2.0 2.0 2.0\n',
  );
  assert.equal(
    await out('print(1e300 * 10, 2.0 ** 100, 10 ** 20, 2 ** 0.5, sum([1.5, 1.5]), [1, 2, 3].avg(), json.stringify([1.0, 2.5]))'),
    '1e+301 1.2676506002282294e+30 100000000000000000000 1.4142135623730951 3.0 2.0 [1,2.5]\n',
  );
  assert.equal(await out('fn half(x: Float) -> Float = x / 2\nprint(half(4), half(3.0))'), '2.0 1.5\n');
});

test('the REPL says when a name is not defined at all', () => {
  const r = spawnSync(process.execPath, [CLI], { input: 'let total = 1\ntotl + 1\n', encoding: 'utf8' });
  assert.match(r.stdout + r.stderr, /'totl' is not defined — did you mean 'total'\?/);
});

test('a circular import runs the main file once and names the cycle when it bites', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fif-cycle-'));
  fs.writeFileSync(path.join(dir, 'a.fif'), 'import "b.fif" as b\nprint("a runs")\nfn fa() = "A"\nprint(b.fb(), b.uses_a())\n');
  fs.writeFileSync(path.join(dir, 'b.fif'), 'import "a.fif" as a\nfn fb() = "B"\nfn uses_a() = a.fa()\n');
  const ok = spawnSync(process.execPath, [CLI, path.join(dir, 'a.fif')], { encoding: 'utf8' });
  assert.equal(ok.stderr, '');
  assert.equal(ok.stdout, 'a runs\nB A\n');

  fs.writeFileSync(path.join(dir, 'c.fif'), 'import "d.fif" as d\nfn fc() = "C"\n');
  fs.writeFileSync(path.join(dir, 'd.fif'), 'import "c.fif" as c\nprint(c.fc())\n');
  const bad = spawnSync(process.execPath, [CLI, path.join(dir, 'c.fif')], { encoding: 'utf8' });
  assert.match(bad.stderr, /still loading/);
  assert.match(bad.stderr, /circular import: c\.fif → d\.fif → c\.fif/);
});

test('Arabic impl reads نفذ سمة لـ نوع', async () => {
  assert.equal(
    await out('سمة مسمى { دالة اسم(self) }\nهيكل نقطة { x }\nنفذ مسمى لـ نقطة { دالة اسم(self) = "نقطة" }\nاطبع(نقطة(1).اسم())'),
    'نقطة\n',
  );
});

test('an unclosed brace in a string says how to write a literal brace', async () => {
  const r = await fif.run('print("{bad")', { stdout: () => {} });
  assert.equal(r.ok, false);
  assert.match(r.errorText, /\{\{/);
  assert.match(r.errorText, /single quotes/);
});

test('piping output into a command that stops reading ends quietly', () => {
  const cmd = `"${process.execPath}" "${CLI}" -e 'for i in 0..100000 { print(i) }' | head -1`;
  const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8' });
  assert.equal(r.stdout, '0\n');
  assert.equal(r.stderr, '');
});
