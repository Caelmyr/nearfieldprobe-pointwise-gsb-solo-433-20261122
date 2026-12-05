// Tape code scanner for the old bench's "scan code" entry.
// The physical tape carrier carries a printed code; the scanner wedge types
// the code into the bench. Accepted forms:
//   BSLIP/A/10010101/G3
//   BS-A-10010101-G3
//   BS|A|10010101|G3
//   {"tape":"A","master":"10010101","gate":3}
// Tape A/B presets also resolve their canonical gate (A=3, B=5).

import {instructional} from './tape.mjs';

export const DEFAULT_GATE = Object.freeze({A: 3, B: 5});

export function encodeTapeCode({tape = 'A', master = instructional.A, gate = DEFAULT_GATE.A, shift} = {}) {
  return `BSLIP/${tape}/${master}/G${gate}${shift ? `/${shift}` : ''}`;
}

export function parseTapeCode(input) {
  if (typeof input !== 'string') throw new RangeError('扫码内容不是文本');
  const text = input.trim();
  if (!text) throw new RangeError('扫码内容为空');

  if (text.startsWith('{')) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new RangeError('扫码 JSON 无法解析'); }
    return normalizeCode(parsed.tape, parsed.master, parsed.gate);
  }

  const match = text.match(/^BS(?:LIP)?[\/\-|]([AB]|CUSTOM)[\/\-|]([01]{8})[\/\-|]G?([1-8])(?:[\/\-|](.+))?$/i);
  if (!match) {
    // Short preset codes such as "BS-A" / "A" still load the fixture.
    const preset = text.toUpperCase().replace(/^BS[\/\-|]?/, '');
    if (preset === 'A' || preset === 'B') {
      return normalizeCode(preset, instructional[preset], DEFAULT_GATE[preset]);
    }
    throw new RangeError(`无法识别的带码：${text.slice(0, 40)}`);
  }
  const [, tapeRaw, master, gateRaw, shift] = match;
  const tape = tapeRaw.toUpperCase() === 'CUSTOM' ? 'custom' : tapeRaw.toUpperCase();
  return normalizeCode(tape, master, Number(gateRaw), shift);
}

function normalizeCode(tape, master, gate, shift) {
  if (!/^[01]{8}$/.test(String(master ?? ''))) throw new RangeError('带码中的冲孔图样不是 8 位 0/1');
  const resolvedGate = Number.isInteger(Number(gate)) ? Number(gate) : (tape === 'B' ? 5 : 3);
  if (resolvedGate < 1 || resolvedGate > 8) throw new RangeError('带码中的损耗门位置非法');
  return {tape: String(tape ?? 'custom'), master, gate: resolvedGate, shift: shift ?? null};
}
