#!/usr/bin/env bash
# Build the zstd codec to WebAssembly, from the official facebook/zstd source,
# with emscripten. Produces dev/zstd-em.js + dev/toolchain/zstd.wasm, which
# build.py then base64-inlines into index.html (next to nasm/ld/unicorn).
#
# Both directions are built (compress + decompress): the workspace is exported
# as a zstd frame and imported back. The wasm is ~400KB.
#
# Requires: emscripten (emcc) on PATH. If you don't have it:
#   git clone https://github.com/emscripten-core/emsdk.git ~/.emsdk
#   cd ~/.emsdk && ./emsdk install latest && ./emsdk activate latest
#   source ~/.emsdk/emsdk_env.sh
set -euo pipefail
cd "$(dirname "$0")/.."

ZSTD_VERSION="1.5.6"
SRC="zstd-${ZSTD_VERSION}"
TARBALL="zstd-${ZSTD_VERSION}.tar.gz"

# 1. fetch the official source
if [ ! -d "$SRC" ]; then
  echo "downloading zstd ${ZSTD_VERSION} ..."
  curl -sL "https://github.com/facebook/zstd/releases/download/v${ZSTD_VERSION}/${TARBALL}" -o "$TARBALL"
  tar xzf "$TARBALL"
fi

# 2. generate the single-file library amalgamation (compress + decompress)
cd "$SRC/build/single_file_libs"
python3 combine.py -r ../../lib -x legacy/zstd_legacy.h -o zstd_full.c zstd-in.c

# 3. write the minimal C wrapper (compress + decompress)
cat > zstd_wrap.c <<'C'
#include <stdlib.h>
#include <stddef.h>
#define ZSTD_STATIC_LINKING_ONLY
#include "zstd.h"
unsigned long zstd_decompress_buf(const void* src, size_t srcSize, void* dst, size_t dstCapacity) {
  return (unsigned long)ZSTD_decompress(dst, dstCapacity, src, srcSize);
}
unsigned long long zstd_frame_content_size(const void* src, size_t srcSize) {
  return (unsigned long long)ZSTD_getFrameContentSize(src, srcSize);
}
int zstd_is_error(unsigned long code) { return ZSTD_isError((size_t)code); }
unsigned long zstd_compress_buf(const void* src, size_t srcSize, void* dst, size_t dstCapacity, int level) {
  return (unsigned long)ZSTD_compress(dst, dstCapacity, src, srcSize, level);
}
size_t zstd_compress_bound(size_t srcSize) { return ZSTD_compressBound(srcSize); }
C

# 4. compile to wasm: MODULARIZE so it is a factory, FILESYSTEM=0 to stay lean,
#    ALLOW_MEMORY_GROWTH so big frames fit
emcc zstd_wrap.c zstd_full.c -o zstd_self.js -I ../../lib \
  -s EXPORTED_FUNCTIONS='["_zstd_decompress_buf","_zstd_frame_content_size","_zstd_is_error","_zstd_compress_buf","_zstd_compress_bound","_malloc","_free"]' \
  -s EXPORTED_RUNTIME_METHODS='["ccall","cwrap"]' \
  -s ALLOW_MEMORY_GROWTH=1 -s MODULARIZE=1 -s EXPORT_NAME='createZstdModule' \
  -s FILESYSTEM=0 -O3 -flto

# 5. patch the glue: use Module.wasmBinary when present (the base64-inlined
#    case), expose the heap views on Module, and publish the factory globally
python3 - <<'PY'
import pathlib
p = pathlib.Path('zstd_self.js')
s = p.read_text(encoding='utf-8')
s = s.replace(
  'async function getWasmBinary(binaryFile){if(true)try{return await readAsync(binaryFile)}catch{}return getBinarySync(binaryFile)}',
  'async function getWasmBinary(binaryFile){if(Module["wasmBinary"])return Module["wasmBinary"];if(true)try{return await readAsync(binaryFile)}catch{}return getBinarySync(binaryFile)}')
s = s.replace(
  'function updateMemoryViews(){if(HEAP8?.buffer?.resizable)return;var b=getMemoryBuffer();HEAP8=new Int8Array(b);HEAPU8=new Uint8Array(b)}',
  'function updateMemoryViews(){if(HEAP8?.buffer?.resizable)return;var b=getMemoryBuffer();Module["HEAP8"]=HEAP8=new Int8Array(b);Module["HEAPU8"]=HEAPU8=new Uint8Array(b)}')
s = s.replace(
  'if(typeof exports==="object"&&typeof module==="object"){module.exports=createZstdModule;module.exports.default=createZstdModule}else if(typeof define==="function"&&define["amd"])define([],()=>createZstdModule);',
  'if(typeof exports==="object"&&typeof module==="object"){module.exports=createZstdModule;module.exports.default=createZstdModule}else if(typeof define==="function"&&define["amd"])define([],()=>createZstdModule);globalThis.createZstdModule=createZstdModule;')
p.write_text(s, encoding='utf-8')
PY

# 6. install into the repo
cd "$(dirname "$0")/.."
cp "$SRC/build/single_file_libs/zstd_self.wasm" dev/toolchain/zstd.wasm
cp "$SRC/build/single_file_libs/zstd_self.js" dev/zstd-em.js
echo "built dev/toolchain/zstd.wasm ($(stat -c%s dev/toolchain/zstd.wasm) bytes) + dev/zstd-em.js"
echo "now run: python3 dev/build.py"
