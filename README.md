# NASM Editor

A single-file, offline x86-64 NASM-style assembler, ELF linker and terminal playground.
Open `index.html` directly in a browser (or serve it as a static GitHub Pages site) — no server, no build step, no dependencies.

## License

- **Editor (`index.html`, `dev/`)**: Copyright (C) 2026 TheCookieGod64 — **GPL-3.0-only** (`SPDX-License-Identifier: GPL-3.0-only`). Full text in [`LICENSE`](LICENSE).
- **NASM** (upstream inspiration): **BSD-2-Clause**, verbatim upstream notice in [`LICENSE-NASM`](LICENSE-NASM), source at <https://www.nasm.us/>.
- **GNU Binutils / ld** (upstream inspiration): **GPL-3.0-or-later**, source at <https://sourceware.org/binutils/>.

The assembled/linked code here is an original, compact in-browser implementation of a NASM-compatible assembler and GNU-style linker, not a binary distribution of upstream NASM or GNU ld. Upstream sources are referenced above; this website ships no release assets and has no releases — `index.html` is the site.

## Development

`index.html` is generated from `dev/template.html` and `dev/nasm-core.js`:

```sh
python3 dev/build.py
node dev/test-core.js
node dev/test-ui.js       # requires jsdom
```

`dev/` is the readable Corresponding Source for `index.html`.
