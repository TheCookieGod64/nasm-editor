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
function makeDom(opts) {
  opts = opts || {};
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {});   // the crash easter egg throws on purpose
  vc.on('error', () => {});
  const notifCalls = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url: 'http://localhost/', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      if (!opts.notification) return;
      function FakeNotification(title, options) { notifCalls.push({ title: title, options: options }); }
      FakeNotification.permission = opts.notification.permission || 'default';
      FakeNotification.requestPermission = function () {
        FakeNotification.permission = 'granted';
        return Promise.resolve('granted');
      };
      w.Notification = FakeNotification;
      if (opts.indexedDB) w.indexedDB = opts.indexedDB;
      if (opts.prompt) w.prompt = opts.prompt;
      if (opts.localStorage) {
        Object.defineProperty(w, 'localStorage', { value: opts.localStorage, configurable: true });
      }
    }
  });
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
  return { dom, window, document, $, type, ptr, notifCalls, doc: document, win: window };
}

setTimeout(async () => {
  try {
    const { window, document, $, type, ptr } = makeDom();
    const deck = $('deck');
    const wins = Array.from(deck.querySelectorAll('.win'));
    const areas = wins.map(w => w.style.gridArea);

    // ---- deck structure ----
    check('deck exists', !!deck);
    check('eight windows', wins.length === 8, wins.length);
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
       'zipBtn', 'zstdBtn', 'unzipBtn', 'unzipInput', 'archBody', 'winArchive',
       'example', 'codebox', 'gutter', 'highlightCode', 'termin', 'runBtn', 'clearBtn'].every(id => !!$(id)));

    // ---- edit mode ----
    check('edit mode off by default', !deck.classList.contains('editing'));
    $('editBtn').click();
    await tick();
    check('Edit layout button turns edit mode on', deck.classList.contains('editing'));
    check('button shows Done', $('editBtn').textContent.indexOf('Done') >= 0, $('editBtn').textContent);
    check('button title explains the shortcut', $('editBtn').title.indexOf('E') >= 0, $('editBtn').title);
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
    check('still one window per slot after the swap', new Set(areas2).size === 8, JSON.stringify(areas2));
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
    check('ASCII -> BINARY formatting', $('calcBinIn').value === '0100_1000b, 0110_0101b, 0110_1100b, 0110_1100b, 0110_1111b', $('calcBinIn').value);
    check('hex is comma-space separated', $('calcHexIn').value.indexOf(', ') > 0);
    check('binary has an underscore per nibble', $('calcBinIn').value.indexOf('_') > 0 && $('calcBinIn').value.indexOf('0100_1000b') === 0);
    check('every binary byte is nibble_nibble b and bytes join with ", "',
      $('calcBinIn').value.split(', ').every(function (t) { return /^[01]{4}_[01]{4}b$/.test(t); }),
      $('calcBinIn').value);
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
    check('HEX -> BINARY', $('calcBinIn').value === '0100_0001b, 0100_0010b', $('calcBinIn').value);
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
    // the canonical form, and the case that a global /0b/ replace would break
    type($('calcBinIn'), '0000_0000b, 0000_0001b');
    await tick(20);
    check('0000_0000b, 0000_0001b round-trips', $('calcHexIn').value === '0x00, 0x01', $('calcHexIn').value);
    type($('calcBinIn'), '0100_0010b');
    await tick(20);
    check('a byte ending in 0 keeps its last bit', $('calcHexIn').value === '0x42', $('calcHexIn').value);
    type($('calcBinIn'), '0b01000001');
    await tick(20);
    check('a 0b prefix is still accepted', $('calcHexIn').value === '0x41', $('calcHexIn').value);
    type($('calcBinIn'), '0100_0001B, 0100_0010B');
    await tick(20);
    check('an uppercase B works too', $('calcAsciiIn').value === 'AB', $('calcAsciiIn').value);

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
  // ---- easter eggs: announced over the window's own message channel ----
  function eggProbe(window) {
    const msgs = [];
    window.addEventListener('message', e => {
      if (e.data && e.data.source === 'nasm-editor/egg') msgs.push(e.data);
    });
    return msgs;
  }

  try {
    const { window, document, $, type } = makeDom();
    const msgs = eggProbe(window);
    type($('calcAsciiIn'), 'dih');
    await tick(150);
    check('"dih" posts exactly one Noice message', msgs.length === 1 && msgs[0].msg === 'Noice', JSON.stringify(msgs));
    check('the message carries the egg bytes', msgs[0] && msgs[0].bytes.join(',') === '100,105,104', msgs[0] && JSON.stringify(msgs[0].bytes));
    check('the message is tagged with its source', msgs[0] && msgs[0].source === 'nasm-editor/egg');
    check('Noice raises a toast', !!document.querySelector('.toast.good') && document.querySelector('.toast').textContent === 'Noice',
      document.querySelector('.toast') && document.querySelector('.toast').textContent);
    check('Noice does not halt the app', !document.getElementById('crashScreen'));
    check('Noice writes no crash dump', window.localStorage.getItem('nasm-editor:crashdump') === null);
    type($('calcAsciiIn'), 'AB');
    check('the calculator keeps working after Noice', $('calcHexIn').value === '0x41, 0x42', $('calcHexIn').value);
    check('the egg fires only once', msgs.length === 1, msgs.length);
  } catch (e) { console.log('EXCEPTION (noice)', (e && e.stack) || e); fail++; }

  // The block above runs without window.Notification (jsdom has none), so it
  // exercises the in-page fallback. These run with a real one.
  try {
    const { window, document, $, type, notifCalls } = makeDom({ notification: { permission: 'granted' } });
    type($('calcAsciiIn'), 'dih');
    await tick(150);
    check('"dih" sends a real Notification titled Noice',
      notifCalls.length === 1 && notifCalls[0].title === 'Noice', JSON.stringify(notifCalls));
    check('the notification body carries the egg',
      notifCalls[0] && notifCalls[0].options.body.indexOf('dih') >= 0 &&
      notifCalls[0].options.body.indexOf('0x64') >= 0,
      notifCalls[0] && JSON.stringify(notifCalls[0].options));
    check('the notification is tagged so a repeat replaces it',
      notifCalls[0] && notifCalls[0].options.tag === 'nasm-editor-good');
    check('no in-page toast when a real notification went out', !document.querySelector('.toast'));
    check('Noice still does not halt the app', !document.getElementById('crashScreen'));
  } catch (e) { console.log('EXCEPTION (notification noice)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, type, notifCalls } = makeDom({ notification: { permission: 'denied' } });
    type($('calcAsciiIn'), 'dih');
    await tick(150);
    check('denied permission sends no Notification', notifCalls.length === 0, JSON.stringify(notifCalls));
    check('denied permission falls back to an in-page toast', !!document.querySelector('.toast.good'));
  } catch (e) { console.log('EXCEPTION (notification denied)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, notifCalls } = makeDom({ notification: { permission: 'default' } });
    let asked = 0;
    window.Notification.requestPermission = function () {
      asked++;
      window.Notification.permission = 'granted';
      return Promise.resolve('granted');
    };
    $('winCalc').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
    await tick(60);
    check('the permission prompt is asked for on the first interaction', asked === 1, asked);
    $('winCalc').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
    $('winCalc').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    await tick(60);
    check('and never again', asked === 1, asked);
    check('asking does not send anything yet', notifCalls.length === 0, JSON.stringify(notifCalls));
  } catch (e) { console.log('EXCEPTION (permission prompt)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, type, notifCalls } = makeDom({ notification: { permission: 'granted' } });
    const msgs = eggProbe(window);
    $('editor').value = 'global _start\n';
    $('editor').dispatchEvent(new window.Event('input'));
    type($('calcAsciiIn'), '0');
    await tick(150);
    check('"0" posts exactly one Baka! message', msgs.length === 1 && msgs[0].msg === 'Baka!', JSON.stringify(msgs));
    check('"0" sends a real Notification titled Baka!',
      notifCalls.length === 1 && notifCalls[0].title === 'Baka!', JSON.stringify(notifCalls));
    check('the notification body reports what was saved',
      notifCalls[0] && notifCalls[0].options.body.indexOf('Closing this tab') >= 0,
      notifCalls[0] && JSON.stringify(notifCalls[0].options));
    check('there is no kernel panic screen', !document.getElementById('crashScreen') && !document.querySelector('.crashbox'));
    check('no in-page toast either', !document.querySelector('.toast'));
    const ls = window.localStorage;
    check('the editor code is saved', ls.getItem('nasm-editor:code') === 'global _start\n', JSON.stringify(ls.getItem('nasm-editor:code')));
    check('the calculator state is saved', !!ls.getItem('nasm-editor:calc'));
    check('the layout is saved', !!ls.getItem('nasm-editor:layout'));
    check('the edit mode is saved', ls.getItem('nasm-editor:editMode') !== null);
    check('the terminal history is saved', !!ls.getItem('nasm-editor:term-history'));
    check('a crash dump is written', (() => {
      try { const d = JSON.parse(ls.getItem('nasm-editor:crashdump')); return d && d.msg === 'Baka!'; } catch (e) { return false; }
    })());
    // the tab empties itself right after
    await tick(600);
    check('the document is emptied', document.body.innerHTML.trim() === '', JSON.stringify(document.body.innerHTML.slice(0, 80)));
    check('the document is now about:blank', document.title === 'about:blank', document.title);
    check('nothing is left on screen', !document.getElementById('deck'));
  } catch (e) { console.log('EXCEPTION (baka)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, type } = makeDom();
    const msgs = eggProbe(window);
    type($('calcHexIn'), '0x30');
    await tick(150);
    check('"0x30" in the HEX tab posts Baka!', msgs.length === 1 && msgs[0].msg === 'Baka!', JSON.stringify(msgs));
  } catch (e) { console.log('EXCEPTION (hex 0x30)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, type } = makeDom();
    const msgs = eggProbe(window);
    type($('calcBinIn'), '0011_0000b');
    await tick(150);
    check('the binary form of 0 posts Baka!', msgs.length === 1 && msgs[0].msg === 'Baka!', JSON.stringify(msgs));
  } catch (e) { console.log('EXCEPTION (bin 0)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, type } = makeDom();
    const msgs = eggProbe(window);
    type($('calcBinIn'), '0110_0100b, 0110_1001b, 0110_1000b');
    await tick(150);
    check('the binary form of "dih" posts Noice', msgs.length === 1 && msgs[0].msg === 'Noice', JSON.stringify(msgs));
  } catch (e) { console.log('EXCEPTION (bin dih)', (e && e.stack) || e); fail++; }

  try {
    const { window, document, $, type } = makeDom();
    const msgs = eggProbe(window);
    type($('calcAsciiIn'), 'd');
    await tick(100);
    check('"d" alone is not the egg', msgs.length === 0, JSON.stringify(msgs));
    type($('calcAsciiIn'), 'di');
    await tick(100);
    check('"di" is not the egg either', msgs.length === 0, JSON.stringify(msgs));
    type($('calcAsciiIn'), 'hello');
    await tick(100);
    check('ordinary text posts nothing', msgs.length === 0, JSON.stringify(msgs));
    check('no toast for ordinary text', !document.querySelector('.toast'));
  } catch (e) { console.log('EXCEPTION (negatives)', (e && e.stack) || e); fail++; }

  try {
    // the channel is validated: a foreign origin must not be able to trigger it
    const { window, document, $ } = makeDom();
    window.dispatchEvent(new window.MessageEvent('message', {
      data: { source: 'nasm-editor/egg', msg: 'Baka!' },
      origin: 'https://evil.example', source: null
    }));
    await tick(150);
    check('a message from another origin is ignored', !document.querySelector('.toast'));
    check('and it does not empty the tab', !!document.getElementById('deck'));
    window.dispatchEvent(new window.MessageEvent('message', {
      data: { source: 'something-else', msg: 'Baka!' },
      origin: window.location.origin, source: null
    }));
    await tick(150);
    check('an untagged payload is ignored', !document.querySelector('.toast'));
    window.dispatchEvent(new window.MessageEvent('message', {
      data: { source: 'nasm-editor/egg', msg: 'Noice' },
      origin: window.location.origin, source: null
    }));
    await tick(150);
    check('a same-origin tagged message is accepted',
      !!document.querySelector('.toast') && document.querySelector('.toast').textContent === 'Noice',
      document.querySelector('.toast') && document.querySelector('.toast').textContent);
  } catch (e) { console.log('EXCEPTION (origin guard)', (e && e.stack) || e); fail++; }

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
    check('saved calculator input is restored on load', d2.getElementById('calcBinIn').value === '0100_0001b, 0100_0010b', d2.getElementById('calcBinIn').value);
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



  // A stand-in for IndexedDB: async in the same shape, kept in memory so the
  // pages below share one "database" across reloads.
  const db = {
    stores: {},
    open() {
      const self = this, req = {};
      req.result = self;
      setTimeout(() => {
        if (!self.stores.workspace) {
          self.stores.workspace = {};
          if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
        }
        if (req.onsuccess) req.onsuccess(req);
      }, 1);
      return req;
    },
    close() {},
    createObjectStore(n) { this.stores[n] = this.stores[n] || {}; return {}; },
    transaction(n) {
      const self = this;
      return { objectStore: () => ({
        put: (v, k) => { const r = {}; setTimeout(() => {
          self.stores[n][k] = v;
          if (r.onsuccess) r.onsuccess(r);
        }, 1); return r; },
        get: (k) => { const r = {}; setTimeout(() => { r.result = self.stores[n][k];
          if (r.onsuccess) r.onsuccess(r); }, 1); return r; }
      }) };
    }
  };
  const names = (page) => Array.from(page.doc.getElementById('filelist').children)
    .map(r => (r.querySelector('.fname2') || {}).textContent).filter(Boolean);
  const addFile = (page, name) => { page.win.prompt = () => name; page.doc.getElementById('newFileBtn').click(); page.win.prompt = () => null; };

  // ---- page 1: build a multi-file workspace, exactly like the user's
  const page1 = await makeDom({ notification: { permission: 'denied' }, indexedDB: db });
  await tick(40);
  check('page 1 starts with the default workspace',
    page1.doc.getElementById('filelist').children.length === 1,
    page1.doc.getElementById('filelist').children.length);
  ['macros.inc', 'data.inc', 'util.asm'].forEach(n => addFile(page1, n));
  await tick(10);
  check('page 1 has main.asm + 3 new files', names(page1).length === 4, names(page1).join(', '));
  page1.doc.getElementById('editor').value = '; saved on page one';
  page1.doc.getElementById('editor').dispatchEvent(new page1.win.Event('input'));
  await tick(1500);   // scheduleSave debounce (700 ms) + the async IDB round trip

  // ---- page 2: a fresh page must come back with the whole workspace
  const page2 = await makeDom({ notification: { permission: 'denied' }, indexedDB: db });
  await tick(80);
  const n2 = names(page2);
  check('macros.inc survives a reload', n2.indexOf('macros.inc') >= 0, n2.join(', '));
  check('data.inc survives a reload', n2.indexOf('data.inc') >= 0, n2.join(', '));
  check('util.asm survives a reload', n2.indexOf('util.asm') >= 0, n2.join(', '));
  check('all four files come back', n2.length === 4, n2.length);
  check('the saved buffer comes back',
    page2.doc.getElementById('editor').value === '; saved on page one',
    page2.doc.getElementById('editor').value);
  check('the file count reflects the restore',
    page2.doc.getElementById('expCount').textContent === '4 files',
    page2.doc.getElementById('expCount').textContent);

  // ---- a later edit must persist too, without resurrecting the defaults
  page2.doc.getElementById('editor').value = '; page two edit';
  page2.doc.getElementById('editor').dispatchEvent(new page2.win.Event('input'));
  await tick(1500);
  const page3 = await makeDom({ notification: { permission: 'denied' }, indexedDB: db });
  await tick(80);
  check('a reload keeps the same file set', names(page3).length === 4, names(page3).length);
  check('later edits persist too',
    page3.doc.getElementById('editor').value === '; page two edit',
    page3.doc.getElementById('editor').value);

  // ---- localStorage fallback: no IndexedDB at all (e.g. Chrome on file://)
  const sharedStore = {};
  const sharedLS = {
    getItem: k => (k in sharedStore ? sharedStore[k] : null),
    setItem: (k, v) => { sharedStore[k] = String(v); },
    removeItem: k => { delete sharedStore[k]; }
  };
  const fb1 = await makeDom({ notification: { permission: 'denied' }, localStorage: sharedLS });
  await tick(40);
  addFile(fb1, 'fallback.inc');
  await tick(20);
  await tick(1500);
  const fb2 = await makeDom({ notification: { permission: 'denied' }, localStorage: sharedLS });
  await tick(80);
  check('the localStorage fallback restores files when IndexedDB is unavailable',
    names(fb2).indexOf('fallback.inc') >= 0, names(fb2).join(', '));
  check('the fallback keeps both files', names(fb2).length === 2, names(fb2).length);

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
}, 400);


