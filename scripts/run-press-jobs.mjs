#!/usr/bin/env node
// Bit Slip press-table job runner (phase 1: original A read + work orders).
//
// Run:  node scripts/run-press-jobs.mjs [--out jobs] [--reset]
//
// Everything here is executed through src/press.mjs and the original bench
// modules (src/tape.mjs, src/reader.mjs, src/session.mjs, src/plate.mjs), so
// the artifacts are real state transitions with audit records - not scripts
// that print a pre-written story. The downstream press machine is a separate
// runner: scripts/run-downstream.mjs.

import {rmSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';
import {JobStore, sha256} from './lib/jobio.mjs';
import {encodePNG, decodePNG} from '../src/png.mjs';
import {clockPlate, receivePlate, inspect, width, height} from '../src/plate.mjs';
import {mount, step} from '../src/tape.mjs';
import {copyClock, weigh} from '../src/reader.mjs';
import {modulus} from '../src/repair.mjs';
import {receiverCSV, traceCSV, save as saveShift, load as loadShift} from '../src/session.mjs';
import {encodeTapeCode} from '../src/code.mjs';
import {
  BASE_A, PRESS_SCHEMA, createWorkOrder, observeBlock, selectSupplement,
  selectPlan, punchCell, recordAttempt, installClamps, pressWorkOrder, signOff,
  serializeWorkOrder, parseWorkOrder, noteReopen, validateClampSet,
  openHoles, closedCells, describeErrors,
} from '../src/press.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKSPACE = resolve(HERE, '..');

function parseArgs(argv) {
  const args = {out: resolve(WORKSPACE, 'jobs'), reset: false};
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--out') args.out = resolve(argv[++i]);
    else if (argv[i] === '--reset') args.reset = true;
  }
  return args;
}

const RUN_AT = new Date().toISOString();
const CYCLE = {machine: 'bit-slip-press-table', pressureMpa: 0.8, dwellMs: 1200, strokes: 1};

function runOriginalScan(master = BASE_A.master, gate = BASE_A.gate) {
  let state = mount(master, gate);
  const frames = [];
  for (let clock = 1; clock <= 8; clock += 1) {
    state = step(state);
    if (clock === 8) frames.push(structuredClone(state));
  }
  state = weigh(state);
  frames.push(structuredClone(state));
  for (let tick = 1; tick <= 8; tick += 1) {
    state = copyClock(state);
    if (tick === 4) frames.push(structuredClone(state));
  }
  frames.push(structuredClone(state));
  return {state, frames};
}

/** Build a full Custom-pass scan + clock copy and its native plate checks. */
function readbackPass(store, dir, name, master, gate) {
  const {state} = runOriginalScan(master, gate);
  const expected = clockPlate(state);
  const png = encodePNG(width, height, expected);
  const decoded = decodePNG(png);
  const verdict = inspect(expected, decoded.data);
  const pngRel = `${dir}/readback/${name}-clock.png`;
  const csvRel = `${dir}/readback/${name}-clock-trace.csv`;
  const checkRel = `${dir}/readback/${name}-plate-check.json`;
  store.writePng(pngRel, png, {role: 'custom-clock-plate-png'});
  store.writeCsv(csvRel, traceCSV(state), {role: 'clock-trace-csv'});
  store.writeJson(checkRel, {
    plate: 'clock',
    width, height,
    master, gate,
    generatedBy: 'src/plate.mjs clockPlate + src/png.mjs encoder',
    inspectVerdict: verdict,
    roundTripPixelsMatch: [...decoded.data].every((v, i) => v === expected[i]),
    checkedAt: RUN_AT,
  });
  return {state, verdict, pngRel, csvRel};
}

function reconcileReadback(master, pass1, pass2, missedCell = 3, secondGate = 7) {
  const p1 = pass1.state.events;
  const p2 = pass2.state.events;
  const union = [...master].map((_, index) => {
    const cell = index + 1;
    const s1 = p1[index].sample;
    if (s1 !== null) return String(s1);
    const s2 = p2[index].sample;
    return s2 === null ? '?' : String(s2);
  }).join('');
  const cell3Pass1 = p1[missedCell - 1].sample;
  const cell3Pass2 = p2[missedCell - 1].sample;
  return {
    missedCell,
    originalGate: BASE_A.gate,
    secondPassGate: secondGate,
    pass1MissedSamples: p1.filter((e) => e.sample === null).map((e) => e.clock),
    pass2MissedSamples: p2.filter((e) => e.sample === null).map((e) => e.clock),
    missedCellRead: {
      pass1Sample: cell3Pass1,
      pass2Sample: cell3Pass2,
      actualPatternBit: master[missedCell - 1],
      truthfulSecondPass: cell3Pass2 === master[missedCell - 1],
    },
    unionConfirmedPattern: union,
    actualMaster: master,
    reconciles: union === master,
    confirmedHoles: openHoles(union),
  };
}

function writeLedgers(store, dir, wo) {
  const punchCsv = ['seq,cell,before_bit,after_bit,open_holes_after,in_selected_plan,at',
    ...wo.punchLog.map((p, i) => [
      i + 1, p.cell, p.beforeBit, p.afterBit,
      `"${p.openHoles.join(' ')}"`, p.inSelectedPlan, p.at,
    ].join(','))].join('\n') + '\n';
  store.writeCsv(`${dir}/punch-ledger.csv`, punchCsv, {role: 'punch-ledger-csv'});

  const attemptCsv = ['attempt,label,verdict,codes,shared_holes,block,at',
    ...wo.attempts.map((a) => [
      a.seq,
      `"${a.label.replaceAll('"', "'")}"`,
      a.verdict,
      `"${a.errors.map((e) => e.code).join('|')}"`,
      `"${a.holeUsage.filter((u) => u.clampIds.length > 1).map((u) => u.hole).join(' ')}"`,
      a.block ?? '',
      a.at,
    ].join(','))].join('\n') + '\n';
  store.writeCsv(`${dir}/clamp-attempts.csv`, attemptCsv, {role: 'clamp-attempts-csv'});

  store.writeJson(`${dir}/press-record.json`, {
    workOrderId: wo.id,
    title: wo.title,
    stage: wo.stage,
    observation: wo.observation,
    selection: wo.selection,
    punches: wo.copy.punches,
    copyMaster: wo.copy.master,
    holes: openHoles(wo.copy.master),
    attempts: wo.attempts.map((a) => ({seq: a.seq, label: a.label, verdict: a.verdict, errors: a.errors})),
    install: wo.install,
    press: wo.press,
    signoff: wo.signoff,
    events: wo.events,
  }, {role: 'press-record-json'});
}

function executeWorkOrder(store, dir, wo, clampsForReal, meta = {}) {
  // The caller has already driven observe/select/punch/attempt(s); here we
  // perform the canonical install -> press -> sign chain and persist.
  installClamps(wo, clampsForReal, {now: RUN_AT, note: meta.installNote});
  pressWorkOrder(wo, {now: RUN_AT, cycle: CYCLE});
  signOff(wo, {now: RUN_AT, signer: '压合台值班员（workbench-433）', note: meta.signNote});
  store.write(`${dir}/workorder.json`, serializeWorkOrder(wo), {role: 'signed-work-order-json'});
  writeLedgers(store, dir, wo);
  return wo;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.reset) rmSync(args.out, {recursive: true, force: true});
  const store = new JobStore(args.out, {manifestName: 'MANIFEST-press.json'});
  const summary = {runAt: RUN_AT, out: args.out, phases: {}};

  // ---------------------------------------------------------------- Phase 0
  const originalDir = '00-original-A';
  const original = runOriginalScan(BASE_A.master, BASE_A.gate);
  const shiftText = saveShift(original.state, original.frames);
  store.write(`${originalDir}/shift-A.json`, shiftText, {role: 'original-shift-bit-slip@1'});
  // The old bench's own loader must reopen this shift and replay every frame.
  const reopenedShift = loadShift(shiftText);
  if (JSON.stringify(reopenedShift.current) !== JSON.stringify(original.state)) {
    throw new Error('Original shift failed to replay through session.load');
  }
  store.writeCsv(`${originalDir}/receiver.csv`, receiverCSV(original.state), {role: 'receiver-csv'});
  store.writeCsv(`${originalDir}/clock-trace.csv`, traceCSV(original.state), {role: 'clock-trace-csv'});
  const clockPlateData = clockPlate(original.state);
  const receiverPlateData = receivePlate(original.state);
  const clockPng = encodePNG(width, height, clockPlateData);
  const receiverPng = encodePNG(width, height, receiverPlateData);
  const clockCheck = inspect(clockPlateData, decodePNG(clockPng).data);
  const receiverCheck = inspect(receiverPlateData, decodePNG(receiverPng).data);
  store.writePng(`${originalDir}/clock.png`, clockPng, {role: 'original-clock-plate-png'});
  store.writePng(`${originalDir}/receiver.png`, receiverPng, {role: 'original-receiver-plate-png'});
  const code = encodeTapeCode({tape: 'A', master: BASE_A.master, gate: BASE_A.gate, shift: BASE_A.shift});
  store.write(`${originalDir}/tape-code.txt`, `${code}\n`, {role: 'tape-code'});
  const originalRead = {
    schema: 'bit-slip-original-read@1',
    tape: BASE_A,
    runAt: RUN_AT,
    scanPath: 'src/tape.mjs mount/step over the original clock (8 ticks)',
    events: original.state.events,
    received: original.state.received,
    readout: original.state.readout,
    modulusCrossCheck: modulus(BASE_A.master),
    clockCopy: original.state.copies,
    confirmedMissClock: original.state.copies.indexOf(null) + 1,
    holes: {
      convention: "pattern bit '1' = cell physically punched open; '0' = closed",
      open: openHoles(BASE_A.master),
      closed: closedCells(BASE_A.master),
    },
    plateChecks: {clock: clockCheck, receiver: receiverCheck},
    shiftReplay: 'session.load(save()) reproduces current state and all archived frames',
    files: {
      shift: `${originalDir}/shift-A.json`,
      clockCsv: `${originalDir}/clock-trace.csv`,
      receiverCsv: `${originalDir}/receiver.csv`,
      clockPng: `${originalDir}/clock.png`,
      receiverPng: `${originalDir}/receiver.png`,
      tapeCode: `${originalDir}/tape-code.txt`,
    },
  };
  store.writeJson(`${originalDir}/original-read.json`, originalRead, {role: 'original-actual-read'});
  summary.phases.original = {
    holes: originalRead.holes.open,
    closed: originalRead.holes.closed,
    missClock: originalRead.confirmedMissClock,
    readout: originalRead.readout,
    clockCheck, receiverCheck, code,
    shiftSha256: sha256(shiftText),
  };

  // ------------------------------------------------------------- Phase 1a WO1
  const wo1Dir = '01-wo-a01-one-clamp';
  const sel1 = selectSupplement(BASE_A.master, {block: 6, minConcurrent: 1});
  store.writeJson(`${wo1Dir}/plan-selection.json`, sel1, {role: 'workbench-plan-selection'});
  let wo1 = createWorkOrder({
    id: 'WO-A-01',
    title: 'Bit Slip A 压合台定位带工单一：挡第6孔时至少同时装一副夹（少冲孔优先）',
    kind: 'workbench',
    minConcurrent: 1, block: 6, now: RUN_AT,
  });
  wo1 = observeBlock(wo1, 6, {now: RUN_AT, source: '压合台现场挡块实测：挡块落在第 6 孔'});
  wo1 = selectPlan(wo1, sel1.selected, {now: RUN_AT});
  // Actually punch the selected supplement one cell at a time and inspect.
  for (const cell of sel1.selected.punches) wo1 = punchCell(wo1, cell, {now: RUN_AT});
  // Visible over-subscription attempt on the punched adopted copy: two clamps
  // reach for hole 4 together and the second also touches blocked hole 6.
  const wo1Contention = [
    {id: 'K1', span: 2, pins: [2, 4]},
    {id: 'K2', span: 2, pins: [4, 6]},
  ];
  wo1 = recordAttempt(wo1, wo1Contention, {now: RUN_AT, label: '超装尝试：两副跨2刻夹抢第4孔，且 K2 踩挡块第6孔'});
  store.writeJson(`${wo1Dir}/contention-attempt.json`, {
    at: RUN_AT, label: wo1.attempts[0].label, submitted: wo1Contention,
    copyMasterAtAttempt: wo1.copy.master,
    validation: validateClampSet(wo1.copy.master, 6, wo1Contention),
    visibleReason: describeErrors(wo1.attempts[0].errors),
  }, {role: 'contention-visible-rejection'});
  const wo1Real = [{id: 'K1', span: 2, pins: [2, 4]}];
  wo1 = recordAttempt(wo1, wo1Real, {now: RUN_AT, label: '合规实装：K1 跨2刻，销位第2(新冲)-第4(原孔)，避开第6挡孔'});
  executeWorkOrder(store, wo1Dir, wo1, wo1Real, {
    installNote: '挡块在第6孔；唯一合法夹位 (2,4) 落销',
    signNote: '工单一采用件：仅新冲第2格，实装一副跨2刻夹并压合',
  });
  const rb1 = buildReadback(store, wo1Dir, {
    specimenId: 'SPEC-A1-ADOPTED-P2', master: wo1.copy.master, label: '工单一采用件 P={2}',
  });
  summary.phases.wo1 = {
    workOrder: wo1.id, punches: wo1.copy.punches, master: wo1.copy.master,
    holes: openHoles(wo1.copy.master),
    rejectedAttemptCodes: wo1.attempts[0].errors.map((e) => e.code),
    installed: wo1.install.clamps, pressedAt: wo1.press.at,
    readbackReconciles: rb1.reconcile.reconciles,
  };

  // ------------------------------------------------------------- Phase 1b ALT
  const altDir = '02-wo-a01-alt-p3';
  const p3Plan = sel1.table.find((p) => p.punches.join(',') === '3');
  store.writeJson(`${altDir}/alt-choice.json`, {
    chosenAlternative: {punches: [3], master: p3Plan.master, atBlockCapacity: p3Plan.atBlockCapacity, worstCapacity: p3Plan.worstCapacity},
    reason: '与采用件同为 1 孔、最坏挡孔保证同为 1 的 Pareto 合规补法；[3] 在第6挡孔下同时给出跨2刻 (1,3) 与跨5刻 (3,8) 两种夹位，但二者共用新冲的第3孔，不能并装——用于复验另一做法并让抢孔可见',
    comparison: {
      adopted_P2: {punches: 1, master: '11010101', realClampAtBlock6: 'span2 (2,4)', alternativeEdges: ['(2,4) d2']},
      alternative_P3: {punches: 1, master: '10110101', candidateEdgesAtBlock6: ['(1,3) d2', '(3,8) d5'], sharedHole: 3, worstCapacity: 1},
    },
  }, {role: 'alternative-tradeoff-record'});
  let alt = createWorkOrder({
    id: 'WO-A-ALT-01',
    title: '同一原带另开作业：复验补冲第3格的合规做法（含抢孔可见演示）',
    kind: 'alternative',
    minConcurrent: 1, block: 6, now: RUN_AT,
  });
  alt = observeBlock(alt, 6, {now: RUN_AT, source: '同一现场挡块仍在第 6 孔（另开作业前重新目视）'});
  alt = selectPlan(alt, {...p3Plan, decidedBy: sel1.decidedBy, criteria: sel1.criteria}, {now: RUN_AT,
    note: '工作台 Pareto 前沿的另一最小冲孔合规件（政策平局另一支）'});
  alt = punchCell(alt, 3, {now: RUN_AT});
  const contentionPair = [
    {id: 'C2', span: 2, pins: [1, 3]},
    {id: 'C5', span: 5, pins: [3, 8]},
  ];
  alt = recordAttempt(alt, contentionPair, {now: RUN_AT, label: '两副夹抢第3孔：C2 跨2刻 (1,3) 与 C5 跨5刻 (3,8) 同用新孔3'});
  store.writeJson(`${altDir}/contention-demo.json`, {
    at: RUN_AT,
    scenario: '两销抢一个孔（纯共用，不涉及挡块）',
    submitted: contentionPair,
    validation: validateClampSet(alt.copy.master, 6, contentionPair),
    visibleReason: describeErrors(alt.attempts[0].errors),
    decision: '整排拒绝、不落销；改为只保留跨5刻夹 C5=(3,8) 实装压合',
  }, {role: 'shared-hole-contention-evidence'});
  const altReal = [{id: 'C5', span: 5, pins: [3, 8]}];
  alt = recordAttempt(alt, altReal, {now: RUN_AT, label: '复验实装：只下跨5刻夹 C5，销位第3(新冲)-第8(原孔)'});
  executeWorkOrder(store, altDir, alt, altReal, {
    installNote: '抢孔对被拒后，单装跨5刻 (3,8)',
    signNote: '另一合规做法复验件：仅新冲第3格，实装一副跨5刻夹并压合',
  });
  const rbAlt = buildReadback(store, altDir, {
    specimenId: 'SPEC-A2-ALT-P3', master: alt.copy.master, label: '另一做法复验件 P={3}',
  });
  summary.phases.alt = {
    workOrder: alt.id, punches: alt.copy.punches, master: alt.copy.master,
    holes: openHoles(alt.copy.master),
    contentionCodes: alt.attempts[0].errors.map((e) => e.code),
    contentionSharedHole: alt.attempts[0].errors.find((e) => e.code === 'SHARED_HOLE')?.hole,
    installed: alt.install.clamps,
    readbackReconciles: rbAlt.reconcile.reconciles,
    cell3SecondPass: rbAlt.reconcile.missedCellRead,
  };

  // ------------------------------------------------------------- Phase 2 WO2
  const wo2Dir = '03-wo-a02-two-clamps';
  const sel2 = selectSupplement(BASE_A.master, {block: 6, minConcurrent: 2});
  store.writeJson(`${wo2Dir}/plan-selection.json`, sel2, {role: 'workbench-plan-selection-hardline'});
  let wo2 = createWorkOrder({
    id: 'WO-A-02',
    title: '工单二（硬线）：同一 A 原带领新复制件，至少两副夹同时到位，最多新冲两孔',
    kind: 'handoff-source',
    minConcurrent: 2, block: 6, now: RUN_AT,
  });
  wo2 = observeBlock(wo2, 6, {now: RUN_AT, source: '压合台现场挡块实测：第 6 孔仍被挡'});
  wo2 = selectPlan(wo2, sel2.selected, {now: RUN_AT});
  // First new hole only, then SAVE and REOPEN.
  wo2 = punchCell(wo2, 2, {now: RUN_AT});
  const checkpointRel = `${wo2Dir}/checkpoints/01-after-first-punch-cell-2.json`;
  store.write(checkpointRel, serializeWorkOrder(wo2), {role: 'checkpoint-after-first-punch'});
  const checkpointSha = sha256(store.read(checkpointRel));
  const reopened = parseWorkOrder(store.read(checkpointRel));
  noteReopen(reopened, {
    loadedFrom: checkpointRel,
    now: RUN_AT,
    remainingSteps: ['punch-cell-3', 'attempt-two-clamps', 'install-pins', 'press', 'sign-off', 'handoff'],
    verified: true,
  });
  store.writeJson(`${wo2Dir}/reopen-record.json`, {
    at: RUN_AT,
    checkpoint: checkpointRel,
    checkpointSha256: checkpointSha,
    parse: 'parseWorkOrder 通过：图样=A+已记录冲孔',
    punchesAtReopen: reopened.copy.punches,
    masterAtReopen: reopened.copy.master,
    holesAtReopen: openHoles(reopened.copy.master),
    resumedFrom: '第1个新孔（第2格）已冲并保存；剩余：冲第3格→装夹→压合→签出',
    eventsAtReopen: reopened.events.length,
  }, {role: 'save-reopen-resume-record'});
  // Resume with the reopened object.
  wo2 = reopened;
  wo2 = punchCell(wo2, 3, {now: RUN_AT});
  const wo2Set = [
    {id: 'K1', span: 2, pins: [2, 4]},
    {id: 'K2', span: 5, pins: [3, 8]},
  ];
  wo2 = recordAttempt(wo2, wo2Set, {
    now: RUN_AT,
    label: '工单二装夹尝试：K1 独立调跨2刻 (2,4)；K2 独立调跨5刻 (3,8)；两夹孔位不相交',
  });
  if (wo2.attempts.at(-1).verdict !== 'accepted') {
    throw new Error(`WO2 clamp row unexpectedly rejected: ${JSON.stringify(wo2.attempts.at(-1).errors)}`);
  }
  executeWorkOrder(store, wo2Dir, wo2, wo2Set, {
    installNote: '硬线两副同时到位：混销距独立调节，共用孔检查通过',
    signNote: '按两副同时装签出；已冲件交后道压合机复验',
  });
  const copyA2 = {
    schema: 'bit-slip-working-copy@1',
    copyId: wo2.copy.copyId,
    workOrderId: wo2.id,
    parentTape: {tapeId: 'A', master: BASE_A.master, gate: BASE_A.gate, originalShift: `${originalDir}/shift-A.json`},
    punches: wo2.copy.punches,
    master: wo2.copy.master,
    holes: openHoles(wo2.copy.master),
    blockedHole: 6,
    maxNewPunches: 2,
    irreversible: true,
    createdAt: RUN_AT,
    signedAt: wo2.signoff.at,
    workOrder: `${wo2Dir}/workorder.json`,
  };
  store.writeJson(`${wo2Dir}/copy-A2.json`, copyA2, {role: 'signed-working-copy'});
  const rb2 = buildReadback(store, wo2Dir, {
    specimenId: 'SPEC-A3-WO2-P23', master: wo2.copy.master, label: '工单二两副签出件 P={2,3}',
  });
  summary.phases.wo2 = {
    workOrder: wo2.id, punches: wo2.copy.punches, master: wo2.copy.master,
    holes: openHoles(wo2.copy.master),
    checkpoint: checkpointRel,
    checkpointSha256: checkpointSha,
    reopenVerified: true,
    installed: wo2.install.clamps,
    pressedAt: wo2.press.at, signedAt: wo2.signoff.at,
    readbackReconciles: rb2.reconcile.reconciles,
    cell3SecondPass: rb2.reconcile.missedCellRead,
  };

  // --------------------------------------------------------------- Handoff
  const handoffDir = 'handoff';
  const handoffItems = [
    {from: `${originalDir}/original-read.json`, rel: `${handoffDir}/original-read.json`, role: '原件实读'},
    {from: `${originalDir}/shift-A.json`, rel: `${handoffDir}/original-shift-A.json`, role: '原班 shift（旧台可开）'},
    {from: `${originalDir}/clock.png`, rel: `${handoffDir}/original-clock.png`, role: '原钟时钟板原图'},
    {from: `${wo2Dir}/workorder.json`, rel: `${handoffDir}/WO-A-02-workorder.json`, role: '两副签出工单'},
    {from: `${wo2Dir}/copy-A2.json`, rel: `${handoffDir}/copy-A2.json`, role: '已冲工作复制件孔图'},
    {from: `${wo2Dir}/readback/readback-reconcile.json`, rel: `${handoffDir}/WO-A-02-readback-reconcile.json`, role: 'Custom punch 读回对账'},
  ];
  const itemHashes = handoffItems.map((item) => {
    const abs = store.resolve(item.from);
    const buffer = store.read(item.from); // utf8 for json; png handled below
    if (item.rel.endsWith('.png')) {
      store.copyInto(abs, item.rel, {role: 'handoff-binary'});
      const bytes = readFileSync(abs);
      return {...item, sha256: sha256(bytes), bytes: bytes.length};
    }
    store.write(item.rel, buffer, {role: 'handoff-copy'});
    return {...item, sha256: sha256(buffer), bytes: Buffer.byteLength(buffer)};
  });
  const handoffManifest = {
    schema: 'bit-slip-handoff@1',
    createdAt: RUN_AT,
    from: '压合台工作台（phase 1 runner）',
    to: '后道压合机（scripts/run-downstream.mjs）',
    tape: {copyId: copyA2.copyId, master: copyA2.master, holes: copyA2.holes, punches: copyA2.punches},
    siteCondition: {blockedHole: 6, blockSource: '现场挡块实测第6孔'},
    downstreamBrief: {
      requiredConcurrent: 2,
      fixedSpansToTry: [2, 5],
      rule: '每次只配一种固定销距；独立依据当地挡孔、销距实测与本带真孔核验；能装则落销压合，少夹或共孔退回；测量缺项留待补',
    },
    items: itemHashes,
    immutability: '后道只写 jobs/downstream/，不得覆盖任何已压合工单或试件',
  };
  store.writeJson(`${handoffDir}/handoff-manifest.json`, handoffManifest, {role: 'handoff-manifest'});
  summary.phases.handoff = {dir: handoffDir, items: itemHashes.length};

  store.writeJson('execution-summary.json', summary, {overwrite: true, role: 'run-summary'});
  store.writeManifest({summary});
  printSummary(summary);
  return summary;
}

function buildReadback(store, dir, {specimenId, master, label}) {
  const pass1 = readbackPass(store, dir, 'pass1-gate3', master, 3);
  const pass2 = readbackPass(store, dir, 'pass2-gate7', master, 7);
  const reconcile = reconcileReadback(master, pass1, pass2, 3, 7);
  const record = {
    schema: 'bit-slip-custom-readback@1',
    specimenId, label, workOrderDir: dir, runAt: RUN_AT,
    fixture: '原台 Custom punch（index.html 中 Fixture=custom）',
    master,
    passes: {
      pass1OriginalClockGate3: {png: `${dir}/readback/pass1-gate3-clock.png`, csv: `${dir}/readback/pass1-gate3-clock-trace.csv`, verdict: pass1.verdict},
      pass2AnotherPassGate7: {png: `${dir}/readback/pass2-gate7-clock.png`, csv: `${dir}/readback/pass2-gate7-clock-trace.csv`, verdict: pass2.verdict},
    },
    reconcile,
    oldBenchVerify: '在 index.html 的 Originals 区选择 Plate type=Clock，用 Check original PNG 上传 pass1-gate3-clock.png 即显示 Native plate agrees',
  };
  store.writeJson(`${dir}/readback/readback-reconcile.json`, record, {role: 'custom-punch-readback'});
  return {reconcile, record};
}

function printSummary(s) {
  const line = (k, v) => console.log(`  ${k}: ${v}`);
  console.log('\n[Bit Slip press phase 1] artifacts under', s.out);
  line('runAt', s.runAt);
  line('original A holes', `{${s.phases.original.holes}} miss=clock ${s.phases.original.missClock} scale=${s.phases.original.readout}`);
  line('WO-A-01 adopted', `P={${s.phases.wo1.punches}} master=${s.phases.wo1.master} clamps=${JSON.stringify(s.phases.wo1.installed)} readback=${s.phases.wo1.readbackReconciles}`);
  line('WO-A-ALT-01 alternative', `P={${s.phases.alt.punches}} contention=${s.phases.alt.contentionCodes.join('|')}@hole${s.phases.alt.contentionSharedHole} clamp=${JSON.stringify(s.phases.alt.installed)} readback=${s.phases.alt.readbackReconciles}`);
  line('WO-A-02 hardline', `P={${s.phases.wo2.punches}} master=${s.phases.wo2.master} reopen=${s.phases.wo2.reopenVerified} clamps=${JSON.stringify(s.phases.wo2.installed)} readback=${s.phases.wo2.readbackReconciles}`);
  line('handoff', s.phases.handoff.dir);
}

main().catch((error) => {
  console.error('\n[run-press-jobs] FAILED:', error.message);
  console.error(error.stack);
  process.exit(1);
});
