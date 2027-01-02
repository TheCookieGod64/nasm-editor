/* ---------------- terminal shell helpers ---------------- */
(function (global) {
  'use strict';
  function fromU8(b) { return new TextDecoder().decode(b); }
  function splitCommand(line) {
    return (line.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || []).map(function (s) {
      return s.replace(/^["']|["']$/g, '');
    });
  }
  function execCommand(line, env) {
    var files = env.files, lines = [];
    function say(t, err) { lines.push({ t: t, err: !!err }); }
    try {
      var toks = splitCommand(line.trim());
      if (!toks.length) return { lines: lines };
      var cmd = toks[0], args = toks.slice(1);
      if (cmd === 'ls') {
        var names = Array.from(files.keys()).sort();
        if (!names.length) say('(no files)');
        for (var i = 0; i < names.length; i++) say(names[i].padEnd(24) + files.get(names[i]).length + ' bytes');
        return { lines: lines };
      }
      if (cmd === 'cat') {
        if (!args[0]) { say('cat: usage: cat file', true); return { lines: lines }; }
        if (!files.has(args[0])) { say('cat: ' + args[0] + ': No such file or directory', true); return { lines: lines }; }
        var b = files.get(args[0]);
        if (b.indexOf(0) >= 0) { say('cat: ' + args[0] + ': binary file (use hexdump)', true); return { lines: lines }; }
        fromU8(b).split('\n').forEach(function (l) { say(l); });
        return { lines: lines };
      }
      if (cmd === 'rm') {
        if (!args[0]) { say('rm: usage: rm file', true); return { lines: lines }; }
        if (!files.has(args[0])) { say("rm: cannot remove '" + args[0] + "': No such file or directory", true); return { lines: lines }; }
        files.delete(args[0]); return { lines: lines };
      }
      if (cmd === 'echo') { say(args.join(' ')); return { lines: lines }; }
      if (cmd === 'clear') return { lines: lines, clear: true };
      if (cmd === 'pwd') { say('/'); return { lines: lines }; }
      if (cmd === 'hexdump' || cmd === 'xxd') {
        if (!args[0]) { say(cmd + ': usage: ' + cmd + ' file', true); return { lines: lines }; }
        if (!files.has(args[0])) { say(cmd + ': ' + args[0] + ': No such file or directory', true); return { lines: lines }; }
        var hb = files.get(args[0]), lim = Math.min(hb.length, 65536);
        for (var off = 0; off < lim; off += 16) {
          var hex = '', asc = '';
          for (var j = 0; j < 16; j++) {
            var v = hb[off + j];
            hex += (v === undefined ? '   ' : v.toString(16).padStart(2, '0') + ' ');
            asc += v === undefined ? ' ' : (v >= 32 && v < 127 ? String.fromCharCode(v) : '.');
          }
          say(off.toString(16).padStart(8, '0') + '  ' + hex + ' |' + asc + '|');
        }
        if (hb.length > lim) say('... (truncated at 64 KiB)');
        return { lines: lines };
      }
      if (cmd === 'file') {
        if (!args[0] || !files.has(args[0])) { say('file: ' + (args[0] || '') + ': No such file or directory', true); return { lines: lines }; }
        var fb = files.get(args[0]);
        if (fb.length > 4 && fb[0] === 0x7f && fb[1] === 0x45 && fb[2] === 0x4c && fb[3] === 0x46) {
          var dv = new DataView(fb.buffer, fb.byteOffset, fb.byteLength);
          var is64 = fb[4] === 2, typ = dv.getUint16(16, true);
          say(args[0] + ': ELF ' + (is64 ? '64' : '32') + '-bit LSB ' + (typ === 2 ? 'executable' : typ === 1 ? 'relocatable' : 'shared object'));
        } else if (fb.indexOf(0) < 0) say(args[0] + ': ASCII text');
        else say(args[0] + ': data');
        return { lines: lines };
      }
      if (cmd === 'help') {
        ['Commands you can type here:',
         '  nasm -f elf64 main.asm -o main.o   assemble (formats: elf64, elf32, bin)',
         '  fasm main.asm program              assemble with FASM inside the Blink x86-64 emulator',
         '  as main.s -o main.o                 assemble AT&T syntax with GNU AS',
         '  uasm -elf64 -Fo main.o main.asm     assemble MASM syntax with UASM (ELF64 object)',
         '  ld -o program main.o               link objects into an executable',
         '         the embedded musl libc.a is at /lib/libc.a (link it with -lc)',
         '         (fasm commands go verbatim to Blink, cwd /workspace; libc.a at /lib/libc.a)',
         '         (the Link button always uses ld -static -lc; here you type freely)',
         '  debug [start|step|run|stop|bp .loop|clear|reset|status]  Unicorn WASM debugger',
         '  ls | cat file | rm file | hexdump file | file file | echo ... | clear',
        ].forEach(function (l) { say(l); });
        return { lines: lines };
      }
      say('bash: ' + cmd + ': command not found (try: nasm, fasm, as, uasm, ld, debug, ls, cat, hexdump, file, rm, echo, clear, help)', true);
      return { lines: lines };
    } catch (e) {
      say('error: ' + (e && e.message ? e.message : String(e)), true);
      return { lines: lines };
    }
  }
  var api = { execCommand: execCommand };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.NasmCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
