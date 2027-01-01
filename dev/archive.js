/* ---------------- workspace archive: zip / tar / gzip / zstd, no dependencies ---------------- */
/* A small, hand-written archive toolkit. It can pack the workspace into a ZIP
   (store method, so it opens everywhere, including straight off a USB stick)
   and unpack ZIP, TAR, TAR.GZ and TAR.ZST files back into the workspace.
   zstd covers the frame format with raw and RLE blocks; a compressed block
   (the kind real zstd emits) is reported clearly rather than silently mangled. */
(function (global) {
  'use strict';

  /* ---------------- CRC32 ---------------- */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes, crc) {
    crc = (crc ^ 0xFFFFFFFF) >>> 0;
    for (var i = 0; i < bytes.length; i++) crc = (CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8)) >>> 0;
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /* ---------------- little/big endian helpers ---------------- */
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
  function be16(b, o) { return (b[o] << 8) | b[o + 1]; }
  function be32(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
  function str(bytes, start, len) {
    var s = '';
    for (var i = start; i < start + len && i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }

  /* ---------------- ZIP pack (store) ---------------- */
  function zipCreate(files) {
    // files: [{name, data:Uint8Array}]
    var chunks = [], central = [], offset = 0;
    var now = new Date();
    var dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xFFFF;
    var dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xFFFF;

    files.forEach(function (f) {
      var nameBytes = new TextEncoder().encode(f.name);
      var crc = crc32(f.data);
      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);       // local file header signature
      lv.setUint16(4, 20, true);               // version needed
      lv.setUint16(6, 0, true);                // flags
      lv.setUint16(8, 0, true);                // method 0 = store
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, f.data.length, true);   // compressed size
      lv.setUint32(22, f.data.length, true);   // uncompressed size
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);               // extra length
      local.set(nameBytes, 30);
      chunks.push(local, f.data);

      var cd = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);       // central directory signature
      cv.setUint16(4, 20, true);               // version made by
      cv.setUint16(6, 20, true);               // version needed
      cv.setUint16(8, 0, true);
      cv.setUint16(10, 0, true);               // method store
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, f.data.length, true);
      cv.setUint32(24, f.data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);               // extra
      cv.setUint16(32, 0, true);               // comment
      cv.setUint16(34, 0, true);               // disk
      cv.setUint16(36, 0, true);               // internal attr
      cv.setUint32(38, 0, true);               // external attr
      cv.setUint32(42, offset, true);          // local header offset
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + f.data.length;
    });

    var cdSize = central.reduce(function (a, c) { return a + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    var total = chunks.reduce(function (a, c) { return a + c.length; }, 0) + cdSize + eocd.length;
    var out = new Uint8Array(total), pos = 0;
    chunks.concat(central, [eocd]).forEach(function (c) { out.set(c, pos); pos += c.length; });
    return out;
  }

  /* ---------------- inflate (RFC 1951) ---------------- */
  function BitReader(bytes) {
    this.b = bytes; this.pos = 0; this.bit = 0; this.val = 0; this.cnt = 0;
  }
  BitReader.prototype.bits = function (need) {
    var val = this.val;
    while (this.cnt < need) {
      if (this.pos >= this.b.length) throw new Error('inflate: out of data');
      val |= this.b[this.pos++] << this.cnt;
      this.cnt += 8;
    }
    this.val = val >>> need;
    this.cnt -= need;
    return val & ((1 << need) - 1);
  };
  BitReader.prototype.align = function () { this.val = 0; this.cnt = 0; };

  function buildHuffman(lengths) {
    // returns {counts, symbols} canonical decode tables
    var maxLen = 0, i;
    for (i = 0; i < lengths.length; i++) if (lengths[i] > maxLen) maxLen = lengths[i];
    var counts = new Uint32Array(maxLen + 1);
    for (i = 0; i < lengths.length; i++) counts[lengths[i]]++;
    counts[0] = 0;
    var offs = new Uint32Array(maxLen + 1);
    for (i = 1; i <= maxLen; i++) offs[i] = offs[i - 1] + counts[i - 1];
    var symbols = new Uint32Array(lengths.length);
    for (i = 0; i < lengths.length; i++) if (lengths[i]) symbols[offs[lengths[i]]++] = i;
    return { counts: counts, symbols: symbols, maxLen: maxLen };
  }
  function decodeHuffman(br, h) {
    var code = 0, first = 0, index = 0;
    for (var len = 1; len <= h.maxLen; len++) {
      code |= br.bits(1);
      var count = h.counts[len];
      if (code - first < count) return h.symbols[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new Error('inflate: bad huffman code');
  }

  var LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  var LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  var DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  var DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  var CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  function inflate(bytes) {
    var br = new BitReader(bytes);
    var out = [];
    while (true) {
      var last = br.bits(1);
      var type = br.bits(2);
      if (type === 0) {                       // stored
        br.align();
        var len = bytes[br.pos] | (bytes[br.pos + 1] << 8);
        br.pos += 4;                          // len + ~len
        for (var i = 0; i < len; i++) out.push(bytes[br.pos++]);
      } else if (type === 1 || type === 2) {  // fixed / dynamic Huffman
        var litH, distH;
        if (type === 1) {
          var ll = new Uint32Array(288);
          for (i = 0; i < 144; i++) ll[i] = 8;
          for (; i < 256; i++) ll[i] = 9;
          for (; i < 280; i++) ll[i] = 7;
          for (; i < 288; i++) ll[i] = 8;
          var dl = new Uint32Array(30);
          for (i = 0; i < 30; i++) dl[i] = 5;
          litH = buildHuffman(ll); distH = buildHuffman(dl);
        } else {
          var hlit = br.bits(5) + 257;
          var hdist = br.bits(5) + 1;
          var hclen = br.bits(4) + 4;
          var cl = new Uint32Array(19);
          for (i = 0; i < hclen; i++) cl[CODE_LENGTH_ORDER[i]] = br.bits(3);
          var clH = buildHuffman(cl);
          var lengths = new Uint32Array(hlit + hdist);
          i = 0;
          while (i < hlit + hdist) {
            var sym = decodeHuffman(br, clH);
            if (sym < 16) lengths[i++] = sym;
            else if (sym === 16) { var prev = lengths[i - 1], rep = 3 + br.bits(2); while (rep-- > 0) lengths[i++] = prev; }
            else if (sym === 17) { var rep17 = 3 + br.bits(3); while (rep17-- > 0) lengths[i++] = 0; }
            else { var rep18 = 11 + br.bits(7); while (rep18-- > 0) lengths[i++] = 0; }
          }
          litH = buildHuffman(lengths.slice(0, hlit));
          distH = buildHuffman(lengths.slice(hlit));
        }
        while (true) {
          var s = decodeHuffman(br, litH);
          if (s < 256) out.push(s);
          else if (s === 256) break;
          else {
            s -= 257;
            var length = LEN_BASE[s] + br.bits(LEN_EXTRA[s]);
            var ds = decodeHuffman(br, distH);
            var dist = DIST_BASE[ds] + br.bits(DIST_EXTRA[ds]);
            var start = out.length - dist;
            if (start < 0) throw new Error('inflate: bad distance');
            for (var k = 0; k < length; k++) out.push(out[start + k]);
          }
        }
      } else {
        throw new Error('inflate: bad block type');
      }
      if (last) break;
    }
    return new Uint8Array(out);
  }

  /* ---------------- ZIP unpack ---------------- */
  function zipExtract(bytes) {
    // find EOCD
    var eocd = -1;
    for (var i = bytes.length - 22; i >= 0 && i >= bytes.length - 22 - 65536; i--) {
      if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('zip: end of central directory not found');
    var count = u16(bytes, eocd + 10);
    var cdOff = u32(bytes, eocd + 16);
    var files = [];
    for (var e = 0; e < count; e++) {
      if (u32(bytes, cdOff) !== 0x02014b50) throw new Error('zip: bad central directory');
      var method = u16(bytes, cdOff + 10);
      var crc = u32(bytes, cdOff + 16);
      var compSize = u32(bytes, cdOff + 20);
      var nameLen = u16(bytes, cdOff + 28);
      var extraLen = u16(bytes, cdOff + 30);
      var commentLen = u16(bytes, cdOff + 32);
      var localOff = u32(bytes, cdOff + 42);
      var name = str(bytes, cdOff + 46, nameLen);
      // local header
      var lNameLen = u16(bytes, localOff + 26);
      var lExtraLen = u16(bytes, localOff + 28);
      var dataStart = localOff + 30 + lNameLen + lExtraLen;
      var raw = bytes.subarray(dataStart, dataStart + compSize);
      var data;
      if (method === 0) data = raw.slice();
      else if (method === 8) data = inflate(raw);
      else throw new Error('zip: unsupported compression method ' + method + ' in ' + name);
      if (crc32(data) !== crc) throw new Error('zip: CRC mismatch in ' + name);
      files.push({ name: name, data: data });
      cdOff += 46 + nameLen + extraLen + commentLen;
    }
    return files;
  }

  /* ---------------- TAR unpack (ustar) ---------------- */
  function tarExtract(bytes) {
    var files = [], off = 0;
    while (off + 512 <= bytes.length) {
      var hdr = bytes.subarray(off, off + 512);
      // all-zero block ends the archive
      var empty = true;
      for (var z = 0; z < 512; z++) { if (hdr[z]) { empty = false; break; } }
      if (empty) break;
      var name = str(hdr, 0, 100).replace(/\0.*$/, '');
      var prefix = str(hdr, 345, 155).replace(/\0.*$/, '');
      if (prefix) name = prefix + '/' + name;
      var sizeStr = str(hdr, 124, 12).replace(/\0.*$/, '').trim();
      var size = parseInt(sizeStr, 8) || 0;
      var typeflag = String.fromCharCode(hdr[156]);
      var dataStart = off + 512;
      var dataEnd = dataStart + size;
      if (dataEnd > bytes.length) throw new Error('tar: truncated entry ' + name);
      if (typeflag === '5' || typeflag === 'g' || typeflag === 'x') {
        // directory / global / extended header: no file data
      } else if (typeflag === 'L') {
        // GNU long name: the data holds the real name
        name = str(bytes, dataStart, size).replace(/\0.*$/, '');
      } else if (typeflag === 'K') {
        // GNU long link name: skip
      } else {
        files.push({ name: name, data: bytes.slice(dataStart, dataEnd) });
      }
      // GNU long-name/long-link: the next header's name is already overridden by the data above,
      // but the entry itself produced no file; advance past this header's data too.
      off = dataStart + ((size + 511) & ~511);
    }
    return files;
  }

  /* ---------------- gzip unpack (RFC 1952) ---------------- */
  function gunzip(bytes) {
    // magic is 1f 8b (gzip) + 08 (deflate); the 4th byte is FLG and varies
    if (bytes.length < 3 || bytes[0] !== 0x1f || bytes[1] !== 0x8b || bytes[2] !== 0x08) throw new Error('gzip: bad magic');
    var flg = bytes[3];
    var off = 10;
    if (flg & 4) { off += 2 + u16(bytes, off); }       // FEXTRA
    if (flg & 8) { while (bytes[off++]); }              // FNAME
    if (flg & 16) { while (bytes[off++]); }             // FCOMMENT
    if (flg & 2) { off += 2; }                          // FHCRC
    var deflated = bytes.subarray(off, bytes.length - 8);
    return inflate(deflated);
  }

  /* ---------------- zstd frame unpack (raw + RLE blocks) ---------------- */
  var ZSTD_MAGIC = 0xFD2FB528;
  function zstdDecompress(bytes) {
    if (bytes.length < 4 || u32(bytes, 0) !== ZSTD_MAGIC) throw new Error('zstd: bad magic');
    var off = 4;
    var out = [];
    // frame header descriptor
    var fhd = bytes[off++];
    var fcsFlag = (fhd >> 6) & 3;
    var singleSegment = (fhd >> 5) & 1;
    var checksum = (fhd >> 2) & 1;
    var dictID = fhd & 3;
    if (!singleSegment) off++;                          // window descriptor
    if (dictID === 1) off += 1; else if (dictID === 2) off += 2; else if (dictID === 3) off += 4;
    // content size: FCS_flag 0 means 1 byte only when single-segment, else none
    if (fcsFlag === 0) { if (singleSegment) off += 1; }
    else if (fcsFlag === 1) off += 2;
    else if (fcsFlag === 2) off += 4;
    else if (fcsFlag === 3) off += 8;
    // blocks
    while (true) {
      var bh = bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16); off += 3;
      var last = bh & 1;
      var type = (bh >> 1) & 3;
      var size = bh >>> 3;
      if (type === 0) {                                 // raw
        for (var i = 0; i < size; i++) out.push(bytes[off++]);
      } else if (type === 1) {                          // RLE
        var v = bytes[off++];
        for (i = 0; i < size; i++) out.push(v);
      } else if (type === 2) {
        throw new Error('zstd: compressed block — real zstd compression (FSE/Huffman) is not decoded by this hand-written unpacker; re-pack the tar with "zstd --no-compress" or store method');
      } else {
        throw new Error('zstd: reserved block type');
      }
      if (last) break;
    }
    if (checksum) off += 4;
    return new Uint8Array(out);
  }

  /* ---------------- auto-detect + extract ---------------- */
  function isTar(bytes) {
    if (bytes.length < 512) return false;
    var magic = str(bytes, 257, 6);
    return magic === 'ustar\x00' || magic === 'ustar ' || /^ustar/.test(magic);
  }
  function detect(bytes) {
    if (bytes.length >= 4 && u32(bytes, 0) === 0x04034b50) return 'zip';
    if (bytes.length >= 3 && bytes[0] === 0x1f && bytes[1] === 0x8b && bytes[2] === 0x08) return 'gzip';
    if (bytes.length >= 4 && u32(bytes, 0) === ZSTD_MAGIC) return 'zstd';
    if (isTar(bytes)) return 'tar';
    return 'unknown';
  }
  function extract(bytes) {
    var kind = detect(bytes);
    if (kind === 'zip') return { kind: 'zip', files: zipExtract(bytes) };
    if (kind === 'gzip') return { kind: 'gzip', files: tarExtract(gunzip(bytes)) };
    if (kind === 'zstd') return { kind: 'zstd', files: tarExtract(zstdDecompress(bytes)) };
    if (kind === 'tar') return { kind: 'tar', files: tarExtract(bytes) };
    throw new Error('archive: unrecognised format (not zip, tar, tar.gz or tar.zst)');
  }

  var api = {
    crc32: crc32,
    zipCreate: zipCreate,
    inflate: inflate,
    zipExtract: zipExtract,
    tarExtract: tarExtract,
    gunzip: gunzip,
    zstdDecompress: zstdDecompress,
    detect: detect,
    extract: extract
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.Archive = api;
})(typeof window !== 'undefined' ? window : globalThis);
