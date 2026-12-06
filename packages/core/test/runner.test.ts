import { describe, expect, it } from 'vitest';
import {
  createRunner,
  generateCoral,
  createFlowField,
  FIXED_DT,
} from '../src/index.js';
import type {
  CoralObstacle,
  FlowSampler,
  Runner,
  RunnerInput,
} from '../src/index.js';
import { vec2, vecLen } from '../src/index.js';

/** A constant-flow sampler (tests that need to isolate advection from noise). */
function constantFlow(v: { x: number; y: number }): FlowSampler {
  return { sampleFlow: () => vec2(v.x, v.y) };
}

/** A no-flow sampler. */
const stillWater: FlowSampler = { sampleFlow: () => vec2(0, 0) };

/** Simulate `seconds` at the fixed timestep, returning the final snapshot. */
function simulate(
  runner: Runner,
  seconds: number,
  flow: FlowSampler,
  obstacles: readonly CoralObstacle[] = [],
  inputFor?: (t: number, step: number) => RunnerInput,
): {
  snapshot: ReturnType<Runner['snapshot']>;
  steps: number;
} {
  const steps = Math.round(seconds / FIXED_DT);
  for (let i = 0; i < steps; i++) {
    const t = (i + 1) * FIXED_DT;
    runner.step(FIXED_DT, t, flow, inputFor ? inputFor(t, i) : {}, obstacles);
  }
  return { snapshot: runner.snapshot(), steps };
}

describe('runner physics', () => {
  it('advects toward the flow: a still runner in a strong current speeds up', () => {
    const runner = createRunner({ cruiseSpeed: 0, drag: 0, advectionRate: 3 }, 'reef');
    const flow = constantFlow({ x: 200, y: 0 });
    simulate(runner, 2, flow);
    const snap = runner.snapshot();
    // Velocity should have climbed most of the way toward 200.
    expect(snap.vel.x).toBeGreaterThan(150);
    expect(snap.vel.x).toBeLessThanOrEqual(200);
    expect(snap.pos.x).toBeGreaterThan(0);
  });

  it('drag damps velocity toward zero in still water', () => {
    const runner = createRunner(
      { cruiseSpeed: 0, drag: 2, advectionRate: 0, swimAccel: 0 },
      'reef',
    );
    runner.vel = vec2(300, 0);
    simulate(runner, 3, stillWater);
    expect(vecLen(runner.snapshot().vel)).toBeLessThan(1);
  });

  it('jump and dash are edge-triggered impulses with cooldowns', () => {
    const runner = createRunner(
      {
        cruiseSpeed: 0,
        drag: 0,
        advectionRate: 0,
        jumpImpulse: 200,
        jumpCooldown: 0.5,
        dashImpulse: 300,
        dashCooldown: 1,
      },
      'reef',
    );
    // Jump: one impulse, then the cooldown swallows further requests.
    runner.step(FIXED_DT, FIXED_DT, stillWater, { jump: true });
    expect(runner.snapshot().vel.y).toBeCloseTo(-200, 6);
    runner.step(FIXED_DT, 2 * FIXED_DT, stillWater, { jump: true });
    // Still in cooldown: no second impulse (vy unchanged apart from nothing).
    expect(runner.snapshot().vel.y).toBeCloseTo(-200, 6);
    // After the cooldown expires, a jump lands again.
    simulate(runner, 0.6, stillWater);
    runner.step(FIXED_DT, runner.t + FIXED_DT, stillWater, { jump: true });
    expect(runner.snapshot().vel.y).toBeCloseTo(-400, 6);

    // Dash: forward burst, then cooldown. cruiseSpeed matches the dash speed
    // and the cruise bias is disabled, so the impulse is exact.
    const dasher = createRunner(
      {
        cruiseSpeed: 300,
        drag: 0,
        advectionRate: 0,
        cruiseRate: 0,
        dashImpulse: 300,
        dashCooldown: 1,
      },
      'reef',
    );
    dasher.step(FIXED_DT, FIXED_DT, stillWater, { dash: true });
    // Initial velocity is already cruiseSpeed (300); the dash adds 300.
    expect(dasher.snapshot().vel.x).toBeCloseTo(600, 6);
    // Second dash request lands inside the cooldown: no extra impulse.
    dasher.step(FIXED_DT, 2 * FIXED_DT, stillWater, { dash: true });
    expect(dasher.snapshot().vel.x).toBeCloseTo(600, 6);
    // After the cooldown expires, a dash lands again (600 + 300, clamped to maxSpeed).
    simulate(dasher, 1.1, stillWater);
    dasher.step(FIXED_DT, dasher.t + FIXED_DT, stillWater, { dash: true });
    expect(dasher.snapshot().vel.x).toBeCloseTo(600, 6);
  });

  it('surge builds when swimming with the current and drains when fighting it', () => {
    const flow = constantFlow({ x: 100, y: 0 });
    const withIt = createRunner({ surgeGainRate: 0.5, surgeDrainRate: 0.5 }, 'reef');
    withIt.surge = 0.5;
    // Velocity aligned with the flow: gain.
    simulate(withIt, 1, flow);
    expect(withIt.snapshot().surge).toBeGreaterThan(0.5);

    const against = createRunner(
      { surgeGainRate: 0.5, surgeDrainRate: 0.5, advectionRate: 0, cruiseSpeed: 0 },
      'reef',
    );
    against.surge = 0.5;
    against.vel = vec2(-100, 0); // swimming straight against the current
    simulate(against, 1, flow);
    expect(against.snapshot().surge).toBeLessThan(0.5);
  });

  it('coral collision bounces and spends Surge when the meter covers the cost', () => {
    const coral: CoralObstacle[] = [
      { id: 'c0', x: 100, y: -100, w: 30, h: 200 },
    ];
    const runner = createRunner(
      { cruiseSpeed: 150, drag: 0, advectionRate: 0, coralSurgeCost: 0.3 },
      'reef',
    );
    runner.surge = 1;
    runner.vel = vec2(150, 0);
    // Step until we hit the coral.
    let hit = false;
    for (let i = 0; i < 200 && !hit; i++) {
      runner.step(FIXED_DT, (i + 1) * FIXED_DT, stillWater, {}, coral);
      if (runner.hits > 0) hit = true;
    }
    expect(hit).toBe(true);
    expect(runner.alive).toBe(true);
    expect(runner.snapshot().surge).toBeCloseTo(0.7, 6);
    // Pushed out of the coral: not inside it any more.
    expect(runner.collidesWith(coral[0] as CoralObstacle)).toBe(false);
  });

  it('coral collision kills the runner when Surge cannot cover the cost', () => {
    const coral: CoralObstacle[] = [
      { id: 'c0', x: 100, y: -100, w: 30, h: 200 },
    ];
    const runner = createRunner({ cruiseSpeed: 150, drag: 0, advectionRate: 0 }, 'reef');
    runner.surge = 0;
    runner.vel = vec2(150, 0);
    let died = false;
    for (let i = 0; i < 200 && !died; i++) {
      runner.step(FIXED_DT, (i + 1) * FIXED_DT, stillWater, {}, coral);
      if (!runner.alive) died = true;
    }
    expect(died).toBe(true);
    expect(runner.hits).toBe(0);
    // A dead runner is frozen: further steps change nothing.
    const before = runner.snapshot();
    simulate(runner, 1, stillWater, coral);
    expect(runner.snapshot()).toEqual(before);
  });

  it('is deterministic: two runners from the same seed and inputs match bitwise', () => {
    const build = () => {
      const r = createRunner({}, 'twin-reef');
      const flow = createFlowField('twin-reef');
      const coral = generateCoral('twin-reef', { count: 20 });
      const inputs: RunnerInput[] = [];
      for (let i = 0; i < 600; i++) {
        inputs.push(i % 97 === 0 ? { jump: true } : i % 211 === 0 ? { dash: true } : {});
      }
      for (let i = 0; i < inputs.length; i++) {
        r.step(FIXED_DT, (i + 1) * FIXED_DT, flow, inputs[i], coral);
      }
      return r.snapshot();
    };
    expect(build()).toEqual(build());
  });

  it('snapshot/restore round-trips exactly and rejects invalid snapshots', () => {
    const runner = createRunner({}, 'snap-reef');
    const flow = createFlowField('snap-reef');
    simulate(runner, 2, flow);
    const snap = runner.snapshot();
    const clone = createRunner({}, 'snap-reef');
    clone.restore(snap);
    expect(clone.snapshot()).toEqual(snap);
    // Continue both: identical futures.
    simulate(runner, 1, flow);
    simulate(clone, 1, flow);
    expect(clone.snapshot()).toEqual(runner.snapshot());
    // Loud failure on garbage.
    expect(() => {
      clone.restore({ ...snap, surge: Number.NaN });
    }).toThrowError(/invalid scalars/);
    expect(() => {
      clone.restore({ ...snap, pos: vec2(Number.NaN, 0) });
    }).toThrowError(/non-finite/);
  });

  it('rejects invalid dt and invalid configs loudly', () => {
    const runner = createRunner({}, 'guard');
    expect(() => {
      runner.step(Number.NaN, 0, stillWater);
    }).toThrowError(/dt/);
    expect(() => {
      runner.step(-1, 0, stillWater);
    }).toThrowError(/dt/);
    expect(() => {
      createRunner({ maxSpeed: 0 });
    }).toThrowError(/maxSpeed/);
    expect(() => {
      createRunner({ coralSurgeCost: 2 });
    }).toThrowError(/coralSurgeCost/);
    expect(() => {
      generateCoral('g', { spacing: 0 });
    }).toThrowError(/spacing/);
  });

  it('generateCoral is seeded and deterministic', () => {
    const a = generateCoral('coral-seed', { count: 12 });
    const b = generateCoral('coral-seed', { count: 12 });
    expect(a).toEqual(b);
    const c = generateCoral('other-seed', { count: 12 });
    expect(a).not.toEqual(c);
    expect(a).toHaveLength(12);
    for (const o of a) {
      expect(o.w).toBeGreaterThan(0);
      expect(o.h).toBeGreaterThan(0);
    }
  });

  it('HEADLINE: a no-input runner never produces NaN and always terminates or survives a fixed horizon', () => {
    const seeds = [
      'reef-1', 'reef-2', 'reef-3', 'reef-4', 'reef-5',
      'reef-6', 'reef-7', 'reef-8', 'reef-9', 'reef-10',
      11, 22, 33, 44, 55, 66, 77, 88, 99, 100,
    ];
    const horizon = 60; // seconds
    for (const seed of seeds) {
      const runner = createRunner({}, seed);
      const flow = createFlowField(seed);
      const coral = generateCoral(seed, { count: 40 });
      const steps = Math.round(horizon / FIXED_DT);
      let terminated = false;
      for (let i = 0; i < steps; i++) {
        const t = (i + 1) * FIXED_DT;
        runner.step(FIXED_DT, t, flow, {}, coral);
        const snap = runner.snapshot();
        // No NaN/Infinity anywhere, ever.
        expect(Number.isFinite(snap.pos.x), `pos.x seed ${String(seed)} t=${String(t)}`).toBe(true);
        expect(Number.isFinite(snap.pos.y), `pos.y seed ${String(seed)} t=${String(t)}`).toBe(true);
        expect(Number.isFinite(snap.vel.x), `vel.x seed ${String(seed)} t=${String(t)}`).toBe(true);
        expect(Number.isFinite(snap.vel.y), `vel.y seed ${String(seed)} t=${String(t)}`).toBe(true);
        expect(Number.isFinite(snap.surge), `surge seed ${String(seed)} t=${String(t)}`).toBe(true);
        // Surge stays in [0, 1]; speed stays bounded.
        expect(snap.surge).toBeGreaterThanOrEqual(0);
        expect(snap.surge).toBeLessThanOrEqual(1);
        expect(vecLen(snap.vel)).toBeLessThanOrEqual(runner.config.maxSpeed + 1e-9);
        if (!snap.alive) {
          terminated = true;
          break;
        }
      }
      // Either the runner died (terminated) or it survived the full horizon.
      const final = runner.snapshot();
      expect(terminated || final.alive, `seed ${String(seed)}`).toBe(true);
      expect(final.t).toBeLessThanOrEqual(horizon + 1e-9);
    }
  });

  it('HEADLINE: a no-input runner survives a fixed horizon in calm water', () => {
    // With no coral and no flow, a no-input runner must cruise forever.
    const runner = createRunner({}, 'calm');
    simulate(runner, 120, stillWater);
    const snap = runner.snapshot();
    expect(snap.alive).toBe(true);
    expect(snap.distance).toBeGreaterThan(0);
    expect(Number.isFinite(snap.distance)).toBe(true);
  });
});