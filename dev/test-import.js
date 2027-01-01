// End-to-end import tests against the Archive code as built into index.html,
// with the real WASM modules wired in for zstd and lzma2.
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const startMarker = "(function (global) {\n  'use strict';\n\n  /* ---------------- CRC32";
const start = html.indexOf(startMarker);
const endMarker = "})(typeof window !== 'undefined' ? window : globalThis);";
const end = html.indexOf(endMarker, start) + endMarker.length;
const code = html.slice(start, end);

const createLzma2Module = require('/home/user/lzma-sdk/lzma2m.js');
const createZstdModule = require(path.join(__dirname, 'zstd-em.js'));

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  ok   ' + name + (extra ? ' ' + extra : '')); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' ' + extra : '')); }
}

(async () => {
  const zstdWasm = new Uint8Array(fs.readFileSync(path.join(__dirname, 'toolchain', 'zstd.wasm')));
  const lzma2Wasm = new Uint8Array(fs.readFileSync(path.join(__dirname, 'toolchain', 'lzma2.wasm')));
  const zstdMod = await createZstdModule({ wasmBinary: zstdWasm });
  const lzma2Mod = await createLzma2Module({ wasmBinary: lzma2Wasm });

  globalThis.ensureZstd = () => Promise.resolve(zstdMod);
  globalThis.ensureLzma2 = () => Promise.resolve(lzma2Mod);
  eval(code);
  const Archive = globalThis.Archive;

  // --- 7z ---
  for (const f of ['/tmp/z7test/test_copy.7z', '/tmp/z7test/test_lzma2.7z']) {
    const bytes = new Uint8Array(fs.readFileSync(f));
    const res = await Archive.extract(bytes);
    check('7z import ' + path.basename(f), res.kind === '7z' && res.files.length > 0,
      res.files.map((x) => x.name + '(' + x.data.length + ')').join(','));
    const txt = Buffer.from(res.files[0].data).toString('latin1');
    check('7z content ' + path.basename(f), txt.indexOf('global _start') === 0);
  }

  // --- zstd (with comment frame) ---
  const src = [
    { name: 'x.asm', data: new TextEncoder().encode('mov rax, 1\n') },
    { name: 'y.inc', data: new TextEncoder().encode('%define FOO 1\n') }
  ];
  const tar = Archive.tarCreate(src);
  const zst = Archive.zstdWithComment(await Archive.zstdCompress(tar));
  const zres = await Archive.extract(zst);
  check('zstd import', zres.kind === 'zstd' && zres.files.length === 2,
    zres.files.map((x) => x.name).join(','));
  check('zstd content', Buffer.from(zres.files[0].data).toString() === 'mov rax, 1\n');

  // --- zip ---
  const zip = Archive.zipCreate(src);
  const zres2 = await Archive.extract(zip);
  check('zip import', zres2.kind === 'zip' && zres2.files.length === 2);
  check('zip content', Buffer.from(zres2.files[1].data).toString() === '%define FOO 1\n');

  // --- rejection ---
  let rejected = false;
  try { await Archive.extract(new TextEncoder().encode('not an archive at all')); }
  catch (e) { rejected = true; }
  check('rejects unknown data', rejected);

  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
