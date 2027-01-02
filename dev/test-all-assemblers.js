// All four assemblers are real terminal commands AND real dropdown options.
// End-to-end against the built index.html with the actual WASM modules
// (NASM, GNU AS, UASM, FASM-in-Blink) plus GNU ld + musl libc.
//
//   NODE_PATH=/path/to/node_modules node dev/test-all-assemblers.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const os = require('os');
const { execFileSync } = require('child_process');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
const $ = id => window.document.getElementById(id);
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x === undefined ? '' : x); } };
const wait = ms => new Promise(r => setTimeout(r, ms));

const GAS_SRC = [
  '.globl _start', '.text', '_start:',
  ' mov $1, %rax', ' mov $1, %rdi', ' mov $msg, %rsi', ' mov $6, %rdx', ' syscall',
  ' mov $60, %rax', ' xor %rdi, %rdi', ' syscall',
  '.section .rodata', 'msg: .ascii "gas!\\n"', ''
].join('\n');
const FASM_OBJ_SRC = [
  'format ELF64', 'extrn printf', 'public _start', "section '.text' executable", '_start:',
  ' mov rdi, msg', ' mov esi, 42', ' xor eax, eax', ' call printf',
  ' mov eax, 60', ' xor rdi, rdi', ' syscall',
  "section '.data' writeable", "msg db 'hi from fasm+libc %d', 10, 0", ''
].join('\n');
const UASM_SRC = [
  'option casemap:none', '.code', 'public _start', '_start:',
  ' mov rax, 60', ' xor rdi, rdi', ' syscall', 'end', ''
].join('\n');

function setEditor(text) {
  $('editor').value = text;
  $('editor').dispatchEvent(new window.Event('input'));
}
async function term(cmd, expectFile) {
  $('termin').value = cmd;
  $('runBtn').click();
  for (let i = 0; i < 80; i++) {
    if (expectFile && window.NasmToolchains.file(expectFile)) return;
    if (/exited with status|command not found|Fatal error/.test($('term').textContent.split('$ ' + cmd).pop() || '')) {
      // give the runner a moment to collect files before concluding
      await wait(100);
      return;
    }
    await wait(100);
  }
}
async function compileBtn() {
  $('compileBtn').click();
  await wait(900);
}
const isElf = b => !!b && b.length > 4 && Buffer.from(b.subarray(0, 4)).toString('hex') === '7f454c46';
const termTail = () => $('term').textContent.trim().split('\n').slice(-6).join(' | ');

setTimeout(async () => {
  try {
    const T = window.NasmToolchains;
    window.confirm = () => true;

    // ---- terminal dispatch: every assembler is a real command ----
    check('toolchain exposes runExtra for as/uasm', typeof T.runExtra === 'function');

    setEditor('global _start\nsection .text\n_start:\n mov rax, 60\n xor rdi, rdi\n syscall\n');
    await term('nasm -f elf64 main.asm -o nasm.o', 'nasm.o');
    check('nasm terminal command works', isElf(T.file('nasm.o')), termTail());

    setEditor(GAS_SRC);
    await term('as main.asm -o gas.o', 'gas.o');
    check('as (GNU AS) terminal command works', isElf(T.file('gas.o')) && T.file('gas.o')[4] === 2, termTail());

    // assemblers can be called repeatedly (fresh Emscripten instance each run)
    await term('as main.asm -o gas2.o', 'gas2.o');
    check('as is reusable', isElf(T.file('gas2.o')), termTail());

    setEditor(UASM_SRC);
    await term('uasm -elf64 -Fo uasm.o main.asm', 'uasm.o');
    check('uasm terminal command works', isElf(T.file('uasm.o')) && T.file('uasm.o')[4] === 2, termTail());
    check('uasm ANSI colours stripped', !/\x1b\[/.test($('term').textContent));
    await term('uasm -elf64 -Fo uasm2.o main.asm', 'uasm2.o');
    check('uasm is reusable', isElf(T.file('uasm2.o')), termTail());

    // ---- dropdown: every assembler builds the right command ----
    $('assembler').value = 'as'; $('assembler').dispatchEvent(new window.Event('change'));
    check('GNU AS preview', $('cmdpreview').textContent === '$ as main.asm -o main.o', $('cmdpreview').textContent);
    setEditor(GAS_SRC);
    await compileBtn();
    check('Compile with GNU AS produces an ELF64 object', isElf(T.file('main.o')) && T.file('main.o')[4] === 2, termTail());

    $('assembler').value = 'uasm'; $('assembler').dispatchEvent(new window.Event('change'));
    check('UASM preview has -elf64 and -Fo before the input',
      $('cmdpreview').textContent === '$ uasm -elf64 -Fo main.o main.asm', $('cmdpreview').textContent);
    setEditor(UASM_SRC);
    await compileBtn();
    check('Compile with UASM produces an ELF64 object', isElf(T.file('main.o')) && T.file('main.o')[4] === 2, termTail());

    $('assembler').value = 'nasm'; $('assembler').dispatchEvent(new window.Event('change'));
    $('example').value = 'hello'; $('example').dispatchEvent(new window.Event('change'));
    await compileBtn();
    check('Compile with NASM still works', isElf(T.file('main.o')), termTail());

    $('example').value = 'fasm'; $('example').dispatchEvent(new window.Event('change'));
    $('fasmBtn').click();
    await wait(1200);
    check('Assemble with FASM still works', isElf(T.file('program')), termTail());

    // ---- ld -static -lc links objects from ANY assembler against musl ----
    for (const obj of ['nasm.o', 'gas.o', 'uasm.o']) {
      const out = 'linked-' + obj.replace('.o', '');
      await term('ld -static -o ' + out + ' ' + obj + ' -lc', out);
      check('ld -static -lc links ' + obj, isElf(T.file(out)) && T.file(out)[4] === 2, termTail());
    }

    // ---- FASM + musl: FASM's ELF64 object links against real musl printf ----
    setEditor(FASM_OBJ_SRC);
    await term('fasm main.asm fasmobj.o', 'fasmobj.o');
    check('FASM produces an ELF64 object with extrn printf', isElf(T.file('fasmobj.o')), termTail());
    await term('ld -static -o fasmprog fasmobj.o -lc', 'fasmprog');
    check('ld -static -lc links the FASM object with musl', isElf(T.file('fasmprog')), termTail());
    if (T.file('fasmprog')) {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nasm-editor-fasm-musl-'));
      const bin = path.join(d, 'fasmprog');
      fs.writeFileSync(bin, Buffer.from(T.file('fasmprog')));
      fs.chmodSync(bin, 0o755);
      check('musl printf is linked into the FASM program',
        /\bT printf\b/.test(execFileSync('nm', [bin], { encoding: 'utf8' })));
      check('FASM + musl program runs natively',
        execFileSync(bin, { encoding: 'utf8' }) === 'hi from fasm+libc 42\n');
    }

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
    process.exit(fail ? 1 : 0);
  } catch (e) {
    console.error('FATAL', e);
    process.exit(1);
  }
}, 1000);
