'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const CLI = path.join(ROOT, 'bin', 'fif.js');
const fifCli = (args, input) => spawnSync(process.execPath, [CLI, ...args], { input, encoding: 'utf8', cwd: ROOT });

test('fif -e runs code', () => {
  const r = fifCli(['-e', 'print(1 + 1)']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '2\n');
});

test('fif FILE runs a file and fif test FILE runs its tests', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fif-'));
  const file = path.join(dir, 'a.fif');
  fs.writeFileSync(file, 'print("hello")\ntest "math" { assert 1 + 1 == 2 }\ntest "broken" { assert 1 == 2 }\n');
  const run = fifCli([file]);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'hello\n');
  const t = fifCli(['test', file]);
  assert.equal(t.status, 1);
  assert.match(t.stdout, /1 passed, 1 failed/);
});

test('a syntax error exits with status 1 and shows the line with a caret', () => {
  const r = fifCli(['-e', 'let x = (1 +']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /SyntaxError/);
  assert.match(r.stderr, /\^/);
});

test('import loads another file as a module', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fif-'));
  fs.writeFileSync(path.join(dir, 'utils.fif'), 'fn double(x) = x * 2\nlet name = "utils"\n');
  fs.writeFileSync(path.join(dir, 'main.fif'), 'import "utils.fif" as u\nprint(u.double(21), u.name)\n');
  const r = fifCli([path.join(dir, 'main.fif')]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '42 utils\n');
});

test('the CLI provides fs and os modules', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fif-'));
  const target = path.join(dir, 'note.txt');
  const r = fifCli(['-e', `fs.write(${JSON.stringify(target)}, "saved")\nprint(fs.read(${JSON.stringify(target)}), fs.exists(${JSON.stringify(target)}), os.args)`, 'x', 'y']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'saved true ["x", "y"]\n');
});

test('fif dis prints bytecode', () => {
  const r = fifCli(['dis', '-e', 'let x = 1 + 2']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /CONST/);
  assert.match(r.stdout, /DEF_GLOBAL/);
});

test('the REPL evaluates lines, keeps state and accepts multi-line input', () => {
  const r = fifCli([], 'let x = 2\nx * 21\nfn f() {\n  5\n}\nf()\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /42/);
  assert.match(r.stdout, /\b5\b/);
});

test('the bundled dist/fif.js works and has opcode numbers inlined', () => {
  execFileSync(process.execPath, [path.join(ROOT, 'build.js')], { cwd: ROOT });
  const bundle = path.join(ROOT, 'dist', 'fif.js');
  const src = fs.readFileSync(bundle, 'utf8');
  assert.doesNotMatch(src, /case OP\./);
  const out = execFileSync(process.execPath, ['-e', `require(${JSON.stringify(bundle)}).run('print([x * x for x in 1..=3])')`], { encoding: 'utf8' });
  assert.equal(out, '[1, 4, 9]\n');
});

test('node tests/run.js passes (all fif tests and examples)', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tests', 'run.js')], { encoding: 'utf8', cwd: ROOT });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
