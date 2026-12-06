'use strict';
const fs = require('fs');
const { execFileSync } = require('child_process');
const core = require('./nasm-core.js');
const DIR = '/tmp/nasmtest';
fs.mkdirSync(DIR, { recursive: true });
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra || ''); }
}
function writeRun(name, bytes, input) {
  const p = DIR + '/' + name;
  fs.writeFileSync(p, bytes);
  fs.chmodSync(p, 0o755);
  try {
    const out = execFileSync(p, { input: input || '', timeout: 5000 });
    return { ok: true, out: out.toString() };
  } catch (e) {
    return { ok: false, out: (e.stdout || '').toString(), err: e.message };
  }
}
function nativeLd(objPath, outName, extra) {
  execFileSync('/usr/bin/ld', (extra || []).concat(['-o', DIR + '/' + outName, objPath]));
}

const HELLO = `global _start
section .data
msg: db "Hello, world!", 10
len: equ $ - msg
section .text
_start:
    mov rax, 1
    mov rdi, 1
    mov rsi, msg
    mov rdx, len
    syscall
    mov rax, 60
    xor rdi, rdi
    syscall
`;

// 1. hello elf64 via my assembler + native ld
{
  const r = core.assemble(HELLO, 'elf64');
  check('hello asm elf64 ok', r.ok, JSON.stringify(r.errors));
  if (r.ok) {
    fs.writeFileSync(DIR + '/hello.o', r.bytes);
    nativeLd(DIR + '/hello.o', 'hello-native');
    const run = writeRun('hello-native', fs.readFileSync(DIR + '/hello-native'));
    check('hello runs (native ld)', run.ok && run.out === 'Hello, world!\n', JSON.stringify(run));
    // my linker
    const l = core.linkElf([{ name: 'hello.o', bytes: r.bytes }], {});
    check('hello link (my ld) ok', l.ok, JSON.stringify(l.errors));
    if (l.ok) {
      const run2 = writeRun('hello-mine', l.bytes);
      check('hello runs (my ld)', run2.ok && run2.out === 'Hello, world!\n', JSON.stringify(run2));
    }
  }
}

// 2. sum loop 1..100 -> "5050\n" (exercises loop, div, stack-free buffer, lea, local labels)
const SUM = `global _start
section .bss
numbuf: resb 32
section .data
nl: db 10
section .text
_start:
    mov ecx, 100
    xor eax, eax
.loop:
    add eax, ecx
    dec ecx
    jnz .loop
    lea rbp, [rel numbuf+32]
.convert:
    xor edx, edx
    mov ecx, 10
    div ecx
    add edx, '0'
    dec rbp
    mov [rbp], dl
    test eax, eax
    jnz .convert
    mov rax, 1
    mov rdi, 1
    mov rsi, rbp
    lea rdx, [rel numbuf+32]
    sub rdx, rbp
    syscall
    mov rax, 1
    mov rdi, 1
    lea rsi, [rel nl]
    mov rdx, 1
    syscall
    mov rax, 60
    xor rdi, rdi
    syscall
`;
{
  const r = core.assemble(SUM, 'elf64');
  check('sum asm ok', r.ok, JSON.stringify(r.errors));
  if (r.ok) {
    const l = core.linkElf([{ name: 'sum.o', bytes: r.bytes }], {});
    check('sum link ok', l.ok, JSON.stringify(l.errors));
    if (l.ok) {
      const run = writeRun('sum-mine', l.bytes);
      check('sum runs -> 5050', run.ok && run.out === '5050\n', JSON.stringify(run));
    }
    fs.writeFileSync(DIR + '/sum.o', r.bytes);
    nativeLd(DIR + '/sum.o', 'sum-native');
    const run2 = writeRun('sum-native', fs.readFileSync(DIR + '/sum-native'));
    check('sum runs (native ld) -> 5050', run2.ok && run2.out === '5050\n', JSON.stringify(run2));
  }
}

// 3. two files + extern call
const MAIN = `global _start
extern print_msg
section .text
_start:
    call print_msg
    mov rax, 60
    mov rdi, 7
    syscall
`;
const UTIL = `global print_msg
section .data
msg: db "From util!", 10
mlen: equ $ - msg
section .text
print_msg:
    mov rax, 1
    mov rdi, 1
    lea rsi, [rel msg]
    mov rdx, mlen
    syscall
    ret
`;
{
  const a = core.assemble(MAIN, 'elf64'), b = core.assemble(UTIL, 'elf64');
  check('two-file asm ok', a.ok && b.ok, JSON.stringify(a.errors) + JSON.stringify(b.errors));
  if (a.ok && b.ok) {
    const l = core.linkElf([{ name: 'main.o', bytes: a.bytes }, { name: 'util.o', bytes: b.bytes }], {});
    check('two-file link ok', l.ok, JSON.stringify(l.errors));
    if (l.ok) {
      const p = DIR + '/two-mine'; fs.writeFileSync(p, l.bytes); fs.chmodSync(p, 0o755);
      try { execFileSync(p); check('two-file exit code 7', false, 'no throw'); }
      catch (e) { check('two-file output+exit7', e.status === 7 && (e.stdout || '').toString() === 'From util!\n', 'status=' + e.status + ' out=' + JSON.stringify((e.stdout || '').toString())); }
    }
  }
}

// 4. elf32 hello (int 0x80)
const HELLO32 = `global _start
section .data
msg: db "Hi32", 10
len: equ $ - msg
section .text
_start:
    mov eax, 4
    mov ebx, 1
    mov ecx, msg
    mov edx, len
    int 0x80
    mov eax, 1
    xor ebx, ebx
    int 0x80
`;
{
  const r = core.assemble(HELLO32, 'elf32');
  check('hello32 asm ok', r.ok, JSON.stringify(r.errors));
  if (r.ok) {
    const l = core.linkElf([{ name: 'h32.o', bytes: r.bytes }], {});
    check('hello32 link ok', l.ok, JSON.stringify(l.errors));
    if (l.ok) {
      const run = writeRun('h32-mine', l.bytes);
      console.log('  (elf32 run:', run.ok ? JSON.stringify(run.out) : 'FAILED ' + run.err + ')');
      check('hello32 runs', run.ok && run.out === 'Hi32\n', JSON.stringify(run));
    }
    try {
      fs.writeFileSync(DIR + '/h32.o', r.bytes);
      nativeLd(DIR + '/h32.o', 'h32-native', ['-m', 'elf_i386']);
      const run2 = writeRun('h32-native', fs.readFileSync(DIR + '/h32-native'));
      check('hello32 runs (native ld -m elf_i386)', run2.ok && run2.out === 'Hi32\n', JSON.stringify(run2));
    } catch (e) { check('hello32 native ld', false, e.message); }
  }
}

// 5. bin format
{
  const src = `org 0x7c00
bits 16
start: jmp main
msg: db "BOOT", 0
main: hlt
`;
  // bits16 unsupported by design; use 32-bit version instead:
  const src32 = `org 0x7c00
start:
    mov eax, 1
    hlt
msg: db "BOOT", 0
`;
  const r = core.assemble(src32, 'bin');
  check('bin asm ok', r.ok, JSON.stringify(r.errors));
  if (r.ok) {
    const s = Buffer.from(r.bytes).toString('latin1');
    check('bin contains string at offset>0', r.bytes.length > 9 && s.indexOf('BOOT') >= 5, 'len=' + r.bytes.length);
  }
}

// 6. errors
{
  const r1 = core.assemble('global _start\nsection .text\n_start:\n frob rax, 1\n', 'elf64');
  check('unsupported instruction errors', !r1.ok && /unsupported/.test(r1.errors.join(' ')), JSON.stringify(r1.errors));
  const r2 = core.assemble('global _start\nsection .text\n_start:\n mov rax, ebx\n', 'elf64');
  check('size mismatch errors', !r2.ok, JSON.stringify(r2.errors));
  const r3 = core.assemble('org 0x100\n_start: jmp missing_label\n', 'bin');
  check('bin undefined label errors', !r3.ok, JSON.stringify(r3.errors));
}

// 7. command layer: nasm wrapped-style, ld typed, gcc typed
{
  const files = new Map();
  files.set('main.asm', new TextEncoder().encode(HELLO));
  let r = core.execCommand('nasm -f elf64 main.asm -o main.o', { files });
  check('cmd nasm ok', files.has('main.o') && !r.lines.some(l => l.err), JSON.stringify(r.lines));
  r = core.execCommand('ld -o program main.o', { files });
  check('cmd ld ok', files.has('program') && !r.lines.some(l => l.err), JSON.stringify(r.lines));
  if (files.has('program')) {
    const run = writeRun('cmd-prog', files.get('program'));
    check('cmd ld program runs', run.ok && run.out === 'Hello, world!\n', JSON.stringify(run));
  }
  r = core.execCommand('gcc -nostdlib -static -o program2 main.o', { files });
  check('cmd gcc -nostdlib ok', files.has('program2') && !r.lines.some(l => l.err), JSON.stringify(r.lines));
  r = core.execCommand('nasm -f elf64 main.asm', { files });
  check('cmd nasm default output main.o', r.lines.length === 0, JSON.stringify(r.lines));
  r = core.execCommand('gcc -o prog3 main.asm', { files });
  check('cmd gcc on .asm ok', files.has('prog3'), JSON.stringify(r.lines));
  r = core.execCommand('ls', { files });
  check('cmd ls lists files', r.lines.some(l => l.t.indexOf('main.o') >= 0), JSON.stringify(r.lines));
  r = core.execCommand('file program', { files });
  check('cmd file program', r.lines.some(l => /ELF 64-bit.*executable/.test(l.t)), JSON.stringify(r.lines));
  r = core.execCommand('boguscmd', { files });
  check('cmd unknown errors', r.lines.some(l => l.err), JSON.stringify(r.lines));
  r = core.execCommand('ld -o x missing.o', { files });
  check('cmd ld missing input errors', r.lines.some(l => l.err), JSON.stringify(r.lines));
  files.set('d.asm', new TextEncoder().encode('global _start\nsection .text\n_start:\n mov rax, VAL\n mov rdi, 0\n syscall\n'));
  r = core.execCommand('nasm -f elf64 d.asm -o d.o -DVAL=60 -g -F dwarf -w+all -l d.lst', { files });
  check('cmd nasm flags -D/-F/-w/-g/-l ok', files.has('d.o') && files.has('d.lst') && !r.lines.some(l => l.err), JSON.stringify(r.lines));
  if (files.has('d.o')) {
    const l2 = core.linkElf([{ name: 'd.o', bytes: files.get('d.o') }], {});
    check('cmd -DVAL=60 program links and exits 0', l2.ok && writeRun('dprog', l2.bytes).ok, JSON.stringify(l2.errors));
  }
  r = core.execCommand('nasm -f elf64 main.asm -o main.o -v', { files });
  check('cmd nasm -v ok', r.lines.some(l => l.t.indexOf('browser build') >= 0), JSON.stringify(r.lines));
}


// 8. labels without colon (like real NASM)
{
  const NO_COLON_LOOP = `global _start
section .text
_start:
    mov ecx, 3
myloop dec ecx
    jnz myloop
    mov rax, 60
    xor rdi, rdi
    syscall
`;
  const r = core.assemble(NO_COLON_LOOP, 'elf64');
  check('no-colon instruction label assembles', r.ok, JSON.stringify(r.errors));
  if (r.ok) {
    const l = core.linkElf([{ name: 'nc.o', bytes: r.bytes }], {});
    check('no-colon label program runs (exit 0)', l.ok && writeRun('ncprog', l.bytes).ok, JSON.stringify(l.errors));
  }
  const LONE = `global _start
section .text
_start
    mov rax, 60
    xor rdi, rdi
    syscall
`;
  const r2 = core.assemble(LONE, 'elf64');
  check('lone label without colon defines _start', r2.ok && r2.labels.some(x => x.name === '_start' && x.global), JSON.stringify(r2.errors) + JSON.stringify(r2.labels));
  const DEFREL = `default rel
global _start
section .data
msg: db "rel ok", 10
section .text
_start:
    mov rax, 1
    mov rdi, 1
    lea rsi, [msg]
    mov rdx, 7
    syscall
    mov rax, 60
    xor rdi, rdi
    syscall
`;
  const r3 = core.assemble(DEFREL, 'elf64');
  check('default rel assembles', r3.ok, JSON.stringify(r3.errors));
  if (r3.ok) {
    const l3 = core.linkElf([{ name: 'dr.o', bytes: r3.bytes }], {});
    const run3 = l3.ok ? writeRun('drprog', l3.bytes) : { ok: false, out: '' };
    check('default rel program runs', run3.ok && run3.out === 'rel ok\n', JSON.stringify(run3));
  }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
