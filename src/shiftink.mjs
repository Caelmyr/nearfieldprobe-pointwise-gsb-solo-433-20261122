// Four-byte shift number ink for the handover plates: row 2, columns 6..9.
// Each byte becomes one pixel. Nibble n (0..15) is rendered as n*17, so the
// channels are exact multiples of 17. The blue channel is fixed at 46, a value
// no bench ink or paper ever uses, making shift cells self-identifying.
export const shiftColumns = [6, 7, 8, 9];
export const shiftRow = 2;
export const shiftBlue = 46;
const step = 17;

export function parseShiftCode(code) {
  if (typeof code !== 'string' || !/^[0-9a-fA-F]{8}$/.test(code)) {
    throw new RangeError('Enter the shift number as eight hexadecimal digits.');
  }
  const bytes = [];
  for (let offset = 0; offset < 8; offset += 2) bytes.push(parseInt(code.slice(offset, offset + 2), 16));
  return Object.freeze(bytes);
}

export function shiftPixel(byte) {
  if (!Number.isInteger(byte) || byte < 0 || byte > 255) throw new RangeError('Shift bytes are 0..255.');
  return [Math.floor(byte / 16) * step, (byte % 16) * step, shiftBlue, 255];
}

function nibble(channel) {
  if (!Number.isInteger(channel) || channel < 0 || channel > 255 || channel % step !== 0) return null;
  return channel / step;
}

export function decodeShiftPixel(rgba) {
  if (!Array.isArray(rgba) || rgba.length !== 4 || rgba[3] !== 255 || rgba[2] !== shiftBlue) return null;
  const high = nibble(rgba[0]);
  const low = nibble(rgba[1]);
  if (high === null || low === null || high > 15 || low > 15) return null;
  return high * 16 + low;
}

export function readShiftBytes(rgba, width) {
  const bytes = [];
  for (const column of shiftColumns) {
    const offset = ((shiftRow * width + column) * 4);
    const byte = decodeShiftPixel(rgba.slice(offset, offset + 4));
    if (byte === null) return null;
    bytes.push(byte);
  }
  return Object.freeze(bytes);
}

export function codeFromBytes(bytes) {
  return bytes.map(byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}
