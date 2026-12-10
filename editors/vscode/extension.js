'use strict';
// fif for VS Code: errors as you type, and Run / Test / Stop for the open file
const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const fif = require('./fif.js');

let running = null; // the VM of the program that is running now

// a diagnostic under the word at (line, col), both counted from 1 as fif reports them
function diagnosticAt(doc, line, col, message) {
  const lines = doc.getText().split('\n');
  let l = Math.max(0, (line || 1) - 1), c = Math.max(0, (col || 1) - 1);
  if (l >= lines.length || (l > 0 && !lines[l].trim())) {
    // an error at the end of the file belongs to the last line that has code
    l = Math.min(l, lines.length - 1);
    while (l > 0 && !lines[l].trim()) l--;
    c = Math.max(0, lines[l].length - 1);
  }
  const text = lines[l] || '';
  const word = /^[\p{L}\p{N}_]+/u.exec(text.slice(c));
  const len = word ? word[0].length : 1;
  return new vscode.Diagnostic(new vscode.Range(l, c, l, c + len), message, vscode.DiagnosticSeverity.Error);
}

// the first line of this file named in an error's call trace, like "at f (/x/main.fif:7)"
function lineInFile(text, file) {
  const re = /\(([^()]+):(\d+)\)/g;
  for (let m; (m = re.exec(text || ''));) if (m[1] === file) return Number(m[2]);
  return 0;
}

// fs and os, as in the fif command line; relative paths start at the file's folder
function hostModules(vm, dir) {
  const err = (e) => new fif.values.FifError('IOError', e.message);
  const guard = (fn) => (...a) => { try { return fn(...a); } catch (e) { if (e instanceof fif.values.FifError) throw e; throw err(e); } };
  const at = (p) => path.resolve(dir, String(p));
  fif.defineModule(vm, 'fs', {
    read: guard((vm2, [p]) => fs.readFileSync(at(p), 'utf8')),
    write: guard((vm2, [p, text]) => { fs.writeFileSync(at(p), vm.toStr(text)); return null; }),
    append: guard((vm2, [p, text]) => { fs.appendFileSync(at(p), vm.toStr(text)); return null; }),
    exists: guard((vm2, [p]) => fs.existsSync(at(p))),
    list: guard((vm2, [p]) => fs.readdirSync(at(p === undefined ? '.' : p)).sort()),
    remove: guard((vm2, [p]) => { fs.rmSync(at(p), { force: true }); return null; }),
  });
  fif.defineModule(vm, 'os', {
    args: [],
    env: (vm2, [name]) => (process.env[String(name)] === undefined ? null : process.env[String(name)]),
    cwd: () => dir,
    platform: process.platform,
  });
}

function activate(context) {
  const diagnostics = vscode.languages.createDiagnosticCollection('fif');
  const output = vscode.window.createOutputChannel('fif');
  const checker = fif.createVM({ stdout: () => {} });
  const pending = new Map();

  // compile without running: syntax errors and unknown names show up while typing
  const check = (doc) => {
    if (!doc || doc.languageId !== 'fif') return;
    try {
      fif.compile(doc.getText(), { vm: checker, file: doc.fileName });
      diagnostics.set(doc.uri, []);
    } catch (e) {
      if (!e || !e.kind) return;
      diagnostics.set(doc.uri, [diagnosticAt(doc, e.line, e.col, `${e.kind}: ${e.message}`)]);
    }
  };
  const later = (doc) => {
    if (!doc || doc.languageId !== 'fif') return;
    clearTimeout(pending.get(doc.uri.fsPath));
    pending.set(doc.uri.fsPath, setTimeout(() => { pending.delete(doc.uri.fsPath); check(doc); }, 250));
  };

  async function runFile(mode) {
    const ed = vscode.window.activeTextEditor, doc = ed && ed.document;
    if (!doc || doc.languageId !== 'fif') { vscode.window.showWarningMessage('fif: open a .fif file first.'); return; }
    if (running) { vscode.window.showWarningMessage('fif: a program is already running. Use "fif: Stop the running program".'); return; }
    output.clear();
    output.show(true);
    const file = doc.fileName, dir = path.dirname(file);
    const vm = fif.createVM({
      stdout: (s) => output.append(s),
      stderr: (s) => output.append(s),
      stdin: () => { output.appendLine(`[input() needs a terminal: run "fif ${path.basename(file)}" there]`); return null; },
      readFile: (p) => fs.readFileSync(p, 'utf8'),
      resolvePath: (p, from) => path.resolve(from && !from.startsWith('<') ? path.dirname(from) : dir, p),
    });
    hostModules(vm, dir);
    running = vm;
    const t0 = Date.now();
    try {
      if (mode === 'test') {
        const r = await fif.runTests(doc.getText(), { vm, file });
        if (r.errorText) {
          output.appendLine(r.errorText);
          const line = r.error && r.error.line ? r.error.line : lineInFile(r.errorText, file);
          if (line) diagnostics.set(doc.uri, [diagnosticAt(doc, line, r.error && r.error.col, r.errorText.split('\n')[0])]);
          return;
        }
        const marks = [];
        for (const t of r.results) {
          if (t.ok) { output.appendLine(`✓ ${t.name}${t.detail ? ` (${t.detail})` : ''}`); continue; }
          output.appendLine(`✗ ${t.name}\n    ${t.error.split('\n').join('\n    ')}`);
          const line = lineInFile(t.error, file);
          if (line) marks.push(diagnosticAt(doc, line, 1, `test "${t.name}" failed: ${t.error.split('\n').find((x) => /Error|failed/.test(x)) || t.error.split('\n')[0]}`));
        }
        diagnostics.set(doc.uri, marks);
        output.appendLine(`\n${r.passed} passed, ${r.failed} failed`);
      } else {
        const r = await fif.run(doc.getText(), { vm, file });
        if (r.stopped) output.appendLine('\n[stopped]');
        else if (r.exitCode !== undefined) output.appendLine(`\n[exit code ${r.exitCode}]`);
        else if (!r.ok) {
          output.appendLine(`\n${r.errorText}`);
          const line = r.compileError ? r.error.line : lineInFile(r.errorText, file);
          if (line) diagnostics.set(doc.uri, [diagnosticAt(doc, line, r.compileError ? r.error.col : 1, r.errorText.split('\n')[0])]);
        } else output.appendLine(`\n[done in ${Date.now() - t0} ms]`);
      }
    } finally {
      running = null;
    }
  }

  context.subscriptions.push(
    diagnostics,
    output,
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidChangeTextDocument((e) => later(e.document)),
    vscode.workspace.onDidCloseTextDocument((doc) => diagnostics.delete(doc.uri)),
    vscode.commands.registerCommand('fif.run', () => runFile('run')),
    vscode.commands.registerCommand('fif.test', () => runFile('test')),
    vscode.commands.registerCommand('fif.stop', () => { if (running) running.stopped = true; }),
  );
  for (const doc of vscode.workspace.textDocuments) check(doc);
}

function deactivate() {
  if (running) running.stopped = true;
}

module.exports = { activate, deactivate };
