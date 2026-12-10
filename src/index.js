'use strict';
// fif public API
const V = require('./values');
const { VM } = require('./vm');
const { Parser } = require('./parser');
const { Compiler } = require('./compiler');
const stdlib = require('./stdlib');
const PRELUDE = require('./prelude');
const { disassemble } = require('./disasm');

const VERSION = '1.2.0';

function compileWith(vm, source, file, module, opts = {}) {
  const ast = new Parser(source, file).parseProgram();
  return new Compiler(vm, module, source, file, opts).compileProgram(ast);
}

function createVM(options = {}) {
  const vm = new VM(options);
  stdlib.install(vm);
  vm.compileSource = (src, file, module, opts) => compileWith(vm, src, file, module || new V.Module(file), opts);
  if (PRELUDE.trim()) {
    try {
      vm.runSync(compileWith(vm, PRELUDE, '<prelude>', vm.builtins, {}));
    } catch (e) {
      if (e instanceof V.FifThrow) throw new Error('fif prelude failed: ' + vm.formatError(e.value));
      if (e instanceof V.FifError) throw new Error('fif prelude failed: ' + formatCompileError(e, PRELUDE));
      throw e;
    }
  }
  if (stdlib.afterPrelude) stdlib.afterPrelude(vm);
  return vm;
}

function compile(source, file = '<main>', options = {}) {
  const vm = options.vm || createVM({ stdout: () => {} });
  return compileWith(vm, source, file, options.module || new V.Module(file), options);
}

function formatCompileError(e, source) {
  let s = `${e.kind}: ${e.message}`;
  if (e.line) {
    s += `\n  --> ${e.file || '<main>'}:${e.line}${e.col ? ':' + e.col : ''}`;
    const text = (source || '').split('\n')[e.line - 1];
    if (text !== undefined) {
      const num = String(e.line), pad = ' '.repeat(num.length);
      s += `\n${pad} |\n${num} | ${text}`;
      if (e.col) s += `\n${pad} | ${' '.repeat(Math.max(0, e.col - 1))}^`;
    }
  }
  return s;
}

async function run(source, options = {}) {
  const vm = options.vm || createVM(options);
  const file = options.file || '<main>';
  const mod = options.module || new V.Module(file);
  if (!options.module) vm.registerMain(file, mod);
  let proto;
  try {
    proto = compileWith(vm, source, file, mod, options);
  } catch (e) {
    if (e instanceof V.FifError) return { ok: false, compileError: true, error: e, errorText: formatCompileError(e, source), vm };
    throw e;
  }
  const r = await vm.runMain(proto);
  r.vm = vm;
  return r;
}

async function runTests(source, options = {}) {
  const vm = options.vm || createVM(options);
  const r = await run(source, Object.assign({}, options, { vm }));
  if (!r.ok) return { ok: false, errorText: r.errorText, results: [], passed: 0, failed: 1, vm };
  const results = await vm.runTests();
  const passed = results.filter((x) => x.ok).length;
  return { ok: passed === results.length, results, passed, failed: results.length - passed, vm };
}

function disassembleSource(source, file = '<main>') {
  return disassemble(compile(source, file));
}

module.exports = {
  VERSION, createVM, compile, run, runTests, formatCompileError, disassemble, disassembleSource,
  defineModule: stdlib.defineModule, Parser, Compiler, VM, values: V,
};
