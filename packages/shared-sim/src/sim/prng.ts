/** Default deterministic uint32 seed ("Shinobi 01") used when no seed is provided. */
export const DEFAULT_WORLD_RNG_SEED = 0x51a0b101;

interface CryptoLike {
  getRandomValues?: (array: Uint32Array) => Uint32Array;
}

/**
 * Normalizes any numeric seed into a non-zero unsigned 32-bit integer.
 */
export function normalizePrngSeed(seed: number): number {
  const truncated = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : DEFAULT_WORLD_RNG_SEED;
  return truncated === 0 ? 0x9e3779b9 : truncated;
}

/**
 * Generates a fresh non-zero unsigned 32-bit match seed using platform CSPRNG
 * (`crypto.getRandomValues` in both Node 20+ and browsers) with a safe fallback.
 * Tests can inject a deterministic `entropyProvider` returning a uint32 number.
 */
export function generateRandomMatchSeed(entropyProvider?: () => number): number {
  if (entropyProvider) {
    return normalizePrngSeed(entropyProvider());
  }

  const cryptoObj = (globalThis as { crypto?: CryptoLike }).crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return normalizePrngSeed(buf[0] ?? DEFAULT_WORLD_RNG_SEED);
  }

  const fallback =
    ((Math.floor(Math.random() * 0x100000000) >>> 0) ^ ((Date.now() & 0xffffffff) >>> 0)) >>> 0;
  return normalizePrngSeed(fallback);
}

/**
 * Formats a uint32 RNG seed as canonical uppercase 8-digit hex (`0xXXXXXXXX`)
 * for F3 telemetry, server logs, and deterministic replay identification.
 */
export function formatRngSeedHex(seed: number): string {
  return `0x${(normalizePrngSeed(seed) >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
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
