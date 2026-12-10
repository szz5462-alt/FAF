'use strict';
// Browser test of dist/playground.html (needs Chrome and the playwright package; skipped otherwise)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const CHROME = '/usr/bin/google-chrome';
let playwright = null;
try { playwright = require('playwright'); } catch (e) { /* skipped below */ }
const skip = !playwright || !fs.existsSync(CHROME) ? 'needs playwright and Chrome' : false;

test('playground: run, examples, stop, errors, bytecode, tests and phone layout', { skip, timeout: 90000 }, async () => {
  execFileSync(process.execPath, [path.join(ROOT, 'build.js')], { cwd: ROOT });
  const browser = await playwright.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('file://' + path.join(ROOT, 'dist', 'playground.html'));
    const out = page.locator('#console');

    // it opens mid-use: the first example has already run
    await assert.doesNotReject(out.getByText('Hello from fif!').waitFor({ timeout: 5000 }));

    // the first example is loaded and runs
    await page.click('#run');
    await assert.doesNotReject(out.getByText('Hello from fif!').waitFor({ timeout: 10000 }));

    // examples menu
    await page.selectOption('#examples', '06_concurrency.fif');
    await page.click('#run');
    await out.getByText('jobs done: 6').waitFor({ timeout: 10000 });

    // an infinite loop keeps the page responsive and can be stopped
    await page.fill('#code', 'var i = 0\nloop { i += 1 }');
    await page.click('#run');
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => 1 + 1), 2);
    await page.click('#stop');
    await page.locator('#status').getByText('توقّف').waitFor({ timeout: 3000 });

    // a syntax error is shown with its line marked
    await page.fill('#code', 'let a = 1\nlet b = (a +');
    await page.click('#run');
    await out.getByText('SyntaxError').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('#errband').isVisible(), true);

    // bytecode view
    await page.fill('#code', 'let x = 1 + 2');
    await page.click('#tab-bc');
    await page.locator('#bytecode').getByText('DEF_GLOBAL').waitFor({ timeout: 5000 });

    // test blocks
    await page.selectOption('#examples', '13_tests.fif');
    await page.click('#tests');
    await out.getByText('2 ناجح').waitFor({ timeout: 10000 });

    // tests that check themselves run in the page and report their runs and schedules
    await page.selectOption('#examples', '14_verified.fif');
    await page.click('#tests');
    await out.getByText('2 ناجح، 2 فاشل').waitFor({ timeout: 30000 });
    const report = await out.textContent();
    assert.match(report, /\(300 schedules\)/);
    assert.match(report, /xs = \[0, 0\]/);

    // time travel: record the run, move along it, and ask where a value came from
    await page.fill('#code', 'var total = 0\nfor i in 1..=3 {\n  total += i\n}\nprint(total)');
    await page.click('#trace');
    await page.locator('#tracepanel').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#tvars').getByText('total = 6').waitFor({ timeout: 5000 });
    assert.match(await page.locator('#tout').textContent(), /6/);
    await page.click('#tvars [data-name="total"]');
    await page.locator('#twhy').getByText('السطر 3').waitFor({ timeout: 3000 });
    await page.evaluate(() => { const s = document.getElementById('scrub'); s.value = '0'; s.dispatchEvent(new Event('input')); });
    assert.equal(await page.locator('#stepband').isVisible(), true);
    assert.equal((await page.locator('#tvars').textContent()).includes('total = 6'), false);
    await page.click('#tnext');
    await page.locator('#tpos').getByText('الخطوة 2 من').waitFor({ timeout: 3000 });

    // exit() with a code ends the run and says so
    await page.fill('#code', 'print("a")\nexit(3)\nprint("b")');
    await page.click('#run');
    await out.getByText('رمز الخروج 3').waitFor({ timeout: 5000 });
    assert.equal(await out.textContent().then((t) => /undefined|\bb\b/.test(t)), false);

    // a guide sample's "try" button loads it into the editor and runs it
    await page.locator('#g-values .try').click();
    await out.getByText('340282366920938463463374607431768211456').waitFor({ timeout: 5000 });

    assert.deepEqual(errors, []);

    // phone width: no sideways scrolling of the page
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await phone.goto('file://' + path.join(ROOT, 'dist', 'playground.html'));
    const sw = await phone.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(sw <= 390, `page is ${sw}px wide at 390px`);
  } finally {
    await browser.close();
  }
});
