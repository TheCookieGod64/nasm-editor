/* ---------------- WASM debugger (Unicorn Engine x86-64) ---------------- */
var dbg = (function () {
  'use strict';
  var UC = null, uc = null, loaded = false, running = false, stopped = false;
  var breakpoints = new Set(), progEntry = 0, lastElf = null, lastLabels = new Map();
  var outBuf = '', errBuf = '', exitCode = null, steps = 0, stdinBytes = new Uint8Array(0);
  var heapPtr = 0x10000000, mapped = [], lastSize = 0;

  function hx(n, d) { return '0x' + (n >>> 0).toString(16).padStart(d || 8, '0'); }
  function hx64(n) { return '0x' + BigInt.asUintN(64, BigInt(n)).toString(16).padStart(16, '0'); }

  function mapPage(addr, size) {
    var start = Math.floor(addr / 4096) * 4096;
    var end = Math.ceil((addr + size) / 4096) * 4096;
    if (start < 0x100000) throw new Error('refusing to map low address ' + hx(start));
    try { uc.mem_map(start, end - start, UC.PROT_ALL); mapped.push([start, end - start]); }
    catch (e) { /* already mapped */ }
  }
  function readMem(addr, len) {
    try { return new Uint8Array(uc.mem_read(addr, Math.max(0, len))); }
    catch (e) { return new Uint8Array(0); }
  }
  function writeMem(addr, bytes) { mapPage(addr, bytes.length); uc.mem_write(addr, bytes); }

  function handleSyscall() {
    var n = Number(uc.reg_read_i64(UC.X86_REG_RAX));
    var a1 = Number(uc.reg_read_i64(UC.X86_REG_RDI));
    var a2 = Number(uc.reg_read_i64(UC.X86_REG_RSI));
    var a3 = Number(uc.reg_read_i64(UC.X86_REG_RDX));
    var ret = -38; // ENOSYS
    if (n === 0) { // read(fd, buf, count)
      var k = Math.min(a3, stdinBytes.length);
      if (k > 0) { writeMem(a2, stdinBytes.subarray(0, k)); stdinBytes = stdinBytes.subarray(k); }
      ret = k;
    } else if (n === 1 || n === 2) { // write(fd, buf, count)
      var b = readMem(a2, Math.min(a3, 1 << 20));
      var s = new TextDecoder().decode(b);
      if (n === 1) outBuf += s; else errBuf += s;
      ret = b.length;
    } else if (n === 20) { // writev(fd, iov, iovcnt) — musl's stdio uses it
      var total = 0, cnt = Math.min(a3, 1024);
      for (var i = 0; i < cnt; i++) {
        var iov = readMem(a2 + i * 16, 16);
        if (iov.length < 16) break;
        var dv = new DataView(iov.buffer, iov.byteOffset, 16);
        var base = Number(dv.getBigUint64(0, true)), len = Number(dv.getBigUint64(8, true));
        var b = readMem(base, Math.min(len, 1 << 20));
        var s = new TextDecoder().decode(b);
        if (a1 === 1) outBuf += s; else errBuf += s;
        total += b.length;
      }
      ret = total;
    } else if (n === 16) { ret = 0; } // ioctl: report success (isatty etc.), no errno/TLS path
    else if (n === 12) { // brk
      ret = heapPtr;
      if (a1 > heapPtr) { mapPage(heapPtr, a1 - heapPtr + 4096); heapPtr = Math.ceil(a1 / 4096) * 4096; }
    } else if (n === 9) { // mmap
      var sz = Math.max(4096, a3); ret = heapPtr; mapPage(heapPtr, sz);
      heapPtr += Math.ceil(sz / 4096) * 4096;
    } else if (n === 39) { ret = 1; } // getpid
    else if (n === 60 || n === 231) { // exit / exit_group
      exitCode = a1 & 0xff; stopped = true;
      return;
    }
    uc.reg_write_i64(UC.X86_REG_RAX, BigInt.asUintN(64, BigInt(ret)));
  }

  function codeHook(u, addr, size) { lastSize = Number(size) > 0 ? Number(size) : 0; return true; }

  function stepOnce() {
    if (!uc || stopped) return { ok: false, error: 'not loaded' };
    var rip = Number(uc.reg_read_i64(UC.X86_REG_RIP));
    var b = readMem(rip, 2);
    if (b.length === 2 && b[0] === 0x0f && b[1] === 0x05) { // syscall
      var before = steps;
      handleSyscall();
      if (!stopped) uc.reg_write_i64(UC.X86_REG_RIP, BigInt(rip + 2));
      lastSize = 2; steps++;
      return { ok: true, rip: rip, size: 2, syscall: true, steps: before };
    }
    lastSize = 0;
    try { uc.emu_start(BigInt(rip), 0n, 0, 1); }
    catch (e) { return { ok: false, error: (e && e.message ? e.message : String(e)), rip: rip }; }
    steps++;
    return { ok: true, rip: rip, size: lastSize };
  }

  function parseElf64(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 64 || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46)
      throw new Error('not an ELF file');
    if (bytes[4] !== 2) throw new Error('debugger needs elf64 — compile with -f elf64');
    var entry = Number(dv.getBigUint64(24, true));
    var phoff = Number(dv.getBigUint64(32, true));
    var phentsize = dv.getUint16(54, true), phnum = dv.getUint16(56, true);
    var segs = [];
    for (var i = 0; i < phnum; i++) {
      var o = phoff + i * phentsize;
      if (dv.getUint32(o, true) !== 1) continue; // PT_LOAD
      segs.push({ vaddr: Number(dv.getBigUint64(o + 16, true)), offset: Number(dv.getBigUint64(o + 8, true)),
        filesz: Number(dv.getBigUint64(o + 32, true)), memsz: Number(dv.getBigUint64(o + 40, true)) });
    }
    return { entry: entry, segs: segs };
  }

  async function ensureUnicorn() {
    if (UC) return UC;
    $('dbgStatus').textContent = 'Loading Unicorn Engine WASM…';
    UC = await MUnicorn({ print: function () {}, printErr: function () {} });
    return UC;
  }

  async function load(bytes, labels) {
    await ensureUnicorn();
    if (uc) { try { uc.close(); } catch (e) { /* Emscripten teardown quirk */ } uc = null; }
    var elf = parseElf64(bytes);
    uc = new UC.Unicorn(UC.ARCH_X86, UC.MODE_64);
    uc.hook_add(UC.HOOK_CODE, codeHook);
    mapped = []; heapPtr = 0x10000000;
    elf.segs.forEach(function (s) {
      mapPage(s.vaddr, s.memsz);
      if (s.filesz) uc.mem_write(s.vaddr, bytes.subarray(s.offset, s.offset + s.filesz));
    });
    var stack = 0x7ffffff000;
    mapPage(stack, 0x10000);
    // musl needs a %fs base even when _start bypasses __libc_start_main
    var tls = 0x30000000; mapPage(tls, 0x10000);
    try { uc.reg_write_i64(UC.X86_REG_FS_BASE, BigInt(tls + 0x8000)); } catch (e) {}
    uc.reg_write_i64(UC.X86_REG_RSP, BigInt(stack + 0xf000));
    uc.reg_write_i64(UC.X86_REG_RIP, BigInt(elf.entry));
    progEntry = elf.entry; lastLabels = labels || new Map(); loaded = true;
    outBuf = ''; errBuf = ''; exitCode = null; steps = 0; stopped = false;
    stdinBytes = new TextEncoder().encode($('dbgStdin') ? $('dbgStdin').value : '');
    $('dbgStatus').textContent = 'Loaded ' + hx64(elf.entry) + ' — ready to step or run';
    render(); updateButtons();
    return true;
  }

  function parseElfSymbols(bytes) {
    var labels = new Map();
    try {
      var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      var shoff = Number(dv.getBigUint64(40, true)), shent = dv.getUint16(58, true), shnum = dv.getUint16(60, true);
      for (var i = 0; i < shnum; i++) {
        var o = shoff + i * shent;
        if (dv.getUint32(o + 4, true) !== 2) continue; // SHT_SYMTAB
        var strOff = Number(dv.getBigUint64(shoff + dv.getUint32(o + 40, true) * shent + 24, true));
        var strSize = Number(dv.getBigUint64(shoff + dv.getUint32(o + 40, true) * shent + 32, true));
        var symO = Number(dv.getBigUint64(o + 24, true)), symN = Math.floor(Number(dv.getBigUint64(o + 32, true)) / 24);
        for (var j = 0; j < symN; j++) {
          var so = symO + j * 24, nameOff = dv.getUint32(so, true), shndx = dv.getUint16(so + 6, true);
          if (shndx === 0 || shndx >= 0xfff0 || nameOff >= strSize) continue;
          var end = bytes.indexOf(0, strOff + nameOff);
          if (end < 0) continue;
          var nm = new TextDecoder().decode(bytes.subarray(strOff + nameOff, end));
          if (nm && !labels.has(nm)) labels.set(nm, Number(dv.getBigUint64(so + 8, true)));
        }
      }
    } catch (e) { /* optional debug symbols */ }
    return labels;
  }

  async function buildFromEditor() {
    syncEditor();
    var name = $('infile').value.trim() || 'main.asm';
    var objName = $('outfile').value.trim() || 'main.o';
    var r1 = await runWasmTool('nasm -f elf64 ' + name + ' -o ' + objName, 'nasm');
    if (hadError(r1)) {
      $('dbgStatus').textContent = 'Assemble error';
      return false;
    }
    var exe = 'debug.elf';
    // Same locked wrapper as the Link button: always static, with the
    // embedded musl libc installed in ld's FS by installMusl(). That makes
    // `extern printf` work in the debugger too.
    var r2 = await runWasmTool('ld -static ' + objName + ' -o ' + exe + ' -lc', 'ld');
    if (hadError(r2)) { $('dbgStatus').textContent = 'Link error'; return false; }
    lastElf = files.get(exe);
    if (typeof renderExplorer === 'function') renderExplorer();
    return await load(lastElf, parseElfSymbols(lastElf));
  }

  function nearestLabel(addr) {
    var best = null, bestAddr = -1;
    lastLabels.forEach(function (v, k) { if (v <= addr && v > bestAddr) { bestAddr = v; best = k; } });
    return best ? best + (bestAddr === addr ? '' : '+' + (addr - bestAddr).toString(16)) : '(no label)';
  }

  function sourceLine(addr) {
    var best = null, bestAddr = -1;
    var lines = editor.value.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var m = /^\s*([A-Za-z_.$][A-Za-z0-9_.$]*)\s*:/.exec(lines[i]);
      if (!m) continue;
      var a = lastLabels.get(m[1]);
      if (a !== undefined && a <= addr && a > bestAddr) { bestAddr = a; best = i + 1; }
    }
    return best;
  }

  function render() {
    var regs = [['RIP', UC.X86_REG_RIP], ['RAX', UC.X86_REG_RAX], ['RBX', UC.X86_REG_RBX],
      ['RCX', UC.X86_REG_RCX], ['RDX', UC.X86_REG_RDX], ['RSI', UC.X86_REG_RSI],
      ['RDI', UC.X86_REG_RDI], ['RBP', UC.X86_REG_RBP], ['RSP', UC.X86_REG_RSP],
      ['R8', UC.X86_REG_R8], ['R9', UC.X86_REG_R9], ['R10', UC.X86_REG_R10],
      ['R11', UC.X86_REG_R11], ['R12', UC.X86_REG_R12], ['R13', UC.X86_REG_R13],
      ['R14', UC.X86_REG_R14], ['R15', UC.X86_REG_R15], ['RFLAGS', UC.X86_REG_RFLAGS]];
    if (uc && UC) {
      $('dbgRegs').innerHTML = regs.map(function (r) {
        var v = Number(uc.reg_read_i64(r[1]));
        return '<span class="dbg-reg"><b>' + r[0] + '</b> ' + hx64(v) + '</span>';
      }).join('');
      var rip = Number(uc.reg_read_i64(UC.X86_REG_RIP));
      var rsp = Number(uc.reg_read_i64(UC.X86_REG_RSP));
      var cb = readMem(rip, 16), hex = Array.from(cb).map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' ');
      var ln = sourceLine(rip);
      $('dbgCode').textContent = hx64(rip) + '  ' + hex + '\n@ ' + nearestLabel(rip) + (ln ? '  · editor line ' + ln : '');
      var sb = readMem(rsp, 64), rows = [];
      for (var off = 0; off < sb.length; off += 16) {
        rows.push(hx64(rsp + off) + '  ' + Array.from(sb.subarray(off, off + 16)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join(' '));
      }
      $('dbgStack').textContent = rows.join('\n');
    } else {
      $('dbgRegs').textContent = 'Load a program to see registers.';
      $('dbgCode').textContent = '';
      $('dbgStack').textContent = '';
    }
    $('dbgOut').textContent = outBuf + (errBuf ? '\n[stderr] ' + errBuf : '') ||
      (stopped ? '(no output, exit code ' + exitCode + ')' : '(no output yet)');
    $('dbgMeta').textContent = 'steps: ' + steps + ' · breakpoints: ' + breakpoints.size + (exitCode !== null ? ' · exit: ' + exitCode : '');
    $('dbgBps').textContent = breakpoints.size
      ? Array.from(breakpoints).sort(function (a, b) { return a - b; }).map(function (a) { return hx64(a) + '  ' + nearestLabel(a); }).join('\n')
      : '(none — enter a label like _start or .loop, or an address like 0x401005)';
    var gut = $('gutter');
    Array.from(gut.children).forEach(function (el) { el.classList.remove('dbg-cur'); });
    var line = uc && UC ? sourceLine(Number(uc.reg_read_i64(UC.X86_REG_RIP))) : null;
    if (line && gut.children[line - 1]) gut.children[line - 1].classList.add('dbg-cur');
  }

  function updateButtons() {
    $('loadDbgBtn').disabled = running;
    $('stepDbgBtn').disabled = running || !uc || stopped;
    $('runDbgBtn').disabled = running || !uc || stopped;
    $('stopDbgBtn').disabled = !running;
  }

  async function step() {
    if (!uc || running || stopped) return;
    try {
      var r = stepOnce();
      if (!r.ok) { $('dbgStatus').textContent = 'Error at ' + hx(r.rip || 0) + ': ' + r.error; log('debugger: ' + r.error, 'err'); }
      else if (stopped) $('dbgStatus').textContent = 'Exited with code ' + exitCode;
      else $('dbgStatus').textContent = 'Stepped (' + steps + ') → ' + hx64(Number(uc.reg_read_i64(UC.X86_REG_RIP)));
    } catch (e) { $('dbgStatus').textContent = 'Error: ' + (e.message || e); }
    render(); updateButtons();
  }

  async function run() {
    if (!uc || running || stopped) return;
    running = true; updateButtons();
    var budget = 500000, hit = null, i = 0;
    try {
      for (i = 0; i < budget && running && !stopped; i++) {
        var rip = Number(uc.reg_read_i64(UC.X86_REG_RIP));
        if (i > 0 && breakpoints.has(rip)) { hit = rip; break; }
        var r = stepOnce();
        if (!r.ok) { $('dbgStatus').textContent = 'Error at ' + hx(r.rip || 0) + ': ' + r.error; log('debugger: ' + r.error, 'err'); break; }
        if (i % 1000 === 999) { render(); await new Promise(function (res) { setTimeout(res, 0); }); }
      }
      if (stopped) $('dbgStatus').textContent = 'Exited with code ' + exitCode;
      else if (hit !== null) $('dbgStatus').textContent = 'Breakpoint at ' + hx64(hit) + ' (' + nearestLabel(hit) + ')';
      else if (i >= budget) $('dbgStatus').textContent = 'Paused: budget of ' + budget + ' instructions reached';
      else $('dbgStatus').textContent = 'Paused at ' + hx64(Number(uc.reg_read_i64(UC.X86_REG_RIP)));
    } catch (e) { $('dbgStatus').textContent = 'Error: ' + (e.message || e); }
    running = false; render(); updateButtons();
  }

  function resolveLabel(text) {
    if (lastLabels.has(text)) return lastLabels.get(text);
    var suffix = text[0] === '.' ? text : '.' + text;
    var found = null;
    lastLabels.forEach(function (v, k) { if (found === null && k.endsWith(suffix)) found = v; });
    return found;
  }

  function setBreakpoint(t) {
    t = (t || '').trim();
    var addr = /^0x[0-9a-f]+$/i.test(t) ? parseInt(t, 16) : /^[0-9]+$/.test(t) ? parseInt(t, 10)
      : resolveLabel(t);
    if (addr === null || addr === undefined || isNaN(addr)) {
      $('dbgStatus').textContent = 'Unknown breakpoint: ' + (t || '(empty)') + ' (use a label, e.g. _start / .loop, or hex 0x401005)';
      return null;
    }
    breakpoints.add(addr >>> 0);
    $('dbgStatus').textContent = 'Breakpoint set at ' + hx64(addr) + ' (' + nearestLabel(addr) + ')';
    render();
    return addr >>> 0;
  }

  function addBreakpoint() {
    var addr = setBreakpoint($('dbgBpIn').value);
    if (addr !== null) $('dbgBpIn').value = '';
  }

  async function command(line) {
    var toks = line.trim().split(/\s+/);
    var sub = (toks[1] || 'start').toLowerCase();
    var lines = [];
    function say(t, e) { lines.push({ t: t, err: !!e }); }
    if (sub === 'start' || sub === 'load' || sub === 'debug') {
      var ok = await buildFromEditor();
      say(ok ? 'Unicorn WASM debugger loaded at ' + hx64(progEntry) + ' — try "debug step" or "debug bp .loop"'
        : 'Could not load program into debugger', !ok);
    } else if (sub === 'step' || sub === 'si' || sub === 's') {
      if (!uc) say('debugger not loaded — type "debug" first', true);
      else { await step(); say($('dbgStatus').textContent); }
    } else if (sub === 'run' || sub === 'continue' || sub === 'c') {
      if (!uc) say('debugger not loaded — type "debug" first', true);
      else { await run(); say($('dbgStatus').textContent); }
    } else if (sub === 'stop') {
      running = false; updateButtons(); say('Stopped');
    } else if (sub === 'reset' || sub === 'reload') {
      if (!lastElf) say('no program loaded yet — type "debug" first', true);
      else { await load(lastElf, lastLabels); updateButtons(); say($('dbgStatus').textContent); }
    } else if (sub === 'bp' || sub === 'b') {
      if (!uc) say('debugger not loaded — type "debug" first', true);
      else { var a = setBreakpoint(toks.slice(2).join(' ')); if (a === null) say($('dbgStatus').textContent, true); else say($('dbgStatus').textContent); }
    } else if (sub === 'clear') {
      breakpoints.clear(); render(); say('Breakpoints cleared');
    } else if (sub === 'status' || sub === 'info') {
      say($('dbgStatus').textContent + '\n' + $('dbgMeta').textContent + '\noutput: ' + (outBuf || '(none)'));
    } else {
      say('debug: unknown subcommand "' + sub + '" (start, step, run, stop, bp <label|addr>, clear, reset, status)', true);
    }
    return { lines: lines };
  }

  $('loadDbgBtn').addEventListener('click', async function () {
    try { await buildFromEditor(); }
    catch (e) { $('dbgStatus').textContent = 'Debugger error: ' + (e.message || e); log('debugger: ' + (e.message || e), 'err'); }
    updateButtons();
  });
  $('stepDbgBtn').addEventListener('click', step);
  $('runDbgBtn').addEventListener('click', run);
  $('stopDbgBtn').addEventListener('click', function () { running = false; updateButtons(); });
  $('addBpBtn').addEventListener('click', addBreakpoint);
  $('dbgBpIn').addEventListener('keydown', function (e) { if (e.key === 'Enter') addBreakpoint(); });
  $('dbgClearBps').addEventListener('click', function () { breakpoints.clear(); render(); });
  $('dbgReloadBtn').addEventListener('click', async function () {
    if (!lastElf) { await buildFromEditor(); return; }
    try { await load(lastElf, lastLabels); } catch (e) { $('dbgStatus').textContent = 'Error: ' + (e.message || e); }
    updateButtons();
  });

  return { load: load, buildFromEditor: buildFromEditor, step: step, run: run,
    addBreakpoint: addBreakpoint, setBreakpoint: setBreakpoint, command: command, render: render,
    state: function () { return { loaded: loaded, stopped: stopped, exitCode: exitCode, steps: steps, out: outBuf,
      rip: uc && UC ? Number(uc.reg_read_i64(UC.X86_REG_RIP)) : null,
      rax: uc && UC ? Number(uc.reg_read_i64(UC.X86_REG_RAX)) : null,
      breakpoints: Array.from(breakpoints) }; } };
})();
window.NasmDebugger = dbg;
