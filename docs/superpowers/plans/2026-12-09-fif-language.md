# fif Language Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working programming language "fif": compiler to bytecode + stack VM, stdlib, CLI and a browser playground.

**Architecture:** `src/lexer.js` → `src/parser.js` (AST) → `src/compiler.js` (bytecode in `FnProto`) → `src/vm.js` (fibers, frames, upvalues, scheduler). Natives in `src/stdlib.js`; higher-order stdlib written in fif in `src/prelude.js`. `build.js` bundles everything into `dist/fif.js` (UMD) and `dist/playground.html`.

**Tech Stack:** Plain JavaScript (Node 22, no dependencies).

**Spec:** `docs/design.md`

## Global Constraints
- No npm dependencies; must run offline in Node 22 and in a modern browser.
- Blocks use braces; newlines end statements.
- Only `false` and `nil` are falsy.
- Playground is one self-contained HTML file.

## Review Focus
1. A method chain continued on the next line (`xs\n  .map(f)`) or `else` on its own line must parse as one statement.
2. An infinite loop in the playground must not freeze the page; Stop must work.
3. `await`/`recv`/`sleep` inside a callback called from native code must raise a clear error, not hang.
4. A syntax error inside `"{...}"` interpolation must report the right line and column.
5. Deep recursion must raise `StackOverflow`, and tail-recursive loops must not overflow at all.

---

### Task 1: Values, lexer, parser
**Files:** Create `src/values.js`, `src/lexer.js`, `src/parser.js`, `src/opcodes.js`
**Interfaces:**
- Produces: `new Lexer(src, file, line0, col0).tokenize() → Token[]` with `{t:'num'|'str'|'istr'|'id'|'kw'|'op'|'nl'|'eof', v, line, col, pos, end}`; `new Parser(src, file).parseProgram() → {k:'Program', stmts}`; `FifError(kind, message)` with `.line/.col/.file/.incomplete`.
- [ ] Lexer: numbers (`1_000`, `0xff`, `1e3`, big → BigInt), `"…{expr:spec}…"`, `'raw'`, triple quotes, `//` `/* */` `#` comments, Arabic keyword aliases, newline suppression inside `()`/`[]`, after operators, before `.x`/`|>`/`??`.
- [ ] Parser: precedence `?? < or < and < not < compare(chained) < |> < .. < | < ^ < & < shifts < + < * < unary < ** < postfix`; patterns; struct/enum/trait/impl; lambdas `x => e`, `(a, b) => e`.
- [ ] Verify: `node -e` smoke parse of every construct in docs/design.md.

### Task 2: Compiler + VM core
**Files:** Create `src/compiler.js`, `src/vm.js`, `src/index.js`
**Interfaces:**
- Produces: `createVM(opts) → VM`; `vm.compile(src, file, module, {strict}) → FnProto`; `vm.runMain(proto) → Promise<{ok, value, error, errorText}>`; `vm.callSync(fn, args)`; `fif.run(src, opts)`.
- [ ] Locals/upvalues/globals with compile-time undefined-name errors and "did you mean".
- [ ] if/match/loop/while/for/comprehensions as expressions; break-with-value; tail calls.
- [ ] Tests (fif, `tests/core.fif`): `assert fib(20) == 6765`, closures counter, `let` reassignment is a compile error, `2 ** 100 == 1267650600228229401496703205376`.

### Task 3: Types, errors, concurrency, generators
**Files:** Modify `src/compiler.js`, `src/vm.js`
- [ ] struct (immutable unless `var`), enum with payloads, trait + `impl Trait for T`, extension `impl Str {}`, operator methods `fn +(self, o)`.
- [ ] try/catch, `throw`, `try expr → Result`, `?`, `defer` (runs on return and on error), runtime-checked annotations incl. `List[Int]`, `Int?`, `A | B`.
- [ ] `spawn`, `await`, channels (buffered + unbuffered), `sleep`, deadlock detection, `yield` generators.
- [ ] Tests (`tests/types.fif`, `tests/errors.fif`, `tests/concurrency.fif`).

### Task 4: Stdlib and prelude
**Files:** Create `src/stdlib.js`, `src/prelude.js`
- [ ] Natives: print/len/type/str/int/float/range/min/max/sum/round/…; Str/List/Map/Set/Range/Num methods; modules `math`, `random` (seedable), `json`, `time`.
- [ ] Prelude in fif: `Error`, `Option`, `Result`, map/filter/reduce/… for any iterable, lazy `Generator` methods, `memo`, Arabic aliases.
- [ ] Tests (`tests/stdlib.fif`).

### Task 5: CLI, bundle, examples
**Files:** Create `bin/fif.js`, `build.js`, `examples/*.fif`, `tests/run.js`, `package.json`
- [ ] `fif file.fif`, `fif test file.fif`, `fif dis file.fif`, `fif -e code`, REPL with multi-line input.
- [ ] `node tests/run.js` runs all test files and every example (expected outputs in `examples/*.out`).

### Task 6: Playground, docs, package
**Files:** Create `playground/template.html`, `README.md`
- [ ] Editor with highlighting, examples menu, Run/Stop/Tests/Bytecode, output console, Arabic docs tab, mobile layout.
- [ ] README in Arabic; zip of the project.
