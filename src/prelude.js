'use strict';
// The fif prelude: the part of the standard library that is written in fif itself.
module.exports = String.raw`
// ── Option and Result ──────────────────────────────────────────────

enum Option {
  Some(value)
  None

  fn unwrap(self) = match self {
    Some(v) => v
    None => throw Error("called unwrap() on None", "UnwrapError")
  }
  fn expect(self, msg) = match self {
    Some(v) => v
    None => throw Error(msg, "UnwrapError")
  }
  fn unwrap_or(self, default) = match self { Some(v) => v, None => default }
  fn unwrap_or_else(self, f) = match self { Some(v) => v, None => f() }
  fn map(self, f) = match self { Some(v) => Some(f(v)), None => None }
  fn and_then(self, f) = match self { Some(v) => f(v), None => None }
  fn filter(self, f) = match self {
    Some(v) if f(v) => self
    _ => None
  }
  fn ok_or(self, err) = match self { Some(v) => Ok(v), None => Err(err) }
  fn is_some(self) = self is Some
  fn is_none(self) = self is None
}

enum Result {
  Ok(value)
  Err(error)

  fn unwrap(self) = match self {
    Ok(v) => v
    Err(e) => throw Error("called unwrap() on Err({repr(e)})", "UnwrapError")
  }
  fn expect(self, msg) = match self {
    Ok(v) => v
    Err(e) => throw Error("{msg}: {e}", "UnwrapError")
  }
  fn unwrap_err(self) = match self {
    Err(e) => e
    Ok(v) => throw Error("called unwrap_err() on Ok({repr(v)})", "UnwrapError")
  }
  fn unwrap_or(self, default) = match self { Ok(v) => v, Err(_) => default }
  fn unwrap_or_else(self, f) = match self { Ok(v) => v, Err(e) => f(e) }
  fn map(self, f) = match self { Ok(v) => Ok(f(v)), Err(_) => self }
  fn map_err(self, f) = match self { Ok(_) => self, Err(e) => Err(f(e)) }
  fn and_then(self, f) = match self { Ok(v) => f(v), Err(_) => self }
  fn ok(self) = match self { Ok(v) => Some(v), Err(_) => None }
  fn is_ok(self) = self is Ok
  fn is_err(self) = self is Err
}

// ── functions over any iterable (List, Range, Str, Map, Set, Generator, ...) ──
// Written with for-loops, so callbacks may use await, channels and sleep.

fn map(xs, f) = [f(x) for x in xs]
fn filter(xs, f) = [x for x in xs if f(x)]
fn reject(xs, f) = [x for x in xs if not f(x)]

fn each(xs, f) {
  for x in xs { f(x) }
  nil
}

fn reduce(xs, f, ...init) {
  var acc = nil
  var started = false
  if len(init) > 0 {
    acc = init[0]
    started = true
  }
  for x in xs {
    if started { acc = f(acc, x) } else {
      acc = x
      started = true
    }
  }
  if not started { throw Error("reduce() of an empty sequence with no start value", "ValueError") }
  acc
}

fn fold(xs, init, f) {
  var acc = init
  for x in xs { acc = f(acc, x) }
  acc
}

fn find(xs, f) {
  for x in xs { if f(x) { return x } }
  nil
}

fn find_index(xs, f) {
  var i = 0
  for x in xs {
    if f(x) { return i }
    i += 1
  }
  nil
}

fn any(xs, f = nil) {
  for x in xs {
    let ok = if f == nil { x } else { f(x) }
    if ok { return true }
  }
  false
}

fn all(xs, f = nil) {
  for x in xs {
    let ok = if f == nil { x } else { f(x) }
    if not ok { return false }
  }
  true
}

fn count(xs, what) {
  let pred = if what is Fn { what } else { x => x == what }
  var n = 0
  for x in xs { if pred(x) { n += 1 } }
  n
}

fn flat_map(xs, f) {
  var out = []
  for x in xs { out.extend(f(x)) }
  out
}

fn take_while(xs, f) {
  var out = []
  for x in xs {
    if not f(x) { break }
    out.push(x)
  }
  out
}

fn drop_while(xs, f) {
  var out = []
  var dropping = true
  for x in xs {
    if dropping and f(x) { continue }
    dropping = false
    out.push(x)
  }
  out
}

fn partition(xs, f) {
  var yes = []
  var no = []
  for x in xs { if f(x) { yes.push(x) } else { no.push(x) } }
  [yes, no]
}

fn group_by(xs, f) {
  var groups = {}
  for x in xs {
    let k = f(x)
    if k in groups { groups[k].push(x) } else { groups[k] = [x] }
  }
  groups
}

fn count_by(xs, f) {
  var counts = {}
  for x in xs {
    let k = f(x)
    counts[k] = (counts[k] ?? 0) + 1
  }
  counts
}

fn min_by(xs, f) {
  var best = nil
  var best_key = nil
  var first = true
  for x in xs {
    let k = f(x)
    if first or k < best_key {
      best = x
      best_key = k
      first = false
    }
  }
  best
}

fn max_by(xs, f) {
  var best = nil
  var best_key = nil
  var first = true
  for x in xs {
    let k = f(x)
    if first or k > best_key {
      best = x
      best_key = k
      first = false
    }
  }
  best
}

fn sum_by(xs, f) = sum([f(x) for x in xs])

fn enumerate(xs, start = 0) {
  var i = start
  var out = []
  for x in xs {
    out.push([i, x])
    i += 1
  }
  out
}

fn zip(...seqs) {
  let lists = [list(s) for s in seqs]
  if len(lists) == 0 { return [] }
  let n = min([len(l) for l in lists])
  [[l[i] for l in lists] for i in 0..n]
}

fn times(n, f) {
  for i in 0..n { f(i) }
  nil
}

fn identity(x) = x
fn tap(x, f) {
  f(x)
  x
}
fn pipe(x, ...fs) = fold(fs, x, (acc, f) => f(acc))
fn compose(...fs) = x => fold(reversed(fs), x, (acc, f) => f(acc))

// cache a function's results by its arguments; works as a decorator: @memo
fn memo(f) {
  let cache = {}
  (...args) => {
    let key = repr(args)
    if key in cache { cache[key] } else {
      let v = f(...args)
      cache[key] = v
      v
    }
  }
}

// run f on every item concurrently and collect the results in order
fn parallel_map(xs, f) = await [spawn f(x) for x in xs]

// ── lazy pipelines on generators ──

impl Generator {
  fn map(self, f) {
    for x in self { yield f(x) }
  }
  fn filter(self, f) {
    for x in self { if f(x) { yield x } }
  }
  fn take(self, n) {
    if n <= 0 { return nil }
    var i = 0
    for x in self {
      yield x
      i += 1
      if i >= n { break }
    }
  }
  fn skip(self, n) {
    var i = 0
    for x in self {
      if i >= n { yield x }
      i += 1
    }
  }
  fn take_while(self, f) {
    for x in self {
      if not f(x) { break }
      yield x
    }
  }
  fn enumerate(self, start = 0) {
    var i = start
    for x in self {
      yield [i, x]
      i += 1
    }
  }
  fn to_list(self) = [x for x in self]
  fn first(self) {
    for x in self { return x }
    nil
  }
}

// ── Arabic names for common built-ins ──
let اطبع = print
let طول = len
let نوع = type
let مدى = range
let نص = str
let عدد = int
let قائمة = list
let ادخل = input
let مجموع = sum
let أصغر = min
let أكبر = max
let رتب = sorted
`;
