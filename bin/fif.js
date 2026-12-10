#!/usr/bin/env node
'use strict';
// fif command line: run programs, run tests, show bytecode, or start the REPL
const fs = require('fs');
const path = require('path');
const fif = require('../src/index');

// `fif app.fif | head` closes the pipe early: stop quietly, as other command-line tools do
process.stdout.on('error', (e) => { if (e.code === 'EPIPE') process.exit(0); throw e; });

const USAGE = `fif ${fif.VERSION} — the fif programming language

Usage:
  fif                       start the interactive REPL
  fif FILE [args...]        run a program
  fif run FILE [args...]    run a program
  fif test FILE...          run the test blocks in files
  fif dis FILE | -e CODE    show the bytecode the compiler produces
  fif -e CODE [args...]     run code given on the command line
  fif --version | --help
`;

function readLineSync() {
  const buf = Buffer.alloc(1);
  const bytes = [];
  for (;;) {
    let n;
    try { n = fs.readSync(0, buf, 0, 1, null); } catch (e) {
      if (e.code === 'EAGAIN') continue;
      if (e.code === 'EOF') n = 0; else throw e;
    }
    if (n === 0) return bytes.length ? Buffer.from(bytes).toString('utf8') : null;
    if (buf[0] === 10) return Buffer.from(bytes).toString('utf8').replace(/\r$/, '');
    bytes.push(buf[0]);
  }
}

function ioError(e) { return new fif.values.FifError('IOError', e.message); }

function makeVM(scriptArgs) {
  const vm = fif.createVM({
    stdout: (s) => process.stdout.write(s),
    stderr: (s) => process.stderr.write(s),
    stdin: (prompt) => { if (prompt) process.stdout.write(prompt); return readLineSync(); },
    readFile: (p) => fs.readFileSync(p, 'utf8'),
    resolvePath: (p, from) => path.resolve(from && !from.startsWith('<') ? path.dirname(from) : process.cwd(), p),
  });
  const guard = (fn) => (...a) => { try { return fn(...a); } catch (e) { if (e instanceof fif.values.FifError) throw e; throw ioError(e); } };
  fif.defineModule(vm, 'fs', {
    read: guard((vm2, [p]) => fs.readFileSync(String(p), 'utf8')),
    write: guard((vm2, [p, text]) => { fs.writeFileSync(String(p), vm.toStr(text)); return null; }),
    append: guard((vm2, [p, text]) => { fs.appendFileSync(String(p), vm.toStr(text)); return null; }),
    exists: guard((vm2, [p]) => fs.existsSync(String(p))),
    list: guard((vm2, [p]) => fs.readdirSync(p === undefined ? '.' : String(p)).sort()),
    remove: guard((vm2, [p]) => { fs.rmSync(String(p), { force: true }); return null; }),
  });
  fif.defineModule(vm, 'os', {
    args: scriptArgs,
    env: (vm2, [name]) => (process.env[String(name)] === undefined ? null : process.env[String(name)]),
    cwd: () => process.cwd(),
    platform: process.platform,
  });
  return vm;
}

async function runSource(src, file, scriptArgs) {
  const vm = makeVM(scriptArgs);
  const r = await fif.run(src, { vm, file });
  if (r.exitCode !== undefined) return r.exitCode;
  if (!r.ok) { process.stderr.write(r.errorText + '\n'); return 1; }
  return 0;
}

function readSource(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) {
    process.stderr.write(`fif: cannot read ${file}: ${e.message}\n`);
    return null;
  }
}

async function runFile(file, scriptArgs) {
  if (!file) { process.stderr.write(USAGE); return 2; }
  const src = readSource(file);
  return src === null ? 1 : runSource(src, file, scriptArgs);
}

async function testFiles(files) {
  if (!files.length) { process.stderr.write('fif test: give one or more .fif files\n'); return 2; }
  let passed = 0, failed = 0;
  for (const file of files) {
    const src = readSource(file);
    if (src === null) { failed++; continue; }
    const r = await fif.runTests(src, { vm: makeVM([]), file });
    console.log(file);
    if (r.errorText) {
      failed++;
      console.log('  ✗ ' + r.errorText.split('\n').join('\n    '));
      continue;
    }
    for (const t of r.results) {
      if (t.ok) { passed++; console.log(`  ✓ ${t.name}${t.detail ? ` (${t.detail})` : ''}`); }
      else { failed++; console.log(`  ✗ ${t.name}\n      ${t.error.split('\n').join('\n      ')}`); }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  return failed ? 1 : 0;
}

function dis(args) {
  let src, file;
  if (args[0] === '-e') { src = args[1] || ''; file = '<eval>'; }
  else { file = args[0]; if (!file) { process.stderr.write(USAGE); return 2; } src = readSource(file); if (src === null) return 1; }
  try {
    process.stdout.write(fif.disassembleSource(src, file));
    return 0;
  } catch (e) {
    if (e instanceof fif.values.FifError) { process.stderr.write(fif.formatCompileError(e, src) + '\n'); return 1; }
    throw e;
  }
}

function repl() {
  return new Promise((resolve) => {
    const vm = makeVM([]);
    const mod = new fif.values.Module('<repl>');
    const tty = !!process.stdin.isTTY;
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout, terminal: tty });
    if (tty) console.log(`fif ${fif.VERSION} — write code and press Enter. Type .exit to quit.`);
    const prompt = (more) => { if (tty) { rl.setPrompt(more ? '...  ' : 'fif> '); rl.prompt(); } };
    let buffer = '', queue = [], busy = false, closed = false;
    const pump = async () => {
      if (busy) return;
      busy = true;
      while (queue.length) {
        const line = queue.shift();
        if (!buffer && (line.trim() === '.exit' || line.trim() === 'exit()')) { closed = true; queue = []; break; }
        buffer = buffer ? buffer + '\n' + line : line;
        if (!buffer.trim()) { buffer = ''; prompt(false); continue; }
        let proto;
        try {
          proto = vm.compileSource(buffer, '<repl>', mod, { strict: false });
        } catch (e) {
          if (e && e.incomplete) { prompt(true); continue; }
          if (!(e instanceof fif.values.FifError)) throw e;
          process.stderr.write(fif.formatCompileError(e, buffer) + '\n');
          buffer = '';
          prompt(false);
          continue;
        }
        buffer = '';
        const r = await vm.runMain(proto);
        if (r.exitCode !== undefined) { closed = true; queue = []; break; }
        if (r.ok) { if (r.value !== null && r.value !== undefined) process.stdout.write(vm.repr(r.value) + '\n'); }
        else process.stderr.write(r.errorText + '\n');
        prompt(false);
      }
      busy = false;
      if (closed) { rl.close(); resolve(0); }
    };
    rl.on('line', (line) => { queue.push(line); pump(); });
    rl.on('close', () => { closed = true; pump(); });
    prompt(false);
  });
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === 'repl') return repl();
  if (cmd === '--version' || cmd === '-v') { console.log(`fif ${fif.VERSION}`); return 0; }
  if (cmd === '--help' || cmd === '-h' || cmd === 'help') { process.stdout.write(USAGE); return 0; }
  if (cmd === '-e') {
    if (rest[0] === undefined) { process.stderr.write(USAGE); return 2; }
    return runSource(rest[0], '<eval>', rest.slice(1));
  }
  if (cmd === 'run') return runFile(rest[0], rest.slice(1));
  if (cmd === 'test') return testFiles(rest);
  if (cmd === 'dis') return dis(rest);
  return runFile(cmd, rest);
}

main(process.argv.slice(2)).then(
  (code) => { if (typeof code === 'number') process.exitCode = code; },
  (e) => { process.stderr.write(`fif: internal error: ${(e && e.stack) || e}\n`); process.exitCode = 1; },
);
