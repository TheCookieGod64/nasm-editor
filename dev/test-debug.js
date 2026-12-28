// End-to-end test of the embedded Unicorn WASM debugger inside index.html.
// Requires jsdom (e.g. NODE_PATH=/path/to/node_modules node dev/test-debug.js).
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
const { document } = window;
const $ = id => document.getElementById(id);
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x || ''); } };

setTimeout(async () => {
  try {
    const D = window.NasmDebugger;
    check('debugger exposed', !!D && typeof D.buildFromEditor === 'function');
    check('debugger UI present', !!$('dbgRegs') && !!$('dbgOut') && !!$('loadDbgBtn'));

    // 1. Hello world: load + run under Unicorn WASM
    check('hello loaded into Unicorn', await D.buildFromEditor(), $('dbgStatus').textContent);
    check('entry at 0x401000', D.state().rip === 0x401000, D.state());
    await D.run();
    let s = D.state();
    check('hello output', s.out === 'Hello World!\n', JSON.stringify(s));
    check('hello exit 0', s.stopped && s.exitCode === 0, JSON.stringify(s));
    check('debug.elf in workspace', $('filelist').textContent.indexOf('debug.elf') >= 0);

    // 2. Step mode + registers
    check('reload for stepping', await D.buildFromEditor());
    await D.step(); // mov rax, 1
    s = D.state();
    check('step 1 executes mov rax,1', s.steps === 1 && s.rax === 1, JSON.stringify(s));
    check('RIP advanced past entry', s.rip > 0x401000 && s.rax === 1, s.rip.toString(16));
    check('registers rendered', $('dbgRegs').textContent.indexOf('RAX 0x0000000000000001') >= 0, $('dbgRegs').textContent.slice(0, 120));

    // 3. SUM example with breakpoint on .loop
    window.confirm = () => true;
    $('example').value = 'sum';
    $('example').dispatchEvent(new window.Event('change'));
    check('sum loaded into Unicorn', await D.buildFromEditor());
    $('dbgBpIn').value = '.loop';
    $('addBpBtn').click();
    check('breakpoint resolved from label', D.state().breakpoints.length === 1 && D.state().breakpoints[0] > 0x401000, JSON.stringify(D.state().breakpoints));
    await D.run();
    s = D.state();
    check('stopped at .loop breakpoint', !s.stopped && s.breakpoints.indexOf(s.rip) >= 0, JSON.stringify(s));
    $('dbgClearBps').click(); // breakpoints persist across loads by design
    await D.run();
    s = D.state();
    check('sum output 5050', s.out === '5050\n', JSON.stringify(s));
    check('sum exit 0', s.stopped && s.exitCode === 0, JSON.stringify(s));

    // 4. ECHO example with stdin
    $('example').value = 'echo';
    $('example').dispatchEvent(new window.Event('change'));
    $('dbgStdin').value = 'hello stdin\n';
    check('echo loaded', await D.buildFromEditor());
    await D.run();
    s = D.state();
    check('echo stdin->stdout', s.out === 'hello stdin\n' && s.stopped && s.exitCode === 0, JSON.stringify(s));

    // 5. Real NASM preprocessor end-to-end: %include + %macro + %%local labels.
    // The editor's open file is a first-class thing now, so build stdio.inc with
    // the New file flow and then switch the editor back to main.asm. Typing the
    // name into the "Input file" field no longer creates or renames files.
    const openRow = (n) => {
      const li = Array.from($('filelist').children).find(x => x.textContent.indexOf(n) >= 0);
      if (li) li.click();
      return !!li;
    };
    window.prompt = function () { return 'stdio.inc'; };
    $('newFileBtn').click();
    await new Promise(r => setTimeout(r, 50));
    check('stdio.inc is the open editor file', $('fname').textContent === 'stdio.inc' && $('infile').value === 'stdio.inc', $('fname').textContent);
    $('editor').value = '%macro say 1\n  section .data\n  %%msg db %1, 10\n  %%len equ $ - %%msg\n  section .text\n  mov rax, 1\n  mov rdi, 1\n  lea rsi, [rel %%msg]\n  mov rdx, %%len\n  syscall\n%endmacro\n';
    $('editor').dispatchEvent(new window.Event('input'));
    check('stdio.inc got the macro body', $('editor').value.indexOf('%macro say') >= 0);
    check('switched back to main.asm', openRow('main.asm') && $('fname').textContent === 'main.asm', $('fname').textContent);
    $('editor').value = '%include "stdio.inc"\nglobal _start\nsection .text\n_start:\n  say "Hello from real NASM WASM!"\n  mov rax, 60\n  xor rdi, rdi\n  syscall\n';
    $('editor').dispatchEvent(new window.Event('input'));
    check('macro/include program built with real NASM+ld WASM', await D.buildFromEditor(), $('term').textContent.slice(-300));
    await D.run();
    s = D.state();
    check('macro/include program runs correctly', s.out === 'Hello from real NASM WASM!\n' && s.stopped && s.exitCode === 0, JSON.stringify(s));

    // Restore hello example for terminal integration tests
    $('example').value = 'hello';
    $('example').dispatchEvent(new window.Event('change'));

    // 6. Terminal integration: help lists debug and debug commands work
    $('termin').value = 'help'; $('runBtn').click();
    check('help lists debug', $('term').textContent.indexOf('Unicorn WASM debugger') >= 0);

    $('termin').value = 'debug'; $('runBtn').click();
    await new Promise(r => setTimeout(r, 50));
    check('terminal debug loads', $('term').textContent.indexOf('Unicorn WASM debugger loaded at') >= 0, $('term').textContent.slice(-300));

    $('termin').value = 'debug step'; $('runBtn').click();
    await new Promise(r => setTimeout(r, 50));
    check('terminal debug step', $('term').textContent.indexOf('Stepped (1)') >= 0, $('term').textContent.slice(-300));

    $('termin').value = 'debug status'; $('runBtn').click();
    await new Promise(r => setTimeout(r, 50));
    check('terminal debug status', $('term').textContent.indexOf('steps: 1') >= 0, $('term').textContent.slice(-300));

    $('termin').value = 'debug clear'; $('runBtn').click();
    await new Promise(r => setTimeout(r, 50));
    check('terminal debug clear', $('term').textContent.indexOf('Breakpoints cleared') >= 0, $('term').textContent.slice(-300));

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
  } catch (e) { console.log('EXCEPTION', e && e.stack || e); fail++; }
  process.exit(fail ? 1 : 0);
}, 400);
