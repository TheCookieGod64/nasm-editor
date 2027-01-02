# NASM Editor

A single-file, offline x86-64 editor with **four assemblers** (NASM, GNU AS, UASM, and **FASM inside the Blink x86-64-linux emulator**) + **GNU ld** + **musl libc** — all running in WebAssembly — a terminal, and a **Unicorn Engine x86-64 WASM debugger**.
Open `index.html` directly in a browser — even from a USB stick via `file://` on another PC — with no server, no CDN, no install and no network access.

The WASM modules (and Unicorn) are embedded as base64 in `index.html` and instantiated from memory; there is no `fetch()`, no external `.wasm`, and no `<script src>` / `<link href>`.

Full upstream NASM syntax works, including `%macro`, `%%` macro-local labels, `%include`, `%define`, `%if` / `%ifstr`, conditionals, `equ`, `times`, macros, and all supported output formats (`elf64`, `elf32`, `bin`, …). **GNU AS** accepts standard AT&T syntax, and **UASM** is MASM-compatible with full AVX-512 encoding. The workspace files are synchronized with each Emscripten virtual filesystem before every command, and all outputs are copied back into the Explorer.

## Tiling layout

Every panel is a window in a CSS-grid tiling deck — Explorer, Editor, Terminal, Calculator, and the three build steps. Slots are declared with `grid-template-areas`, so two windows can never overlap and nothing nests: the grid makes it impossible by construction.

Press **✥ Edit layout** (or `E`) to turn on edit mode. Title bars become grab handles; drag one and drop it on another window and the two **swap slots**, then wobble into their new size. `Escape` leaves edit mode, **↺ Reset** restores the default arrangement. The layout is saved to `localStorage` and restored on the next load. Dragging a window leaves the grid intact — it is moved with a transform, so nothing else shifts while you drag.

## Workspace

Files live in the Explorer. **⇪ Import** (or drag & drop onto the Explorer) pulls existing files off your PC into the workspace, and **✎ Rename**, the `F2` key or double-clicking a file name renames one — Enter commits, Escape cancels. The file open in the editor is tracked separately from the *Input file* field of step 1: that field is only an argument of the `nasm` command, so editing it never creates or renames workspace files.

The dedicated **Archive** window holds the archive buttons: **⇩ ZIP** exports the workspace as `workspace.zip` (deflate, with an archive comment). **⇩ zstd** exports it as `workspace.tar.zst` — a ustar tar compressed with zstd, straight off a USB stick, no server needed. **⇧ Import** (or dropping an archive onto the Explorer) opens **`.zip`, `.zst` and `.7z`** back into the workspace; gz, xz and bare tar are rejected by design. Imported files land next to the existing ones and overwrite duplicates silently. Both archives carry the comment `; exported with mercy from nasm-editor. get 7-zip next time, baka.` — as the ZIP archive comment and as a zstd skippable frame in front of the tar.zst. zstd is a real WebAssembly build — the official `facebook/zstd` v1.5.6 single-file library (compress **and** decompress) compiled with emscripten (`dev/build-zstd.sh`). LZMA2 comes from the official 7-Zip C sources (`LzmaDec`/`Lzma2Dec`), likewise compiled by us with emscripten (`dev/build-lzma2.sh`). Both are base64-inlined into `index.html` next to nasm/ld/unicorn. The tar writer/reader, the deflate encoder and the 7z container parser are hand-written (inline in `dev/template.html`, no dependencies).

The **whole workspace** — every file, its bytes and the file that is open — is saved to **IndexedDB** (`nasm-editor` / store `workspace` / key `current`) about 700 ms after any change, and restored on the next load. A refresh no longer drops your `.inc` files or reopens `main.asm`. Where IndexedDB is unavailable (Chrome on `file://`), a text-only `localStorage` fallback keeps the source files alive.

The terminal follows the bottom of its output while you are at the bottom; scrolling up detaches it so you can read back without being yanked down.

## Calculator — ASCII ↔ HEX ↔ BINARY

One window, three tabs, three tables, written from scratch with no dependencies. Type in any tab and the other two recalculate live:

| Tab | Accepts | Copy gives |
| --- | --- | --- |
| ASCII | any text (UTF-8 encoded) | the text |
| HEX | `0x41, 0x42` · `4142` · `41 42` | `0x41, 0x42` |
| BINARY | `0100_0001b, 0100_0010b` · `0100000101000010` · `0b01000001` | `0100_0001b, 0100_0010b` |

Hex is `0x` + two uppercase digits, separated by `", "`. One binary byte is `0100_0001b` — an underscore between the nibbles and a trailing `b` that belongs to the byte, not to the separator — and bytes join with `", "`. Each tab also has a byte-by-byte table and its own **Copy** button.

Both eggs are matched on the **parsed byte sequence**, so they fire from any of the three tabs: `dih` / `0x64, 0x69, 0x68` / `0110_0100b, 0110_1001b, 0110_1000b`, and `0` / `0x30` / `0011_0000b`.

They are announced over the window's own message channel rather than touching the DOM, so anything can listen for them:

```js
window.addEventListener('message', e => {
  if (e.data && e.data.source === 'nasm-editor/egg') console.log(e.data.msg, e.data.bytes);
});
```

Both eggs raise a real OS notification through the `Notification` API — `Noice` and `Baka!` as the title, the matched bytes as the body. Permission is requested on the first interaction with the calculator window, because browsers only show the prompt from a user gesture. If permission is denied, unsupported, or blocked by the embedding page's permissions policy, the same text falls back to an in-page toast.

`Noice` sends the notification and the calculator carries on. `Baka!` saves the workspace, layout, terminal history and calculator state, sends its notification, and then empties the tab.

`window.close()` is deliberately not used: it is only honoured for windows a script opened itself, and every browser refuses to close a tab the user navigated to. Instead the tab is emptied in place with `document.open()` / `write()` / `close()` and then moved to `about:blank`. That needs no permission and works even when the navigation is blocked — a sandboxed iframe, for instance. The dump is written first, so hitting Back restores everything.

## Debugger (Unicorn Engine WASM)

Step 3 assembles the editor's code with real NASM WASM (`-f elf64`), links it with real GNU ld WASM, and runs the resulting ELF on a real x86-64 CPU emulator compiled to WebAssembly:

- **Load & Debug** — assemble + link + load into Unicorn (`debug.elf` also appears in the Explorer)
- **Step** — execute one instruction, inspect registers / RIP bytes / stack / program output
- **Run** — continue until exit, breakpoint or instruction budget (500,000)
- **Breakpoints** — enter `_start`, a local label like `.loop` / `loop`, or a hex address like `0x401005`
- **stdin** — multiline field for `read` syscalls (e.g. the Echo example)
- Syscalls emulated: `read`, `write`, `writev` (musl stdio), `ioctl` (isatty), `brk`, `mmap`, `getpid`, `exit` / `exit_group`

## Assemblers & libc

The editor ships **four assemblers** and a **C library**, all compiled to WebAssembly and embedded in `index.html`:

| Tool | Syntax | WASM source |
|------|--------|-------------|
| **NASM 3.02** | Intel, `%macro` / `%%` locals / `%include` | `dev/toolchain/nasm.{js,wasm}` |
| **GNU AS 2.42** (gas) | AT&T, `.section` / `.globl` / `.byte` | `dev/toolchain/as.{js,wasm}` |
| **UASM 2.63** | MASM-compatible, AVX-512, OOP macros | `dev/toolchain/uasm.{js,wasm}` |
| **Blink (jart/blink) WASM + fasm.x64 1.73.35** | FASM Intel, `format`/`include`/macros in-source | `dev/toolchain/blinkenlib.{js,wasm}`, `dev/toolchain/fasm.x64` |
| **musl 1.2.5** | C library (2.5 MB archive, zstd-compressed) | `dev/toolchain/musl-libc.a.zst` |

Every assembler is a **real command in the terminal** as well as a dropdown option (no rewriting, no shims):

```
nasm -f elf64 main.asm -o main.o
as main.s -o main.o                 # GNU AS, AT&T syntax
uasm -elf64 -Fo main.o main.asm    # UASM, MASM syntax; -elf64 is needed for GNU ld
fasm main.asm program              # FASM inside the Blink emulator
ld -static -o program main.o -lc   # GNU ld + embedded musl libc
```

The dropdown generates the same commands: UASM gets `-elf64` and `-Fo <output>` **before** the source (UASM defaults to OMF, which `ld` cannot link; `/Fo` is a Windows-only option), GNU AS gets `-o <output>`. `dev/toolchain-runner.js` runs NASM/ld/GNU AS/UASM through one shared sync → `callMain` → collect loop over each module's Emscripten filesystem; GNU AS and UASM need a **fresh instance per command** because their `main()` exits the runtime, so the glue is instantiated with `noInitialRun: true` each time.

All linking goes through **GNU `ld -static`** — no gcc, no driver shim, no dynamic linking. The compile step has a dropdown to pick which assembler produced the object.

## Locked static linking + the real musl libc

The **Link** wrapper is deliberately not configurable: the linker `<select>` is disabled with one option (`ld -static (musl libc)`), `-static` is hardcoded into `buildLinkCmd()`, and the FLAGS field is filtered by `safeLinkFlags()` so `-Bdynamic`, `-call_shared`, `-shared`, `-pie`, `-dy` and `-dynamic-linker …` cannot turn dynamic linking back on. The generated command is always of the form:

```
$ ld -static main.o -o program -lc [safe flags]
```

`-lc` is what makes musl real rather than decorative. `dev/toolchain/musl-libc.a.zst` (musl 1.2.5, 2.5 MB `libc.a`, 1345 members) is base64-inlined by `dev/build.py`, decompressed once through the embedded zstd WASM by `ensureMusl()`, and installed by `installMusl()` in `dev/toolchain-runner.js` at `/lib/libc.a` — one of the `SEARCH_DIR`s compiled into `ld.wasm` — before *every* `ld` run. So a source with `extern printf` / `call printf` links against real musl `printf`, producing a static `EXEC` ELF with no `PT_INTERP` and no dynamic section. Objects that reference no libc symbols pull in no members, so the ordinary syscall-only examples are unchanged.

`/lib/libc.a` is installed for terminal `ld` runs too, so `ld main.o -o program -lc` works there. **Only the terminal is unlocked**: a command you type goes straight through `runCmd()` → `runWasmTool()` with no rewriting, so you can link however you like if you explicitly type it. There is no `gcc` command and no `gccToLd` compatibility shim — typing `gcc` gives `command not found`. If you want something beyond `nasm` / `as` / `uasm` / `fasm` / `ld`, write it yourself. `dev/test-musl-static.js` verifies the lock, the stripped flags, and the resulting static musl binary actually running.

So yes, `extern printf` works in NASM. Paste this, press **Compile with NASM**, then **Link** (or **Load & Debug** in step 3):

```asm
extern printf
global _start
section .data
msg db "hi from libc %d", 10, 0
section .text
_start:
  mov esi, 42
  mov rdi, msg
  xor eax, eax          ; SysV varargs: no vector registers used
  call printf
  mov eax, 60
  xor edi, edi
  syscall
```

There is no gcc and no `crt` wrapper, so `_start` is the real entry point: keep the SysV AMD64 ABI yourself (16-byte stack alignment before `call`, `al` = number of XMM registers for varargs). libc functions that need libc startup (`__libc_start_main`, TLS, `atexit`, full `malloc`-heavy stdio paths) may not work from a bare `_start` — plain `printf`, `strlen`, `memcpy`, `snprintf` etc. do. Step 3 (Unicorn WASM debugger) uses the same `ld -static ... -lc` link and emulates musl's `writev` (20) and `ioctl` (16) syscalls, so `printf` output shows up in the debugger too.

> **albert check:** four assemblers (`nasm`, `as`, `uasm`, `fasm`) + musl `libc.a` + GNU `ld` + Blink + a Unicorn x86-64 CPU debugger, all in one HTML file. no server. no CDN. no install. still compiles. still links. still debugs.

## Albert check (in the page itself)

`index.html` contains the **Albert check** comparison card (`<div class="card roast">` in `dev/template.html`), and it lists what this file actually ships: **four real assemblers** (`nasm`, `as` / GNU AS, `uasm`, `fasm` via Blink) as dropdown options *and* real terminal commands, plus **musl 1.2.5 `libc.a`** (2.5 MB, 1345 members, zstd-compressed in the HTML, unpacked by embedded zstd WASM at `/lib/libc.a` and inside Blink's FS). It calls out `ld -static ... -lc`, `extern printf` linking against real musl `printf`, no `PT_INTERP`, no dynamic section and no gcc, plus the Unicorn WASM debugger and Blink's `/workspace` cwd synced with IndexedDB. The score line reads **Playgrounds 0 — 4 assemblers + 1 libc + 1 html file**. `dev/test-ui.js` asserts this text on `index.html` itself so the card cannot go stale again.

## FASM through Blink

FASM is the odd one out: rather than recompiling it to WASM, the editor boots **Blink** — Justine Tunney's tiny x86-64-linux user-mode emulator (<https://github.com/jart/blink>) compiled to WebAssembly as a C library — with the **official `fasm.x64`** static ELF installed in Blink's virtual filesystem at `/bin/fasm`. Blink interprets the real, unmodified x86-64 binary on an emulated CPU inside the tab. No server, no `fetch()`, no network: `blinkenlib.wasm` and `fasm.x64` are base64-inlined by `dev/build.py`.

**Blink boots when the website starts** and stays alive in the background for the whole session (one instance). Its cwd is `/workspace`, declared in the guest's `/root/.bash_profile` (`cd /workspace`) and applied at boot. The **musl 1.2.5 `libc.a` is installed inside Blink** at `/lib/libc.a` and `/usr/lib/libc.a` at boot (the same decompressed bytes ld uses), so the emulator's filesystem has a real C library available. Boot also installs `/bin/fasm` (chmod 0777).

**Command handling is deliberately dumb.** If the first thing you type is `fasm`, the *whole typed string is stored and handed to Blink verbatim*: no trimming, no rewriting, no parsing, no validation, no default input file, no default output file, no flag handling. `/bin/fasm` is only the guest executable Blink loads (its `progname`); the command-line string itself is untouched, and `/workspace` is the cwd so relative names resolve. A bare `fasm` therefore prints FASM's own usage instead of trying to assemble some assumed `main.asm`:

```
$ fasm
flat assembler  version 1.73.35
usage: fasm <source> [output]
```

Anything you type works as a string, in any order FASM accepts:

```
fasm main.asm program
fasm -m 32768 main.asm other.bin
fasm main.asm program -d NAME=1 -s symbols.txt
```

Before each command the editor's files are synced into Blink's `/workspace` (so `include 'greet.inc'`, macros and multi-file projects work). After it, the files Blink produced are detected and copied into the Explorer, and **auto-downloaded**. **Both sides are the same root.** IndexedDB has no cwd of its own — it stores the editor's flat file map, and that map *is* Blink's `/workspace`. At boot it is mirrored into Blink (and again after the IndexedDB workspace is restored); every workspace save mirrors it again, before every command `/workspace` is rebuilt from the map, and afterwards everything in `/workspace` is copied back into the map and persisted to IndexedDB, so assembled files survive a reload. Mirrors and guest runs are serialized so a save can never rewrite `/workspace` mid-command. This path does not go through `afterCmd()`: no generic command checks, nothing looking at the string. The **Assemble with FASM** button and the `FASM (via Blink emulator)` dropdown option simply build an explicit string like `fasm main.asm program` and hand it to the same path.

**Does FASM work with musl?** Yes. FASM itself is an assembler (it does not link libc), but it can emit an ELF64 object with `extrn printf`; `ld -static -o program fasmobj.o -lc` then links that object against real musl `printf`. `dev/test-all-assemblers.js` proves it: the linked static ELF contains `T printf`, has no dynamic section, and runs natively printing `hi from fasm+libc 42`. musl `libc.a` is also physically present inside Blink's own FS at `/lib/libc.a`.

FASM chooses its output format with the `format` directive in the source (`format ELF64 executable 3`, `format ELF64`, `format binary`, …), so the *Format* dropdown is disabled for it and the button's default output is `program`, not `main.o`. `dev/blink-fasm.js` holds the boot/sync/run/collect loop; `dev/setup-blink-fasm.sh` reproduces fetching the assets:

```sh
wget https://flatassembler.net/fasm-1.73.35.tgz
tar xzf fasm-1.73.35.tgz
cp fasm/fasm.x64 dev/toolchain/fasm.x64      # installed at /bin/fasm inside Blink
```

## License

- **Editor (`index.html`, `dev/`)**: Copyright (C) 2026 TheCookieGod64 — **GPL-2.0-only** (`SPDX-License-Identifier: GPL-2.0-only`), full text in [`LICENSE`](LICENSE). (GPL-2.0-only because the bundled Unicorn WASM core is GPL-2.0-only. Each embedded upstream WASM program is invoked as a separate executable via its JS API.)
- **NASM 3.02 WASM (`dev/toolchain/nasm.{js,wasm}`)**: **BSD-2-Clause**, upstream notice in [`LICENSE-NASM`](LICENSE-NASM), source at <https://www.nasm.us/>.
- **GNU ld 2.44 WASM (`dev/toolchain/ld.{js,wasm}`)**: **GPL-3.0-or-later**, full text in [`LICENSE-LD`](LICENSE-LD), source at <https://sourceware.org/binutils/>.
- **GNU AS 2.42 WASM (`dev/toolchain/as.{js,wasm}`)**: **GPL-3.0-or-later**, same source as `ld`, built from `binutils-2.42/gas`.
- **UASM 2.63 WASM (`dev/toolchain/uasm.{js,wasm}`)**: **Sybase Open Watcom Public License**, source at <https://github.com/Terraspace/UASM>.
- **musl 1.2.5 (`dev/toolchain/musl-libc.a.zst`)**: **MIT**, source at <https://musl.libc.org/>.
- **Unicorn Engine x86 WASM (`dev/unicorn_x86.js`)**: **GPL-2.0-only**, verbatim license and upstream source links in [`LICENSE-UNICORN`](LICENSE-UNICORN); upstream at <https://github.com/unicorn-engine/unicorn> and <https://github.com/AlexAltea/unicorn.js>.
- **Blink x86-64-linux emulator WASM (`dev/toolchain/blinkenlib.{js,wasm}`)**: **ISC**, text in [`LICENSE-BLINK`](LICENSE-BLINK); upstream at <https://github.com/jart/blink>, WASM library port <https://github.com/robalb/blink>, prebuilt in <https://github.com/robalb/x86-64-playground>.
- **flat assembler 1.73.35 (`dev/toolchain/fasm.x64`)**: **flat assembler license**, verbatim in [`LICENSE-FASM`](LICENSE-FASM); upstream at <https://flatassembler.net/>. Its license terms cannot be changed by redistribution; the binary is embedded as-is and invoked as a separate executable by Blink.

This website ships no release assets and has no releases — `index.html` is the site.

## Development

`index.html` is generated from `dev/template.html`, `dev/build.py`, `dev/toolchain/*`, `dev/unicorn_x86.js`, `dev/nasm-core.js`, `dev/toolchain-runner.js`, `dev/blink-fasm.js` and `dev/debugger.js`:

```sh
python3 dev/build.py
node dev/test-core.js
node dev/test-ui.js       # requires jsdom
node dev/test-workspace.js # requires jsdom; rename / import / layout
node dev/test-deck.js     # requires jsdom; tiling deck + calculator + crash
node dev/test-debug.js    # requires jsdom; end-to-end NASM+ld+Unicorn WASM tests
node dev/test-archive.js  # requires jsdom; zip / tar / gzip + Explorer ZIP/Unzip
node dev/test-zstd-wasm.js # the self-built zstd WASM decompressor (Node; needs WebAssembly)
node dev/test-zip.js       # ZIP export/import round-trip + archive comment (reads index.html)
node dev/test-import.js    # end-to-end zip / zstd / 7z import through the built index.html
node dev/test-blink-fasm.js # real blinkenlib.wasm + fasm.x64 end-to-end (Node; needs WebAssembly)
node dev/test-browser-fasm.js # real Chromium: the button → blink → workspace → download (needs playwright)
node dev/test-musl-static.js  # locked ld -static wrapper + real musl libc link (needs jsdom, nm, readelf)
node dev/test-all-assemblers.js # all four assemblers as commands + dropdown, linked with ld (needs jsdom)
bash dev/setup-blink-fasm.sh # re-fetch the FASM tarball + Blink WASM assets (wget, tar)
```

`dev/` is the readable Corresponding Source for `index.html`.
