'use strict';
// Bundles src/*.js into dist/fif.js (works with require() and in a <script> tag)
// and inlines opcode numbers so dispatch is fast in every JavaScript engine.
const fs = require('fs');
const path = require('path');
const { OP } = require('./src/opcodes');

const ROOT = __dirname;
const ORDER = ['values', 'opcodes', 'lexer', 'parser', 'compiler', 'vm', 'trace', 'stdlib', 'prelude', 'disasm', 'index'];

function bundle() {
  let out = `/*! fif ${require('./src/index').VERSION} — https://fif-lang (bundled) */\n(function (root) {\n'use strict';\nconst __mods = {}, __cache = {};\n`;
  out += `function __req(name) {\n  const key = './' + name.replace(/^\\.\\//, '').replace(/\\.js$/, '');\n  if (__cache[key]) return __cache[key].exports;\n  const fn = __mods[key];\n  if (!fn) throw new Error('fif bundle: unknown module ' + name);\n  const module = { exports: {} };\n  __cache[key] = module;\n  fn(module, module.exports, __req);\n  return module.exports;\n}\n`;
  for (const m of ORDER) {
    let src = fs.readFileSync(path.join(ROOT, 'src', m + '.js'), 'utf8').replace(/^'use strict';\n/, '');
    if (m !== 'opcodes') {
      src = src.replace(/\bOP\.([A-Z_0-9]+)\b/g, (all, name) => {
        if (!(name in OP)) throw new Error(`build: unknown opcode OP.${name} in ${m}.js`);
        return `${OP[name]}/*${name}*/`;
      });
    }
    out += `__mods['./${m}'] = function (module, exports, require) {\n${src}\n};\n`;
  }
  out += `const fif = __req('./index');\nif (typeof module === 'object' && module && module.exports) module.exports = fif;\nelse root.fif = fif;\n})(typeof globalThis !== 'undefined' ? globalThis : this);\n`;
  return out;
}

function main() {
  fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
  const js = bundle();
  fs.writeFileSync(path.join(ROOT, 'dist', 'fif.js'), js);
  console.log(`dist/fif.js  ${(js.length / 1024).toFixed(0)} KB`);
  const tpl = path.join(ROOT, 'playground', 'template.html');
  if (fs.existsSync(tpl)) {
    const examples = fs.readdirSync(path.join(ROOT, 'examples')).filter((f) => f.endsWith('.fif')).sort()
      .map((f) => ({ file: f, code: fs.readFileSync(path.join(ROOT, 'examples', f), 'utf8') }));
    const safe = (s) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
    const html = fs.readFileSync(tpl, 'utf8')
      .replace('/*FIF_BUNDLE*/', () => safe(js))
      .replace('/*FIF_EXAMPLES*/[]', () => safe(JSON.stringify(examples)));
    fs.writeFileSync(path.join(ROOT, 'dist', 'playground.html'), html);
    console.log(`dist/playground.html  ${(html.length / 1024).toFixed(0)} KB`);
  }
}

if (require.main === module) main();
module.exports = { bundle };
