'use strict';
// fif lexer: source text -> tokens
const { FifError } = require('./values');

const KEYWORDS = new Set([
  'let', 'var', 'fn', 'return', 'if', 'else', 'while', 'for', 'in', 'loop', 'break', 'continue', 'match',
  'struct', 'enum', 'trait', 'impl', 'true', 'false', 'nil', 'and', 'or', 'not', 'is', 'spawn', 'await',
  'yield', 'defer', 'try', 'catch', 'throw', 'import', 'assert', 'do',
]);

// Arabic aliases. An alias of a contextual word (test, as) becomes an identifier.
const ARABIC = new Map([
  ['ليكن', 'let'], ['متغير', 'var'], ['دالة', 'fn'], ['أرجع', 'return'], ['ارجع', 'return'],
  ['إذا', 'if'], ['اذا', 'if'], ['وإلا', 'else'], ['والا', 'else'], ['طالما', 'while'], ['لكل', 'for'], ['لـ', 'for'],
  ['في', 'in'], ['كرر', 'loop'], ['اكسر', 'break'], ['استمر', 'continue'], ['طابق', 'match'],
  ['هيكل', 'struct'], ['تعداد', 'enum'], ['سمة', 'trait'], ['نفذ', 'impl'], ['صح', 'true'],
  ['خطأ', 'false'], ['خطا', 'false'], ['عدم', 'nil'], ['و', 'and'], ['أو', 'or'], ['او', 'or'],
  ['ليس', 'not'], ['هو', 'is'], ['انطلق', 'spawn'], ['انتظر', 'await'], ['أنتج', 'yield'], ['انتج', 'yield'],
  ['أجل', 'defer'], ['اجل', 'defer'], ['حاول', 'try'], ['التقط', 'catch'], ['ارم', 'throw'],
  ['استورد', 'import'], ['تأكد', 'assert'], ['تاكد', 'assert'], ['افعل', 'do'],
  ['اختبار', 'test'], ['باسم', 'as'],
]);

const OPERATORS = [
  '...', '..=', '**=', '~/=',
  '<<', '>>', '|>', '?.', '??', '=>', '->', '==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/=', '%=', '..', '**', '~/',
  '+', '-', '*', '/', '%', '<', '>', '=', '!', '(', ')', '[', ']', '{', '}', ',', '.', ':', ';', '?', '&', '|', '^', '~', '@',
];

// A newline after any other operator continues the statement.
const NO_CONT = new Set([')', ']', '}', '?', '!', '~', '@', ';']);
const CONT_KW = new Set(['and', 'or', 'not', 'in', 'is']);
const ID_RE = /[\p{L}\p{Nl}_][\p{L}\p{Nl}\p{N}\p{M}_‌‍]*/uy;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const isDigit = (c) => c >= '0' && c <= '9';

const UNCLOSED_INTERP = "unterminated {…} in string — for a literal brace write {{ or use single quotes '…'";

class Lexer {
  constructor(src, file, line0, col0) {
    this.src = src;
    this.file = file || '<main>';
    this.line0 = line0 || 1;
    this.col0 = col0 || 1;
    this.i = 0;
    this.line = this.line0;
    this.lineStart = 0;
    this.toks = [];
    this.brackets = [];
  }

  col(p) { return (this.line === this.line0 ? this.col0 - 1 : 0) + (p - this.lineStart) + 1; }
  newline(p) { this.line++; this.lineStart = p + 1; }

  fail(msg, line, col) {
    const e = new FifError('SyntaxError', msg);
    e.line = line; e.col = col; e.file = this.file;
    throw e;
  }

  push(t, v, start, line, col) { this.toks.push({ t, v, line, col, pos: start, end: this.i }); }

  tokenize() {
    const src = this.src, n = src.length;
    if (src.startsWith('#!')) while (this.i < n && src[this.i] !== '\n') this.i++;
    while (this.i < n) {
      const i = this.i, c = src[i];
      if (c === '\n') { this.handleNewline(); continue; }
      if (c === ' ' || c === '\t' || c === '\r' || c === '﻿') { this.i++; continue; }
      if ((c === '/' && src[i + 1] === '/') || c === '#') { while (this.i < n && src[this.i] !== '\n') this.i++; continue; }
      if (c === '/' && src[i + 1] === '*') { this.skipBlockComment(); continue; }
      const line = this.line, col = this.col(i);
      if (isDigit(c)) { this.readNumber(line, col); continue; }
      if (c === '"' || c === "'") { this.readString(c, line, col); continue; }
      ID_RE.lastIndex = i;
      const m = ID_RE.exec(src);
      if (m) { this.i = i + m[0].length; this.pushWord(m[0], i, line, col); continue; }
      let op = null;
      for (const o of OPERATORS) if (src.startsWith(o, i)) { op = o; break; }
      if (!op) this.fail(`unexpected character '${c}'`, line, col);
      this.i = i + op.length;
      if (op === '(' || op === '[' || op === '{') this.brackets.push(op);
      else if (op === ')' || op === ']' || op === '}') this.brackets.pop();
      this.push('op', op, i, line, col);
    }
    const last = this.toks[this.toks.length - 1];
    if (last && last.t !== 'nl') this.toks.push({ t: 'nl', v: '\n', line: this.line, col: this.col(this.i), pos: this.i, end: this.i });
    this.toks.push({ t: 'eof', v: '', line: this.line, col: this.col(this.i), pos: this.i, end: this.i });
    return this.toks;
  }

  handleNewline() {
    const p = this.i, nlLine = this.line, nlCol = this.col(p);
    this.i++;
    this.newline(p);
    const top = this.brackets[this.brackets.length - 1];
    if (top === '(' || top === '[') return;
    const last = this.toks[this.toks.length - 1];
    if (!last || last.t === 'nl') return;
    if (last.t === 'op' && !NO_CONT.has(last.v)) return;
    if (last.t === 'kw' && CONT_KW.has(last.v)) return;
    if (this.continuesNext(this.i)) return;
    this.toks.push({ t: 'nl', v: '\n', line: nlLine, col: nlCol, pos: p, end: p + 1 });
  }

  // Does the next significant text continue the current statement (method chain, pipe, ...)?
  continuesNext(j) {
    const src = this.src, n = src.length;
    for (;;) {
      while (j < n && (src[j] === ' ' || src[j] === '\t' || src[j] === '\r' || src[j] === '\n')) j++;
      if (src.startsWith('//', j) || src[j] === '#') { while (j < n && src[j] !== '\n') j++; continue; }
      if (src.startsWith('/*', j)) { const e = src.indexOf('*/', j + 2); j = e < 0 ? n : e + 2; continue; }
      break;
    }
    if (src[j] === '.' && src[j + 1] !== '.') return true;
    return src.startsWith('|>', j) || src.startsWith('?.', j) || src.startsWith('??', j) ||
      src.startsWith('&&', j) || src.startsWith('||', j);
  }

  skipBlockComment() {
    const src = this.src, n = src.length, line = this.line, col = this.col(this.i);
    let depth = 0;
    while (this.i < n) {
      if (src.startsWith('/*', this.i)) { depth++; this.i += 2; continue; }
      if (src.startsWith('*/', this.i)) { depth--; this.i += 2; if (depth === 0) return; continue; }
      if (src[this.i] === '\n') this.newline(this.i);
      this.i++;
    }
    this.fail('unterminated /* comment', line, col);
  }

  readNumber(line, col) {
    const src = this.src, start = this.i;
    let i = this.i, v, isFloat = false;
    const c1 = src[i + 1];
    if (src[i] === '0' && c1 && 'xXbBoO'.includes(c1)) {
      const base = c1.toLowerCase();
      i += 2;
      const re = base === 'x' ? /[0-9a-fA-F_]/ : base === 'b' ? /[01_]/ : /[0-7_]/;
      const ds = i;
      while (i < src.length && re.test(src[i])) i++;
      const digits = src.slice(ds, i).replace(/_/g, '');
      if (!digits) this.fail('invalid number literal', line, col);
      const big = BigInt('0' + base + digits);
      v = big <= MAX_SAFE_BIG ? Number(big) : big;
    } else {
      while (i < src.length && (isDigit(src[i]) || src[i] === '_')) i++;
      if (src[i] === '.' && isDigit(src[i + 1])) {
        isFloat = true;
        i++;
        while (i < src.length && (isDigit(src[i]) || src[i] === '_')) i++;
      }
      if (src[i] === 'e' || src[i] === 'E') {
        let j = i + 1;
        if (src[j] === '+' || src[j] === '-') j++;
        if (isDigit(src[j])) { isFloat = true; i = j; while (i < src.length && isDigit(src[i])) i++; }
      }
      const text = src.slice(start, i).replace(/_/g, '');
      if (isFloat) v = parseFloat(text);
      else { v = Number(text); if (!Number.isSafeInteger(v)) v = BigInt(text); }
    }
    if (i < src.length && /[\p{L}_]/u.test(src[i])) this.fail(`invalid number literal '${src.slice(start, i + 1)}'`, line, col);
    this.i = i;
    this.push('num', v, start, line, col);
    if (isFloat) this.toks[this.toks.length - 1].float = true;
  }

  readString(q, line, col) {
    const src = this.src, n = src.length, start = this.i, q3 = q + q + q;
    const triple = src.startsWith(q3, this.i);
    this.i += triple ? 3 : 1;
    if (triple) {
      if (src[this.i] === '\r') this.i++;
      if (src[this.i] === '\n') { this.newline(this.i); this.i++; }
    }
    const interp = q === '"';
    const parts = [];
    let buf = '';
    for (;;) {
      if (this.i >= n) this.fail('unterminated string', line, col);
      const ch = src[this.i];
      if (triple ? src.startsWith(q3, this.i) : ch === q) { this.i += triple ? 3 : 1; break; }
      if (ch === '\\') { buf += this.readEscape(); continue; }
      if (ch === '\n') { this.newline(this.i); buf += '\n'; this.i++; continue; }
      if (interp && ch === '{') {
        if (src[this.i + 1] === '{') { buf += '{'; this.i += 2; continue; }
        if (buf) { parts.push(buf); buf = ''; }
        parts.push(this.readInterp());
        continue;
      }
      if (interp && ch === '}' && src[this.i + 1] === '}') { buf += '}'; this.i += 2; continue; }
      buf += ch;
      this.i++;
    }
    if (buf || !parts.length) parts.push(buf);
    if (parts.length === 1 && typeof parts[0] === 'string') this.push('str', parts[0], start, line, col);
    else this.push('istr', parts, start, line, col);
  }

  readInterp() {
    const src = this.src, n = src.length;
    this.i++;
    const exprLine = this.line, exprCol = this.col(this.i), start = this.i;
    let depth = 0, spec = -1;
    for (;;) {
      if (this.i >= n) this.fail(UNCLOSED_INTERP, exprLine, exprCol);
      const d = src[this.i];
      if (d === '"' || d === "'") {
        let j;
        // a quote inside {…} that never closes usually means the { was meant as a literal brace
        try { j = this.skipNestedString(this.i); } catch (e) { this.fail(UNCLOSED_INTERP, exprLine, exprCol); }
        this.countLines(this.i, j);
        this.i = j;
        continue;
      }
      if (d === '\n') { this.newline(this.i); this.i++; continue; }
      if (d === '(' || d === '[' || d === '{') depth++;
      else if (d === ')' || d === ']') depth--;
      else if (d === '}') { if (depth === 0) break; depth--; }
      else if (d === ':' && depth === 0 && spec < 0) spec = this.i;
      this.i++;
    }
    const exprSrc = src.slice(start, spec >= 0 ? spec : this.i);
    const specText = spec >= 0 ? src.slice(spec + 1, this.i).trim() : null;
    this.i++;
    if (!exprSrc.trim()) this.fail('empty {} in string (write {{ for a literal brace)', exprLine, exprCol);
    return { src: exprSrc, line: exprLine, col: exprCol, spec: specText };
  }

  skipNestedString(j) {
    const src = this.src, n = src.length, q = src[j], q3 = q + q + q;
    if (src.startsWith(q3, j)) {
      const e = src.indexOf(q3, j + 3);
      if (e < 0) this.fail('unterminated string', this.line, this.col(j));
      return e + 3;
    }
    j++;
    while (j < n) {
      const ch = src[j];
      if (ch === '\\') { j += 2; continue; }
      if (ch === q) return j + 1;
      if (q === '"' && ch === '{') {
        if (src[j + 1] === '{') { j += 2; continue; }
        j = this.skipInterpBody(j + 1);
        continue;
      }
      j++;
    }
    this.fail('unterminated string', this.line, this.col(j));
  }

  skipInterpBody(j) {
    const src = this.src, n = src.length;
    let depth = 0;
    while (j < n) {
      const ch = src[j];
      if (ch === '"' || ch === "'") { j = this.skipNestedString(j); continue; }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']') depth--;
      else if (ch === '}') { if (depth === 0) return j + 1; depth--; }
      j++;
    }
    this.fail(UNCLOSED_INTERP, this.line, this.col(j));
  }

  countLines(from, to) { for (let k = from; k < to; k++) if (this.src[k] === '\n') this.newline(k); }

  readEscape() {
    const src = this.src, e = src[this.i + 1];
    const line = this.line, col = this.col(this.i);
    this.i += 2;
    const hex = (len) => {
      const h = src.slice(this.i, this.i + len);
      this.i += len;
      const v = parseInt(h, 16);
      if (!/^[0-9a-fA-F]+$/.test(h) || Number.isNaN(v)) this.fail(`invalid escape \\${e}${h}`, line, col);
      return v;
    };
    switch (e) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case '0': return '\0';
      case 'e': return '\x1b';
      case '\\': return '\\';
      case '"': return '"';
      case "'": return "'";
      case '{': return '{';
      case '}': return '}';
      case 'x': return String.fromCharCode(hex(2));
      case 'u': {
        if (src[this.i] === '{') {
          const end = src.indexOf('}', this.i);
          if (end < 0) this.fail('invalid \\u{…} escape', line, col);
          const h = src.slice(this.i + 1, end);
          this.i = end + 1;
          const v = parseInt(h, 16);
          if (!/^[0-9a-fA-F]{1,6}$/.test(h) || v > 0x10ffff) this.fail(`invalid escape \\u{${h}}`, line, col);
          return String.fromCodePoint(v);
        }
        return String.fromCharCode(hex(4));
      }
      case '\n': this.newline(this.i - 1); return '';
      case undefined: this.fail('unterminated string', line, col); break;
      default: return '\\' + e;
    }
    return '';
  }

  pushWord(w, start, line, col) {
    const en = ARABIC.get(w);
    if (en !== undefined) { this.push(KEYWORDS.has(en) ? 'kw' : 'id', en, start, line, col); return; }
    this.push(KEYWORDS.has(w) ? 'kw' : 'id', w, start, line, col);
  }
}

module.exports = { Lexer, KEYWORDS, ARABIC };
