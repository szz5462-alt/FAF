'use strict';
// The VS Code extension (editors/vscode), run against a simulated VS Code API
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const EXT = path.join(ROOT, 'editors', 'vscode');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VSIX = path.join(ROOT, 'dist', `fif-vscode-${pkg.version}.vsix`);
execFileSync(process.execPath, [path.join(ROOT, 'build.js')], { cwd: ROOT });

// the names stored in a zip's central directory
function zipNames(buf) {
  const names = [];
  for (let i = 0; i + 46 < buf.length; i++) {
    if (buf.readUInt32LE(i) !== 0x02014b50) continue;
    const n = buf.readUInt16LE(i + 28), extra = buf.readUInt16LE(i + 30), comment = buf.readUInt16LE(i + 32);
    names.push(buf.toString('utf8', i + 46, i + 46 + n));
    i += 45 + n + extra + comment;
  }
  return names;
}

function fakeVscode() {
  const diag = new Map(), commands = new Map(), out = [], on = { open: [], change: [], close: [] };
  class Range { constructor(sl, sc, el, ec) { Object.assign(this, { start: { line: sl, character: sc }, end: { line: el, character: ec } }); } }
  class Diagnostic { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } }
  const sub = (list) => (f) => { list.push(f); return { dispose() {} }; };
  const vscode = {
    Range, Diagnostic, DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
    languages: { createDiagnosticCollection: () => ({ set: (uri, d) => diag.set(uri.fsPath, d), delete: (uri) => diag.delete(uri.fsPath), dispose() {} }) },
    window: {
      activeTextEditor: null,
      createOutputChannel: () => ({ append: (s) => out.push(s), appendLine: (s) => out.push(s + '\n'), clear: () => { out.length = 0; }, show() {}, dispose() {} }),
      showWarningMessage: (m) => out.push(`[warning] ${m}\n`),
      showInformationMessage() {},
    },
    workspace: { textDocuments: [], onDidOpenTextDocument: sub(on.open), onDidChangeTextDocument: sub(on.change), onDidCloseTextDocument: sub(on.close) },
    commands: { registerCommand: (id, f) => { commands.set(id, f); return { dispose() {} }; } },
  };
  return { vscode, diag, commands, out, on };
}

const doc = (file, text) => ({ uri: { fsPath: file }, fileName: file, languageId: 'fif', getText: () => text });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function loadExtension() {
  const fake = fakeVscode();
  const load = Module._load;
  Module._load = function (req, ...rest) { return req === 'vscode' ? fake.vscode : load.call(this, req, ...rest); };
  try {
    delete require.cache[require.resolve(path.join(EXT, 'extension.js'))];
    const ext = require(path.join(EXT, 'extension.js'));
    ext.activate({ subscriptions: [] });
    return { ext, ...fake };
  } finally {
    Module._load = load;
  }
}

test('the build packs a VSIX with the manifest, grammar, settings and the bundled language', () => {
  const names = zipNames(fs.readFileSync(VSIX));
  for (const n of ['[Content_Types].xml', 'extension.vsixmanifest', 'extension/package.json', 'extension/extension.js', 'extension/fif.js',
    'extension/syntaxes/fif.tmLanguage.json', 'extension/language-configuration.json', 'extension/snippets/fif.json', 'extension/README.md', 'extension/LICENSE.txt']) {
    assert.ok(names.includes(n), `missing ${n} in ${names.join(', ')}`);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'package.json'), 'utf8'));
  assert.equal(manifest.version, pkg.version);
  assert.deepEqual(manifest.contributes.languages[0].extensions, ['.fif']);
  assert.equal(manifest.contributes.grammars[0].scopeName, 'source.fif');
  assert.deepEqual(manifest.contributes.commands.map((c) => c.command).sort(), ['fif.run', 'fif.stop', 'fif.test']);
});

test('the grammar compiles and knows English and Arabic keywords as whole words', () => {
  const g = JSON.parse(fs.readFileSync(path.join(EXT, 'syntaxes', 'fif.tmLanguage.json'), 'utf8'));
  const regexes = [];
  const walk = (x) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) { if (['match', 'begin', 'end'].includes(k)) regexes.push(v); else walk(v); } };
  walk(g);
  assert.ok(regexes.length > 10);
  for (const r of regexes) new RegExp(r, 'u');
  const kw = new RegExp(g.repository.keywords.patterns.map((p) => p.match).join('|'), 'u');
  for (const word of ['let', 'fn', 'match', 'ليكن', 'دالة', 'لكل', 'لـ']) assert.ok(kw.test(` ${word} `), word);
  assert.ok(!kw.test('letter') && !kw.test('ليكنون'), 'keywords are whole words');
});

test('errors are marked as you type, and cleared once fixed', async () => {
  const x = loadExtension();
  const file = path.join(os.tmpdir(), 'a.fif');
  x.on.open.forEach((f) => f(doc(file, 'let a = 1\nlet b = (a +\n')));
  const [d] = x.diag.get(file);
  assert.equal(d.range.start.line, 1);
  assert.match(d.message, /SyntaxError/);
  x.on.change.forEach((f) => f({ document: doc(file, 'let a = 1\nprint(totl)\nlet total = 2\n') }));
  await wait(400);
  assert.match(x.diag.get(file)[0].message, /'totl' is not defined — did you mean 'total'\?/);
  x.on.change.forEach((f) => f({ document: doc(file, 'let a = 1\n') }));
  await wait(400);
  assert.deepEqual(x.diag.get(file), []);
});

test('Run shows the output, Test marks a failing assert, and Stop ends an endless loop', async () => {
  const x = loadExtension();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fif-vscode-'));
  const file = path.join(dir, 'main.fif');
  fs.writeFileSync(path.join(dir, 'util.fif'), 'fn twice(x) = x * 2\n');
  x.vscode.window.activeTextEditor = { document: doc(file, 'import "util.fif" as u\nprint("hi", u.twice(21))\nfs.write("out.txt", "ok")\n') };
  await x.commands.get('fif.run')();
  assert.match(x.out.join(''), /hi 42/);
  assert.equal(fs.readFileSync(path.join(dir, 'out.txt'), 'utf8'), 'ok');

  x.vscode.window.activeTextEditor = { document: doc(file, 'test "fine" {\n  assert 1 == 1\n}\ntest "wrong" {\n  assert 2 + 2 == 5\n}\n') };
  await x.commands.get('fif.test')();
  const text = x.out.join('');
  assert.match(text, /✓ fine/);
  assert.match(text, /✗ wrong/);
  const failing = x.diag.get(file).find((d) => /wrong/.test(d.message));
  assert.equal(failing.range.start.line, 4);

  x.vscode.window.activeTextEditor = { document: doc(file, 'var i = 0\nloop { i += 1 }\n') };
  const running = x.commands.get('fif.run')();
  await wait(300);
  await x.commands.get('fif.stop')();
  await running;
  assert.match(x.out.join(''), /stopped/);
});
