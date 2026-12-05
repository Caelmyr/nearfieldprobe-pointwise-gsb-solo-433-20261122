import {handoverClockPlate, handoverReceivePlate} from './plate.mjs';
import {parseShiftCode, readShiftBytes} from './shiftink.mjs';
import {modulus, recover} from './repair.mjs';
import {parity, reading} from './receive.mjs';
import {mount, step, wordLength} from './tape.mjs';

export const handoverSchema = 'bit-slip-handover@1';
export const receivedStream = '1010101';
export const sourceParity = 0; // even
export const originTapes = Object.freeze([
  Object.freeze({fixture:'A', master:'10010101', gate:3, residue:1}),
  Object.freeze({fixture:'B', master:'10100101', gate:5, residue:0}),
]);

function scanOriginal(origin) {
  const scan = [...Array(wordLength)].reduce(step, mount(origin.master, origin.gate));
  if (scan.received !== receivedStream) throw new RangeError('The original scan does not reproduce the handover receipt.');
  if (parity(scan.master) !== sourceParity) throw new RangeError('The original source is not even parity.');
  if (modulus(origin.master) !== origin.residue) throw new RangeError('The weighted reading disagrees with the mounted original.');
  return Object.freeze(scan);
}

// A handover starts from the receiver's original photograph and receipt, never
// from a typed punch. The two factory tapes are mounted and really scanned once
// each; every run is asserted against the shared receipt, parity and residue.
export function startHandover(shiftCode) {
  const bytes = parseShiftCode(shiftCode);
  const runs = originTapes.map(origin => Object.freeze({...origin, state:scanOriginal(origin)}));
  const frame = reading(runs[0].state);
  if (frame.parity !== sourceParity || runs[1].state.received !== frame.received) {
    throw new RangeError('The two original scans must share one receipt and parity.');
  }
  return Object.freeze({
    schema: handoverSchema,
    shiftCode: bytes.map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase(),
    shiftBytes: bytes,
    origin: {received: frame.received, parity: frame.parity},
    runs,
    status: 'open',
    weighed: null,
    copies: [],
    confirmed: null,
    result: null,
  });
}

export function candidateReport(handover) {
  return recover(handover.origin.received, handover.origin.parity);
}

export function quickEligible(handover) {
  return handover.origin.received === receivedStream
    && handover.origin.parity === sourceParity
    && candidateReport(handover).length === 5;
}

export function weighRun(handover, fixture) {
  const run = handover.runs.find(item => item.fixture === fixture);
  if (!run) throw new RangeError('Choose one of the two original factory tapes.');
  if (handover.weighed && handover.weighed.fixture !== fixture) {
    throw new RangeError('The weighted reading already belongs to the other original tape; swapping tapes invalidates this handover.');
  }
  const picked = recover(handover.origin.received, handover.origin.parity, run.residue);
  if (picked.length !== 1 || picked[0].word !== run.master) throw new RangeError('The scale did not isolate this original tape.');
  return {...handover, status: handover.status === 'quick' ? 'quick' : 'open',
    weighed:{fixture, residue:run.residue, word:picked[0].word, clocks:picked[0].clocks}};
}

export function copyNext(handover) {
  if (!handover.weighed) throw new RangeError('Read the weighted scale before replaying the physical clocks.');
  if (handover.copies.length === wordLength) throw new RangeError('All eight physical clock positions are already copied.');
  const run = handover.runs.find(item => item.fixture === handover.weighed.fixture);
  const copies = [...handover.copies, run.state.events[handover.copies.length].sample];
  const complete = copies.length === wordLength;
  const confirmed = complete ? copies.indexOf(null) + 1 : null;
  const next = {...handover, copies, confirmed};
  return complete ? {...next, status:'exact', result:finalize({...next, copies, confirmed})} : next;
}

export function finalize(handover) {
  if (!handover.weighed || handover.copies.length !== wordLength) return null;
  const run = handover.runs.find(item => item.fixture === handover.weighed.fixture);
  const missClock = handover.copies.indexOf(null) + 1;
  if (missClock !== run.gate) throw new RangeError('The replayed missing position does not match the original tape.');
  return Object.freeze({
    fixture: run.fixture,
    word: run.master,
    missClock,
    residue: handover.weighed.residue,
    received: handover.origin.received,
    parity: handover.origin.parity,
  });
}

export function quickAccept(handover) {
  if (!quickEligible(handover)) throw new RangeError('The original receipt does not support a quick acceptance.');
  return {...handover, status:'quick', result:null};
}

export function eligibility(handover) {
  const copied = handover.copies.length;
  return Object.freeze({
    receipt: handover.origin.received,
    parity: handover.origin.parity,
    candidateCount: candidateReport(handover).length,
    scaleDone: Boolean(handover.weighed),
    copiedClocks: copied,
    exactDone: Boolean(handover.result) && copied === wordLength,
    quickEligible: quickEligible(handover),
    exactEligible: Boolean(handover.weighed) && Boolean(handover.result) && copied === wordLength,
    status: handover.status,
  });
}

// --- serialisation: a reopened shift replays the same original clocks ------

export function saveHandover(handover) {
  return JSON.stringify(handover, null, 2) + '\n';
}

export function reopenHandover(text) {
  const data = JSON.parse(text);
  if (data?.schema !== handoverSchema) throw new RangeError('Open a Bit Slip handover file.');
  let handover = startHandover(data.shiftCode);
  if (data.origin.received !== handover.origin.received || data.origin.parity !== handover.origin.parity) {
    throw new RangeError('The archived receipt does not match the original scans.');
  }
  if (data.weighed) {
    handover = weighRun(handover, data.weighed.fixture);
    if (handover.weighed.word !== data.weighed.word) throw new RangeError('The archived scale reading does not replay.');
  }
  if (!Array.isArray(data.copies) || data.copies.length > wordLength) throw new RangeError('Invalid archived clock copy.');
  for (const expected of data.copies) {
    handover = copyNext(handover);
    if (handover.copies[handover.copies.length - 1] !== expected) {
      throw new RangeError('The archived clock copy does not replay on the same original.');
    }
  }
  if (data.status === 'quick' && !handover.result) handover = {...handover, status:'quick'};
  return handover;
}

// --- native plate adjudication --------------------------------------------

export function shiftOfImage(rgba, imageWidth) {
  const bytes = readShiftBytes(rgba, imageWidth);
  return bytes ? bytes.map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase() : null;
}

function samePixel(a, b) {
  return a.length === b.length && a.every((channel, index) => channel === b[index]);
}

// Adjudicate an uploaded plate against a handover. `kind` is 'receive' or
// 'clock'. A transparent evidence pixel is reported as missing proof, never as
// agreement. Wrong shift, swapped role, wrong clock and altered readings each
// produce their own distinct reason.
export function adjudicate(handover, kind, rgba, imageWidth = 10, imageHeight = 3) {
  if (imageWidth !== 10 || imageHeight !== 3) return {ok:false, reason:'size', detail:'Use a native 10×3 plate.'};
  const seenShift = shiftOfImage(rgba, imageWidth);
  if (seenShift === null) return {ok:false, reason:'shift', detail:'The four shift-number pixels are absent or unreadable.'};
  if (seenShift !== handover.shiftCode) {
    return {ok:false, reason:'shift', detail:`Plate shift ${seenShift} does not belong to shift ${handover.shiftCode}.`};
  }
  const expected = kind === 'receive' ? handoverReceivePlate(handover) : handoverClockPlate(handover);
  const pending = [];
  for (let offset = 0; offset < expected.length; offset += 4) {
    if (rgba[offset + 3] === 0) {
      pending.push(offset / 4);
      continue;
    }
    if (!samePixel(expected.slice(offset, offset + 4), rgba.slice(offset, offset + 4))) {
      return {ok:false, reason:'contradiction', detail:`Pixel r${Math.floor((offset / 4) / 10)}c${(offset / 4) % 10} contradicts the recorded original.`, pending:pending.length};
    }
  }
  if (pending.length) {
    return {ok:false, reason:'transparent',
      detail:`Awaiting original pixels at ${pending.map(p => `r${Math.floor(p / 10)}c${p % 10}`).join(', ')}.`, pending};
  }
  if (kind === 'receive' && !quickEligible(handover)) {
    return {ok:false, reason:'eligibility', detail:'The receipt cannot support an acceptance yet.'};
  }
  return {ok:true, reason:'agrees',
    detail: kind === 'receive' ? 'Receiver plate agrees; quick acceptance is supported.' : 'Clock plate agrees with the full physical replay.'};
}
