export const wordLength = 8;
export const instructional = Object.freeze({A:'10010101', B:'10100101'});

export function mount(master, gate) {
  if (!/^[01]{8}$/.test(master) || typeof master !== 'string') throw new RangeError('Enter eight punch marks.');
  if (!Number.isInteger(gate) || gate < 1 || gate > wordLength) throw new RangeError('Choose a loss gate from 1 to 8.');
  return {master, gate, clock:0, received:'', events:[], readout:null, copies:[]};
}

export function step(state) {
  if (state.clock === wordLength) throw new RangeError('The original tape is fully scanned.');
  const clock = state.clock + 1;
  const sample = clock === state.gate ? null : state.master[clock - 1];
  const received = sample === null ? state.received : state.received + sample;
  return {...state, clock, received, events:[...state.events, {clock, sample, received}]};
}
