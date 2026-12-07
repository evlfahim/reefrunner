import { describe, expect, it } from 'vitest';
import {
  runSim,
  buildSimWorld,
  formatSimReport,
  pilotPolicy,
  survivalPolicy,
  longRunPolicy,
  generateLevelJSON,
  MAX_FLOW_SPEED,
  FIXED_DT,
} from '../src/index.js';
import type { SimMetrics } from '../src/index.js';

/**
 * Step 10: the headless sim harness.
 *
 * The headline test runs the invariant checks (no NaN, no stuck-in-wall,
 * bounded flow) over 20 seeds and asserts every run is clean.
 */

const SEEDS: string[] = Array.from({ length: 20 }, (_, i) => `sim-${String(i)}`);

describe('runSim invariants over 20 seeds', () => {
  it('every seed passes no-NaN, no-stuck-in-wall and bounded-flow checks', () => {
    for (const seed of SEEDS) {
      const m = runSim(seed, { seconds: 20 });
      expect(m.violations, `seed ${seed} had violations`).toEqual([]);
    }
  });

  it('reports the full metric set for every seed', () => {
    for (const seed of SEEDS) {
      const m = runSim(seed, { seconds: 10 });
      expect(m.seed).toBe(seed);
      expect(m.steps).toBe(Math.round(10 / FIXED_DT));
      expect(m.doorsFound).toBeGreaterThanOrEqual(0);
      expect(m.reroutes).toBeGreaterThanOrEqual(0);
      expect(m.deaths === 0 || m.deaths === 1).toBe(true);
      expect(m.surgeUptime).toBeGreaterThanOrEqual(0);
      expect(m.surgeUptime).toBeLessThanOrEqual(1);
      expect(m.distance).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(m.distance)).toBe(true);
      expect(m.maxFlowSpeed).toBeGreaterThan(0);
      expect(m.maxFlowSpeed).toBeLessThanOrEqual(MAX_FLOW_SPEED);
      // t freezes at the moment of death; otherwise it tracks the horizon.
      if (m.deaths === 0) expect(m.finalSnapshot.t).toBeCloseTo(10, 6);
      else expect(m.finalSnapshot.t).toBeLessThanOrEqual(10);
    }
  });
});

describe('runSim determinism', () => {
  it('the same seed produces identical metrics', () => {
    const a = runSim('7', { seconds: 15 });
    const b = runSim('7', { seconds: 15 });
    expect(b).toEqual(a);
  });

  it('different seeds produce different runs', () => {
    const a = runSim('7', { seconds: 15 });
    const b = runSim('8', { seconds: 15 });
    expect(a.distance).not.toBe(b.distance);
  });

  it('numeric and string seeds agree when they hash the same', () => {
    const a = runSim('7', { seconds: 10 });
    const b = runSim(7, { seconds: 10 });
    expect(b.distance).toBe(a.distance);
    expect(b.doorsFound).toBe(a.doorsFound);
    expect(b.reroutes).toBe(a.reroutes);
    expect(b.violations).toEqual([]);
  });
});

describe('runSim validation', () => {
  it('rejects nonsense durations loudly', () => {
    expect(() => runSim('7', { seconds: 0 })).toThrow(/seconds/);
    expect(() => runSim('7', { seconds: -5 })).toThrow(/seconds/);
    expect(() => runSim('7', { dt: 0 })).toThrow(/dt/);
  });
});

describe('the pilot policies', () => {
  it('are pure functions of the world state', () => {
    const level = generateLevelJSON('7');
    const world = buildSimWorld(level);
    const ctx = { t: 1, step: 0, runner: world.runner, obstacles: world.obstacles };
    for (const policy of [pilotPolicy, survivalPolicy, longRunPolicy]) {
      expect(policy(ctx)).toEqual(policy(ctx));
    }
  });

  it('never returns input for a dead runner', () => {
    const level = generateLevelJSON('7');
    const world = buildSimWorld(level);
    world.runner.alive = false;
    const ctx = { t: 1, step: 0, runner: world.runner, obstacles: world.obstacles };
    for (const policy of [pilotPolicy, survivalPolicy, longRunPolicy]) {
      expect(policy(ctx)).toEqual({});
    }
  });
});

describe('formatSimReport', () => {
  it('prints the four headline metrics and the invariant verdict', () => {
    const m: SimMetrics = runSim('7', { seconds: 10 });
    const report = formatSimReport(m);
    expect(report).toContain('seed: 7');
    expect(report).toContain('doors found:');
    expect(report).toContain('reroutes:');
    expect(report).toContain('deaths:');
    expect(report).toContain('surge uptime:');
    expect(report).toContain('invariants: OK');
  });

  it('lists violations when the run is dirty', () => {
    const m: SimMetrics = {
      ...runSim('7', { seconds: 5 }),
      violations: [{ step: 3, t: 0.05, kind: 'nan', detail: 'probe' }],
    };
    const report = formatSimReport(m);
    expect(report).toContain('1 VIOLATIONS');
    expect(report).toContain('[nan]');
  });
});

describe('silt↔flow coupling: doors reveal', () => {
  it('doors found > 0 for the default seeds over 60s', () => {
    for (const seed of ['7', 'reef', 'sim-0', 'sim-1', 'sim-2']) {
      const m = runSim(seed, { seconds: 60 });
      expect(m.doorsFound, `seed ${seed} found no doors in 60s`).toBeGreaterThan(0);
      expect(m.violations, `seed ${seed} had violations`).toEqual([]);
    }
  });
});

describe('mechanic is alive: end-to-end integration over 20 generated seeds', () => {
  /**
   * Step 26: the anti-mask test. Isolated unit tests can each pass while the
   * field is dead in practice (doors never scour, reroutes never fire, Surge
   * never builds). This block runs the full harness over 20 generated seeds
   * and asserts the mechanic is observably alive end-to-end:
   *  - every seed reveals at least one hidden door,
   *  - every seed triggers at least one reroute (door close event),
   *  - Surge uptime is non-trivial across the seed population (median and
   *    mean both well above zero — individual seeds may die early, which
   *    zeroes their remaining uptime, so the population statistics are the
   *    liveness signal),
   *  - every run is invariant-clean.
   */
  it('doors revealed, reroutes occurred and Surge uptime is non-trivial', () => {
    const surgeUptimes: number[] = [];
    for (const seed of SEEDS) {
      const m = runSim(seed, { seconds: 60 });
      expect(m.violations, `seed ${seed} had violations`).toEqual([]);
      expect(m.doorsFound, `seed ${seed} revealed no doors in 60s`).toBeGreaterThan(0);
      expect(m.reroutes, `seed ${seed} triggered no reroutes in 60s`).toBeGreaterThan(0);
      surgeUptimes.push(m.surgeUptime);
    }

    const sorted = [...surgeUptimes].sort((a, b) => a - b);
    const lo = sorted[9];
    const hi = sorted[10];
    if (lo === undefined || hi === undefined) throw new Error('expected 20 surge uptimes');
    const median = (lo + hi) / 2;
    const mean = surgeUptimes.reduce((s, v) => s + v, 0) / surgeUptimes.length;
    expect(median, `median surge uptime ${String(median)} is trivially low`).toBeGreaterThanOrEqual(0.25);
    expect(mean, `mean surge uptime ${String(mean)} is trivially low`).toBeGreaterThanOrEqual(0.25);
  });

  it('the liveness signal is strong, not marginal', () => {
    // A dead field would show doorsFound near zero and reroutes at zero;
    // assert the population is comfortably above the floor so a regression
    // that halves the mechanic still fails this test.
    let totalDoors = 0;
    let totalReroutes = 0;
    for (const seed of SEEDS) {
      const m = runSim(seed, { seconds: 60 });
      totalDoors += m.doorsFound;
      totalReroutes += m.reroutes;
    }
    expect(totalDoors).toBeGreaterThanOrEqual(20 * 5);
    expect(totalReroutes).toBeGreaterThanOrEqual(20 * 3);
  });
});

describe('the 60-second headline run', () => {
  it('npm run sim -- --seed 7 --seconds 60 stays clean and terminates', () => {
    const m = runSim('7', { seconds: 60 });
    expect(m.violations).toEqual([]);
    expect(m.steps).toBe(3600);
    expect(m.finalSnapshot.t).toBeCloseTo(60, 6);
    expect(m.distance).toBeGreaterThan(0);
  });
});