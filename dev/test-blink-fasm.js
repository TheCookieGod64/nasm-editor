// End-to-end test for FASM inside the Blink x86-64-linux emulator.
// Runs the *real* prebuilt blinkenlib.wasm + the *real* fasm.x64 ELF in Node,
// then checks that index.html embeds exactly the same bytes.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const tc = path.join(__dirname, 'toolchain');
const blinkWasm = fs.readFileSync(path.join(tc, 'blinkenlib.wasm'));
const fasmElf = fs.readFileSync(path.join(tc, 'fasm.x64'));
const glue = fs.readFileSync(path.join(tc, 'blinkenlib.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

let pass = 0, fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, e.message); }
};

check('blinkenlib.wasm is a real wasm module', () =>
  assert.strictEqual(blinkWasm.subarray(0, 4).toString('hex'), '0061736d'));
check('fasm.x64 is a static x86-64 ELF', () => {
  assert.strictEqual(fasmElf.subarray(0, 4).toString('hex'), '7f454c46');
  assert.strictEqual(fasmElf[4], 2);
});
check('blink glue is a classic script (no import.meta / ES export)', () => {
  assert(!glue.includes('var _scriptName = import.meta.url;'));
  assert(!glue.includes("new URL('blinkenlib.wasm', import.meta.url)"));
  assert(!glue.includes('export default blinkenlib;'));
  assert(glue.includes('var BlinkenlibModule = blinkenlib;'));
});
check('index.html embeds the blink wasm + fasm.x64 bytes', () => {
  const bw = /"blinkenlib\.wasm":"([A-Za-z0-9+/=]+)"/.exec(html);
  const fe = /"fasm\.x64":"([A-Za-z0-9+/=]+)"/.exec(html);
  assert(bw, 'blinkenlib.wasm not in WASM_B64');
  assert(fe, 'fasm.x64 not in WASM_B64');
  assert.strictEqual(Buffer.from(bw[1], 'base64').equals(blinkWasm), true);
  assert.strictEqual(Buffer.from(fe[1], 'base64').equals(fasmElf), true);
});
check('index.html has the FASM UI, glue and runner', () => {
  for (const s of ['id="fasmBtn"', 'Assemble with FASM', 'var BlinkenlibModule = blinkenlib;',
                   'global.BlinkFasm', 'res.blink && res.status === 0',
                   'fasmOutputName()', 'FASM (via Blink emulator)']) {
    assert(html.includes(s), 'missing ' + s);
  }
});
check('index.html has no external script/link/fetch for blink', () => {
  assert(!html.includes('blinkenlib.wasm", import.meta.url'));
});

// ---- real assembly through Blink, using the dev sources ----
async function bootBlinkFasm() {
  const ctx = {
    console,
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    Uint8Array, DataView, Map, String, Promise, Error,
    setTimeout, clearTimeout,
    WASM_B64: {
      'blinkenlib.wasm': blinkWasm.toString('base64'),
      'fasm.x64': fasmElf.toString('base64')
    }
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  // The glue is a classic script: `var BlinkenlibModule = ...` becomes a
  // property of the context. It only needs `window` to look like a browser.
  vm.createContext(ctx);
  vm.runInContext(glue, ctx, { filename: 'blinkenlib.js' });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'blink-fasm.js'), 'utf8'), ctx,
    { filename: 'blink-fasm.js' });
  return ctx.BlinkFasm;
}

(async () => {
  const BlinkFasm = await bootBlinkFasm();
  check('BlinkFasm API is registered', () => {
    assert.strictEqual(typeof BlinkFasm.assemble, 'function');
    assert.strictEqual(BlinkFasm.guest, '/bin/fasm');
  });
  const files = new Map();
  files.set('main.asm', new TextEncoder().encode([
    "include 'greet.inc'",
    'format ELF64 executable 3',
    'entry _start',
    'segment readable executable',
    '_start:',
    '  mov eax, 60',
    '  xor edi, edi',
    '  syscall',
    ''
  ].join('\n')));
  files.set('greet.inc', new TextEncoder().encode('; hello from an included file\n'));

  const res = await BlinkFasm.assemble({ files, input: 'main.asm', output: 'program', flags: '-m 32768' });
  check('blink assembles with fasm.x64 (exit 0)', () => assert.strictEqual(res.status, 0));
  check('fasm prints its banner and pass count', () =>
    assert(res.lines.some(l => /flat assembler  version 1\.73\.35/.test(l.t)) &&
           res.lines.some(l => /passes, \d+ bytes/.test(l.t))));
  check('the ELF output is collected back out of blink', () => {
    const out = res.files.get(res.output);
    assert(out, 'no output file collected');
    assert(out.length > 100, 'output too small: ' + out.length);
    assert.strictEqual(Buffer.from(out.subarray(0, 4)).toString('hex'), '7f454c46');
  });
  check('workspace files are visible inside blink (include resolved)', () =>
    assert(res.files.has('greet.inc') && res.files.has('main.asm')));

  const bad = await BlinkFasm.assemble({ files, input: 'missing.asm', output: 'bad.bin' });
  check('fasm errors are reported with a nonzero status', () => {
    assert.notStrictEqual(bad.status, 0);
    assert(bad.lines.some(l => l.err && /error: source file not found/.test(l.t)));
  });
  check('blink is booted lazily exactly once', () => {
    assert.strictEqual(BlinkFasm.boot(), BlinkFasm.boot());
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
