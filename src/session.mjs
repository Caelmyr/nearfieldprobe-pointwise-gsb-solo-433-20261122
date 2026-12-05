import {copyClock, weigh} from './reader.mjs';
import {reading} from './receive.mjs';
import {mount, step} from './tape.mjs';

const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);

export function actions(state) {
  return [...Array(state.events.length).fill('tick'), ...(state.readout === null ? [] : ['weigh']), ...state.copies.map(() => 'copy')];
}

export function replay(state) {
  const actionsByName = {tick:step, weigh, copy:copyClock};
  if (!Array.isArray(state?.events) || !Array.isArray(state.copies) || state.events.length > 8 || state.copies.length > 8) throw new RangeError('Invalid original tape recording.');
  const restored = actions(state).reduce((live, name) => actionsByName[name](live), mount(state.master, state.gate));
  if (Object.keys(restored).length !== Object.keys(state).length || Object.keys(restored).some(key => !equal(restored[key], state[key]))) throw new RangeError('The original physical tape does not replay.');
  return restored;
}

export function save(current, archive) {return JSON.stringify({schema:'bit-slip@1', current, archive}, null, 2) + '\n';}
export function load(text) {
  const data = JSON.parse(text);
  if (data?.schema !== 'bit-slip@1' || !Array.isArray(data.archive) || data.archive.length > 60) throw new RangeError('Open a Bit Slip shift.');
  return {current:replay(data.current), archive:data.archive.map(replay)};
}

export function receiverCSV(state) {
  const frame = reading(state);
  const header = 'receiver_index,bit,parity';
  return [header, ...[...frame.received].map((bit, index) => [index + 1, bit, frame.parity ?? ''].join(','))].join('\n') + '\n';
}

export function traceCSV(state) {
  return ['clock,original_sample,receiver_buffer,clock_copy', ...state.events.map(event =>
    [event.clock, event.sample ?? 'miss', event.received, event.clock > state.copies.length ? '' : (state.copies[event.clock - 1] ?? 'miss')].join(','))].join('\n') + '\n';
}
