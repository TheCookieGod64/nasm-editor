// Workspace tests: the "typing in the Input file field spawns one file per
// character" regression, rename (button / F2 / explorer), import, and the
// terminal's position in the layout. No WASM needed, so this runs fast.
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true });
const { window } = dom;
const { document } = window;
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x === undefined ? '' : x); } };
const $ = id => document.getElementById(id);
const tick = (ms) => new Promise(r => setTimeout(r, ms || 120));
async function click(el, ms) { el.click(); await tick(ms); }
function type(el, v) { el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); }
function key(el, k) { el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); }
function names() { $('refreshBtn').click(); return Array.from($('filelist').querySelectorAll('.fname2')).map(e => e.textContent); }
function rowFor(n) { return Array.from($('filelist').children).find(li => li.textContent.indexOf(n) >= 0); }
function termText() { return $('term').textContent; }
const REN = '\u270e';

setTimeout(async () => {
  try {
    check('core loaded', !!window.NasmCore);
    check('rename button exists', !!$('renameBtn'));
    check('import button exists', !!$('importBtn'));
    check('hidden file input exists', !!$('importInput') && $('importInput').multiple === true);

    // ---- the reported bug: typing in #infile must not create/rename files ----
    type($('infile'), 'm');
    type($('infile'), 'ma');
    type($('infile'), 'main.asm');
    await tick();
    let ws = names();
    check('typing in Input file creates no files', ws.length === 1 && ws[0] === 'main.asm', JSON.stringify(ws));
    check('typing in Input file does not rename the open file', $('fname').textContent === 'main.asm', $('fname').textContent);
    check('command preview follows the field', $('cmdpreview').textContent === '$ nasm -f elf64 main.asm -o main.o', $('cmdpreview').textContent);
    type($('infile'), 'other.asm');
    await tick();
    check('a brand new name in Input file is not materialised', names().length === 1, JSON.stringify(names()));
    check('preview still shows the typed argument', $('cmdpreview').textContent.indexOf('other.asm') >= 0, $('cmdpreview').textContent);
    $('infile').dispatchEvent(new window.Event('change'));
    await tick();
    check('change on an unknown name leaves the workspace alone', names().length === 1, JSON.stringify(names()));
    type($('infile'), 'main.asm');
    $('infile').dispatchEvent(new window.Event('change'));
    await tick();

    // ---- rename via the Rename button ----
    $('editor').value = 'global _start\n';
    $('editor').dispatchEvent(new window.Event('input'));
    await click($('renameBtn'));
    let ri = document.querySelector('.rename-in');
    check('Rename button opens an inline input', !!ri && ri.value === 'main.asm', ri && ri.value);
    type(ri, 'kernel.asm');
    key(ri, 'Enter');
    await tick();
    check('rename applied to the workspace', names().length === 1 && names()[0] === 'kernel.asm', JSON.stringify(names()));
    check('rename updates the editor bar', $('fname').textContent === 'kernel.asm', $('fname').textContent);
    check('rename updates the compile input field', $('infile').value === 'kernel.asm', $('infile').value);
    check('rename follows the derived output name', $('outfile').value === 'kernel.o', $('outfile').value);
    check('rename keeps the editor contents', $('editor').value === 'global _start\n', JSON.stringify($('editor').value));
    check('inline input is gone', !document.querySelector('.rename-in'));
    check('rename logged', termText().indexOf('renamed main.asm -> kernel.asm') >= 0, termText().slice(-200));

    // ---- rename via F2 ----
    key(document, 'F2');
    await tick();
    ri = document.querySelector('.rename-in');
    check('F2 opens the inline input', !!ri && ri.value === 'kernel.asm', ri && ri.value);
    type(ri, 'boot.asm');
    key(ri, 'Enter');
    await tick();
    check('F2 rename works', names()[0] === 'boot.asm' && $('infile').value === 'boot.asm', JSON.stringify(names()));

    // ---- Escape cancels ----
    key(document, 'F2');
    await tick();
    ri = document.querySelector('.rename-in');
    type(ri, 'nope.asm');
    key(ri, 'Escape');
    await tick();
    check('Escape cancels the rename', names()[0] === 'boot.asm' && $('fname').textContent === 'boot.asm', JSON.stringify(names()));

    // ---- explorer rename: double-click on the name ----
    window.prompt = function () { return 'helper.inc'; };
    await click($('newFileBtn'));
    check('helper.inc created', names().indexOf('helper.inc') >= 0, JSON.stringify(names()));
    let row = rowFor('helper.inc');
    row.querySelector('.fname2').dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await tick();
    ri = document.querySelector('.rename-in');
    check('double-click opens inline rename in the explorer', !!ri && ri.value === 'helper.inc', ri && ri.value);
    type(ri, 'shared.inc');
    key(ri, 'Enter');
    await tick();
    check('explorer rename works', names().indexOf('shared.inc') >= 0 && names().indexOf('helper.inc') < 0, JSON.stringify(names()));

    // ---- explorer rename: the row button ----
    row = rowFor('shared.inc');
    const renBtn = Array.from(row.querySelectorAll('button')).find(b => b.textContent === REN);
    check('explorer rows have a rename button', !!renBtn);
    renBtn.click();
    await tick();
    ri = document.querySelector('.rename-in');
    type(ri, 'shared2.inc');
    key(ri, 'Enter');
    await tick();
    check('explorer rename button works', names().indexOf('shared2.inc') >= 0, JSON.stringify(names()));

    // ---- rename guards (the active file is shared2.inc here) ----
    key(document, 'F2');
    await tick();
    ri = document.querySelector('.rename-in');
    type(ri, 'boot.asm');
    key(ri, 'Enter');
    await tick();
    check('rename onto an existing name is refused', names().indexOf('shared2.inc') >= 0 && termText().indexOf('already exists') >= 0, termText().slice(-200));
    key(document, 'F2');
    await tick();
    ri = document.querySelector('.rename-in');
    type(ri, 'a/b.asm');
    key(ri, 'Enter');
    await tick();
    check('rename with a slash is refused', names().indexOf('a/b.asm') < 0 && termText().indexOf('cannot contain') >= 0, termText().slice(-200));

    // ---- import through the hidden file input ----
    const mkFile = (name, bytes) => new window.File([new Uint8Array(bytes)], name, { type: 'application/octet-stream' });
    const imported = [mkFile('hello.asm', [0x67, 0x6c, 0x6f, 0x62, 0x61, 0x6c]), mkFile('blob.bin', [0, 159, 146, 150])];
    Object.defineProperty($('importInput'), 'files', { value: imported, configurable: true });
    $('importInput').dispatchEvent(new window.Event('change', { bubbles: true }));
    await tick(400);
    check('import adds the files', names().indexOf('hello.asm') >= 0 && names().indexOf('blob.bin') >= 0, JSON.stringify(names()));
    check('import is logged', termText().indexOf('imported hello.asm (6 bytes)') >= 0, termText().slice(-300));
    check('import reports a binary as binary', $('filelist').textContent.indexOf('BIN') >= 0);

    row = rowFor('hello.asm');
    row.click();
    await tick();
    check('imported text file opens in the editor', $('editor').value === 'global' && $('infile').value === 'hello.asm', JSON.stringify($('editor').value));

    // ---- import by drag & drop onto the explorer ----
    const dropEv = new window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEv, 'dataTransfer', { value: { files: [mkFile('dropped.s', [0x6e, 0x6f, 0x70])] } });
    document.querySelector('.explorer').dispatchEvent(dropEv);
    await tick(400);
    check('drag & drop imports files', names().indexOf('dropped.s') >= 0, JSON.stringify(names()));

    // ---- layout: every panel is a window in the tiling deck ----
    check('terminal is a window in the deck', !!$('winTerminal') && $('winTerminal').contains($('term')));
    check('editor is a window in the deck', !!$('winEditor') && $('winEditor').contains($('editor')));
    check('explorer is a window in the deck', !!$('winExplorer') && $('winExplorer').contains($('filelist')));
    check('eight windows, one slot each, no overlap', (() => {
      const a = Array.from($('deck').querySelectorAll('.win')).map(w => w.style.gridArea);
      return a.length === 8 && new Set(a).size === a.length;
    })());
    check('archive is its own window, not in the Explorer', (() => {
      const w = $('winArchive');
      return !!w && w.contains($('zipBtn')) && w.contains($('zstdBtn')) && w.contains($('unzipBtn')) &&
        !$('winExplorer').contains($('zipBtn')) && !$('winExplorer').contains($('zstdBtn')) &&
        !$('winExplorer').contains($('unzipBtn'));
    })());
    check('the old <main> grid is gone', !document.querySelector('main'));

    // ---- terminal keeps up as the output grows ----
    const t0 = $('term').children.length;
    for (let i = 0; i < 40; i++) { $('termin').value = 'echo line-' + i; await click($('runBtn'), 4); }
    check('terminal output keeps growing', $('term').children.length > t0 + 40, $('term').children.length + ' vs ' + t0);
    check('terminal keeps the newest line', termText().indexOf('echo line-39') >= 0, termText().slice(-120));

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
  } catch (e) {
    console.log('EXCEPTION', (e && e.stack) || e);
    fail++;
  }
  process.exit(fail ? 1 : 0);
}, 300);
