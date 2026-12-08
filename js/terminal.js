'use strict';
function submitTerm() {
    var v = $('termin').value;
    if (!v.trim()) return;
    commandHistory.push(v); histIdx = commandHistory.length;
    runCmd(v);
    $('termin').value = '';
    store('term-history', JSON.stringify(commandHistory.slice(-50)));
  }
  $('runBtn').addEventListener('click', submitTerm);
  $('termin').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { submitTerm(); }
    else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (histIdx > 0) { histIdx--; $('termin').value = commandHistory[histIdx] || ''; }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histIdx < commandHistory.length - 1) { histIdx++; $('termin').value = commandHistory[histIdx] || ''; }
      else { histIdx = commandHistory.length; $('termin').value = ''; }
    }
  });
  $('clearBtn').addEventListener('click', function () { term.innerHTML = ''; });

// --- startup ---
'use strict';
// init
  var saved = load('code');
  editor.value = saved !== null && saved.trim() ? saved : HELLO;
  if (saved !== null && saved.trim()) currentExample = 'custom';
  var hist = load('term-history');
  if (hist) { try { commandHistory = JSON.parse(hist) || []; } catch (e) { commandHistory = []; } }
  histIdx = commandHistory.length;
  renderEditor();
  refreshPreview();
  refreshLinkPreview();
  syncEditor();
  selectedFile = $('infile').value.trim() || 'main.asm';
  renderExplorer();
  log('NASM editor ready. Write code, press "Compile with NASM", then link it.');
  log('In the terminal you can also type full commands yourself, e.g.:');
  log('  nasm -f elf64 main.asm -o main.o');
  log('  ld -o program main.o');
  log('Type "help" for all commands.');
