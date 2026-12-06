import { describe, expect, it } from 'vitest';
import {
  Random,
  hashStringToSeed,
  mulberry32,
  vec2,
  vecAdd,
  vecSub,
  vecScale,
  vecDot,
  vecLen,
  vecNorm,
  vecDist,
  vecLerp,
  vecRotate,
  vecFromAngle,
  vecClamp,
  vecIsFinite,
} from '../src/math.js';

describe('hashStringToSeed', () => {
  it('is deterministic and stable across calls', () => {
    const a = hashStringToSeed('reef-runner-seed-7');
    const b = hashStringToSeed('reef-runner-seed-7');
    expect(a).toBe(b);
    expect(Number.isInteger(a)).toBe(true);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(0xffffffff);
  });

  it('produces different seeds for different strings', () => {
    const seeds = new Set<number>();
    for (let i = 0; i < 100; i++) {
      seeds.add(hashStringToSeed(`seed-${String(i)}`));
    }
    expect(seeds.size).toBe(100);
  });

  it('handles the empty string and unicode', () => {
    expect(Number.isInteger(hashStringToSeed(''))).toBe(true);
    expect(Number.isInteger(hashStringToSeed('🪸🌊'))).toBe(true);
  });
});

describe('mulberry32', () => {
  it('produces 1000 identical draws from the same seed', () => {
    const a = mulberry32(12345);
    const b = mulberry32(12345);
    for (let i = 0; i < 1000; i++) {
      expect(a()).toBe(b());
    }
  });

  it('stays in [0, 1) over 1000 draws', () => {
    const rng = mulberry32(hashStringToSeed('bounds-check'));
    for (let i = 0; i < 1000; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('different seeds give different sequences', () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    let same = 0;
    for (let i = 0; i < 100; i++) {
      if (a() === b()) same++;
    }
    expect(same).toBeLessThan(5);
  });
});

describe('Random', () => {
  it('accepts a string seed and hashes it', () => {
    const r = new Random('coral-door-42');
    expect(r.getSeed()).toBe(hashStringToSeed('coral-door-42'));
  });

  it('two Randoms from the same seed produce identical 1000-draw streams', () => {
    const a = new Random('same-seed');
    const b = new Random('same-seed');
    for (let i = 0; i < 1000; i++) {
      expect(a.next()).toBe(b.next());
    }
    expect(a.getDrawCount()).toBe(1000);
    expect(b.getDrawCount()).toBe(1000);
  });

  it('range/int/chance/pick stay within bounds over 1000 draws', () => {
    const r = new Random(7);
    for (let i = 0; i < 1000; i++) {
      const f = r.range(-3, 5);
      expect(f).toBeGreaterThanOrEqual(-3);
      expect(f).toBeLessThan(5);
      const n = r.int(2, 6);
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(2);
      expect(n).toBeLessThanOrEqual(6);
      expect(typeof r.chance(0.5)).toBe('boolean');
      expect(r.pick(['a', 'b', 'c'])).toMatch(/^[abc]$/);
    }
  });

  it('shuffle is deterministic for the same seed and is a permutation', () => {
    const mk = () => {
      const r = new Random('shuffle-seed');
      return r.shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    };
    const a = mk();
    const b = mk();
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('state/restore round-trips the stream', () => {
    const r = new Random('stateful');
    for (let i = 0; i < 50; i++) r.next();
    const snap = r.state();
    const future = Array.from({ length: 20 }, () => r.next());
    r.restore(snap);
    for (const v of future) {
      expect(r.next()).toBe(v);
    }
  });

  it('restore rejects seed mismatch and can rewind', () => {
    const r = new Random(1);
    r.next();
    r.next();
    const snap = r.state();
    const third = r.next();
    r.next();
    r.restore(snap);
    expect(r.next()).toBe(third); // rewound correctly
    expect(() => {
      r.restore({ ...snap, seed: 2 });
    }).toThrow(/seed mismatch/);
  });

  it('pick on an empty array throws', () => {
    expect(() => new Random(1).pick([])).toThrow(/empty/);
  });
});

describe('vec2 helpers', () => {
  it('add/sub/scale/dot are exact', () => {
    const a = vec2(3, 4);
    const b = vec2(1, 2);
    expect(vecAdd(a, b)).toEqual({ x: 4, y: 6 });
    expect(vecSub(a, b)).toEqual({ x: 2, y: 2 });
    expect(vecScale(a, 2)).toEqual({ x: 6, y: 8 });
    expect(vecDot(a, b)).toBe(11);
  });

  it('len/norm/dist behave', () => {
    const a = vec2(3, 4);
    expect(vecLen(a)).toBe(5);
    expect(vecNorm(a)).toEqual({ x: 0.6, y: 0.8 });
    expect(vecNorm(vec2(0, 0))).toEqual({ x: 0, y: 0 });
    expect(vecDist(vec2(0, 0), vec2(3, 4))).toBe(5);
  });

  it('lerp interpolates endpoints', () => {
    const a = vec2(0, 0);
    const b = vec2(10, 20);
    expect(vecLerp(a, b, 0)).toEqual(a);
    expect(vecLerp(a, b, 1)).toEqual(b);
    expect(vecLerp(a, b, 0.5)).toEqual({ x: 5, y: 10 });
  });

  it('rotate/fromAngle round-trip', () => {
    const v = vecFromAngle(Math.PI / 2, 2);
    expect(v.x).toBeCloseTo(0, 10);
    expect(v.y).toBeCloseTo(2, 10);
    const r = vecRotate(vec2(1, 0), Math.PI / 2);
    expect(r.x).toBeCloseTo(0, 10);
    expect(r.y).toBeCloseTo(1, 10);
  });

  it('clamp and isFinite work', () => {
    expect(vecClamp(vec2(-5, 15), 0, 10)).toEqual({ x: 0, y: 10 });
    expect(vecIsFinite(vec2(1, 2))).toBe(true);
    expect(vecIsFinite(vec2(NaN, 2))).toBe(false);
    expect(vecIsFinite(vec2(Infinity, 2))).toBe(false);
  });
});