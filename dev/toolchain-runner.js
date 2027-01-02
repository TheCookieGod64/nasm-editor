/* ---------------- embedded assembler + ld WASM runner ---------------- */
/* Every assembler lives in WASM_B64 as base64 and runs in an Emscripten
   virtual filesystem. The same sync → run → collect loop is used by NASM,
   GNU ld, GNU AS and UASM; FASM has its own Blink-based loop in
   dev/blink-fasm.js. */
var wasmModules = { nasm: null, ld: null };
var activeToolLines = [];
var muslLibc = null;

/* The complete musl 1.2.5 libc.a is zstd-compressed and base64-inlined by
   dev/build.py. Decompress it once, then install it in ld's search path
   (/lib is one of the SEARCH_DIRs compiled into ld.wasm) before every link.
   That makes `-lc` resolve to a real C library for both the locked wrapper
   and `ld` commands typed in the terminal. */
async function installMusl(fs) {
  if (!muslLibc) muslLibc = await ensureMusl();
  ['/lib', '/usr', '/usr/lib'].forEach(function (d) { try { fs.mkdir(d); } catch (e) {} });
  fs.writeFile('/lib/libc.a', muslLibc);
}
function commandArgs(line) {
  var m = String(line).trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g);
  return (m || []).map(function (s) { return s.replace(/^["']|["']$/g, ''); });
}
function b64ToBytes(b64) {
  var bin = atob(b64), out = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function capture(t) { activeToolLines.push({ t: String(t), err: false }); }

async function getWasmTool(tool) {
  if (!wasmModules[tool]) wasmModules[tool] = await WebAssembly.compile(b64ToBytes(WASM_B64[tool + '.wasm']));
  var factory = tool === 'nasm' ? createNasmModule : createLdModule;
  activeToolLines = [];
  return await factory({
    programName: tool,
    wasmBinary: wasmModules[tool],
    print: capture,
    printErr: capture
  });
}

/* GNU AS and UASM are separate Emscripten modules (dev/toolchain/*-em.js),
   instantiated lazily by ensureAs()/ensureUasm() in dev/template.html.
   Both glues call main() at boot unless noInitialRun is set, which used to
   kill the runtime before anyone could actually use them. */
async function getExtraTool(tool) {
  activeToolLines = [];
  return await (tool === 'as' ? ensureAs() : ensureUasm());
}

async function runWithModule(args, tool, mod) {
  var lines = [];
  try {
    var fs = mod.FS;
    try { fs.mkdir('/workspace'); } catch (e) {}
    try { fs.chdir('/workspace'); } catch (e) {}
    fs.readdir('/workspace').forEach(function (n) {
      if (n === '.' || n === '..') return;
      try { fs.unlink('/workspace/' + n); } catch (e) { try { fs.rmdir('/workspace/' + n); } catch (e2) {} }
    });
    var flat64 = tool === 'nasm' && args.some(function (a) { return a === 'bin' || a === '-fbin'; });
    files.forEach(function (bytes, name) {
      var path = name.replace(/^\/+/, '');
      if (path.split('/').some(function (x) { return x === '..'; })) return;
      var parts = path.split('/'); parts.pop();
      var dir = '/workspace';
      parts.forEach(function (part) { if (part) { dir += '/' + part; try { fs.mkdir(dir); } catch (e) {} } });
      if (flat64 && /\.(asm|s|inc)$/i.test(path)) {
        var txt = new TextDecoder().decode(bytes);
        if (!/^\s*bits\s+/im.test(txt) && /64-bit|rax|rsp|rsi|rdi|syscall/i.test(txt)) {
          bytes = new TextEncoder().encode('BITS 64\n' + txt);
        }
      }
      fs.writeFile('/workspace/' + path, bytes);
    });
    if (tool === 'ld') {
      try { await installMusl(fs); }
      catch (e) { activeToolLines.push({ t: 'ld: musl libc unavailable: ' + (e && e.message ? e.message : String(e)), err: false }); }
    }
    var status = mod.callMain(args);
    function collect(dir, prefix) {
      fs.readdir(dir).forEach(function (name) {
        if (name === '.' || name === '..') return;
        var path = dir + '/' + name, key = prefix + name, st = fs.stat(path);
        if (fs.isDir(st.mode)) collect(path, key + '/');
        else if (fs.isFile(st.mode)) files.set(key, fs.readFile(path));
      });
    }
    collect('/workspace', '');
    lines = activeToolLines.slice();
    if (status) {
      lines.forEach(function (l) { l.err = true; });
      lines.push({ t: tool + ' exited with status ' + status, err: true });
    }
  } catch (e) { lines = [{ t: tool + ': ' + (e && e.message ? e.message : String(e)), err: true }]; }
  return { lines: lines };
}

async function runWasmTool(line, tool) {
  activeToolLines = [];
  try { return await runWithModule(commandArgs(line).slice(1), tool, await getWasmTool(tool)); }
  catch (e) { return { lines: [{ t: tool + ': ' + (e && e.message ? e.message : String(e)), err: true }] }; }
}
/* GNU AS (`as`) and UASM (`uasm`) — all four assemblers are real commands. */
async function runExtraAssembler(line, tool) {
  activeToolLines = [];
  try { return await runWithModule(commandArgs(line).slice(1), tool, await getExtraTool(tool)); }
  catch (e) { return { lines: [{ t: tool + ': ' + (e && e.message ? e.message : String(e)), err: true }] }; }
}

window.NasmToolchains = {
  get: getWasmTool,
  run: runWasmTool,
  runExtra: runExtraAssembler,
  // read-only peek at a workspace byte array (used by the real-link tests)
  file: function (name) { return files.get(name); }
};
