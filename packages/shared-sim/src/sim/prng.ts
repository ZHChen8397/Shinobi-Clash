/** Default deterministic uint32 seed ("Shinobi 01") used when no seed is provided. */
export const DEFAULT_WORLD_RNG_SEED = 0x51a0b101;

/**
 * Normalizes any numeric seed into a non-zero unsigned 32-bit integer.
 */
export function normalizePrngSeed(seed: number): number {
  const truncated = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : DEFAULT_WORLD_RNG_SEED;
  return truncated === 0 ? 0x9e3779b9 : truncated;
}

/**
 * Pure deterministic Mulberry32 step operating strictly on uint32 bitwise ops.
 * Guaranteed bit-identical across V8, SpiderMonkey, JavaScriptCore, Node, and browsers.
 */
export function nextPrngUint32(state: number): { nextState: number; value: number } {
  const nextState = ((state >>> 0) + 0x6d2b79f5) >>> 0;
  let t = nextState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = (t ^ (t >>> 14)) >>> 0;
  return { nextState, value };
}

/**
 * Deterministically picks an integer index in `[0, count - 1]` from a uint32 PRNG state.
 */
export function pickDeterministicIndex(
  state: number,
  count: number,
): { nextState: number; index: number } {
  if (count <= 1) {
    return { nextState: state >>> 0, index: 0 };
  }
  const { nextState, value } = nextPrngUint32(state);
  const index = Math.min(count - 1, Math.floor((value / 0x100000000) * count));
  return { nextState, index };
}
