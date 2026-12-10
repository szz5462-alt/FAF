'use strict';
// Runs every tests/*.fif suite and every examples/*.fif program.
// Example output must match examples/NAME.out. Use --update to rewrite the .out files.
const fs = require('fs');
const path = require('path');
const fif = require('../src/index');

const update = process.argv.includes('--update');

(async () => {
  let failures = 0, total = 0;
  for (const f of fs.readdirSync(__dirname).filter((x) => x.endsWith('.fif')).sort()) {
    const file = path.join(__dirname, f);
    const r = await fif.runTests(fs.readFileSync(file, 'utf8'), { file: `tests/${f}`, stdout: () => {} });
    total++;
    if (r.errorText) { failures++; console.log(`✗ tests/${f}\n${r.errorText}`); continue; }
    const bad = r.results.filter((t) => !t.ok);
    for (const t of bad) console.log(`✗ tests/${f}: ${t.name}\n    ${t.error}`);
    if (bad.length) failures++;
    console.log(`${bad.length ? '✗' : '✓'} tests/${f}  ${r.passed}/${r.results.length}`);
  }
  const exDir = path.join(__dirname, '..', 'examples');
  for (const f of fs.readdirSync(exDir).filter((x) => x.endsWith('.fif')).sort()) {
    const file = path.join(exDir, f), expectedFile = file.replace(/\.fif$/, '.out');
    let out = '';
    const r = await fif.run(fs.readFileSync(file, 'utf8'), { file: `examples/${f}`, stdout: (s) => { out += s; } });
    total++;
    if (!r.ok) { failures++; console.log(`✗ examples/${f}\n${r.errorText}`); continue; }
    if (update) fs.writeFileSync(expectedFile, out);
    if (!fs.existsSync(expectedFile)) { failures++; console.log(`✗ examples/${f}: missing ${path.basename(expectedFile)}`); continue; }
    const expected = fs.readFileSync(expectedFile, 'utf8');
    if (expected !== out) { failures++; console.log(`✗ examples/${f}: output differs\n--- expected\n${expected}--- got\n${out}`); continue; }
    console.log(`✓ examples/${f}`);
  }
  console.log(`\n${total - failures}/${total} passed`);
  process.exitCode = failures ? 1 : 0;
})();
