/* ---------------- FASM through Blink (jart/blink x86-64 emulator in WASM) ----------------
 * Blink is the tiny x86-64-linux user-mode emulator (https://github.com/jart/blink),
 * here compiled to WebAssembly as a C library (robalb/blink `libblink` branch,
 * prebuilt in robalb/x86-64-playground). It interprets real, unmodified x86-64
 * Linux ELF binaries — so instead of porting FASM to WASM, we boot Blink with
 * the official static `fasm.x64` installed at /bin/fasm in its virtual FS.
 *
 * Everything is base64-inlined by dev/build.py (blinkenlib.wasm + fasm.x64),
 * so this works from file:// with no server, no fetch() and no network.
 *
 * Flow: ensure() boots Blink once, lazily -> the workspace is synced into
 * Blink's /workspace -> /bin/fasm runs under the emulated x86-64 CPU ->
 * every file Blink produced is collected and handed back to the caller.
 */
(function (global) {
  'use strict';
  var FASM_GUEST = '/bin/fasm';
  var ROOT = '/workspace';
  var ready = null;
  var mod = null;
  var exitCode = null;
  var captured = '';

  function b64Bytes(key) {
    var b64 = (global.WASM_B64 && global.WASM_B64[key]) || '';
    if (!b64) throw new Error(key + ' is not embedded in this page');
    return Uint8Array.from(atob(b64), function (c) { return c.charCodeAt(0); });
  }
  function line(t) { captured += t + '\n'; }
  function charOut(c) { captured += String.fromCharCode(c); }

  /* Boot Blink once and install FASM in its virtual filesystem. */
  function ensure() {
    if (ready) return ready;
    if (typeof global.BlinkenlibModule !== 'function') {
      return Promise.reject(new Error('blink wasm glue not loaded'));
    }
    var wasm = b64Bytes('blinkenlib.wasm');
    var fasm = b64Bytes('fasm.x64');
    ready = global.BlinkenlibModule({
      noInitialRun: true,
      wasmBinary: wasm,
      print: line,
      printErr: line,
      preRun: function (m) {
        m.FS.init(function () { return null; }, charOut, charOut);
        try { m.FS.mkdir('/bin'); } catch (e) {}
        try { m.FS.mkdir(ROOT); } catch (e) {}
        m.FS.writeFile(FASM_GUEST, fasm);
        m.FS.chmod(FASM_GUEST, 511 /* 0777 */);
      }
    }).then(function (m) {
      mod = m;
      /* main() registers the JS callbacks Blink uses for signals/exit. */
      m.callMain([
        String(m.addFunction(function () {}, 'vii')),
        String(m.addFunction(function (code) { exitCode = code; }, 'vi'))
      ]);
      return m;
    });
    return ready;
  }

  function safePath(name) {
    var path = String(name).replace(/^\/+/, '');
    if (!path || path.split('/').some(function (x) { return x === '..' || x === '.'; })) return null;
    return path;
  }
  function mkdirs(FS, path) {
    var parts = path.split('/'); parts.pop();
    var dir = ROOT;
    parts.forEach(function (part) {
      if (!part) return;
      dir += '/' + part;
      try { FS.mkdir(dir); } catch (e) {}
    });
  }
  function wipe(FS, path) {
    var st;
    try { st = FS.stat(path); } catch (e) { return; }
    if (FS.isDir(st.mode)) {
      FS.readdir(path).forEach(function (n) {
        if (n === '.' || n === '..') return;
        wipe(FS, path + '/' + n);
      });
      try { FS.rmdir(path); } catch (e) {}
    } else {
      try { FS.unlink(path); } catch (e) {}
    }
  }
  function clearDir(FS, dir) {
    FS.readdir(dir).forEach(function (n) {
      if (n === '.' || n === '..') return;
      wipe(FS, dir + '/' + n);
    });
  }
  function collect(FS, dir, prefix, out) {
    FS.readdir(dir).forEach(function (name) {
      if (name === '.' || name === '..') return;
      var p = dir + '/' + name, key = prefix + name, st = FS.stat(p);
      if (FS.isDir(st.mode)) collect(FS, p, key + '/', out);
      else if (FS.isFile(st.mode)) out.set(key, FS.readFile(p));
    });
  }
  function setArgs(m, progname, cmdline, argv) {
    var mem = m.wasmExports.memory;
    function wr(ptr, str, max) {
      var v = new DataView(mem.buffer), n = Math.min(str.length, max - 1);
      for (var i = 0; i < n; i++) v.setUint8(ptr + i, str.charCodeAt(i) & 0x7f);
      v.setUint8(ptr + n, 0);
    }
    wr(m._blinkenlib_get_progname_string(), progname, 200);
    wr(m._blinkenlib_get_argc_string(), cmdline, 200);
    wr(m._blinkenlib_get_argv_string(), argv, 200);
  }

  /* opts: { files: Map<string,Uint8Array>, input, output, flags } */
  async function assemble(opts) {
    var m = await ensure();
    var FS = m.FS;
    var input = safePath(opts.input || 'main.asm');
    var output = safePath(opts.output || 'program');
    if (!input || !output) throw new Error('fasm: invalid file name');
    var flags = String(opts.flags || '').trim();

    clearDir(FS, ROOT);
    try { FS.mkdir(ROOT); } catch (e) {}
    (opts.files || []).forEach(function (bytes, name) {
      var path = safePath(name);
      if (!path) return;
      mkdirs(FS, path);
      FS.writeFile(ROOT + '/' + path, bytes);
    });

    var cmd = FASM_GUEST + ' ' + ROOT + '/' + input + ' ' + ROOT + '/' + output +
      (flags ? ' ' + flags : '');
    captured = '';
    exitCode = null;
    setArgs(m, FASM_GUEST, cmd, '');
    await m._blinkenlib_run_fast();

    var produced = new Map();
    collect(FS, ROOT, '', produced);
    var status = exitCode === null ? 1 : exitCode;
    var lines = captured.split('\n').filter(function (t) {
      return t.trim() && !/unsupported syscall|Initializing blink emulator|blink ready!|^\$ \/bin\/fasm/.test(t);
    }).map(function (t) { return { t: t, err: false }; });
    if (status) {
      lines.forEach(function (l) { l.err = true; });
      lines.push({ t: 'fasm exited with status ' + status, err: true });
    }
    return { lines: lines, files: produced, output: output, status: status, command: cmd };
  }

  global.BlinkFasm = { boot: ensure, assemble: assemble, guest: FASM_GUEST, version: '1.73.35' };
})(typeof window !== 'undefined' ? window : globalThis);
