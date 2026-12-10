'use strict';
// Tests that check themselves: generated inputs (test … for x: T) and explored schedules (test … schedules N)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const fif = require('../../src/index');

const CLI = path.join(__dirname, '..', '..', 'bin', 'fif.js');
const runT = (src) => fif.runTests(src, { stdout: () => {} });

test('a property test runs 100 generated inputs and passes', async () => {
  const r = await runT('test "reverse twice" for xs: List[Int] {\n  assert xs.reverse().reverse() == xs\n}');
  assert.equal(r.failed, 0, r.results[0].error);
  assert.equal(r.results[0].detail, '100 runs');
});

test('a failing property is shrunk to its smallest example and names a seed', async () => {
  const r = await runT('test "short lists" for xs: List[Int] {\n  assert xs.len() < 3\n}\ntest "small numbers" for n: Int {\n  assert n < 100\n}');
  assert.equal(r.failed, 2);
  assert.match(r.results[0].error, /xs = \[0, 0, 0\]/);
  assert.match(r.results[1].error, /n = 100\n/);
  assert.match(r.results[0].error, /replay with: seed \d+/);
});

test('a seed replays the same run, and two inputs shrink together', async () => {
  const src = 'test "t" for n: Int, s: Str seed 7 {\n  assert s.len() < 3 or n < 50\n}';
  const a = await runT(src), b = await runT(src);
  assert.equal(a.failed, 1);
  assert.equal(a.results[0].error, b.results[0].error);
  assert.match(a.results[0].error, /n = 50\n/);
  assert.match(a.results[0].error, /s = "aaa"\n/);
});

test('inputs are generated for structs, enums, maps, sets, optionals and unions', async () => {
  const types = 'struct Point {\n  x: Int\n  y: Int\n}\nenum Shape {\n  Circle(r: Int)\n  Square(side: Int)\n  Empty\n}\n';
  const ok = await runT(types + 'test "all kinds" for p: Point, s: Shape, m: Map[Str, Int], z: Set[Int], o: Int?, u: Int | Str, f: Float, b: Bool runs 60 {\n  assert p is Point and s is Shape and m is Map and z is Set\n  assert o == nil or o is Int\n  assert u is Int or u is Str\n  assert f is Float and b is Bool\n}');
  assert.equal(ok.failed, 0, ok.results[0].error);
  assert.equal(ok.results[0].detail, '60 runs');
  const bad = await runT(types + 'test "points" for p: Point {\n  assert p.x < 10\n}');
  assert.match(bad.results[0].error, /p = Point\(x: 10, y: 0\)/);
});

test('Arabic: اختبار … لكل … مرات', async () => {
  const r = await runT('اختبار "الجمع تبديلي" لكل س: Int, ص: Int مرات 50 {\n  تأكد س + ص == ص + س\n}');
  assert.equal(r.failed, 0, r.results[0].error);
  assert.equal(r.results[0].detail, '50 runs');
});

const race = '{\n  var count = 0\n  fn bump() {\n    let c = count\n    count = c + 1\n  }\n  await [spawn bump(), spawn bump()]\n  assert count == 2\n}';

test('schedules find a race that a normal run misses, and a seed replays it', async () => {
  const plain = await runT('test "race" ' + race);
  assert.equal(plain.failed, 0);
  const found = await runT('test "race" schedules 300 seed 1 ' + race);
  assert.equal(found.failed, 1);
  assert.match(found.results[0].error, /schedule \d+ of 300/);
  const seed = /replay with: seed (\d+)/.exec(found.results[0].error)[1];
  const again = await runT(`test "race" schedules 300 seed ${seed} ` + race);
  assert.equal(again.results[0].error, found.results[0].error);
});

test('a correct program passes every schedule, and sleep runs on a virtual clock', async () => {
  const t0 = Date.now();
  const r = await runT('fn sender(ch, i) {\n  sleep(1000)\n  ch.send(i)\n}\ntest "channel" schedules 200 {\n  let ch = channel()\n  for i in 1..=3 { spawn sender(ch, i) }\n  var total = 0\n  for _ in 1..=3 { total += ch.recv() }\n  assert total == 6\n}');
  assert.equal(r.failed, 0, r.results[0].error);
  assert.equal(r.results[0].detail, '200 schedules');
  assert.ok(Date.now() - t0 < 10000, 'sleep should not wait for real');
});

test('a schedule that deadlocks fails the test', async () => {
  const r = await runT('test "both wait" schedules 20 {\n  let a = channel()\n  let b = channel()\n  spawn {\n    a.recv()\n    b.send(1)\n  }\n  b.recv()\n  a.send(1)\n}');
  assert.equal(r.failed, 1);
  assert.match(r.results[0].error, /waiting forever/);
});

test('fif test prints how many runs and schedules each test checked', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fif-verified-'));
  const file = path.join(dir, 't.fif');
  fs.writeFileSync(file, 'test "plain" {\n  assert 1 == 1\n}\ntest "sum" for a: Int, b: Int {\n  assert a + b == b + a\n}\n');
  const r = spawnSync(process.execPath, [CLI, 'test', file], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /✓ plain\n/);
  assert.match(r.stdout, /✓ sum \(100 runs\)/);
});

test('equal values shrink together, in a list and across inputs', async () => {
  const r = await runT('test "unique" for xs: List[Int] {\n  assert xs.unique().len() == xs.len()\n}\ntest "differ" for a: Int, b: Int seed 3 {\n  assert a != b\n}');
  assert.match(r.results[0].error, /xs = \[0, 0\]\n/);
  assert.match(r.results[1].error, /a = 0\n  b = 0\n/);
  assert.doesNotMatch(r.results[0].error + r.results[1].error, /1 times/);
});
