import assert from 'node:assert/strict';
import test from 'node:test';
import {decodePNG, encodePNG} from '../src/png.mjs';
import {clockPlate, inspect} from '../src/plate.mjs';
import {mount, step} from '../src/tape.mjs';
import {copyClock, weigh} from '../src/reader.mjs';
import {parseTapeCode, encodeTapeCode} from '../src/code.mjs';
import {
  BASE_A, MAX_NEW_PUNCHES, SPAN_CHOICES, PressError,
  openHoles, closedCells, applyPunches, clampEdges, validateClampSet,
  maximumMatching, capacityAtBlock, worstBlockCapacity, enumeratePlans,
  selectSupplement, dominates, createWorkOrder, observeBlock, selectPlan,
  punchCell, recordAttempt, installClamps, pressWorkOrder, signOff,
  serializeWorkOrder, parseWorkOrder, noteReopen, evaluateDownstream, holesToMaster,
} from '../src/press.mjs';

const T = '2026-12-05T10:00:00.000Z';
const NOW = () => T;
const times = (n, op, state) => Array.from({length: n}).reduce((s) => op(s), state);
const fullA = () => times(8, step, mount(BASE_A.master, BASE_A.gate));

function buildSignedWo1() {
  let wo = createWorkOrder({id: 'TEST-WO1', title: 't1', minConcurrent: 1, block: 6, now: T});
  wo = observeBlock(wo, 6, {now: T, source: 'test block'});
  const sel = selectSupplement(BASE_A.master, {block: 6, minConcurrent: 1});
  wo = selectPlan(wo, sel.selected, {now: T});
  wo = punchCell(wo, 2, {now: T});
  wo = recordAttempt(wo, [{id: 'K1', span: 2, pins: [2, 4]}], {now: T, label: 'real'});
  wo = installClamps(wo, [{id: 'K1', span: 2, pins: [2, 4]}], {now: T});
  wo = pressWorkOrder(wo, {now: T});
  wo = signOff(wo, {now: T});
  return wo;
}

test('model | tape A has original holes {1,4,6,8} and closed cells {2,3,5,7}', () => {
  assert.deepEqual(openHoles(BASE_A.master), [1, 4, 6, 8]);
  assert.deepEqual(closedCells(BASE_A.master), [2, 3, 5, 7]);
  assert.equal(BASE_A.master, '10010101');
});

test('model | span edges are exactly six span-2 and three span-5 pairs', () => {
  const edges = clampEdges();
  assert.equal(edges.length, 9);
  assert.deepEqual(edges.filter((e) => e.span === 2).map((e) => `${e.a}-${e.b}`),
    ['1-3', '2-4', '3-5', '4-6', '5-7', '6-8']);
  assert.deepEqual(edges.filter((e) => e.span === 5).map((e) => `${e.a}-${e.b}`),
    ['1-6', '2-7', '3-8']);
  assert.throws(() => clampEdges([3]), PressError);
});

test('punch | only closed cells may be punched and the original pattern is immutable', () => {
  const original = BASE_A.master;
  assert.equal(applyPunches(original, [2]), '11010101');
  assert.equal(applyPunches(original, [2, 3]), '11110101');
  assert.throws(() => applyPunches(original, [1]), /PUNCH_ALREADY_OPEN/);
  assert.throws(() => applyPunches(original, [9]), /BAD_CELL/);
  assert.equal(original, '10010101'); // caller string untouched
});

test('clamps | a valid span-2 clamp on holes (2,4) passes with block 6', () => {
  const master = applyPunches(BASE_A.master, [2]);
  const result = validateClampSet(master, 6, [{span: 2, pins: [2, 4]}]);
  assert.equal(result.ok, true);
});

test('clamps | wrong spacing, closed pin and blocked pin are all refused', () => {
  const master = applyPunches(BASE_A.master, [2, 3]);
  assert.equal(validateClampSet(master, 6, [{span: 3, pins: [1, 4]}]).ok, false);
  const mismatch = validateClampSet(master, 6, [{span: 2, pins: [1, 4]}]);
  assert.deepEqual(mismatch.errors.map((e) => e.code), ['SPAN_MISMATCH']);
  const closed = validateClampSet(master, 6, [{span: 2, pins: [3, 5]}]);
  assert.ok(closed.errors.some((e) => e.code === 'HOLE_NOT_OPEN' && e.hole === 5));
  const blocked = validateClampSet(master, 6, [{span: 2, pins: [4, 6]}]);
  assert.ok(blocked.errors.some((e) => e.code === 'HOLE_BLOCKED' && e.hole === 6));
});

test('clamps | two clamps sharing one hole are rejected with SHARED_HOLE', () => {
  const master = applyPunches(BASE_A.master, [3]);
  const result = validateClampSet(master, 6, [
    {id: 'A', span: 2, pins: [1, 3]},
    {id: 'B', span: 5, pins: [3, 8]},
  ]);
  assert.equal(result.ok, false);
  const shared = result.errors.find((e) => e.code === 'SHARED_HOLE');
  assert.ok(shared);
  assert.equal(shared.hole, 3);
  assert.deepEqual(shared.clampIds, ['A', 'B']);
});

test('matching | original A behind block 6 has zero clamps', () => {
  assert.equal(capacityAtBlock(BASE_A.master, 6).maxConcurrent, 0);
  assert.deepEqual(capacityAtBlock(BASE_A.master, 6).eligibleEdges, []);
});

test('planner | one punch [2] or [3] gives one clamp at block 6; [5]/[7] give none', () => {
  const plans = enumeratePlans();
  const byPunches = new Map(plans.map((p) => [p.punches.join(','), p]));
  assert.equal(capacityAtBlock(byPunches.get('2').master, 6).maxConcurrent, 1);
  assert.deepEqual(capacityAtBlock(byPunches.get('2').master, 6).placement.map((c) => c.pins), [[2, 4]]);
  assert.equal(capacityAtBlock(byPunches.get('3').master, 6).maxConcurrent, 1);
  assert.equal(capacityAtBlock(byPunches.get('5').master, 6).maxConcurrent, 0);
  assert.equal(capacityAtBlock(byPunches.get('7').master, 6).maxConcurrent, 0);
});

test('planner | P={2,3} is the unique <=2-punch plan with two clamps behind block 6', () => {
  const sel = selectSupplement(BASE_A.master, {block: 6, minConcurrent: 2});
  assert.deepEqual(sel.selected.punches, [2, 3]);
  assert.equal(sel.selected.atBlockCapacity, 2);
  const placements = sel.selected.atBlockPlacement.map((c) => c.pins.map(String).join('-')).sort();
  assert.deepEqual(placements, ['1-3', '2-4']);
  const others = sel.table.filter((p) => p.punches.join(',') !== '2,3');
  assert.ok(others.every((p) => p.atBlockCapacity < 2));
});

test('planner | P={2,3} guarantees two clamps for every possible blocked hole', () => {
  const worst = worstBlockCapacity(applyPunches(BASE_A.master, [2, 3]));
  assert.equal(worst.worst, 2);
  assert.deepEqual(worst.worstBlocks.sort((a, b) => a - b), [1, 2, 3, 4, 6, 8]);
});

test('planner | WO1 selector picks the minimal-punch tie [2] and keeps [3] as runner-up', () => {
  const sel = selectSupplement(BASE_A.master, {block: 6, minConcurrent: 1});
  assert.deepEqual(sel.selected.punches, [2]);
  assert.deepEqual(sel.frontier.map((p) => p.punches.join('+')).sort(), ['2', '2+3', '3']);
  assert.deepEqual(sel.runnersUp.map((p) => p.punches), [[3], [2, 3]]);
  // Dominance rule: the two one-punch plans are not dominated by each other.
  const p2 = sel.table.find((p) => p.punches.join() === '2');
  const p3 = sel.table.find((p) => p.punches.join() === '3');
  const p23 = sel.table.find((p) => p.punches.join() === '2,3');
  assert.equal(dominates(p2, p3), false);
  assert.equal(dominates(p3, p2), false);
  assert.equal(dominates(p2, p23), false); // fewer punches but lower guarantee
  assert.equal(dominates(p23, p2), false); // higher guarantee but more punches
  // A two-punch one-capacity plan is dominated by the one-punch [2].
  const p25 = sel.table.find((p) => p.punches.join() === '2,5');
  assert.equal(dominates(p2, p25), true);
});

test('workorder | full WO1 lifecycle records attempt, install, press and sign-off', () => {
  const wo = buildSignedWo1();
  assert.equal(wo.stage, 'signed');
  assert.deepEqual(wo.copy.punches, [2]);
  assert.equal(wo.copy.master, '11010101');
  assert.equal(wo.attempts[0].verdict, 'accepted');
  assert.equal(wo.install.clamps[0].span, 2);
  assert.equal(wo.press.result, 'pressed');
  assert.equal(wo.signoff.verdict, 'qualified');
  const kinds = wo.events.map((e) => e.kind);
  assert.deepEqual(kinds, ['block-observed', 'plan-selected', 'hole-punched', 'hole-inspected', 'clamp-attempt', 'pins-dropped', 'press-cycle', 'workorder-signed']);
});

test('workorder | a rejected contention attempt stays visible and blocks installation', () => {
  let wo = createWorkOrder({id: 'CONTENT', minConcurrent: 1, block: 6, now: T});
  wo = observeBlock(wo, 6, {now: T});
  wo = selectPlan(wo, selectSupplement(BASE_A.master, {block: 6, minConcurrent: 1}).table.find((p) => p.punches.join() === '3'), {now: T});
  wo = punchCell(wo, 3, {now: T});
  wo = recordAttempt(wo, [
    {id: 'A', span: 2, pins: [1, 3]},
    {id: 'B', span: 5, pins: [3, 8]},
  ], {now: T, label: '抢孔演示'});
  assert.equal(wo.attempts[0].verdict, 'rejected');
  assert.match(JSON.stringify(wo.attempts[0].errors), /SHARED_HOLE/);
  assert.throws(() => installClamps(wo, [
    {id: 'A', span: 2, pins: [1, 3]},
    {id: 'B', span: 5, pins: [3, 8]},
  ], {now: T}), /SHARED_HOLE/);
  // A single legal clamp on the same copy installs and presses.
  wo = installClamps(wo, [{id: 'B', span: 5, pins: [3, 8]}], {now: T});
  wo = pressWorkOrder(wo, {now: T});
  assert.equal(wo.stage, 'pressed');
});

test('workorder | punch limit and finalized guard hold', () => {
  let wo = createWorkOrder({id: 'LIM', minConcurrent: 2, block: 6, now: T});
  wo = observeBlock(wo, 6, {now: T});
  wo = punchCell(wo, 2, {now: T});
  wo = punchCell(wo, 3, {now: T});
  assert.throws(() => punchCell(wo, 5, {now: T}), /PUNCH_LIMIT/);
  const signed = buildSignedWo1();
  assert.throws(() => punchCell(signed, 3), /WORKORDER_FINALIZED/);
  assert.throws(() => pressWorkOrder(signed), /WORKORDER_FINALIZED/);
});

test('workorder | block must sit on an already open hole', () => {
  const wo = createWorkOrder({id: 'BLK', now: T});
  assert.throws(() => observeBlock(wo, 3, {now: T}), /BLOCK_NOT_ON_OPEN_HOLE/);
  assert.doesNotThrow(() => observeBlock(wo, 8, {now: T}));
});

test('workorder | save at first punch, reopen and resume with holes intact', () => {
  let wo = createWorkOrder({id: 'WO2', minConcurrent: 2, block: 6, now: T});
  wo = observeBlock(wo, 6, {now: T});
  const sel = selectSupplement(BASE_A.master, {block: 6, minConcurrent: 2});
  wo = selectPlan(wo, sel.selected, {now: T});
  wo = punchCell(wo, 2, {now: T}); // first new hole only
  const checkpoint = serializeWorkOrder(wo);
  const reopened = parseWorkOrder(checkpoint);
  assert.deepEqual(reopened.copy.punches, [2]);
  assert.equal(reopened.copy.master, '11010101');
  noteReopen(reopened, {loadedFrom: 'checkpoint-after-first-punch.json', remainingSteps: ['punch-3', 'attempt-clamps', 'install', 'press', 'sign']});
  const resumed = punchCell(reopened, 3, {now: T});
  assert.deepEqual(resumed.copy.punches, [2, 3]);
  assert.equal(resumed.copy.master, '11110101');
  const set = [
    {id: 'K1', span: 2, pins: [2, 4]},
    {id: 'K2', span: 5, pins: [3, 8]},
  ];
  recordAttempt(resumed, set, {now: T});
  installClamps(resumed, set, {now: T});
  pressWorkOrder(resumed, {now: T});
  signOff(resumed, {now: T});
  const final = parseWorkOrder(serializeWorkOrder(resumed));
  assert.equal(final.stage, 'signed');
  assert.equal(final.resume.loadedFrom, 'checkpoint-after-first-punch.json');
});

test('workorder | tampered punch record fails reopen validation', () => {
  const wo = buildSignedWo1();
  const text = serializeWorkOrder(wo);
  const forged = JSON.parse(text);
  forged.copy.master = '11111111';
  assert.throws(() => parseWorkOrder(JSON.stringify(forged)), /续作被拒绝/);
});

test('downstream | fixed span 2 releases with two disjoint clamps on WO2 tape', () => {
  const holes = openHoles('11110101'); // P={2,3} copy
  const result = evaluateDownstream({holes, blockHole: 6, fixedSpan: 2, required: 2, at: T});
  assert.equal(result.verdict, 'release');
  assert.equal(result.capacity, 2);
  assert.deepEqual(result.placement.map((c) => c.pins.map(String).join('-')).sort(), ['1-3', '2-4']);
});

test('downstream | fixed span 5 rejects with only one legal clamp behind block 6', () => {
  const result = evaluateDownstream({holes: openHoles('11110101'), blockHole: 6, fixedSpan: 5, required: 2, at: T});
  assert.equal(result.verdict, 'reject');
  assert.equal(result.reasonCode, 'INSUFFICIENT_CLAMPS');
  assert.equal(result.capacity, 1);
  assert.deepEqual(result.placement.map((c) => c.pins), [[3, 8]]);
});

test('downstream | missing block or spacing measurement is pending, never guessed', () => {
  assert.equal(evaluateDownstream({holes: [1, 2, 3, 4, 6, 8], blockHole: null, fixedSpan: 2}).verdict, 'pending');
  const missingSpacing = evaluateDownstream({holes: [1, 2, 3, 4, 6, 8], blockHole: 6, fixedSpan: null});
  assert.equal(missingSpacing.verdict, 'pending');
  assert.deepEqual(missingSpacing.missing, ['fixedSpan']);
  assert.equal(evaluateDownstream({holes: [], blockHole: 6, fixedSpan: 2}).verdict, 'pending');
});

test('code | tape codes round-trip and presets resolve gates', () => {
  const code = encodeTapeCode({tape: 'A', master: '10010101', gate: 3});
  assert.equal(code, 'BSLIP/A/10010101/G3');
  assert.deepEqual(parseTapeCode(code), {tape: 'A', master: '10010101', gate: 3, shift: null});
  assert.equal(parseTapeCode('BS-A-10010101-G3').gate, 3);
  assert.equal(parseTapeCode('A').master, '10010101');
  assert.equal(parseTapeCode('B').gate, 5);
  assert.throws(() => parseTapeCode('BSLIP/X/111/G1'), /无法识别/);
});

test('png | encoded 10x3 clock plate decodes and passes the original inspect check', () => {
  let state = times(8, step, mount(BASE_A.master, BASE_A.gate));
  state = weigh(state);
  state = times(8, copyClock, state);
  const expected = clockPlate(state);
  const png = encodePNG(10, 3, expected);
  const decoded = decodePNG(png);
  assert.equal(decoded.width, 10);
  assert.equal(decoded.height, 3);
  assert.deepEqual([...decoded.data], expected);
  assert.match(inspect(expected, decoded.data), /agrees/);
});

test('png | a punched custom readback plate carries the new green hole at clock 3', () => {
  // WO-ALT copy P=[3] = 10110101; second pass moves the gate to 7 so clock 3
  // is sampled for real as '1'.
  let state = times(8, step, mount('10110101', 7));
  state = weigh(state);
  state = times(8, copyClock, state);
  const plate = clockPlate(state);
  const png = encodePNG(10, 3, plate);
  const check = inspect(plate, decodePNG(png).data);
  assert.match(check, /agrees/);
  // pixel at column 2, row 0 is the clock-3 sample -> green ink for bit 1
  const pixel = (x, y) => plate.slice((y * 10 + x) * 4, (y * 10 + x) * 4 + 4);
  assert.deepEqual(pixel(2, 0), [42, 148, 116, 255]);
});
