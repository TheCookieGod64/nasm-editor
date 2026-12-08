'use strict';
var selectedFile = null;
  function fileKind(name) {
    if (/\.(asm|s|txt|lst)$/i.test(name)) return 'text';
    if (/\.o$/i.test(name)) return 'object';
    if (/\.bin$/i.test(name)) return 'binary';
    var b = files.get(name);
    if (b && b.length > 4 && b[0] === 0x7f && b[1] === 0x45) return 'executable';
    return 'file';
  }
  function iconFor(name) {
    var k = fileKind(name);
    if (k === 'text') return ['ASM', 'ficon-asm'];
    if (k === 'object') return ['OBJ', 'ficon-obj'];
    if (k === 'binary') return ['BIN', 'ficon-bin'];
    if (k === 'executable') return ['EXE', 'ficon-exe'];
    return ['TXT', 'ficon-txt'];
  }
  function hexPreview(bytes) {
    var lines = [], lim = Math.min(bytes.length, 128);
    for (var off = 0; off < lim; off += 16) {
      var hex = '', asc = '';
      for (var i = 0; i < 16; i++) {
        var v = bytes[off + i];
        hex += (v === undefined ? '   ' : v.toString(16).padStart(2, '0') + ' ');
        asc += v === undefined ? ' ' : (v >= 32 && v < 127 ? String.fromCharCode(v) : '.');
      }
      lines.push(off.toString(16).padStart(4, '0') + '  ' + hex + ' |' + asc + '|');
    }
    if (bytes.length > lim) lines.push('... (' + (bytes.length - lim) + ' more bytes)');
    return lines.join('\n');
  }
  function openTextFile(name) {
    var txt = new TextDecoder().decode(files.get(name));
    $('infile').value = name;
    editor.value = txt;
    currentExample = 'custom';
    editor.dispatchEvent(new Event('input'));
    refreshPreview();
    if (/\.asm$/i.test(name)) {
      $('linkinputs').value = replaceExt(name, $('format').value === 'bin' ? '.bin' : '.o');
      refreshLinkPreview();
    }
    selectedFile = name;
    renderExplorer();
  }
  function inspectFile(name) {
    selectedFile = name;
    var b = files.get(name);
    $('inspTitle').textContent = name + ' \u00b7 ' + fileKind(name) + ' \u00b7 ' + b.length + ' bytes';
    $('inspBody').textContent = hexPreview(b);
    $('inspector').style.display = 'block';
    renderExplorer();
  }
  function renderExplorer() {
    var ul = $('filelist');
    ul.innerHTML = '';
    var names = Array.from(files.keys()).sort();
    if (!names.length) {
      var li0 = document.createElement('li');
      li0.textContent = 'Empty workspace';
      li0.style.color = '#9a8bc7';
      ul.appendChild(li0);
      return;
    }
    names.forEach(function (name) {
      var li = document.createElement('li');
      if (name === selectedFile) li.className = 'sel';
      var ic = iconFor(name);
      var badge = document.createElement('span');
      badge.className = 'ficon mono ' + ic[1];
      badge.textContent = ic[0];
      var nm = document.createElement('span'); nm.className = 'fname2 mono'; nm.textContent = name;
      var sz = document.createElement('span'); sz.className = 'sz'; sz.textContent = files.get(name).length + 'B';
      var dl = document.createElement('button'); dl.className = 'secondary'; dl.textContent = '\u2b07'; dl.title = 'Download ' + name;
      dl.addEventListener('click', function (ev) { ev.stopPropagation(); download(name); });
      li.appendChild(badge); li.appendChild(nm); li.appendChild(sz); li.appendChild(dl);
      if (name !== ($('infile').value.trim() || 'main.asm')) {
        var del = document.createElement('button'); del.className = 'secondary'; del.textContent = '\u2715'; del.title = 'Delete ' + name;
        del.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (confirm('Delete ' + name + ' from the workspace?')) {
            files.delete(name);
            if (selectedFile === name) { selectedFile = null; $('inspector').style.display = 'none'; }
            renderExplorer();
          }
        });
        li.appendChild(del);
      }
      li.addEventListener('click', function () {
        selectedFile = name;
        if (fileKind(name) === 'text') openTextFile(name);
        else inspectFile(name);
      });
      ul.appendChild(li);
    });
  }
  $('newFileBtn').addEventListener('click', function () {
    var name = null;
    try { name = prompt('New file name:', 'new.asm'); } catch (e) { name = null; }
    if (!name || !name.trim()) return;
    name = name.trim();
    if (files.has(name)) { selectedFile = name; renderExplorer(); return; }
    files.set(name, enc(/\.asm$/i.test(name) ? '; ' + name + '\n\n' : ''));
    selectedFile = name;
    if (fileKind(name) === 'text') openTextFile(name); else renderExplorer();
  });
  $('refreshBtn').addEventListener('click', function () { renderExplorer(); });
  $('inspDownload').addEventListener('click', function () { if (selectedFile && files.has(selectedFile)) download(selectedFile); });
