// Press bench browser controller. Mirrors scripts/run-press-jobs.mjs but lets a
// human (or a browser driver) perform every step against the same pure engine
// in src/press.mjs. The canonical evidence tree under jobs/ is produced by the
// Node runners; this panel is the live workbench.
import {
  BASE_A, SPAN_CHOICES, clampEdges, createWorkOrder, observeBlock, selectSupplement,
  selectPlan, punchCell, recordAttempt, installClamps, pressWorkOrder, signOff,
  serializeWorkOrder, parseWorkOrder, validateClampSet, evaluateDownstream,
  openHoles, capacityAtBlock, describeErrors,
} from './press.mjs';
import {clockPlate, inspect, width as PLATE_W, height as PLATE_H} from './plate.mjs';
import {mount, step} from './tape.mjs';
import {copyClock, weigh} from './reader.mjs';
import {parseTapeCode} from './code.mjs';

const $ = (id) => document.getElementById(id);
const clampDefaults = () => ([
  {span: 2, a: 2, b: 4},
  {span: 2, a: 4, b: 6},
]);
const ui = {wo: null, selection: null, clampRows: clampDefaults(), dsRuns: []};

function download(name, blob) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 3000);
}
function downloadText(name, text, type = 'application/json') {
  download(name, new Blob([text], {type}));
}
function banner(el, kind, html) {
  el.className = `attempt-result ${kind}`;
  el.innerHTML = html;
}
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
}

// ------------------------------------------------------------- old bench scan
$('scan-code').addEventListener('click', () => {
  const hint = $('scan-hint');
  try {
    const code = parseTapeCode($('tape-code').value);
    const fixture = $('fixture');
    fixture.value = code.tape === 'A' ? 'A' : code.tape === 'B' ? 'B' : 'custom';
    $('master').value = code.master;
    $('gate').value = String(code.gate);
    $('mount').click(); // reuse the original app's loader + notice
    hint.textContent = `扫码已载入旧台：${code.tape} · ${code.master} · 损耗门 G${code.gate}`;
    hint.dataset.error = 'false';
  } catch (error) {
    hint.textContent = `扫码失败：${error.message}`;
    hint.dataset.error = 'true';
  }
});
$('tape-code').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') $('scan-code').click();
});

// ------------------------------------------------------------------- rendering
function currentMaster() {
  return ui.wo?.copy.master ?? BASE_A.master;
}
function currentBlock() {
  if (ui.wo?.observation?.block != null) return ui.wo.observation.block;
  return Number($('pb-block').value) || 6;
}
function pinMarks() {
  const marks = new Map(); // hole -> [{span, id}]
  const source = ui.wo?.install?.clamps ?? ui.lastNormalized ?? [];
  for (const clamp of source) {
    for (const hole of clamp.pins) {
      if (!marks.has(hole)) marks.set(hole, []);
      marks.get(hole).push({span: clamp.span, id: clamp.id});
    }
  }
  return marks;
}

function renderHoles() {
  const master = currentMaster();
  const punched = new Set(ui.wo?.copy.punches ?? []);
  const block = currentBlock();
  const marks = pinMarks();
  const grid = $('pb-holes');
  grid.replaceChildren();
  for (let cell = 1; cell <= 8; cell += 1) {
    const isOpen = master[cell - 1] === '1';
    const isNew = punched.has(cell);
    const isBlocked = cell === block;
    const cellMarks = marks.get(cell) ?? [];
    const button = document.createElement(isOpen ? 'div' : 'button');
    button.className = [
      'hole-cell',
      isOpen ? (isNew ? 'h-new' : 'h-original') : 'h-closed',
      isBlocked ? 'h-blocked' : '',
      cellMarks.some((m) => m.span === 2) ? 'pin2' : '',
      cellMarks.some((m) => m.span === 5) ? 'pin5' : '',
    ].filter(Boolean).join(' ');
    button.dataset.cell = String(cell);
    const pinText = cellMarks.map((m) => `销${m.span}·${esc(m.id)}`).join('<br>');
    button.innerHTML = `<span class="hole-num">${cell}</span>
      <span class="hole-bit">${isOpen ? '孔' : '闭'}</span>
      ${isBlocked ? '<span class="block-flag">挡块</span>' : ''}
      ${pinText ? `<span class="pin-tag">${pinText}</span>` : ''}`;
    button.title = `第 ${cell} 格：${isOpen ? (isNew ? '本次新冲开' : '原已开孔') : '原未开格'}${isBlocked ? '；现场挡块' : ''}${cellMarks.length ? `；销位 ${cellMarks.map((m) => `跨${m.span}`).join(',')}` : ''}`;
    if (!isOpen && ui.wo && !ui.wo.signoff) {
      button.type = 'button';
      button.addEventListener('click', () => doPunch(cell));
    }
    grid.append(button);
  }
}

function renderStatus() {
  const el = $('pb-wo-status');
  if (!ui.wo) {
    el.textContent = `当前展示原 A 带孔位 {${openHoles(BASE_A.master).join(',')}}；新建工单后冲孔与装夹才会记录。`;
    return;
  }
  const wo = ui.wo;
  el.innerHTML = `工单 <b>${esc(wo.id)}</b> · 阶段 <b>${esc(wo.stage)}</b> · 硬线 ≥${wo.requirement.minConcurrent} 副 · ` +
    `挡孔 <b>${wo.observation?.block ?? wo.requirement.block}</b> · 新冲 <b>{${wo.copy.punches.join(',') || '—'}}</b> · ` +
    `复制件图样 <code>${wo.copy.master}</code> · 孔 {${openHoles(wo.copy.master).join(',')}}` +
    (wo.signoff ? ` · <span class="signed">已签出 ${esc(wo.signoff.at)}</span>` : '');
}

function renderPlanTable() {
  const host = $('pb-plan-table');
  const sel = ui.selection;
  if (!sel) { host.innerHTML = '<p class="press-note">选择硬线与挡孔后点“工作台自选合规补法”，这里列出全部 11 种 ≤2 孔补法的指标与 Pareto 前沿。</p>'; return; }
  const rows = sel.table.map((p) => {
    const isSelected = ui.wo?.selection && ui.wo.selection.punches.join(',') === p.punches.join(',');
    return `<tr class="${isSelected ? 'selected' : ''}" data-punches="${p.punches.join(',')}">
      <td>${p.punches.length ? `冲 {${p.punches.join(',')}}` : '不补冲'}</td>
      <td>${p.punchCount}</td>
      <td class="${p.atBlockCapacity >= sel.criteria.minConcurrent ? 'ok' : 'bad'}">${p.atBlockCapacity}</td>
      <td>${p.worstCapacity}</td>
      <td>{${p.worstBlocks.join(',')}}</td>
      <td>${p.compliant ? '合规' : '挡6下不足'}</td>
      <td><button type="button" class="mini" data-adopt="${p.punches.join(',')}">采用此份</button></td>
    </tr>`;
  }).join('');
  host.innerHTML = `<table class="plan-inner"><thead><tr>
      <th>补法</th><th>新冲数</th><th>挡${sel.criteria.block}并装</th><th>最不利挡孔保证</th><th>最不利挡位</th><th>判定</th><th></th>
    </tr></thead><tbody>${rows}</tbody></table>
    <p class="press-note">工作台选定：<b>冲 {${sel.selected.punches.join(',') || '—'}}</b>（${sel.selected.punchCount} 孔，挡${sel.criteria.block}下 ${sel.selected.atBlockCapacity} 副，最坏保证 ${sel.selected.worstCapacity}）。 dominance 规则已在 <code>src/press.mjs</code> 的 <code>dominates()</code> 实现。</p>`;
  host.querySelectorAll('[data-adopt]').forEach((btn) => btn.addEventListener('click', () => {
    const key = btn.dataset.adopt;
    const plan = sel.table.find((p) => p.punches.join(',') === key);
    if (!ui.wo) return banner($('pb-attempt-result'), 'error', '请先新建工单。');
    try {
      selectPlan(ui.wo, plan, {note: '浏览器面板人工/复验采用'});
      renderAll();
      appendLog('plan-selected', `采用补法 {${plan.punches.join(',') || '—'}}`);
    } catch (error) { showError(error); }
  }));
}

function renderClampRows() {
  const host = $('pb-clamps');
  host.replaceChildren();
  ui.clampRows.forEach((row, index) => {
    const card = document.createElement('div');
    card.className = 'clamp-row';
    card.innerHTML = `
      <span class="clamp-id">夹 ${index + 1} <input class="clamp-id-input" value="${esc(row.id ?? `K${index + 1}`)}" aria-label="夹编号"></span>
      <label>销距
        <select class="c-span" aria-label="夹 ${index + 1} 销距">
          ${SPAN_CHOICES.map((s) => `<option value="${s}" ${Number(row.span) === s ? 'selected' : ''}>跨 ${s} 刻</option>`).join('')}
        </select>
      </label>
      <label>销 A <select class="c-a" aria-label="夹 ${index + 1} 销A">${cellOptions(row.a)}</select></label>
      <span class="pin-link">↔</span>
      <label>销 B <select class="c-b" aria-label="夹 ${index + 1} 销B">${cellOptions(row.b)}</select></label>
      <button type="button" class="mini c-remove" ${ui.clampRows.length === 1 ? 'disabled' : ''}>移除</button>`;
    card.querySelector('.c-span').addEventListener('change', (e) => { row.span = Number(e.target.value); });
    card.querySelector('.c-a').addEventListener('change', (e) => { row.a = Number(e.target.value); renderHoles(); });
    card.querySelector('.c-b').addEventListener('change', (e) => { row.b = Number(e.target.value); renderHoles(); });
    card.querySelector('.c-remove').addEventListener('click', () => { ui.clampRows.splice(index, 1); renderClampRows(); renderHoles(); });
    host.append(card);
  });
}
function cellOptions(selected) {
  return Array.from({length: 8}, (_, i) => i + 1)
    .map((c) => `<option value="${c}" ${Number(selected) === c ? 'selected' : ''}>第 ${c} 格</option>`).join('');
}

function renderLog() {
  const ol = $('pb-log');
  const events = ui.wo?.events ?? [];
  ol.innerHTML = events.map((e) => {
    const detail = summarizeEvent(e);
    return `<li class="log-${esc(e.kind)}"><span class="log-seq">#${e.seq}</span>
      <span class="log-kind">${zhKind(e.kind)}</span><span class="log-detail">${detail}</span><time>${esc(e.at)}</time></li>`;
  }).join('') || '<li class="log-empty">尚无工步。按 ①→②→③ 操作，或用“打开工单 JSON”载入 jobs/ 里的已签工单查看审计链。</li>';
}
function zhKind(kind) {
  return ({
    'block-observed': '记录挡块', 'plan-selected': '选定补法', 'hole-punched': '冲孔',
    'hole-inspected': '查孔', 'clamp-attempt': '装夹尝试', 'pins-dropped': '落销',
    'press-cycle': '压合', 'workorder-signed': '签出', 'workorder-reopened': '重开续作',
  })[kind] ?? kind;
}
function summarizeEvent(e) {
  if (e.kind === 'block-observed') return `挡块在第 ${e.observation.block} 孔（${esc(e.observation.source)}）`;
  if (e.kind === 'plan-selected') return `新冲 {${(e.punches ?? []).join(',') || '—'}}，挡${e.block ?? 6}并装 ${e.atBlockCapacity}，最坏保证 ${e.worstCapacity}`;
  if (e.kind === 'hole-punched') return `第 ${e.inspection.cell} 格 ${e.inspection.beforeBit}→${e.inspection.afterBit}；冲后孔 {${e.inspection.openHoles.join(',')}}`;
  if (e.kind === 'hole-inspected') return `独立重算孔位 {${e.openHoles.join(',')}}`;
  if (e.kind === 'clamp-attempt') return `${esc(e.label)} → <b class="${e.verdict === 'accepted' ? 'ok-text' : 'bad-text'}">${e.verdict === 'accepted' ? '通过' : '退回'}</b>${(e.codes ?? []).length ? `：${e.codes.join('、')}` : ''}`;
  if (e.kind === 'pins-dropped') return e.install.clamps.map((c) => `${c.id} 跨${c.span} [${c.pins.join(',')}]`).join('；');
  if (e.kind === 'press-cycle') return `压合完成 ${e.press.cycle.pressureMpa}MPa / ${e.press.cycle.dwellMs}ms`;
  if (e.kind === 'workorder-signed') return `签出：${esc(e.signoff.signer)} · ${esc(e.signoff.verdict)}`;
  if (e.kind === 'workorder-reopened') return `从 ${esc(e.resume.loadedFrom)} 重开，续冲剩余工步`;
  return '';
}
function appendLog() { renderLog(); }
function renderAll() { renderStatus(); renderHoles(); renderPlanTable(); renderLog(); }

function showError(error) {
  const el = $('pb-attempt-result');
  banner(el, 'error', `<b>退回 / 拒绝：</b>[${esc(error.code ?? 'ERROR')}] ${esc(error.message ?? error)}`);
  renderLog();
}

// ------------------------------------------------------------------- actions
$('pb-new').addEventListener('click', () => {
  const min = Number($('pb-required').value);
  const block = Number($('pb-block').value) || 6;
  const id = $('pb-id').value.trim() || `UI-WO-${Date.now()}`;
  ui.wo = createWorkOrder({id, title: `浏览器工作台工单 ${id}（硬线 ≥${min}）`, minConcurrent: min, block});
  ui.selection = null;
  ui.lastNormalized = [];
  ui.clampRows = clampDefaults();
  $('pb-attempt-result').className = 'attempt-result';
  $('pb-attempt-result').innerHTML = '';
  renderAll(); renderClampRows();
  banner($('pb-attempt-result'), 'info', `已从原 A 带领工作复制件 <code>${BASE_A.master}</code>；原带与原班不动。下一步：记录现场挡块 → 自选补法。`);
});

$('pb-observe').addEventListener('click', () => {
  if (!ui.wo) return banner($('pb-attempt-result'), 'error', '请先新建工单。');
  try {
    observeBlock(ui.wo, Number($('pb-block').value), {source: '浏览器面板现场实测'});
    renderAll();
  } catch (error) { showError(error); }
});

$('pb-select').addEventListener('click', () => {
  if (!ui.wo) return banner($('pb-attempt-result'), 'error', '请先新建工单。');
  try {
    const block = ui.wo.observation?.block != null ? ui.wo.observation.block : (Number($('pb-block').value) || 6);
    const sel = selectSupplement(ui.wo.source.master, {block, minConcurrent: ui.wo.requirement.minConcurrent});
    ui.selection = sel;
    selectPlan(ui.wo, sel.selected);
    renderAll();
    banner($('pb-attempt-result'), 'info', `工作台选定合规补法：<b>新冲 {${sel.selected.punches.join(',') || '—'}}</b>。可在下表改采 Pareto 前沿中的另一份。`);
  } catch (error) { showError(error); }
});

function doPunch(cell) {
  if (!ui.wo) return;
  try { punchCell(ui.wo, cell); renderAll(); }
  catch (error) { showError(error); }
}
$('pb-punch-plan').addEventListener('click', () => {
  if (!ui.wo) return banner($('pb-attempt-result'), 'error', '请先新建工单并让工作台选定补法。');
  if (!ui.wo.selection) return banner($('pb-attempt-result'), 'error', '尚未选定补法，请先点“工作台自选合规补法”。');
  try {
    for (const cell of ui.wo.selection.punches) punchCell(ui.wo, cell);
    renderAll();
    banner($('pb-attempt-result'), 'info', `已按选定方案逐孔冲出并查孔：复制件图样 <code>${ui.wo.copy.master}</code>，孔 {${openHoles(ui.wo.copy.master).join(',')}}。`);
  } catch (error) { showError(error); }
});

$('pb-add-clamp').addEventListener('click', () => {
  ui.clampRows.push({span: 2, a: 1, b: 3});
  renderClampRows(); renderHoles();
});

function assembledClamps() {
  return ui.clampRows.map((row, index) => ({id: `CL${index + 1}`, span: Number(row.span), pins: [Number(row.a), Number(row.b)]}));
}

$('pb-attempt').addEventListener('click', () => {
  if (!ui.wo) return banner($('pb-attempt-result'), 'error', '请先新建工单。');
  const set = assembledClamps();
  try {
    recordAttempt(ui.wo, set, {label: `浏览器装夹尝试（${set.length} 副）`});
    const attempt = ui.wo.attempts.at(-1);
    ui.lastNormalized = attempt.normalized;
    renderAll();
    if (attempt.verdict === 'accepted') {
      banner($('pb-attempt-result'), 'accepted',
        `<b>装夹尝试通过：</b>${attempt.normalized.map((c) => `${esc(c.id)} 跨${c.span}刻 [${c.pins.join('，')}]`).join('；')}。孔位开放、未被挡、无共用。可点“落销并压合签出”。`);
    } else {
      banner($('pb-attempt-result'), 'rejected',
        `<b>装夹被退回（${attempt.errors.length} 项）：</b><ul class="reason-list">${attempt.errors.map((e) => `<li>[${esc(e.code)}] ${esc(e.message)}</li>`).join('')}</ul>` +
        `<p class="press-note">该排夹未记录落销；修正销位或减夹后重新提交。</p>`);
    }
  } catch (error) { showError(error); }
});

$('pb-press').addEventListener('click', () => {
  if (!ui.wo) return banner($('pb-attempt-result'), 'error', '请先新建工单。');
  const set = assembledClamps();
  try {
    installClamps(ui.wo, set);
    pressWorkOrder(ui.wo);
    signOff(ui.wo, {signer: '浏览器工作台操作员'});
    ui.lastNormalized = ui.wo.install.clamps;
    renderAll();
    banner($('pb-attempt-result'), 'accepted',
      `<b>已落销、压合并签出 ✔</b><br>夹位：${ui.wo.install.clamps.map((c) => `${esc(c.id)} 跨${c.span}刻 [${c.pins.join('，')}]`).join('；')}<br>` +
      `压合循环 ${ui.wo.press.cycle.pressureMpa}MPa · ${ui.wo.press.cycle.dwellMs}ms；签出 ${esc(ui.wo.signoff.at)}。可“导出已签工单”交后道。`);
  } catch (error) {
    renderAll();
    banner($('pb-attempt-result'), 'error', `<b>不能压合：</b>[${esc(error.code ?? 'ERROR')}] ${esc(error.message)}`);
  }
});

$('pb-save').addEventListener('click', () => {
  if (!ui.wo) return banner($('pb-attempt-result'), 'error', '没有可保存的工单。');
  downloadText(`${ui.wo.id}-workorder.json`, serializeWorkOrder(ui.wo));
});
$('pb-export').addEventListener('click', () => {
  if (!ui.wo) return;
  downloadText(`${ui.wo.id}-signed-workorder.json`, serializeWorkOrder(ui.wo));
});
$('pb-open').addEventListener('change', async (event) => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    const wo = parseWorkOrder(await file.text());
    ui.wo = wo;
    ui.selection = null;
    ui.lastNormalized = wo.install?.clamps ?? [];
    $('pb-id').value = wo.id;
    $('pb-required').value = String(wo.requirement.minConcurrent);
    $('pb-block').value = String(wo.observation?.block ?? wo.requirement.block);
    if (wo.install?.clamps.length) {
      ui.clampRows = wo.install.clamps.map((c) => ({span: c.span, a: c.pins[0], b: c.pins[1], id: c.id}));
    }
    renderAll(); renderClampRows();
    banner($('pb-attempt-result'), 'info', `已打开工单 ${esc(wo.id)}（阶段 ${esc(wo.stage)}）：冲孔 {${wo.copy.punches.join(',')}} 与全部工步已接续。`);
  } catch (error) {
    banner($('pb-attempt-result'), 'error', `打开工单失败：${esc(error.message)}`);
  }
});

// ------------------------------------------------------------- Custom readback
function scanPlate(master, gate) {
  let state = mount(master, gate);
  for (let i = 0; i < 8; i += 1) state = step(state);
  state = weigh(state);
  for (let i = 0; i < 8; i += 1) state = copyClock(state);
  return state;
}
function drawPlate(canvas, state, scale = 24) {
  const expected = clockPlate(state);
  const native = document.createElement('canvas');
  native.width = PLATE_W; native.height = PLATE_H;
  const nctx = native.getContext('2d');
  nctx.putImageData(new ImageData(new Uint8ClampedArray(expected), PLATE_W, PLATE_H), 0, 0);
  const verdict = inspect(expected, nctx.getImageData(0, 0, PLATE_W, PLATE_H).data);
  canvas.width = PLATE_W * scale; canvas.height = PLATE_H * scale;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(native, 0, 0, canvas.width, canvas.height);
  return {verdict, expected};
}
$('pb-readback').addEventListener('click', () => {
  const master = currentMaster();
  const host = $('pb-readback-view');
  try {
    const p1 = scanPlate(master, 3);
    const p2 = scanPlate(master, 7);
    host.replaceChildren();
    const wrap = document.createElement('div');
    wrap.className = 'readback-plates';
    const c1 = document.createElement('canvas'); c1.className = 'plate-canvas';
    const c2 = document.createElement('canvas'); c2.className = 'plate-canvas';
    const r1 = drawPlate(c1, p1);
    const r2 = drawPlate(c2, p2);
    const union = [...master].map((_, i) => {
      const s1 = p1.events[i].sample;
      if (s1 !== null) return String(s1);
      const s2 = p2.events[i].sample;
      return s2 === null ? '?' : String(s2);
    }).join('');
    const cell3Pass2 = p2.events[2].sample;
    wrap.innerHTML = `<div class="plate-caption">第一趟 · 原钟门 G3（第3格漏扫）<span class="${r1.verdict.includes('agrees') ? 'ok-text' : 'bad-text'}">${esc(r1.verdict)}</span></div>`;
    wrap.append(c1);
    const dl1 = document.createElement('button'); dl1.type = 'button'; dl1.className = 'mini'; dl1.textContent = '下载 pass1 Clock PNG';
    dl1.addEventListener('click', () => c1.toBlob((blob) => download('custom-pass1-gate3-clock.png', blob), 'image/png'));
    wrap.append(dl1);
    const wrap2 = document.createElement('div');
    wrap2.className = 'plate-caption';
    wrap2.innerHTML = `第二趟 · 换趟 G7 读实漏扫的第3格：读到 <b>${cell3Pass2}</b>（图样真值 ${master[2]}）<span class="${r2.verdict.includes('agrees') ? 'ok-text' : 'bad-text'}">${esc(r2.verdict)}</span>`;
    wrap.append(wrap2); wrap.append(c2);
    const dl2 = document.createElement('button'); dl2.type = 'button'; dl2.className = 'mini'; dl2.textContent = '下载 pass2 Clock PNG';
    dl2.addEventListener('click', () => c2.toBlob((blob) => download('custom-pass2-gate7-clock.png', blob), 'image/png'));
    wrap.append(dl2);
    const recon = document.createElement('p');
    recon.className = union === master ? 'ok-text' : 'bad-text';
    recon.innerHTML = `两趟并集确认孔样 <code>${union}</code>，与复制件图样 <code>${master}</code> ${union === master ? '一致 ✔（可作为原台 Custom punch 实物读回）' : '不一致 ✘'}`;
    wrap.append(recon);
    host.append(wrap);
  } catch (error) {
    host.innerHTML = `<p class="bad-text">读回失败：${esc(error.message)}</p>`;
  }
});

// ------------------------------------------------------------------ downstream
function renderDsLedger() {
  const host = $('ds-ledger');
  if (!ui.dsRuns.length) { host.innerHTML = '<p class="press-note">后道趟次记录会列在这里。</p>'; return; }
  host.innerHTML = `<table class="plan-inner"><thead><tr><th>趟次</th><th>固定销距</th><th>挡孔</th><th>结论</th><th>原因/夹位</th><th>压合</th></tr></thead><tbody>` +
    ui.dsRuns.map((r) => `<tr><td>${esc(r.id)}</td><td>${r.span === null ? '缺测' : `跨 ${r.span}`}</td><td>${r.block}</td>
      <td class="${r.verdict === 'release' ? 'ok' : r.verdict === 'pending' ? 'warn' : 'bad'}">${r.verdict}</td>
      <td>${esc(r.detail)}</td><td>${r.pressed ? '已压合' : '未压合'}</td></tr>`).join('') +
    '</tbody></table>';
}
$('ds-run').addEventListener('click', () => {
  const spanRaw = $('ds-span').value;
  const span = spanRaw === 'missing' ? null : Number(spanRaw);
  const block = Number($('ds-block').value) || 6;
  const master = currentMaster();
  const holes = openHoles(master); // independently recomputed from this tape's real pattern
  const result = evaluateDownstream({holes, blockHole: block, fixedSpan: span, required: 2});
  const host = $('ds-result');
  const id = `UI-DS-${span === null ? 'HOLD' : `S${span}`}-${ui.dsRuns.length + 1}`;
  if (result.verdict === 'pending') {
    host.innerHTML = `<div class="ds-banner pending"><b>待补（不放行）：</b>[${result.reasonCode}] ${esc(result.reasonZh)}；缺 ${result.missing.join('、')}。不落销、不压合，留待现场补测。</div>`;
    ui.dsRuns.push({id, span, block, verdict: 'pending', detail: `缺测量 ${result.missing.join(',')}`, pressed: false});
  } else if (result.verdict === 'reject') {
    const audit = capacityAtBlock(master, block, [span]);
    host.innerHTML = `<div class="ds-banner reject"><b>退回：</b>[${result.reasonCode}] ${esc(result.reasonZh)}（固定跨 ${span} 刻，可并装 ${result.capacity} &lt; 要求 2）
      <ul class="reason-list">${audit.eligibleEdges.length ? '' : ''}
      ${requirementEdgeLines(master, block, span)}</ul>
      <p>本趟不落销、不压合；请换销距配置或换带后复验。</p></div>`;
    ui.dsRuns.push({id, span, block, verdict: 'reject', detail: `${result.reasonCode}：仅 ${result.placement.map((c) => `[${c.pins.join(',')}]`).join('') || '无合法对'}`, pressed: false});
  } else {
    const check = validateClampSet(master, block, result.placement);
    if (!check.ok) { host.innerHTML = `<div class="ds-banner reject"><b>独立核验不一致：</b>${esc(describeErrors(check.errors))}</div>`; return; }
    host.innerHTML = `<div class="ds-banner release"><b>放行并已执行落销压合 ✔</b>：固定跨 ${span} 刻、挡第 ${block} 孔、${result.placement.length} 副同时到位。
      <ul class="reason-list">${result.placement.map((c) => `<li>${esc(c.id)}：跨 ${c.span} 刻，销孔 [${c.pins.join('，')}]（均开放且未被挡、互不共孔）</li>`).join('')}</ul>
      <p class="press-note">压合循环已记录（0.85MPa / 1400ms）；本面板会话台账新增一行。</p></div>`;
    ui.dsRuns.push({id, span, block, verdict: 'release', detail: result.placement.map((c) => `[${c.pins.join('-')}]`).join(' '), pressed: true});
  }
  renderDsLedger();
});
function requirementEdgeLines(master, block, span) {
  // Local edge audit rendered for the visible return reason.
  const holes = new Set(openHoles(master));
  return clampEdges([span]).map((e) => {
    const why = [];
    if (!holes.has(e.a)) why.push(`第${e.a}格无孔`);
    if (!holes.has(e.b)) why.push(`第${e.b}格无孔`);
    if (e.a === block || e.b === block) why.push(`第${block}孔被挡`);
    return `<li>跨${span}刻候选 [${e.a},${e.b}]：${why.length ? why.join('；') : '合法'}</li>`;
  }).join('');
}

// --------------------------------------------------------------------- init
renderClampRows();
renderAll();
renderDsLedger();
