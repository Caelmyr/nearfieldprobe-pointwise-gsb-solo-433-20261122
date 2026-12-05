import {reading} from './receive.mjs';
import {shiftColumns, shiftPixel, shiftRow} from './shiftink.mjs';

export const width = 10;
export const height = 3;
const paper = Object.freeze([232,235,241,255]);
const ink = Object.freeze({0:[78,109,151,255], 1:[42,148,116,255]});
const skipped = Object.freeze([204,116,80,255]);
const scale = Object.freeze([125,82,164,255]);
const clear = Object.freeze([0,0,0,0]);

function blank() {return Array.from({length:width * height}, () => [...paper]);}
const index = (x, y) => y * width + x;

function paintShift(data, bytes) {
  shiftColumns.forEach((column, offset) => {data[index(column, shiftRow)] = shiftPixel(bytes[offset]);});
  return data;
}

export function receivePlate(state) {
  const data = blank();
  const frame = reading(state);
  [...frame.received].forEach((bit, column) => {data[index(column, 0)] = ink[bit];});
  if (frame.parity !== null) data[index(0, 1)] = ink[frame.parity];
  return data.flat();
}

export function clockPlate(state) {
  const data = blank();
  state.copies.forEach((sample, column) => {data[index(column, 0)] = sample === null ? [...skipped] : ink[sample];});
  if (state.readout !== null) data[index(state.readout, 1)] = [...scale];
  return data.flat();
}

// --- handover plates ------------------------------------------------------
// Same 10×3 geometry and the same inks. Evidence that has not actually been
// earned in this handover is left transparent, so an upload can never be read
// as agreeing while proof is still missing. Row 2 columns 6..9 carry the
// four-byte shift number in the self-identifying shift ink.

export function handoverReceivePlate(handover) {
  const data = blank();
  [...handover.origin.received].forEach((bit, column) => {data[index(column, 0)] = ink[bit];});
  data[index(0, 1)] = ink[handover.origin.parity];
  paintShift(data, handover.shiftBytes);
  return data.flat();
}

export function handoverClockPlate(handover) {
  const data = blank();
  // Row 0 positions beyond the replayed points are transparent: proof still
  // pending. Replayed cells then overwrite their own column with real ink.
  for (let column = handover.copies.length; column < 8; column += 1) data[index(column, 0)] = [...clear];
  handover.copies.forEach((sample, column) => {
    data[index(column, 0)] = sample === null ? [...skipped] : ink[sample];
  });
  if (handover.weighed) data[index(handover.weighed.residue, 1)] = [...scale];
  else for (let column = 0; column < width; column += 1) data[index(column, 1)] = [...clear];
  paintShift(data, handover.shiftBytes);
  return data.flat();
}

export function inspect(expected, input) {
  if (input.length !== expected.length) throw new RangeError('Use the native 10×3 plate.');
  let pending = false;
  for (let offset = 0; offset < expected.length; offset += 4) {
    if (input[offset + 3] === 0) {pending = true; continue;}
    if (expected.slice(offset, offset + 4).some((channel, i) => channel !== input[offset + i])) return 'Native plate contradicts the selected recording.';
  }
  return pending ? 'Awaiting original pixels.' : 'Native plate agrees with the selected recording.';
}
