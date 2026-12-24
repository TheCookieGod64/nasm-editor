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

setTimeout(() => {
  try {
    check('core loaded', !!window.NasmCore, typeof window.NasmCore);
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
    check('highlight: label colored', Array.from(hl.querySelectorAll('.tok-lab')).some(e => e.textContent === '_start') && Array.from(hl.querySelectorAll('.tok-lab')).some(e => e.textContent === 'msg'));
    $('editor').value = 'nop ; hi there\n';
    $('editor').dispatchEvent(new window.Event('input'));
    check('highlight updates on type', $('highlightCode').querySelector('.tok-com').textContent.indexOf('hi there') >= 0 && $('gutter').children.length === 2, $('gutter').children.length);
    $('editor').value = 'global _start\n'; $('editor').dispatchEvent(new window.Event('input'));
    check('cmd preview default', $('cmdpreview').textContent === '$ nasm -f elf64 main.asm -o main.o', $('cmdpreview').textContent);
    check('link preview pretyped', $('linkpreview').textContent === '$ ld main.o -o program', $('linkpreview').textContent);
    check('flags label is FLAGS', document.querySelector('label[for="extra"]').textContent === 'FLAGS');
    check('linker select default ld', $('linkdriver').value === 'ld');

    // Compile with NASM (wrapped form)
    $('compileBtn').click();
    let termTxt = $('term').textContent;
    check('compile logged command', termTxt.indexOf('$ nasm -f elf64 main.asm -o main.o') >= 0);
    check('compile OK logged', /OK: main\.o/.test(termTxt), termTxt.slice(-300));
    check('file list has main.o', $('filelist').textContent.indexOf('main.o') >= 0, $('filelist').textContent);
    check('link inputs updated to output', $('linkinputs').value === 'main.o', $('linkinputs').value);

    // Link (pre-typed command, just press Link)
    $('linkBtn').click();
    termTxt = $('term').textContent;
    check('link OK logged', /OK: program/.test(termTxt), termTxt.slice(-300));
    check('run note visible', $('runNote').style.display === 'block' && $('runNote').textContent.indexOf('chmod +x program') >= 0, $('runNote').textContent);
    check('file list has program', $('filelist').textContent.indexOf('program') >= 0);

    $('linkdriver').value = 'gcc';
    $('linkflags').value = '-nostdlib -static';
    $('linkflags').dispatchEvent(new window.Event('input'));
    check('link preview gcc', $('linkpreview').textContent === '$ gcc -nostdlib -static main.o -o program', $('linkpreview').textContent);
    $('linkBtn').click();
    check('gcc wrapped link ok', /OK: program/.test($('term').textContent.slice(-600)), $('term').textContent.slice(-300));
    $('linkdriver').value = 'ld';
    $('linkflags').value = '';
    $('linkflags').dispatchEvent(new window.Event('input'));
    // Terminal: type a full gcc command yourself
    $('termin').value = 'gcc -nostdlib -static -o program2 main.o';
    $('runBtn').click();
    check('terminal gcc worked', $('filelist').textContent.indexOf('program2') >= 0, $('term').textContent.slice(-300));

    // Terminal: file + hexdump + ls
    $('termin').value = 'file program';
    $('runBtn').click();
    check('terminal file works', /ELF 64-bit.*executable/.test($('term').textContent));
    $('termin').value = 'hexdump main.o';
    $('runBtn').click();
    check('terminal hexdump works', $('term').textContent.indexOf('7f 45 4c 46') >= 0 || $('term').textContent.indexOf('7f 45') >= 0);

    // Format switch to bin updates preview + output default
    $('format').value = 'bin';
    $('format').dispatchEvent(new window.Event('change'));
    check('bin preview', $('cmdpreview').textContent.indexOf('-f bin') >= 0 && $('cmdpreview').textContent.indexOf('main.bin') >= 0, $('cmdpreview').textContent);
    $('compileBtn').click();
    check('bin compile ok', /OK: main\.bin/.test($('term').textContent), $('term').textContent.slice(-300));
    check('link disabled for bin', $('linkBtn').disabled === true);

    // Back to elf64, break the code, expect error in terminal
    $('format').value = 'elf64';
    $('format').dispatchEvent(new window.Event('change'));
    $('editor').value = 'global _start\nsection .text\n_start:\n    frob rax, 1\n';
    $('compileBtn').click();
    check('error shown for bad instruction', /unsupported instruction/.test($('term').textContent), $('term').textContent.slice(-400));

    // Example switch (with confirm stubbed true)
    window.confirm = () => true;
    $('editor').value = 'global _start\nsection .text\n_start:\n    nop\n';
    $('example').value = 'sum';
    $('example').dispatchEvent(new window.Event('change'));
    check('example sum loaded', $('editor').value.indexOf('Sum 1..100') >= 0);
    $('compileBtn').click();
    check('sum example compiles in UI', /OK: main\.o/.test($('term').textContent.slice(-2000)), $('term').textContent.slice(-400));

    // Explorer: rows, inspector on binary, new file, open source
    check('explorer rows exist', $('filelist').children.length >= 3, $('filelist').children.length);
    check('explorer root label', document.querySelector('.exp-root').textContent.toUpperCase().indexOf('WORKSPACE') >= 0);
    Array.from($('filelist').children).forEach(function (li) { if (li.textContent.indexOf('program') >= 0 && li.textContent.indexOf('program2') < 0) li.click(); });
    check('explorer inspector shows program', $('inspector').style.display === 'block' && $('inspTitle').textContent.indexOf('program') >= 0, $('inspTitle').textContent);
    check('explorer inspector has hex', $('inspBody').textContent.indexOf('7f 45') >= 0, $('inspBody').textContent.slice(0, 80));
    window.prompt = function () { return 'extra.asm'; };
    $('newFileBtn').click();
    check('explorer new file created+opened', $('infile').value === 'extra.asm' && $('filelist').textContent.indexOf('extra.asm') >= 0, $('infile').value);
    Array.from($('filelist').children).forEach(function (li) { if (li.textContent.indexOf('main.asm') >= 0) li.click(); });
    check('explorer open main.asm', $('infile').value === 'main.asm', $('infile').value);

    // .inc / empty text files must open in the editor, not just the inspector
    window.prompt = function () { return 'main.inc'; };
    $('newFileBtn').click();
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
    $('termin').value = 'help'; $('runBtn').click();
    check('help works', $('term').textContent.indexOf('Commands you can type') >= 0);
    $('termin').value = 'clear'; $('runBtn').click();
    check('clear works', $('term').textContent.trim() === '', JSON.stringify($('term').textContent.slice(0, 100)));

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
  } catch (e) {
    console.log('EXCEPTION', e && e.stack || e);
    fail++;
  }
  process.exit(fail ? 1 : 0);
}, 300);
