#!/usr/bin/env bash
# Rebuild the FASM-in-Blink toolchain assets in dev/toolchain/.
#
# This is exactly the flow used to add FASM to the editor:
#   1. wget the official FASM tarball
#   2. untar it
#   3. install fasm.x64 inside Blink's (Emscripten) virtual filesystem
#      at /bin/fasm — see dev/blink-fasm.js, which writes the embedded
#      fasm.x64 into Blink's FS before running any guest program.
#
# The Blink WASM core is the prebuilt `blinkenlib.wasm` from
# robalb/x86-64-playground (jart/blink compiled as a C library with
# Emscripten). Its glue is patched into a classic inline <script>.
set -euo pipefail
cd "$(dirname "$0")/.."
TC=dev/toolchain
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

echo '== 1. wget the FASM binary =='
wget -q --show-progress -O "$TMP/fasm-1.73.35.tgz" https://flatassembler.net/fasm-1.73.35.tgz

echo '== 2. untar it =='
tar xzf "$TMP/fasm-1.73.35.tgz" -C "$TMP"

echo '== 3. put fasm.x64 in blink =='
cp "$TMP/fasm/fasm.x64" "$TC/fasm.x64"
chmod 755 "$TC/fasm.x64"
cp "$TMP/fasm/license.txt" LICENSE-FASM
file "$TC/fasm.x64"

echo '== Blink x86-64 emulator (WASM) =='
if [ ! -d "$TMP/x86-64-playground" ]; then
  git clone --depth 1 https://github.com/robalb/x86-64-playground.git "$TMP/x86-64-playground" >/dev/null 2>&1
fi
cp "$TMP/x86-64-playground/webapp/src/assets/blinkenlib.wasm" "$TC/blinkenlib.wasm"
cp "$TMP/x86-64-playground/webapp/src/assets/blinkenlib.js" "$TC/blinkenlib.js"

echo '== patch the Emscripten glue for a classic inline script =='
python3 - "$TC/blinkenlib.js" <<'PY'
import pathlib, sys
p = pathlib.Path(sys.argv[1])
s = p.read_text(encoding='utf-8')
assert 'var _scriptName = import.meta.url;' in s
s = s.replace('var _scriptName = import.meta.url;', 'var _scriptName = "blinkenlib.js";')
old = "return new URL('blinkenlib.wasm', import.meta.url).href;"
assert old in s
s = s.replace(old, 'return "blinkenlib.wasm";')
assert 'export default blinkenlib;' in s
s = s.replace('export default blinkenlib;', 'var BlinkenlibModule = blinkenlib;')
header = '''/* Blink x86-64-linux emulator compiled to WebAssembly, Emscripten glue.
 * Upstream: https://github.com/jart/blink (ISC), WASM library port:
 * https://github.com/robalb/blink (libblink branch) and
 * https://github.com/robalb/x86-64-playground (ISC).
 *
 * Single-file patch (see dev/setup-blink-fasm.sh):
 *  - `import.meta.url` -> plain string (this is a classic inline <script>)
 *  - `export default blinkenlib` -> `var BlinkenlibModule` (no ES module)
 * The .wasm is supplied as Module.wasmBinary from WASM_B64, so no fetch().
 */
'''
p.write_text(header + s, encoding='utf-8')
PY

echo '== done: python3 dev/build.py inlines both into index.html =='
