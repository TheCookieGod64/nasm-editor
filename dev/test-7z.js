// 7z import tests: parse the container and decode LZMA2 with the real WASM build.
const fs = require('fs');
const path = require('path');
const SevenZ = require('./sevenz-impl.js');
const createLzma2Module = require('/home/user/lzma-sdk/lzma2m.js');

const FILES = ['/tmp/z7test/test_copy.7z', '/tmp/z7test/test_lzma2.7z'];
let pass = 0, fail = 0;

function decodeWith(mod) {
  return function (src, unpackSize, prop) {
    const sp = mod._malloc(src.length);
    mod.HEAPU8.set(src, sp);
    const dp = mod._malloc(Math.max(1, unpackSize));
    try {
      const n = mod._lzma2_decode(dp, unpackSize, sp, src.length, prop, 0);
      if (n < 0) throw new Error('lzma2: decode failed');
      return new Uint8Array(mod.HEAPU8.subarray(dp, dp + n)).slice();
    } finally {
      mod._free(sp); mod._free(dp);
    }
  };
}

createLzma2Module().then((mod) => {
  const decode = decodeWith(mod);
  for (const f of FILES) {
    const bytes = new Uint8Array(fs.readFileSync(f));
    try {
      const files = SevenZ.parse7zArchive(bytes, decode);
      console.log('  ' + path.basename(f) + ': ' + files.map((x) => x.name + '(' + x.data.length + ')').join(', '));
      files.forEach((x) => console.log('      ' + x.name + ': ' + JSON.stringify(Buffer.from(x.data).toString('latin1').slice(0, 60))));
      pass++;
    } catch (e) {
      console.log('  FAIL ' + path.basename(f) + ': ' + e.message);
      fail++;
    }
  }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
});
