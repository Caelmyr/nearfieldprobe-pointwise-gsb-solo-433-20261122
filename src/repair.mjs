import {parity} from './receive.mjs';

export function modulus(word) {
  return [...word].reduce((sum, bit, index) => sum + (index + 1) * Number(bit), 0) % 9;
}

export function recover(raw, even, residue = null) {
  if (!/^[01]{7}$/.test(raw) || (even !== 0 && even !== 1)) return [];
  const possibilities = new Map();
  for (let offset = 0; offset <= raw.length; offset++) {
    for (const bit of ['0','1']) {
      const word = raw.slice(0, offset) + bit + raw.slice(offset);
      if (parity(word) !== even || (residue !== null && modulus(word) !== residue)) continue;
      if (!possibilities.has(word)) possibilities.set(word, []);
      possibilities.get(word).push(offset + 1);
    }
  }
  return [...possibilities].sort(([a], [b]) => a.localeCompare(b)).map(([word, clocks]) => ({word, clocks}));
}
