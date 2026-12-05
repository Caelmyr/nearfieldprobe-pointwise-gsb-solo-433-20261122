import {adjudicate, candidateReport, copyNext, eligibility, quickAccept, reopenHandover, saveHandover, startHandover, weighRun} from './handover.mjs';
import {handoverClockPlate, handoverReceivePlate, height, width} from './plate.mjs';
import {wordLength} from './tape.mjs';

const $ = id => document.getElementById(id);
let handover = null;

const make = (tag, text) => {const item = document.createElement(tag); item.textContent = text; return item;};
function say(text, error = false) {$('ho-audit').textContent = text; $('ho-audit').dataset.error = error;}
function attempt(action, okText) {
  try {handover = action(); render(); say(okText);}
  catch (error) {say(error.message, true);}
}

function copyTrack() {
  const copies = handover ? handover.copies : [];
  $('ho-copy-track').replaceChildren(...Array.from({length:wordLength}, (_, column) => {
    const sample = copies[column];
    const kind = sample === undefined ? 'pending' : (sample === null ? 'miss' : sample);
    const cell = make('span', kind === 'pending' ? '·' : kind === 'miss' ? '×' : kind);
    cell.dataset.sample = kind === 'pending' ? 'waiting' : kind;
    cell.title = `Original clock ${column + 1}: ${kind === 'pending' ? 'not replayed yet' : kind}`;
    return cell;
  }));
}

function render() {
  const live = Boolean(handover);
  for (const id of ['ho-weigh-a','ho-weigh-b','ho-copy','ho-quick','ho-png-r','ho-png-c','ho-save','ho-verify','ho-open']) $(id).disabled = !live;
  if (!live) {
    $('ho-receipt').textContent = 'No handover open.';
    $('ho-eligibility').textContent = '';
    $('ho-candidates').replaceChildren();
    $('ho-scale').textContent = '';
    $('ho-result').textContent = '';
    copyTrack();
    return;
  }
  const e = eligibility(handover);
  $('ho-receipt').textContent = `Original receipt · ${handover.origin.received} · source parity ${handover.origin.parity === 0 ? 'even' : 'odd'} · shift ${handover.shiftCode}`;
  $('ho-eligibility').textContent =
    `Status ${e.status} · ${e.candidateCount} compatible sources · scale ${e.scaleDone ? 'read' : 'unread'} · clock replay ${e.copiedClocks}/8`
    + ` · quick acceptance ${e.quickEligible ? 'READY' : 'not eligible'} · exact sign-out ${e.exactEligible ? 'READY (both slow checks proven)' : 'pending'}`;
  $('ho-candidates').replaceChildren(...candidateReport(handover).map(({word, clocks}) =>
    make('li', `${word} · possible dropped clocks ${clocks.join(', ')}`)));
  $('ho-scale').textContent = handover.weighed
    ? `Weighted scale · tape ${handover.weighed.fixture} reads ${handover.weighed.residue} mod 9 → unique word ${handover.weighed.word}, still ambiguous over clocks ${handover.weighed.clocks.join(' / ')}`
    : 'Weighted scale unread.';
  $('ho-copy').disabled = !handover.weighed || handover.copies.length === wordLength;
  $('ho-quick').disabled = !e.quickEligible;
  $('ho-result').textContent = handover.result
    ? `Exact handover signed · word ${handover.result.word} (tape ${handover.result.fixture}) · physical missed clock ${handover.result.missClock} · residue ${handover.result.residue}`
    : (handover.status === 'quick' ? 'Quick acceptance archived: five even source words plus the original receipt; the unique physical clock is not signed.' : 'No exact sign-out yet.');
  copyTrack();
}

function download(name, blob) {
  const link = make('a', '');
  link.href = URL.createObjectURL(blob); link.download = name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}
function canvas() {const item = document.createElement('canvas'); item.width = width; item.height = height; return item;}
function plateBlob(data) {
  const context = canvas().getContext('2d');
  context.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
  return new Promise(resolve => context.canvas.toBlob(resolve, 'image/png'));
}

export function initHandover() {
  $('ho-start').addEventListener('click', () => attempt(
    () => startHandover($('ho-code').value.trim()),
    'Handover opened: both factory tapes really mounted and scanned once; the receipt and even parity match.'));
  $('ho-weigh-a').addEventListener('click', () => attempt(() => weighRun(handover, 'A'), 'Tape A weighted scale really read (residue 1).'));
  $('ho-weigh-b').addEventListener('click', () => attempt(() => weighRun(handover, 'B'), 'Tape B weighted scale really read (residue 0).'));
  $('ho-copy').addEventListener('click', () => {
    const before = handover.copies.length;
    attempt(() => copyNext(handover), `Original clock ${before + 1} replayed from the same physical tape.`);
  });
  $('ho-quick').addEventListener('click', () => attempt(() => quickAccept(handover), 'Quick acceptance taken: five compatible even sources plus the original receipt.'));
  $('ho-png-r').addEventListener('click', async () =>
    download(`bit-slip-handover-${handover.shiftCode}-receiver.png`, await plateBlob(handoverReceivePlate(handover))));
  $('ho-png-c').addEventListener('click', async () =>
    download(`bit-slip-handover-${handover.shiftCode}-clock.png`, await plateBlob(handoverClockPlate(handover))));
  $('ho-save').addEventListener('click', () =>
    download(`bit-slip-handover-${handover.shiftCode}.json`, new Blob([saveHandover(handover)], {type:'application/json'})));
  $('ho-open').addEventListener('change', async event => {
    const file = event.target.files[0]; event.target.value = '';
    if (!file) return;
    try {handover = reopenHandover(await file.text()); $('ho-code').value = handover.shiftCode; render(); say('Handover file reopened on the same original clocks and replayed points.');}
    catch (error) {say(error.message, true);}
  });
  $('ho-verify').addEventListener('change', async event => {
    const file = event.target.files[0]; event.target.value = '';
    if (!file) return;
    if (!handover) {say('Open a handover before checking a plate.', true); return;}
    const bitmap = await createImageBitmap(file);
    try {
      if (bitmap.width !== width || bitmap.height !== height) {say('Use a native 10×3 plate.', true); return;}
      const context = canvas().getContext('2d'); context.drawImage(bitmap, 0, 0);
      const verdict = adjudicate(handover, $('ho-role').value, context.getImageData(0, 0, width, height).data, bitmap.width, bitmap.height);
      say(`${verdict.ok ? 'ACCEPTED' : 'REJECTED'} · ${verdict.reason} · ${verdict.detail}`, !verdict.ok);
    } finally {bitmap.close();}
  });
  render();
  // Debug/demo surface used by the browser smoke script.
  window.bitSlipHandover = {
    start: code => {handover = startHandover(code); render(); return handover;},
    get: () => handover,
    weigh: f => {handover = weighRun(handover, f); render(); return handover;},
    copy: () => {handover = copyNext(handover); render(); return handover;},
    quick: () => {handover = quickAccept(handover); render(); return handover;},
    receivePlate: () => handoverReceivePlate(handover),
    clockPlate: () => handoverClockPlate(handover),
    judge: (kind, rgba) => adjudicate(handover, kind, rgba),
    reopen: text => {handover = reopenHandover(text); render(); return handover;},
  };
}
