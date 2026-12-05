import {reading} from './receive.mjs';
import {modulus, recover} from './repair.mjs';
import {wordLength} from './tape.mjs';

export function weigh(state) {
  if (state.clock !== wordLength || state.readout !== null) throw new RangeError('Complete the original scan and read the scale once.');
  return {...state, readout:modulus(state.master)};
}

export function copyClock(state) {
  if (state.readout === null || state.copies.length === wordLength) throw new RangeError('Read the scale before an eight-tick clock copy.');
  const next = state.events[state.copies.length];
  return {...state, copies:[...state.copies, next.sample]};
}

export function findings(state) {
  const frame = reading(state);
  const candidates = recover(frame.received, frame.parity, state.readout);
  const confirmed = state.copies.length === wordLength ? state.copies.indexOf(null) + 1 : null;
  return {...frame, candidates, confirmed, copied:state.copies.length};
}
