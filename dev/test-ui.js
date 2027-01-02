const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
const { document } = window;
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x || ''); } };
const $ = id => document.getElementById(id);
const tick = (ms) => new Promise(r => setTimeout(r, ms || 180));
async function click(el) { el.click(); await tick(); }
async function termCmd(t) { $('termin').value = t; await click($('runBtn')); }

setTimeout(async () => {
  try {
    const nasmMod = await window.NasmToolchains.get('nasm');
    const ldMod = await window.NasmToolchains.get('ld');
    check('core loaded', !!window.NasmCore, typeof window.NasmCore);
    check('real NASM WASM loaded', !!nasmMod && !!nasmMod.FS && !!ldMod && !!ldMod.FS);
    check('editor has hello', $('editor').value.indexOf('_start') >= 0);
    check('gutter line count matches', $('gutter').children.length === $('editor').value.split('\n').length, $('gutter').children.length + ' vs ' + $('editor').value.split('\n').length);
    check('highlight layer exists', !!$('highlightCode'));
    var hl = $('highlightCode');
    check('highlight: instruction colored', hl.querySelector('.tok-ins') && hl.querySelector('.tok-ins').textContent === 'mov');
    check('highlight: directive colored', !!hl.querySelector('.tok-dir'));
    check('highlight: string colored', hl.querySelector('.tok-str') && hl.querySelector('.tok-str').textContent.indexOf('Hello') >= 0);
    check('highlight: comment colored', Array.from(hl.querySelectorAll('.tok-com')).some(e => e.textContent.indexOf('Hello World!') >= 0));
    check('highlight: register colored', hl.querySelector('.tok-reg') && hl.querySelector('.tok-reg').textContent === 'rax');
    check('highlight: number colored', hl.querySelector('.tok-num') && hl.querySelector('.tok-num').textContent === '10');
    var saveEditor = $('editor').value;
    $('editor').value = 'mov al, 0100_0111b\n'; $('editor').dispatchEvent(new window.Event('input'));
    var binTok = $('highlightCode').querySelector('.tok-num');
    check('highlight: binary literal with underscores is one token',
      !!binTok && binTok.textContent === '0100_0111b', binTok ? binTok.textContent : 'none');
    $('editor').value = saveEditor; $('editor').dispatchEvent(new window.Event('input'));
    check('highlight: label colored', Array.from(hl.querySelectorAll('.tok-lab')).some(e => e.textContent === '_start') && Array.from(hl.querySelectorAll('.tok-lab')).some(e => e.textContent === 'msg'));
    $('editor').value = 'nop ; hi there\n';
    $('editor').dispatchEvent(new window.Event('input'));
    check('highlight updates on type', $('highlightCode').querySelector('.tok-com').textContent.indexOf('hi there') >= 0 && $('gutter').children.length === 2, $('gutter').children.length);
    $('editor').value = 'global _start\n'; $('editor').dispatchEvent(new window.Event('input'));
    check('cmd preview default', $('cmdpreview').textContent === '$ nasm -f elf64 main.asm -o main.o', $('cmdpreview').textContent);
    check('link preview pretyped (locked static + musl)', $('linkpreview').textContent === '$ ld -static main.o -o program -lc', $('linkpreview').textContent);
    check('flags label is FLAGS', document.querySelector('label[for="extra"]').textContent === 'FLAGS');
    check('linker select default ld', $('linkdriver').value === 'ld');
    check('linker select is locked (not editable)', $('linkdriver').disabled === true && $('linkdriver').options.length === 1);

    // Restore a real example and compile with real NASM 3.02 WASM
    window.confirm = () => true;
    $('example').value = 'hello';
    $('example').dispatchEvent(new window.Event('change'));
    await click($('compileBtn'));
    let termTxt = $('term').textContent;
    check('compile logged command', termTxt.indexOf('$ nasm -f elf64 main.asm -o main.o') >= 0);
    check('compile OK logged', /OK: main\.o/.test(termTxt), termTxt.slice(-300));
    check('file list has main.o', $('filelist').textContent.indexOf('main.o') >= 0, $('filelist').textContent);
    check('link inputs updated to output', $('linkinputs').value === 'main.o', $('linkinputs').value);

    // Link with real GNU ld 2.44 WASM
    await click($('linkBtn'));
    termTxt = $('term').textContent;
    check('link OK logged', /OK: program/.test(termTxt), termTxt.slice(-300));
    check('run note visible', $('runNote').style.display === 'block' && $('runNote').textContent.indexOf('chmod +x program') >= 0, $('runNote').textContent);
    check('file list has program', $('filelist').textContent.indexOf('program') >= 0);

    // no gcc at all — the linker is always ld -static
    $('linkflags').value = '-nostdlib -static';
    $('linkflags').dispatchEvent(new window.Event('input'));
    check('link preview with flags', $('linkpreview').textContent === '$ ld -static main.o -o program -lc -nostdlib -static', $('linkpreview').textContent);
    await click($('linkBtn'));
    check('ld static link ok', /OK: program/.test($('term').textContent.slice(-600)), $('term').textContent.slice(-300));
    $('linkflags').value = '';
    $('linkflags').dispatchEvent(new window.Event('input'));

    await termCmd('ld -static -o program2 main.o');
    check('terminal ld worked', $('filelist').textContent.indexOf('program2') >= 0, $('term').textContent.slice(-300));
    // gcc is gone entirely: no driver, no shim, no rewriting to ld.
    check('no gccToLd shim in the page', typeof window.gccToLd === 'undefined' && !html.includes('function gccToLd'));
    await termCmd('gcc -nostdlib -static -o program3 main.o');
    check('gcc is command not found', /bash: gcc: command not found/.test($('term').textContent), $('term').textContent.slice(-260));
    check('gcc produced no output file', $('filelist').textContent.indexOf('program3') < 0);
    await termCmd('file program');
    check('terminal file works', /ELF 64-bit.*executable/.test($('term').textContent));
    await termCmd('hexdump main.o');
    check('terminal hexdump works', $('term').textContent.indexOf('7f 45 4c 46') >= 0 || $('term').textContent.indexOf('7f 45') >= 0);

    // Real NASM -f bin
    $('format').value = 'bin';
    $('format').dispatchEvent(new window.Event('change'));
    check('bin preview', $('cmdpreview').textContent.indexOf('-f bin') >= 0 && $('cmdpreview').textContent.indexOf('main.bin') >= 0, $('cmdpreview').textContent);
    await click($('compileBtn'));
    check('bin compile ok', /OK: main\.bin/.test($('term').textContent), $('term').textContent.slice(-300));
    check('link disabled for bin', $('linkBtn').disabled === true);

    // Real NASM error reporting
    $('format').value = 'elf64';
    $('format').dispatchEvent(new window.Event('change'));
    $('editor').value = 'global _start\nsection .text\n_start:\n    frob rax, 1\n';
    await click($('compileBtn'));
    check('error shown for bad instruction', /error:/i.test($('term').textContent) && !/OK: main\.o/.test($('term').textContent.slice(-400)), $('term').textContent.slice(-400));

    // Example switch + macro/include support in real NASM
    $('editor').value = 'global _start\nsection .text\n_start:\n    nop\n';
    $('example').value = 'sum';
    $('example').dispatchEvent(new window.Event('change'));
    check('example sum loaded', $('editor').value.indexOf('Sum 1..100') >= 0);
    await click($('compileBtn'));
    check('sum example compiles in UI', /OK: main\.o/.test($('term').textContent.slice(-2000)), $('term').textContent.slice(-400));

    // Real NASM preprocessor: %macro, %%local, %ifstr, %include from workspace
    window.prompt = function () { return 'stdio.inc'; };
    await click($('newFileBtn'));
    $('editor').value = '%macro say 1\n    section .data\n    %%msg db %1, 10\n    %%len equ $ - %%msg\n    section .text\n    mov rax, 1\n    mov rdi, 1\n    lea rsi, [rel %%msg]\n    mov rdx, %%len\n    syscall\n%endmacro\n';
    $('editor').dispatchEvent(new window.Event('input'));
    window.prompt = function () { return 'macrotest.asm'; };
    await click($('newFileBtn'));
    $('editor').value = '%include "stdio.inc"\nglobal _start\nsection .text\n_start:\n    say "macro works!"\n    mov rax, 60\n    xor rdi, rdi\n    syscall\n';
    $('editor').dispatchEvent(new window.Event('input'));
    await termCmd('nasm -f elf64 macrotest.asm -o macrotest.o');
    var macroLog = $('term').textContent.split('$ nasm -f elf64 macrotest.asm -o macrotest.o').pop();
    check('real NASM %include/%macro/%% works', $('filelist').textContent.indexOf('macrotest.o') >= 0 && !/error:/i.test(macroLog), macroLog.slice(-400));

    // Explorer: rows, inspector on binary, new file, open source
    check('explorer rows exist', $('filelist').children.length >= 3, $('filelist').children.length);
    check('explorer root label', document.querySelector('.exp-root').textContent.toUpperCase().indexOf('WORKSPACE') >= 0);
    Array.from($('filelist').children).forEach(function (li) { if (li.textContent.indexOf('program') >= 0 && li.textContent.indexOf('program2') < 0) li.click(); });
    check('explorer inspector shows program', $('inspector').style.display === 'block' && $('inspTitle').textContent.indexOf('program') >= 0, $('inspTitle').textContent);
    check('explorer inspector has hex', $('inspBody').textContent.indexOf('7f 45') >= 0, $('inspBody').textContent.slice(0, 80));
    window.prompt = function () { return 'extra.asm'; };
    await click($('newFileBtn'));
    check('explorer new file created+opened', $('infile').value === 'extra.asm' && $('filelist').textContent.indexOf('extra.asm') >= 0, $('infile').value);
    Array.from($('filelist').children).forEach(function (li) { if (li.textContent.indexOf('main.asm') >= 0) li.click(); });
    check('explorer open main.asm', $('infile').value === 'main.asm', $('infile').value);

    // .inc / empty text files must open in the editor, not just the inspector
    window.prompt = function () { return 'main.inc'; };
    await click($('newFileBtn'));
    check('new .inc opened in editor', $('infile').value === 'main.inc' && $('fname').textContent === 'main.inc', $('infile').value);
    $('editor').value = 'DB 0x41\n';
    $('editor').dispatchEvent(new window.Event('input'));
    Array.from($('filelist').children).forEach(function (li) { if (li.textContent.indexOf('main.asm') >= 0) li.click(); });
    check('switch back to main.asm', $('infile').value === 'main.asm');
    Array.from($('filelist').children).forEach(function (li) { if (li.textContent.indexOf('main.inc') >= 0) li.click(); });
    check('clicking main.inc opens it in editor', $('infile').value === 'main.inc' && $('editor').value === 'DB 0x41\n', $('infile').value + ' | ' + JSON.stringify($('editor').value));
    Array.from($('filelist').children).forEach(function (li) { if (li.textContent.indexOf('main.asm') >= 0) li.click(); });

    // Tab key inserts 0x09 (1 byte), not 4x 0x20, and examples use 0x09
    check('example uses tab 0x09 not 4 spaces', $('editor').value.indexOf('\t') >= 0 && $('editor').value.indexOf('    ') < 0);
    var beforeLen = $('editor').value.length;
    $('editor').selectionStart = $('editor').selectionEnd = 0;
    var tabEv = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    $('editor').dispatchEvent(tabEv);
    check('Tab key adds 1 byte (0x09)', $('editor').value.length === beforeLen + 1 && $('editor').value.charCodeAt(0) === 9);

    // help + clear via terminal
    await termCmd('help');
    check('help works', $('term').textContent.indexOf('Commands you can type') >= 0);
    await termCmd('clear');
    check('clear works', $('term').textContent.trim() === '', JSON.stringify($('term').textContent.slice(0, 100)));

    // ---- the Albert check card on index.html ITSELF ----
    const roast = document.querySelector('.card.roast');
    check('albert check card exists in index.html', !!roast);
    const roastText = roast ? roast.textContent : '';
    check('albert check card lists all four assemblers',
      ['nasm', 'GNU AS', 'uasm', 'fasm'].every(t => roastText.indexOf(t) >= 0) &&
      /Four real assemblers/.test(roastText), roastText.slice(0, 120));
    check('albert check card mentions musl libc at /lib/libc.a and -lc',
      /musl 1\.2\.5/.test(roastText) && /libc\.a/.test(roastText) &&
      /\/lib\/libc\.a/.test(roastText) && /-lc/.test(roastText) &&
      /extern printf/.test(roastText) && /PT_INTERP/.test(roastText));
    check('albert check card mentions Blink /workspace + IndexedDB and verbatim strings',
      /Blink/.test(roastText) && /\/workspace/.test(roastText) &&
      /IndexedDB/.test(roastText) && /verbatim/.test(roastText));
    check('albert check score counts the assemblers and the libc',
      /Playgrounds 0 — 4 assemblers \+ 1 libc \+ 1 html file/.test(roastText));
    const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
    check('README albert check names the four assemblers and musl libc',
      /\*\*albert check:\*\* four assemblers \(`nasm`, `as`, `uasm`, `fasm`\) \+ musl `libc\.a`/.test(readme));
    check('README has an Albert check section about the card in the page',
      /## Albert check \(in the page itself\)/.test(readme) &&
      /Playgrounds 0 — 4 assemblers \+ 1 libc \+ 1 html file/.test(readme));

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
  } catch (e) {
    console.log('EXCEPTION', e && e.stack || e);
    fail++;
  }
  process.exit(fail ? 1 : 0);
}, 300);
