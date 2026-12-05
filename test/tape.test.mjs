import assert from 'node:assert/strict';
import test from 'node:test';
import {clockPlate, inspect, receivePlate} from '../src/plate.mjs';
import {copyClock, findings, weigh} from '../src/reader.mjs';
import {parity, reading} from '../src/receive.mjs';
import {modulus, recover} from '../src/repair.mjs';
import {load, receiverCSV, replay, save, traceCSV} from '../src/session.mjs';
import {instructional, mount, step} from '../src/tape.mjs';

const tape = (name = 'A') => mount(instructional[name], name === 'A' ? 3 : 5);
const times = (count, operation, state) => Array.from({length:count}).reduce(operation, state);
const full = name => times(8, step, tape(name));
const scaled = name => weigh(full(name));
const copied = name => times(8, copyClock, scaled(name));
const pixel = (data, x, y) => data.slice((y * 10 + x) * 4, (y * 10 + x) * 4 + 4);

test('tape | the physical third clock advances but delivers no bit', () => {
  const state = times(3, step, tape());
  assert.deepEqual([state.clock, state.received, state.events[2]], [3, '10', {clock:3,sample:null,received:'10'}]);
});
test('tape | scan records seven wire samples across eight clock ticks', () => {
  assert.deepEqual(full('B').events.map(e => e.sample), ['1','0','1','0',null,'1','0','1']);
});
test('tape | a genuine punched zero still reaches the receiver', () => assert.equal(times(2, step, tape()).received,'10'));
test('tape | first and last loss gates remain one tick each', () => {
  for(const gate of [1,8]) assert.equal(times(8,step,mount('10100101',gate)).events[gate-1].sample,null);
});
test('tape | invalid master or gate cannot be mounted', () => {
  for(const args of [['1001010',3],['11111111',9],['100a0101',2],['00000000',2.5]]) assert.throws(() => mount(...args),RangeError);
  assert.throws(() => step(full('A')),RangeError);
});

test('receive | two distinct actual source scans share raw bits and parity', () => {
  assert.deepEqual(reading(full('A')), {received:'1010101',parity:0});
  assert.deepEqual(reading(full('B')), reading(full('A')));
});
test('receive | receiver does not invent an eighth cell', () => assert.equal(reading(full('A')).received.length,7));
test('receive | parity appears only after all physical clocks', () => assert.equal(reading(times(7, step, tape())).parity,null));
test('receive | parity is measured on the source, including a dropped one', () => {
  const state=times(8,step,mount('10000000',1));
  assert.deepEqual(reading(state),{received:'0000000',parity:1});
});
test('receive | empty and all-one bit counts retain their parity', () => assert.deepEqual(['','11111111','11111110'].map(parity),[0,0,1]));

test('repair | fast even receipt retains five distinct compatible words', () => {
  assert.deepEqual(recover('1010101',0).map(x=>x.word),['01010101','10010101','10100101','10101001','10101010']);
});
test('repair | weighted readings pick a word while preserving two deletions', () => {
  assert.deepEqual(recover('1010101',0,1),[{word:'10010101',clocks:[2,3]}]);
  assert.deepEqual(recover('1010101',0,0),[{word:'10100101',clocks:[4,5]}]);
});
test('repair | all equal bits retain every physical placement', () => assert.deepEqual(recover('0000000',0,0),[{word:'00000000',clocks:[1,2,3,4,5,6,7,8]}]));
test('repair | weighted sum uses one based position and wraps at nine', () => assert.deepEqual(['10000000','10000001','10100101'].map(modulus),[1,0,0]));
test('repair | each seven bit receiver has nine distinct source residues', () => {
  for (let i=0; i<128; i++) {
    const bits=i.toString(2).padStart(7,'0');
    const all=[...recover(bits,0),...recover(bits,1)];
    assert.equal(new Set(all.map(x=>modulus(x.word))).size,9);
  }
});

test('reader | the physical miss needs the complete second clock scan', () => {
  const state=times(7,copyClock,scaled('A'));
  assert.equal(findings(state).confirmed,null);
  assert.equal(findings(copyClock(state)).confirmed,3);
});
test('reader | actual source B confirms physical clock five', () => assert.equal(findings(copied('B')).confirmed,5));
test('reader | reading the scale early or twice is refused', () => {
  assert.throws(()=>weigh(tape()),RangeError); assert.throws(()=>weigh(scaled('A')),RangeError);
});
test('reader | clock copy cannot start before the scale or run off the end', () => {
  assert.throws(()=>copyClock(full('B')),RangeError); assert.throws(()=>copyClock(copied('B')),RangeError);
});
test('reader | taking a scale reading leaves the original samples alone', () => {
  const initial=full('B'), state=weigh(initial);
  assert.strictEqual(state.events,initial.events); assert.equal(state.received,'1010101'); assert.equal(state.readout,0);
});

test('plate | equal receiver photos do not make distinct clock originals interchangeable', () => {
  assert.deepEqual(receivePlate(copied('A')),receivePlate(copied('B')));
  assert.match(inspect(clockPlate(copied('A')),clockPlate(copied('B'))),/contradicts/);
});
test('plate | transparent absence differs from an opaque missed sample', () => {
  const exact=clockPlate(copied('A')), omitted=[...exact]; omitted[11]=0;
  assert.deepEqual(pixel(exact,2,0),[204,116,80,255]); assert.match(inspect(exact,omitted),/Awaiting/);
});
test('plate | a completed scale puts its marker at the real residue', () => {
  assert.deepEqual(pixel(clockPlate(scaled('A')),1,1),[125,82,164,255]);
  assert.deepEqual(pixel(clockPlate(scaled('B')),0,1),[125,82,164,255]);
});
test('plate | real clock zero and one have separate original inks', () => {
  const plate=clockPlate(copied('A'));
  assert.deepEqual(pixel(plate,0,0),[42,148,116,255]); assert.deepEqual(pixel(plate,1,0),[78,109,151,255]);
});
test('plate | partial and complete copies have distinct image support', () => {
  const mid=clockPlate(times(2,copyClock,scaled('A')));
  assert.match(inspect(clockPlate(copied('A')),mid),/contradicts/); assert.match(inspect(mid,mid),/agrees/);
});

test('session | partial physical clock and dropped sample survive reopen', () => {
  const initial=times(3,step,tape());
  const restored=load(save(initial,[scaled('B')]));
  assert.deepEqual(restored.current,initial);
  assert.deepEqual(times(5,step,restored.current),full('A'));
  assert.deepEqual(restored.archive,[scaled('B')]);
});
test('session | mid copy resumes after its actual observed positions', () => {
  const partial=times(5,copyClock,scaled('B'));
  assert.deepEqual(times(3,copyClock,load(save(partial,[])).current),copied('B'));
});
test('session | an invented clock sample cannot replay', () => {
  const forged=structuredClone(full('A')); forged.events[2].sample='0';
  assert.throws(()=>replay(forged),/does not replay/);
});
test('session | compact receiver CSV matches across both real tapes', () => assert.equal(receiverCSV(full('A')),receiverCSV(full('B'))));
test('session | trace CSV preserves both actual loss and incomplete copy', () => {
  const csv=traceCSV(times(2,copyClock,scaled('A')));
  assert.match(csv,/^2,0,10,0$/m); assert.match(csv,/^3,miss,10,$/m);
});
