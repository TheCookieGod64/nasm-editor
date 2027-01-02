// Real-browser end-to-end test for "Assemble with FASM" → blink → workspace →
// auto-download. Needs playwright + a Chromium binary (npm i playwright).
// Set PLAYWRIGHT_BROWSERS_PATH if the browsers live somewhere non-default.
//
//   node dev/test-browser-fasm.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const http = require('http');

let chromium;
try { ({ chromium } = require('playwright')); }
catch (e) {
  console.log('SKIP: playwright is not installed (npm i playwright && npx playwright install chromium)');
  process.exit(0);
}

const html = path.join(__dirname, '..', 'index.html');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nasm-editor-fasm-'));
let pass = 0, fail = 0;

async function check(name, fn) {
  try { await fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, e.message); }
}
async function fresh(browser) {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());   // example-swap confirm
  await page.goto('file://' + html);
  await page.waitForSelector('#fasmBtn');
  return { ctx, page, errors };
}
async function save(dl, name) {
  const dest = path.join(tmp, name);
  await dl.saveAs(dest);
  return fs.readFileSync(dest);
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--allow-file-access-from-files'] });

  // 1. the button itself
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.selectOption('#example', 'fasm');   // loads FASM source + greet.inc, selects FASM
    await check('FASM example selects the Blink assembler', async () =>
      assert.strictEqual(await page.inputValue('#assembler'), 'fasm'));
    await check('the button is named "Assemble with FASM"', async () =>
      assert.strictEqual((await page.textContent('#fasmBtn')).trim(), 'Assemble with FASM'));

    const dlP = page.waitForEvent('download', { timeout: 60000 });
    await page.click('#fasmBtn');
    const dl = await dlP;
    const bytes = await save(dl, 'button-program');
    await check('button auto-downloads the assembled ELF', () =>
      assert.strictEqual(dl.suggestedFilename(), 'program'));
    await check('downloaded ELF is a real 64-bit executable', () => {
      assert(bytes.length > 100, 'too small: ' + bytes.length);
      assert.strictEqual(bytes.subarray(0, 4).toString('hex'), '7f454c46');
      assert.strictEqual(bytes[4], 2);
    });
    const term = await page.textContent('#term');
    await check('terminal shows the booted emulator + real FASM output', () => {
      assert(/blink: x86-64 emulator active in the background/.test(term));
      assert(/cwd \/workspace \(from \/root\/\.bash_profile\)/.test(term));
      assert(/musl libc\.a at \/lib\/libc\.a/.test(term));
      assert(/\$ fasm main\.asm program/.test(term));
      assert(/flat assembler  version 1\.73\.35/.test(term));
      assert(/\d+ passes, \d+ bytes/.test(term));
    });
    await check('musl libc.a is inside the running Blink emulator', async () =>
      assert.strictEqual(await page.evaluate(() =>
        window.BlinkFasm.boot().then(m => m.FS.readFile('/lib/libc.a').length)), 2544450));
    await check('Blink cwd comes from ~/.bash_profile', async () =>
      assert.strictEqual(await page.evaluate(() =>
        window.BlinkFasm.boot().then(m => m.FS.cwd())), '/workspace'));
    await check('output landed in the Explorer as an EXE', async () =>
      assert(/EXEprogram\d+B/.test(await page.textContent('#filelist'))));
    await check('included file was visible inside blink', async () =>
      assert(/greet\.inc/.test(await page.textContent('#filelist'))));
    await check('no page errors', () => assert.deepStrictEqual(errors, []));
    await ctx.close();
  }

  // 2. `fasm` in the terminal, with a FASM flag
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.selectOption('#example', 'fasm');
    const dlP = page.waitForEvent('download', { timeout: 60000 });
    await page.fill('#termin', 'fasm main.asm program -m 32768');
    await page.press('#termin', 'Enter');
    const dl = await dlP;
    const bytes = await save(dl, 'terminal-program');
    await check('terminal fasm command auto-downloads', () =>
      assert.strictEqual(dl.suggestedFilename(), 'program'));
    await check('terminal download is a real ELF', () =>
      assert.strictEqual(bytes.subarray(0, 4).toString('hex'), '7f454c46'));
    await check('FASM -m flag reaches fasm.x64 inside blink', async () =>
      assert(/32768 kilobytes memory/.test(await page.textContent('#term'))));
    await check('no page errors', () => assert.deepStrictEqual(errors, []));
    await ctx.close();
  }

  // 2b. a bare `fasm` is passed as a literal string: no invented main.asm
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.fill('#termin', 'fasm');
    await page.press('#termin', 'Enter');
    await page.waitForTimeout(1800);
    const term = await page.textContent('#term');
    await check('bare fasm prints FASM usage, not an assembly attempt', () =>
      assert(/usage: fasm <source> \[output\]/.test(term)) && assert(!/main\.asm \[1\]/.test(term)));
    await check('bare fasm creates no output file', async () =>
      assert(!/EXEprogram|OBJ|BIN/.test(await page.textContent('#filelist'))));
    await check('no page errors', () => assert.deepStrictEqual(errors, []));
    await ctx.close();
  }

  // 3. dropdown path
  {
    const { ctx, page, errors } = await fresh(browser);
    await page.selectOption('#example', 'fasm');
    await check('dropdown builds the fasm command', async () =>
      assert.strictEqual(await page.textContent('#cmdpreview'), '$ fasm main.asm program'));
    const dlP = page.waitForEvent('download', { timeout: 60000 });
    await page.click('#compileBtn');
    const dl = await dlP;
    await check('Compile with FASM (Blink) downloads', () =>
      assert.strictEqual(dl.suggestedFilename(), 'program'));
    await check('no page errors', () => assert.deepStrictEqual(errors, []));
    await ctx.close();
  }

  // 4. the two download helpers no longer shadow each other
  {
    const { ctx, page } = await fresh(browser);
    const dlP = page.waitForEvent('download', { timeout: 60000 });
    await page.click('#zipBtn');
    const dl = await dlP;
    const bytes = await save(dl, 'workspace.zip');
    await check('ZIP export still works (downloadBytes rename)', () => {
      assert.strictEqual(dl.suggestedFilename(), 'workspace.zip');
      assert.strictEqual(bytes.subarray(0, 2).toString(), 'PK');
    });
    await ctx.close();
  }
  {
    const { ctx, page } = await fresh(browser);
    const dlP = page.waitForEvent('download', { timeout: 60000 });
    await page.click('#compileBtn');   // NASM
    await page.click('#linkBtn');      // ld, auto-download
    const dl = await dlP;
    const bytes = await save(dl, 'nasm-program');
    await check('NASM+ld auto-download is the real binary', () => {
      assert.strictEqual(dl.suggestedFilename(), 'program');
      assert.strictEqual(bytes.subarray(0, 4).toString('hex'), '7f454c46');
    });
    await ctx.close();
  }

  // 5. all four assemblers really run in Chromium from file://
  {
    const { ctx, page, errors } = await fresh(browser);
    const GAS = ['.globl _start', '.text', '_start:', ' mov $60, %rax', ' xor %rdi, %rdi', ' syscall', ''].join('\n');
    const UASM = ['option casemap:none', '.code', 'public _start', '_start:',
      ' mov rax, 60', ' xor rdi, rdi', ' syscall', 'end', ''].join('\n');
    await page.fill('#editor', GAS);
    await page.selectOption('#assembler', 'as');
    await check('GNU AS preview in Chromium', async () =>
      assert.strictEqual(await page.textContent('#cmdpreview'), '$ as main.asm -o main.o'));
    await page.click('#compileBtn');
    await page.waitForTimeout(2500);
    await check('GNU AS produced an ELF object in Chromium', async () =>
      assert(/OBJmain\.o\d+B/.test(await page.textContent('#filelist'))));

    await page.fill('#editor', UASM);
    await page.selectOption('#assembler', 'uasm');
    await check('UASM preview has -elf64 -Fo before the input', async () =>
      assert.strictEqual(await page.textContent('#cmdpreview'), '$ uasm -elf64 -Fo main.o main.asm'));
    await page.click('#compileBtn');
    await page.waitForTimeout(2500);
    await check('UASM produced an ELF64 object in Chromium', async () =>
      assert(/OBJmain\.o\d+B/.test(await page.textContent('#filelist'))));
    await check('UASM output has no ANSI escapes', async () =>
      assert(!/\x1b\[/.test(await page.textContent('#term'))));

    // the terminal command itself, not just the dropdown wrapper
    await page.fill('#termin', 'uasm -elf64 -Fo uasm.o main.asm');
    await page.press('#termin', 'Enter');
    await page.waitForTimeout(2500);
    await check('uasm terminal command works in Chromium', async () =>
      assert(/OBJuasm\.o\d+B/.test(await page.textContent('#filelist'))));
    await check('no page errors from any assembler', () => assert.deepStrictEqual(errors, []));
    await ctx.close();
  }

  // 6. cwd synced on BOTH sides: Blink's /workspace <-> IndexedDB workspace.
  // Served over http (Chrome blocks IndexedDB on file://), so persistence is real.
  {
    const body = fs.readFileSync(html);
    const srv = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body);
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + srv.address().port + '/';
    const ctx = await browser.newContext({ acceptDownloads: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('dialog', d => d.accept());
    await page.goto(url);
    await page.waitForSelector('#fasmBtn');
    await page.selectOption('#example', 'fasm');
    await page.waitForTimeout(1800);
    const dbNames = () => page.evaluate(() => new Promise((res, rej) => {
      const r = indexedDB.open('nasm-editor', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('workspace');
      r.onsuccess = () => {
        const q = r.result.transaction('workspace', 'readonly').objectStore('workspace').get('current');
        q.onsuccess = () => res(q.result ? q.result.files.map(f => f.n) : null);
        q.onerror = () => rej(q.error);
      };
      r.onerror = () => rej(r.error);
    }));
    await check('IndexedDB holds the flat workspace root', async () =>
      assert((await dbNames()).includes('main.asm')));
    await check('Blink cwd is /workspace at boot', async () =>
      assert.strictEqual(await page.evaluate(() =>
        window.BlinkFasm.boot().then(m => m.FS.cwd())), '/workspace'));
    await check('Blink /workspace mirrors IndexedDB at boot, before any command', async () =>
      assert.deepStrictEqual(await page.evaluate(() =>
        window.BlinkFasm.boot().then(m => m.FS.readdir('/workspace').filter(n => n !== '.' && n !== '..').sort())),
        ['greet.inc', 'main.asm']));
    const dlP = page.waitForEvent('download', { timeout: 60000 });
    await page.fill('#termin', 'fasm main.asm program');
    await page.press('#termin', 'Enter');
    await dlP;
    await page.waitForTimeout(1500);
    await check('fasm output is synced back into IndexedDB', async () =>
      assert((await dbNames()).includes('program')));
    await check('fasm output is inside Blink /workspace', async () =>
      assert(await page.evaluate(() =>
        window.BlinkFasm.boot().then(m => m.FS.readFile('/workspace/program').length > 100))));
    await page.reload();
    await page.waitForSelector('#fasmBtn');
    await page.waitForTimeout(1800);
    await check('output survives a reload (both sides really in sync)', async () =>
      assert(/EXEprogram233B/.test(await page.textContent('#filelist'))));
    await check('Blink /workspace is re-mirrored from IndexedDB after reload', async () =>
      assert(await page.evaluate(() =>
        window.BlinkFasm.boot().then(m => m.FS.readFile('/workspace/program').length === 233))));
    await check('no page errors on the http cwd-sync path', () => assert.deepStrictEqual(errors, []));
    await ctx.close();
    await new Promise(r => srv.close(r));
  }

  await browser.close();
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
