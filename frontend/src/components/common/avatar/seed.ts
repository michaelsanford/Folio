/**
 * Seeded randomness for avatars: the same seed draws the same picture on every
 * device. cyrb53 turns the seed into a number, mulberry32 deals from it.
 */
export function cyrb53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export type Rng = () => number;

export function mulberry32(a: number): Rng {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A dealer for one family and seed; the seed is trimmed and lower-cased. */
export const rngFor = (style: string, seed: string): Rng =>
  mulberry32(cyrb53(`${style}:${seed.trim().toLowerCase()}`) % 4294967296);

export const pick = <T,>(r: Rng, items: readonly T[]): T => items[Math.floor(r() * items.length)];

export const between = (r: Rng, a: number, b: number): number => a + r() * (b - a);

/** A fresh seed for Roll: lower-case letters and digits, as the profile stores them. */
export const randomSeed = (): string => Math.random().toString(36).slice(2, 10) || "0";
