// The linker wrapper is locked to `ld -static` against the embedded musl libc.
// Real end-to-end test: real NASM WASM + real GNU ld WASM + real musl 1.2.5
// libc.a (zstd-decompressed from the base64 in index.html), in jsdom.
//
//   NODE_PATH=/path/to/node_modules node dev/test-musl-static.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
const $ = id => window.document.getElementById(id);
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x === undefined ? '' : x); } };
const click = el => el.dispatchEvent(new window.Event('click', { bubbles: true }));

const LIBC_ASM = [
  'extern printf',
  'global _start',
  'section .data',
  'msg db "hi from libc %d", 10, 0',
  'section .text',
  '_start:',
  '  mov esi, 42',
  '  mov rdi, msg',
  '  xor eax, eax',
  '  call printf',
  '  mov eax, 60',
  '  xor edi, edi',
  '  syscall',
  ''
].join('\n');

setTimeout(async () => {
  try {
    const T = window.NasmToolchains;

    // ---- the wrapper is not editable ----
    check('linker select is disabled', $('linkdriver').disabled === true);
    check('linker select has exactly one option', $('linkdriver').options.length === 1, $('linkdriver').options.length);
    check('linker option is ld -static (musl libc)', /ld -static \(musl libc\)/.test($('linkdriver').options[0].textContent));
    check('default preview is locked static + musl', $('linkpreview').textContent === '$ ld -static main.o -o program -lc', $('linkpreview').textContent);
    check('UI documents the lock', /Locked to ld -static/.test($('winLink').textContent));

    // ---- flags cannot turn static linking back on/off ----
    $('linkflags').value = '-Bdynamic -shared -pie -call_shared -dynamic-linker /lib/ld.so -dy -e _start';
    $('linkflags').dispatchEvent(new window.Event('input'));
    const preview = $('linkpreview').textContent;
    check('anti-static flags stripped from FLAGS', preview === '$ ld -static main.o -o program -lc -e _start', preview);
    check('-static still first and -lc still present', /^\$ ld -static .* -lc /.test(preview));
    for (const bad of ['-Bdynamic', '-shared', '-pie', '-call_shared', '-dynamic-linker', '/lib/ld.so', '-dy']) {
      check('blocked flag ' + bad, !preview.includes(bad));
    }
    $('linkflags').value = '';
    $('linkflags').dispatchEvent(new window.Event('input'));

    // ---- real link through the actual Link button ----
    window.confirm = () => true;
    $('editor').value = LIBC_ASM;
    $('editor').dispatchEvent(new window.Event('input'));
    await click($('compileBtn'));
    await new Promise(r => setTimeout(r, 300));
    check('NASM assembled printf object', !!T.file('main.o'), $('term').textContent.slice(-300));

    await click($('linkBtn'));
    await new Promise(r => setTimeout(r, 800));
    const term = $('term').textContent;
    check('wrapper ran the locked ld -static -lc command', term.includes('$ ld -static main.o -o program -lc'), term.slice(-400));

    const elf = T.file('program');
    check('link produced an ELF in the workspace', !!elf && elf.length > 10000, elf && elf.length);
    check('ELF magic + 64-bit', !!elf && Buffer.from(elf.subarray(0, 4)).toString('hex') === '7f454c46' && elf[4] === 2);

    if (elf) {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nasm-editor-musl-'));
      const bin = path.join(tmp, 'program');
      fs.writeFileSync(bin, Buffer.from(elf));
      const nm = execFileSync('nm', [bin], { encoding: 'utf8' });
      check('musl printf is actually linked in', /\bT printf\b/.test(nm) && /vfprintf/.test(nm));
      const hdr = execFileSync('readelf', ['-h', bin], { encoding: 'utf8' });
      check('output is EXEC, not DYN', /Type:\s+EXEC/.test(hdr), hdr.split('\n').filter(l => /Type:/.test(l)).join(''));
      const dyn = execFileSync('readelf', ['-d', bin], { encoding: 'utf8' });
      check('no dynamic section (no PT_INTERP / shared libs)', /There is no dynamic section/.test(dyn), dyn.slice(0, 200));
      const ph = execFileSync('readelf', ['-l', bin], { encoding: 'utf8' });
      check('no INTERP program header', !/INTERP/.test(ph));
      fs.chmodSync(bin, 0o755);
      const out = execFileSync(bin, { encoding: 'utf8' });
      check('static musl binary runs and prints', out === 'hi from libc 42\n', JSON.stringify(out));
    }

    // ---- step 3 (Unicorn WASM debugger) uses the same static musl link ----
    const D = window.NasmDebugger;
    const loaded = await D.buildFromEditor();
    check('debugger loads the musl-linked ELF', loaded === true, $('dbgStatus').textContent);
    check('debug.elf is in the workspace', !!T.file('debug.elf'));
    if (loaded) {
      await D.run();
      const s = D.state();
      check('debugger runs musl printf (writev)', s.out === 'hi from libc 42\n', JSON.stringify(s.out));
      check('debugger program exited 0', s.stopped && s.exitCode === 0, JSON.stringify({ stopped: s.stopped, exitCode: s.exitCode }));
    }

    // ---- the terminal is deliberately NOT locked ----
    const res = await T.run('ld -o manual.bin main.o -lc', 'ld');  // no -static typed
    check('terminal ld without -static is still allowed', !res.lines.some(l => l.err), JSON.stringify(res.lines.slice(0, 4)));
    check('terminal command is not rewritten to -static', !res.lines.some(l => l.t.includes('ld -static')));
    check('musl libc is installed for terminal ld too', !!T.file('manual.bin'), $('term').textContent.slice(-300));

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
  } catch (e) {
    console.error('FATAL', e);
    process.exit(1);
  }
}, 1000);
