#!/usr/bin/env python3
import base64, json, pathlib, re

root = pathlib.Path(__file__).resolve().parent.parent
tpl = (root / 'dev' / 'template.html').read_text(encoding='utf-8')
tc = root / 'dev' / 'toolchain'
wasm_b64 = {
    name: base64.b64encode((tc / name).read_bytes()).decode('ascii')
    for name in ('nasm.wasm', 'ld.wasm', 'zstd.wasm', 'lzma2.wasm', 'as.wasm', 'uasm.wasm',
                 'musl-libc.a.zst', 'blinkenlib.wasm', 'fasm.x64')
}
def glue(name, wasm_name):
  text = (tc / name).read_text(encoding='utf-8')
  if text.startswith('#!'):
    text = text.split('\n', 1)[1]
  old = 'async function instantiateArrayBuffer(binaryFile,imports){try{var binary=await getWasmBinary(binaryFile);var instance=await WebAssembly.instantiate(binary,imports);return instance}'
  new = 'async function instantiateArrayBuffer(binaryFile,imports){try{var binary=Module["wasmBinary"]||await getWasmBinary(binaryFile);var instance=await WebAssembly.instantiate(Module["wasmModule"]||binary,imports);return instance}'
  assert old in text, 'instantiate pattern not found in ' + name
  text = text.replace(old, new)
  old2 = 'var thisProgram="./this.program";'
  new2 = 'var thisProgram=Module["programName"]||"./this.program";'
  assert old2 in text, 'thisProgram pattern not found in ' + name
  text = text.replace(old2, new2)
  old3 = 'return instantiateArrayBuffer(binaryFile,imports)}function getWasmImports'
  new3 = 'var __r=await instantiateArrayBuffer(binaryFile,imports);return __r.instance?__r:{module:Module["wasmBinary"],instance:__r}}function getWasmImports'
  assert old3 in text, 'instantiateAsync return pattern not found in ' + name
  text = text.replace(old3, new3)
  old4 = 'async function instantiateAsync(binary,binaryFile,imports){if(!binary&&!ENVIRONMENT_IS_NODE)try{'
  new4 = 'async function instantiateAsync(binary,binaryFile,imports){if(!binary&&!ENVIRONMENT_IS_NODE&&!Module["wasmBinary"])try{'
  assert old4 in text, 'instantiateAsync fetch pattern not found in ' + name
  return text.replace(old4, new4)

parts = {
    '/*__WASM_B64__*/': 'var WASM_B64 = ' + json.dumps(wasm_b64, separators=(',', ':')) + ';',
    '/*__NASM_EM__*/': glue('nasm.js', 'nasm.wasm'),
    '/*__LD_EM__*/': glue('ld.js', 'ld.wasm'),
    '/*__UNICORN_CORE__*/': (root / 'dev' / 'unicorn_x86.js').read_text(encoding='utf-8'),
    '/*__NASM_CORE__*/': (root / 'dev' / 'nasm-core.js').read_text(encoding='utf-8'),
    '/*__TOOLCHAIN_RUNNER__*/': (root / 'dev' / 'toolchain-runner.js').read_text(encoding='utf-8'),
    '/*__DEBUGGER__*/': (root / 'dev' / 'debugger.js').read_text(encoding='utf-8'),
    '/*__ZSTD_EM__*/': (root / 'dev' / 'zstd-em.js').read_text(encoding='utf-8'),
    '/*__LZMA2_EM__*/': (root / 'dev' / 'lzma2-em.js').read_text(encoding='utf-8'),
    '/*__AS_EM__*/': (root / 'dev' / 'toolchain' / 'as-em.js').read_text(encoding='utf-8'),
    '/*__UASM_EM__*/': (root / 'dev' / 'toolchain' / 'uasm-em.js').read_text(encoding='utf-8'),
    # Blink is the x86-64-linux emulator that runs the real, unmodified fasm.x64
    # ELF. Its Emscripten glue is a classic script (no import.meta / export).
    '/*__BLINK_EM__*/': (root / 'dev' / 'toolchain' / 'blinkenlib.js').read_text(encoding='utf-8'),
    '/*__BLINK_FASM__*/': (root / 'dev' / 'blink-fasm.js').read_text(encoding='utf-8'),
}
_blink_glue = parts['/*__BLINK_EM__*/']
assert 'var _scriptName = import.meta.url;' not in _blink_glue, 'blink glue still uses import.meta'
assert "new URL('blinkenlib.wasm', import.meta.url)" not in _blink_glue, 'blink glue still uses import.meta'
assert 'export default blinkenlib;' not in _blink_glue, 'blink glue must be a classic script'
raw = tpl
for marker, content in parts.items():
    assert marker in raw, 'missing marker ' + marker
    raw = raw.replace(marker, content)

def lead_tabs(m):
	s = m.group(0)
	tabs, rem = divmod(len(s), 4)
	return '\t' * tabs + (' ' * rem)

opt = re.sub(r'^(?:    )+ *', lead_tabs, raw, flags=re.M)
out = root / 'index.html'
out.write_text(opt, encoding='utf-8')
print(f'Built {out.name}: {out.stat().st_size} bytes')
