// ZIP round-trip test against the Archive code as built into index.html.
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const startMarker = "(function (global) {\n  'use strict';\n\n  /* ---------------- CRC32";
const start = html.indexOf(startMarker);
if (start < 0) { console.log('FAIL: archive IIFE not found'); process.exit(1); }
const endMarker = "})(typeof window !== 'undefined' ? window : globalThis);";
const end = html.indexOf(endMarker, start) + endMarker.length;
const code = html.slice(start, end);

// evaluate the IIFE directly; it publishes Archive on globalThis
eval(code);
const Archive = globalThis.Archive;
if (!Archive) { console.log('FAIL: Archive not exported'); process.exit(1); }

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  ok   ' + name + (extra ? ' ' + extra : '')); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' ' + extra : '')); }
}

const files = [
  { name: 'a.asm', data: new TextEncoder().encode('global _start\nsection .text\n_start:\n  mov rax, 60\n  syscall\n') },
  { name: 'b.inc', data: new TextEncoder().encode('; macros\n%macro PRINT 1\n%endmacro\n') },
  { name: 'big.txt', data: new TextEncoder().encode('section .data\nmsg db "Hello, World!", 0\n'.repeat(200)) }
];

// 1. zip create -> extract round trip
const zip = Archive.zipCreate(files);
const back = Archive.zipExtract(zip);
check('zip round-trip file count', back.length === files.length, back.length + '');
check('zip round-trip contents', back.every((f, i) => f.name === files[i].name && Buffer.from(f.data).equals(Buffer.from(files[i].data))));
check('zip deflates', zip.length < files.reduce((a, f) => a + f.data.length, 0), zip.length + ' bytes');

// 2. the archive comment is in the EOCD
const comment = '; exported with mercy from nasm-editor. get 7-zip next time, baka.';
let eocd = -1;
for (let i = zip.length - 22; i >= 0; i--) if (zip[i] === 0x50 && zip[i + 1] === 0x4B && zip[i + 2] === 0x05 && zip[i + 3] === 0x06) { eocd = i; break; }
const clen = zip[eocd + 20] | (zip[eocd + 21] << 8);
const gotComment = Buffer.from(zip.subarray(eocd + 22, eocd + 22 + clen)).toString('latin1');
check('zip archive comment', gotComment === comment, JSON.stringify(gotComment.slice(0, 40)));

// 3. a real unzip tool reads it
fs.writeFileSync('/tmp/roundtrip.zip', Buffer.from(zip));
try {
  const out = cp.execFileSync('python3', ['-c', 'import zipfile\nz=zipfile.ZipFile("/tmp/roundtrip.zip")\nimport json; print(json.dumps([len(z.namelist()), z.comment.decode()]))']);
  const got = JSON.parse(out.toString().trim());
  check('python zipfile reads it', got[0] === files.length && got[1] === comment, JSON.stringify(got));
} catch (e) { check('python zipfile reads it', false, e.message); }

// 4. zstd skippable-frame comment
const realZst = cp.execFileSync('zstd', ['-q', '-c', '/tmp/roundtrip.zip']);
const zst = Archive.zstdWithComment(realZst);
check('zstd skippable magic', zst[0] === 0x50 && zst[1] === 0x2A && zst[2] === 0x4D && zst[3] === 0x18);
const clen2 = zst[4] | (zst[5] << 8);
const got2 = Buffer.from(zst.subarray(8, 8 + clen2)).toString('latin1');
check('zstd skippable comment', got2 === comment);
fs.writeFileSync('/tmp/roundtrip.zst', Buffer.from(zst));
try {
  const out = cp.execFileSync('zstd', ['-dc', '/tmp/roundtrip.zst']);
  check('system zstd skips the skippable frame', Buffer.compare(out, Buffer.from(zip)) === 0);
} catch (e) { check('system zstd skips the skippable frame', false, e.message); }

console.log(pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
