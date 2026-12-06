/**
 * Runner physics: the swimmer the current field shoves around.
 *
 * Model (deterministic, DOM-free, replay-safe):
 *  - ADVECTION: the current pulls the runner's velocity toward the local
 *    flow velocity, exponentially (`vel += (flow - vel) * (1 - e^{-k dt})`),
 *    so swimming WITH the current is fast and fighting it is slow.
 *  - DRAG: water resistance damps velocity toward zero each step.
 *  - JUMP / DASH: edge-triggered impulses (jump = vertical kick, dash =
 *    forward burst with a cooldown).
 *  - SURGE meter: swimming with the current (velocity aligned with the
 *    local flow) builds Surge; fighting it drains Surge. Surge is spent to
 *    shatter coral on impact — without it, coral kills.
 *  - CORAL collision: circle-vs-AABB resolution. A hit either bounces the
 *    runner (spending Surge) or ends the run.
 *
 * Integration is semi-implicit Euler at the fixed timestep; every quantity
 * is a pure function of (config, seed, dt sequence, input sequence), so
 * replays are byte-stable. Any non-finite state throws loudly rather than
 * propagating NaN.
 */

import { vec2, vecLen, vecDot, vecIsFinite, hashStringToSeed, Random } from './math.js';
import type { Vec2 } from './math.js';

/**
 * Minimal flow sampler the runner advects through. `FlowField` satisfies
 * this structurally, but tests can inject a constant (or any) flow.
 */
export interface FlowSampler {
  sampleFlow(x: number, y: number, t: number): Vec2;
}

/** Per-step input. `jump`/`dash` are edge-triggered impulses; `up`/`down` are held. */
export interface RunnerInput {
  /** Kick upward (negative y). Consumed on the step it is true. */
  jump?: boolean;
  /** Forward burst (positive x), subject to a cooldown. */
  dash?: boolean;
  /** Held: swim upward (negative y acceleration). */
  up?: boolean;
  /** Held: swim downward (positive y acceleration). */
  down?: boolean;
}

/** An axis-aligned coral obstacle the runner must not touch. */
export interface CoralObstacle {
  id: string;
  /** AABB bounds in world units. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Tunable knobs for runner physics. All optional; sensible reef defaults. */
export interface RunnerConfig {
  /** Base forward cruise speed the runner biases toward (world units/s). Default 120. */
  cruiseSpeed?: number;
  /** Advection rate: how strongly the current pulls velocity toward flow. Default 2.5 (1/s). */
  advectionRate?: number;
  /** Linear drag coefficient (1/s). Default 0.8. */
  drag?: number;
  /** Held-swim acceleration (world units/s^2). Default 260. */
  swimAccel?: number;
  /** Jump impulse (world units/s, applied to vy). Default 220. */
  jumpImpulse?: number;
  /** Jump cooldown (s). Default 0.35. */
  jumpCooldown?: number;
  /** Dash impulse (world units/s, applied to vx). Default 320. */
  dashImpulse?: number;
  /** Dash cooldown (s). Default 1.2. */
  dashCooldown?: number;
  /** Hard speed clamp (world units/s). Default 600. */
  maxSpeed?: number;
  /** Cruise-bias rate (1/s): how strongly velocity is nudged toward cruiseSpeed. Default 0.5. */
  cruiseRate?: number;
  /** Surge gained per second while aligned with the current. Default 0.25. */
  surgeGainRate?: number;
  /** Surge lost per second while fighting the current. Default 0.35. */
  surgeDrainRate?: number;
  /** Cosine alignment above which the current counts as "with". Default 0.5. */
  surgeAlignThreshold?: number;
  /** Surge spent to shatter a coral hit. Default 0.34. */
  coralSurgeCost?: number;
  /** Bounce restitution on coral impact. Default 0.45. */
  restitution?: number;
  /** Runner collision radius (world units). Default 14. */
  radius?: number;
}

/** Resolved configuration (defaults filled in). */
export interface ResolvedRunnerConfig {
  cruiseSpeed: number;
  advectionRate: number;
  drag: number;
  swimAccel: number;
  jumpImpulse: number;
  jumpCooldown: number;
  dashImpulse: number;
  dashCooldown: number;
  maxSpeed: number;
  cruiseRate: number;
  surgeGainRate: number;
  surgeDrainRate: number;
  surgeAlignThreshold: number;
  coralSurgeCost: number;
  restitution: number;
  radius: number;
}

/** Serialisable state of a runner (for snapshots / replay verification). */
export interface RunnerSnapshot {
  pos: Vec2;
  vel: Vec2;
  /** Surge meter in [0, 1]. */
  surge: number;
  /** False once coral has killed the runner. */
  alive: boolean;
  /** Furthest x reached (score/distance). */
  distance: number;
  /** Coral hits survived (each spent Surge). */
  hits: number;
  /** Remaining cooldowns, in seconds. */
  jumpCooldown: number;
  dashCooldown: number;
  /** Simulated time in seconds. */
  t: number;
}

/** Knobs for the seeded coral generator. */
export interface CoralGenConfig {
  /** Number of coral pillars. Default 40. */
  count?: number;
  /** Horizontal spacing between pillars (world units). Default 160. */
  spacing?: number;
  /** Pillar width (world units). Default 34. */
  width?: number;
  /** Pillar height range (world units). Default [120, 320]. */
  heightRange?: [number, number];
  /** Vertical placement range for pillar tops (world units). Default [-260, 260]. */
  spread?: number;
}

/**
 * The runner: position, velocity, Surge meter and coral survival.
 * Advance with `step(dt, t, flow, input, obstacles)`; query `snapshot()`.
 */
export class Runner {
  readonly seed: number;
  readonly config: ResolvedRunnerConfig;
  pos: Vec2;
  vel: Vec2;
  surge: number;
  alive: boolean;
  distance: number;
  hits: number;
  private jumpCd: number;
  private dashCd: number;
  private time: number;

  constructor(config: RunnerConfig = {}, seed?: number | string) {
    this.seed =
      seed !== undefined
        ? typeof seed === 'string'
          ? hashStringToSeed(seed)
          : seed >>> 0
        : 0;
    this.config = {
      cruiseSpeed: config.cruiseSpeed ?? 120,
      advectionRate: config.advectionRate ?? 2.5,
      drag: config.drag ?? 0.8,
      swimAccel: config.swimAccel ?? 260,
      jumpImpulse: config.jumpImpulse ?? 220,
      jumpCooldown: config.jumpCooldown ?? 0.35,
      dashImpulse: config.dashImpulse ?? 320,
      dashCooldown: config.dashCooldown ?? 1.2,
      maxSpeed: config.maxSpeed ?? 600,
      cruiseRate: config.cruiseRate ?? 0.5,
      surgeGainRate: config.surgeGainRate ?? 0.25,
      surgeDrainRate: config.surgeDrainRate ?? 0.35,
      surgeAlignThreshold: config.surgeAlignThreshold ?? 0.5,
      coralSurgeCost: config.coralSurgeCost ?? 0.34,
      restitution: config.restitution ?? 0.45,
      radius: config.radius ?? 14,
    };
    validateConfig(this.config);
    this.pos = vec2(0, 0);
    this.vel = vec2(this.config.cruiseSpeed, 0);
    this.surge = 0.5;
    this.alive = true;
    this.distance = 0;
    this.hits = 0;
    this.jumpCd = 0;
    this.dashCd = 0;
    this.time = 0;
  }

  /** Current simulated time in seconds. */
  get t(): number {
    return this.time;
  }

  /**
   * Advance the runner by dt seconds.
   *
   * Order (semi-implicit Euler, all pure):
   *  1. sample the flow at the current position;
   *  2. advect velocity toward the flow (exponential blend);
   *  3. apply held-swim acceleration and edge-triggered jump/dash impulses;
   *  4. apply drag and clamp speed;
   *  5. integrate position;
   *  6. resolve coral collisions (bounce + Surge spend, or death);
   *  7. update the Surge meter from current alignment.
   */
  step(
    dt: number,
    t: number,
    flow: FlowSampler,
    input: RunnerInput = {},
    obstacles: readonly CoralObstacle[] = [],
  ): void {
    if (!Number.isFinite(dt) || dt < 0) {
      throw new Error(`step: dt must be a non-negative finite number, got ${String(dt)}`);
    }
    if (!this.alive) return; // dead runners freeze completely (time included).
    this.time = t;

    const c = this.config;

    // 1. Local current.
    const current = flow.sampleFlow(this.pos.x, this.pos.y, t);
    if (!vecIsFinite(current)) {
      throw new Error('runner: flow sampler produced a non-finite vector');
    }

    // 2. Advection: exponential pull of velocity toward the flow.
    const advectK = 1 - Math.exp(-c.advectionRate * dt);
    this.vel = vec2(
      this.vel.x + (current.x - this.vel.x) * advectK,
      this.vel.y + (current.y - this.vel.y) * advectK,
    );

    // 3. Swim input + impulses.
    if (input.up) this.vel = vec2(this.vel.x, this.vel.y - c.swimAccel * dt);
    if (input.down) this.vel = vec2(this.vel.x, this.vel.y + c.swimAccel * dt);
    if (input.jump && this.jumpCd <= 0) {
      this.vel = vec2(this.vel.x, this.vel.y - c.jumpImpulse);
      this.jumpCd = c.jumpCooldown;
    }
    if (input.dash && this.dashCd <= 0) {
      this.vel = vec2(this.vel.x + c.dashImpulse, this.vel.y);
      this.dashCd = c.dashCooldown;
    }

    // 4. Drag toward zero, then a gentle cruise bias forward, then clamp.
    const dragK = Math.exp(-c.drag * dt);
    this.vel = vec2(this.vel.x * dragK, this.vel.y * dragK);
    this.vel = vec2(
      this.vel.x + (c.cruiseSpeed - this.vel.x) * Math.min(1, c.cruiseRate * dt),
      this.vel.y,
    );
    const speed = vecLen(this.vel);
    if (speed > c.maxSpeed) {
      const s = c.maxSpeed / speed;
      this.vel = vec2(this.vel.x * s, this.vel.y * s);
    }

    // 5. Integrate position.
    this.pos = vec2(this.pos.x + this.vel.x * dt, this.pos.y + this.vel.y * dt);
    if (this.pos.x > this.distance) this.distance = this.pos.x;

    // 6. Coral collisions.
    for (const o of obstacles) {
      if (this.collidesWith(o)) {
        this.resolveCollision(o);
        if (!this.alive) break; // eslint-disable-line @typescript-eslint/no-unnecessary-condition -- resolveCollision may kill us; the check is defensive.
      }
    }

    // 7. Surge meter: with the current builds it, against it drains it.
    this.updateSurge(current, dt);

    // Cooldowns.
    this.jumpCd = Math.max(0, this.jumpCd - dt);
    this.dashCd = Math.max(0, this.dashCd - dt);

    // Loud failure instead of silent NaN propagation.
    if (!vecIsFinite(this.pos) || !vecIsFinite(this.vel) || !Number.isFinite(this.surge)) {
      throw new Error(
        `runner: non-finite state after step (pos=${String(this.pos.x)},${String(
          this.pos.y,
        )} vel=${String(this.vel.x)},${String(this.vel.y)} surge=${String(this.surge)})`,
      );
    }
  }

  /** Circle-vs-AABB overlap test using the runner's collision radius. */
  collidesWith(o: CoralObstacle): boolean {
    const cx = clamp(this.pos.x, o.x, o.x + o.w);
    const cy = clamp(this.pos.y, o.y, o.y + o.h);
    const dx = this.pos.x - cx;
    const dy = this.pos.y - cy;
    const r = this.config.radius;
    return dx * dx + dy * dy < r * r;
  }

  /**
   * Resolve a coral hit: push the runner out along the shallowest axis and
   * reflect the normal velocity component. If Surge covers the cost, spend
   * it and bounce; otherwise the coral wins and the run ends.
   */
  private resolveCollision(o: CoralObstacle): void {
    const r = this.config.radius;
    // Penetration depths per axis (positive = overlap).
    const overlapX = r + Math.max(o.x - this.pos.x, this.pos.x - (o.x + o.w));
    const overlapY = r + Math.max(o.y - this.pos.y, this.pos.y - (o.y + o.h));

    if (this.surge >= this.config.coralSurgeCost) {
      this.surge = clamp(this.surge - this.config.coralSurgeCost, 0, 1);
      this.hits++;
    } else {
      this.alive = false;
      this.vel = vec2(0, 0);
      return;
    }

    // Push out along the shallowest axis and reflect that velocity component.
    if (overlapX < overlapY) {
      const sign = this.pos.x < o.x + o.w / 2 ? -1 : 1;
      this.pos = vec2(o.x + (sign < 0 ? -r : o.w + r), this.pos.y);
      this.vel = vec2(sign * Math.abs(this.vel.x) * this.config.restitution, this.vel.y);
    } else {
      const sign = this.pos.y < o.y + o.h / 2 ? -1 : 1;
      this.pos = vec2(this.pos.x, o.y + (sign < 0 ? -r : o.h + r));
      this.vel = vec2(this.vel.x, sign * Math.abs(this.vel.y) * this.config.restitution);
    }
  }

  /**
   * Surge rule: cosine alignment between velocity and local flow.
   * Aligned past `surgeAlignThreshold` -> gain; against it -> drain.
   */
  private updateSurge(current: Vec2, dt: number): void {
    const c = this.config;
    const speed = vecLen(this.vel);
    const flowSpeed = vecLen(current);
    if (speed > 1e-6 && flowSpeed > 1e-6) {
      const alignment = vecDot(this.vel, current) / (speed * flowSpeed);
      if (alignment >= c.surgeAlignThreshold) {
        this.surge = clamp(this.surge + c.surgeGainRate * dt, 0, 1);
      } else if (alignment <= -c.surgeAlignThreshold) {
        this.surge = clamp(this.surge - c.surgeDrainRate * dt, 0, 1);
      }
    }
  }

  /** Serialisable snapshot (for the step-8 replay recorder). */
  snapshot(): RunnerSnapshot {
    return {
      pos: { ...this.pos },
      vel: { ...this.vel },
      surge: this.surge,
      alive: this.alive,
      distance: this.distance,
      hits: this.hits,
      jumpCooldown: this.jumpCd,
      dashCooldown: this.dashCd,
      t: this.time,
    };
  }

  /** Restore a snapshot taken from an identically-configured runner. */
  restore(snap: RunnerSnapshot): void {
    if (!vecIsFinite(snap.pos) || !vecIsFinite(snap.vel)) {
      throw new Error('restore: snapshot contains non-finite vectors');
    }
    if (
      !Number.isFinite(snap.surge) ||
      snap.surge < 0 ||
      snap.surge > 1 ||
      !Number.isFinite(snap.distance) ||
      !Number.isFinite(snap.t)
    ) {
      throw new Error('restore: snapshot contains invalid scalars');
    }
    this.pos = { ...snap.pos };
    this.vel = { ...snap.vel };
    this.surge = snap.surge;
    this.alive = snap.alive;
    this.distance = snap.distance;
    this.hits = snap.hits;
    this.jumpCd = snap.jumpCooldown;
    this.dashCd = snap.dashCooldown;
    this.time = snap.t;
  }
}

/** Build a runner from a config (and optional seed for provenance). */
export function createRunner(config?: RunnerConfig, seed?: number | string): Runner {
  return new Runner(config, seed);
}

/**
 * Seeded coral generator: a row of vertical coral pillars spaced along the
 * runner's path. Pure function of the seed — same seed, same reef.
 */
export function generateCoral(seed: number | string, config: CoralGenConfig = {}): CoralObstacle[] {
  const rng = new Random(seed);
  const count = config.count ?? 40;
  const spacing = config.spacing ?? 160;
  const width = config.width ?? 34;
  const [minH, maxH] = config.heightRange ?? [120, 320];
  const spread = config.spread ?? 260;
  if (count < 0) throw new Error('generateCoral: count must be >= 0');
  if (spacing <= 0 || width <= 0) throw new Error('generateCoral: spacing/width must be > 0');
  if (minH > maxH) throw new Error('generateCoral: heightRange must be [min, max] with min <= max');

  const obstacles: CoralObstacle[] = [];
  for (let i = 0; i < count; i++) {
    const h = rng.range(minH, maxH);
    const top = rng.range(-spread, spread);
    obstacles.push({
      id: `coral-${String(i)}`,
      x: (i + 1) * spacing - width / 2,
      y: top,
      w: width,
      h,
    });
  }
  return obstacles;
}

/** Clamp v into [lo, hi]. */
function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Reject nonsensical configurations loudly at construction time. */
function validateConfig(c: ResolvedRunnerConfig): void {
  if (c.advectionRate < 0 || c.drag < 0 || c.swimAccel < 0) {
    throw new Error('runner: advectionRate/drag/swimAccel must be >= 0');
  }
  if (c.maxSpeed <= 0 || c.radius <= 0) {
    throw new Error('runner: maxSpeed and radius must be > 0');
  }
  if (c.cruiseRate < 0) {
    throw new Error('runner: cruiseRate must be >= 0');
  }
  if (c.surgeAlignThreshold <= 0 || c.surgeAlignThreshold > 1) {
    throw new Error('runner: surgeAlignThreshold must be in (0, 1]');
  }
  if (c.coralSurgeCost < 0 || c.coralSurgeCost > 1) {
    throw new Error('runner: coralSurgeCost must be in [0, 1]');
  }
  if (c.restitution < 0 || c.restitution > 1) {
    throw new Error('runner: restitution must be in [0, 1]');
  }
  if (c.jumpCooldown < 0 || c.dashCooldown < 0) {
    throw new Error('runner: cooldowns must be >= 0');
  }
}