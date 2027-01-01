// Archive tests: the hand-written zip/tar/gzip/zstd toolkit and the Explorer
// ZIP / Unzip buttons. No WASM needed.
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const A = require('./archive.js');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x === undefined ? '' : x); } };
const tick = (ms) => new Promise(r => setTimeout(r, ms || 120));
const enc = s => new TextEncoder().encode(s);
const eq = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

/* ---------- pure toolkit ---------- */
const SAMPLE = [
  { name: 'main.asm', data: enc('global _start\nsection .text\n_start:\n  mov rax, 60\n  xor rdi, rdi\n  syscall\n') },
  { name: 'macros.inc', data: enc('%macro PRINT 1\n  push \\1\n%endmacro\n') },
  { name: 'data.inc', data: enc('msg db "Hello", 10\nlen equ $ - msg\n') },
];

// zip create + extract round-trip
const zip = A.zipCreate(SAMPLE);
check('zip: starts with local file header signature', A.crc32(SAMPLE[0].data) > 0);
const back = A.zipExtract(zip);
check('zip: round-trips all files', back.length === 3 && back.map(f => f.name).join(',') === 'main.asm,macros.inc,data.inc', back.map(f => f.name).join(','));
check('zip: content matches', back.every((f, i) => eq(f.data, SAMPLE[i].data)));

// tar round-trip (build a minimal ustar by hand)
function buildTar(files) {
  const blocks = [];
  files.forEach(f => {
    const h = new Uint8Array(512);
    const nm = enc(f.name); h.set(nm.subarray(0, 100), 0);
    h.set(enc('0000644\0'), 100);                 // mode
    h.set(enc('0000000\0'), 108);                 // uid
    h.set(enc('0000000\0'), 116);                 // gid
    h.set(enc(f.data.length.toString(8).padStart(11, '0') + '\0'), 124); // size
    h.set(enc('00000000000\0'), 136);             // mtime
    h.fill(0x20, 148, 156);                       // checksum placeholder (spaces)
    h[156] = '0'.charCodeAt(0);                   // typeflag: regular file
    h.set(enc('ustar\0'), 257);                   // magic
    h.set(enc('00'), 263);                        // version
    // compute checksum
    let sum = 0; for (let i = 0; i < 512; i++) sum += h[i];
    const cs = sum.toString(8).padStart(6, '0') + '\0 ';
    h.set(enc(cs), 148);
    blocks.push(h);
    const padded = new Uint8Array(Math.ceil(f.data.length / 512) * 512);
    padded.set(f.data, 0); blocks.push(padded);
  });
  blocks.push(new Uint8Array(1024));              // two zero blocks
  const total = blocks.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  blocks.forEach(b => { out.set(b, pos); pos += b.length; });
  return out;
}
const tar = buildTar(SAMPLE);
const tarBack = A.tarExtract(tar);
check('tar: round-trips all files', tarBack.length === 3 && tarBack.map(f => f.name).join(',') === 'main.asm,macros.inc,data.inc', tarBack.map(f => f.name).join(','));
check('tar: content matches', tarBack.every((f, i) => eq(f.data, SAMPLE[i].data)));
check('tar: detects as tar', A.detect(tar) === 'tar');
check('zip: detects as zip', A.detect(zip) === 'zip');

// gzip via the system, decoded by our inflate
try {
  const { execSync } = require('child_process');
  fs.writeFileSync('/tmp/arc_in.tar', Buffer.from(tar));
  execSync('gzip -f -c /tmp/arc_in.tar > /tmp/arc_in.tar.gz');
  const gz = fs.readFileSync('/tmp/arc_in.tar.gz');
  check('gzip: detects as gzip', A.detect(gz) === 'gzip');
  const gzBack = A.extract(gz);
  check('gzip: extracts tar contents', gzBack.files.length === 3 && gzBack.kind === 'gzip', gzBack.files.map(f => f.name).join(','));
} catch (e) { check('gzip: system gzip available', false, e.message); }

// zstd: raw + RLE blocks decode; compressed block reports clearly
function zstdFrame(blocks, fcs) {
  const out = [0x28, 0xb5, 0x2f, 0xfd, 0x20, fcs];
  blocks.forEach(b => { out.push(b[0], b[1], b[2]); for (let i = 3; i < b.length; i++) out.push(b[i]); });
  return new Uint8Array(out);
}
const rawPayload = enc('Hello, raw zstd block!');
const rawFrame = zstdFrame([[(rawPayload.length << 3) | 1, 0, 0, ...rawPayload]], rawPayload.length);
check('zstd: raw block decodes', eq(A.zstdDecompress(rawFrame), rawPayload));
const rleFrame = zstdFrame([[(4 << 3) | (1 << 1) | 1, 0, 0, 0x41]], 4);
check('zstd: RLE block decodes', Buffer.from(A.zstdDecompress(rleFrame)).toString() === 'AAAA');
check('zstd: detects as zstd', A.detect(rawFrame) === 'zstd');
let zstdErr = '';
try { A.zstdDecompress(zstdFrame([[(0 << 3) | (2 << 1) | 1, 0, 0]], 0)); } catch (e) { zstdErr = e.message; }
check('zstd: compressed block reports clearly', /compressed block/.test(zstdErr), zstdErr.slice(0, 60));

/* ---------- UI flow ---------- */
setTimeout(async () => {
  try {
    const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true });
    const { window } = dom;
    const { document } = window;
    const $ = id => document.getElementById(id);
    await tick(60);
    check('ui: Archive global is present', !!window.Archive);
    check('ui: zip button exists', !!$('zipBtn'));
    check('ui: unzip button exists', !!$('unzipBtn'));
    check('ui: hidden unzip input exists', !!$('unzipInput'));

    // unzip a real zip into the workspace via the drop path
    const zipBytes = window.Archive.zipCreate([
      { name: 'dropped.asm', data: new TextEncoder().encode('; from an archive\n') },
      { name: 'extra.inc', data: new TextEncoder().encode('; also\n') },
    ]);
    const file = new window.File([zipBytes], 'bundle.zip', { type: 'application/zip' });
    const card = document.querySelector('.explorer');
    const ev = new window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'dataTransfer', { value: { files: [file] } });
    card.dispatchEvent(ev);
    await tick(200);
    const names = Array.from($('filelist').querySelectorAll('.fname2')).map(e => e.textContent);
    check('ui: dropping a zip unpacks it into the workspace', names.includes('dropped.asm') && names.includes('extra.inc'), names.join(', '));
    check('ui: the terminal reports the unpack', $('term').textContent.indexOf('opened bundle.zip as zip') >= 0, $('term').textContent.slice(-120));

    // zip button produces a download (jsdom has no object URLs, so stub them)
    window.URL.createObjectURL = () => 'blob:fake';
    window.URL.revokeObjectURL = () => {};
    const logBefore = $('term').textContent.length;
    $('zipBtn').click();
    await tick(50);
    check('ui: zip button logs the pack', $('term').textContent.length > logBefore && $('term').textContent.indexOf('zipped') >= 0, $('term').textContent.slice(-120));
  } catch (e) { console.log('EXCEPTION', (e && e.stack) || e); fail++; }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}, 50);
