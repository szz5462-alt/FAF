# fif — design (approved 2026-12-09)

## Intent
A new, real, working programming language named **fif** that merges the best ideas of
many existing languages into one coherent design. The user chose the defaults
("you choose") for what it is used for first, so fif is a general-purpose scripting
language: algorithms, data processing, text, small tools, concurrency demos.

## Goals
- Actually runs: lexer → parser → compiler to bytecode → stack VM.
- Runs in the browser (playground usable from a phone) and in Node (CLI).
- Merges best-in-class features:
  - Python: readability, comprehensions, slicing, big integers that never overflow.
  - Rust: immutable by default (`let`/`var`), `match`, enums with data, `Result`/`Option` and `?`, everything is an expression, `impl`/traits.
  - Go: green threads (`spawn`), channels, deadlock detection.
  - Elixir/F#: pipe `|>`.
  - Kotlin/Swift: `?.`, `??`, string interpolation, named and default arguments.
  - TypeScript: optional type annotations, checked at run time.
  - Zig/Go: `defer`, inline `test` blocks.
  - Python generators (`yield`), lazy pipelines on generators.
  - D/Nim: uniform function call syntax (`x.f()` falls back to `f(x)`).
  - Optional Arabic keywords (`دالة`, `إذا`, `لكل` …) and Unicode identifiers.
- Friendly errors: line/column, source excerpt, "did you mean", stack traces.

## Non-goals
- Native machine-code backend or beating C/Rust on raw speed.
- Package manager, static type inference.

## Anti-goals
- A spec with no working implementation.
- Features that are listed but do not work.

## Constraints
- No network: no npm dependencies; pure JavaScript (Node 22 available).
- Playground must be one self-contained HTML page.

## Approaches considered
1. **Bytecode compiler + stack VM in JS (chosen).** Real-language architecture, explicit
   stacks allow green threads, preemption and a responsive browser page.
2. Tree-walking interpreter: simpler, but much slower and cannot suspend fibers.
3. Compile to native code: months of work, cannot run on a phone.

## Decisions
- Blocks use braces `{ }` (user's choice); newlines end statements.
- Only `false` and `nil` are falsy (Ruby/Lua/Elixir rule).
- One numeric tower: integers auto-promote to BigInt; `/` is true division, `~/` floor division.
- `{}` in expression position is a map literal; `do { }` is a block expression.
- Higher-order functions live in a prelude written in fif itself.
- Natives may call back into fif synchronously; blocking inside such callbacks is an error
  (same rule as Lua's "yield across a C-call boundary").

## Left to the builder
Exact stdlib surface, error wording, playground visual design, example programs.
