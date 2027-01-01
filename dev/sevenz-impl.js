/* 7z container parser (hand-written) + LZMA2 via WebAssembly.
   UMD: Node-testable via module.exports, browser via global.SevenZ. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SevenZ = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function Reader(bytes, pos) { this.b = bytes; this.p = pos; }
  Reader.prototype.byte = function () { return this.b[this.p++]; };
  Reader.prototype.number = function () {
    var first = this.b[this.p++];
    var mask = 0x80, value = 0;
    for (var i = 0; i < 8; i++) {
      if ((first & mask) === 0) {
        value += (first & (mask - 1)) * Math.pow(256, i);
        return value;
      }
      value += this.b[this.p++] * Math.pow(256, i);
      mask >>= 1;
    }
    return value;
  };
  Reader.prototype.skipCRC = function (count) {
    var allDefined = this.byte();
    if (allDefined === 0) {
      var bits = 0, bp = 0, n = count;
      while (n > 0) {
        if (bp === 0) { bits = this.byte(); bp = 8; }
        if (bits & 0x80) this.p += 4;
        bits <<= 1; bp--; n--;
      }
    } else {
      this.p += 4 * count;
    }
  };

  function parseFolder(r) {
    var numCoders = r.number();
    var coders = [];
    for (var i = 0; i < numCoders; i++) {
      var flags = r.byte();
      var idSize = flags & 0x0F;
      var isComplex = (flags & 0x10) !== 0;
      var hasAttrs = (flags & 0x20) !== 0;
      var id = 0;
      for (var j = 0; j < idSize; j++) id = (id << 8) | r.byte();
      var numIn = 1, numOut = 1;
      if (isComplex) { numIn = r.number(); numOut = r.number(); }
      var props = [];
      if (hasAttrs) {
        var propsSize = r.number();
        for (var k = 0; k < propsSize; k++) props.push(r.byte());
      }
      coders.push({ id: id, numIn: numIn, numOut: numOut, props: props });
    }
    var numBindPairs = numCoders - 1;
    for (var i = 0; i < numBindPairs; i++) { r.number(); r.number(); }
    var numPacked = numCoders - numBindPairs;
    var packedIndices = [];
    if (numPacked === 1) packedIndices.push(numCoders - 1);
    else for (var i = 0; i < numPacked; i++) packedIndices.push(r.number());
    return { coders: coders, packedIndices: packedIndices };
  }

  // StreamsInfo: PackInfo + UnpackInfo (+ SubStreamsInfo)
  function parseStreamsInfo(r, baseOffset) {
    var packPos = 0, packSizes = [], folders = [], subSizes = null, counts = null;
    while (true) {
      var id = r.byte();
      if (id === 0x00) break;
      if (id === 0x06) {                       // kPackInfo
        packPos = r.number();
        var numPack = r.number();
        while (true) {
          var pid = r.byte();
          if (pid === 0x00) break;
          if (pid === 0x09) {                  // kSize
            for (var i = 0; i < numPack; i++) packSizes.push(r.number());
          } else if (pid === 0x0A) {           // kCRC
            r.skipCRC(numPack);
          } else {
            throw new Error('7z: unsupported PackInfo property 0x' + pid.toString(16));
          }
        }
      } else if (id === 0x07) {                // kUnpackInfo
        if (r.byte() !== 0x0B) throw new Error('7z: expected kFolder');
        var numFolders = r.number();
        var external = r.byte();
        if (external !== 0) throw new Error('7z: external folders unsupported');
        for (var i = 0; i < numFolders; i++) folders.push(parseFolder(r));
        if (r.byte() !== 0x0C) throw new Error('7z: expected kCodersUnPackSize');
        for (var i = 0; i < numFolders; i++) {
          var outStreams = 0;
          for (var c = 0; c < folders[i].coders.length; c++) outStreams += folders[i].coders[c].numOut;
          var sz = 0;
          for (var s = 0; s < outStreams; s++) sz = r.number();
          folders[i].unpackSize = sz;
        }
        while (true) {
          var x = r.byte();
          if (x === 0x00) break;
          if (x === 0x0A) r.skipCRC(numFolders);
          else throw new Error('7z: unsupported UnpackInfo property 0x' + x.toString(16));
        }
      } else if (id === 0x08) {                // kSubStreamsInfo
        var nf = folders.length;
        counts = [];
        var pid2 = r.byte();
        if (pid2 === 0x0D) {                   // kNumUnPackStream
          for (var i = 0; i < nf; i++) counts.push(r.number());
          pid2 = r.byte();
        } else {
          for (var i = 0; i < nf; i++) counts.push(1);
        }
        var sizes = [];
        if (pid2 === 0x09) {                   // kSize
          for (var i = 0; i < nf; i++) {
            var total = folders[i].unpackSize, n = counts[i], acc = 0;
            for (var s = 0; s < n - 1; s++) { var v = r.number(); sizes.push(v); acc += v; }
            sizes.push(total - acc);
          }
          pid2 = r.byte();
        } else {
          for (var i = 0; i < nf; i++) sizes.push(folders[i].unpackSize);
        }
        if (pid2 === 0x0A) {                   // kCRC
          r.skipCRC(sizes.length);
          pid2 = r.byte();
        }
        if (pid2 !== 0x00) throw new Error('7z: unsupported SubStreamsInfo property 0x' + pid2.toString(16));
        subSizes = sizes;
      } else {
        throw new Error('7z: unsupported StreamsInfo property 0x' + id.toString(16));
      }
    }
    return { packPos: packPos, packSizes: packSizes, folders: folders, subSizes: subSizes, counts: counts };
  }

  function parseFilesInfo(r) {
    var numFiles = r.number();
    var names = [], empty = [], emptyFile = [];
    while (true) {
      var pid = r.byte();
      if (pid === 0x00) break;
      var size = r.number();
      var end = r.p + size;
      if (pid === 0x11) {                      // kName
        r.byte();                              // external
        var s = '';
        while (r.p + 1 < end && names.length < numFiles) {
          var lo = r.byte(), hi = r.byte();
          if (lo === 0 && hi === 0) { names.push(s); s = ''; }
          else s += String.fromCharCode(lo | (hi << 8));
        }
        r.p = end;
      } else if (pid === 0x0E) {               // kEmptyStream
        var bits = 0, bp = 0;
        for (var i = 0; i < numFiles; i++) {
          if (bp === 0) { bits = r.byte(); bp = 8; }
          empty.push((bits & 0x80) !== 0);
          bits <<= 1; bp--;
        }
        r.p = end;
      } else if (pid === 0x0F) {               // kEmptyFile
        var bits2 = 0, bp2 = 0;
        for (var i = 0; i < numFiles; i++) {
          if (bp2 === 0) { bits2 = r.byte(); bp2 = 8; }
          emptyFile.push((bits2 & 0x80) !== 0);
          bits2 <<= 1; bp2--;
        }
        r.p = end;
      } else {
        r.p = end;                             // skip unknown property
      }
    }
    return { numFiles: numFiles, names: names, empty: empty, emptyFile: emptyFile };
  }

  // Inverse of the x86 BCJ branch converter (0x03030103). No-op when the data
  // contains no E8/E9 branch opcodes, which is the common case for text.
  function bcjInverse(data) {
    var size = data.length;
    if (size < 5) return data;
    var mask = 0, prevPos = 0, i = 0;
    var limit = size - 4;
    while (true) {
      var p = i;
      for (; p < limit; p++) if ((data[p] & 0xFE) === 0xE8) break;
      var d = p;
      i = p + 1;
      if (p >= limit) break;
      var prevPosT = d - prevPos;
      if (prevPosT > 3) mask = 0;
      else {
        mask = (mask << ((prevPosT - 1) * 8)) >>> 0;
        var newMask = (0xFF << (prevPosT * 8)) >>> 0;
        mask &= newMask;
        if (mask !== 0) {
          mask = (mask << 8) >>> 0;
          if (data[p - 5] !== 0) mask |= 0xFF;
        }
      }
      prevPos = d;
      if (mask === 0) {
        var src = (data[p + 1] | (data[p + 2] << 8) | (data[p + 3] << 16) | (data[p + 4] << 24)) >>> 0;
        var dest = (src - d - 5) >>> 0;
        data[p + 1] = dest & 0xFF;
        data[p + 2] = (dest >>> 8) & 0xFF;
        data[p + 3] = (dest >>> 16) & 0xFF;
        data[p + 4] = (dest >>> 24) & 0xFF;
      }
      mask = 0;
    }
    return data;
  }

  // Inverse of one coder in a folder chain.
  function applyCoder(coder, data, unpackSize, decodeStream) {
    if (coder.id === 0x00) return data;                 // copy
    if (coder.id === 0x21 || coder.id === 0x22) return decodeStream(data, unpackSize, coder.props[0] || 0x18);
    if (coder.id === 0x03030103) return bcjInverse(data);
    throw new Error('7z: unsupported codec 0x' + coder.id.toString(16));
  }

  function parseHeader(header, bytes, decodeStream) {
    var r = new Reader(header, 0);
    if (r.byte() !== 0x01) throw new Error('7z: expected kHeader');
    var streamsInfo = null, filesInfo = null;
    while (true) {
      var pid = r.byte();
      if (pid === 0x00) break;
      if (pid === 0x04) streamsInfo = parseStreamsInfo(r, 32);
      else if (pid === 0x05) filesInfo = parseFilesInfo(r);
      else if (pid === 0x02) {                 // kArchiveProperties
        while (true) { var x = r.byte(); if (x === 0x00) break; var sz = r.number(); r.p += sz; }
      } else if (pid === 0x03) {               // kAdditionalStreamsInfo
        parseStreamsInfo(r, 32);
      } else throw new Error('7z: unsupported header property 0x' + pid.toString(16));
    }
    if (!streamsInfo) throw new Error('7z: no streams info');
    if (!filesInfo) throw new Error('7z: no files info');

    // decode every folder
    var out = [];
    var packOffset = streamsInfo.packPos;
    for (var fi = 0; fi < streamsInfo.folders.length; fi++) {
      var folder = streamsInfo.folders[fi];
      var packedLen = streamsInfo.packSizes[fi];
      var data = bytes.subarray(32 + packOffset, 32 + packOffset + packedLen);
      for (var c = 0; c < folder.coders.length; c++) {
        data = applyCoder(folder.coders[c], data, folder.unpackSize, decodeStream);
      }
      out.push(data);
      packOffset += packedLen;
    }

    // split folders into substreams
    var chunks = [];
    var si = 0;
    for (var fi = 0; fi < streamsInfo.folders.length; fi++) {
      var data = out[fi];
      if (!streamsInfo.subSizes) { chunks.push(data); continue; }
      var count = streamsInfo.counts[fi];
      var start = 0;
      for (var s = 0; s < count; s++) {
        var sz = streamsInfo.subSizes[si++];
        chunks.push(data.subarray(start, start + sz));
        start += sz;
      }
    }

    // map substreams to files
    var files = [], ci = 0;
    for (var i = 0; i < filesInfo.numFiles; i++) {
      var name = filesInfo.names[i] || ('file' + i);
      if (filesInfo.empty[i]) { files.push({ name: name, data: new Uint8Array(0) }); continue; }
      if (ci < chunks.length) files.push({ name: name, data: chunks[ci++] });
      else files.push({ name: name, data: new Uint8Array(0) });
    }
    return files;
  }

  function parse7zArchive(bytes, decodeStream) {
    if (bytes.length < 32) throw new Error('7z: truncated');
    var nho = readU64(bytes, 12);
    var nhs = readU64(bytes, 20);
    if (32 + nho + nhs > bytes.length) throw new Error('7z: bad header offset');
    var nh = bytes.subarray(32 + nho, 32 + nho + nhs);
    var header;
    if (nh[0] === 0x17) {                        // kEncodedHeader
      var r = new Reader(nh, 1);
      var si = parseStreamsInfo(r, 32);
      if (si.folders.length !== 1 || si.folders[0].coders.length !== 1) throw new Error('7z: unsupported encoded header');
      var coder = si.folders[0].coders[0];
      var start = 32 + si.packPos;
      var packed = bytes.subarray(start, start + si.packSizes[0]);
      header = decodeStream(packed, si.folders[0].unpackSize, coder.props[0] || 0x18);
    } else {
      header = nh;
    }
    return parseHeader(header, bytes, decodeStream);
  }

  function readU64(b, o) {
    var lo = (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
    var hi = (b[o + 4] | (b[o + 5] << 8) | (b[o + 6] << 16) | (b[o + 7] << 24)) >>> 0;
    return hi * 4294967296 + lo;
  }

  return { parse7zArchive: parse7zArchive, Reader: Reader, parseFolder: parseFolder, parseStreamsInfo: parseStreamsInfo };
});
