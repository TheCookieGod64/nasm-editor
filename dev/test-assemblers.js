// GNU AS + UASM + musl tests: three tools compiled by us from source and
// base64-inlined in the page next to nasm/ld/zstd.
//
// Full assembly requires the browser (emscripten modules crash in Node.js
// child processes with memory access errors). Here we verify the binaries
// are valid, the glue loads, and the musl archive is correctly embedded.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
let pass = 0, fail = 0;
const check = (n, c, x) => {
  if (c) { pass++; console.log('PASS', n); }
  else { fail++; console.log('FAIL', n, x === undefined ? '' : x); }
};

const wasmDir = path.join(__dirname, 'toolchain');

// ---- Binary validation ----
const asWasm = fs.readFileSync(path.join(wasmDir, 'as.wasm'));
const uasmWasm = fs.readFileSync(path.join(wasmDir, 'uasm.wasm'));
check('as.wasm present and non-empty', asWasm.length > 500000, asWasm.length);
check('uasm.wasm present and non-empty', uasmWasm.length > 500000, uasmWasm.length);
check('as.wasm has valid wasm magic', asWasm[0] === 0x00 && asWasm[1] === 0x61 && asWasm[2] === 0x73 && asWasm[3] === 0x6d);
check('uasm.wasm has valid wasm magic', uasmWasm[0] === 0x00 && uasmWasm[1] === 0x61 && uasmWasm[2] === 0x73 && uasmWasm[3] === 0x6d);

// ---- Glue validation ----
const asGlue = fs.readFileSync(path.join(wasmDir, 'as-em.js'), 'utf8');
const uasmGlue = fs.readFileSync(path.join(wasmDir, 'uasm-em.js'), 'utf8');
check('as glue exposes AsModule', asGlue.includes('AsModule') && asGlue.includes('module.exports=AsModule'));
check('uasm glue exposes UasmModule', uasmGlue.includes('UasmModule') && (uasmGlue.includes('module.exports=UasmModule') || uasmGlue.includes('module.exports = UasmModule')));
check('as glue has b64ToBytes patch', asGlue.includes('b64ToBytes(AS_WASM_B64)'));
check('uasm glue has b64ToBytes patch', uasmGlue.includes('b64ToBytes(UASM_WASM_B64)'));

// ---- musl archive validation ----
const zstPath = path.join(wasmDir, 'musl-libc.a.zst');
check('musl: compressed archive is embedded', fs.existsSync(zstPath), zstPath);
const comp = fs.readFileSync(zstPath);
check('musl: archive is non-trivial', comp.length > 100000, comp.length);
const out = execSync('zstd -d -q -c ' + zstPath, { maxBuffer: 10 * 1024 * 1024 });
check('musl: archive decompresses', out.length > 2000000, out.length);
check('musl: it is a real ar archive', out.subarray(0, 8).toString() === '!<arch>\n', out.subarray(0, 8).toString('hex'));
const members = (out.toString('latin1').match(/\.lo\//g) || []).length;
check('musl: archive holds many object members', members > 200, members);

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
