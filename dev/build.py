#!/usr/bin/env python3
import pathlib, re

root = pathlib.Path(__file__).resolve().parent.parent
tpl = (root / 'dev' / 'template.html').read_text(encoding='utf-8')
core = (root / 'dev' / 'nasm-core.js').read_text(encoding='utf-8')
raw = tpl.replace('/*__NASM_CORE__*/', core)

def lead_tabs(m):
	s = m.group(0)
	tabs, rem = divmod(len(s), 4)
	return '\t' * tabs + (' ' * rem)

opt = re.sub(r'^(?:    )+ *', lead_tabs, raw, flags=re.M)
out = root / 'nasm-editor.html'
out.write_text(opt, encoding='utf-8')
print(f'Built {out.name}: {out.stat().st_size} bytes')
