'use strict';
// fif bytecode: [name, operand count, compile-time stack effect]

const popcount3 = (a) => ((a & 1) ? 1 : 0) + ((a & 2) ? 1 : 0) + ((a & 4) ? 1 : 0);

const DEFS = [
  ['CONST', 1, 1], ['NIL', 0, 1], ['TRUE', 0, 1], ['FALSE', 0, 1],
  ['POP', 0, -1], ['POPN', 1, (a) => -a], ['POP_UNDER', 1, (a) => -a],
  ['DUP', 0, 1], ['DUP2', 0, 2], ['SWAP', 0, 0],
  ['GET_LOCAL', 1, 1], ['SET_LOCAL', 1, 0], ['GET_UPVAL', 1, 1], ['SET_UPVAL', 1, 0],
  ['GET_GLOBAL', 1, 1], ['SET_GLOBAL', 1, 0], ['DEF_GLOBAL', 1, -1], ['GET_BUILTIN', 1, 1],
  ['CHECK_TYPE', 2, 0], ['CHECK_LOCAL', 3, 0],
  ['GET_FIELD', 1, 0], ['SET_FIELD', 1, -1], ['GET_INDEX', 0, -1], ['SET_INDEX', 0, -2], ['SLICE', 1, (a) => -popcount3(a)],
  ['ADD', 0, -1], ['SUB', 0, -1], ['MUL', 0, -1], ['DIV', 0, -1], ['IDIV', 0, -1], ['MOD', 0, -1], ['POW', 0, -1],
  ['BAND', 0, -1], ['BOR', 0, -1], ['BXOR', 0, -1], ['SHL', 0, -1], ['SHR', 0, -1],
  ['NEG', 0, 0], ['NOT', 0, 0], ['BNOT', 0, 0],
  ['EQ', 0, -1], ['NE', 0, -1], ['LT', 0, -1], ['LE', 0, -1], ['GT', 0, -1], ['GE', 0, -1],
  ['IN', 0, -1], ['NOT_IN', 0, -1], ['IS', 0, -1],
  ['JUMP', 1, 0], ['JUMP_IF_FALSE', 1, -1], ['JUMP_IF_TRUE', 1, -1],
  ['JUMP_IF_FALSE_KEEP', 1, -1], ['JUMP_IF_TRUE_KEEP', 1, -1],
  ['JUMP_IF_NIL_KEEP', 1, 0], ['JUMP_IF_NOT_NIL_KEEP', 1, -1], ['JUMP_IF_DEFINED', 2, 0], ['LOOP', 1, 0],
  ['CALL', 1, (a) => -a], ['CALL_KW', 2, (a) => -a], ['CALL_LIST', 0, -1],
  ['INVOKE', 2, (a, b) => -b], ['INVOKE_KW', 3, (a, b) => -b],
  ['TAIL_CALL', 1, (a) => -a], ['CLOSURE', 1, 1], ['RETURN', 0, -1],
  ['BUILD_LIST', 1, (a) => 1 - a], ['LIST_APPEND', 0, -1], ['LIST_EXTEND', 0, -1], ['APPEND_LOCAL', 1, -1],
  ['BUILD_MAP', 1, (a) => 1 - 2 * a], ['MAP_INSERT', 0, -2], ['MAP_MERGE', 0, -1], ['MAP_SET_LOCAL', 1, -2],
  ['BUILD_RANGE', 1, -1], ['BUILD_STRING', 1, (a) => 1 - a], ['FORMAT', 1, 0],
  ['ITER_INIT', 0, 0], ['ITER_NEXT', 1, 1],
  ['TEST_LIST', 2, 0], ['TEST_RANGE', 1, -2], ['TEST_HAS_FIELD', 1, 0], ['TEST_TYPEVAL', 0, -1], ['TEST_TYPE', 1, 0],
  ['PATH_INDEX', 1, 0], ['PATH_REST', 2, 0], ['PATH_PAYLOAD', 1, 0], ['MATCH_FAIL', 1, -1],
  ['STRUCT', 1, 1], ['SET_CTOR', 0, -1], ['METHOD', 1, -1], ['NEW_INSTANCE', 1, (a) => 1 - a],
  ['ENUM', 1, 1], ['TRAIT', 1, 1], ['IMPL_TRAIT', 0, -1],
  ['THROW', 0, -1], ['PUSH_HANDLER', 1, 0], ['POP_HANDLER', 0, 0], ['TRY_UNWRAP', 1, 0],
  ['SPAWN', 1, (a) => -a], ['AWAIT', 0, 0], ['YIELD', 0, 0], ['DEFER', 0, -1],
  ['ASSERT_FAIL', 2, (a, b) => -(b + 1)], ['TEST_REGISTER', 1, -1], ['IMPORT', 1, 1],
];

const OP = {};
const NAMES = [];
const NARGS = [];
const EFFECT = [];
DEFS.forEach(([name, nargs, eff], i) => { OP[name] = i; NAMES[i] = name; NARGS[i] = nargs; EFFECT[i] = eff; });
// force fast (non-dictionary) properties so opcode lookups in the interpreter loop are cheap
function FastProps() {}
FastProps.prototype = OP;
new FastProps();

function effectOf(op, a, b, c) {
  const e = EFFECT[op];
  return typeof e === 'function' ? e(a, b, c) : e;
}

module.exports = { OP, NAMES, NARGS, effectOf };
