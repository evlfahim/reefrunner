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

describe('the 60-second headline run', () => {
  it('npm run sim -- --seed 7 --seconds 60 stays clean and terminates', () => {
    const m = runSim('7', { seconds: 60 });
    expect(m.violations).toEqual([]);
    expect(m.steps).toBe(3600);
    expect(m.finalSnapshot.t).toBeCloseTo(60, 6);
    expect(m.distance).toBeGreaterThan(0);
  });
});