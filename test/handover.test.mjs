import assert from 'node:assert/strict';
import test from 'node:test';
import {
  adjudicate, candidateReport, copyNext, eligibility, finalize, quickAccept,
  quickEligible, reopenHandover, saveHandover, startHandover, weighRun,
} from '../src/handover.mjs';
import {handoverClockPlate, handoverReceivePlate} from '../src/plate.mjs';
import {codeFromBytes, decodeShiftPixel, parseShiftCode, readShiftBytes, shiftPixel} from '../src/shiftink.mjs';

const pixel = (data, x, y) => data.slice((y * 10 + x) * 4, (y * 10 + x) * 4 + 4);
const setPixel = (data, x, y, rgba) => {data.splice((y * 10 + x) * 4, 4, ...rgba);};
const BLUE = [78, 109, 151, 255];
const GREEN = [42, 148, 116, 255];
const RUST = [204, 116, 80, 255];
const PURPLE = [125, 82, 164, 255];
const CLEAR = [0, 0, 0, 0];

const open = (code = 'DEADC0DE') => startHandover(code);
const weigh = (h, f = 'A') => weighRun(h, f);
const replayAll = h => [...Array(8)].reduce(copyNext, h);

test('handover | opening really scans both factory tapes against the receipt', () => {
  const h = open();
  assert.equal(h.origin.received, '1010101');
  assert.equal(h.origin.parity, 0);
  assert.deepEqual(h.runs.map(r => r.state.received), ['1010101', '1010101']);
  assert.deepEqual(h.runs.map(r => r.state.events[3 - 1].sample), [null, '1']);
  assert.deepEqual(h.runs.map(r => r.state.events[5 - 1].sample), ['0', null]);
  assert.equal(h.shiftCode, 'DEADC0DE');
  assert.deepEqual(h.shiftBytes, [0xDE, 0xAD, 0xC0, 0xDE]);
});

test('handover | five actual compatible even sources keep every deletion clock', () => {
  assert.deepEqual(candidateReport(open()), [
    {word: '01010101', clocks: [1]},
    {word: '10010101', clocks: [2, 3]},
    {word: '10100101', clocks: [4, 5]},
    {word: '10101001', clocks: [6, 7]},
    {word: '10101010', clocks: [8]},
  ]);
  assert.equal(quickEligible(open()), true);
});

test('handover | weighted readings isolate one word but keep two physical clocks', () => {
  const a = weigh(open('00000001'), 'A');
  assert.deepEqual([a.weighed.residue, a.weighed.word, a.weighed.clocks], [1, '10010101', [2, 3]]);
  const b = weigh(open('00000002'), 'B');
  assert.deepEqual([b.weighed.residue, b.weighed.word, b.weighed.clocks], [0, '10100101', [4, 5]]);
  assert.throws(() => weighRun(a, 'B'), /swapping tapes/);
});

test('handover | full eight-clock replay signs the unique physical missed clock', () => {
  const exact = replayAll(weigh(open(), 'A'));
  assert.equal(exact.confirmed, 3);
  assert.deepEqual(exact.result, {fixture: 'A', word: '10010101', missClock: 3, residue: 1, received: '1010101', parity: 0});
  const exactB = replayAll(weigh(open(), 'B'));
  assert.equal(exactB.confirmed, 5);
  assert.equal(exactB.result.missClock, 5);
  assert.equal(finalize(weigh(open(), 'A')), null);
});

test('handover | replay cannot start before the scale and cannot run past eight', () => {
  assert.throws(() => copyNext(open()), /weighted scale/);
  const done = replayAll(weigh(open()));
  assert.throws(() => copyNext(done), /already copied/);
});

test('handover | quick acceptance never signs a unique physical clock', () => {
  const q = quickAccept(open());
  assert.equal(q.status, 'quick');
  assert.equal(q.result, null);
  const e = eligibility(q);
  assert.deepEqual([e.quickEligible, e.exactEligible], [true, false]);
});

test('handover | slow checks after a quick acceptance keep their real records and then sign', () => {
  let h = quickAccept(open());
  h = weighRun(h, 'B');
  assert.equal(h.status, 'quick'); // earlier quick record is not erased
  h = replayAll(h);
  assert.equal(h.status, 'exact');
  assert.deepEqual(h.result.missClock, 5);
  const reopened = reopenHandover(saveHandover(h));
  assert.equal(reopened.status, 'exact');
  assert.equal(reopened.result.missClock, 5);
});

test('handover | exact eligibility requires both slow checks with proof', () => {
  const e = eligibility(replayAll(weigh(open(), 'B')));
  assert.deepEqual([e.scaleDone, e.copiedClocks, e.exactDone, e.exactEligible], [true, 8, true, true]);
});

test('handover | mid-shift save and reopen keep the same clock and replayed points', () => {
  let partial = weigh(open('AB12CD34'), 'B');
  for (let i = 0; i < 5; i += 1) partial = copyNext(partial);
  const reopened = reopenHandover(saveHandover(partial));
  assert.equal(reopened.shiftCode, 'AB12CD34');
  assert.equal(reopened.weighed.fixture, 'B');
  assert.equal(reopened.copies.length, 5);
  let finished = reopened;
  for (let i = 0; i < 3; i += 1) finished = copyNext(finished);
  assert.equal(finished.result.missClock, 5);
});

test('handover | a forged replay point is refused on reopen', () => {
  let h = weigh(open(), 'A');
  h = copyNext(h);
  const saved = JSON.parse(saveHandover(h));
  saved.copies[0] = '0';
  assert.throws(() => reopenHandover(JSON.stringify(saved)), /does not replay/);
});

test('handover | wrong or tampered shift codes are rejected', () => {
  for (const bad of ['', 'short', 'ZZZZZZZZ', '1234567']) assert.throws(() => open(bad), RangeError);
  assert.throws(() => reopenHandover(JSON.stringify({schema: 'other@1'})), /handover file/);
});

test('shift ink | bytes round-trip and stay distinct from every bench ink', () => {
  assert.deepEqual(parseShiftCode('DEADC0DE'), [0xDE, 0xAD, 0xC0, 0xDE]);
  assert.deepEqual(shiftPixel(0xDE), [221, 238, 46, 255]);
  assert.equal(decodeShiftPixel([221, 238, 46, 255]), 0xDE);
  for (const ink of [BLUE, GREEN, RUST, PURPLE, [232, 235, 241, 255]]) assert.equal(decodeShiftPixel(ink), null);
  const h = open();
  const plate = handoverReceivePlate(h);
  assert.equal(codeFromBytes(readShiftBytes(plate, 10)), 'DEADC0DE');
});

test('plates | receiver plate keeps size, positions, inks and shift code', () => {
  const plate = handoverReceivePlate(open());
  assert.equal(plate.length, 10 * 3 * 4);
  assert.deepEqual([pixel(plate, 0, 0), pixel(plate, 1, 0), pixel(plate, 6, 0)], [GREEN, BLUE, GREEN]);
  assert.deepEqual(pixel(plate, 0, 1), BLUE); // even parity bit value 0
  assert.deepEqual(pixel(plate, 6, 2), shiftPixel(0xDE));
  assert.deepEqual(pixel(plate, 9, 2), shiftPixel(0xDE));
});

test('plates | clock plate shows transparent proof gaps then the opaque miss', () => {
  const fresh = open();
  const blank = handoverClockPlate(fresh);
  assert.deepEqual(pixel(blank, 0, 0), CLEAR); // no clock replayed yet → pending
  assert.deepEqual(pixel(blank, 0, 1), CLEAR); // scale unread → pending
  let h = weigh(fresh, 'A');
  const scaled = handoverClockPlate(h);
  assert.deepEqual(pixel(scaled, 1, 1), PURPLE); // residue 1
  assert.deepEqual(pixel(scaled, 0, 0), CLEAR); // replay not started
  for (let i = 0; i < 3; i += 1) h = copyNext(h);
  const partial = handoverClockPlate(h);
  assert.deepEqual(pixel(partial, 2, 0), RUST); // clock 3 miss, opaque
  assert.deepEqual(pixel(partial, 3, 0), CLEAR); // clock 4 not replayed
  let full = h;
  for (let i = 0; i < 5; i += 1) full = copyNext(full);
  const fullPlate = handoverClockPlate(full);
  assert.deepEqual([...Array(8)].map((_, c) => pixel(fullPlate, c, 0)),
    [GREEN, BLUE, RUST, GREEN, BLUE, GREEN, BLUE, GREEN]);
});

test('adjudicate | genuine receiver and clock plates pass', () => {
  const h = replayAll(weigh(open(), 'A'));
  assert.equal(adjudicate(h, 'receive', handoverReceivePlate(h)).ok, true);
  assert.equal(adjudicate(h, 'clock', handoverClockPlate(h)).reason, 'agrees');
});

test('adjudicate | same evidence with another shift number is rejected', () => {
  const h = open('DEADC0DE');
  const other = open('11223344');
  const verdict = adjudicate(h, 'receive', handoverReceivePlate(other));
  assert.deepEqual([verdict.ok, verdict.reason], [false, 'shift']);
});

test('adjudicate | swapping plate roles is a contradiction', () => {
  const h = replayAll(weigh(open(), 'A'));
  const verdict = adjudicate(h, 'receive', handoverClockPlate(h));
  assert.deepEqual([verdict.ok, verdict.reason], [false, 'contradiction']);
});

test('adjudicate | wrong physical clock between the two tapes is caught', () => {
  const a = replayAll(weigh(open('AAAA0001'), 'A'));
  const b = replayAll(weigh(open('AAAA0001'), 'B'));
  const verdict = adjudicate(a, 'clock', handoverClockPlate(b));
  assert.deepEqual([verdict.ok, verdict.reason], [false, 'contradiction']);
});

test('adjudicate | an altered reading pixel contradicts', () => {
  const h = open();
  const plate = handoverReceivePlate(h);
  setPixel(plate, 0, 0, BLUE); // real bit is 1/green
  const verdict = adjudicate(h, 'receive', plate);
  assert.deepEqual([verdict.ok, verdict.reason], [false, 'contradiction']);
});

test('adjudicate | transparent evidence is explicitly missing, never agreement', () => {
  const h = weigh(open(), 'A');
  const plate = handoverClockPlate(h);
  setPixel(plate, 0, 0, CLEAR); // first replay still owed
  const verdict = adjudicate(h, 'clock', plate);
  assert.deepEqual([verdict.ok, verdict.reason], [false, 'transparent']);
  assert.match(verdict.detail, /r0c0/);
});

test('adjudicate | quick handover without full replay cannot pass a clock plate', () => {
  const h = quickAccept(open());
  const verdict = adjudicate(h, 'clock', handoverClockPlate(h));
  assert.deepEqual([verdict.ok, verdict.reason], [false, 'transparent']);
  assert.equal(adjudicate(h, 'receive', handoverReceivePlate(h)).ok, true);
});

test('adjudicate | wrong geometry is rejected outright', () => {
  const h = open();
  assert.equal(adjudicate(h, 'receive', new Array(9 * 3 * 4).fill(0), 9, 3).reason, 'size');
});
