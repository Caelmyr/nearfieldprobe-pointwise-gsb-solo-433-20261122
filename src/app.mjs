import {clockPlate, height, inspect, receivePlate, width} from './plate.mjs';
import {copyClock, findings, weigh} from './reader.mjs';
import {reading} from './receive.mjs';
import {load, receiverCSV, save, traceCSV} from './session.mjs';
import {instructional, mount, step, wordLength} from './tape.mjs';
import {initHandover} from './handover-ui.mjs';

const $ = id => document.getElementById(id);
let current = mount(instructional.A, 3);
let archive = [];
function element(tag, text){const item = document.createElement(tag); item.textContent = text; return item;}
function message(id, text, error = false){$(id).textContent = text; $(id).dataset.error = error;}
function track(id, slots) {
  $(id).replaceChildren(...Array.from({length:wordLength}, (_, offset) => {
    const kind = slots[offset] === undefined ? 'waiting' : (slots[offset] ?? 'miss');
    const item = element('span', kind === 'waiting' ? '·' : kind === 'miss' ? '×' : kind);
    item.dataset.sample = kind;
    item.title = `Clock ${offset + 1}: ${kind}`;
    return item;
  }));
}
function render(){
  const report = findings(current);
  $('clock').textContent = `Clock ${current.clock} / ${wordLength}`;
  track('tape', current.events.map(event => event.sample));
  track('copy-track', current.copies);
  $('received').textContent = report.received || '·';
  $('parity').textContent = report.parity === null ? 'Parity pending complete scan' : `Source parity · ${report.parity ? 'Odd' : 'Even'}`;
  $('candidates').textContent = report.parity === null ? 'Advance the original tape to read the candidates.' : `${report.candidates.length} compatible source ${report.candidates.length === 1 ? 'word' : 'words'}`;
  $('matches').replaceChildren(...report.candidates.map(({word, clocks}) => element('li', `${word} · clocks ${clocks.join(', ')}`)));
  $('scale').textContent = current.readout === null ? 'Weighted scale unread' : `Weighted scale · ${current.readout} (modulo 9)`;
  $('confirmed').textContent = report.confirmed === null ? `Clock copy · ${report.copied} / ${wordLength}` : `Physical miss · clock ${report.confirmed}`;
  $('step').disabled = current.clock === wordLength;
  $('weigh').disabled = current.clock !== wordLength || current.readout !== null;
  $('copy').disabled = current.readout === null || current.copies.length === wordLength;
  const chosen = $('view').value;
  $('view').replaceChildren(new Option('Current frame', 'current'), ...archive.map((item, offset) => new Option(`Frame ${offset + 1} · clock ${item.clock}`, String(offset))));
  if ([...$('view').options].some(option => option.value === chosen)) $('view').value = chosen;
}
function change(action, text){
  try{current = action(); render(); message('notice', text);}
  catch(error){message('notice', error.message, true);}
}
function file(id, action){
  $(id).addEventListener('change', async event => {
    const selected = event.target.files[0]; event.target.value = '';
    if (!selected) return;
    try {await action(selected);} catch(error){message('audit', error.message, true);}
  });
}
const selected = () => $('view').value === 'current' ? current : archive[Number($('view').value)];
function download(name, blob){
  const link = element('a', ''); link.href = URL.createObjectURL(blob); link.download = `bit-slip-${name}`;
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}
function image(){const canvas = element('canvas', ''); canvas.width = width; canvas.height = height; return canvas;}
function png(source, name){
  const context = image().getContext('2d');
  context.putImageData(new ImageData(new Uint8ClampedArray(source(selected())), width, height), 0, 0);
  context.canvas.toBlob(blob => download(name, blob), 'image/png');
}
function paper(name, text, type){download(name, new Blob([text], {type}));}
$('fixture').addEventListener('change', () => {
  if ($('fixture').value === 'custom') return;
  $('master').value = instructional[$('fixture').value]; $('gate').value = $('fixture').value === 'A' ? '3' : '5';
});
$('mount').addEventListener('click', () => change(() => {
  const loaded = mount($('master').value.trim(), $('gate').valueAsNumber); $('view').value = 'current'; return loaded;
}, 'Original punch tape loaded.'));
$('step').addEventListener('click', () => change(() => step(current), 'One original clock advanced.'));
$('weigh').addEventListener('click', () => change(() => weigh(current), 'Original weighted scale read once.'));
$('copy').addEventListener('click', () => change(() => copyClock(current), 'One recorded clock tick copied.'));
$('archive').addEventListener('click', () => {
  if(archive.length < 60){archive.push(structuredClone(current)); render(); message('audit', `Original frame ${archive.length} archived.`);}
  else message('audit', 'This shift already contains 60 frames.', true);
});
$('png').addEventListener('click', () => png(receivePlate, 'receiver.png'));
$('clock-png').addEventListener('click', () => png(clockPlate, 'clock.png'));
$('csv').addEventListener('click', () => paper('receiver.csv', receiverCSV(selected()), 'text/csv'));
$('trace').addEventListener('click', () => paper('clock.csv', traceCSV(selected()), 'text/csv'));
$('record').addEventListener('click', () => paper('receiver.json', JSON.stringify(reading(selected()), null, 2) + '\n', 'application/json'));
$('save').addEventListener('click', () => paper('shift.json', save(current, archive), 'application/json'));
file('open', async blob => {
  const stored = load(await blob.text()); current = stored.current; archive = stored.archive; $('view').value = 'current';
  $('fixture').value = 'custom'; $('master').value = current.master; $('gate').value = current.gate;
  render(); message('audit', 'Original shift reopened.');
});
file('verify', async blob => {
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width !== width || bitmap.height !== height) throw new RangeError('Use a native 10×3 plate.');
    const context = image().getContext('2d'); context.drawImage(bitmap, 0, 0);
    const expected = ($('plate-role').value === 'receive' ? receivePlate : clockPlate)(selected());
    const result = inspect(expected, context.getImageData(0, 0, width, height).data);
    message('audit', result, result.includes('contradicts'));
  } finally {bitmap.close();}
});
initHandover();
render();
