/** A named stream of repeatable numbers in 0..1. Different names never share a sequence. */
export type Random = { (): number; range(min: number, max: number): number; int(min: number, max: number): number; pick<T>(items: readonly T[]): T; fork(name: string): Random };

export function random(seed: number | string): Random {
  let h = 2166136261;
  for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 16), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
  let a = h >>> 0;
  const next = (() => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }) as Random;
  next.range = (min, max) => min + (max - min) * next();
  next.int = (min, max) => Math.min(max, Math.floor(min + (max - min + 1) * next()));
  next.pick = (items) => items[Math.floor(next() * items.length)];
  next.fork = (name) => random(`${seed}/${name}`);
  return next;
}
