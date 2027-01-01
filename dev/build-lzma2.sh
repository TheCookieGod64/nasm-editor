#!/usr/bin/env bash
# Build the LZMA2 decoder (7-Zip's LzmaDec/Lzma2Dec, public domain) to WebAssembly
# with emscripten. Produces dev/lzma2-em.js + dev/toolchain/lzma2.wasm, which
# build.py then base64-inlines into index.html (next to nasm/ld/zstd).
#
# Source: the official 7-Zip C sources (ip7z/7zip), downloaded into
# /home/user/lzma-sdk/C. Nothing prebuilt is trusted: we compile it ourselves.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"

SDK="${LZMA_SDK:-/home/user/lzma-sdk}"
C="$SDK/C"
# fetch the official 7-Zip C sources if they are not already present
if [ ! -f "$C/Lzma2Dec.c" ]; then
  echo "downloading 7-Zip LZMA sources into $C"
  mkdir -p "$C"
  for f in 7zTypes.h Alloc.c Alloc.h LzmaDec.c LzmaDec.h Lzma2Dec.c Lzma2Dec.h \
           LzFind.c LzFind.h Compiler.h Precomp.h; do
    curl -sSL -o "$C/$f" "https://raw.githubusercontent.com/ip7z/7zip/main/C/$f"
  done
fi

source ~/.emsdk/emsdk_env.sh >/dev/null 2>&1 || true

# 1. wrapper exposing the one-call Lzma2Decode
cat > "$SDK/lzma2_wrap.c" <<'C'
#include "Lzma2Dec.h"
#include "Alloc.h"

int lzma2_decode(unsigned char *dest, unsigned int destLen,
                 const unsigned char *src, unsigned int srcLen,
                 unsigned char prop, int finish) {
  ELzmaStatus status;
  SizeT dl = destLen, sl = srcLen;
  SRes res = Lzma2Decode(dest, &dl, src, &sl, prop,
                         finish ? LZMA_FINISH_END : LZMA_FINISH_ANY,
                         &status, &g_Alloc);
  if (res != SZ_OK) return -1;
  return (int)dl;
}
C

# 2. compile to wasm
emcc "$SDK/lzma2_wrap.c" "$C/Lzma2Dec.c" "$C/LzmaDec.c" "$C/Alloc.c" \
  -I "$C" -o "$SDK/lzma2_self.js" \
  -s EXPORTED_FUNCTIONS='["_lzma2_decode","_malloc","_free"]' \
  -s EXPORTED_RUNTIME_METHODS='["ccall","cwrap"]' \
  -s ALLOW_MEMORY_GROWTH=1 -s MODULARIZE=1 -s EXPORT_NAME='createLzma2Module' \
  -s FILESYSTEM=0 -O3 -flto

# 3. patch the glue: use Module.wasmBinary when present (the base64-inlined
#    case), expose the heap views on Module, and publish the factory globally
python3 - "$SDK/lzma2_self.js" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
s = p.read_text(encoding='utf-8')
s = s.replace(
  'async function getWasmBinary(binaryFile){if(true)try{return await readAsync(binaryFile)}catch{}return getBinarySync(binaryFile)}',
  'async function getWasmBinary(binaryFile){if(Module["wasmBinary"])return Module["wasmBinary"];if(true)try{return await readAsync(binaryFile)}catch{}return getBinarySync(binaryFile)}')
s = s.replace(
  'function updateMemoryViews(){if(HEAP8?.buffer?.resizable)return;var b=getMemoryBuffer();HEAP8=new Int8Array(b);HEAPU8=new Uint8Array(b)}',
  'function updateMemoryViews(){if(HEAP8?.buffer?.resizable)return;var b=getMemoryBuffer();Module["HEAP8"]=HEAP8=new Int8Array(b);Module["HEAPU8"]=HEAPU8=new Uint8Array(b)}')
s = s.replace(
  'if(typeof exports==="object"&&typeof module==="object"){module.exports=createLzma2Module;module.exports.default=createLzma2Module}else if(typeof define==="function"&&define["amd"])define([],()=>createLzma2Module);',
  'if(typeof exports==="object"&&typeof module==="object"){module.exports=createLzma2Module;module.exports.default=createLzma2Module}else if(typeof define==="function"&&define["amd"])define([],()=>createLzma2Module);globalThis.createLzma2Module=createLzma2Module;')
p.write_text(s, encoding='utf-8')
PY

# 4. install into the repo
cd "$HERE/.."
cp "$SDK/lzma2_self.wasm" dev/toolchain/lzma2.wasm
cp "$SDK/lzma2_self.js" dev/lzma2-em.js
echo "built dev/toolchain/lzma2.wasm ($(stat -c%s dev/toolchain/lzma2.wasm) bytes) + dev/lzma2-em.js"
echo "now run: python3 dev/build.py"
