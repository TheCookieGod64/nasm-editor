/* ---------------- FASM through Blink (jart/blink x86-64 emulator in WASM) ----------------
 * Blink is the tiny x86-64-linux user-mode emulator (https://github.com/jart/blink),
 * here compiled to WebAssembly as a C library (robalb/blink `libblink` branch,
 * prebuilt in robalb/x86-64-playground). It interprets real, unmodified x86-64
 * Linux ELF binaries — so instead of porting FASM to WASM, we boot Blink once
 * with the official static `fasm.x64` installed at /bin/fasm in its virtual FS.
 *
 * Everything is base64-inlined by dev/build.py (blinkenlib.wasm + fasm.x64),
 * so this works from file:// with no server, no fetch() and no network.
 *
 * Blink boots when the WEBSITE starts and stays alive for the whole session
 * (one instance, running in the background). Its cwd comes from the guest's
 * /root/.bash_profile ("cd /workspace"), which is applied at boot. The musl
 * 1.2.5 libc.a is installed at /lib/libc.a (and /usr/lib/libc.a) at boot too.
 *
 * Command handling is deliberately dumb: whatever you type after `fasm` is
 * passed to Blink as a literal command-line STRING. No default input file, no
 * default output file, no flag parsing, no path rewriting. A bare `fasm`
 * therefore just prints FASM's own usage message. `fasm` resolves to
 * /bin/fasm because that is where the guest executable lives in Blink's FS.
 * The editor's flat file map (persisted in IndexedDB) and Blink's /workspace
 * are the same namespace, mirrored at boot and around every command.
 */
(function (global) {
  'use strict';
  var FASM_GUEST = '/bin/fasm';
  var ROOT = '/workspace';
  var PROFILE = '/root/.bash_profile';
  var LIBC_PATHS = ['/lib/libc.a', '/usr/lib/libc.a'];
  var ready = null;
  var mod = null;
  var exitCode = null;
  var captured = '';
  var lastCommand = '';   // the exact string that was typed, stored verbatim
  /* Serialize every mirror and every guest run: a workspace change can never
     rewrite /workspace while Blink is in the middle of a command. */
  var queue = Promise.resolve();
  function enqueue(fn) {
    var p = queue.then(fn, fn);
    queue = p.catch(function () {});
    return p;
  }

  function b64Bytes(key) {
    var b64 = (global.WASM_B64 && global.WASM_B64[key]) || '';
    if (!b64) throw new Error(key + ' is not embedded in this page');
    return Uint8Array.from(atob(b64), function (c) { return c.charCodeAt(0); });
  }
  function line(t) { captured += t + '\n'; }
  function charOut(c) { captured += String.fromCharCode(c); }

  /* Apply the guest's ~/.bash_profile: it declares where every command runs. */
  function applyProfile(FS) {
    var dir = ROOT;
    try {
      var text = new TextDecoder().decode(FS.readFile(PROFILE));
      var m = /^\s*cd\s+(\S+)\s*$/m.exec(text);
      if (m && m[1].charAt(0) === '/') dir = m[1].replace(/\/+$/, '') || '/';
    } catch (e) {}
    try { FS.mkdir(dir); } catch (e) {}
    FS.chdir(dir);
    return dir;
  }

  /* Boot Blink once, at website start, and keep it running in the background. */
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
        ['/bin', '/lib', '/usr', '/usr/lib', '/root', ROOT].forEach(function (d) {
          try { m.FS.mkdir(d); } catch (e) {}
        });
        m.FS.writeFile(FASM_GUEST, fasm);
        m.FS.chmod(FASM_GUEST, 511 /* 0777 */);
        m.FS.writeFile(PROFILE, '# blink guest startup\ncd /workspace\n');
        applyProfile(m.FS);
      }
    }).then(async function (m) {
      mod = m;
      /* main() registers the JS callbacks Blink uses for signals/exit. */
      m.callMain([
        String(m.addFunction(function () {}, 'vii')),
        String(m.addFunction(function (code) { exitCode = code; }, 'vi'))
      ]);
      /* musl lives in the editor as a zstd-compressed blob; the page exposes
         its decompressor as NasmMusl.bytes(). Install it inside Blink too. */
      if (global.NasmMusl && typeof global.NasmMusl.bytes === 'function') {
        try {
          var libc = await global.NasmMusl.bytes();
          LIBC_PATHS.forEach(function (p) { m.FS.writeFile(p, libc); });
          m.musl = libc.length;
        } catch (e) { m.muslError = String(e && e.message ? e.message : e); }
      } else {
        m.muslError = 'NasmMusl not available';
      }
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
  function sameBytes(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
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

  /* Both sides are rooted at the SAME workspace: the editor's flat file map
     (exactly what IndexedDB stores) is Blink's /workspace. Mirror it there,
     then leave the emulator's cwd in that directory. */
  async function syncNow(files) {
    var m = await ensure();
    var FS = m.FS;
    var before = new Map();
    clearDir(FS, ROOT);
    try { FS.mkdir(ROOT); } catch (e) {}
    FS.chdir(ROOT);
    (files || []).forEach(function (bytes, name) {
      var path = safePath(name);
      if (!path) return;
      mkdirs(FS, path);
      FS.writeFile(ROOT + '/' + path, bytes);
      before.set(path, bytes);
    });
    return { m: m, before: before, cwd: FS.cwd() };
  }
  function sync(files) { return enqueue(function () { return syncNow(files); }); }

  /* Run a literal `fasm ...` command string inside Blink.
     files: Map<string,Uint8Array> — the editor workspace, synced into
     Blink's cwd (/workspace) before the command runs. */
  async function runNow(cmd, files) {
    var st = await syncNow(files);
    var m = st.m, FS = m.FS, before = st.before;

    /* The WHOLE string is stored and handed to Blink verbatim. No trimming,
       no rewriting of the program name, no parsing, no checks, no defaults.
       /bin/fasm is only the guest executable Blink loads (progname); the
       command-line string itself stays exactly as typed, and /workspace is
       the cwd so relative names resolve. */
    lastCommand = String(cmd);
    captured = '';
    exitCode = null;
    setArgs(m, FASM_GUEST, lastCommand, '');
    await m._blinkenlib_run_fast();

    var produced = new Map();
    collect(FS, ROOT, '', produced);
    var outputs = [];
    produced.forEach(function (bytes, name) {
      if (!sameBytes(bytes, before.get(name))) outputs.push(name);
    });
    var status = exitCode === null ? 1 : exitCode;
    var lines = captured.split('\n').filter(function (t) {
      return t.trim() && !/unsupported syscall|Initializing blink emulator|blink ready!|^\$ \/bin\/fasm/.test(t);
    }).map(function (t) { return { t: t, err: false }; });
    if (status) {
      lines.forEach(function (l) { l.err = true; });
      lines.push({ t: 'fasm exited with status ' + status, err: true });
    }
    return { lines: lines, files: produced, outputs: outputs, status: status, command: lastCommand };
  }
  function runString(cmd, files) {
    return enqueue(function () { return runNow(cmd, files); });
  }

  /* Backwards-compatible helper: build an EXPLICIT command string and run it.
     No implicit input/output — callers must supply both. */
  function assemble(opts) {
    var input = safePath(opts.input), output = safePath(opts.output);
    if (!input || !output) return Promise.reject(new Error('fasm: <source> and <output> are required'));
    var cmd = 'fasm ' + input + ' ' + output + (opts.flags ? ' ' + String(opts.flags).trim() : '');
    return runString(cmd, opts.files);
  }

  global.BlinkFasm = {
    boot: ensure,
    sync: sync,
    runString: runString,
    assemble: assemble,
    guest: FASM_GUEST,
    root: ROOT,
    profile: PROFILE,
    libc: LIBC_PATHS,
    last: function () { return lastCommand; },
    version: '1.73.35'
  };
})(typeof window !== 'undefined' ? window : globalThis);
