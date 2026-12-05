import {reading} from './receive.mjs';
export const width = 10;
export const height = 3;
const paper = Object.freeze([232,235,241,255]);
const ink = Object.freeze({0:[78,109,151,255], 1:[42,148,116,255]});
const skipped = Object.freeze([204,116,80,255]);
const scale = Object.freeze([125,82,164,255]);

function blank() {return Array.from({length:width * height}, () => paper);}

export function receivePlate(state) {
  const data = blank();
  const frame = reading(state);
  [...frame.received].forEach((bit, index) => {data[index] = ink[bit];});
  if (frame.parity !== null) data[width] = ink[frame.parity];
  return data.flat();
}

export function clockPlate(state) {
  const data = blank();
  state.copies.forEach((sample, offset) => {data[offset] = sample === null ? skipped : ink[sample];});
  if (state.readout !== null) data[width + state.readout] = scale;
  return data.flat();
}

export function inspect(expected, input) {
  if (input.length !== expected.length) throw new RangeError('Use the native 10×3 plate.');
  let pending = false;
  for (let offset = 0; offset < expected.length; offset += 4) {
    if (input[offset + 3] === 0) {pending = true; continue;}
    if (expected.slice(offset, offset + 4).some((channel, index) => channel !== input[offset + index])) return 'Native plate contradicts the selected recording.';
  }
  return pending ? 'Awaiting original pixels.' : 'Native plate agrees with the selected recording.';
}
