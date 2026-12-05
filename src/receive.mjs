export function parity(word) {
  return [...word].reduce((sum, bit) => sum + Number(bit), 0) % 2;
}

export function reading(state) {
  return {received:state.received, parity:state.clock === 8 ? parity(state.master) : null};
}
