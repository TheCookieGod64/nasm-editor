// LZMA/LZMA2 decompressor (subset: no end-marker, exact size known) — hand-written.
// Used for 7z's default LZMA2 method (kCopy 0x00 + kLZMA 0x21). Node-testable via
// module.exports; browser via global.Lzma2.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Lzma2 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PROB_INIT = 0x800, PROB_MAX = 0x1000;
  var kNumStates = 12, kNumLenToPosStates = 4;
  var NUM_LEN_TO_POS_STATES = 4, NUM_LEN_PROBS = 114, ALIGN_BITS = 4, ALIGN_MASK = 15;
  var START_POS_MODEL_INDEX = 4, END_POS_MODEL_INDEX = 14;
  var kNumPosSlotBits = 6, kNumPosStates = 16, kNumFullDistances = 128;

  function RangeDecoder(data, pos, end) {
    this.data = data; this.pos = pos; this.end = end;
    this.code = 0; this.range = 0xFFFFFFFF;
    this.pos += 1;
    for (var i = 0; i < 4; i++) this.code = (this.code << 8) | this.readByte();
  }
  RangeDecoder.prototype.readByte = function () {
    if (this.pos < this.end) return this.data[this.pos++];
    this.pos++; return 0;
  };
  RangeDecoder.prototype.normalize = function () {
    if (this.range < 0x01000000) { this.range = (this.range << 8) >>> 0; this.code = ((this.code << 8) | this.readByte()) >>> 0; }
  };
  RangeDecoder.prototype.bit = function (probs, idx) {
    var range = this.range >>> 11;
    var bound = (range * probs[idx]) >>> 0;
    var bit;
    if (this.code < bound) { this.range = bound; probs[idx] = probs[idx] + ((PROB_MAX - probs[idx]) >> 5); bit = 0; }
    else { this.code -= bound; this.range -= bound; probs[idx] = probs[idx] - (probs[idx] >> 5); bit = 1; }
    this.normalize();
    return bit;
  };
  RangeDecoder.prototype.direct = function (numBits) {
    var res = 0;
    for (var i = 0; i < numBits; i++) {
      this.range >>>= 1;
      this.code -= this.range;
      var t = 0 - (this.code >>> 31);
      this.code += this.range & t;
      res = (res << 1) + (t + 1);
      if (this.range < 0x01000000) { this.range = (this.range << 8) >>> 0; this.code = ((this.code << 8) | this.readByte()) >>> 0; }
    }
    return res;
  };

  function LzmaDecoder(lc, lp, pb) {
    this.lc = lc; this.lp = lp; this.pb = pb;
    var litSize = 0x300 << (lc + lp);
    var size = 12 * 16 + 12 * 3 + 12 * 16 + 4 * 64 + 114 + 16 + 514 + 514 + litSize;
    this.probs = new Uint16Array(size);
    this.pi = {
      isMatch: 0,
      isRep: 12 * 16,
      isRepG0: 12 * 16 + 12,
      isRepG1: 12 * 16 + 12 + 12,
      isRepG2: 12 * 16 + 12 + 12 + 12,
      isRep0Long: 12 * 16 + 12 + 12 + 12 + 12,
      posSlot: 12 * 16 + 12 * 16 + 12 * 16,
      posDecoders: 12 * 16 + 12 * 16 + 12 * 16 + 4 * 64,
      align: 12 * 16 + 12 * 16 + 12 * 16 + 4 * 64 + 114,
      lenCoder: 12 * 16 + 12 * 16 + 12 * 16 + 4 * 64 + 114 + 16,
      repLenCoder: 12 * 16 + 12 * 16 + 12 * 16 + 4 * 64 + 114 + 16 + 514,
      literal: 12 * 16 + 12 * 16 + 12 * 16 + 4 * 64 + 114 + 16 + 514 + 514
    };
    this.reset();
  }
  LzmaDecoder.prototype.reset = function () {
    this.probs.fill(PROB_INIT);
    this.state = 0; this.reps = [0, 0, 0, 0];
  };
  LzmaDecoder.prototype.lenState = function (len) {
    return len < NUM_LEN_TO_POS_STATES ? len : NUM_LEN_TO_POS_STATES - 1;
  };
  LzmaDecoder.prototype.decodeLiteral = function (rd, pos, prevByte) {
    var probs = this.probs;
    var litState = 0; // no lp
    var litIdx = this.pi.literal + (0x300 * litState) + (prevByte >> (8 - this.lc));
    var symbol = 1;
    while (symbol < 0x100) symbol = (symbol << 1) | rd.bit(probs, litIdx + symbol);
    return symbol - 0x100;
  };
  LzmaDecoder.prototype.decodeLen = function (rd, posState, coderIdx) {
    var probs = this.probs;
    var base = coderIdx;
    if (rd.bit(probs, base) === 0) return 0;
    if (rd.bit(probs, base + 1) === 0) {
      var lowIdx = base + 2 + posState * 8;
      var sym = 1;
      for (var i = 0; i < 3; i++) sym = (sym << 1) | rd.bit(probs, lowIdx + sym);
      return sym - 8;
    }
    if (rd.bit(probs, base + 2 + 16 * 8 + posState * 8) === 0) {
      var midIdx = base + 2 + 16 * 8 + posState * 8;
      var sym2 = 1;
      for (var j = 0; j < 3; j++) sym2 = (sym2 << 1) | rd.bit(probs, midIdx + sym2);
      return 8 + sym2 - 8;
    }
    var highIdx = base + 2 + 16 * 8 + 16 * 8;
    var sym3 = 1;
    for (var k = 0; k < 8; k++) sym3 = (sym3 << 1) | rd.bit(probs, highIdx + sym3);
    return 16 + sym3 - 256;
  };
  LzmaDecoder.prototype.decodePosSlot = function (rd, lenState) {
    var probs = this.probs;
    var base = this.pi.posSlot + lenState * 64;
    var sym = 1;
    for (var i = 0; i < 6; i++) sym = (sym << 1) | rd.bit(probs, base + sym);
    return sym - 64;
  };
  LzmaDecoder.prototype.decode = function (rd, out, start, unpackSize) {
    var probs = this.probs, pi = this.pi;
    var pos = start;
    var reps = this.reps, state = this.state;
    while (pos < unpackSize) {
      var posState = pos & ((1 << this.pb) - 1);
      var prev = pos > 0 ? out[pos - 1] : 0;
      var stateIdx = state * 16 + posState;
      if (rd.bit(probs, pi.isMatch + stateIdx) === 0) {
        out[pos] = this.decodeLiteral(rd, pos, prev);
        state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
        pos++;
      } else if (rd.bit(probs, pi.isRep + state) === 0) {
        reps[3] = reps[2]; reps[2] = reps[1]; reps[1] = reps[0];
        var len = this.decodeLen(rd, posState, pi.lenCoder) + 2;
        var posSlot = this.decodePosSlot(rd, this.lenState(len - 2));
        var dist;
        if (posSlot < 4) dist = posSlot;
        else {
          var numDirectBits = (posSlot >> 1) - 1;
          var base2 = (2 | (posSlot & 1)) << numDirectBits;
          if (posSlot < END_POS_MODEL_INDEX) {
            var idx = pi.posDecoders + base2 - posSlot - 1;
            var sym = 1;
            for (var i = 0; i < numDirectBits; i++) sym = (sym << 1) | rd.bit(probs, idx + sym);
            dist = base2 + sym - (1 << numDirectBits);
          } else {
            dist = base2 + rd.direct(numDirectBits - ALIGN_BITS);
            var alignIdx = pi.align + (dist & ALIGN_MASK);
            var a = 1;
            for (var g = 0; g < ALIGN_BITS; g++) a = (a << 1) | rd.bit(probs, alignIdx + a);
            dist += a - 16;
          }
        }
        reps[0] = dist;
        state = state < 7 ? 7 : 10;
        this.copyMatch(out, pos, len, dist);
        pos += len;
      } else {
        if (rd.bit(probs, pi.isRepG0 + state) === 0) {
          if (rd.bit(probs, pi.isRep0Long + stateIdx) === 0) {
            state = state < 7 ? 9 : 11;
            var l0 = this.decodeLen(rd, posState, pi.repLenCoder) + 1;
            this.copyMatch(out, pos, l0, reps[0]);
            pos += l0;
            continue;
          }
        } else {
          var repIdx;
          if (rd.bit(probs, pi.isRepG1 + state) === 0) {
            repIdx = 1;
          } else {
            if (rd.bit(probs, pi.isRepG2 + state) === 0) repIdx = 2;
            else { reps[3] = reps[2]; repIdx = 3; }
            reps[2] = reps[1];
          }
          reps[1] = reps[0];
          var v = reps[repIdx]; reps[repIdx] = reps[0]; reps[0] = v;
        }
        var rl = this.decodeLen(rd, posState, pi.repLenCoder) + 2;
        state = state < 7 ? 8 : 11;
        this.copyMatch(out, pos, rl, reps[0]);
        pos += rl;
      }
    }
    this.state = state;
  };
  LzmaDecoder.prototype.copyMatch = function (out, pos, len, dist) {
    if (dist >= pos) throw new Error('LZMA distance out of range');
    for (var i = 0; i < len; i++) {
      out[pos + i] = out[pos - dist + i];
    }
  };

  function lzma2Decode(data, start, unpackSize) {
    var out = new Uint8Array(unpackSize);
    var pos = start, outPos = 0, dec = null, dictSize = 0, haveProps = false;
    while (outPos < unpackSize) {
      var ctrl = data[pos++];
      if (ctrl === 0) break;
      if (ctrl === 2 || ctrl === 3) {
        var uncompressed = ((data[pos] << 8) | data[pos + 1]) + 1;
        pos += 2;
        if (ctrl === 3) { dec = new LzmaDecoder(3, 0, 2); dec.reset(); haveProps = true; }
        out.set(data.subarray(pos, pos + uncompressed), outPos);
        pos += uncompressed; outPos += uncompressed;
        continue;
      }
      if (ctrl === 1) {
        if (!haveProps) throw new Error('LZMA chunk before props');
        dec.reset();
        var size1 = ((data[pos] << 8) | data[pos + 1]) + 1;
        var comp1 = ((data[pos + 2] << 8) | data[pos + 3]) + 1;
        pos += 4;
        var rd1 = new RangeDecoder(data, pos, Math.min(pos + comp1, data.length));
        dec.decode(rd1, out, outPos, outPos + size1);
        outPos += size1; pos += comp1;
        continue;
      }
      if (ctrl >= 0x80) {
        var resetMode = (ctrl >> 5) & 3;
        var unpacked = ((ctrl & 0x1f) << 16) + (data[pos] << 8) + data[pos + 1] + 1;
        pos += 2;
        var compSize = ((data[pos] << 8) | data[pos + 1]) + 1;
        pos += 2;
        if (resetMode >= 2) {
          var props = data[pos++];
          var lc = props % 9, rest = Math.floor(props / 9), lp = rest % 5, pb = Math.floor(rest / 5);
          if (lc + lp > 4) throw new Error('bad LZMA props');
          if (resetMode === 3) { dec = new LzmaDecoder(lc, lp, pb); haveProps = true; }
          else if (!haveProps) { dec = new LzmaDecoder(lc, lp, pb); haveProps = true; }
        }
        if (!haveProps) throw new Error('LZMA chunk before props');
        if (resetMode === 1 || resetMode === 2) dec.reset();
        else if (resetMode === 3) dec.reset();
        var rd = new RangeDecoder(data, pos, Math.min(pos + compSize, data.length));
        dec.decode(rd, out, outPos, outPos + unpacked);
        outPos += unpacked; pos += compSize;
        continue;
      }
      throw new Error('unsupported LZMA2 control 0x' + ctrl.toString(16));
    }
    return out;
  }

  return { lzma2Decode: lzma2Decode, LzmaDecoder: LzmaDecoder, RangeDecoder: RangeDecoder };
});
