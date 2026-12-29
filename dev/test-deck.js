// Tiling deck (edit mode + drag-to-swap), the ASCII/HEX/BINARY calculator and
// the easter-egg crash. jsdom only — no WASM needed.
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS', n); } else { fail++; console.log('FAIL', n, x === undefined ? '' : x); } };
const tick = (ms) => new Promise(r => setTimeout(r, ms || 120));

// jsdom has no layout, so give the windows synthetic rects to drag against.
const RECTS = {
  winExplorer: { left: 0,    top: 0,   width: 250, height: 900 },
  winEditor:   { left: 266,  top: 0,   width: 800, height: 600 },
  winTerminal: { left: 266,  top: 616, width: 400, height: 280 },
  winCalc:     { left: 682,  top: 616, width: 400, height: 280 },
  winCompile:  { left: 1082, top: 0,   width: 280, height: 290 },
  winLink:     { left: 1082, top: 306, width: 280, height: 290 },
  winDebug:    { left: 1082, top: 616, width: 280, height: 280 }
};
function makeDom() {
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {});   // the crash easter egg throws on purpose
  vc.on('error', () => {});
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true, virtualConsole: vc });
  const { window } = dom;
  const { document } = window;
  window.Element.prototype.getBoundingClientRect = function () {
    const host = (this.closest && this.closest('.win')) || null;
    const b = (host && RECTS[host.id]) || { left: 0, top: 0, width: 0, height: 0 };
    return { left: b.left, top: b.top, width: b.width, height: b.height,
             right: b.left + b.width, bottom: b.top + b.height, x: b.left, y: b.top, toJSON: () => ({}) };
  };
  // the crash deliberately throws; keep it out of the test output
  window.addEventListener('error', () => {});
  const $ = id => document.getElementById(id);
  const type = (el, v) => { el.value = v; el.dispatchEvent(new window.Event('input', { bubbles: true })); };
  const ptr = (type, x, y, target) => {
    const ev = new window.MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    (target || window).dispatchEvent(ev);
    return ev;
  };
  return { dom, window, document, $, type, ptr };
}

setTimeout(async () => {
  try {
    const { window, document, $, type, ptr } = makeDom();
    const deck = $('deck');
    const wins = Array.from(deck.querySelectorAll('.win'));
    const areas = wins.map(w => w.style.gridArea);

    // ---- deck structure ----
    check('deck exists', !!deck);
    check('seven windows', wins.length === 7, wins.length);
    check('every window has a slot', areas.every(a => !!a), JSON.stringify(areas));
    check('no two windows share a slot (no overlap)', new Set(areas).size === areas.length, JSON.stringify(areas));
    check('editor window exists', !!$('winEditor') && $('winEditor').contains($('editor')));
    check('terminal window exists', !!$('winTerminal') && $('winTerminal').contains($('term')));
    check('calculator window exists', !!$('winCalc'));
    check('all old ids survived the restructure',
      ['infile', 'format', 'outfile', 'extra', 'cmdpreview', 'compileBtn', 'linkdriver', 'linkoutput',
       'linkinputs', 'linkflags', 'linkpreview', 'linkBtn', 'dbgStatus', 'loadDbgBtn', 'stepDbgBtn',
       'runDbgBtn', 'stopDbgBtn', 'dbgReloadBtn', 'dbgBpIn', 'addBpBtn', 'dbgClearBps', 'dbgBps',
       'dbgStdin', 'dbgRegs', 'dbgCode', 'dbgStack', 'dbgOut', 'dbgMeta', 'filelist', 'inspector',
       'runNote', 'importInput', 'importBtn', 'newFileBtn', 'refreshBtn', 'fname', 'renameBtn',
       'example', 'codebox', 'gutter', 'highlightCode', 'termin', 'runBtn', 'clearBtn'].every(id => !!$(id)));

    // ---- edit mode ----
    check('edit mode off by default', !deck.classList.contains('editing'));
    $('editBtn').click();
    await tick();
    check('Edit layout button turns edit mode on', deck.classList.contains('editing'));
    check('button shows Done', $('editBtn').textContent.indexOf('Done') >= 0, $('editBtn').textContent);
    check('hint changes', $('layoutHint').textContent.indexOf('wisselen') >= 0, $('layoutHint').textContent);
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    await tick();
    check('E key toggles edit mode off', !deck.classList.contains('editing'));
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    await tick();
    check('E key toggles edit mode back on', deck.classList.contains('editing'));
    // a real keystroke in an input must not toggle it
    $('termin').focus();
    $('termin').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    await tick();
    check('typing e in an input does not toggle edit mode', deck.classList.contains('editing'));
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick();
    check('Escape leaves edit mode', !deck.classList.contains('editing'));

    // ---- drag is inert outside edit mode ----
    const barExp = $('winExplorer').querySelector('.winbar');
    ptr('pointerdown', 100, 20, barExp);
    ptr('pointermove', 1100, 700);
    ptr('pointerup', 1100, 700);
    await tick();
    check('dragging does nothing outside edit mode', $('winExplorer').style.gridArea === 'explorer', $('winExplorer').style.gridArea);

    // ---- drag to swap ----
    $('editBtn').click();
    await tick(30);
    check('edit mode on again', deck.classList.contains('editing'));
    // start on the explorer title bar, drop over the debug window
    ptr('pointerdown', 100, 20, barExp);
    await tick(20);
    check('window is lifted while dragging', $('winExplorer').classList.contains('dragging'));
    check('body marks the drag', document.body.classList.contains('dragging-win'));
    ptr('pointermove', 1200, 750);
    await tick(20);
    check('drop target is highlighted', $('winDebug').classList.contains('droptarget'));
    check('dragged window follows the pointer', /translate\(/.test($('winExplorer').style.transform), $('winExplorer').style.transform);
    ptr('pointerup', 1200, 750);
    await tick(30);
    check('explorer took the debug slot', $('winExplorer').style.gridArea === 'debug', $('winExplorer').style.gridArea);
    check('debug took the explorer slot', $('winDebug').style.gridArea === 'explorer', $('winDebug').style.gridArea);
    check('drag state cleaned up', !$('winExplorer').classList.contains('dragging') && !document.body.classList.contains('dragging-win'));
    check('no drop target left behind', !$('winDebug').classList.contains('droptarget'));
    check('inline transform cleared', !$('winExplorer').style.transform, $('winExplorer').style.transform);
    check('wobble animation played', $('winExplorer').classList.contains('landed') || $('winDebug').classList.contains('landed'));
    const areas2 = Array.from(deck.querySelectorAll('.win')).map(w => w.style.gridArea);
    check('still one window per slot after the swap', new Set(areas2).size === 7, JSON.stringify(areas2));
    check('layout was persisted', (() => { try { return JSON.parse(window.localStorage.getItem('nasm-editor:layout')).winExplorer === 'debug'; } catch (e) { return false; } })());

    // ---- buttons inside a title bar must not start a drag ----
    const before = $('winEditor').style.gridArea;
    $('renameBtn').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 700, clientY: 20 }));
    ptr('pointermove', 1200, 750);
    ptr('pointerup', 1200, 750);
    await tick(20);
    check('pointerdown on the rename button does not drag', $('winEditor').style.gridArea === before, $('winEditor').style.gridArea);

    // ---- reset ----
    $('resetLayoutBtn').click();
    await tick(30);
    const areas3 = {};
    Array.from(deck.querySelectorAll('.win')).forEach(w => { areas3[w.id] = w.style.gridArea; });
    check('reset restores the default slots',
      areas3.winExplorer === 'explorer' && areas3.winEditor === 'editor' && areas3.winTerminal === 'terminal' &&
      areas3.winCalc === 'calc' && areas3.winCompile === 'compile' && areas3.winLink === 'link' && areas3.winDebug === 'debug',
      JSON.stringify(areas3));

    // ---- calculator: ASCII in ----
    check('three calculator tabs', document.querySelectorAll('.ctab').length === 3);
    check('three calculator panes', document.querySelectorAll('.cpane').length === 3);
    check('each tab has a copy button', ['calcAsciiCopy', 'calcHexCopy', 'calcBinCopy'].every(id => !!$(id)));
    type($('calcAsciiIn'), 'Hello');
    await tick(20);
    check('ASCII -> HEX formatting', $('calcHexIn').value === '0x48, 0x65, 0x6C, 0x6C, 0x6F', $('calcHexIn').value);
    check('ASCII -> BINARY formatting', $('calcBinIn').value === '0100_1000 0110_0101 0110_1100 0110_1100 0110_1111', $('calcBinIn').value);
    check('hex is comma-space separated', $('calcHexIn').value.indexOf(', ') > 0);
    check('binary has an underscore per nibble', $('calcBinIn').value.indexOf('_') > 0 && $('calcBinIn').value.indexOf('0100_1000') === 0);
    check('byte count shown', $('calcAsciiStat').textContent === '5 bytes', $('calcAsciiStat').textContent);
    check('ascii table has 5 rows', $('calcAsciiTable').querySelectorAll('tbody tr').length === 5, $('calcAsciiTable').querySelectorAll('tbody tr').length);
    check('hex table has 5 rows', $('calcHexTable').querySelectorAll('tbody tr').length === 5);
    check('binary table has 5 rows', $('calcBinTable').querySelectorAll('tbody tr').length === 5);
    check('table shows the hex column', $('calcAsciiTable').textContent.indexOf('0x48') >= 0);
    check('table shows the binary column', $('calcBinTable').textContent.indexOf('0100_1000') >= 0);

    // ---- calculator: HEX in ----
    type($('calcHexIn'), '0x41, 0x42');
    await tick(20);
    check('HEX -> ASCII', $('calcAsciiIn').value === 'AB', $('calcAsciiIn').value);
    check('HEX -> BINARY', $('calcBinIn').value === '0100_0001 0100_0010', $('calcBinIn').value);
    check('HEX tab keeps its own text', $('calcHexIn').value === '0x41, 0x42', $('calcHexIn').value);
    type($('calcHexIn'), '4142');
    await tick(20);
    check('HEX accepts a bare run of digits', $('calcAsciiIn').value === 'AB', $('calcAsciiIn').value);
    type($('calcHexIn'), '41 42');
    await tick(20);
    check('HEX accepts spaced bytes', $('calcAsciiIn').value === 'AB', $('calcAsciiIn').value);

    // ---- calculator: BINARY in ----
    type($('calcBinIn'), '0100_0001 0100_0010');
    await tick(20);
    check('BINARY -> ASCII', $('calcAsciiIn').value === 'AB', $('calcAsciiIn').value);
    check('BINARY -> HEX', $('calcHexIn').value === '0x41, 0x42', $('calcHexIn').value);
    check('BINARY tab keeps its own text', $('calcBinIn').value === '0100_0001 0100_0010', $('calcBinIn').value);
    type($('calcBinIn'), '0100000101000010');
    await tick(20);
    check('BINARY accepts unseparated bytes', $('calcAsciiIn').value === 'AB', $('calcAsciiIn').value);

    // ---- tab switching + copy ----
    document.querySelector('.ctab[data-ctab="hex"]').click();
    await tick(20);
    check('hex pane is visible', document.querySelector('.cpane[data-cpane="hex"]').classList.contains('on'));
    check('ascii pane is hidden', !document.querySelector('.cpane[data-cpane="ascii"]').classList.contains('on'));
    check('switching tabs keeps the values', $('calcAsciiIn').value === 'AB', $('calcAsciiIn').value);
    check('aria-selected follows the tab', document.querySelector('.ctab[data-ctab="hex"]').getAttribute('aria-selected') === 'true');
    let copyThrew = false;
    try { $('calcAsciiCopy').click(); $('calcHexCopy').click(); $('calcBinCopy').click(); } catch (e) { copyThrew = true; }
    await tick(20);
    check('copy buttons do not throw without a clipboard', !copyThrew);
    $('calcClear').click();
    await tick(20);
    check('clear empties the calculator', $('calcHexIn').value === '' && $('calcBinIn').value === '' && $('calcAsciiIn').value === '');
    check('empty table shows a placeholder', $('calcAsciiTable').querySelector('.emptyrow') !== null);
    check('no eggs fired for normal input', !document.getElementById('crashScreen'));

    console.log('\n' + pass + ' passed, ' + fail + ' failed');
  } catch (e) {
    console.log('EXCEPTION', (e && e.stack) || e);
    fail++;
  }
  // ---- easter eggs, in a fresh document ----
  try {
    const { window, document, $, type } = makeDom();
    type($('calcAsciiIn'), 'dih');
    await tick(60);
    check('"dih" in the ASCII tab crashes with Noice',
      !!document.getElementById('crashScreen') && document.querySelector('.crashmsg').textContent === 'Noice',
      document.getElementById('crashScreen') && document.querySelector('.crashmsg').textContent);
    check('crash screen says everything was saved', document.querySelector('.crashsub').textContent.indexOf('saved') >= 0);
    check('crash log mentions the egg', document.querySelector('.crashlog').textContent.indexOf('egg handler matched') >= 0);
    check('reboot button offered', !!document.getElementById('crashReboot'));
    check('body marked crashed', document.body.classList.contains('crashed'));
    check('crash dump persisted', (() => {
      try { const d = JSON.parse(window.localStorage.getItem('nasm-editor:crashdump')); return d && d.msg === 'Noice'; } catch (e) { return false; }
    })());
  } catch (e) { console.log('EXCEPTION (noice)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, type } = makeDom();
    type($('calcHexIn'), '0x30');
    await tick(60);
    check('"0x30" in the HEX tab crashes with Baka!',
      !!document.getElementById('crashScreen') && document.querySelector('.crashmsg').textContent === 'Baka!',
      document.getElementById('crashScreen') && document.querySelector('.crashmsg').textContent);
    type($('calcBinIn'), '0011_0000');
    await tick(60);
    check('the binary form of 0 hits the same egg', !!document.getElementById('crashScreen'));
  } catch (e) { console.log('EXCEPTION (baka)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, type } = makeDom();
    type($('calcBinIn'), '0110_0100 0110_1001 0110_1000');
    await tick(60);
    check('the binary form of "dih" also triggers Noice',
      !!document.getElementById('crashScreen') && document.querySelector('.crashmsg').textContent === 'Noice',
      document.getElementById('crashScreen') && document.querySelector('.crashmsg').textContent);
  } catch (e) { console.log('EXCEPTION (bin dih)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, type } = makeDom();
    type($('calcAsciiIn'), 'd');
    await tick(40);
    check('"d" alone is not the egg', !document.getElementById('crashScreen'));
    type($('calcAsciiIn'), '0');
    await tick(60);
    check('"0" in the ASCII tab crashes with Baka!',
      !!document.getElementById('crashScreen') && document.querySelector('.crashmsg').textContent === 'Baka!',
      document.getElementById('crashScreen') && document.querySelector('.crashmsg').textContent);
  } catch (e) { console.log('EXCEPTION (0)', (e && e.stack) || e); fail++; }

  try {
    // The page's init runs while the document is being parsed, so the storage
    // has to be seeded in beforeParse, not after the JSDOM exists.
    const vc2 = new VirtualConsole();
    vc2.on('jsdomError', () => {});
    const dom2 = new JSDOM(html, {
      runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true, virtualConsole: vc2,
      beforeParse(w) {
        w.localStorage.setItem('nasm-editor:layout', JSON.stringify({ winCalc: 'explorer', winExplorer: 'calc' }));
        w.localStorage.setItem('nasm-editor:editMode', '1');
        w.localStorage.setItem('nasm-editor:calc', JSON.stringify({ tab: 'bin', ascii: 'AB' }));
      }
    });
    await tick(300);
    const d2 = dom2.window.document;
    check('saved layout is restored on load', d2.getElementById('winCalc').style.gridArea === 'explorer', d2.getElementById('winCalc').style.gridArea);
    check('saved edit mode is restored on load', d2.getElementById('deck').classList.contains('editing'));
    check('saved calculator input is restored on load', d2.getElementById('calcBinIn').value === '0100_0001 0100_0010', d2.getElementById('calcBinIn').value);
    check('saved calculator tab is restored on load', d2.querySelector('.cpane[data-cpane="bin"]').classList.contains('on'));
    check('the edit button shows the restored state', d2.getElementById('editBtn').textContent.indexOf('Done') >= 0, d2.getElementById('editBtn').textContent);
  } catch (e) { console.log('EXCEPTION (restore)', (e && e.stack) || e); fail++; }

  try {
    // reboot after a crash: everything the crash saved comes back
    const vc3 = new VirtualConsole();
    vc3.on('jsdomError', () => {});
    const dom3 = new JSDOM(html, {
      runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true, virtualConsole: vc3,
      beforeParse(w) {
        w.localStorage.setItem('nasm-editor:crashdump',
          JSON.stringify({ at: '2026-12-29T00:00:00.000Z', msg: 'Baka!', bytes: [0x30] }));
        w.localStorage.setItem('nasm-editor:code', 'global _start\n');
      }
    });
    await tick(200);
    const d3 = dom3.window.document;
    check('the crash dump is announced on reboot',
      d3.getElementById('term').textContent.indexOf('Restored from the crash dump') >= 0,
      d3.getElementById('term').textContent.slice(-200));
    check('the editor code comes back after the crash',
      d3.getElementById('editor').value === 'global _start\n', JSON.stringify(d3.getElementById('editor').value));
    check('the dump is cleared once restored',
      dom3.window.localStorage.getItem('nasm-editor:crashdump') === null);
  } catch (e) { console.log('EXCEPTION (dump restore)', (e && e.stack) || e); fail++; }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}, 400);
