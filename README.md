# NASM Editor

A single-file, offline x86-64 NASM-style assembler, ELF linker, terminal **and Unicorn WASM debugger**.
Open `index.html` directly in a browser — even from a USB stick via `file://` on another PC — with no server, no CDN, no install and no network access.

## Debugger (Unicorn Engine WASM)

Step 3 in the page loads the editor's code as `elf64`, links it, and runs the executable on a real x86-64 CPU emulator compiled to WebAssembly (embedded in `index.html` as self-contained JS+WASM, no `fetch()`):

- **Load & Debug** — assemble + link + load into Unicorn (`debug.elf` also appears in the Explorer)
- **Step** — execute one instruction, inspect registers / RIP bytes / stack / program output
- **Run** — continue until exit, breakpoint or instruction budget (500,000)
- **Breakpoints** — enter `_start`, a local label like `.loop` / `loop`, or a hex address like `0x401005`
- **stdin** — multiline field for `read` syscalls (e.g. the Echo example)
- Syscalls emulated: `read`, `write`, `brk`, `mmap`, `getpid`, `exit` / `exit_group`

## License

- **Editor (`index.html`, `dev/`)**: Copyright (C) 2026 TheCookieGod64 — **GPL-2.0-only** (`SPDX-License-Identifier: GPL-2.0-only`), full text in [`LICENSE`](LICENSE). (GPL-2.0-only because the bundled Unicorn WASM core is GPL-2.0-only.)
- **Unicorn Engine x86 WASM (`dev/unicorn_x86.js`)**: **GPL-2.0-only**, verbatim license and upstream source links in [`LICENSE-UNICORN`](LICENSE-UNICORN); upstream at <https://github.com/unicorn-engine/unicorn> and <https://github.com/AlexAltea/unicorn.js>.
- **NASM** (upstream inspiration): **BSD-2-Clause**, verbatim upstream notice in [`LICENSE-NASM`](LICENSE-NASM), source at <https://www.nasm.us/>.
- **GNU Binutils / ld** (upstream inspiration): **GPL-3.0-or-later**, source at <https://sourceware.org/binutils/>.

The assembler, linker and gcc link driver are original compact in-browser implementations (not binary distributions of upstream NASM or GNU ld). Upstream sources are referenced above; this website ships no release assets and has no releases — `index.html` is the site.

## Development

`index.html` is generated from `dev/template.html`, `dev/nasm-core.js`, `dev/unicorn_x86.js` and `dev/debugger.js`:

```sh
python3 dev/build.py
node dev/test-core.js
node dev/test-ui.js       # requires jsdom
node dev/test-debug.js    # requires jsdom; end-to-end Unicorn WASM tests
```

`dev/` is the readable Corresponding Source for `index.html`.
