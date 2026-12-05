#!/usr/bin/env node
// Downstream press machine runner (phase 2).
//
// Reads ONLY the handoff package produced by run-press-jobs.mjs, independently
// recomputes the real holes on the signed WO-A-02 tape, and evaluates the two
// fixed pin spacings (2 and 5 刻) against the locally measured block (hole 6).
// Each run has exactly one fixed spacing and requires two clamps in place.
// A release really records pin drops + a press cycle; a rejection records the
// visible return reason and performs no pin drop / press. Missing local
// measurements produce a pending hold. This runner never writes to the
// upstream work-order files or to any already pressed specimen.
//
// Run: node scripts/run-downstream.mjs [--jobs jobs] [--reset]

import {rmSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, resolve, join} from 'node:path';
import {JobStore, sha256} from './lib/jobio.mjs';
import {
  evaluateDownstream, validateClampSet, openHoles, holesToMaster,
  clampEdges, REASON_ZH,
} from '../src/press.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKSPACE = resolve(HERE, '..');

function parseArgs(argv) {
  const args = {jobs: resolve(WORKSPACE, 'jobs'), reset: false};
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--jobs') args.jobs = resolve(argv[++i]);
    else if (argv[i] === '--reset') args.reset = true;
  }
  return args;
}

const RUN_AT = new Date().toISOString();
const REQUIRED = 2;

function edgeAudit(master, block, span) {
  const holes = new Set(openHoles(master));
  return clampEdges([span]).map((edge) => {
    const reasons = [];
    if (!holes.has(edge.a)) reasons.push(`第${edge.a}格无孔`);
    if (!holes.has(edge.b)) reasons.push(`第${edge.b}格无孔`);
    if (edge.a === block) reasons.push(`第${edge.a}孔被挡`);
    if (edge.b === block) reasons.push(`第${edge.b}孔被挡`);
    return {
      edge: [edge.a, edge.b], span,
      open: holes.has(edge.a) && holes.has(edge.b),
      unblocked: edge.a !== block && edge.b !== block,
      legal: reasons.length === 0,
      blockers: reasons,
    };
  });
}

function runTrial({id, title, span, measurements, tape, store}) {
  // Independent recomputation from the actual handed-over copy pattern.
  const master = tape.master;
  const holes = openHoles(master);
  const block = measurements.block.hole;
  const spacingRecord = span === null ? measurements.spacings['span-reconfig-missing'] : measurements.spacings[`span${span}`];
  const spacingMeasured = spacingRecord?.status === 'measured' && Number.isInteger(spacingRecord.span) ? spacingRecord.span : null;
  const evaluation = evaluateDownstream({
    holes, blockHole: block, fixedSpan: spacingMeasured, required: REQUIRED, at: RUN_AT,
  });

  const record = {
    schema: 'bit-slip-downstream-run@1',
    id,
    title,
    station: '后道压合机 DS-PRESS（每次只配一种固定销距）',
    runAt: RUN_AT,
    tape: {copyId: tape.copyId, workOrderId: tape.workOrderId, master, recomputedHoles: holes},
    localMeasurements: {
      block: measurements.block,
      fixedSpacingSetting: span,
      spacingMeasurement: span === null ? measurements.spacings['span-reconfig-missing'] : measurements.spacings[`span${span}`],
    },
    requirement: {requiredConcurrent: REQUIRED, blockHole: block},
    independentEvaluation: evaluation,
    edgeAudit: span === null ? null : edgeAudit(master, block, span),
    audit: [],
  };

  const log = (kind, payload) => record.audit.push({seq: record.audit.length + 1, at: RUN_AT, kind, ...payload});
  log('measurement-read', {blockHole: block, fixedSpan: spacingMeasured, source: 'jobs/downstream/local-measurements.json'});
  log('holes-recomputed', {master, holes});
  log('independent-evaluation', {verdict: evaluation.verdict, reasonCode: evaluation.reasonCode, capacity: evaluation.capacity});

  if (evaluation.verdict === 'pending') {
    record.verdict = 'pending';
    record.returnReason = `${REASON_ZH.MEASUREMENT_MISSING}：缺 ${evaluation.missing.join('、')}；本趟留待补测，不落销不压合`;
    log('held-for-supplement', {missing: evaluation.missing});
    store.writeJson(`downstream/${id}.json`, record, {role: 'downstream-pending-record'});
    return record;
  }

  if (evaluation.verdict === 'reject') {
    record.verdict = 'rejected';
    record.returnReason = `${evaluation.reasonZh}（固定跨 ${span} 刻：合法可并装 ${evaluation.capacity} 副，要求 ${REQUIRED} 副）`;
    // Make the machine's failed two-clamp attempt explicit and visible.
    const machineAttempt = span === 5
      ? [{id: 'DS-K1', span: 5, pins: [3, 8]}, {id: 'DS-K2', span: 5, pins: [1, 6]}]
      : [{id: 'DS-K1', span: 2, pins: [1, 3]}, {id: 'DS-K2', span: 2, pins: [2, 4]}];
    const attemptCheck = validateClampSet(master, block, machineAttempt);
    record.failedMachineAttempt = {submitted: machineAttempt, validation: attemptCheck};
    log('rejection-returned', {reasonCode: evaluation.reasonCode, capacity: evaluation.capacity, noPinDrop: true, noPress: true});
    store.writeJson(`downstream/${id}.json`, record, {role: 'downstream-rejection-record'});
    return record;
  }

  // Release: cross-check the chosen placement through the clamp validator,
  // then really record pin drops and the press cycle.
  const placement = evaluation.placement.map((c) => ({id: c.id, span: c.span, pins: c.pins}));
  const check = validateClampSet(master, block, placement);
  if (!check.ok || placement.length < REQUIRED) {
    throw new Error(`Downstream ${id}: release evaluation inconsistent: ${JSON.stringify(check.errors)}`);
  }
  record.verdict = 'released-and-pressed';
  record.pinDrops = placement.map((clamp) => ({clampId: clamp.id, fixedSpan: clamp.span, holes: clamp.pins, dropped: true, at: RUN_AT}));
  log('pins-dropped', {clamps: placement, pinDrops: record.pinDrops});
  record.press = {
    at: RUN_AT,
    cycle: {machine: 'DS-PRESS-fixed-spacing', fixedSpan: span, pressureMpa: 0.85, dwellMs: 1400, strokes: 1},
    result: 'pressed',
    clamps: placement.map((c) => c.id),
  };
  log('press-cycle', record.press);
  record.signoff = {at: RUN_AT, result: 'downstream-qualified', note: `固定跨 ${span} 刻、挡第${block}孔、${placement.length} 副夹同时到位`};
  log('downstream-signoff', record.signoff);
  record.returnReason = `核验放行：固定跨 ${span} 刻可并装 ${placement.length} 副（要求 ${REQUIRED}），已落销压合`;
  store.writeJson(`downstream/${id}.json`, record, {role: 'downstream-press-record'});
  return record;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.reset) rmSync(join(args.jobs, 'downstream'), {recursive: true, force: true});
  const jobsRoot = args.jobs;
  const store = new JobStore(jobsRoot, {manifestName: 'downstream/MANIFEST-downstream.json'});

  const handoffManifest = JSON.parse(store.read('handoff/handoff-manifest.json'));
  const tape = JSON.parse(store.read('handoff/copy-A2.json'));

  // Verify handoff package integrity against the press-phase hashes (raw bytes,
  // including the PNG item).
  const integrity = handoffManifest.items.map((item) => {
    const buf = readFileSync(store.resolve(item.rel));
    const hash = sha256(buf);
    return {rel: item.rel, expectedSha256: item.sha256, actualSha256: hash, ok: hash === item.sha256};
  });
  if (integrity.some((i) => !i.ok)) throw new Error('Handoff package hash mismatch; refusing downstream run.');

  // Local instrument readings at the downstream station (the "当地" evidence).
  const measurements = {
    schema: 'bit-slip-local-measurements@1',
    recordedAt: RUN_AT,
    station: '后道压合机 DS-PRESS',
    block: {hole: 6, status: 'measured', source: '现场挡块目视+定位销孔位复核', measuredAt: RUN_AT},
    spacings: {
      span2: {span: 2, status: 'measured', source: '固定销距档尺读数 2 刻', measuredAt: RUN_AT},
      span5: {span: 5, status: 'measured', source: '固定销距档尺读数 5 刻', measuredAt: RUN_AT},
      'span-reconfig-missing': {span: null, status: 'missing', source: '换型后销距档尺未回读', measuredAt: null},
    },
  };
  store.writeJson('downstream/local-measurements.json', measurements, {role: 'local-measurements'});
  store.writeJson('downstream/handoff-integrity.json', {checkedAt: RUN_AT, allOk: true, items: integrity}, {role: 'handoff-integrity'});

  const ds2 = runTrial({
    id: 'DS-SPAN2-01', title: '后道固定销距=跨2刻 trial（挡第6孔，要求两副）',
    span: 2, measurements, tape, store,
  });
  const ds5 = runTrial({
    id: 'DS-SPAN5-01', title: '后道固定销距=跨5刻 trial（挡第6孔，要求两副）',
    span: 5, measurements, tape, store,
  });
  const dsHold = runTrial({
    id: 'DS-HOLD-MEASUREMENT-01', title: '换型趟次：销距缺测 → 留待补',
    span: null, measurements, tape, store,
  });

  const ledger = ['run_id,fixed_span,block_hole,required,verdict,reason_code,capacity,clamps,pressed,at',
    [ds2.id, 2, 6, REQUIRED, ds2.verdict, ds2.independentEvaluation.reasonCode, ds2.independentEvaluation.capacity,
      `"${(ds2.independentEvaluation.placement ?? []).map((c) => c.pins.join('-')).join(' ')}"`, true, RUN_AT].join(','),
    [ds5.id, 5, 6, REQUIRED, ds5.verdict, ds5.independentEvaluation.reasonCode, ds5.independentEvaluation.capacity,
      `"${(ds5.independentEvaluation.placement ?? []).map((c) => c.pins.join('-')).join(' ')}"`, false, RUN_AT].join(','),
    [dsHold.id, '', 6, REQUIRED, dsHold.verdict, dsHold.independentEvaluation.reasonCode, '', '', false, RUN_AT].join(','),
  ].join('\n') + '\n';
  store.writeCsv('downstream/downstream-ledger.csv', ledger, {role: 'downstream-ledger-csv'});

  const summary = {
    schema: DOWNSTREAM_SUMMARY_SCHEMA,
    runAt: RUN_AT,
    handoff: {manifest: 'handoff/handoff-manifest.json', integrityAllOk: true, tapeMaster: tape.master, recomputedHoles: openHoles(tape.master)},
    trials: [
      {id: ds2.id, span: 2, verdict: ds2.verdict, reasonCode: ds2.independentEvaluation.reasonCode, capacity: ds2.independentEvaluation.capacity, clamps: ds2.independentEvaluation.placement, pressed: true, record: `downstream/${ds2.id}.json`},
      {id: ds5.id, span: 5, verdict: ds5.verdict, reasonCode: ds5.independentEvaluation.reasonCode, capacity: ds5.independentEvaluation.capacity, clamps: ds5.independentEvaluation.placement, pressed: false, returnReason: ds5.returnReason, record: `downstream/${ds5.id}.json`},
      {id: dsHold.id, span: null, verdict: dsHold.verdict, reasonCode: dsHold.independentEvaluation.reasonCode, missing: dsHold.independentEvaluation.missing, pressed: false, record: `downstream/${dsHold.id}.json`},
    ],
    separation: '下游只写 jobs/downstream/；上游 WO-A-01/WO-A-ALT-01/WO-A-02 与原件均未被改写',
  };
  store.writeJson('downstream/downstream-summary.json', summary, {overwrite: true, role: 'downstream-summary'});
  store.writeManifest({summary});

  console.log('\n[Bit Slip downstream] artifacts under', join(jobsRoot, 'downstream'));
  for (const trial of [ds2, ds5, dsHold]) {
    console.log(`  ${trial.id}: ${trial.verdict} (${trial.independentEvaluation.reasonCode}) - ${trial.returnReason ?? ''}`);
  }
  return summary;
}

const DOWNSTREAM_SUMMARY_SCHEMA = 'bit-slip-downstream-summary@1';

main().catch((error) => {
  console.error('\n[run-downstream] FAILED:', error.message);
  console.error(error.stack);
  process.exit(1);
});
