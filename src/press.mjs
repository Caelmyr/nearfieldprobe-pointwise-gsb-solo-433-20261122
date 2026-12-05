// Bit Slip press-table (压合台) domain engine.
//
// Physical convention carried over from the original bench: the eight-cell
// "Original punch" pattern is an 8-character string where '1' marks a cell
// that is actually punched open (a hole) and '0' marks a closed cell.
// Tape A is instructional.A = '10010101' with the original sample gate at
// clock 3, so its original open holes are {1,4,6,8} and its originally
// closed cells are {2,3,5,7}. The on-site stop block in this job sits on
// hole 6, which is an original open hole.
//
// A two-pin clamp may be set independently to span 2 or 5 "刻" (cell steps).
// A clamp is legal when both pins land on open, unblocked holes whose
// one-based distance equals the selected span. Several clamps may be down at
// once only when no hole is shared by two clamps (a matching problem).

import {instructional} from './tape.mjs';

export const PRESS_SCHEMA = 'bit-slip-press@1';
export const DOWNSTREAM_SCHEMA = 'bit-slip-downstream@1';
export const WORD_LENGTH = 8;
export const SPAN_CHOICES = Object.freeze([2, 5]);
export const MAX_NEW_PUNCHES = 2;
export const DEFAULT_BLOCK = 6;
export const SHIFT_ID = 'gsb_solo_433_2';

export const BASE_A = Object.freeze({
  tapeId: 'A',
  code: 'BSLIP/A/10010101/G3',
  master: instructional.A,
  gate: 3,
  shift: SHIFT_ID,
  note: '真 A 带：原台沿原钟实扫，原带留存只读',
});

// Human-readable reasons for every refusal, keyed by machine code.
export const REASON_ZH = Object.freeze({
  BAD_MASTER: '冲孔图样必须是 8 位 0/1',
  BAD_CELL: '格位必须是 1..8 的整数',
  BAD_SPAN: '两销夹只能调成跨 2 刻或跨 5 刻',
  BAD_PIN: '销位必须是 1..8 的整数',
  SPAN_MISMATCH: '两销实际孔距不等于夹的设定销距',
  HOLE_NOT_OPEN: '销位落在原来没开、且本次未冲开的格',
  HOLE_BLOCKED: '销位被台面挡块挡住',
  SHARED_HOLE: '两副夹共用同一个孔，装不成',
  CLAMP_COUNT_BELOW_REQUIRED: '实际到位夹数低于工单硬线',
  PUNCH_ALREADY_OPEN: '该格本来就是开着的孔，不能重复冲',
  PUNCH_LIMIT: '每张工作复制件最多新冲两孔',
  BLOCK_NOT_ON_OPEN_HOLE: '挡块只能挡在已经开着的孔上',
  PLAN_NOT_FOUND: '在最多新冲两孔的限制内没有合规补法',
  MEASUREMENT_MISSING: '现场挡孔或销距测量缺项，留待补测',
  NO_LEGAL_CLAMP_PAIR: '该固定销距下没有一副合法夹',
  INSUFFICIENT_CLAMPS: '该固定销距下能同时到位的夹数不足',
  WORKORDER_FINALIZED: '工单已压合并签出，不能再改',
  BAD_WORKORDER: '工单记录无法通过续作校验',
});

export class PressError extends Error {
  constructor(code, message, details = {}) {
    const text = message ?? REASON_ZH[code] ?? code;
    super(message === undefined ? `[${code}] ${text}` : text);
    this.name = 'PressError';
    this.code = code;
    this.details = details;
  }
}

const assert = (condition, code, details) => {
  if (!condition) throw new PressError(code, undefined, details);
};

export function validMaster(master) {
  return typeof master === 'string' && /^[01]{8}$/.test(master);
}

/** One-based cell numbers whose pattern bit is '1' (open punched holes). */
export function openHoles(master) {
  assert(validMaster(master), 'BAD_MASTER', {master});
  return [...master].flatMap((bit, index) => (bit === '1' ? [index + 1] : []));
}

/** One-based cell numbers whose pattern bit is '0' (originally closed). */
export function closedCells(master) {
  assert(validMaster(master), 'BAD_MASTER', {master});
  return [...master].flatMap((bit, index) => (bit === '0' ? [index + 1] : []));
}

export function assertCell(cell) {
  if (!Number.isInteger(cell) || cell < 1 || cell > WORD_LENGTH) {
    throw new PressError('BAD_CELL', undefined, {cell});
  }
}

/**
 * Return a new pattern with the given closed cells punched open (0 -> 1).
 * Punching an already-open cell is refused; holes can never be filled.
 */
export function applyPunches(master, cells) {
  assert(validMaster(master), 'BAD_MASTER', {master});
  const next = [...master];
  for (const raw of cells) {
    const cell = Number(raw);
    assertCell(cell);
    const index = cell - 1;
    if (next[index] === '1') {
      throw new PressError('PUNCH_ALREADY_OPEN', undefined, {cell, master});
    }
    next[index] = '1';
  }
  return next.join('');
}

/** All canonical clamp edges of the requested spans over the eight cells. */
export function clampEdges(spans = SPAN_CHOICES) {
  const list = [];
  for (const span of spans) {
    if (!SPAN_CHOICES.includes(span)) throw new PressError('BAD_SPAN', undefined, {span});
    for (let a = 1; a + span <= WORD_LENGTH; a += 1) {
      list.push({a, b: a + span, span});
    }
  }
  return list.sort((x, y) => x.a - y.a || x.b - y.b || x.span - y.span);
}

const normalizeClamp = (clamp, index) => {
  if (!clamp || typeof clamp !== 'object') {
    throw new PressError('BAD_PIN', undefined, {clampIndex: index});
  }
  const span = Number(clamp.span);
  if (!Number.isInteger(span) || !SPAN_CHOICES.includes(span)) {
    throw new PressError('BAD_SPAN', undefined, {clampIndex: index, span: clamp.span});
  }
  let a = clamp.a ?? clamp.pins?.[0];
  let b = clamp.b ?? clamp.pins?.[1];
  a = Number(a); b = Number(b);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b > WORD_LENGTH || b < 1 || a > WORD_LENGTH) {
    throw new PressError('BAD_PIN', undefined, {clampIndex: index, pins: [a, b]});
  }
  if (a === b || Math.abs(a - b) !== span) {
    throw new PressError('SPAN_MISMATCH', undefined, {clampIndex: index, span, pins: [a, b]});
  }
  const pins = [Math.min(a, b), Math.max(a, b)];
  return {id: clamp.id ?? `K${index + 1}`, span, pins, a: pins[0], b: pins[1]};
};

/**
 * Validate a proposed clamp row against the real hole pattern and the
 * observed block. Aggregates every refusal so a visible attempt can show all
 * problems at once (missing hole, blocked hole, shared hole, wrong spacing).
 */
export function validateClampSet(master, block, clamps) {
  assert(validMaster(master), 'BAD_MASTER', {master});
  const holes = new Set(openHoles(master));
  const errors = [];
  const normalized = [];
  const usage = new Map(); // hole -> clamp ids using it

  (Array.isArray(clamps) ? clamps : []).forEach((raw, index) => {
    let clamp;
    try {
      clamp = normalizeClamp(raw, index);
    } catch (error) {
      errors.push({code: error.code, clampIndex: index, message: error.message, details: error.details});
      return;
    }
    normalized.push(clamp);
    for (const hole of clamp.pins) {
      if (!holes.has(hole)) {
        errors.push({
          code: 'HOLE_NOT_OPEN', clampId: clamp.id, hole,
          message: `${REASON_ZH.HOLE_NOT_OPEN}：第 ${hole} 格`,
        });
      }
      if (Number.isInteger(block) && hole === block) {
        errors.push({
          code: 'HOLE_BLOCKED', clampId: clamp.id, hole,
          message: `${REASON_ZH.HOLE_BLOCKED}：第 ${hole} 孔`,
        });
      }
      if (!usage.has(hole)) usage.set(hole, []);
      usage.get(hole).push(clamp.id);
    }
  });

  for (const [hole, ids] of usage) {
    if (ids.length > 1) {
      errors.push({
        code: 'SHARED_HOLE', hole, clampIds: ids,
        message: `${REASON_ZH.SHARED_HOLE}：第 ${hole} 孔被 ${ids.join('、')} 共用`,
      });
    }
  }

  return {ok: errors.length === 0, errors, normalized, usage: [...usage.entries()].map(([hole, ids]) => ({hole, clampIds: ids}))};
}

/**
 * Maximum number of pairwise hole-disjoint clamps placeable on the tape.
 * The graph has at most nine edges, so an exhaustive mask search is exact
 * and gives a deterministic tie-broken placement.
 */
export function maximumMatching(master, block = null, spans = SPAN_CHOICES) {
  assert(validMaster(master), 'BAD_MASTER', {master});
  const holes = new Set(openHoles(master));
  const eligible = clampEdges(spans).filter((edge) =>
    holes.has(edge.a) && holes.has(edge.b) && edge.a !== block && edge.b !== block);

  let best = [];
  const n = eligible.length;
  for (let mask = 0; mask < 1 << n; mask += 1) {
    const used = new Set();
    const chosen = [];
    let disjoint = true;
    for (let k = 0; k < n; k += 1) {
      if (!(mask & (1 << k))) continue;
      const edge = eligible[k];
      if (used.has(edge.a) || used.has(edge.b)) { disjoint = false; break; }
      used.add(edge.a); used.add(edge.b);
      chosen.push(k);
    }
    if (!disjoint) continue;
    if (chosen.length > best.length ||
        (chosen.length === best.length && chosen.join(',') < best.join(','))) {
      best = chosen;
    }
  }
  const clamps = best.map((index) => {
    const edge = eligible[index];
    return {id: `AUTO-${edge.a}-${edge.b}`, span: edge.span, pins: [edge.a, edge.b], a: edge.a, b: edge.b};
  });
  return {maxConcurrent: clamps.length, clamps, eligibleEdges: eligible};
}

/** Capacity at one observed block position. */
export function capacityAtBlock(master, block, spans = SPAN_CHOICES) {
  const match = maximumMatching(master, block, spans);
  return {
    block: block ?? null,
    maxConcurrent: match.maxConcurrent,
    placement: match.clamps,
    eligibleEdges: match.eligibleEdges,
  };
}

/**
 * Worst-case capacity over every block position that can physically occur:
 * the stop block may cover any hole that is already open on the copy.
 */
export function worstBlockCapacity(master, spans = SPAN_CHOICES) {
  const holes = openHoles(master);
  const entries = holes.map((block) => ({block, ...capacityAtBlock(master, block, spans)}));
  const worst = Math.min(...entries.map((entry) => entry.maxConcurrent));
  return {worst, worstBlocks: entries.filter((entry) => entry.maxConcurrent === worst).map((e) => e.block), entries};
}

/** Every punch supplement of at most maxPunches closed cells. */
export function enumeratePlans(master = BASE_A.master, maxPunches = MAX_NEW_PUNCHES) {
  assert(validMaster(master), 'BAD_MASTER', {master});
  const closed = closedCells(master);
  const plans = [];
  for (let mask = 0; mask < 1 << closed.length; mask += 1) {
    const punches = closed.filter((_, index) => mask & (1 << index));
    if (punches.length > maxPunches) continue;
    const nextMaster = applyPunches(master, punches);
    plans.push({
      punches,
      punchCount: punches.length,
      master: nextMaster,
      holes: openHoles(nextMaster),
    });
  }
  // Stable, readable ordering: fewer punches first, then lexicographic cells.
  return plans.sort((p, q) => p.punchCount - q.punchCount || p.punches.join(',').localeCompare(q.punches.join(',')));
}

/**
 * The exact dominance rule stated for the job:
 *  - Q uses fewer punches and its guaranteed (worst-block) count is not lower;
 *  - or Q guarantees a strictly higher count with no more punches.
 */
export function dominates(candidate, other) {
  const guarantee = (plan) => plan.worstCapacity ?? plan.worst ?? 0;
  const candidateWorst = guarantee(candidate);
  const otherWorst = guarantee(other);
  const fewerPunchesSameGuarantee =
    candidate.punchCount < other.punchCount && candidateWorst >= otherWorst;
  const higherGuaranteeSamePunches =
    candidateWorst > otherWorst && candidate.punchCount <= other.punchCount;
  return fewerPunchesSameGuarantee || higherGuaranteeSamePunches;
}

/**
 * Let the workbench itself choose a compliant supplement.
 *
 * Feasibility is judged at the actually observed block with the required
 * number of simultaneous clamps. Selection among compliant, non-dominated
 * plans follows the transparent policy: fewest new punches first, then best
 * worst-block guarantee, then lexicographically smallest punch set.
 */
export function selectSupplement(master = BASE_A.master, options = {}) {
  const {
    block = DEFAULT_BLOCK,
    minConcurrent = 1,
    maxPunches = MAX_NEW_PUNCHES,
    spans = SPAN_CHOICES,
  } = options;
  if (!Number.isInteger(block) || block < 1 || block > WORD_LENGTH) {
    throw new PressError('BAD_CELL', undefined, {block});
  }
  const table = enumeratePlans(master, maxPunches).map((plan) => {
    const atBlock = capacityAtBlock(plan.master, block, spans);
    const worst = worstBlockCapacity(plan.master, spans);
    return {
      ...plan,
      atBlockCapacity: atBlock.maxConcurrent,
      atBlockPlacement: atBlock.placement,
      atBlockEligible: atBlock.eligibleEdges,
      worstCapacity: worst.worst,
      worstBlocks: worst.worstBlocks,
      worstEntries: worst.entries,
      compliant: atBlock.maxConcurrent >= minConcurrent,
    };
  });
  const compliant = table.filter((plan) => plan.compliant);
  if (compliant.length === 0) throw new PressError('PLAN_NOT_FOUND', undefined, {block, minConcurrent, maxPunches});

  const frontier = compliant.filter((plan) => !compliant.some((other) => dominates(other, plan)));
  const ranked = [...frontier].sort((p, q) => {
    if (p.punchCount !== q.punchCount) return p.punchCount - q.punchCount;
    if (q.worstCapacity !== p.worstCapacity) return q.worstCapacity - p.worstCapacity;
    return p.punches.join(',').localeCompare(q.punches.join(','));
  });
  const selected = ranked[0];
  return {
    schema: PRESS_SCHEMA,
    decidedBy: 'press-workbench-selector',
    criteria: {block, minConcurrent, maxPunches, spans: [...spans], policy: 'fewest-punches -> best-worst-block -> lex'},
    table,
    compliantIds: compliant.map((p) => p.punches.join('+') || '(none)'),
    frontier: frontier.map((p) => ({punches: p.punches, punchCount: p.punchCount, worstCapacity: p.worstCapacity, atBlockCapacity: p.atBlockCapacity})),
    selected,
    runnersUp: ranked.slice(1),
  };
}

// ---------------------------------------------------------------------------
// Work orders: append-only audit state with save / reopen / resume.
// ---------------------------------------------------------------------------

const clone = (value) => JSON.parse(JSON.stringify(value));

export function createWorkOrder(spec = {}) {
  const id = spec.id ?? `WO-${Date.now()}`;
  const baseMaster = spec.baseMaster ?? BASE_A.master;
  assert(validMaster(baseMaster), 'BAD_MASTER', {baseMaster});
  const requirement = {
    minConcurrent: Number.isInteger(spec.minConcurrent) ? spec.minConcurrent : 1,
    block: Number.isInteger(spec.block) ? spec.block : DEFAULT_BLOCK,
    maxPunches: Number.isInteger(spec.maxPunches) ? spec.maxPunches : MAX_NEW_PUNCHES,
    mixedSpans: spec.mixedSpans ?? true,
  };
  return {
    schema: PRESS_SCHEMA,
    id,
    title: spec.title ?? id,
    kind: spec.kind ?? 'workbench', // workbench | alternative | handoff-source
    shift: spec.shift ?? SHIFT_ID,
    operator: spec.operator ?? '压合台工作台',
    createdAt: spec.now ?? new Date().toISOString(),
    stage: 'created',
    source: {
      tapeId: BASE_A.tapeId,
      code: BASE_A.code,
      master: baseMaster,
      gate: BASE_A.gate,
      originNote: BASE_A.note,
      originalShiftFile: spec.originalShiftFile ?? 'jobs/00-original-A/shift-A.json',
    },
    copy: {
      copyId: `${id}-WORK-COPY`,
      parentTapeId: 'A',
      master: baseMaster,
      punches: [],
      status: 'fresh-copy',
    },
    requirement,
    observation: null,
    selection: null,
    punchLog: [],
    attempts: [],
    install: null,
    press: null,
    signoff: null,
    resume: null,
    events: [],
    seq: 0,
  };
}

function emit(wo, kind, payload = {}, now) {
  wo.seq += 1;
  wo.events.push({seq: wo.seq, at: now ?? new Date().toISOString(), kind, ...clone(payload)});
  return wo;
}

const FINAL_STAGES = new Set(['installed', 'pressed', 'signed']);

function ensureMutable(wo) {
  if (wo.signoff || wo.stage === 'signed') {
    throw new PressError('WORKORDER_FINALIZED', undefined, {id: wo.id});
  }
}

export function observeBlock(wo, block, meta = {}) {
  ensureMutable(wo);
  assertCell(block);
  const open = new Set(openHoles(wo.copy.master));
  if (!open.has(block)) {
    throw new PressError('BLOCK_NOT_ON_OPEN_HOLE', undefined, {block, holes: [...open]});
  }
  wo.observation = {
    block,
    at: meta.now ?? new Date().toISOString(),
    source: meta.source ?? '压合台现场挡块（目视实测）',
    note: meta.note ?? null,
  };
  wo.stage = 'block-observed';
  emit(wo, 'block-observed', {observation: clone(wo.observation)});
  return wo;
}

export function selectPlan(wo, selection, meta = {}) {
  ensureMutable(wo);
  if (!selection || !Array.isArray(selection.punches) || !validMaster(selection.master)) {
    throw new PressError('BAD_WORKORDER', '选定补法缺少冲孔集合或图样', {id: wo.id});
  }
  // The selected punch set must be legal against the current copy.
  for (const cell of selection.punches) {
    assertCell(cell);
    if (openHoles(wo.copy.master).includes(cell)) {
      throw new PressError('PUNCH_ALREADY_OPEN', undefined, {cell});
    }
  }
  wo.selection = {
    punches: [...selection.punches],
    master: selection.master,
    punchCount: selection.punchCount ?? selection.punches.length,
    atBlockCapacity: selection.atBlockCapacity ?? null,
    worstCapacity: selection.worstCapacity ?? null,
    worstBlocks: selection.worstBlocks ?? null,
    decidedBy: selection.decidedBy ?? 'press-workbench-selector',
    policy: selection.criteria?.policy ?? meta.policy ?? null,
    note: meta.note ?? null,
  };
  wo.stage = 'planned';
  emit(wo, 'plan-selected', {
    punches: wo.selection.punches,
    master: wo.selection.master,
    atBlockCapacity: wo.selection.atBlockCapacity,
    worstCapacity: wo.selection.worstCapacity,
  }, meta.now);
  return wo;
}

/** Punch one cell for real and inspect the resulting hole map. */
export function punchCell(wo, cell, meta = {}) {
  ensureMutable(wo);
  assertCell(cell);
  if (wo.copy.punches.length >= wo.requirement.maxPunches) {
    throw new PressError('PUNCH_LIMIT', undefined, {maxPunches: wo.requirement.maxPunches});
  }
  const before = wo.copy.master;
  if (before[cell - 1] === '1') {
    throw new PressError('PUNCH_ALREADY_OPEN', undefined, {cell});
  }
  // Conformance with the chosen plan is recorded but the hard rules above
  // are the only mechanical constraints.
  const inPlan = wo.selection?.punches.includes(cell) ?? false;
  const after = applyPunches(before, [cell]);
  const inspection = {
    cell,
    at: meta.now ?? new Date().toISOString(),
    beforeBit: before[cell - 1],
    afterBit: after[cell - 1],
    masterBefore: before,
    masterAfter: after,
    openHoles: openHoles(after),
    closedCells: closedCells(after),
    inSelectedPlan: inPlan,
    method: '冲孔后按八位图样独立重算孔位',
  };
  wo.copy.master = after;
  wo.copy.punches.push(cell);
  wo.copy.status = 'punched-working-copy';
  wo.punchLog.push(inspection);
  wo.stage = 'punched';
  emit(wo, 'hole-punched', {inspection: clone(inspection)});
  emit(wo, 'hole-inspected', {cell, openHoles: inspection.openHoles, closedCells: inspection.closedCells}, meta.now);
  return wo;
}

/** Record a clamp-row attempt (accepted or visibly rejected). */
export function recordAttempt(wo, clamps, meta = {}) {
  ensureMutable(wo);
  const block = wo.observation?.block ?? wo.requirement.block;
  const result = validateClampSet(wo.copy.master, block, clamps);
  const attempt = {
    seq: wo.attempts.length + 1,
    at: meta.now ?? new Date().toISOString(),
    label: meta.label ?? `装夹尝试 ${wo.attempts.length + 1}`,
    submitted: clone(clamps),
    block,
    verdict: result.ok ? 'accepted' : 'rejected',
    errors: result.errors,
    normalized: result.normalized,
    holeUsage: result.usage,
    requiredConcurrent: wo.requirement.minConcurrent,
  };
  wo.attempts.push(attempt);
  wo.stage = 'attempted';
  emit(wo, 'clamp-attempt', {
    attemptSeq: attempt.seq,
    verdict: attempt.verdict,
    codes: result.errors.map((e) => e.code),
    label: attempt.label,
  }, meta.now);
  return wo;
}

/** Drop the pins for a validated clamp row; the row must meet the hard line. */
export function installClamps(wo, clamps, meta = {}) {
  ensureMutable(wo);
  const block = wo.observation?.block ?? wo.requirement.block;
  const result = validateClampSet(wo.copy.master, block, clamps);
  if (!result.ok) {
    const first = result.errors[0] ?? {code: 'BAD_WORKORDER'};
    throw new PressError(first.code, undefined, {errors: result.errors});
  }
  if (result.normalized.length < wo.requirement.minConcurrent) {
    throw new PressError('CLAMP_COUNT_BELOW_REQUIRED', undefined, {
      have: result.normalized.length,
      required: wo.requirement.minConcurrent,
    });
  }
  const at = meta.now ?? new Date().toISOString();
  wo.install = {
    at,
    block,
    clamps: result.normalized.map((c) => ({id: c.id, span: c.span, pins: [...c.pins]})),
    pinDrops: result.normalized.map((c) => ({clampId: c.id, holes: [...c.pins], dropped: true})),
    note: meta.note ?? null,
  };
  wo.stage = 'installed';
  emit(wo, 'pins-dropped', {install: clone(wo.install)}, at);
  return wo;
}

/** Run the press cycle after pins are down. */
export function pressWorkOrder(wo, meta = {}) {
  if (!wo.install) throw new PressError('BAD_WORKORDER', '尚未落销，不能压合', {id: wo.id});
  if (wo.stage === 'pressed' || wo.stage === 'signed') {
    throw new PressError('WORKORDER_FINALIZED', undefined, {id: wo.id});
  }
  const at = meta.now ?? new Date().toISOString();
  const cycle = meta.cycle ?? {machine: 'bit-slip-press-table', pressureMpa: 0.8, dwellMs: 1200, strokes: 1};
  wo.press = {at, cycle: clone(cycle), result: 'pressed', clamps: wo.install.clamps.map((c) => c.id)};
  wo.stage = 'pressed';
  emit(wo, 'press-cycle', {press: clone(wo.press)}, at);
  return wo;
}

export function signOff(wo, meta = {}) {
  if (!wo.press) throw new PressError('BAD_WORKORDER', '未完成压合，不能签出', {id: wo.id});
  const at = meta.now ?? new Date().toISOString();
  wo.signoff = {
    at,
    signer: meta.signer ?? wo.operator,
    verdict: 'qualified',
    note: meta.note ?? '孔位、销位、挡块与并装数均核验通过',
  };
  wo.stage = 'signed';
  emit(wo, 'workorder-signed', {signoff: clone(wo.signoff)}, at);
  return wo;
}

export function noteReopen(wo, info = {}) {
  wo.resume = {
    reopenedAt: info.now ?? new Date().toISOString(),
    loadedFrom: info.loadedFrom ?? null,
    schema: PRESS_SCHEMA,
    punchesAtReopen: [...wo.copy.punches],
    masterAtReopen: wo.copy.master,
    remainingSteps: info.remainingSteps ?? [],
    verified: info.verified ?? true,
  };
  emit(wo, 'workorder-reopened', {resume: clone(wo.resume)}, info.now);
  return wo;
}

export function serializeWorkOrder(wo) {
  return JSON.stringify(wo, null, 2) + '\n';
}

/**
 * Reopen a saved work order and prove the punched holes and remaining steps
 * continue from the saved state: the saved pattern must equal the base
 * pattern with every recorded punch applied, and the audit log must be intact.
 */
export function parseWorkOrder(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new PressError('BAD_WORKORDER', `工单 JSON 无法解析：${error.message}`);
  }
  if (data?.schema !== PRESS_SCHEMA || !data.copy || !data.source) {
    throw new PressError('BAD_WORKORDER', '不是 bit-slip-press@1 工单');
  }
  if (!validMaster(data.source.master) || !validMaster(data.copy.master)) {
    throw new PressError('BAD_WORKORDER', '工单中的图样非法');
  }
  const rebuilt = applyPunches(data.source.master, data.copy.punches ?? []);
  if (rebuilt !== data.copy.master) {
    throw new PressError('BAD_WORKORDER', '已冲孔记录与复制件图样不一致，续作被拒绝');
  }
  if (!Array.isArray(data.events) || data.events.length === 0) {
    throw new PressError('BAD_WORKORDER', '工单缺少工步记录');
  }
  data.events.forEach((event, index) => {
    if (event.seq !== index + 1) throw new PressError('BAD_WORKORDER', '工步序号不连续');
  });
  return data;
}

// ---------------------------------------------------------------------------
// Downstream press machine: one fixed pin spacing per run, its own independent
// evaluation from the local block measurement, spacing setting and the real
// holes on the handed-off tape. Missing measurements -> hold for supplement.
// ---------------------------------------------------------------------------

export const DOWNSTREAM_REQUIRED = 2;

/**
 * Independent release check. Inputs are deliberately bare measurements so
 * the downstream station never trusts the upstream work order's placement.
 *
 * @param {object} input
 * @param {number[]} input.holes          real open holes recomputed from tape
 * @param {number|null} input.blockHole   locally observed blocked hole
 * @param {number|null} input.fixedSpan  the machine's one fixed pin spacing
 * @param {number} [input.required=2]
 */
export function evaluateDownstream(input = {}) {
  const {holes, blockHole, fixedSpan, required = DOWNSTREAM_REQUIRED, at} = input;
  const missing = [];
  if (!Array.isArray(holes) || holes.length === 0) missing.push('holes');
  if (blockHole === null || blockHole === undefined) missing.push('blockHole');
  if (fixedSpan === null || fixedSpan === undefined) missing.push('fixedSpan');
  if (missing.length > 0) {
    return {
      schema: DOWNSTREAM_SCHEMA,
      verdict: 'pending',
      reasonCode: 'MEASUREMENT_MISSING',
      reasonZh: REASON_ZH.MEASUREMENT_MISSING,
      missing,
      required,
      at: at ?? new Date().toISOString(),
    };
  }
  if (!SPAN_CHOICES.includes(Number(fixedSpan))) {
    throw new PressError('BAD_SPAN', undefined, {fixedSpan});
  }
  if (!Number.isInteger(blockHole) || blockHole < 1 || blockHole > WORD_LENGTH) {
    throw new PressError('BAD_CELL', undefined, {blockHole});
  }
  const master = holesToMaster(holes);
  const report = capacityAtBlock(master, blockHole, [Number(fixedSpan)]);
  const enough = report.maxConcurrent >= required;
  const reasonCode = enough ? 'RELEASE' : (report.maxConcurrent === 0 ? 'NO_LEGAL_CLAMP_PAIR' : 'INSUFFICIENT_CLAMPS');
  return {
    schema: DOWNSTREAM_SCHEMA,
    verdict: enough ? 'release' : 'reject',
    reasonCode,
    reasonZh: enough ? '核验通过，可以落销压合' : REASON_ZH[reasonCode],
    required,
    blockHole,
    fixedSpan: Number(fixedSpan),
    realHoles: [...holes].sort((a, b) => a - b),
    capacity: report.maxConcurrent,
    placement: report.placement,
    eligibleEdges: report.eligibleEdges,
    at: at ?? new Date().toISOString(),
  };
}

/** Build an 8-char pattern from an explicit hole list (for downstream checks). */
export function holesToMaster(holes) {
  const bits = Array(WORD_LENGTH).fill('0');
  for (const hole of holes) {
    assertCell(hole);
    bits[hole - 1] = '1';
  }
  return bits.join('');
}

/** Human-readable Chinese summary of a validation/evaluation result. */
export function describeErrors(errors = []) {
  return errors.map((error) => error.message ?? REASON_ZH[error.code] ?? error.code).join('；');
}
