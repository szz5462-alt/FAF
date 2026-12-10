'use strict';
// fif disassembler: shows the bytecode the compiler produced
const { OP, NAMES, NARGS } = require('./opcodes');
const V = require('./values');

const CONST_OPS = new Set([
  OP.CONST, OP.GET_FIELD, OP.SET_FIELD, OP.CLOSURE, OP.STRUCT, OP.ENUM, OP.TRAIT, OP.METHOD, OP.MATCH_FAIL,
  OP.FORMAT, OP.TEST_HAS_FIELD, OP.TEST_TYPE, OP.TEST_REGISTER, OP.IMPORT,
]);

function show(c) {
  if (c instanceof V.FnProto) return `<fn ${c.name}>`;
  if (typeof c === 'string') return JSON.stringify(c.length > 32 ? c.slice(0, 32) + '…' : c);
  if (c === null) return 'nil';
  if (c instanceof V.FloatW) return c.toString();
  if (typeof c === 'object') return c.k ? '<type>' : c.name ? `<${c.name}>` : '<data>';
  return String(c);
}

function disassemble(proto) {
  const out = [], seen = new Set();
  const visit = (p) => {
    if (seen.has(p)) return;
    seen.add(p);
    const info = [p.kind];
    if (p.nparams) info.push(`${p.nparams} param${p.nparams > 1 ? 's' : ''}`);
    if (p.hasRest) info.push('...rest');
    if (p.hasSelf) info.push('self');
    if (p.isGenerator) info.push('generator');
    if (p.upvals.length) info.push(`${p.upvals.length / 2} upvalue${p.upvals.length > 2 ? 's' : ''}`);
    out.push(`== ${p.name} (${info.join(', ')}) ==`);
    const code = p.code;
    for (let ip = 0; ip < code.length;) {
      const op = code[ip], n = NARGS[op], args = code.slice(ip + 1, ip + 1 + n);
      let note = '';
      if (CONST_OPS.has(op)) note = show(p.consts[args[0]]);
      else if (op === OP.INVOKE || op === OP.INVOKE_KW) note = `.${p.consts[args[0]]}()`;
      else if (op === OP.CALL_KW) note = `named: ${p.consts[args[1]].join(', ')}`;
      else if (op === OP.CHECK_TYPE || op === OP.ASSERT_FAIL) note = show(p.consts[args[op === OP.CHECK_TYPE ? 1 : 0]]);
      out.push(`${String(ip).padStart(4, '0')}  L${String(p.lines[ip]).padEnd(4)} ${NAMES[op].padEnd(20)} ${args.join(' ').padEnd(8)}${note ? ' ; ' + note : ''}`.trimEnd());
      ip += 1 + n;
    }
    out.push('');
    for (const c of p.consts) if (c instanceof V.FnProto) visit(c);
  };
  visit(proto);
  return out.join('\n');
}

module.exports = { disassemble };
