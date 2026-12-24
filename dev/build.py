#!/usr/bin/env python3
import pathlib, re

root = pathlib.Path(__file__).resolve().parent.parent
tpl = (root / 'dev' / 'template.html').read_text(encoding='utf-8')
parts = {
    '/*__UNICORN_CORE__*/': (root / 'dev' / 'unicorn_x86.js').read_text(encoding='utf-8'),
    '/*__NASM_CORE__*/': (root / 'dev' / 'nasm-core.js').read_text(encoding='utf-8'),
    '/*__DEBUGGER__*/': (root / 'dev' / 'debugger.js').read_text(encoding='utf-8'),
}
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
