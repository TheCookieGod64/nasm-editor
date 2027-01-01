// zstd WASM tests: the real FSE/Huffman decompressor, base64-inlined in the
// page next to nasm/ld/unicorn. Runs in Node (jsdom has no WebAssembly).
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x === undefined ? '' : x); } };

// the glue is a UMD module (module.exports = createZstdModule); require it so
// its Node branch can use require("node:fs") if it ever needs to
const createZstdModule = require('./zstd-em.js');
const wasm = new Uint8Array(fs.readFileSync(path.join(__dirname, 'toolchain', 'zstd.wasm')));

check('glue exposes createZstdModule', typeof createZstdModule === 'function');
check('wasm is present and non-empty', wasm.length > 50000, wasm.length);

createZstdModule({ wasmBinary: wasm }).then(function (mod) {
  const malloc = mod._malloc, free = mod._free;
  function decompress(bytes) {
    const src = malloc(bytes.length);
    mod.HEAPU8.set(bytes, src);
    const size = Number(mod._zstd_frame_content_size(src, bytes.length));
    const heap = malloc(size === -1 ? 1 << 20 : size);
    const out = mod._zstd_decompress_buf(src, bytes.length, heap, size === -1 ? 1 << 20 : size);
    if (mod._zstd_is_error(out)) throw new Error('zstd error ' + out);
    const result = Buffer.from(mod.HEAPU8.subarray(heap, heap + out));
    free(src); free(heap);
    return result;
  }

  // a real zstd file from the system tool
  const data = Buffer.from('The quick brown fox jumps over the lazy dog. '.repeat(50) + '\nHello, world!\n');
  fs.writeFileSync('/tmp/zst_in', data);
  execSync('zstd -q -f /tmp/zst_in -o /tmp/zst_in.zst');
  const zst = new Uint8Array(fs.readFileSync('/tmp/zst_in.zst'));
  const out = decompress(zst);
  check('zstd-wasm: decompresses a real zstd frame', out.equals(data), out.length + ' vs ' + data.length);

  // a larger, repetitive payload (exercises the Huffman/FSE paths hard)
  const big = Buffer.from(('section .data\nmsg db "Hello, World!", 10\n' + 'x'.repeat(2000) + '\n').repeat(100));
  fs.writeFileSync('/tmp/zst_big', big);
  execSync('zstd -q -f -19 /tmp/zst_big -o /tmp/zst_big.zst');
  const bigOut = decompress(new Uint8Array(fs.readFileSync('/tmp/zst_big.zst')));
  check('zstd-wasm: decompresses a high-compression payload', bigOut.equals(big), bigOut.length + ' vs ' + big.length);

  // an empty input round-trips
  fs.writeFileSync('/tmp/zst_empty', Buffer.alloc(0));
  execSync('zstd -q -f /tmp/zst_empty -o /tmp/zst_empty.zst');
  const emptyOut = decompress(new Uint8Array(fs.readFileSync('/tmp/zst_empty.zst')));
  check('zstd-wasm: decompresses an empty frame', emptyOut.length === 0);

  // compress a payload and decompress it back (the export path)
  function compress(bytes, level) {
    const src = malloc(bytes.length);
    mod.HEAPU8.set(bytes, src);
    const bound = Number(mod._zstd_compress_bound(bytes.length));
    const dst = malloc(bound);
    const out = Number(mod._zstd_compress_buf(src, bytes.length, dst, bound, level == null ? 3 : level));
    if (mod._zstd_is_error(out)) throw new Error('compress error ' + out);
    const result = Buffer.from(mod.HEAPU8.subarray(dst, dst + out));
    free(src); free(dst);
    return result;
  }
  const payload = Buffer.from('The quick brown fox jumps over the lazy dog. '.repeat(100) + '\nHello, world!\n');
  const compressed = compress(payload, 3);
  check('zstd-wasm: compresses a payload', compressed.length < payload.length, compressed.length + ' < ' + payload.length);
  const back = decompress(new Uint8Array(compressed));
  check('zstd-wasm: compress/decompress round-trips', back.equals(payload));

  // the compressed output is a real zstd frame the system tool can read
  fs.writeFileSync('/tmp/zst_self_compress.zst', compressed);
  execSync('zstd -q -d -f /tmp/zst_self_compress.zst -o /tmp/zst_self_compress.out');
  check('zstd-wasm: system zstd reads our compressed output', Buffer.from(fs.readFileSync('/tmp/zst_self_compress.out')).equals(payload));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}).catch(function (e) {
  console.log('EXCEPTION', (e && e.stack) || e);
  console.log('\n' + pass + ' passed, ' + (fail + 1) + ' failed');
  process.exit(1);
});
