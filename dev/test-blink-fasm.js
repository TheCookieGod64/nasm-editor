// End-to-end test for FASM inside the Blink x86-64-linux emulator.
// Runs the *real* prebuilt blinkenlib.wasm + the *real* fasm.x64 ELF in Node,
// then checks that index.html embeds exactly the same bytes.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const { execFileSync } = require('child_process');

const tc = path.join(__dirname, 'toolchain');
const blinkWasm = fs.readFileSync(path.join(tc, 'blinkenlib.wasm'));
const fasmElf = fs.readFileSync(path.join(tc, 'fasm.x64'));
const glue = fs.readFileSync(path.join(tc, 'blinkenlib.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const libc = execFileSync('zstd', ['-d', '-q', '-c', path.join(tc, 'musl-libc.a.zst')],
  { maxBuffer: 16 * 1024 * 1024 });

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
check('index.html boots Blink with the website and exposes musl to it', () => {
  for (const s of ['BlinkFasm.boot()', 'window.NasmMusl = { bytes: ensureMusl }',
                   'BlinkFasm.runString(line, files)',
                   'active in the background']) assert(html.includes(s), 'missing ' + s);
});

// ---- real assembly through Blink, using the dev sources ----
async function bootBlinkFasm() {
  const ctx = {
    console,
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    Uint8Array, DataView, Map, String, Promise, Error, TextDecoder, TextEncoder,
    setTimeout, clearTimeout,
    WASM_B64: {
      'blinkenlib.wasm': blinkWasm.toString('base64'),
      'fasm.x64': fasmElf.toString('base64')
    },
    NasmMusl: { bytes: () => Promise.resolve(new Uint8Array(libc)) }
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(glue, ctx, { filename: 'blinkenlib.js' });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'blink-fasm.js'), 'utf8'), ctx,
    { filename: 'blink-fasm.js' });
  return { BlinkFasm: ctx.BlinkFasm, ctx };
}

(async () => {
  const { BlinkFasm } = await bootBlinkFasm();
  check('BlinkFasm API is registered', () => {
    assert.strictEqual(typeof BlinkFasm.runString, 'function');
    assert.strictEqual(BlinkFasm.guest, '/bin/fasm');
    assert.strictEqual(BlinkFasm.root, '/workspace');
    assert.strictEqual(BlinkFasm.profile, '/root/.bash_profile');
  });
  const m = await BlinkFasm.boot();
  check('Blink boots once and stays alive', () => assert.strictEqual(BlinkFasm.boot(), BlinkFasm.boot()));
  check('guest cwd is /workspace', () => assert.strictEqual(m.FS.cwd(), '/workspace'));
  check('~/.bash_profile declares the cwd', () =>
    assert(/cd \/workspace/.test(new TextDecoder().decode(m.FS.readFile('/root/.bash_profile')))));
  check('FASM is installed in Blink at /bin/fasm', () =>
    assert(Buffer.from(m.FS.readFile('/bin/fasm')).equals(fasmElf)));
  check('musl libc.a is installed inside Blink', () => {
    assert.strictEqual(m.musl, libc.length);
    BlinkFasm.libc.forEach(p => assert(Buffer.from(m.FS.readFile(p)).equals(libc), p));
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

  // everything is a literal command string: no defaults, no parsing
  const bare = await BlinkFasm.runString('fasm', files);
  check('bare `fasm` just prints FASM usage (no invented main.asm)', () => {
    assert.notStrictEqual(bare.status, 0);
    assert(bare.lines.some(l => /usage: fasm <source> \[output\]/.test(l.t)));
    assert.strictEqual(bare.outputs.length, 0);
  });
  check('bare `fasm` does not create an output', () => assert(!bare.files.has('program')));

  const res = await BlinkFasm.runString('fasm main.asm program', files);
  check('literal command string assembles with fasm.x64', () => assert.strictEqual(res.status, 0));
  check('fasm prints its banner and pass count', () =>
    assert(res.lines.some(l => /flat assembler  version 1\.73\.35/.test(l.t)) &&
           res.lines.some(l => /passes, \d+ bytes/.test(l.t))));
  check('only the produced file is reported as output', () =>
    assert.strictEqual(JSON.stringify(res.outputs), '["program"]'));
  check('the ELF output is collected back out of blink', () => {
    const out = res.files.get('program');
    assert(out, 'no output file collected');
    assert(out.length > 100, 'output too small: ' + out.length);
    assert.strictEqual(Buffer.from(out.subarray(0, 4)).toString('hex'), '7f454c46');
  });
  check('workspace files are visible inside blink (include resolved)', () =>
    assert(res.files.has('greet.inc') && res.files.has('main.asm')));

  check('the whole string is stored verbatim', () =>
    assert.strictEqual(BlinkFasm.last(), 'fasm main.asm program'));
  const flagged = await BlinkFasm.runString('fasm -m 32768 main.asm other.bin', files);
  check('flags in the string reach the guest binary verbatim', () =>
    assert.strictEqual(flagged.status, 0) &&
    flagged.lines.some(l => /32768 kilobytes memory/.test(l.t)));
  check('output is wherever the string says, not assumed', () =>
    assert.strictEqual(JSON.stringify(flagged.outputs), '["other.bin"]'));

  const bad = await BlinkFasm.runString('fasm missing.asm bad.bin', files);
  check('fasm errors are reported with a nonzero status', () => {
    assert.notStrictEqual(bad.status, 0);
    assert(bad.lines.some(l => l.err && /error: source file not found/.test(l.t)));
    assert.strictEqual(JSON.stringify(bad.outputs), '[]');
  });
  const compat = await BlinkFasm.assemble({ files, input: 'main.asm', output: 'compat.bin' });
  check('explicit assemble() produces the named file', () =>
    assert.strictEqual(compat.status, 0) && compat.outputs.includes('compat.bin'));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
