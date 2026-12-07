import { describe, it, expect } from 'vitest';
import {
  createFlowField,
  createSiltField,
  isDoorRevealed,
  SiltField,
  FIXED_DT,
} from '../src/index.js';
import type { SiltDoor } from '../src/index.js';
import type { FlowField } from '../src/index.js';

/**
 * Find the first simulated second (at FIXED_DT resolution) at which a door
 * becomes revealed, given a seed and a door position. Returns Infinity if
 * the door never reveals within `horizonSeconds`.
 */
function secondsUntilRevealed(
  seed: string,
  door: SiltDoor,
  horizonSeconds = 120,
): number {
  return revealTime(createFlowField(seed), door, horizonSeconds);
}

/** Same as `secondsUntilRevealed` but takes a pre-built flow field. */
function revealTime(flow: FlowField, door: SiltDoor, horizonSeconds: number): number {
  const field = createSiltField(flow, [door], { initialDensity: 1 });
  const steps = Math.round(horizonSeconds / FIXED_DT);
  for (let i = 0; i < steps; i++) {
    const t = (i + 1) * FIXED_DT;
    field.step(FIXED_DT, t);
    if (field.isDoorRevealed(door)) return t;
  }
  return Infinity;
}

describe('silt field', () => {
  it('starts fully buried: every door is hidden at t=0', () => {
    const flow = createFlowField('reef-silt');
    const doors: SiltDoor[] = [
      { id: 'd1', x: 120, y: -40 },
      { id: 'd2', x: -300, y: 210 },
    ];
    const field = createSiltField(flow, doors);
    expect(field.t).toBe(0);
    for (const d of doors) {
      expect(field.densityAt(d)).toBe(1);
      expect(field.isDoorRevealed(d)).toBe(false);
    }
  });

  it('reveals a hidden door after N simulated seconds under a known seed', () => {
    // Known seed + known door: measure the reveal time, then assert the
    // door is hidden at t=0 and revealed after that many seconds. With the
    // rescaled (step 24) flow field the water at this door is fast, so the
    // door scours open in ~2 seconds — the "reveals in seconds" behaviour
    // the plan asks for.
    const seed = 'reef-silt';
    const door: SiltDoor = { id: 'coral-gate', x: 300, y: -500 };
    const revealT = secondsUntilRevealed(seed, door, 120);
    expect(revealT).toBeLessThan(120); // it does reveal under this seed
    expect(Number.isFinite(revealT)).toBe(true);
    expect(revealT).toBeLessThan(5); // fast water: reveals in seconds
    expect(revealT).toBeGreaterThan(0); // not instantly: silt takes time

    const flow = createFlowField(seed);
    const field = createSiltField(flow, [door]);
    expect(field.isDoorRevealed(door)).toBe(false); // hidden at t=0

    const steps = Math.ceil(revealT / FIXED_DT);
    for (let i = 0; i < steps; i++) {
      field.step(FIXED_DT, (i + 1) * FIXED_DT);
    }
    expect(field.isDoorRevealed(door)).toBe(true);
    expect(field.densityAt(door)).toBeLessThan(0.35);
  });

  it('is deterministic: two identically-seeded fields agree bitwise', () => {
    const seed = 'determinism-check';
    const doors: SiltDoor[] = [
      { id: 'a', x: 40, y: 80 },
      { id: 'b', x: -220, y: 15 },
      { id: 'c', x: 0, y: 0 },
    ];
    const f1 = createSiltField(createFlowField(seed), doors);
    const f2 = createSiltField(createFlowField(seed), doors);
    for (let i = 0; i < 60 * 30; i++) {
      const t = (i + 1) * FIXED_DT;
      f1.step(FIXED_DT, t);
      f2.step(FIXED_DT, t);
    }
    const s1 = f1.snapshot();
    const s2 = f2.snapshot();
    expect(s1).toEqual(s2);
    for (let i = 0; i < s1.densities.length; i++) {
      expect(s1.densities[i]).toBe(s2.densities[i]); // bitwise
    }
  });

  it('different seeds produce different silt histories', () => {
    // With the rescaled flow field, fast water fully scours a door to 0
    // within seconds, so compare the histories at a short horizon where
    // the densities are still mid-scour (and thus seed-dependent).
    const door: SiltDoor = { id: 'x', x: 100, y: 100 };
    const a = createSiltField(createFlowField('seed-A'), [door]);
    const b = createSiltField(createFlowField('seed-B'), [door]);
    for (let i = 0; i < 60 * 2; i++) {
      const t = (i + 1) * FIXED_DT;
      a.step(FIXED_DT, t);
      b.step(FIXED_DT, t);
    }
    expect(a.densityAt(door)).not.toBe(b.densityAt(door));
    // And over a long horizon both eventually reveal (the field is alive).
    for (let i = 60 * 2; i < 60 * 20; i++) {
      const t = (i + 1) * FIXED_DT;
      a.step(FIXED_DT, t);
      b.step(FIXED_DT, t);
    }
    expect(a.isDoorRevealed(door)).toBe(true);
    expect(b.isDoorRevealed(door)).toBe(true);
  });

  it('density stays within [0, maxDensity] over a long horizon', () => {
    const flow = createFlowField('bounded-silt', { flowStrength: 3 });
    const doors: SiltDoor[] = Array.from({ length: 8 }, (_, i) => ({
      id: `d${String(i)}`,
      x: (i - 4) * 137,
      y: ((i * 71) % 400) - 200,
    }));
    const field = createSiltField(flow, doors, { maxDensity: 1 });
    for (let i = 0; i < 60 * 300; i++) {
      field.step(FIXED_DT, (i + 1) * FIXED_DT);
      for (const d of doors) {
        const s = field.densityAt(d);
        expect(Number.isFinite(s)).toBe(true);
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThanOrEqual(1);
      }
    }
  });

  it('a door in a dead-calm region re-buries itself (settling works)', () => {
    // Zero flow everywhere -> no scour, only settling toward maxDensity.
    const flow = createFlowField('calm', { flowStrength: 0, eddyStrength: 0 });
    const door: SiltDoor = { id: 'calm-door', x: 10, y: 10 };
    const field = createSiltField(flow, [door], { initialDensity: 0.1 });
    expect(field.isDoorRevealed(door)).toBe(true); // 0.1 < 0.35
    for (let i = 0; i < 60 * 600; i++) {
      field.step(FIXED_DT, (i + 1) * FIXED_DT);
    }
    expect(field.densityAt(door)).toBeGreaterThan(0.99);
    expect(field.isDoorRevealed(door)).toBe(false); // buried again
  });

  it('stronger flow scours faster than weak flow', () => {
    // flowStrength scales the whole field, so the strong field reveals the
    // door strictly sooner than the weak one (same seed, same door).
    const door: SiltDoor = { id: 'd', x: 60, y: -30 };
    const weakFlow = createFlowField('same', { flowStrength: 0.5 });
    const strongFlow = createFlowField('same', { flowStrength: 4 });
    const weakT = revealTime(weakFlow, door, 120);
    const strongT = revealTime(strongFlow, door, 120);
    expect(weakT).toBeLessThan(120); // both reveal within the horizon
    expect(strongT).toBeLessThan(120);
    expect(strongT).toBeLessThan(weakT);
    // And at a fixed short horizon the strong field is further scoured.
    const weak = createSiltField(weakFlow, [door]);
    const strong = createSiltField(strongFlow, [door]);
    for (let i = 0; i < 60; i++) {
      const t = (i + 1) * FIXED_DT;
      weak.step(FIXED_DT, t);
      strong.step(FIXED_DT, t);
    }
    expect(strong.densityAt(door)).toBeLessThan(weak.densityAt(door));
  });

  it('snapshot/restore round-trips and rejects mismatched input', () => {
    const flow = createFlowField('snap-seed');
    const doors: SiltDoor[] = [
      { id: 'a', x: 10, y: 20 },
      { id: 'b', x: -10, y: -20 },
    ];
    const field = createSiltField(flow, doors);
    for (let i = 0; i < 60 * 5; i++) field.step(FIXED_DT, (i + 1) * FIXED_DT);
    const snap = field.snapshot();
    expect(snap.ids).toEqual(['a', 'b']);
    expect(snap.t).toBeCloseTo(5, 6);

    const fresh = createSiltField(flow, doors);
    fresh.restore(snap);
    expect(fresh.snapshot()).toEqual(snap);

    // Wrong door count -> loud failure.
    expect(() => { fresh.restore({ ...snap, ids: ['a'], densities: [0.5] }); }).toThrow();
    // Wrong order -> loud failure.
    expect(() => { fresh.restore({ ...snap, ids: ['b', 'a'], densities: [0.5, 0.5] }); },
    ).toThrow();
    // Invalid density -> loud failure.
    expect(() => { fresh.restore({ ...snap, densities: [-1, 0.5] }); },
    ).toThrow();
  });

  it('step rejects invalid dt', () => {
    const field = createSiltField(createFlowField('dt'), [{ id: 'a', x: 0, y: 0 }]);
    expect(() => { field.step(-1); }).toThrow();
    expect(() => { field.step(Number.NaN); }).toThrow();
    expect(() => { field.step(Number.POSITIVE_INFINITY); }).toThrow();
  });

  it('isDoorRevealed is a pure threshold rule', () => {
    const door = { id: 'pure' };
    expect(isDoorRevealed(door, 0.34)).toBe(true);
    expect(isDoorRevealed(door, 0.35)).toBe(false); // exactly at threshold: hidden
    expect(isDoorRevealed(door, 1)).toBe(false);
    expect(isDoorRevealed(door, 0.34, 0.5)).toBe(true); // custom threshold
    expect(() => isDoorRevealed(door, Number.NaN)).toThrow();
  });

  it('SiltField constructor validates initialDensity <= maxDensity', () => {
    expect(
      () =>
        new SiltField(createFlowField('cfg'), [], {
          initialDensity: 1,
          maxDensity: 0.5,
        }),
    ).toThrow();
  });
});