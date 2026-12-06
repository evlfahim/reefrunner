/**
 * Seeded, deterministic math primitives for ReefRunner.
 *
 * Everything in this module is pure: same inputs -> same outputs, always,
 * in Node or in the browser. No Math.random(), no Date.now(), no globals.
 * This is the foundation every later system (flow field, silt, corridor
 * graph, replay recorder) builds on.
 */

/** A 2D vector, plain object so it serialises cleanly in snapshots/replays. */
export interface Vec2 {
  x: number;
  y: number;
}

/**
 * Hash an arbitrary string into a 32-bit unsigned integer seed.
 * Uses the xmur3 finaliser: well-mixed, fast, and fully deterministic.
 */
export function hashStringToSeed(input: string): number {
  let h = 1779033703 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    h = Math.imul(h ^ input.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * mulberry32: a tiny, fast, high-quality-enough 32-bit PRNG.
 * Returns a function producing floats in [0, 1). State lives in the
 * closure, so two generators built from the same seed are independent
 * but produce identical sequences.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A named, stateful RNG wrapper. Keeps the raw mulberry32 stream but adds
 * the conveniences the game needs (ranges, integers, picks) while staying
 * fully serialisable: `state()` / `restore()` round-trip the internal seed.
 */
export class Random {
  private readonly seed: number;
  private nextFn: () => number;
  private draws: number;

  constructor(seed: number | string) {
    this.seed = typeof seed === 'string' ? hashStringToSeed(seed) : seed >>> 0;
    this.nextFn = mulberry32(this.seed);
    this.draws = 0;
  }

  /** The numeric seed this Random was built from. */
  getSeed(): number {
    return this.seed;
  }

  /** Number of draws consumed so far (used by replay verification). */
  getDrawCount(): number {
    return this.draws;
  }

  /** Raw float in [0, 1). */
  next(): number {
    this.draws++;
    return this.nextFn();
  }

  /** Float in [min, max). */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** Integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  /** True with probability p. */
  chance(p: number): boolean {
    return this.next() < p;
  }

  /** Pick a uniformly random element of a non-empty array. */
  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('Random.pick called on empty array');
    }
    return items[this.int(0, items.length - 1)] as T;
  }

  /** Fisher-Yates shuffle (in place) using this stream. */
  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = items[i] as T;
      items[i] = items[j] as T;
      items[j] = tmp;
    }
    return items;
  }

  /** Serialisable snapshot of the stream position for replay recording. */
  state(): { seed: number; draws: number } {
    return { seed: this.seed, draws: this.draws };
  }

  /**
   * Restore a stream to a previously captured state. mulberry32's internal
   * state is just a counter, so we rebuild from the seed and fast-forward —
   * this works for both forward and backward restores (useful for replay
   * verification, which may need to rewind).
   */
  restore(state: { seed: number; draws: number }): void {
    if (state.seed !== this.seed) {
      throw new Error('Random.restore: seed mismatch');
    }
    this.nextFn = mulberry32(this.seed);
    this.draws = 0;
    while (this.draws < state.draws) {
      this.next();
    }
  }
}

// ---------------------------------------------------------------------------
// Vec2 helpers — all pure, all allocation-light, all deterministic.
// ---------------------------------------------------------------------------

export function vec2(x: number, y: number): Vec2 {
  return { x, y };
}

export function vecAdd(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function vecSub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function vecScale(a: Vec2, s: number): Vec2 {
  return { x: a.x * s, y: a.y * s };
}

export function vecDot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

export function vecLenSq(a: Vec2): number {
  return a.x * a.x + a.y * a.y;
}

export function vecLen(a: Vec2): number {
  return Math.sqrt(vecLenSq(a));
}

/** Unit vector in the direction of a; returns (0,0) for a zero vector. */
export function vecNorm(a: Vec2): Vec2 {
  const len = vecLen(a);
  if (len === 0) return { x: 0, y: 0 };
  return { x: a.x / len, y: a.y / len };
}

export function vecDist(a: Vec2, b: Vec2): number {
  return vecLen(vecSub(a, b));
}

export function vecLerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Rotate a vector by angle (radians, CCW). */
export function vecRotate(a: Vec2, angle: number): Vec2 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: a.x * c - a.y * s, y: a.x * s + a.y * c };
}

/** Vector from polar coordinates. */
export function vecFromAngle(angle: number, length = 1): Vec2 {
  return { x: Math.cos(angle) * length, y: Math.sin(angle) * length };
}

/** Clamp each component to [min, max]. */
export function vecClamp(a: Vec2, min: number, max: number): Vec2 {
  return {
    x: Math.min(max, Math.max(min, a.x)),
    y: Math.min(max, Math.max(min, a.y)),
  };
}

/** True when both components are finite (no NaN/Infinity crept in). */
export function vecIsFinite(a: Vec2): boolean {
  return Number.isFinite(a.x) && Number.isFinite(a.y);
}