// --- shell.js ---
(function(global) {
'use strict';
function fromU8(bytes) { return new TextDecoder('utf-8').decode(bytes); }
function splitCommand(line) {
  const toks = []; let cur = '', q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q) q = null; else cur += c; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === ' ' || c === '\t') { if (cur !== '') { toks.push(cur); cur = ''; } continue; }
    cur += c;
  }
  if (cur !== '') toks.push(cur);
  return toks;
}
function execCommand(line, env) {
  const files = env.files; const lines = []; const say = (t, err) => lines.push({t, err: !!err});
  try {
    const toks = splitCommand(line.trim()); if (!toks.length) return {lines};
    const cmd = toks[0], args = toks.slice(1);
    if (cmd === 'ls') {
      const names = Array.from(files.keys()).sort();
      if (!names.length) say('(no files)');
      for (const n of names) say(n.padEnd(24) + files.get(n).length + ' bytes');
      return { lines };
    }
    if (cmd === 'cat') {
      if (!args[0]) { say('cat: usage: cat file', true); return { lines }; }
      if (!files.has(args[0])) { say('cat: ' + args[0] + ': No such file or directory', true); return { lines }; }
      const b = files.get(args[0]);
      if (b.indexOf(0) >= 0) { say('cat: ' + args[0] + ': binary file (use hexdump)', true); return { lines }; }
      fromU8(b).split('\n').forEach(l => say(l));
      return { lines };
    }
    if (cmd === 'rm') {
      if (!args[0]) { say('rm: usage: rm file', true); return { lines }; }
      if (!files.has(args[0])) { say('rm: cannot remove \'' + args[0] + '\': No such file or directory', true); return { lines }; }
      files.delete(args[0]); return { lines };
    }
    if (cmd === 'echo') { say(args.join(' ')); return { lines }; }
    if (cmd === 'clear') return { lines, clear: true };
    if (cmd === 'pwd') { say('/'); return { lines }; }
    if (cmd === 'hexdump' || cmd === 'xxd') {
      if (!args[0]) { say(cmd + ': usage: ' + cmd + ' file', true); return { lines }; }
      if (!files.has(args[0])) { say(cmd + ': ' + args[0] + ': No such file or directory', true); return { lines }; }
      const b = files.get(args[0]);
      const rows = [];
      for (let off = 0; off < b.length; off += 16) {
        let hex = '', asc = '';
        for (let i = 0; i < 16; i++) {
          const v = b[off + i];
          hex += (v === undefined ? '   ' : v.toString(16).padStart(2, '0') + ' ');
          asc += v === undefined ? ' ' : (v >= 32 && v < 127 ? String.fromCharCode(v) : '.');
        }
        rows.push(off.toString(16).padStart(8, '0') + '  ' + hex + ' |' + asc + '|');
      }
      if (rows.length) say(rows.join('\n'));
      return { lines };
    }
    if (cmd === 'file') {
      if (!args[0] || !files.has(args[0])) { say('file: ' + (args[0] || '') + ': No such file or directory', true); return { lines }; }
      const b = files.get(args[0]);
      if (b.length > 4 && b[0] === 0x7f && b[1] === 0x45 && b[2] === 0x4c && b[3] === 0x46) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
        const is64 = b[4] === 2, typ = dv.getUint16(16, true);
        say(args[0] + ': ELF ' + (is64 ? '64' : '32') + '-bit LSB ' + (typ === 2 ? 'executable' : typ === 1 ? 'relocatable' : 'shared object'));
      } else if (b.indexOf(0) < 0) say(args[0] + ': ASCII text');
      else say(args[0] + ': data');
      return { lines };
    }
    if (cmd === 'help') {
      ['Commands you can type here:',
       '  nasm -f elf64 main.asm -o main.o   assemble (formats: elf64, elf32, bin)',
       '  ld -o program main.o               link objects into an executable',
       '  ls | cat file | rm file | hexdump file | file file | echo ... | clear',
      ].forEach(l => say(l));
      return { lines };
    }
    say('bash: ' + cmd + ': command not found (try: nasm, ld, ls, cat, hexdump, file, rm, echo, clear, help)', true);
    return { lines };
  } catch (e) {
    say('error: ' + (e && e.message ? e.message : String(e)), true);
    return { lines };
  }
}

global.NasmCore = {execCommand};
})(typeof window !== 'undefined' ? window : globalThis);

// --- examples.js ---
'use strict';
var core = window.NasmCore;
  var HELLO = [
    'section .data',
    '\tmsg db "Hello World!", 10',
    '\tlen equ $ - msg',
    '',
    'section .text',
    '\tglobal _start',
    '',
    '_start:',
    '\tmov rax, 1',
    '\tmov rdi, 1',
    '\tmov rsi, msg',
    '\tmov rdx, len',
    '\tsyscall ; Hello World!',
    '',
    '\tmov rax, 60',
    '\txor rdi, rdi',
    '\tsyscall ; exit code 0',
    ''
  ].join('\n');
  var SUM = [
    '; Sum 1..100 = 5050, printed as decimal text',
    'global _start',
    '',
    'section .bss',
    'numbuf: resb 32',
    '',
    'section .data',
    'nl: db 10',
    '',
    'section .text',
    '_start:',
    '\tmov ecx, 100\t\t; i = 100',
    '\txor eax, eax\t\t; sum = 0',
    '.loop:',
    '\tadd eax, ecx',
    '\tdec ecx',
    '\tjnz .loop',
    '\tlea rbp, [rel numbuf+32]\t; write digits backwards from the end',
    '.convert:',
    '\txor edx, edx',
    '\tmov ecx, 10',
    '\tdiv ecx\t\t\t\t; eax = quotient, edx = remainder',
    '\tadd edx, \'0\'',
    '\tdec rbp',
    '\tmov [rbp], dl',
    '\ttest eax, eax',
    '\tjnz .convert',
    '\tmov rax, 1',
    '\tmov rdi, 1',
    '\tmov rsi, rbp',
    '\tlea rdx, [rel numbuf+32]',
    '\tsub rdx, rbp\t\t; length',
    '\tsyscall',
    '\tmov rax, 1\t\t\t; newline',
    '\tmov rdi, 1',
    '\tlea rsi, [rel nl]',
    '\tmov rdx, 1',
    '\tsyscall',
    '\tmov rax, 60',
    '\txor rdi, rdi',
    '\tsyscall',
    ''
  ].join('\n');
  var ECHO = [
    '; Echo: reads up to 64 bytes from stdin and writes them back',
    '; Try it after downloading:  echo hello | ./program',
    'global _start',
    '',
    'section .bss',
    'buf: resb 64',
    '',
    'section .text',
    '_start:',
    '\tmov rax, 0\t\t\t; read',
    '\tmov rdi, 0\t\t\t; stdin',
    '\tlea rsi, [rel buf]',
    '\tmov rdx, 64',
    '\tsyscall\t\t\t\t; rax = bytes read',
    '\tmov rdx, rax',
    '\tmov rax, 1\t\t\t; write',
    '\tmov rdi, 1\t\t\t; stdout',
    '\tlea rsi, [rel buf]',
    '\tsyscall',
    '\tmov rax, 60\t\t\t; exit',
    '\txor rdi, rdi',
    '\tsyscall',
    ''
  ].join('\n');
  var EXAMPLES = { hello: HELLO, sum: SUM, echo: ECHO };

// --- workspace.js ---
'use strict';
var $ = function (id) { return document.getElementById(id); };
  var editor = $('editor'), gutter = $('gutter'), term = $('term');
  var files = new Map();
  var lastOutput = 'main.o';
  var outputTouched = false;
  var commandHistory = [], histIdx = -1;
  var currentExample = 'hello';

  function enc(s) { return new TextEncoder().encode(s); }
  function store(k, v) { try { localStorage.setItem('nasm-editor:' + k, v); } catch (e) {} }
  function load(k) { try { return localStorage.getItem('nasm-editor:' + k); } catch (e) { return null; } }

  function syncEditor() {
    var name = $('infile').value.trim() || 'main.asm';
    files.set(name, enc(editor.value));
    $('fname').textContent = name;
  }
  function log(text, cls) {
    var span = document.createElement('span');
    if (cls) span.className = cls;
    span.textContent = text + '\n';
    term.appendChild(span);
    term.scrollTop = term.scrollHeight;
  }

// --- wasm-runner.js ---
'use strict';
function commandArgs(line) {
    var args = [], cur = '', quote = null, active = false;
    for (var i = 0; i < line.length; i++) {
      var c = line[i];
      if (quote) { if (c === quote) quote = null; else cur += c; active = true; }
      else if (c === '"' || c === "'") { quote = c; active = true; }
      else if (/\s/.test(c)) { if (active) { args.push(cur); cur = ''; active = false; } }
      else { cur += c; active = true; }
    }
    if (quote) throw Error('Unclosed quote');
    if (active) args.push(cur);
    return args;
  }
  async function runTool(line, tool) {
    var lines = [], args = commandArgs(line).slice(1), mod;
    try {
      mod = await (tool === 'nasm' ? createNasmModule : createLdModule)({print: function(t) { lines.push({t:t,err:false}); }, printErr: function(t) { lines.push({t:t,err:false}); }});
      var fs = mod.FS;
      fs.mkdir('/workspace'); fs.chdir('/workspace');
      files.forEach(function(bytes, name) {
        var path = name.replace(/^\/+/, '');
        if (path.split('/').some(function(x) { return x === '..'; })) return;
        var parts = path.split('/'); parts.pop();
        var dir = '/workspace';
        parts.forEach(function(part) { if (part) { dir += '/' + part; try { fs.mkdir(dir); } catch (_) {} } });
        fs.writeFile('/workspace/' + path, bytes);
      });
      var status = mod.callMain(args);
      if (status) lines.push({t:tool + ' exited with status ' + status,err:true});
      function collect(dir, prefix) {
        fs.readdir(dir).forEach(function(name) {
          if (name === '.' || name === '..') return;
          var path = dir + '/' + name, key = prefix + name, st = fs.stat(path);
          if (fs.isDir(st.mode)) collect(path, key + '/');
          else if (fs.isFile(st.mode)) files.set(key, fs.readFile(path));
        });
      }
      collect('/workspace', '');
    } catch (e) { lines.push({t:tool + ': ' + (e.message || e),err:true}); }
    return {lines:lines};
  }

// --- commands.js ---
'use strict';
async function runCmd(line) {
    if (!line.trim()) return { lines: [] };
    log('$ ' + line, 'cmd');
    syncEditor();
    var tool = /^\s*(nasm|ld)(?:\s|$)/.exec(line);
    var res = tool ? await runTool(line, tool[1]) : core.execCommand(line, { files: files });
    if (res.clear) { term.innerHTML = ''; }
    else res.lines.forEach(function (l) { log(l.t, l.err ? 'err' : ''); });
    renderExplorer();
    if (!hadError(res) && !res.clear) {
      var toks = line.trim().split(/\s+/);
      try {
        if (toks[0] === 'ld') {
          var oi = toks.indexOf('-o');
          var ob = oi >= 0 ? toks[oi + 1] : 'a.out';
          if (ob && files.has(ob)) download(ob);
        } else if (toks[0] === 'nasm' && /(^|\s)-f\s*bin(\s|$)|-fbin(\s|$)/.test(line)) {
          var ni = toks.indexOf('-o');
          var nb = ni >= 0 ? toks[ni + 1] : replaceExt(($('infile').value.trim() || 'main.asm'), '.bin');
          if (nb && files.has(nb)) download(nb);
        }
      } catch (e) { /* download unavailable here; manual buttons still work */ }
    }
    return res;
  }
  function hadError(res) { return res.lines.some(function (l) { return l.err; }); }
  function download(name) {
    var bytes = files.get(name);
    if (!bytes) return;
    if (typeof URL === 'undefined' || !URL.createObjectURL) return;
    var url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

// --- build-controls.js ---
'use strict';
function showRunNote(name, isBin) {
    var note = $('runNote');
    note.style.display = 'block';
    if (isBin) {
      note.innerHTML = 'Flat binary ready: <b class="mono">' + name + '</b> (download it above). ' +
        'No linking needed. Boot it with QEMU etc., e.g. <code>qemu-system-x86_64 -drive file=' + name + ',format=raw</code>.';
    } else {
      note.innerHTML = 'Executable ready: <b class="mono">' + name + '</b> (download it above). ' +
        'On Linux run: <code>chmod +x ' + name + ' &amp;&amp; ./' + name + '</code>';
    }
  }
  function buildNasmCmd() {
    var fmt = $('format').value, inp = $('infile').value.trim() || 'main.asm',
        out = $('outfile').value.trim() || 'main.o', extra = $('extra').value.trim();
    return 'nasm -f ' + fmt + ' ' + inp + ' -o ' + out + (extra ? ' ' + extra : '');
  }
  function refreshPreview() { $('cmdpreview').textContent = '$ ' + buildNasmCmd(); }
  function replaceExt(name, ext) { var i = name.lastIndexOf('.'); return (i > 0 ? name.slice(0, i) : name) + ext; }

  $('format').addEventListener('change', function () {
    if (!outputTouched) {
      var inp = $('infile').value.trim() || 'main.asm';
      $('outfile').value = replaceExt(inp, $('format').value === 'bin' ? '.bin' : '.o');
    }
    refreshPreview();
  });
  $('outfile').addEventListener('input', function () { outputTouched = true; refreshPreview(); });
  $('infile').addEventListener('input', function () { refreshPreview(); syncEditor(); });
  $('extra').addEventListener('input', refreshPreview);

  $('compileBtn').addEventListener('click', async function () {
    var fmt = $('format').value, out = $('outfile').value.trim() || 'main.o';
    var res = await runCmd(buildNasmCmd());
    if (!hadError(res) && files.has(out)) {
      lastOutput = out;
      if (fmt === 'bin') {
        $('linkBtn').disabled = true;
        $('linkHint').textContent = 'Flat binary — nothing to link. It auto-downloaded; a copy is in Output files too.';
        showRunNote(out, true);
      } else {
        $('linkBtn').disabled = false;
        $('linkHint').textContent = 'Same wrapped style as step 1. Prefer typing it yourself? The terminal below takes ld commands too.';
        $('linkinputs').value = out;
        refreshLinkPreview();
      }
      log('OK: ' + out + ' (' + files.get(out).length + ' bytes)');
    }
  });

  function buildLinkCmd() {
    var drv = 'ld';
    var inputs = $('linkinputs').value.trim() || 'main.o';
    var out = $('linkoutput').value.trim() || 'program';
    var flags = $('linkflags').value.trim();
    if ($('format').value === 'elf32' && !/(^|\s)-m(?:\s|\S)/.test(flags)) flags = '-m elf_i386 ' + flags;
    return drv + (flags ? ' ' + flags : '') + ' ' + inputs + ' -o ' + out;
  }
  function refreshLinkPreview() { $('linkpreview').textContent = '$ ' + buildLinkCmd(); }
  ['linkoutput', 'linkinputs', 'linkflags'].forEach(function (id) {
    $(id).addEventListener('input', refreshLinkPreview);
    $(id).addEventListener('change', refreshLinkPreview);
  });
  $('linkBtn').addEventListener('click', async function () {
    var res = await runCmd(buildLinkCmd());
    if (!hadError(res)) {
      var out = $('linkoutput').value.trim() || 'program';
      if (files.has(out)) { log('OK: ' + out + ' (' + files.get(out).length + ' bytes)'); showRunNote(out, false); }
    }
  });

// --- highlight.js ---
'use strict';
var REGNAMES = new Set();
  (function () {
    ['rax','rcx','rdx','rbx','rsp','rbp','rsi','rdi','eax','ecx','edx','ebx','esp','ebp','esi','edi',
     'ax','cx','dx','bx','sp','bp','si','di','al','cl','dl','bl','ah','ch','dh','bh','spl','bpl','sil','dil']
      .forEach(function (r) { REGNAMES.add(r); });
    for (var i = 8; i < 16; i++) { REGNAMES.add('r' + i); REGNAMES.add('r' + i + 'd'); REGNAMES.add('r' + i + 'w'); REGNAMES.add('r' + i + 'b'); }
  })();
  var DIRECTIVES = new Set(('section segment global extern db dw dd dq resb resw resd resq equ org bits align alignb times byte word dword qword ptr short near rel abs').split(' '));
  var MNEMONICS = new Set(('mov movabs lea push pop add adc sub sbb cmp and or xor test inc dec shl shr sar sal rol ror rcl rcr mul imul div idiv neg not jmp call ret syscall sysenter int int3 into enter leave nop hlt cli sti cld std clc stc cmc pushf popf lahf sahf cpuid rdtsc wait xlat cbw cwde cdqe cwd cdq cqto movzx movsx movsxd bsf bsr popcnt bt bts btr btc bswap loop loope loopne jrcxz jecxz movsb movsw movsd movsq cmpsb cmpsw cmpsd cmpsq stosb stosw stosd stosq lodsb lodsw lodsd lodsq scasb scasw scasd scasq rep repe repne lock aaa aas daa das pusha popa').split(' '));
  ['o','no','b','c','nae','ae','nb','nc','e','z','ne','nz','be','na','a','nbe','s','ns','p','pe','np','po','l','nge','ge','nl','le','ng','g','nle'].forEach(function (cc) {
    MNEMONICS.add('j' + cc); MNEMONICS.add('set' + cc); MNEMONICS.add('cmov' + cc);
  });
  function escHtml(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function highlightLine(line) {
    var out = '', i = 0;
    while (i < line.length) {
      var rest = line.slice(i), m, c = rest[0];
      if (c === ';') { out += '<span class="tok-com">' + escHtml(rest) + '</span>'; break; }
      if (c === '"' || c === "'" || c === '`') {
        var j = 1;
        while (j < rest.length && rest[j] !== c) { if (rest[j] === '\\') j++; j++; }
        j = Math.min(rest.length, j + 1);
        out += '<span class="tok-str">' + escHtml(rest.slice(0, j)) + '</span>';
        i += j; continue;
      }
      if (c === '%' && (m = /^%[A-Za-z]+/.exec(rest))) { out += '<span class="tok-dir">' + escHtml(m[0]) + '</span>'; i += m[0].length; continue; }
      if (/[A-Za-z_.$]/.test(c)) {
        m = /^[A-Za-z_.$][A-Za-z0-9_.$]*/.exec(rest);
        var w = m[0], lw = w.toLowerCase(), after = line.slice(i + w.length), nm;
        var isColonlessLab = line.slice(0, i).trim() === '' && !REGNAMES.has(lw) && !DIRECTIVES.has(lw) && !MNEMONICS.has(lw) &&
          (/^\s*(;|$)/.test(after) || ((nm = /^\s+([A-Za-z_.$][A-Za-z0-9_.$]*)/.exec(after)) && (DIRECTIVES.has(nm[1].toLowerCase()) || MNEMONICS.has(nm[1].toLowerCase()))));
        if (line[i + w.length] === ':' || isColonlessLab) out += '<span class="tok-lab">' + escHtml(w) + '</span>';
        else if (REGNAMES.has(lw)) out += '<span class="tok-reg">' + escHtml(w) + '</span>';
        else if (DIRECTIVES.has(lw)) out += '<span class="tok-dir">' + escHtml(w) + '</span>';
        else if (MNEMONICS.has(lw)) out += '<span class="tok-ins">' + escHtml(w) + '</span>';
        else out += escHtml(w);
        i += w.length; continue;
      }
      if (/[0-9]/.test(c) && (m = /^(0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|[0-9][0-9a-fA-F]*[hH]|[01]+[bB]|[0-7]+[oOqQ]|[0-9]+[dD]?)/.exec(rest))) {
        out += '<span class="tok-num">' + escHtml(m[0]) + '</span>'; i += m[0].length; continue;
      }
      out += escHtml(c); i++;
    }
    return out;
  }
  function renderEditor() {
    var lines = editor.value.split('\n');
    var g = '';
    for (var i = 1; i <= lines.length; i++) g += '<div>' + i + '</div>';
    gutter.innerHTML = g;
    $('highlightCode').innerHTML = lines.map(highlightLine).join('\n') + '\n​';
  }
  editor.addEventListener('input', function () {
    renderEditor();
    store('code', editor.value);
    syncEditor();
  });
  editor.addEventListener('keydown', function (e) {
    if (e.key === 'Tab') {
      e.preventDefault();
      var s = editor.selectionStart;
      editor.value = editor.value.slice(0, s) + '\t' + editor.value.slice(editor.selectionEnd);
      editor.selectionStart = editor.selectionEnd = s + 1;
      editor.dispatchEvent(new Event('input'));
    }
  });

  $('example').addEventListener('change', function () {
    var v = $('example').value;
    if (editor.value.trim() && editor.value !== EXAMPLES[currentExample]) {
      if (!confirm('Replace the editor contents with this example? Your current code will be lost.')) {
        $('example').value = currentExample;
        return;
      }
    }
    currentExample = v;
    editor.value = EXAMPLES[v];
    editor.dispatchEvent(new Event('input'));
  });
