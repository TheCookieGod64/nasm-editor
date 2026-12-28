# NASM Editor

A single-file, offline x86-64 editor with **real NASM 3.02 + GNU ld 2.44 compiled to WebAssembly**, a terminal, and a **Unicorn Engine x86-64 WASM debugger**.
Open `index.html` directly in a browser — even from a USB stick via `file://` on another PC — with no server, no CDN, no install and no network access.

The WASM modules (and Unicorn) are embedded as base64 in `index.html` and instantiated from memory; there is no `fetch()`, no external `.wasm`, and no `<script src>` / `<link href>`.

Full upstream NASM syntax works, including `%macro`, `%%` macro-local labels, `%include`, `%define`, `%if` / `%ifstr`, conditionals, `equ`, `times`, macros, and all supported output formats (`elf64`, `elf32`, `bin`, …). The workspace files are synchronized with each Emscripten virtual filesystem before every `nasm` / `ld` / `gcc` command, and all outputs are copied back into the Explorer.

## Workspace

Files live in the Explorer. **⇪ Import** (or drag & drop onto the Explorer card) pulls existing files off your PC into the workspace, and **✎ Rename**, the `F2` key or double-clicking a file name renames one — Enter commits, Escape cancels. The file open in the editor is tracked separately from the *Input file* field of step 1: that field is only an argument of the `nasm` command, so editing it never creates or renames workspace files.

The terminal sits directly under the editor and follows the bottom of its output while you are at the bottom; scrolling up detaches it so you can read back without being yanked down.

## Debugger (Unicorn Engine WASM)

Step 3 assembles the editor's code with real NASM WASM (`-f elf64`), links it with real GNU ld WASM, and runs the resulting ELF on a real x86-64 CPU emulator compiled to WebAssembly:

- **Load & Debug** — assemble + link + load into Unicorn (`debug.elf` also appears in the Explorer)
- **Step** — execute one instruction, inspect registers / RIP bytes / stack / program output
- **Run** — continue until exit, breakpoint or instruction budget (500,000)
- **Breakpoints** — enter `_start`, a local label like `.loop` / `loop`, or a hex address like `0x401005`
- **stdin** — multiline field for `read` syscalls (e.g. the Echo example)
- Syscalls emulated: `read`, `write`, `brk`, `mmap`, `getpid`, `exit` / `exit_group`

## License

- **Editor (`index.html`, `dev/`)**: Copyright (C) 2026 TheCookieGod64 — **GPL-2.0-only** (`SPDX-License-Identifier: GPL-2.0-only`), full text in [`LICENSE`](LICENSE). (GPL-2.0-only because the bundled Unicorn WASM core is GPL-2.0-only. Each embedded upstream WASM program is invoked as a separate executable via its JS API.)
- **NASM 3.02 WASM (`dev/toolchain/nasm.{js,wasm}`)**: **BSD-2-Clause**, upstream notice in [`LICENSE-NASM`](LICENSE-NASM), source at <https://www.nasm.us/>.
- **GNU ld 2.44 WASM (`dev/toolchain/ld.{js,wasm}`)**: **GPL-3.0-or-later**, full text in [`LICENSE-LD`](LICENSE-LD), source at <https://sourceware.org/binutils/>.
- **Unicorn Engine x86 WASM (`dev/unicorn_x86.js`)**: **GPL-2.0-only**, verbatim license and upstream source links in [`LICENSE-UNICORN`](LICENSE-UNICORN); upstream at <https://github.com/unicorn-engine/unicorn> and <https://github.com/AlexAltea/unicorn.js>.

This website ships no release assets and has no releases — `index.html` is the site.

## Development

`index.html` is generated from `dev/template.html`, `dev/build.py`, `dev/toolchain/*`, `dev/unicorn_x86.js`, `dev/nasm-core.js`, `dev/toolchain-runner.js` and `dev/debugger.js`:

```sh
python3 dev/build.py
node dev/test-core.js
node dev/test-ui.js       # requires jsdom
node dev/test-workspace.js # requires jsdom; rename / import / layout
node dev/test-debug.js    # requires jsdom; end-to-end NASM+ld+Unicorn WASM tests
```

`dev/` is the readable Corresponding Source for `index.html`.
