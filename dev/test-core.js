const api = require('./nasm-core.js');
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x || ''); } };
const run = (line, files) => api.execCommand(line, { files });
const enc = s => new TextEncoder().encode(s);
const dec = b => new TextDecoder().decode(b);

const files = new Map([['main.asm', enc('global _start\n')], ['main.o', new Uint8Array([0x7f,0x45,0x4c,0x46,2,1,1,0,0,0,0,0,0,0,0,0,1,0,0,0])]]);
let r = run('ls', files);
check('ls lists files', r.lines.length === 2 && r.lines[0].t.includes('main.asm') && r.lines[1].t.includes('main.o'));

r = run('cat main.asm', files);
check('cat reads text', r.lines.length === 2 && r.lines[0].t === 'global _start');
r = run('cat main.o', files);
check('cat refuses binary', r.lines.length === 1 && r.lines[0].err && /binary file/.test(r.lines[0].t));
r = run('cat nope', files);
check('cat missing file errors', r.lines[0].err && /No such file/.test(r.lines[0].t));
r = run('cat', files);
check('cat usage error', r.lines[0].err && /usage/.test(r.lines[0].t));

r = run('file main.o', files);
check('file detects ELF64', r.lines[0].t.includes('ELF 64-bit LSB relocatable'));
r = run('file main.asm', files);
check('file detects ASCII text', r.lines[0].t.includes('ASCII text'));
r = run('file absent', files);
check('file missing errors', r.lines[0].err);

r = run('hexdump main.o', files);
check('hexdump prints 7f 45 4c 46', r.lines[0].t.startsWith('00000000') && r.lines[0].t.includes('7f 45 4c 46'));
r = run('xxd main.o', files);
check('xxd alias works', r.lines.length === 2 && !r.lines[0].err && r.lines[0].t.startsWith('00000000'));
r = run('hexdump', files);
check('hexdump usage error', r.lines[0].err);

r = run('echo hello world', files);
check('echo works', r.lines.length === 1 && r.lines[0].t === 'hello world');
r = run('pwd', files);
check('pwd works', r.lines[0].t === '/');
r = run('clear', files);
check('clear flag set', r.clear === true);
r = run('help', files);
check('help mentions nasm, ld and debugger', r.lines.some(l => /nasm -f elf64/.test(l.t)) && r.lines.some(l => /Unicorn WASM debugger/.test(l.t)));
check('help lists fasm + musl libc', r.lines.some(l => /fasm main.asm program/.test(l.t)) && r.lines.some(l => /musl libc.a/.test(l.t)));
check('help lists all four assemblers', r.lines.some(l => /as main.s -o/.test(l.t)) && r.lines.some(l => /uasm -elf64/.test(l.t)) && r.lines.some(l => /nasm -f elf64/.test(l.t)));
r = run('frobnicate', files);
check('unknown command errors', r.lines[0].err && /command not found/.test(r.lines[0].t));
r = run('gcc -nostdlib -o program main.o', files);
check('gcc is not a shell command', r.lines[0].err && /command not found/.test(r.lines[0].t) && !/gcc, debug/.test(r.lines[0].t));

r = run('rm main.asm', files);
check('rm deletes file', r.lines.length === 0 && !files.has('main.asm'));
r = run('rm main.asm', files);
check('rm missing errors', r.lines[0].err);
r = run('rm', files);
check('rm usage error', r.lines[0].err);
r = run('', files);
check('empty line returns no lines', r.lines.length === 0);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
