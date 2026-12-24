/* NASM-compatible assembler + ELF linker cores (pure JS, runs in the browser).
   Supports a practical NASM subset: elf64/elf32 objects and flat bin.
   No DOM access here so the same file can be unit-tested under Node. */
(function (global) {
'use strict';

/* ---------------- utilities ---------------- */
function u8(str) { return new TextEncoder().encode(str); }
function fromU8(bytes) { return new TextDecoder('utf-8').decode(bytes); }
function isInt8(v) { return v >= -128 && v <= 127; }
function isInt32(v) { return v >= -2147483648 && v <= 2147483647; }
function immLE(value, size) {
  const out = new Uint8Array(size);
  if (size <= 4) { let v = value >>> 0; for (let i = 0; i < size; i++) { out[i] = v & 0xff; v >>>= 8; } }
  else { let v = BigInt.asUintN(64, BigInt(Math.trunc(value))); for (let i = 0; i < 8; i++) { out[i] = Number(v & 0xffn); v >>= 8n; } }
  return out;
}
function concatBytes(parts) {
  let n = 0; for (const p of parts) n += p.length;
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const ESCAPES = { n: 10, r: 13, t: 9, '0': 0, '\\': 92, '"': 34, "'": 39, a: 7, b: 8, f: 12, v: 11 };
function decodeEscapes(s) { /* s without surrounding quotes -> byte array */
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      const n = s[++i];
      if (n === 'x' && /^[0-9a-fA-F]{2}$/.test(s.substr(i + 1, 2))) { out.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
      else if (n in ESCAPES) out.push(ESCAPES[n]);
      else out.push(n.charCodeAt(0) & 0xff);
    } else out.push(c.charCodeAt(0) & 0xff);
  }
  return out;
}
function parseNumberToken(tok) {
  let m;
  if ((m = /^0[xX]([0-9a-fA-F]+)$/.exec(tok))) return parseInt(m[1], 16);
  if ((m = /^0[bB]([01]+)$/.exec(tok))) return parseInt(m[1], 2);
  if ((m = /^0[oO]([0-7]+)$/.exec(tok))) return parseInt(m[1], 8);
  if ((m = /^([0-9][0-9a-fA-F]*)[hH]$/.exec(tok))) return parseInt(m[1], 16);
  if ((m = /^([01]+)[bB]$/.exec(tok))) return parseInt(m[1], 2);
  if ((m = /^([0-7]+)[oOqQ]$/.exec(tok))) return parseInt(m[1], 8);
  if ((m = /^([0-9]+)[dD]$/.exec(tok))) return parseInt(m[1], 10);
  if (/^[0-9]+$/.test(tok)) return parseInt(tok, 10);
  return null;
}

/* ---------------- expression parser ----------------
   AST: {t:'num',v} {t:'id',name} {t:'dol'} {t:'op',op,l,r} {t:'neg',x} */
function tokenizeExpr(src, err) {
  const toks = []; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if ('+-*/%()'.indexOf(c) >= 0) { toks.push({ t: c }); i++; continue; }
    if (c === "'") {
      let j = i + 1, val = 0, cnt = 0;
      while (j < src.length && src[j] !== "'") {
        if (src[j] === '\\' && j + 1 < src.length) { const n = src[j + 1]; val = (val << 8) | (n in ESCAPES ? ESCAPES[n] : n.charCodeAt(0) & 0xff); j += 2; }
        else { val = (val << 8) | (src[j].charCodeAt(0) & 0xff); j++; }
        cnt++;
      }
      if (j >= src.length) { err('unterminated character constant'); return null; }
      toks.push({ t: 'num', v: val }); i = j + 1; continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9][0-9a-zA-Z_]*/.exec(src.slice(i))[0];
      const v = parseNumberToken(m);
      if (v === null) { err('bad number "' + m + '"'); return null; }
      toks.push({ t: 'num', v }); i += m.length; continue;
    }
    if (c === '$' && !/[A-Za-z0-9_.$]/.test(src[i + 1] || '')) { toks.push({ t: 'dol' }); i++; continue; }
    const m = /^[A-Za-z_.$][A-Za-z0-9_.$]*/.exec(src.slice(i));
    if (m) { toks.push({ t: 'id', name: m[0] }); i += m[0].length; continue; }
    err('unexpected character "' + c + '" in expression'); return null;
  }
  return toks;
}
function parseExpr(src, err) {
  const toks = tokenizeExpr(src, err); if (!toks) return null;
  let p = 0;
  function peek() { return toks[p]; }
  function parseE() {
    let l = parseT(); if (!l) return null;
    while (peek() && (peek().t === '+' || peek().t === '-')) { const op = toks[p++].t; const r = parseT(); if (!r) return null; l = { t: 'op', op, l, r }; }
    return l;
  }
  function parseT() {
    let l = parseF(); if (!l) return null;
    while (peek() && (peek().t === '*' || peek().t === '/' || peek().t === '%')) { const op = toks[p++].t; const r = parseF(); if (!r) return null; l = { t: 'op', op, l, r }; }
    return l;
  }
  function parseF() {
    const tk = peek(); if (!tk) { err('unexpected end of expression'); return null; }
    if (tk.t === '-') { p++; const x = parseF(); return x && { t: 'neg', x }; }
    if (tk.t === '+') { p++; return parseF(); }
    if (tk.t === '(') { p++; const e = parseE(); if (!e) return null; if (!peek() || peek().t !== ')') { err('missing ")"'); return null; } p++; return e; }
    if (tk.t === 'num') { p++; return { t: 'num', v: tk.v }; }
    if (tk.t === 'dol') { p++; return { t: 'dol' }; }
    if (tk.t === 'id') { p++; return { t: 'id', name: tk.name }; }
    err('unexpected token in expression'); return null;
  }
  const e = parseE();
  if (e && p < toks.length) { err('trailing garbage in expression'); return null; }
  return e;
}
/* Evaluate AST. resolve(name) -> {kind:'label',section,offset,fullName} | {kind:'equ',ast} | {kind:'extern'} | null
   dollar -> {section, offset} (offset may be null if unknown this pass)
   Returns {value:number|null, sym:null|{name,section,addend}, hasSymbol:bool, err:string|null}
   sym with name=null and section set means "section-relative" (from $). */
function evalExpr(ast, resolve, dollar, depth) {
  depth = depth || 0;
  if (!ast) return { value: null, sym: null, hasSymbol: false, err: 'empty expression' };
  if (depth > 20) return { value: null, sym: null, hasSymbol: true, err: 'expression too deep (circular equ?)' };
  if (ast.t === 'num') return { value: ast.v, sym: null, hasSymbol: false };
  if (ast.t === 'dol') {
    if (dollar && dollar.offset !== null && dollar.offset !== undefined)
      return { value: null, sym: { name: null, section: dollar.section, addend: dollar.offset }, hasSymbol: true };
    return { value: null, sym: { name: null, section: dollar ? dollar.section : null, addend: 0 }, hasSymbol: true };
  }
  if (ast.t === 'dolsec') return { value: null, sym: { name: null, section: ast.section, addend: ast.offset }, hasSymbol: true };
  if (ast.t === 'id') {
    const r = resolve(ast.name);
    if (!r) return { value: null, sym: { name: ast.name, section: null, addend: 0 }, hasSymbol: true };
    if (r.kind === 'label') return { value: null, sym: { name: r.fullName, section: r.section, addend: 0, labelOffset: r.offset }, hasSymbol: true };
    if (r.kind === 'extern') return { value: null, sym: { name: r.fullName || ast.name, section: null, addend: 0 }, hasSymbol: true };
    if (r.kind === 'equ') return evalExpr(r.ast, resolve, dollar, depth + 1);
    return { value: null, sym: null, hasSymbol: true, err: 'unknown symbol "' + ast.name + '"' };
  }
  if (ast.t === 'neg') {
    const x = evalExpr(ast.x, resolve, dollar, depth);
    if (x.err) return x;
    if (x.value !== null && !x.sym) return { value: -x.value, sym: null, hasSymbol: false };
    return { value: null, sym: null, hasSymbol: true, err: 'cannot negate an address' };
  }
  const l = evalExpr(ast.l, resolve, dollar, depth), r = evalExpr(ast.r, resolve, dollar, depth);
  if (l.err) return l; if (r.err) return r;
  if (ast.op === '+' || ast.op === '-') {
    const sgn = ast.op === '+' ? 1 : -1;
    if (!l.sym && !r.sym && l.value !== null && r.value !== null) return { value: l.value + sgn * r.value, sym: null, hasSymbol: false };
    if (l.sym && !r.sym && r.value !== null) return { value: null, sym: Object.assign({}, l.sym, { addend: l.sym.addend + sgn * r.value }), hasSymbol: true };
    if (!l.sym && r.sym && l.value !== null) {
      if (sgn < 0) return { value: null, sym: null, hasSymbol: true, err: 'cannot subtract an address from a number' };
      return { value: null, sym: Object.assign({}, r.sym, { addend: r.sym.addend + l.value }), hasSymbol: true };
    }
    if (l.sym && r.sym) {
      // difference of two section-relative symbols in same section -> absolute
      if (sgn > 0) return { value: null, sym: null, hasSymbol: true, err: 'cannot add two addresses' };
      const lo = symBase(l.sym), ro = symBase(r.sym);
      if (l.sym.section && l.sym.section === r.sym.section && lo !== null && ro !== null)
        return { value: (lo + l.sym.addend) - (ro + r.sym.addend), sym: null, hasSymbol: false };
      return { value: null, sym: null, hasSymbol: true, err: 'cannot combine two addresses' };
    }
    return { value: null, sym: null, hasSymbol: true };
  }
  // * / %
  if (l.sym || r.sym) return { value: null, sym: null, hasSymbol: true, err: 'operator "' + ast.op + '" needs numbers, not addresses' };
  if (l.value === null || r.value === null) return { value: null, sym: null, hasSymbol: true };
  if (ast.op === '*') return { value: l.value * r.value, sym: null, hasSymbol: false };
  if (ast.op === '/') { if (!r.value) return { value: null, sym: null, hasSymbol: false, err: 'division by zero' }; return { value: Math.trunc(l.value / r.value), sym: null, hasSymbol: false }; }
  if (!r.value) return { value: null, sym: null, hasSymbol: false, err: 'division by zero' };
  return { value: l.value % r.value, sym: null, hasSymbol: false };
}
/* numeric base offset of a sym within its section, or null if unknown.
   For $ syms (name=null) addend already IS the offset, so base is 0. */
function symBase(s) {
  if (s.name === null) return 0;
  return (s.labelOffset !== undefined && s.labelOffset !== null) ? s.labelOffset : null;
}

/* ---------------- registers & operands ---------------- */
const REG64 = ['rax','rcx','rdx','rbx','rsp','rbp','rsi','rdi','r8','r9','r10','r11','r12','r13','r14','r15'];
const REG32 = ['eax','ecx','edx','ebx','esp','ebp','esi','edi','r8d','r9d','r10d','r11d','r12d','r13d','r14d','r15d'];
const REG16 = ['ax','cx','dx','bx','sp','bp','si','di','r8w','r9w','r10w','r11w','r12w','r13w','r14w','r15w'];
const REG8 = ['al','cl','dl','bl','ah','ch','dh','bh','r8b','r9b','r10b','r11b','r12b','r13b','r14b','r15b'];
const REG8LOW = { spl: 4, bpl: 5, sil: 6, dil: 7 };
function regInfo(name, bits) {
  const n = name.toLowerCase();
  let i;
  if (bits === 64) {
    i = REG64.indexOf(n); if (i >= 0) return { name: n, code: i, size: 8 };
    i = REG32.indexOf(n); if (i >= 0) return { name: n, code: i, size: 4 };
    i = REG16.indexOf(n); if (i >= 0) return { name: n, code: i, size: 2 };
    i = REG8.indexOf(n); if (i >= 0) return { name: n, code: i, size: 1, high: i >= 4 && i <= 7 };
    if (n in REG8LOW) return { name: n, code: REG8LOW[n], size: 1, low: true };
    return null;
  }
  i = REG32.slice(0, 8).indexOf(n); if (i >= 0) return { name: n, code: i, size: 4 };
  i = REG16.slice(0, 8).indexOf(n); if (i >= 0) return { name: n, code: i, size: 2 };
  i = REG8.slice(0, 8).indexOf(n); if (i >= 0) return { name: n, code: i, size: 1, high: i >= 4 };
  return null;
}
function splitOperands(s) {
  const parts = []; let cur = '', depth = 0, q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === '\\' && q === '"') { if (i + 1 < s.length) cur += s[++i]; } else if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '[' || c === '(') depth++;
    if (c === ']' || c === ')') depth--;
    if (c === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim() !== '' || parts.length) parts.push(cur.trim());
  return parts.filter(p => p !== '');
}
const SIZEQUAL = { byte: 1, word: 2, dword: 4, qword: 8 };
function parseOperand(str, bits, err) {
  let s = str.trim(), qual = 0;
  const qm = /^(byte|word|dword|qword)\s+(ptr\s+)?/i.exec(s);
  if (qm) { qual = SIZEQUAL[qm[1].toLowerCase()]; s = s.slice(qm[0].length).trim(); }
  if (s[0] === '[') {
    if (s[s.length - 1] !== ']') { err('missing "]" in memory operand'); return { type: 'mem', qual, base: null, index: null, scale: 1, dispAst: null, hasSymbol: false }; }
    let inner = s.slice(1, -1).trim();
    const pm = /^(rel|abs)\s+/i.exec(inner);
    if (pm) {
      if (pm[1].toLowerCase() === 'abs' && bits === 64) err('[abs ...] is not supported in 64-bit mode here; use lea or [rel ...]');
      inner = inner.slice(pm[0].length).trim();
    }
    return parseMem(inner, bits, qual, err);
  }
  const ri = regInfo(s, bits);
  if (ri) return { type: 'reg', reg: ri, qual };
  if (/^r[0-9]+[bwd]?$/i.test(s) && bits === 32) { err('register "' + s + '" needs 64-bit mode (bits 64)'); }
  const ast = parseExpr(s, err);
  return { type: 'imm', ast, exprStr: s, qual, hasSymbol: ast ? exprHasIdent(ast) : false };
}
function exprHasIdent(ast) {
  if (!ast) return false;
  if (ast.t === 'id' || ast.t === 'dol') return true;
  if (ast.t === 'op') return exprHasIdent(ast.l) || exprHasIdent(ast.r);
  if (ast.t === 'neg') return exprHasIdent(ast.x);
  return false;
}
function parseMem(inner, bits, qual, err) {
  // split on + / - at top level, keeping signs
  const terms = []; let cur = '', sign = 1;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if ((c === '+' || c === '-') && i > 0) { terms.push({ sign, text: cur.trim() }); cur = ''; sign = c === '-' ? -1 : 1; continue; }
    if (c === '-' && i === 0) { sign = -1; continue; }
    cur += c;
  }
  terms.push({ sign, text: cur.trim() });
  let base = null, index = null, scale = 1; const dispParts = [];
  for (const t of terms) {
    if (!t.text) continue;
    if (t.text.indexOf('*') >= 0) {
      const parts = t.text.split('*').map(x => x.trim());
      let regPart = null, scalePart = null;
      for (const p of parts) { const ri = regInfo(p, bits); if (ri && ri.size >= 4) regPart = ri; else scalePart = p; }
      if (!regPart || scalePart === null) { err('bad scaled index "' + t.text + '"'); continue; }
      const sc = parseNumberToken(scalePart) !== null ? parseNumberToken(scalePart) : Number(scalePart);
      if ([1, 2, 4, 8].indexOf(sc) < 0) { err('scale must be 1, 2, 4 or 8'); continue; }
      if (t.sign < 0) { err('index register cannot be subtracted'); continue; }
      if (index) { err('only one index register allowed'); continue; }
      index = regPart; scale = sc; continue;
    }
    const ri = regInfo(t.text, bits);
    if (ri && ri.size >= 4) {
      if (t.sign < 0) { err('register cannot be subtracted in address'); continue; }
      if (!base) base = ri; else if (!index) { index = ri; scale = 1; } else err('too many registers in address');
      continue;
    }
    dispParts.push((t.sign < 0 ? '-' : '+') + t.text);
  }
  let dispStr = dispParts.join(' ');
  if (dispStr[0] === '+') dispStr = dispStr.slice(1);
  if (!dispStr) dispStr = '0';
  const ast = parseExpr(dispStr, err);
  return { type: 'mem', qual, base, index, scale, dispAst: ast, dispStr, hasSymbol: ast ? exprHasIdent(ast) : false };
}

/* ---------------- instruction encoder ---------------- */
function throwAsm(msg) { const e = new Error(msg); e.isAsm = true; throw e; }
function errCb(msg) { throwAsm(msg); }

const CC = { o:0, no:1, b:2, c:2, nae:2, ae:3, nb:3, nc:3, e:4, z:4, ne:5, nz:5, be:6, na:6, a:7, nbe:7,
  s:8, ns:9, p:10, pe:10, np:11, po:11, l:12, nge:12, ge:13, nl:13, le:14, ng:14, g:15, nle:15 };

function rexByteFor(w, r, x, b, force, bits) {
  if (bits !== 64) return 0;
  const v = 0x40 | (w ? 8 : 0) | (r ? 4 : 0) | (x ? 2 : 0) | (b ? 1 : 0);
  return (w || r || x || b || force) ? v : 0;
}
function regNeedsRex(reg) { return reg && (reg.low || reg.code >= 8); }

/* Evaluate an imm/disp expression AST to {value, sym, hasSymbol}.
   In bin mode a named sym is resolved to an absolute number when possible. */
function evalOpExpr(ast, ctx) {
  const r = evalExpr(ast, ctx.resolve, ctx.dollar);
  if (r.err) throwAsm(r.err);
  let sym = r.sym, value = r.value;
  if (sym && sym.name === null) { value = sym.addend; sym = null; } // $ -based numeric
  if (ctx.format === 'bin' && sym && sym.name) {
    const abs = ctx.symAbs(sym);
    if (abs !== null && abs !== undefined) { value = abs + sym.addend; sym = null; }
  }
  return { value, sym, hasSymbol: r.hasSymbol && (sym !== null || value === null) };
}
function immFieldBytes(ev, size, ctx, relocKind) {
  // returns {bytes, relocKind|null, symName, addend}
  if (ev.sym) return { bytes: new Uint8Array(size), relocKind, symName: ev.sym.name, addend: ev.sym.addend || 0 };
  if (ev.value === null) throwAsm('cannot resolve value (forward reference in bad context)');
  return { bytes: immLE(ev.value, size), relocKind: null };
}

/* Encode ModRM(+SIB+disp) for rm operand. regOp: {reg} or {digit}.
   Returns {bytes:[], reloc:{at,kind,symName,addend}|null, patches:[], rexR,rexX,rexB,forceRex} */
function encRM(regOp, rm, ctx) {
  const bits = ctx.bits;
  let rexR = 0, rexX = 0, rexB = 0, forceRex = false;
  if (regOp.reg) { rexR = regOp.reg.code >> 3; if (regOp.reg.high) forceRex = forceRex; }
  const regField = regOp.reg ? (regOp.reg.code & 7) : regOp.digit;
  if (rm.type === 'reg') {
    rexB = rm.reg.code >> 3;
    forceRex = forceRex || regNeedsRex(rm.reg) || regNeedsRex(regOp.reg);
    if (rm.reg.high && regOp.reg && regOp.reg.code >= 8) throwAsm('high byte register conflicts with REX');
    return { bytes: [0xc0 | (regField << 3) | (rm.reg.code & 7)], reloc: null, patches: [], rexR, rexX, rexB, forceRex };
  }
  // memory
  const ev = evalOpExpr(rm.dispAst, ctx);
  const hasSym = !!(ev.sym && ev.sym.name);
  let modrm = regField << 3, sib = -1, dispBytes = [], reloc = null, patches = [];
  const dispRelocKind = bits === 64 ? 'abs32s' : 'abs32';
  function disp32Bytes() {
    if (hasSym) { reloc = { at: 0, kind: dispRelocKind, symName: ev.sym.name, addend: ev.sym.addend || 0 }; return [0, 0, 0, 0]; }
    const v = ev.value === null ? 0 : ev.value;
    return Array.from(immLE(v, 4));
  }
  if (rm.base) {
    rexB = rm.base.code >> 3;
    forceRex = forceRex || regNeedsRex(rm.base) || (rm.index && regNeedsRex(rm.index));
    if (rm.index) {
      rexX = rm.index.code >> 3;
      const scaleBits = rm.scale === 1 ? 0 : rm.scale === 2 ? 1 : rm.scale === 4 ? 2 : 3;
      sib = (scaleBits << 6) | ((rm.index.code & 7) << 3) | (rm.base.code & 7);
      modrm |= 4;
    } else modrm |= (rm.base.code & 7);
    if (hasSym) { modrm |= 0x80; dispBytes = disp32Bytes(); }
    else {
      const v = ev.value === null ? 0 : ev.value;
      if (v === 0 && (rm.base.code & 7) !== 5) modrm |= 0x00;
      else if (isInt8(v)) { modrm |= 0x40; dispBytes = [v & 0xff]; }
      else { modrm |= 0x80; dispBytes = disp32Bytes(); }
    }
  } else if (rm.index) {
    rexX = rm.index.code >> 3;
    forceRex = forceRex || regNeedsRex(rm.index);
    const scaleBits = rm.scale === 1 ? 0 : rm.scale === 2 ? 1 : rm.scale === 4 ? 2 : 3;
    sib = (scaleBits << 6) | ((rm.index.code & 7) << 3) | 5;
    modrm |= 4; dispBytes = disp32Bytes();
  } else {
    // no base, no index: absolute (32-bit) or RIP-relative (64-bit)
    if (bits === 64) {
      modrm |= 5;
      if (hasSym) { reloc = { at: 0, kind: 'pc32', symName: ev.sym.name, addend: (ev.sym.addend || 0) - 4 }; dispBytes = [0, 0, 0, 0]; }
      else if (ctx.format === 'bin') { patches.push({ type: 'ripnum', target: ev.value || 0 }); dispBytes = [0, 0, 0, 0]; }
      else if (ev.value !== null) throwAsm('absolute address in 64-bit memory operand needs a label (use lea or [rel label])');
      else dispBytes = [0, 0, 0, 0];
    } else {
      modrm |= 5;
      if (hasSym) { reloc = { at: 0, kind: 'abs32', symName: ev.sym.name, addend: ev.sym.addend || 0 }; dispBytes = [0, 0, 0, 0]; }
      else dispBytes = disp32Bytes();
    }
  }
  const bytes = [modrm]; if (sib >= 0) bytes.push(sib);
  const dispAt = bytes.length;
  if (reloc) reloc.at = dispAt;
  for (const p of patches) p.at = dispAt;
  return { bytes: bytes.concat(dispBytes), reloc, patches, rexR, rexX, rexB, forceRex };
}
function finishWithRM(prefixOpcode, regOp, rmOp, ctx, w, legacyPre) {
  const r = encRM(regOp, rmOp, ctx);
  const rex = rexByteFor(w, r.rexR, r.rexX, r.rexB, r.forceRex, ctx.bits);
  if (rex && ((regOp.reg && regOp.reg.high) || (rmOp.type === 'reg' && rmOp.reg.high))) throwAsm('high byte register (ah/ch/dh/bh) cannot be used with REX');
  const pre = (legacyPre || []).concat(rex ? [rex] : []).concat(prefixOpcode);
  const bytes = pre.concat(r.bytes);
  const relocs = [], patches = r.patches.map(p => Object.assign({}, p, { at: p.at + pre.length }));
  if (r.reloc) relocs.push(Object.assign({}, r.reloc, { at: r.reloc.at + pre.length }));
  return { bytes, relocs, patches };
}
function opSizeOf(rmOp, other) {
  if (rmOp.type === 'reg') return rmOp.reg.size;
  if (rmOp.qual) return rmOp.qual;
  if (other && other.type === 'reg') return other.reg.size;
  return 0;
}
function immGroupEncode(digit, rmOp, immOp, ctx, size) {
  // 80/81/83 group
  const ev = evalOpExpr(immOp.ast, ctx);
  const r = encRM({ digit }, rmOp, ctx);
  let opcode, immBytes, reloc = null;
  const w = size === 8 && ctx.bits === 64;
  if (size === 1) { opcode = [0x80]; const f = immFieldBytes(ev, 1, ctx, 'abs8'); immBytes = f.bytes; reloc = f.relocKind ? { kind: f.relocKind, symName: f.symName, addend: f.addend } : null; }
  else if (!ev.sym && ev.value !== null && isInt8(ev.value)) { opcode = [0x83]; immBytes = immLE(ev.value, 1); }
  else { opcode = [0x81]; const f = immFieldBytes(ev, 4, ctx, 'abs32'); immBytes = f.bytes; reloc = f.relocKind ? { kind: f.relocKind, symName: f.symName, addend: f.addend } : null; }
  const rex = rexByteFor(w, r.rexR, r.rexX, r.rexB, r.forceRex, ctx.bits);
  const pre = (rex ? [rex] : []).concat(opcode);
  const bytes = pre.concat(r.bytes).concat(Array.from(immBytes));
  const relocs = [], patches = r.patches.map(p => Object.assign({}, p, { at: p.at + pre.length }));
  if (r.reloc) relocs.push(Object.assign({}, r.reloc, { at: r.reloc.at + pre.length }));
  if (reloc) relocs.push(Object.assign({}, reloc, { at: bytes.length - immBytes.length }));
  return { bytes, relocs, patches };
}

const GROUP1 = { add: 0, or: 1, adc: 2, sbb: 3, and: 4, sub: 5, xor: 6, cmp: 7 };
const GROUP2 = { rol: 0, ror: 1, rcl: 2, rcr: 3, shl: 4, sal: 4, shr: 5, sar: 7 };

function encodeInstr(mn, opsStr, ctx) {
  const bits = ctx.bits;
  let ops = [];
  if (opsStr.trim() !== '') ops = splitOperands(opsStr).map(s => parseOperand(s, bits, errCb));
  const need = (n) => { if (ops.length !== n) throwAsm('"' + mn + '" expects ' + n + ' operand(s), got ' + ops.length); };
  const noOps = () => { if (ops.length) throwAsm('"' + mn + '" takes no operands'); };

  /* mov / movabs */
  if (mn === 'mov' || mn === 'movabs') {
    need(2);
    const [d, s] = ops;
    if (s.type === 'imm') {
      const size = d.type === 'reg' ? d.reg.size : (d.qual || 0);
      if (!size) throwAsm('operand size required for mov to memory (byte/word/dword/qword)');
      const ev = evalOpExpr(s.ast, ctx);
      if (d.type === 'reg' && d.reg.high) throwAsm('cannot use high byte register here');
      if (mn === 'movabs' || (bits === 64 && d.type === 'reg' && d.reg.size === 8 && (ev.sym || ev.value === null || !isInt32(ev.value)))) {
        if (!(bits === 64 && d.type === 'reg' && d.reg.size === 8)) throwAsm('movabs needs a 64-bit register');
        const rex = rexByteFor(true, 0, 0, d.reg.code >> 3, regNeedsRex(d.reg), bits);
        const f = immFieldBytes(ev, 8, ctx, 'abs64');
        const bytes = (rex ? [rex] : []).concat([0xb8 + (d.reg.code & 7)]).concat(Array.from(f.bytes));
        return { bytes, relocs: f.relocKind ? [{ at: bytes.length - 8, kind: f.relocKind, symName: f.symName, addend: f.addend }] : [], patches: [] };
      }
      if (d.type === 'reg' && (d.reg.size === 2 || d.reg.size === 4)) {
        const pre = [];
        if (d.reg.size === 2) pre.push(0x66);
        if (d.reg.code >= 8) pre.push(rexByteFor(false, 0, 0, 1, true, bits));
        const f = immFieldBytes(ev, d.reg.size, ctx, d.reg.size === 4 ? 'abs32' : 'abs16');
        const bytes = pre.concat([0xb8 + (d.reg.code & 7)]).concat(Array.from(f.bytes));
        return { bytes, relocs: f.relocKind ? [{ at: bytes.length - d.reg.size, kind: f.relocKind, symName: f.symName, addend: f.addend }] : [], patches: [] };
      }
      // mov reg/mem, imm: C6 /0 imm8 (byte) or C7 /0 imm16/32 (sign-extended to 64-bit)
      if (size === 8 && !ev.sym && ev.value !== null && !isInt32(ev.value)) throwAsm('immediate too large for mov (needs movabs to a register)');
      const r = encRM({ digit: 0 }, d, ctx);
      const rex = rexByteFor(size === 8, r.rexR, r.rexX, r.rexB, r.forceRex, bits);
      if (rex && d.type === 'reg' && d.reg.high) throwAsm('high byte register cannot be used with REX');
      const pre = (size === 2 ? [0x66] : []).concat(rex ? [rex] : []).concat([size === 1 ? 0xc6 : 0xc7]);
      const f = immFieldBytes(ev, size === 1 ? 1 : size === 2 ? 2 : 4, ctx, size === 1 ? 'abs8' : size === 2 ? 'abs16' : 'abs32');
      const bytes = pre.concat(r.bytes).concat(Array.from(f.bytes));
      const relocs = [], patches = r.patches.map(p => Object.assign({}, p, { at: p.at + pre.length }));
      if (r.reloc) relocs.push(Object.assign({}, r.reloc, { at: r.reloc.at + pre.length }));
      if (f.relocKind) relocs.push({ at: bytes.length - f.bytes.length, kind: f.relocKind, symName: f.symName, addend: f.addend });
      return { bytes, relocs, patches };
    }
    if (s.type === 'reg' && d.type === 'reg') {
      if (d.reg.size !== s.reg.size) throwAsm('operand sizes do not match');
      const sz = d.reg.size;
      return finishWithRM([sz === 1 ? 0x8a : 0x8b], { reg: d.reg }, s, ctx, sz === 8);
    }
    if (d.type === 'reg' && s.type === 'mem') {
      const sz = d.reg.size;
      if (s.qual && s.qual !== sz) throwAsm('operand sizes do not match');
      return finishWithRM([sz === 1 ? 0x8a : 0x8b], { reg: d.reg }, s, ctx, sz === 8);
    }
    if (d.type === 'mem' && s.type === 'reg') {
      const sz = s.reg.size;
      if (d.qual && d.qual !== sz) throwAsm('operand sizes do not match');
      return finishWithRM([sz === 1 ? 0x88 : 0x89], { reg: s.reg }, d, ctx, sz === 8);
    }
    throwAsm('unsupported mov operands');
  }
  /* lea */
  if (mn === 'lea') {
    need(2); const [d, s] = ops;
    if (d.type !== 'reg') throwAsm('lea destination must be a register');
    let mem = s;
    if (s.type === 'imm') mem = { type: 'mem', qual: 0, base: null, index: null, scale: 1, dispAst: s.ast, dispStr: s.exprStr, hasSymbol: s.hasSymbol };
    if (mem.type !== 'mem') throwAsm('lea source must be memory, e.g. lea rsi, [msg]');
    return finishWithRM([0x8d], { reg: d.reg }, mem, ctx, d.reg.size === 8);
  }
  /* push / pop */
  if (mn === 'push') {
    need(1); const o = ops[0];
    if (o.type === 'reg') {
      if (o.reg.size !== (bits === 64 ? 8 : 4) && o.reg.size !== 2) { /* allow any reg like NASM push eax in 64-bit? NASM encodes push r32 as push r64 */ }
      const rex = rexByteFor(false, 0, 0, o.reg.code >> 3, regNeedsRex(o.reg), bits);
      const pre = o.reg.size === 2 ? [0x66] : [];
      return { bytes: pre.concat(rex ? [rex] : []).concat([0x50 + (o.reg.code & 7)]), relocs: [], patches: [] };
    }
    if (o.type === 'imm') {
      const ev = evalOpExpr(o.ast, ctx);
      if (!ev.sym && ev.value !== null && isInt8(ev.value)) return { bytes: [0x6a, ev.value & 0xff], relocs: [], patches: [] };
      const f = immFieldBytes(ev, 4, ctx, 'abs32');
      return { bytes: [0x68].concat(Array.from(f.bytes)), relocs: f.relocKind ? [{ at: 1, kind: f.relocKind, symName: f.symName, addend: f.addend }] : [], patches: [] };
    }
    if (o.type === 'mem') { const r = finishWithRM([0xff], { digit: 6 }, o, ctx, bits === 64); return r; }
    throwAsm('bad push operand');
  }
  if (mn === 'pop') {
    need(1); const o = ops[0];
    if (o.type === 'reg') {
      const rex = rexByteFor(false, 0, 0, o.reg.code >> 3, regNeedsRex(o.reg), bits);
      const pre = o.reg.size === 2 ? [0x66] : [];
      return { bytes: pre.concat(rex ? [rex] : []).concat([0x58 + (o.reg.code & 7)]), relocs: [], patches: [] };
    }
    if (o.type === 'mem') return finishWithRM([0x8f], { digit: 0 }, o, ctx, bits === 64);
    throwAsm('bad pop operand');
  }
  /* group1: add/or/adc/sbb/and/sub/xor/cmp */
  if (mn in GROUP1) {
    need(2); const [d, s] = ops; const dig = GROUP1[mn];
    if (s.type === 'imm') {
      const size = opSizeOf(d, null);
      if (!size) throwAsm('operand size required (byte/word/dword/qword)');
      return immGroupEncode(dig, d, s, ctx, size);
    }
    if (d.type === 'mem' && s.type === 'mem') throwAsm('both operands cannot be memory');
    const size = opSizeOf(d, s);
    if (d.type === 'reg' && s.type === 'reg' && d.reg.size !== s.reg.size) throwAsm('operand sizes do not match');
    const base = dig * 8;
    if (s.type === 'reg') return finishWithRM([base + (size === 1 ? 0 : 1)], { reg: s.reg }, d, ctx, size === 8);
    return finishWithRM([base + (size === 1 ? 2 : 3)], { reg: d.reg }, s, ctx, size === 8);
  }
  /* test / xchg */
  if (mn === 'test') {
    need(2); const [d, s] = ops;
    if (s.type === 'imm') {
      const size = opSizeOf(d, null); if (!size) throwAsm('operand size required');
      const ev = evalOpExpr(s.ast, ctx);
      const r = encRM({ digit: 0 }, d, ctx);
      const rex = rexByteFor(size === 8, r.rexR, r.rexX, r.rexB, r.forceRex, ctx.bits);
      const pre = (size === 2 ? [0x66] : []).concat(rex ? [rex] : []).concat([size === 1 ? 0xf6 : 0xf7]);
      const f = immFieldBytes(ev, size === 1 ? 1 : 4, ctx, size === 1 ? 'abs8' : 'abs32');
      const bytes = pre.concat(r.bytes).concat(Array.from(f.bytes));
      const relocs = r.patches.map(p => Object.assign({}, p, { at: p.at + pre.length }));
      if (r.reloc) relocs.push(Object.assign({}, r.reloc, { at: r.reloc.at + pre.length }));
      if (f.relocKind) relocs.push({ at: bytes.length - f.bytes.length, kind: f.relocKind, symName: f.symName, addend: f.addend });
      return { bytes, relocs, patches: r.patches.map(p => Object.assign({}, p, { at: p.at + pre.length })) };
    }
    const size = opSizeOf(d, s);
    if (d.type === 'mem' && s.type === 'mem') throwAsm('both operands cannot be memory');
    if (s.type === 'reg') return finishWithRM([size === 1 ? 0x84 : 0x85], { reg: s.reg }, d, ctx, size === 8);
    return finishWithRM([size === 1 ? 0x84 : 0x85], { reg: d.reg }, s, ctx, size === 8);
  }
  if (mn === 'xchg') {
    need(2); const [d, s] = ops;
    if (d.type === 'mem' && s.type === 'mem') throwAsm('both operands cannot be memory');
    const size = opSizeOf(d, s);
    if (s.type === 'reg') return finishWithRM([size === 1 ? 0x86 : 0x87], { reg: s.reg }, d, ctx, size === 8);
    return finishWithRM([size === 1 ? 0x86 : 0x87], { reg: d.reg }, s, ctx, size === 8);
  }
  /* inc / dec */
  if (mn === 'inc' || mn === 'dec') {
    need(1); const o = ops[0]; const dig = mn === 'inc' ? 0 : 1;
    if (o.type === 'reg' && bits === 32 && o.reg.size === 4) return { bytes: [(mn === 'inc' ? 0x40 : 0x48) + o.reg.code], relocs: [], patches: [] };
    const size = o.type === 'reg' ? o.reg.size : (o.qual || 0);
    if (!size) throwAsm('operand size required for ' + mn);
    return finishWithRM([size === 1 ? 0xfe : 0xff], { digit: dig }, o, ctx, size === 8, size === 2 ? [0x66] : []);
  }
  /* shifts */
  if (mn in GROUP2) {
    need(2); const [d, s] = ops; const dig = GROUP2[mn];
    const size = opSizeOf(d, null);
    if (!size) throwAsm('operand size required');
    const pre = size === 2 ? [0x66] : [];
    if (s.type === 'reg') {
      if (s.reg.size !== 1) throwAsm('shift count must be cl or an immediate');
      return finishWithRM([size === 1 ? 0xd2 : 0xd3], { digit: dig }, d, ctx, size === 8, pre);
    }
    if (s.type !== 'imm') throwAsm('bad shift count');
    const ev = evalOpExpr(s.ast, ctx);
    if (!ev.sym && ev.value === 1) return finishWithRM([size === 1 ? 0xd0 : 0xd1], { digit: dig }, d, ctx, size === 8, pre);
    const r = finishWithRM([size === 1 ? 0xc0 : 0xc1], { digit: dig }, d, ctx, size === 8, pre);
    const f = immFieldBytes(ev, 1, ctx, 'abs8');
    r.bytes = r.bytes.concat(Array.from(f.bytes));
    if (f.relocKind) r.relocs.push({ at: r.bytes.length - 1, kind: f.relocKind, symName: f.symName, addend: f.addend });
    return r;
  }
  /* mul/div group + imul */
  if (mn === 'imul') {
    if (ops.length === 1) {
      const o = ops[0]; const size = opSizeOf(o, null); if (!size) throwAsm('operand size required');
      return finishWithRM([size === 1 ? 0xf6 : 0xf7], { digit: 5 }, o, ctx, size === 8, size === 2 ? [0x66] : []);
    }
    if (ops.length === 2 || ops.length === 3) {
      const d = ops[0];
      if (d.type !== 'reg') throwAsm('imul destination must be a register');
      const pre = d.reg.size === 2 ? [0x66] : [];
      const fin = (opc, regOp, rmOp) => finishWithRM(opc, regOp, rmOp, ctx, d.reg.size === 8, pre);
      if (ops.length === 2 && ops[1].type !== 'imm') return fin([0x0f, 0xaf], { reg: d.reg }, ops[1]);
      const src = ops[1], imm = ops[ops.length - 1];
      if (ops.length === 3 && ops[1].type === 'imm') throwAsm('bad imul operands');
      const ev = evalOpExpr(imm.ast, ctx);
      let r, f;
      if (!ev.sym && ev.value !== null && isInt8(ev.value)) { r = fin([0x6b], { reg: d.reg }, src); f = immFieldBytes(ev, 1, ctx, 'abs8'); }
      else { r = fin([0x69], { reg: d.reg }, src); f = immFieldBytes(ev, 4, ctx, 'abs32'); }
      r.bytes = r.bytes.concat(Array.from(f.bytes));
      if (f.relocKind) r.relocs.push({ at: r.bytes.length - f.bytes.length, kind: f.relocKind, symName: f.symName, addend: f.addend });
      return r;
    }
    throwAsm('bad imul operands');
  }
  if (['mul', 'div', 'idiv', 'neg', 'not'].indexOf(mn) >= 0) {
    need(1); const o = ops[0];
    const dig = { not: 2, neg: 3, mul: 4, div: 6, idiv: 7 }[mn];
    const size = opSizeOf(o, null); if (!size) throwAsm('operand size required');
    return finishWithRM([size === 1 ? 0xf6 : 0xf7], { digit: dig }, o, ctx, size === 8, size === 2 ? [0x66] : []);
  }
  /* branches */
  function branch32(opcodeBytes, targetOp) {
    const ev = evalOpExpr(targetOp.ast, ctx);
    const bytes = opcodeBytes.concat([0, 0, 0, 0]);
    if (ev.sym && ev.sym.name) return { bytes, relocs: [{ at: opcodeBytes.length, kind: 'pc32', symName: ev.sym.name, addend: (ev.sym.addend || 0) - 4 }], patches: [] };
    if (ctx.format === 'bin') {
      const rel = (ev.value || 0) - (ctx.instrAbs + bytes.length);
      return { bytes: opcodeBytes.concat(Array.from(immLE(rel, 4))), relocs: [], patches: [] };
    }
    if (ev.value !== null) return { bytes, relocs: [{ at: opcodeBytes.length, kind: 'pc32', symName: '', addend: ev.value - 4 }], patches: [] };
    return { bytes, relocs: [], patches: [] };
  }
  function branch8(opcodeByte, targetOp) {
    const ev = evalOpExpr(targetOp.ast, ctx);
    let rel = 0;
    if (ctx.format === 'bin' && ev.value !== null && !ev.sym) rel = ev.value - (ctx.instrAbs + 2);
    else if (ev.sym && ev.sym.name && ctx.labelInfo) {
      const li = ctx.labelInfo(ev.sym.name);
      if (!li || li.section !== ctx.section) throwAsm('short jump target must be in the same section');
      rel = (li.offset + (ev.sym.addend || 0)) - (ctx.secOffset + 2);
    } else if (ev.value !== null && ctx.format === 'bin') rel = ev.value - (ctx.instrAbs + 2);
    else if (ev.sym && ctx.format === 'bin') throwAsm('short jump to external symbol not possible in bin');
    if (!isInt8(rel)) throwAsm('short jump out of range (use the near form)');
    return { bytes: [opcodeByte, rel & 0xff], relocs: [], patches: [] };
  }
  function stripNearShort(op) {
    if (op.type !== 'imm') return { op, forceShort: false };
    let s = op.exprStr.trim();
    let forceShort = false;
    const m = /^(short|near)\s+/i.exec(s);
    if (m) { forceShort = m[1].toLowerCase() === 'short'; s = s.slice(m[0].length); op = Object.assign({}, op, { ast: parseExpr(s, errCb), exprStr: s }); }
    return { op, forceShort };
  }
  if (mn === 'jmp' || mn === 'call') {
    need(1);
    const { op, forceShort } = stripNearShort(ops[0]);
    if (op.type === 'imm') {
      if (mn === 'call') return branch32([0xe8], op);
      return forceShort ? branch8(0xeb, op) : branch32([0xe9], op);
    }
    const dig = mn === 'jmp' ? 4 : 2;
    return finishWithRM([0xff], { digit: dig }, op, ctx, false);
  }
  if (mn === 'loop' || mn === 'loope' || mn === 'loopne' || mn === 'jrcxz' || mn === 'jecxz') {
    need(1);
    const opc = { loop: 0xe2, loope: 0xe1, loopne: 0xe0, jrcxz: 0xe3, jecxz: 0xe3 }[mn];
    return branch8(opc, ops[0]);
  }
  if (mn[0] === 'j' && (mn.slice(1) in CC)) {
    need(1);
    const { op, forceShort } = stripNearShort(ops[0]);
    if (op.type !== 'imm') throwAsm('conditional jump target must be a label');
    const cc = CC[mn.slice(1)];
    return forceShort ? branch8(0x70 + cc, op) : branch32([0x0f, 0x80 + cc], op);
  }
  if (mn === 'ret') {
    if (ops.length === 0) return { bytes: [0xc3], relocs: [], patches: [] };
    need(1);
    const ev = evalOpExpr(ops[0].ast, ctx);
    const f = immFieldBytes(ev, 2, ctx, 'abs16');
    return { bytes: [0xc2].concat(Array.from(f.bytes)), relocs: f.relocKind ? [{ at: 1, kind: f.relocKind, symName: f.symName, addend: f.addend }] : [], patches: [] };
  }
  if (mn === 'int') {
    need(1); const ev = evalOpExpr(ops[0].ast, ctx);
    const f = immFieldBytes(ev, 1, ctx, 'abs8');
    return { bytes: [0xcd].concat(Array.from(f.bytes)), relocs: f.relocKind ? [{ at: 1, kind: f.relocKind, symName: f.symName, addend: f.addend }] : [], patches: [] };
  }
  if (mn === 'enter') {
    need(2);
    const a = evalOpExpr(ops[0].ast, ctx), b = evalOpExpr(ops[1].ast, ctx);
    const fa = immFieldBytes(a, 2, ctx, 'abs16'), fb = immFieldBytes(b, 1, ctx, 'abs8');
    const bytes = [0xc8].concat(Array.from(fa.bytes)).concat(Array.from(fb.bytes));
    const relocs = [];
    if (fa.relocKind) relocs.push({ at: 1, kind: fa.relocKind, symName: fa.symName, addend: fa.addend });
    if (fb.relocKind) relocs.push({ at: 3, kind: fb.relocKind, symName: fb.symName, addend: fb.addend });
    return { bytes, relocs, patches: [] };
  }
  /* movzx / movsx / movsxd */
  if (mn === 'movzx' || mn === 'movsx') {
    need(2); const [d, s] = ops;
    if (d.type !== 'reg' || d.reg.size < 2) throwAsm(mn + ' destination must be a 32/64-bit register');
    const srcSize = s.type === 'reg' ? s.reg.size : (s.qual || 0);
    if (srcSize !== 1 && srcSize !== 2) throwAsm(mn + ' source must be 8/16-bit (add byte/word qualifier for memory)');
    const opc = mn === 'movzx' ? (srcSize === 1 ? 0xb6 : 0xb7) : (srcSize === 1 ? 0xbe : 0xbf);
    return finishWithRM([0x0f, opc], { reg: d.reg }, s, ctx, d.reg.size === 8);
  }
  if (mn === 'movsxd') {
    need(2); const [d, s] = ops;
    if (bits !== 64 || d.type !== 'reg' || d.reg.size !== 8) throwAsm('movsxd needs a 64-bit destination register');
    return finishWithRM([0x63], { reg: d.reg }, s, ctx, true);
  }
  /* setcc / cmovcc */
  if (mn.slice(0, 3) === 'set' && (mn.slice(3) in CC)) {
    need(1); const o = ops[0];
    if (o.type === 'mem' && o.qual && o.qual !== 1) throwAsm('setcc memory operand must be byte');
    if (o.type === 'reg' && o.reg.size !== 1) throwAsm('setcc destination must be an 8-bit register');
    return finishWithRM([0x0f, 0x90 + CC[mn.slice(3)]], { digit: 0 }, o, ctx, false);
  }
  if (mn.slice(0, 4) === 'cmov' && (mn.slice(4) in CC)) {
    need(2); const [d, s] = ops;
    if (d.type !== 'reg') throwAsm('cmov destination must be a register');
    return finishWithRM([0x0f, 0x40 + CC[mn.slice(4)]], { reg: d.reg }, s, ctx, d.reg.size === 8);
  }
  /* bsf/bsr/popcnt, bt family */
  if (mn === 'bsf' || mn === 'bsr' || mn === 'popcnt') {
    need(2); const [d, s] = ops;
    if (d.type !== 'reg') throwAsm(mn + ' destination must be a register');
    const opc = mn === 'bsf' ? 0xbc : mn === 'bsr' ? 0xbd : 0xb8;
    const pre = mn === 'popcnt' ? [0xf3] : [];
    return finishWithRM([0x0f, opc], { reg: d.reg }, s, ctx, d.reg.size === 8, pre);
  }
  if (['bt', 'bts', 'btr', 'btc'].indexOf(mn) >= 0) {
    need(2); const [d, s] = ops;
    const dig = { bt: 4, bts: 5, btr: 6, btc: 7 }[mn];
    if (s.type === 'imm') {
      const size = opSizeOf(d, null); if (!size) throwAsm('operand size required');
      const r = finishWithRM([0x0f, 0xba], { digit: dig }, d, ctx, size === 8, size === 2 ? [0x66] : []);
      const ev = evalOpExpr(s.ast, ctx); const f = immFieldBytes(ev, 1, ctx, 'abs8');
      r.bytes = r.bytes.concat(Array.from(f.bytes));
      if (f.relocKind) r.relocs.push({ at: r.bytes.length - 1, kind: f.relocKind, symName: f.symName, addend: f.addend });
      return r;
    }
    const opc = { bt: 0xa3, bts: 0xab, btr: 0xb3, btc: 0xbb }[mn];
    const size = opSizeOf(d, s);
    if (s.type === 'reg') return finishWithRM([0x0f, opc], { reg: s.reg }, d, ctx, size === 8);
    throwAsm('bad bt operands');
  }
  if (mn === 'bswap') {
    need(1); const o = ops[0];
    if (o.type !== 'reg' || o.reg.size < 2) throwAsm('bswap needs a 16/32/64-bit register');
    const rex = rexByteFor(o.reg.size === 8, 0, 0, o.reg.code >> 3, regNeedsRex(o.reg), bits);
    const pre = (o.reg.size === 2 ? [0x66] : []).concat(rex ? [rex] : []);
    return { bytes: pre.concat([0x0f, 0xc8 + (o.reg.code & 7)]), relocs: [], patches: [] };
  }
  /* string ops (with optional rep prefix combined into mnemonic by caller) */
  const STROPS = { movsb: [0xa4], movsw: [0x66, 0xa5], movsd: [0xa5], movsq: [0x48, 0xa5],
    cmpsb: [0xa6], cmpsw: [0x66, 0xa7], cmpsd: [0xa7], cmpsq: [0x48, 0xa7],
    stosb: [0xaa], stosw: [0x66, 0xab], stosd: [0xab], stosq: [0x48, 0xab],
    lodsb: [0xac], lodsw: [0x66, 0xad], lodsd: [0xad], lodsq: [0x48, 0xad],
    scasb: [0xae], scasw: [0x66, 0xaf], scasd: [0xaf], scasq: [0x48, 0xaf] };
  let prefix = 0, baseMn = mn;
  if (mn.indexOf(' ') > 0) { const sp = mn.split(' '); prefix = sp[0] === 'repne' ? 0xf2 : 0xf3; baseMn = sp[1]; }
  if (baseMn in STROPS) {
    noOps();
    if (baseMn.slice(-1) === 'q' && bits !== 64) throwAsm(baseMn + ' needs 64-bit mode');
    return { bytes: (prefix ? [prefix] : []).concat(STROPS[baseMn]), relocs: [], patches: [] };
  }
  if (prefix) throwAsm('rep prefix only works with string instructions (movsb, stosb, ...)');
  /* zero-operand misc */
  const MISC = { nop: [0x90], leave: [0xc9], syscall: [0x0f, 0x05], sysenter: [0x0f, 0x34], int3: [0xcc],
    hlt: [0xf4], clc: [0xf8], stc: [0xf9], cmc: [0xf5], cld: [0xfc], std: [0xfd], cli: [0xfa], sti: [0xfb],
    pushf: [0x9c], popf: [0x9d], lahf: [0x9f], sahf: [0x9e], cpuid: [0x0f, 0xa2], rdtsc: [0x0f, 0x31],
    wait: [0x9b], xlat: [0xd7], cbw: [0x66, 0x98], cwde: [0x98], cdqe: [0x48, 0x98],
    cwd: [0x66, 0x99], cdq: [0x99], cqto: [0x48, 0x99] };
  if (mn in MISC) {
    noOps();
    if ((mn === 'cdqe' || mn === 'cqto') && bits !== 64) throwAsm(mn + ' needs 64-bit mode');
    return { bytes: MISC[mn].slice(), relocs: [], patches: [] };
  }
  if ((mn === 'aaa' || mn === 'aas' || mn === 'daa' || mn === 'das' || mn === 'pusha' || mn === 'popa') && bits === 32) {
    noOps();
    return { bytes: [{ aaa: 0x37, aas: 0x3f, daa: 0x27, das: 0x2e, pusha: 0x60, popa: 0x61 }[mn]], relocs: [], patches: [] };
  }
  throwAsm('unsupported instruction "' + mn + '"');
}

/* ---------------- assembler ---------------- */
function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') { q = c; continue; }
    if (c === ';') return line.slice(0, i);
  }
  return line;
}
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function firstWord(s) { const m = /^([A-Za-z_.$][\w.$]*)/.exec(s.trim()); return m ? m[1].toLowerCase() : ''; }
const ASM_FOLLOWERS = new Set();
(function () {
  ('mov movabs lea push pop xchg add adc sub sbb cmp and or xor test inc dec shl shr sar sal rol ror rcl rcr mul imul div idiv neg not jmp call ret syscall sysenter int int3 enter leave nop hlt cli sti cld std clc stc cmc pushf popf lahf sahf cpuid rdtsc wait xlat cbw cwde cdqe cwd cdq cqto movzx movsx movsxd bsf bsr popcnt bt bts btr btc bswap loop loope loopne jrcxz jecxz rep repe repne lock aaa aas daa das pusha popa section segment global extern db dw dd dq resb resw resd resq equ org bits align alignb times default movsb movsw movsd movsq cmpsb cmpsw cmpsd cmpsq stosb stosw stosd stosq lodsb lodsw lodsd lodsq scasb scasw scasd scasq').split(' ').forEach(w => ASM_FOLLOWERS.add(w));
  ['o','no','b','c','nae','ae','nb','nc','e','z','ne','nz','be','na','a','nbe','s','ns','p','pe','np','po','l','nge','ge','nl','le','ng','g','nle'].forEach(cc => { ASM_FOLLOWERS.add('j' + cc); ASM_FOLLOWERS.add('set' + cc); ASM_FOLLOWERS.add('cmov' + cc); });
})();
function parseLine(text) {
  let m = /^([A-Za-z_.$][A-Za-z0-9_.$]*)\s*:\s*(.*)$/.exec(text);
  if (m) return { label: m[1], rest: m[2] };
  m = /^([A-Za-z_.$][A-Za-z0-9_.$]*)\s+(.*)$/.exec(text);
  if (m) {
    const first = m[1];
    // NASM allows omitting the colon: "msg db ..." and "myloop dec ecx"
    if (!ASM_FOLLOWERS.has(first.toLowerCase()) && !regInfo(first, 64) && ASM_FOLLOWERS.has(firstWord(m[2])))
      return { label: first, rest: m[2] };
    return { label: null, rest: text };
  }
  // lone identifier on a line: NASM treats it as a label (with a warning)
  m = /^([A-Za-z_.$][A-Za-z0-9_.$]*)$/.exec(text);
  if (m && !ASM_FOLLOWERS.has(m[1].toLowerCase()) && !regInfo(m[1], 64)) return { label: m[1], rest: '' };
  return { label: null, rest: text };
}
function scopeAst(ast, scope) {
  if (!ast) return ast;
  if (ast.t === 'id' && ast.name[0] === '.') ast.name = scope + ast.name;
  if (ast.t === 'op') { scopeAst(ast.l, scope); scopeAst(ast.r, scope); }
  if (ast.t === 'neg') scopeAst(ast.x, scope);
  return ast;
}
/* Freeze $ in an equ body to the section/offset where the equ is defined. */
function freezeDollar(ast, section, offset) {
  if (!ast) return ast;
  if (ast.t === 'dol') return { t: 'dolsec', section, offset };
  if (ast.t === 'op') { ast.l = freezeDollar(ast.l, section, offset); ast.r = freezeDollar(ast.r, section, offset); }
  if (ast.t === 'neg') ast.x = freezeDollar(ast.x, section, offset);
  return ast;
}

function assemble(source, format) {
  const errors0 = [];
  const rawLines = source.split(/\r?\n/);
  const lines = [];
  const defines = new Map();
  rawLines.forEach((raw, idx) => {
    let line = stripComment(raw).trim();
    const dm = /^%define\s+([A-Za-z_.$][\w.$]*)\s+(.+)$/i.exec(line);
    if (dm) { defines.set(dm[1], '(' + dm[2].trim() + ')'); return; }
    if (/^%/.test(line)) { errors0.push('line ' + (idx + 1) + ': unsupported preprocessor directive (only %define is supported)'); return; }
    for (let r = 0; r < 2; r++) for (const [k, v] of defines) line = line.replace(new RegExp('\\b' + escapeRe(k) + '\\b', 'g'), v);
    lines.push({ no: idx + 1, text: line });
  });
  if (errors0.length) return { ok: false, errors: errors0 };

  const state = {
    labels: new Map(), equs: new Map(), globals: new Set(), externs: new Set(),
    binBases: { text: 0, data: 0, bss: 0 },
  };
  function makeResolver(scope) {
    return (name) => {
      const full = name[0] === '.' ? (scope || '') + name : name;
      if (state.labels.has(full)) { const L = state.labels.get(full); return { kind: 'label', section: L.section, offset: L.offset, fullName: full }; }
      if (state.equs.has(full)) return { kind: 'equ', ast: state.equs.get(full) };
      if (state.externs.has(full)) return { kind: 'extern', fullName: full };
      return null;
    };
  }
  function parseDataItems(str) {
    const parts = splitOperands(str);
    if (!parts.length) throwAsm('no data items');
    return parts.map(p => {
      p = p.trim();
      const qc = p[0];
      if (qc === '"' || qc === "'" || qc === '`') {
        let i = 1, inner = '';
        while (i < p.length && p[i] !== qc) { if (p[i] === '\\' && i + 1 < p.length) { inner += p[i] + p[i + 1]; i += 2; } else inner += p[i++]; }
        if (i >= p.length) throwAsm('unterminated string');
        if (p.slice(i + 1).trim() !== '') throwAsm('trailing characters after string');
        return { strBytes: decodeEscapes(inner) };
      }
      return { ast: parseExpr(p, errCb) };
    });
  }

  function walk(emit) {
    const errors = [];
    const newLabels = new Map();
    const secOffsets = { text: 0, data: 0, bss: 0 };
    const secBytes = { text: [], data: [], bss: [] };
    const relocs = { text: [], data: [], bss: [] };
    const binOrder = ['text'];
    let curSection = 'text';
    let bits = format === 'elf32' ? 32 : 64;
    let orgNow = 0;
    let scope = '';
    function makeCtx() {
      return {
        bits, format, section: curSection, secOffset: secOffsets[curSection],
        dollar: { section: curSection, offset: secOffsets[curSection] },
        resolve: makeResolver(scope),
        symAbs: (sym) => {
          const L = state.labels.get(sym.name);
          if (!L) return null;
          return orgNow + (state.binBases[L.section] || 0) + L.offset;
        },
        instrAbs: format === 'bin' ? orgNow + (state.binBases[curSection] || 0) + secOffsets[curSection] : null,
        labelInfo: (name) => {
          if (state.labels.has(name)) { const L = state.labels.get(name); return { section: L.section, offset: L.offset, fullName: name }; }
          const full = name[0] === '.' ? scope + name : name;
          if (state.labels.has(full)) { const L = state.labels.get(full); return { section: L.section, offset: L.offset, fullName: full }; }
          return null;
        },
      };
    }
    function emitBytes(bytes) {
      const arr = secBytes[curSection];
      while (arr.length < secOffsets[curSection]) arr.push(0);
      for (const b of bytes) arr.push(b);
      secOffsets[curSection] += bytes.length;
    }
    function advance(n) {
      if (n <= 0) return;
      if (emit && curSection !== 'bss') emitBytes(new Array(n).fill(0));
      else secOffsets[curSection] += n;
    }
    function dataEmit(unit, itemsStr, repeat) {
      const items = parseDataItems(itemsStr);
      for (let r = 0; r < repeat; r++) {
        for (const item of items) {
          if (item.strBytes) {
            if (unit === 1) { emit ? emitBytes(item.strBytes) : (secOffsets[curSection] += item.strBytes.length); }
            else {
              if (item.strBytes.length > unit) throwAsm('string too long for this data size');
              let v = 0; for (const b of item.strBytes) v = (v << 8) | b;
              emit ? emitBytes(Array.from(immLE(v, unit))) : (secOffsets[curSection] += unit);
            }
          } else {
            const ev = evalOpExpr(item.ast, makeCtx());
            if (ev.sym && ev.sym.name) {
              if (unit < 4) throwAsm('relocation against "' + ev.sym.name + '" needs dd/dq (not db/dw)');
              if (emit) relocs[curSection].push({ offset: secOffsets[curSection], kind: unit === 8 ? 'abs64' : 'abs32', symName: ev.sym.name, addend: ev.sym.addend || 0 });
              emit ? emitBytes(new Array(unit).fill(0)) : (secOffsets[curSection] += unit);
            } else {
              if (ev.value === null) throwAsm('cannot resolve data value');
              emit ? emitBytes(Array.from(immLE(ev.value, unit))) : (secOffsets[curSection] += unit);
            }
          }
        }
      }
    }
    function countEval(exprStr) {
      const ast = parseExpr(exprStr, errCb);
      const ev = evalOpExpr(ast, makeCtx());
      if (ev.sym || ev.value === null) throwAsm('count must be a plain number');
      return ev.value;
    }

    for (const { no, text } of lines) {
      if (!text) continue;
      try {
        const { label, rest } = parseLine(text);
        const scopeBefore = scope;
        if (label) {
          if (firstWord(rest) === 'equ') {
            const exprStr = rest.replace(/^\S+\s*/, '');
            const ast = freezeDollar(scopeAst(parseExpr(exprStr, errCb), scopeBefore), curSection, secOffsets[curSection]);
            const full = label[0] === '.' ? scopeBefore + label : label;
            state.equs.set(full, ast);
            continue;
          }
          const full = label[0] === '.' ? scopeBefore + label : label;
          if (newLabels.has(full)) throwAsm('duplicate label "' + label + '"');
          newLabels.set(full, { section: curSection, offset: secOffsets[curSection] });
          if (label[0] !== '.') scope = label;
          if (!rest.trim()) continue;
        }
        const mn = firstWord(rest);
        const afterMn = rest.slice(rest.trimStart().indexOf(mn) + mn.length).trim();
        if (!mn) continue;
        if (mn === 'default') {
          if (!/^rel\b/i.test(afterMn)) throwAsm('only "default rel" is supported');
          continue;
        }
        if (mn === 'section' || mn === 'segment') {
          const a = afterMn.toLowerCase();
          curSection = a.indexOf('bss') >= 0 ? 'bss' : (a.indexOf('data') >= 0 || a.indexOf('rodata') >= 0) ? 'data' : 'text';
          if (binOrder.indexOf(curSection) < 0) binOrder.push(curSection);
          continue;
        }
        if (mn === 'global') { splitOperands(afterMn).forEach(n => state.globals.add(n.trim())); continue; }
        if (mn === 'extern') { splitOperands(afterMn).forEach(n => state.externs.add(n.trim())); continue; }
        if (mn === 'org') {
          if (format !== 'bin') throwAsm('org is only valid with -f bin');
          orgNow = countEval(afterMn); continue;
        }
        if (mn === 'bits') {
          const v = parseInt(afterMn, 10);
          if (v === 32 || v === 64) bits = v; else throwAsm('bits 16 is not supported (use 32 or 64)');
          continue;
        }
        if (mn === 'align' || mn === 'alignb') {
          const n = countEval(afterMn);
          if (!n || n <= 0) throwAsm('align needs a positive number');
          const addr = format === 'bin' ? orgNow + (state.binBases[curSection] || 0) + secOffsets[curSection] : secOffsets[curSection];
          advance((n - (addr % n)) % n);
          continue;
        }
        if (mn === 'times') {
          const tm = /^times\s+(.+?)\s+(db|dw|dd|dq|resb|resw|resd|resq)\b\s*(.*)$/i.exec(rest.trim());
          if (!tm) throwAsm('bad times syntax (expected: times N db 0)');
          const cnt = countEval(tm[1]);
          const dir = tm[2].toLowerCase();
          if (dir[0] === 'r') advance(cnt * ({ resb: 1, resw: 2, resd: 4, resq: 8 }[dir]));
          else dataEmit({ db: 1, dw: 2, dd: 4, dq: 8 }[dir], tm[3], cnt);
          continue;
        }
        if (mn === 'db' || mn === 'dw' || mn === 'dd' || mn === 'dq') { dataEmit({ db: 1, dw: 2, dd: 4, dq: 8 }[mn], afterMn, 1); continue; }
        if (mn === 'resb' || mn === 'resw' || mn === 'resd' || mn === 'resq') { advance(countEval(afterMn) * ({ resb: 1, resw: 2, resd: 4, resq: 8 }[mn])); continue; }
        if (mn === 'equ') throwAsm('equ needs a name before it, e.g. len equ $ - msg');
        let mnFull = mn, opsStr = afterMn;
        if (mn === 'rep' || mn === 'repe' || mn === 'repne') {
          const w2 = firstWord(afterMn);
          mnFull = mn + ' ' + w2;
          opsStr = afterMn.slice(afterMn.indexOf(w2) + w2.length).trim();
        }
        const ctx = makeCtx();
        const res = encodeInstr(mnFull, opsStr, ctx);
        if (!emit) { secOffsets[curSection] += res.bytes.length; continue; }
        if (format === 'bin' && res.relocs && res.relocs.length) {
          const bad = res.relocs.find(r => r.symName);
          throwAsm('undefined symbol "' + (bad ? bad.symName : '?') + '"');
        }
        const base = secOffsets[curSection];
        const bytes = res.bytes.slice();
        for (const p of (res.patches || [])) {
          if (ctx.instrAbs === null) throwAsm('internal: rip-relative patch in elf mode');
          const rel = p.target - (ctx.instrAbs + bytes.length);
          const le = immLE(rel, 4);
          for (let i = 0; i < 4; i++) bytes[p.at + i] = le[i];
        }
        for (const r of (res.relocs || [])) relocs[curSection].push({ offset: base + r.at, kind: r.kind, symName: r.symName, addend: r.addend || 0 });
        emitBytes(bytes);
      } catch (e) {
        if (e && e.isAsm) errors.push('line ' + no + ': ' + e.message);
        else errors.push('line ' + no + ': ' + (e && e.message ? e.message : String(e)));
      }
    }
    return { labels: newLabels, secOffsets, secBytes, relocs, binOrder, errors };
  }

  function snapshot(labels) {
    return Array.from(labels.entries()).sort((a, b) => a[0] < b[0] ? -1 : 1).map(([k, v]) => k + '@' + v.section + ':' + v.offset).join(';');
  }
  function computeBinBases(w) {
    const bases = { text: 0, data: 0, bss: 0 }; let acc = 0;
    for (const s of w.binOrder) { bases[s] = acc; acc += w.secOffsets[s] || 0; }
    return bases;
  }
  let emitWalk = null, prevSnap = null;
  for (let iter = 0; iter < 6; iter++) {
    const sizeWalk = walk(false);
    state.labels = sizeWalk.labels;
    state.binBases = computeBinBases(sizeWalk);
    emitWalk = walk(true);
    state.labels = emitWalk.labels;
    state.binBases = computeBinBases(emitWalk);
    const snap = snapshot(state.labels) + '|' + JSON.stringify(state.binBases);
    if (snap === prevSnap) break;
    prevSnap = snap;
  }
  if (emitWalk.errors.length) return { ok: false, errors: emitWalk.errors };
  const labelsList = Array.from(state.labels.entries()).map(([name, L]) => ({ name, section: L.section, offset: L.offset, global: state.globals.has(name) }));
  if (format === 'bin') {
    const total = (emitWalk.binOrder || ['text']).reduce((a, s) => a + emitWalk.secOffsets[s], 0);
    const out = new Uint8Array(total);
    for (const s of emitWalk.binOrder) {
      const b = state.binBases[s] || 0;
      out.set(emitWalk.secBytes[s], b);
    }
    return { ok: true, bytes: out, format, labels: labelsList, sectionSizes: emitWalk.secOffsets, relocCount: 0 };
  }
  const built = buildElfObject(format, emitWalk, state);
  return { ok: true, bytes: built, format, labels: labelsList, sectionSizes: emitWalk.secOffsets, relocCount: emitWalk.relocs.text.length + emitWalk.relocs.data.length + emitWalk.relocs.bss.length };
}

/* ---------------- ELF object writer ---------------- */
const RELOC_TYPES_64 = { abs64: 1, pc32: 2, abs32: 10, abs32s: 11, abs16: 12, abs8: 14 };
const RELOC_TYPES_32 = { abs32: 1, abs32s: 1, pc32: 2, abs16: 3, abs8: 5 };
function buildElfObject(format, walkRes, state) {
  const is64 = format === 'elf64';
  const typeMap = is64 ? RELOC_TYPES_64 : RELOC_TYPES_32;
  const secNames = ['text', 'data', 'bss'];
  const secTitle = { text: '.text', data: '.data', bss: '.bss' };
  // symbols
  const labels = Array.from(walkRes.labels.entries()).map(([name, L]) => ({ name, section: L.section, offset: L.offset }));
  const referenced = new Set();
  for (const s of secNames) for (const r of walkRes.relocs[s]) if (r.symName) referenced.add(r.symName);
  const hasAbs = referenced.has('');
  const labelByName = new Map(labels.map(l => [l.name, l]));
  const globals = [];
  for (const l of labels) if (state.globals.has(l.name)) globals.push(l);
  const undefNames = new Set();
  for (const n of referenced) if (n !== '' && !labelByName.has(n)) undefNames.add(n);
  for (const n of state.externs) if (!labelByName.has(n)) undefNames.add(n);
  const symbols = [{ name: '', info: 0, shndx: 0, value: 0 }]; // null
  const secSymIndex = {};
  secNames.forEach((s, i) => { secSymIndex[s] = symbols.length; symbols.push({ name: '', info: 3, shndx: i + 1, value: 0 }); });
  const localLabels = labels.filter(l => !state.globals.has(l.name));
  const symIndexByName = new Map();
  for (const l of localLabels) { symIndexByName.set(l.name, symbols.length); symbols.push({ name: l.name, info: 0, shndx: secNames.indexOf(l.section) + 1, value: l.offset }); }
  const firstGlobal = symbols.length;
  for (const l of globals) { symIndexByName.set(l.name, symbols.length); symbols.push({ name: l.name, info: 0x10, shndx: secNames.indexOf(l.section) + 1, value: l.offset }); }
  for (const n of Array.from(undefNames).sort()) { symIndexByName.set(n, symbols.length); symbols.push({ name: n, info: 0x10, shndx: 0, value: 0 }); }
  if (hasAbs) { symIndexByName.set('', symbols.length); symbols.push({ name: '', info: 0x10, shndx: 0xfff1, value: 0 }); }

  // section list
  const secs = [];
  secs.push({ name: '', type: 0, flags: 0, data: new Uint8Array(0), align: 0, entsize: 0, link: 0, info: 0 });
  const secIdx = {};
  for (const s of secNames) {
    secIdx[s] = secs.length;
    const isBss = s === 'bss';
    secs.push({
      name: secTitle[s], type: isBss ? 8 : 1, flags: s === 'text' ? 0x6 : 0x3,
      data: isBss ? new Uint8Array(0) : Uint8Array.from(walkRes.secBytes[s]),
      size: walkRes.secOffsets[s], align: s === 'text' ? 16 : 8, entsize: 0, link: 0, info: 0,
    });
  }
  const symtabIdx = secs.length;
  secs.push({ name: '.symtab', type: 2, flags: 0, data: null, align: is64 ? 8 : 4, entsize: is64 ? 24 : 16, link: 0, info: firstGlobal });
  secs.push({ name: '.strtab', type: 3, flags: 0, data: null, align: 1, entsize: 0, link: 0, info: 0 });
  secs.push({ name: '.shstrtab', type: 3, flags: 0, data: null, align: 1, entsize: 0, link: 0, info: 0 });
  for (const s of secNames) {
    if (!walkRes.relocs[s].length) continue;
    secs.push({ name: (is64 ? '.rela' : '.rel') + secTitle[s], type: is64 ? 4 : 9, flags: 0, data: null, align: is64 ? 8 : 4, entsize: is64 ? 24 : 8, link: symtabIdx, info: secIdx[s], relocSec: s });
  }
  // strtab
  const strtab = { bytes: [0], map: new Map([['', 0]]) };
  function strAdd(t, s) { if (t.map.has(s)) return t.map.get(s); const at = t.bytes.length; for (const b of u8(s)) t.bytes.push(b); t.bytes.push(0); t.map.set(s, at); return at; }
  for (const sym of symbols) sym.strOff = strAdd(strtab, sym.name);
  // symtab bytes
  const symBytes = new Uint8Array(symbols.length * (is64 ? 24 : 16));
  { const dv = new DataView(symBytes.buffer);
    symbols.forEach((sym, i) => {
      if (is64) { dv.setUint32(i * 24, sym.strOff, true); dv.setUint8(i * 24 + 4, sym.info); dv.setUint16(i * 24 + 6, sym.shndx, true); dv.setBigUint64(i * 24 + 8, BigInt(sym.value), true); }
      else { dv.setUint32(i * 16, sym.strOff, true); dv.setUint32(i * 16 + 4, sym.value, true); dv.setUint32(i * 16 + 8, sym.size || 0, true); dv.setUint8(i * 16 + 12, sym.info); dv.setUint16(i * 16 + 14, sym.shndx, true); }
    });
  }
  secs[symtabIdx].data = symBytes;
  secs[symtabIdx].link = symtabIdx + 1;
  secs[symtabIdx + 1].data = Uint8Array.from(strtab.bytes);
  // reloc sections data
  for (const sec of secs) {
    if (!sec.relocSec) continue;
    const list = walkRes.relocs[sec.relocSec];
    const ent = is64 ? 24 : 8;
    const bytes = new Uint8Array(list.length * ent);
    const dv = new DataView(bytes.buffer);
    list.forEach((r, i) => {
      const t = typeMap[r.kind];
      if (t === undefined) throw new Error('relocation type "' + r.kind + '" not supported in ' + format);
      const si = symIndexByName.get(r.symName);
      if (si === undefined) throw new Error('internal: relocation symbol missing: ' + r.symName);
      if (is64) { dv.setBigUint64(i * 24, BigInt(r.offset), true); dv.setBigUint64(i * 24 + 8, (BigInt(si) << 32n) | BigInt(t), true); dv.setBigUint64(i * 24 + 16, BigInt.asUintN(64, BigInt(r.addend || 0)), true); }
      else { dv.setUint32(i * 8, r.offset, true); dv.setUint32(i * 8 + 4, ((si << 8) | t) >>> 0, true); bytes[i * 8 + 0] = bytes[i * 8 + 0]; // REL: addend lives in the field itself
        const fieldOff = r.offset; const tgt = secs[secIdx[sec.relocSec]];
        if (r.kind === 'pc32') { const cur = (tgt.data[fieldOff] | tgt.data[fieldOff + 1] << 8 | tgt.data[fieldOff + 2] << 16 | tgt.data[fieldOff + 3] << 24); const v = (cur + (r.addend || 0)) >>> 0; tgt.data[fieldOff] = v & 255; tgt.data[fieldOff + 1] = (v >> 8) & 255; tgt.data[fieldOff + 2] = (v >> 16) & 255; tgt.data[fieldOff + 3] = (v >> 24) & 255; }
        else if (r.kind === 'abs32' || r.kind === 'abs32s') { const cur = (tgt.data[fieldOff] | tgt.data[fieldOff + 1] << 8 | tgt.data[fieldOff + 2] << 16 | tgt.data[fieldOff + 3] << 24); const v = (cur + (r.addend || 0)) >>> 0; tgt.data[fieldOff] = v & 255; tgt.data[fieldOff + 1] = (v >> 8) & 255; tgt.data[fieldOff + 2] = (v >> 16) & 255; tgt.data[fieldOff + 3] = (v >> 24) & 255; }
      }
    });
    sec.data = bytes;
  }
  // shstrtab
  const shstr = { bytes: [0], map: new Map([['', 0]]) };
  for (const sec of secs) sec.nameOff = strAdd(shstr, sec.name);
  secs[symtabIdx + 2].data = Uint8Array.from(shstr.bytes);
  // layout
  const ehsize = is64 ? 64 : 52;
  let off = ehsize;
  function alignUp(v, a) { return a <= 1 ? v : Math.ceil(v / a) * a; }
  for (const sec of secs) {
    if (sec.type === 0) { sec.offset = 0; continue; }
    off = alignUp(off, sec.align || 1);
    sec.offset = off;
    sec.size = sec.type === 8 ? sec.size : sec.data.length;
    if (sec.type !== 8) off += sec.data.length;
  }
  const shoff = alignUp(off, is64 ? 8 : 4);
  const total = shoff + secs.length * (is64 ? 64 : 40);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out[0] = 0x7f; out[1] = 0x45; out[2] = 0x4c; out[3] = 0x46; out[4] = is64 ? 2 : 1; out[5] = 1; out[6] = 1;
  dv.setUint16(16, 1, true); dv.setUint16(18, is64 ? 62 : 3, true); dv.setUint32(20, 1, true);
  if (is64) { dv.setBigUint64(40, BigInt(shoff), true); dv.setUint16(52, 64, true); dv.setUint16(58, 64, true); dv.setUint16(60, secs.length, true); dv.setUint16(62, symtabIdx + 2, true); }
  else { dv.setUint32(32, shoff, true); dv.setUint16(40, 52, true); dv.setUint16(46, 40, true); dv.setUint16(48, secs.length, true); dv.setUint16(50, symtabIdx + 2, true); }
  for (const sec of secs) {
    if (sec.type !== 0 && sec.type !== 8) out.set(sec.data, sec.offset);
  }
  secs.forEach((sec, i) => {
    const at = shoff + i * (is64 ? 64 : 40);
    if (is64) {
      dv.setUint32(at, sec.nameOff, true); dv.setUint32(at + 4, sec.type, true); dv.setBigUint64(at + 8, BigInt(sec.flags), true);
      dv.setBigUint64(at + 24, BigInt(sec.offset), true); dv.setBigUint64(at + 32, BigInt(sec.size || 0), true);
      dv.setUint32(at + 40, sec.link || 0, true); dv.setUint32(at + 44, sec.info || 0, true);
      dv.setBigUint64(at + 48, BigInt(sec.align || 0), true); dv.setBigUint64(at + 56, BigInt(sec.entsize || 0), true);
    } else {
      dv.setUint32(at, sec.nameOff, true); dv.setUint32(at + 4, sec.type, true); dv.setUint32(at + 8, sec.flags, true);
      dv.setUint32(at + 16, sec.offset, true); dv.setUint32(at + 20, sec.size || 0, true);
      dv.setUint32(at + 24, sec.link || 0, true); dv.setUint32(at + 28, sec.info || 0, true);
      dv.setUint32(at + 32, sec.align || 0, true); dv.setUint32(at + 36, sec.entsize || 0, true);
    }
  });
  return out;
}

/* ---------------- ELF linker ---------------- */
function parseElfObject(name, bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16 || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46)
    throw new Error(name + ': not an ELF object file');
  const is64 = bytes[4] === 2;
  if (!is64 && bytes[4] !== 1) throw new Error(name + ': unknown ELF class');
  const machine = dv.getUint16(18, true);
  const type = dv.getUint16(16, true);
  if (type !== 1) throw new Error(name + ': not a relocatable object (link .o files, not executables)');
  const shoff = is64 ? Number(dv.getBigUint64(40, true)) : dv.getUint32(32, true);
  const shentsize = dv.getUint16(is64 ? 58 : 46, true);
  const shnum = dv.getUint16(is64 ? 60 : 48, true);
  const shstrndx = dv.getUint16(is64 ? 62 : 50, true);
  const secs = [];
  for (let i = 0; i < shnum; i++) {
    const at = shoff + i * shentsize;
    if (is64) secs.push({ nameOff: dv.getUint32(at, true), type: dv.getUint32(at + 4, true), flags: Number(dv.getBigUint64(at + 8, true)), offset: Number(dv.getBigUint64(at + 24, true)), size: Number(dv.getBigUint64(at + 32, true)), link: dv.getUint32(at + 40, true), info: dv.getUint32(at + 44, true), align: Number(dv.getBigUint64(at + 48, true)), entsize: Number(dv.getBigUint64(at + 56, true)) });
    else secs.push({ nameOff: dv.getUint32(at, true), type: dv.getUint32(at + 4, true), flags: dv.getUint32(at + 8, true), offset: dv.getUint32(at + 16, true), size: dv.getUint32(at + 20, true), link: dv.getUint32(at + 24, true), info: dv.getUint32(at + 28, true), align: dv.getUint32(at + 32, true), entsize: dv.getUint32(at + 36, true) });
  }
  function getStr(tabSec, off) {
    if (off === 0) return '';
    const start = tabSec.offset + off; let end = start;
    while (end < tabSec.offset + tabSec.size && bytes[end] !== 0) end++;
    return fromU8(bytes.slice(start, end));
  }
  const shstrSec = secs[shstrndx];
  for (const s of secs) s.name = shstrSec ? getStr(shstrSec, s.nameOff) : '';
  // symbols
  let symbols = [];
  const symSec = secs.find(s => s.type === 2);
  if (symSec) {
    const strSec = secs[symSec.link];
    const ent = is64 ? 24 : 16;
    const count = Math.floor(symSec.size / ent);
    for (let i = 0; i < count; i++) {
      const at = symSec.offset + i * ent;
      if (is64) { const nameOff = dv.getUint32(at, true); symbols.push({ name: getStr(strSec, nameOff), info: bytes[symSec.offset + i * ent + 4], shndx: dv.getUint16(at + 6, true), value: Number(dv.getBigUint64(at + 8, true)) }); }
      else { const nameOff = dv.getUint32(at, true); symbols.push({ name: getStr(strSec, nameOff), info: bytes[symSec.offset + i * ent + 12], shndx: dv.getUint16(at + 14, true), value: dv.getUint32(at + 4, true) }); }
    }
  }
  const relocs = [];
  for (const s of secs) {
    if (s.type !== 4 && s.type !== 9) continue;
    const ent = s.type === 4 ? (is64 ? 24 : 12) : (is64 ? 16 : 8);
    const count = Math.floor(s.size / ent);
    for (let i = 0; i < count; i++) {
      const at = s.offset + i * ent;
      if (s.type === 4) {
        if (is64) { const info = dv.getBigUint64(at + 8, true); relocs.push({ targetSec: s.info, offset: Number(dv.getBigUint64(at, true)), sym: Number(info >> 32n), type: Number(info & 0xffffffffn), addend: Number(dv.getBigInt64(at + 16, true)) }); }
        else relocs.push({ targetSec: s.info, offset: dv.getUint32(at, true), sym: dv.getUint32(at + 4, true) >> 8, type: dv.getUint32(at + 4, true) & 0xff, addend: 0 });
      } else {
        if (is64) { const info = dv.getBigUint64(at + 8, true); relocs.push({ targetSec: s.info, offset: Number(dv.getBigUint64(at, true)), sym: Number(info >> 32n), type: Number(info & 0xffffffffn), addend: 0 }); }
        else relocs.push({ targetSec: s.info, offset: dv.getUint32(at, true), sym: dv.getUint32(at + 4, true) >> 8, type: dv.getUint32(at + 4, true) & 0xff, addend: 0 });
      }
    }
  }
  return { name, bytes, is64, machine, secs, symbols, relocs };
}

function linkElf(objects, opts) {
  opts = opts || {};
  const errors = [], warnings = [];
  let parsed;
  try { parsed = objects.map(o => parseElfObject(o.name, o.bytes)); }
  catch (e) { return { ok: false, errors: [e.message], warnings }; }
  if (!parsed.length) return { ok: false, errors: ['no input objects'], warnings };
  const is64 = parsed[0].is64;
  for (const p of parsed) {
    if (p.is64 !== is64) { errors.push('cannot mix 32-bit and 64-bit objects'); }
    if (is64 && p.machine !== 62) errors.push(p.name + ': wrong machine type (expected x86-64)');
    if (!is64 && p.machine !== 3) errors.push(p.name + ': wrong machine type (expected i386)');
  }
  if (errors.length) return { ok: false, errors, warnings };
  const base = is64 ? 0x400000 : 0x8048000;
  const alignUp = (v, a) => a <= 1 ? v : Math.ceil(v / a) * a;
  // placement per object section
  let cursor = base + 0x1000;
  const placement = new Map(); // parsed -> Map(secIdx -> vaddr)
  function placeGroup(pred) {
    for (const p of parsed) {
      const m = placement.get(p) || new Map(); placement.set(p, m);
      p.secs.forEach((s, i) => {
        if (i === 0 || !pred(s)) return;
        cursor = alignUp(cursor, Math.min(s.align || 1, 0x1000));
        m.set(i, cursor);
        cursor += s.size;
      });
    }
  }
  placeGroup(s => s.name === '.text' || (s.flags & 0x4) !== 0 && s.type === 1 && s.name !== '.data');
  const textEnd = cursor;
  placeGroup(s => s.name === '.data' || s.name === '.rodata' || (s.type === 1 && (s.flags & 0x4) === 0 && s.name !== '.text'));
  const dataEnd = cursor;
  placeGroup(s => s.type === 8);
  const bssEnd = cursor;
  const filesz = dataEnd - base;
  const memsz = bssEnd - base;
  const out = new Uint8Array(Math.max(filesz, is64 ? 64 + 56 : 52 + 32));
  const odv = new DataView(out.buffer);
  // copy section contents
  for (const p of parsed) {
    const m = placement.get(p);
    p.secs.forEach((s, i) => {
      if (!m.has(i) || s.type === 8 || s.type !== 1) return;
      const vaddr = m.get(i);
      out.set(p.bytes.slice(s.offset, s.offset + s.size), vaddr - base);
    });
  }
  // global symbols
  const globals = new Map();
  for (const p of parsed) {
    p.symbols.forEach((sym) => {
      const bind = sym.info >> 4;
      if (bind === 0 || !sym.name) return;
      if (sym.shndx === 0 || sym.shndx >= 0xfff0) return;
      const m = placement.get(p);
      if (m && m.has(sym.shndx)) globals.set(sym.name, m.get(sym.shndx) + sym.value);
    });
  }
  const undefinedSyms = new Set();
  function symValue(p, idx) {
    const sym = p.symbols[idx];
    if (!sym) throw new Error(p.name + ': bad symbol index ' + idx);
    const bind = sym.info >> 4, typ = sym.info & 0xf;
    if (typ === 3) { const m = placement.get(p); return (m && m.has(sym.shndx)) ? m.get(sym.shndx) + sym.value : sym.value; } // SECTION
    if (sym.shndx === 0xfff1) return sym.value; // ABS
    if (bind !== 0) {
      if (sym.shndx !== 0) { const m = placement.get(p); if (m && m.has(sym.shndx)) return m.get(sym.shndx) + sym.value; }
      if (globals.has(sym.name)) return globals.get(sym.name);
      undefinedSyms.add(sym.name || '(null)');
      return 0;
    }
    const m = placement.get(p);
    if (m && m.has(sym.shndx)) return m.get(sym.shndx) + sym.value;
    return sym.value;
  }
  // relocations
  try {
    for (const p of parsed) {
      const m = placement.get(p);
      for (const r of p.relocs) {
        if (!m.has(r.targetSec)) continue;
        const sec = p.secs[r.targetSec];
        if (sec.type === 8) { errors.push(p.name + ': relocation in .bss is not supported'); continue; }
        const P = m.get(r.targetSec) + r.offset;
        const fileAt = P - base;
        const S = symValue(p, r.sym);
        let A = r.addend || 0;
        if (sec.type === 1 && (p.relocs.length >= 0)) {
          // REL (no addend stored): read current field as addend for pc32/absolute 32
          // Detect RELA vs REL by section type of the reloc section is lost; our writer uses RELA for 64 and REL for 32.
          if (!is64) A = odv.getInt32(fileAt, true);
        }
        const val = S + A;
        if (is64) {
          if (r.type === 1) odv.setBigUint64(fileAt, BigInt.asUintN(64, BigInt(Math.trunc(val))), true);
          else if (r.type === 2 || r.type === 4) odv.setInt32(fileAt, Math.trunc(val - P), true);
          else if (r.type === 10) odv.setUint32(fileAt, val >>> 0, true);
          else if (r.type === 11) { if (!isInt32(val)) errors.push(p.name + ': relocation truncated to fit: R_X86_64_32S'); odv.setInt32(fileAt, Math.trunc(val), true); }
          else if (r.type === 12) odv.setUint16(fileAt, val & 0xffff, true);
          else if (r.type === 14) odv.setUint8(fileAt, val & 0xff);
          else errors.push(p.name + ': unsupported relocation type ' + r.type);
        } else {
          if (r.type === 1) odv.setUint32(fileAt, val >>> 0, true);
          else if (r.type === 2) odv.setInt32(fileAt, Math.trunc(val - P), true);
          else if (r.type === 3) odv.setUint16(fileAt, val & 0xffff, true);
          else if (r.type === 5) odv.setUint8(fileAt, val & 0xff);
          else errors.push(p.name + ': unsupported relocation type ' + r.type);
        }
      }
    }
  } catch (e) { errors.push(e.message); }
  for (const n of undefinedSyms) errors.push("undefined reference to '" + n + "'");
  if (errors.length) return { ok: false, errors, warnings, undefinedSymbols: Array.from(undefinedSyms) };
  // entry
  let entry = null;
  const entryOpt = opts.entry || '_start';
  if (typeof entryOpt === 'number') entry = entryOpt;
  else if (globals.has(entryOpt)) entry = globals.get(entryOpt);
  else { entry = base + 0x1000; warnings.push("cannot find entry symbol '" + entryOpt + "'; defaulting to start of .text"); }
  // headers
  out[0] = 0x7f; out[1] = 0x45; out[2] = 0x4c; out[3] = 0x46; out[4] = is64 ? 2 : 1; out[5] = 1; out[6] = 1;
  odv.setUint16(16, 2, true); odv.setUint16(18, is64 ? 62 : 3, true); odv.setUint32(20, 1, true);
  if (is64) {
    odv.setBigUint64(24, BigInt(entry), true); odv.setBigUint64(32, 64n, true);
    odv.setUint16(52, 64, true); odv.setUint16(54, 56, true); odv.setUint16(56, 1, true);
    odv.setUint32(64, 1, true); odv.setUint32(68, 7, true); odv.setBigUint64(72, 0n, true);
    odv.setBigUint64(80, BigInt(base), true); odv.setBigUint64(88, BigInt(base), true);
    odv.setBigUint64(96, BigInt(filesz), true); odv.setBigUint64(104, BigInt(memsz), true); odv.setBigUint64(112, BigInt(0x1000), true);
  } else {
    odv.setUint32(24, entry, true); odv.setUint32(28, 52, true);
    odv.setUint16(40, 52, true); odv.setUint16(42, 32, true); odv.setUint16(44, 1, true);
    odv.setUint32(52, 1, true); odv.setUint32(56, 0, true); odv.setUint32(60, base, true); odv.setUint32(64, base, true);
    odv.setUint32(68, filesz, true); odv.setUint32(72, memsz, true); odv.setUint32(76, 7, true); odv.setUint32(80, 0x1000, true);
  }
  const labels = new Map(globals);
  for (const p of parsed) {
    const m = placement.get(p);
    p.symbols.forEach((sym) => {
      if (!sym.name || sym.shndx === 0 || sym.shndx >= 0xfff0 || labels.has(sym.name)) return;
      if (m && m.has(sym.shndx)) labels.set(sym.name, m.get(sym.shndx) + sym.value);
    });
  }
  return { ok: true, bytes: out, entry, warnings, is64, labels };
}

/* ---------------- command layer (nasm / ld / gcc / shell basics) ---------------- */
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
function replaceExt(name, ext) {
  const i = name.lastIndexOf('.');
  return (i > 0 ? name.slice(0, i) : name) + ext;
}
function execCommand(line, env) {
  const files = env.files;
  const lines = [];
  const say = (t, err) => lines.push({ t, err: !!err });
  try {
    const toks = splitCommand(line.trim());
    if (!toks.length) return { lines };
    const cmd = toks[0], args = toks.slice(1);
    if (cmd === 'nasm') {
      let fmt = null, outName = null, input = null, listFile = null, depFile = null, preinclude = null, debugFmt = null;
      const defines = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--') { if (!input && args[i + 1]) input = args[++i]; continue; }
        if (a === '-v' || a === '--version') { say('nasm: browser build (formats: elf64, elf32, bin)'); return { lines }; }
        if (a === '-h' || a === '--help') { say('usage: nasm -f <format> <input.asm> -o <output> [flags]'); say('flags: -g -F dwarf -O<n> -w+all -DNAME[=value] -i<path> -l <listfile>'); return { lines }; }
        if (a === '-f') fmt = args[++i];
        else if (a.indexOf('-f') === 0 && a.length > 2) fmt = a.slice(2);
        else if (a === '-F') debugFmt = args[++i];
        else if (a.indexOf('-F') === 0 && a.length > 2) debugFmt = a.slice(2);
        else if (a === '-o') outName = args[++i];
        else if (a.indexOf('-o') === 0 && a.length > 2) outName = a.slice(2);
        else if (a === '-l') listFile = args[++i];
        else if (a.indexOf('-l') === 0 && a.length > 2) listFile = a.slice(2);
        else if (a === '-D') defines.push(args[++i]);
        else if (a.indexOf('-D') === 0 && a.length > 2) defines.push(a.slice(2));
        else if (a === '-i') i++;
        else if (a.indexOf('-i') === 0 && a.length > 2) { /* include path: accepted */ }
        else if (a === '-p') preinclude = args[++i];
        else if (a.indexOf('-p') === 0 && a.length > 2) preinclude = a.slice(2);
        else if (a === '-MF') depFile = args[++i];
        else if (a.indexOf('-MF') === 0 && a.length > 2) depFile = a.slice(2);
        else if (a === '-MT') i++;
        else if (a.indexOf('-MT') === 0 && a.length > 2) { /* accepted */ }
        else if (a === '-M' || a === '-MM' || a === '-MD' || a === '-MMD') { /* dependency flags: accepted */ }
        else if (a === '-g' || /^-O/.test(a) || /^-w/.test(a)) { /* accepted; does not change output here */ }
        else if (a === '-s') { say('nasm: -s (read source from stdin) is not supported here; use an input file', true); return { lines }; }
        else if (a[0] === '-') { say("nasm: unknown option '" + a + "'", true); return { lines }; }
        else if (!input) input = a;
        else { say("nasm: unexpected extra input '" + a + "'", true); return { lines }; }
      }
      if (!fmt) fmt = 'bin';
      if (['elf64', 'elf32', 'bin'].indexOf(fmt) < 0) { say("nasm: unsupported format '" + fmt + "' (use elf64, elf32 or bin)", true); return { lines }; }
      if (!input) { say('nasm: no input file (usage: nasm -f elf64 main.asm -o main.o)', true); return { lines }; }
      if (!files.has(input)) { say("nasm: error: '" + input + "': No such file or directory", true); return { lines }; }
      if (!outName) outName = replaceExt(input, fmt === 'bin' ? '.bin' : '.o');
      let srcText = fromU8(files.get(input));
      if (preinclude) {
        if (!files.has(preinclude)) { say("nasm: error: '" + preinclude + "': No such file or directory", true); return { lines }; }
        srcText = fromU8(files.get(preinclude)) + '\n' + srcText;
      }
      for (const d of defines) {
        const eq = d.indexOf('=');
        const nm = eq >= 0 ? d.slice(0, eq) : d;
        const val = eq >= 0 ? d.slice(eq + 1) : '1';
        srcText = '%define ' + nm + ' ' + val + '\n' + srcText;
      }
      const res = assemble(srcText, fmt);
      if (!res.ok) { res.errors.forEach(e => say(input + ': ' + e, true)); return { lines }; }
      files.set(outName, res.bytes);
      if (listFile) {
        const lst = ['; Listing for ' + input + ' (format ' + fmt + ')', '; Output: ' + outName, ''];
        srcText.split('\n').forEach((l, li) => lst.push(String(li + 1).padStart(4) + '  ' + l));
        lst.push('', '; Symbols:');
        (res.labels || []).forEach(l => lst.push(';   ' + l.name + '  ' + l.section + '+' + l.offset + (l.global ? '  (global)' : '')));
        files.set(listFile, u8(lst.join('\n') + '\n'));
      }
      if (depFile) files.set(depFile, u8(outName + ': ' + input + '\n'));
      if (debugFmt) say('nasm: note: -F ' + debugFmt + ' accepted; debug info is not emitted by this build');
      return { lines };
    }
    if (cmd === 'ld' || cmd === 'gcc') {
      const isGcc = cmd === 'gcc';
      let outName = null, entry = '_start', m32 = false, nostdlib = false;
      const inputs = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '-o') outName = args[++i];
        else if (a.indexOf('-o') === 0 && a.length > 2 && !isGcc) outName = a.slice(2);
        else if (a.indexOf('-o') === 0 && a.length > 2) outName = a.slice(2);
        else if (a === '-e' || a === '--entry') entry = args[++i];
        else if (a.indexOf('--entry=') === 0) entry = a.slice(8);
        else if (a === '-m') { const v = args[++i]; if (v && v.indexOf('elf_i386') >= 0 || v === 'elf32') m32 = true; }
        else if (a.indexOf('-m') === 0 && a.length > 2) { const v = a.slice(2); if (v.indexOf('elf_i386') >= 0 || v === 'elf32') m32 = true; }
        else if (a === '-m32') m32 = true;
        else if (a === '-m64') m32 = false;
        else if (a === '-nostdlib') nostdlib = true;
        else if (a === '-static' || a === '-s' || a === '-g' || /^-O/.test(a) || /^-W/.test(a) || /^-std=/.test(a) || /^-I/.test(a) || /^-D/.test(a) || a === '-Wall' || a === '-Wextra') { /* accepted */ }
        else if (a.indexOf('-Wl,') === 0) { const parts = a.slice(4).split(','); const ei = parts.indexOf('-e'); if (ei >= 0 && parts[ei + 1]) entry = parts[ei + 1]; }
        else if (a === '-z') i++;
        else if (a[0] === '-' && a !== '-') {
          if (isGcc) say("gcc: warning: unknown option '" + a + "' (ignored)");
          else { say("ld: unknown option '" + a + "'", true); return { lines }; }
        }
        else inputs.push(a);
      }
      if (!inputs.length) { say(cmd + ': no input files', true); return { lines }; }
      const objects = [];
      for (const inp of inputs) {
        if (!files.has(inp)) { say(cmd + ': error: ' + inp + ': No such file or directory', true); return { lines }; }
        if (/\.(c|cc|cpp|cxx|h)$/i.test(inp)) {
          say("gcc: error: C/C++ compilation is not included in this browser build.", true);
          say("gcc: assemble with NASM, then link the .o with: gcc -nostdlib -o program main.o", true);
          return { lines };
        }
        if (/\.(asm|s|S)$/i.test(inp)) {
          const res = assemble(fromU8(files.get(inp)), m32 ? 'elf32' : 'elf64');
          if (!res.ok) { res.errors.forEach(e => say(inp + ': ' + e, true)); return { lines }; }
          objects.push({ name: inp, bytes: res.bytes });
        } else objects.push({ name: inp, bytes: files.get(inp) });
      }
      const res = linkElf(objects, { entry });
      res.warnings.forEach(w => say(cmd + ': warning: ' + w));
      if (!res.ok) {
        if (isGcc && res.undefinedSymbols && res.undefinedSymbols.length) {
          res.undefinedSymbols.forEach(n => say("gcc: error: undefined reference to '" + n + "'", true));
          if (!nostdlib) say('gcc: note: no libc/crt in this browser build — write _start with syscalls and pass -nostdlib', true);
        }
        res.errors.forEach(e => say(cmd + ': ' + e, true));
        return { lines };
      }
      files.set(outName || 'a.out', res.bytes);
      return { lines };
    }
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
      const lim = Math.min(b.length, 65536);
      for (let off = 0; off < lim; off += 16) {
        let hex = '', asc = '';
        for (let i = 0; i < 16; i++) {
          const v = b[off + i];
          hex += (v === undefined ? '   ' : v.toString(16).padStart(2, '0') + ' ');
          asc += v === undefined ? ' ' : (v >= 32 && v < 127 ? String.fromCharCode(v) : '.');
        }
        say(off.toString(16).padStart(8, '0') + '  ' + hex + ' |' + asc + '|');
      }
      if (b.length > lim) say('... (truncated at 64 KiB)');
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
       '  gcc -nostdlib -o program main.o    link via the gcc driver (no libc in browser)',
       '  debug [start|step|run|stop|bp .loop|clear|reset|status]  Unicorn WASM debugger',
       '  ls | cat file | rm file | hexdump file | file file | echo ... | clear',
      ].forEach(l => say(l));
      return { lines };
    }
    say('bash: ' + cmd + ': command not found (try: nasm, ld, gcc, debug, ls, cat, hexdump, file, rm, echo, clear, help)', true);
    return { lines };
  } catch (e) {
    say('error: ' + (e && e.message ? e.message : String(e)), true);
    return { lines };
  }
}

const api = { assemble, linkElf, execCommand, parseElfObject, buildElfObject };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
global.NasmCore = api;

})(typeof window !== 'undefined' ? window : globalThis);
