'use strict';
// Every code sample shown to people (playground guide and README) must run without errors.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const fif = require('../../src/index');

const ROOT = path.join(__dirname, '..', '..');
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

async function runAll(samples, where) {
  for (const s of samples) {
    const r = await fif.run(s, { stdout: () => {}, stdin: () => null, file: 'sample.fif' });
    assert.equal(r.ok, true, `a sample in ${where} failed:\n${s}\n${r.errorText}`);
  }
}

test('every code sample in the playground guide runs', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'playground', 'template.html'), 'utf8');
  const samples = [...html.matchAll(/<pre class="ex"[^>]*><code>([\s\S]*?)<\/code><\/pre>/g)].map((m) => decode(m[1]));
  assert.ok(samples.length >= 12, `only ${samples.length} samples found`);
  await runAll(samples, 'the playground guide');
});

test('every fif code block in README.md runs', async () => {
  const md = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const samples = [...md.matchAll(/```fif\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.ok(samples.length >= 8, `only ${samples.length} samples found`);
  await runAll(samples, 'README.md');
});
